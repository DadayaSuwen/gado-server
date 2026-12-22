import net, { type AddressInfo, type Socket } from 'node:net';
import type { Logger, ServerConfig } from '../config.js';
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

export interface LobbySession {
  readonly id: number;
  readonly socket: Socket;
  userId: number | null;
  deviceId: string | null;
  roomId: number | null;
  handshakeDone: boolean;
  lastActiveAt: number;
  lastWorldChatMsgId: number;
  lastFriendChatMsgId: number;
  push(route: string, body: Record<string, unknown>): void;
  respond(msgId: number, body: Record<string, unknown>): void;
  close(): void;
}

export type RouteHandler = (
  session: LobbySession,
  msg: PomeloMessage,
) => Promise<Record<string, unknown> | void> | Record<string, unknown> | void;

export class LobbyServer {
  public readonly server: net.Server;
  private nextSessionId = 1;
  private readonly sessions = new Map<number, LobbySession>();
  private readonly userSessions = new Map<number, LobbySession>();
  private readonly handlers = new Map<string, RouteHandler>();
  private closing = false;

  constructor(
    private readonly config: ServerConfig,
    private readonly logger: Logger,
  ) {
    this.server = net.createServer((socket) => this.handleConnection(socket));
  }

  public registerHandler(route: string, handler: RouteHandler): void {
    this.handlers.set(route, handler);
  }

  public bindUser(session: LobbySession, userId: number): void {
    const prev = this.userSessions.get(userId);
    if (prev && prev.id !== session.id) {
      this.logger.info('Replacing existing session for user', { userId, oldSessionId: prev.id });
      prev.close();
    }
    session.userId = userId;
    this.userSessions.set(userId, session);
  }

  public getSessionByUserId(userId: number): LobbySession | undefined {
    return this.userSessions.get(userId);
  }

  public pushToUser(userId: number, route: string, body: Record<string, unknown>): boolean {
    const session = this.userSessions.get(userId);
    if (!session) return false;
    session.push(route, body);
    return true;
  }

  public broadcast(route: string, body: Record<string, unknown>, excludeUserId?: number): void {
    for (const [uid, session] of this.userSessions.entries()) {
      if (uid !== excludeUserId) {
        session.push(route, body);
      }
    }
  }

  public forEachOnlineSession(cb: (session: LobbySession) => void): void {
    for (const session of this.userSessions.values()) {
      cb(session);
    }
  }

  public get onlineUserCount(): number {
    return this.userSessions.size;
  }

  public get connectedSessionCount(): number {
    return this.sessions.size;
  }

  public async listen(): Promise<number> {
    await new Promise<void>((resolve, reject) => {
      this.server.once('error', reject);
      this.server.listen(this.config.tcpPort, this.config.bindHost, () => {
        this.server.removeListener('error', reject);
        resolve();
      });
    });
    const addr = this.server.address() as AddressInfo;
    this.logger.info('Pomelo TCP lobby listening', {
      host: this.config.bindHost,
      port: addr.port,
    });
    return addr.port;
  }

  public async close(): Promise<void> {
    this.closing = true;
    for (const session of this.sessions.values()) {
      session.close();
    }
    this.sessions.clear();
    this.userSessions.clear();
    await new Promise<void>((resolve) => {
      this.server.close(() => resolve());
    });
  }

  private handleConnection(socket: Socket): void {
    socket.setNoDelay(true);
    const id = this.nextSessionId++;
    const decoder = new PackageDecoder();

    const session: LobbySession = {
      id,
      socket,
      userId: null,
      deviceId: null,
      roomId: null,
      handshakeDone: false,
      lastActiveAt: Date.now(),
      lastWorldChatMsgId: 0,
      lastFriendChatMsgId: 0,
      push: (route, body) => {
        if (!socket.destroyed) {
          socket.write(encodeDataPackage(MessageType.PUSH, route, body, 0));
        }
      },
      respond: (msgId, body) => {
        if (!socket.destroyed) {
          socket.write(encodeDataPackage(MessageType.RESPONSE, '', body, msgId));
        }
      },
      close: () => {
        if (!socket.destroyed) {
          socket.destroy();
        }
      },
    };

    this.sessions.set(id, session);
    this.logger.debug('TCP client connected', { sessionId: id, remote: socket.remoteAddress });

    socket.on('data', (chunk: Buffer) => {
      session.lastActiveAt = Date.now();
      let packets;
      try {
        packets = decoder.push(chunk);
      } catch (err) {
        this.logger.warn('Pomelo TCP decode error', {
          sessionId: id,
          error: err instanceof Error ? err.message : String(err),
        });
        session.close();
        return;
      }

      for (const pkt of packets) {
        switch (pkt.type) {
          case PackageType.HANDSHAKE:
            socket.write(encodeHandshakeResponse(this.config.heartbeatIntervalSec));
            break;
          case PackageType.HANDSHAKE_ACK:
            session.handshakeDone = true;
            break;
          case PackageType.HEARTBEAT:
            socket.write(encodePackage(PackageType.HEARTBEAT));
            break;
          case PackageType.TEST:
            socket.write(encodePackage(PackageType.TEST));
            break;
          case PackageType.DATA:
            void this.dispatchMessage(session, pkt.body);
            break;
          default:
            break;
        }
      }
    });

    const onDisconnect = (): void => {
      this.sessions.delete(id);
      if (session.userId !== null && this.userSessions.get(session.userId)?.id === id) {
        this.userSessions.delete(session.userId);
      }
      if (!this.closing) {
        this.onDisconnectCallback?.(session);
      }
      this.logger.debug('TCP client disconnected', { sessionId: id, userId: session.userId });
    };

    socket.on('close', onDisconnect);
    socket.on('error', () => {
      // handled by 'close'
    });
  }

  private onDisconnectCallback?: (session: LobbySession) => void;

  public onDisconnect(cb: (session: LobbySession) => void): void {
    this.onDisconnectCallback = cb;
  }

  private async dispatchMessage(session: LobbySession, body: Buffer): Promise<void> {
    let msg: PomeloMessage;
    try {
      msg = decodeMessage(body);
    } catch (err) {
      this.logger.warn('Invalid Pomelo message payload', {
        sessionId: session.id,
        error: err instanceof Error ? err.message : String(err),
      });
      return;
    }

    const handler = this.handlers.get(msg.route);
    if (!handler) {
      this.logger.warn('Unhandled TCP route (returning default code:0)', { route: msg.route });
      if (msg.type === MessageType.REQUEST) {
        session.respond(msg.id, { code: 0 });
      }
      return;
    }

    try {
      const result = await handler(session, msg);
      if (msg.type === MessageType.REQUEST) {
        session.respond(msg.id, result ?? { code: 0 });
      }
    } catch (err) {
      this.logger.error('TCP handler threw error', {
        route: msg.route,
        error: err instanceof Error ? err.message : String(err),
      });
      if (msg.type === MessageType.REQUEST) {
        session.respond(msg.id, { code: 500, errMsg: '服务器内部错误' });
      }
    }
  }
}
