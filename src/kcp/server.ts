import dgram, { type RemoteInfo } from 'node:dgram';
import type { Logger, ServerConfig } from '../config.js';
import type {
  BattleRecordRepository,
  RankingRepository,
  UserRepository,
} from '../db/repositories/types.js';
import { KcpSession, parseKcpConv } from '../protocol/kcp.js';
import {
  decodeMessage,
  encodeDataPackage,
  encodeHandshakeResponse,
  encodePackage,
  MessageType,
  PackageDecoder,
  PackageType,
  type PomeloMessage,
} from '../protocol/pomelo.js';
import { PUSH_EVENTS, ROUTES } from '../protocol/routes.js';
import { BattleRoom, type BattleRoomMeta } from './battleRoom.js';

interface KcpClientState {
  key: string;
  conv: number;
  rinfo: RemoteInfo;
  kcp: KcpSession;
  decoder: PackageDecoder;
  userId: number | null;
  room: BattleRoom | null;
  lastActiveAt: number;
  push(route: string, body: Record<string, unknown>): void;
  respond(msgId: number, body: Record<string, unknown>): void;
}

export class KcpBattleServer {
  public readonly socket: dgram.Socket;
  private readonly clients = new Map<string, KcpClientState>();
  private readonly rooms = new Map<number, BattleRoom>();
  private updateTimer: NodeJS.Timeout | null = null;
  private readonly epoch = Date.now();

  constructor(
    private readonly config: ServerConfig,
    private readonly logger: Logger,
    private readonly users: UserRepository,
    private readonly battles: BattleRecordRepository,
    private readonly rankings?: RankingRepository,
  ) {
    this.socket = dgram.createSocket('udp4');
    this.socket.on('message', (msg, rinfo) => this.handleDatagram(msg, rinfo));
    this.socket.on('error', (err) => {
      this.logger.error('UDP KCP socket error', { error: err.message });
    });
  }

  public get activeBattleCount(): number {
    return this.rooms.size;
  }

  public closeClientByConvOrUser(userId: number): void {
    for (const [key, client] of this.clients.entries()) {
      if (client.conv === userId || client.userId === userId) {
        if (client.room && client.userId !== null) {
          client.room.removePeer(client.userId);
        }
        this.clients.delete(key);
      }
    }
  }

  public registerBattleRoom(meta: BattleRoomMeta): BattleRoom {
    const existing = this.rooms.get(meta.conv);
    if (existing) {
      existing.stop();
    }
    const room = new BattleRoom(
      meta,
      this.config.frameIntervalMs,
      this.logger,
      this.users,
      this.battles,
      this.rankings,
    );
    this.rooms.set(meta.conv, room);
    return room;
  }

  public async listen(): Promise<number> {
    await new Promise<void>((resolve, reject) => {
      this.socket.once('error', reject);
      this.socket.bind(this.config.kcpPort, this.config.bindHost, () => {
        this.socket.removeListener('error', reject);
        resolve();
      });
    });

    this.updateTimer = setInterval(() => this.tickKcp(), 10);
    const addr = this.socket.address();
    this.logger.info('UDP KCP battle server listening', {
      host: this.config.bindHost,
      port: addr.port,
    });
    return addr.port;
  }

  public async close(): Promise<void> {
    if (this.updateTimer) {
      clearInterval(this.updateTimer);
      this.updateTimer = null;
    }
    for (const room of this.rooms.values()) {
      room.stop();
    }
    this.rooms.clear();
    this.clients.clear();
    await new Promise<void>((resolve) => {
      this.socket.close(() => resolve());
    });
  }

  private nowMs(): number {
    return (Date.now() - this.epoch) >>> 0;
  }

  private tickKcp(): void {
    const now = this.nowMs();
    const staleThreshold = Date.now() - 60_000;
    for (const [key, client] of this.clients.entries()) {
      client.kcp.update(now);
      if (client.kcp.state === -1 || client.lastActiveAt < staleThreshold) {
        if (client.room && client.userId !== null) {
          client.room.removePeer(client.userId);
        }
        this.clients.delete(key);
      }
    }
  }

  private handleDatagram(packet: Buffer, rinfo: RemoteInfo): void {
    const conv = parseKcpConv(packet);
    if (conv === null) return;

    const key = `${conv}:${rinfo.address}:${rinfo.port}`;
    let client = this.clients.get(key);
    if (!client) {
      const kcp = new KcpSession(conv, (out) => {
        this.socket.send(out, rinfo.port, rinfo.address);
      });
      kcp.setNodelay(1, 10, 2, 1);
      kcp.setWndSize(64, 64);
      kcp.setMtu(512);

      const newClient: KcpClientState = {
        key,
        conv,
        rinfo,
        kcp,
        decoder: new PackageDecoder(),
        userId: null,
        room: null,
        lastActiveAt: Date.now(),
        push: (route, body) => {
          kcp.send(encodeDataPackage(MessageType.PUSH, route, body, 0));
          kcp.flush(this.nowMs());
        },
        respond: (msgId, body) => {
          kcp.send(encodeDataPackage(MessageType.RESPONSE, '', body, msgId));
          kcp.flush(this.nowMs());
        },
      };
      this.clients.set(key, newClient);
      client = newClient;
    }

    client.lastActiveAt = Date.now();
    client.kcp.input(packet);

    let data: Buffer | null;
    while ((data = client.kcp.recv()) !== null) {
      this.handleKcpStream(client, data);
    }
  }

  private handleKcpStream(client: KcpClientState, chunk: Buffer): void {
    let packets;
    try {
      packets = client.decoder.push(chunk);
    } catch (err) {
      this.logger.warn('KCP Pomelo decode error', {
        conv: client.conv,
        error: err instanceof Error ? err.message : String(err),
      });
      return;
    }

    for (const pkt of packets) {
      switch (pkt.type) {
        case PackageType.HANDSHAKE:
          client.kcp.send(encodeHandshakeResponse(this.config.heartbeatIntervalSec));
          client.kcp.flush(this.nowMs());
          break;
        case PackageType.HANDSHAKE_ACK:
          break;
        case PackageType.HEARTBEAT:
          client.kcp.send(encodePackage(PackageType.HEARTBEAT));
          client.kcp.flush(this.nowMs());
          break;
        case PackageType.TEST:
          client.kcp.send(encodePackage(PackageType.TEST));
          client.kcp.flush(this.nowMs());
          break;
        case PackageType.DATA:
          this.handlePomeloData(client, pkt.body);
          break;
        default:
          break;
      }
    }
  }

  private handlePomeloData(client: KcpClientState, body: Buffer): void {
    let msg: PomeloMessage;
    try {
      msg = decodeMessage(body);
    } catch (err) {
      this.logger.warn('Invalid KCP Pomelo message', {
        conv: client.conv,
        error: err instanceof Error ? err.message : String(err),
      });
      return;
    }

    switch (msg.route) {
      case ROUTES.kcpEntry: {
        const userId = Number(msg.body.userId) || 0;
        client.userId = userId;
        let room = this.rooms.get(client.conv);
        if (!room) {
          // Allow direct standalone KCP rooms when conv wasn't pre-registered by Lobby
          room = this.registerBattleRoom({
            roomId: client.conv,
            conv: client.conv,
            matchType: 5,
            scene: 'huoyanshan',
            redUserId: userId,
            blueUserId: 0,
          });
        } else if (room.meta.blueUserId === 0 && room.meta.redUserId !== userId) {
          room.meta.blueUserId = userId;
        }
        client.room = room;

        const side: 'red' | 'blue' = userId === room.meta.redUserId ? 'red' : 'blue';
        this.logger.info('KCP kcpEntry', {
          conv: client.conv,
          userId,
          side,
          remote: `${client.rinfo.address}:${client.rinfo.port}`,
        });
        if (msg.type === MessageType.REQUEST) {
          client.respond(msg.id, {
            code: 0,
            continueWaitSecond: this.config.kcpContinueWaitSec,
          });
        }
        room.addPeer({
          userId,
          side,
          ping: 0,
          netType: 2,
          continueState: null,
          push: client.push,
        });
        return;
      }

      case ROUTES.ping: {
        const pingVal = Number(msg.body.ping) || 0;
        const netType = Number(msg.body.netType) || 2;
        const other =
          client.room && client.userId !== null
            ? client.room.updatePing(client.userId, pingVal, netType)
            : { enemyPing: 0, netType: 2 };
        if (msg.type === MessageType.REQUEST) {
          client.respond(msg.id, { code: 0, ...other });
        }
        return;
      }

      case ROUTES.pingEntry: {
        this.logger.info('KCP pingEntry', {
          conv: client.conv,
          userId: msg.body.userId ?? 0,
          remote: `${client.rinfo.address}:${client.rinfo.port}`,
        });
        if (msg.type === MessageType.REQUEST) {
          client.respond(msg.id, { code: 0 });
        }
        return;
      }

      case ROUTES.frameRoleKeyData: {
        if (client.room && client.userId !== null) {
          const keys = Array.isArray(msg.body.f) ? (msg.body.f as number[]) : [];
          client.room.submitInput(client.userId, keys);
        }
        return;
      }

      case ROUTES.packageLoss: {
        if (client.room) {
          const from = Number(msg.body.from ?? msg.body.startFrame ?? 1) || 1;
          const to =
            msg.body.to !== undefined || msg.body.endFrame !== undefined
              ? Number(msg.body.to ?? msg.body.endFrame)
              : undefined;
          const missed = client.room.getMissedFrames(from, to);
          for (const frame of missed) {
            client.push(PUSH_EVENTS.onFrameRolesKeyData, { i: frame.i, k: frame.k });
          }
        }
        if (msg.type === MessageType.REQUEST) {
          client.respond(msg.id, { code: 0 });
        }
        return;
      }

      case ROUTES.battleEnd: {
        if (client.room && client.userId !== null) {
          client.room.finishBattle(client.userId, msg.body);
          if (client.room.isEnded) {
            this.rooms.delete(client.conv);
          }
        }
        if (msg.type === MessageType.REQUEST) {
          client.respond(msg.id, { code: 0 });
        }
        return;
      }

      case ROUTES.battleContinue: {
        if (client.room && client.userId !== null) {
          const isContinue = msg.body.isContinue === undefined ? true : Boolean(msg.body.isContinue);
          client.room.setContinueState(client.userId, isContinue);
        }
        if (msg.type === MessageType.REQUEST) {
          client.respond(msg.id, { code: 0 });
        }
        return;
      }

      case ROUTES.battleContinueTimeout: {
        if (client.room) {
          client.room.broadcast(PUSH_EVENTS.onBattleContinueState, {
            red: { isContinue: false },
            blue: { isContinue: false },
          });
        }
        if (msg.type === MessageType.REQUEST) {
          client.respond(msg.id, { code: 0 });
        }
        return;
      }

      default: {
        this.logger.warn('Unhandled KCP route', { route: msg.route, conv: client.conv });
        if (msg.type === MessageType.REQUEST) {
          client.respond(msg.id, { code: 0 });
        }
      }
    }
  }
}
