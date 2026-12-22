import assert from 'node:assert/strict';
import dgram from 'node:dgram';
import net from 'node:net';
import { describe, it } from 'node:test';
import { startServer } from '../src/index.js';
import { KcpSession } from '../src/protocol/kcp.js';
import {
  decodeMessage,
  encodeDataPackage,
  encodePackage,
  MessageType,
  PackageDecoder,
  PackageType,
  type PomeloMessage,
} from '../src/protocol/pomelo.js';
import { PUSH_EVENTS, ROUTES } from '../src/protocol/routes.js';

class TestTcpClient {
  private readonly socket: net.Socket;
  private readonly decoder = new PackageDecoder();
  private nextId = 1;
  private readonly pending = new Map<number, (msg: Record<string, unknown>) => void>();
  private readonly pushes: PomeloMessage[] = [];
  private readonly pushWaiters: Array<{
    route: string;
    resolve: (msg: PomeloMessage) => void;
  }> = [];

  private constructor(socket: net.Socket) {
    this.socket = socket;
    this.socket.on('data', (chunk) => {
      for (const pkt of this.decoder.push(chunk)) {
        if (pkt.type === PackageType.HANDSHAKE) {
          this.socket.write(encodePackage(PackageType.HANDSHAKE_ACK));
          const resolveHs = this.pending.get(-1);
          if (resolveHs) {
            this.pending.delete(-1);
            resolveHs(JSON.parse(pkt.body.toString('utf8')) as Record<string, unknown>);
          }
        } else if (pkt.type === PackageType.DATA) {
          const msg = decodeMessage(pkt.body);
          if (msg.type === MessageType.RESPONSE) {
            const cb = this.pending.get(msg.id);
            if (cb) {
              this.pending.delete(msg.id);
              cb(msg.body);
            }
          } else if (msg.type === MessageType.PUSH) {
            const idx = this.pushWaiters.findIndex((w) => w.route === msg.route);
            if (idx >= 0) {
              const [waiter] = this.pushWaiters.splice(idx, 1);
              waiter.resolve(msg);
            } else {
              this.pushes.push(msg);
            }
          }
        }
      }
    });
  }

  public static async connect(host: string, port: number): Promise<TestTcpClient> {
    const socket = await new Promise<net.Socket>((resolve, reject) => {
      const s = net.connect(port, host, () => resolve(s));
      s.once('error', reject);
    });
    const client = new TestTcpClient(socket);
    const hsResp = await new Promise<Record<string, unknown>>((resolve) => {
      client.pending.set(-1, resolve);
      socket.write(
        encodePackage(
          PackageType.HANDSHAKE,
          Buffer.from(JSON.stringify({ sys: { type: 'unity-socket', version: '0.3.0' }, user: {} })),
        ),
      );
    });
    assert.equal(hsResp.code, 200);
    return client;
  }

  public request(route: string, body: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`TCP request timeout: ${route}`));
      }, 3000);
      this.pending.set(id, (resp) => {
        clearTimeout(timer);
        resolve(resp);
      });
      this.socket.write(encodeDataPackage(MessageType.REQUEST, route, body, id));
    });
  }

  public waitForPush(route: string): Promise<PomeloMessage> {
    const existingIdx = this.pushes.findIndex((p) => p.route === route);
    if (existingIdx >= 0) {
      return Promise.resolve(this.pushes.splice(existingIdx, 1)[0]);
    }
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new Error(`TCP push timeout: ${route}`));
      }, 3000);
      this.pushWaiters.push({
        route,
        resolve: (msg) => {
          clearTimeout(timer);
          resolve(msg);
        },
      });
    });
  }

  public close(): void {
    this.socket.destroy();
  }
}

class TestKcpClient {
  private readonly socket: dgram.Socket;
  private readonly kcp: KcpSession;
  private readonly decoder = new PackageDecoder();
  private readonly timer: NodeJS.Timeout;
  private readonly epoch = Date.now();
  private nextId = 1;
  private readonly pending = new Map<number, (msg: Record<string, unknown>) => void>();
  public readonly pushes: PomeloMessage[] = [];
  private readonly pushWaiters: Array<{
    predicate: (msg: PomeloMessage) => boolean;
    resolve: (msg: PomeloMessage) => void;
  }> = [];

  private constructor(conv: number, host: string, port: number, socket: dgram.Socket) {
    this.socket = socket;
    this.kcp = new KcpSession(conv, (out) => {
      this.socket.send(out, port, host);
    });
    this.kcp.setNodelay(1, 10, 2, 1);
    this.kcp.setWndSize(64, 64);
    this.kcp.setMtu(512);

    this.socket.on('message', (msg) => {
      this.kcp.input(msg);
      let chunk: Buffer | null;
      while ((chunk = this.kcp.recv()) !== null) {
        for (const pkt of this.decoder.push(chunk)) {
          if (pkt.type === PackageType.HANDSHAKE) {
            this.sendRaw(encodePackage(PackageType.HANDSHAKE_ACK));
            const cb = this.pending.get(-1);
            if (cb) {
              this.pending.delete(-1);
              cb(JSON.parse(pkt.body.toString('utf8')) as Record<string, unknown>);
            }
          } else if (pkt.type === PackageType.DATA) {
            const decoded = decodeMessage(pkt.body);
            if (decoded.type === MessageType.RESPONSE) {
              const cb = this.pending.get(decoded.id);
              if (cb) {
                this.pending.delete(decoded.id);
                cb(decoded.body);
              }
            } else if (decoded.type === MessageType.PUSH) {
              this.pushes.push(decoded);
              for (let i = this.pushWaiters.length - 1; i >= 0; i--) {
                if (this.pushWaiters[i].predicate(decoded)) {
                  const [w] = this.pushWaiters.splice(i, 1);
                  w.resolve(decoded);
                }
              }
            }
          }
        }
      }
    });

    this.timer = setInterval(() => {
      this.kcp.update((Date.now() - this.epoch) >>> 0);
    }, 10);
  }

  private sendRaw(buf: Buffer): void {
    this.kcp.send(buf);
    this.kcp.flush((Date.now() - this.epoch) >>> 0);
  }

  public static async connect(conv: number, host: string, port: number): Promise<TestKcpClient> {
    const socket = dgram.createSocket('udp4');
    await new Promise<void>((resolve) => socket.bind(0, '127.0.0.1', () => resolve()));
    const client = new TestKcpClient(conv, host, port, socket);
    const hsResp = await new Promise<Record<string, unknown>>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('KCP handshake timeout')), 3000);
      client.pending.set(-1, (body) => {
        clearTimeout(timer);
        resolve(body);
      });
      client.sendRaw(
        encodePackage(
          PackageType.HANDSHAKE,
          Buffer.from(JSON.stringify({ sys: { type: 'unity-socket', version: '0.3.0' }, user: {} })),
        ),
      );
    });
    assert.equal(hsResp.code, 200);
    return client;
  }

  public request(route: string, body: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`KCP request timeout: ${route}`));
      }, 3000);
      this.pending.set(id, (resp) => {
        clearTimeout(timer);
        resolve(resp);
      });
      this.sendRaw(encodeDataPackage(MessageType.REQUEST, route, body, id));
    });
  }

  public notify(route: string, body: Record<string, unknown>): void {
    this.sendRaw(encodeDataPackage(MessageType.NOTIFY, route, body, 0));
  }

  public waitForPush(predicate: (msg: PomeloMessage) => boolean, label: string): Promise<PomeloMessage> {
    const hit = this.pushes.find(predicate);
    if (hit) return Promise.resolve(hit);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`KCP push timeout: ${label}`)), 4000);
      this.pushWaiters.push({
        predicate,
        resolve: (msg) => {
          clearTimeout(timer);
          resolve(msg);
        },
      });
    });
  }

  public async close(): Promise<void> {
    clearInterval(this.timer);
    await new Promise<void>((resolve) => this.socket.close(() => resolve()));
  }
}

describe('End-to-end 2-player online battle flow', () => {
  it('completes HTTP login -> TCP lobby room/ready -> UDP KCP lockstep -> SQLite battle record', async () => {
    const srv = await startServer({
      publicHost: '127.0.0.1',
      bindHost: '127.0.0.1',
      httpPort: 0,
      tcpPort: 0,
      kcpPort: 0,
      dbPath: ':memory:',
      frameIntervalMs: 30,
      logLevel: 'error',
    });

    const httpBase = `http://127.0.0.1:${srv.ports.http}`;
    let tcp1: TestTcpClient | undefined;
    let tcp2: TestTcpClient | undefined;
    let kcp1: TestKcpClient | undefined;
    let kcp2: TestKcpClient | undefined;

    try {
      // 1. HTTP passport / update / health
      const health = (await (await fetch(`${httpBase}/health`)).json()) as Record<string, unknown>;
      assert.equal(health.status, 'ok');

      const region = (await (await fetch(`${httpBase}/region`)).json()) as {
        code: number;
        platArr: Array<{ host: string }>;
      };
      assert.equal(region.code, 0);
      assert.equal(region.platArr.length, 1);

      const passport = (await (await fetch(`${httpBase}/?plat=16&ver=62&channelId=1`)).json()) as {
        code: number;
        authUrl: string;
      };
      assert.equal(passport.code, 0);
      assert.equal(passport.authUrl, httpBase);

      const update = (await (await fetch(`${httpBase}/gameUpdate`)).json()) as {
        resVersion: string;
        gameVersion: string;
      };
      assert.equal(update.resVersion, '0');
      assert.equal(update.gameVersion, '62');

      const md5Res = await fetch(`${httpBase}/res/Steam/664/ABMD5FileName.bytes`);
      assert.equal(md5Res.status, 200);
      assert.deepEqual(await md5Res.json(), {});

      const annRes = await fetch(`${httpBase}/announcement?channelId=8&deviceId=dev-p1`);
      assert.equal(annRes.status, 200);
      const annJson = (await annRes.json()) as { code: number; announcement: Array<{ autoopen: string }> };
      assert.equal(annJson.code, 0);
      assert.ok(annJson.announcement.length >= 1);
      assert.equal(annJson.announcement[0].autoopen, '0');

      const errLogRes = await fetch(`${httpBase}/errorLog`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify([{ logType: 1, log: 'test error log' }]),
      });
      assert.equal(errLogRes.status, 200);
      assert.deepEqual(await errLogRes.json(), { code: 0 });

      // 2. Two players login & selectServer
      const login1 = (await (await fetch(`${httpBase}/login?deviceId=dev-p1&accType=1`)).json()) as {
        code: number;
        userId: number;
      };
      const login2 = (await (await fetch(`${httpBase}/login?deviceId=dev-p2&accType=1`)).json()) as {
        code: number;
        userId: number;
      };
      assert.equal(login1.code, 0);
      assert.equal(login2.code, 0);
      assert.notEqual(login1.userId, login2.userId);

      const sel1 = (await (await fetch(`${httpBase}/selectServer?serverId=1&userId=${login1.userId}`)).json()) as {
        allow: boolean;
        connectorIp: string;
        connectorPort: number;
      };
      assert.equal(sel1.allow, true);
      assert.equal(sel1.connectorPort, srv.ports.tcp);

      // 3. Connect TCP Pomelo lobby and enter
      tcp1 = await TestTcpClient.connect(sel1.connectorIp, sel1.connectorPort);
      tcp2 = await TestTcpClient.connect(sel1.connectorIp, sel1.connectorPort);

      const entry1 = await tcp1.request(ROUTES.tcpEntry, { userId: login1.userId, deviceId: 'dev-p1' });
      const entry2 = await tcp2.request(ROUTES.tcpEntry, { userId: login2.userId, deviceId: 'dev-p2' });
      assert.equal(entry1.code, 0);
      assert.equal(entry2.code, 0);
      assert.ok(Array.isArray(entry1.heroInfo) && entry1.heroInfo.length === 10);
      assert.equal(typeof entry1.guideInfo, 'string');
      assert.ok((entry1.guideInfo as string).includes('-1'));
      assert.ok((entry1.guideInfo as string).includes('1'));
      assert.equal(typeof entry1.remindInfo, 'string');
      assert.equal(typeof entry1.comboInfo, 'string');
      assert.equal(typeof entry1.teachInfo, 'string');
      assert.ok((entry1.userInfo as { changeNameTimes: number }).changeNameTimes >= 1);
      assert.ok(Array.isArray(entry1.battleServers) && entry1.battleServers.length === 1);
      assert.equal(
        typeof (entry1.heroInfo as Array<{ equipedAnim: unknown }>)[0].equipedAnim,
        'object',
      );
      assert.notEqual(entry1.dobi, undefined);
      assert.equal((entry1.currency as Record<string, number>)['50004'], 99);

      // Verify setUserName increments changeNameTimes and pushes onUserInfoUpdate
      const initialChangeTimes = (entry1.userInfo as { changeNameTimes: number }).changeNameTimes;
      const userInfoPushPromise = tcp1.waitForPush('onUserInfoUpdate');
      const renameResp = await tcp1.request(ROUTES.setUserName, { userName: '测试大侠' });
      assert.equal(renameResp.code, 0);
      assert.equal(renameResp.userName, '测试大侠');
      assert.equal(renameResp.changeNameTimes, initialChangeTimes + 1);
      const userInfoPush = await userInfoPushPromise;
      const pushedInfo = userInfoPush.body.userInfo as { userName: string; changeNameTimes: number };
      assert.equal(pushedInfo.userName, '测试大侠');
      assert.equal(pushedInfo.changeNameTimes, initialChangeTimes + 1);

      // Verify closeKcpConn + KCP pingEntry/ping flow on conv = login1.userId
      const closeKcpResp = await tcp1.request(ROUTES.closeKcpConn, { name: 'cn-1' });
      assert.equal(closeKcpResp.code, 0);
      const kcpPing = await TestKcpClient.connect(login1.userId, '127.0.0.1', srv.ports.kcp);
      try {
        const pingEntryResp = await kcpPing.request(ROUTES.pingEntry, { userId: login1.userId });
        assert.equal(pingEntryResp.code, 0);
        const kcpPingResp = await kcpPing.request(ROUTES.ping, { ping: 33, netType: 2 });
        assert.equal(kcpPingResp.code, 0);
      } finally {
        await kcpPing.close();
      }

      // 4. Room creation, join, hero select, ready -> onStartLoading
      const createResp = await tcp1.request(ROUTES.createRoom, { battleMode: 1, type: 5 });
      assert.equal(createResp.code, 0);
      const roomId = Number(createResp.roomId);
      const conv = Number(createResp.conv);
      await tcp1.waitForPush(PUSH_EVENTS.onEnterRoom);

      const roomUpdatePromise = tcp1.waitForPush(PUSH_EVENTS.onRoomInfoUpdate);
      const joinResp = await tcp2.request(ROUTES.joinRoom, { roomId });
      assert.equal(joinResp.code, 0);
      await tcp2.waitForPush(PUSH_EVENTS.onEnterRoom);
      const roomUpdateMsg = await roomUpdatePromise;
      assert.equal(roomUpdateMsg.body.mode, undefined);

      await tcp1.request(ROUTES.chooseHero, { heroSkinIds: [10100, 0, 0] });
      await tcp2.request(ROUTES.chooseHero, { heroSkinIds: [10200, 0, 0] });

      const loading1 = tcp1.waitForPush(PUSH_EVENTS.onStartLoading);
      const loading2 = tcp2.waitForPush(PUSH_EVENTS.onStartLoading);
      await tcp1.request(ROUTES.ready, { isReady: true });
      await tcp2.request(ROUTES.ready, { isReady: true });
      const [startMsg1] = await Promise.all([loading1, loading2]);
      const pvpRed = startMsg1.body.red as { userInfo: { tagline: string }; arenaInfo: unknown; heroId: number };
      const pvpBlue = startMsg1.body.blue as { userInfo: { tagline: string }; arenaInfo: unknown; heroId: number };
      assert.equal(typeof pvpRed.userInfo.tagline, 'string');
      assert.equal(typeof pvpBlue.userInfo.tagline, 'string');
      assert.ok(pvpRed.arenaInfo);
      assert.ok(pvpBlue.arenaInfo);
      assert.equal(pvpRed.heroId, 10100);
      assert.equal(pvpBlue.heroId, 10200);

      await tcp1.request(ROUTES.updateLoadingState, { progress: 100 });
      await tcp2.request(ROUTES.updateLoadingState, { progress: 100 });

      // 5. Connect UDP KCP Pomelo battle server & lockstep frame sync
      kcp1 = await TestKcpClient.connect(conv, '127.0.0.1', srv.ports.kcp);
      kcp2 = await TestKcpClient.connect(conv, '127.0.0.1', srv.ports.kcp);

      const prep1 = kcp1.waitForPush((m) => m.route === PUSH_EVENTS.onBattlePrepare, 'p1 prepare');
      const prep2 = kcp2.waitForPush((m) => m.route === PUSH_EVENTS.onBattlePrepare, 'p2 prepare');

      const kEntry1 = await kcp1.request(ROUTES.kcpEntry, { userId: login1.userId });
      const kEntry2 = await kcp2.request(ROUTES.kcpEntry, { userId: login2.userId });
      assert.equal(kEntry1.code, 0);
      assert.equal(kEntry2.code, 0);
      assert.equal(kEntry1.continueWaitSecond, 10);

      await Promise.all([prep1, prep2]);

      const pingResp = await kcp1.request(ROUTES.ping, { ping: 25, netType: 2 });
      assert.equal(pingResp.code, 0);

      // Submit frame inputs from both players and confirm broadcast
      kcp1.notify(ROUTES.frameRoleKeyData, { f: [101] });
      kcp2.notify(ROUTES.frameRoleKeyData, { f: [202] });

      const hasBothInputs = (m: PomeloMessage): boolean => {
        if (m.route !== PUSH_EVENTS.onFrameRolesKeyData) return false;
        const k = m.body.k as Array<{ f: number[] }> | undefined;
        return Boolean(k && k[0]?.f?.includes(101) && k[1]?.f?.includes(202));
      };
      const [sync1, sync2] = await Promise.all([
        kcp1.waitForPush(hasBothInputs, 'p1 frame sync'),
        kcp2.waitForPush(hasBothInputs, 'p2 frame sync'),
      ]);
      assert.equal(sync1.body.i, sync2.body.i);

      // 6. End battle and verify persistence in SQLite
      const end1 = kcp1.waitForPush((m) => m.route === PUSH_EVENTS.onBattleEnd, 'p1 battle end');
      const end2 = kcp2.waitForPush((m) => m.route === PUSH_EVENTS.onBattleEnd, 'p2 battle end');
      await kcp1.request(ROUTES.battleEnd, {
        gameResultState: 1,
        red: { hp: 80 },
        blue: { hp: 0 },
      });
      const [endMsg1] = await Promise.all([end1, end2]);
      assert.equal(endMsg1.body.winnerUserId, login1.userId);

      const records = srv.battles.listByUser(login1.userId);
      assert.equal(records.length, 1);
      assert.equal(records[0].winnerUserId, login1.userId);
      assert.ok(records[0].frames.length >= 1);

      const updatedP1 = srv.users.findById(login1.userId)!;
      assert.equal(updatedP1.arenaInfo.eloScore, 1020);
    } finally {
      tcp1?.close();
      tcp2?.close();
      await kcp1?.close();
      await kcp2?.close();
      await srv.stop();
    }
  });

  it('supports adventure story progress, world/friend chat, widelyInvite, and full friend invite flow', async () => {
    const srv = await startServer({
      publicHost: '127.0.0.1',
      bindHost: '127.0.0.1',
      httpPort: 0,
      tcpPort: 0,
      kcpPort: 0,
      dbPath: ':memory:',
      frameIntervalMs: 30,
      logLevel: 'error',
    });

    const httpBase = `http://127.0.0.1:${srv.ports.http}`;
    let tcp1: TestTcpClient | undefined;
    let tcp2: TestTcpClient | undefined;
    let tcp1Reload: TestTcpClient | undefined;

    try {
      const login1 = (await (await fetch(`${httpBase}/login?deviceId=social-p1&accType=1`)).json()) as {
        userId: number;
      };
      const login2 = (await (await fetch(`${httpBase}/login?deviceId=social-p2&accType=1`)).json()) as {
        userId: number;
      };

      tcp1 = await TestTcpClient.connect('127.0.0.1', srv.ports.tcp);
      tcp2 = await TestTcpClient.connect('127.0.0.1', srv.ports.tcp);

      const entry1 = await tcp1.request(ROUTES.tcpEntry, { userId: login1.userId, deviceId: 'social-p1' });
      const entry2 = await tcp2.request(ROUTES.tcpEntry, { userId: login2.userId, deviceId: 'social-p2' });
      assert.equal(entry1.code, 0);
      assert.equal(entry2.code, 0);
      assert.ok(Array.isArray(entry1.storyInfo));
      assert.ok(typeof entry1.friend === 'object' && entry1.friend !== null);

      // 1. Adventure / Story Mode: stageStart -> stageClear -> onStoryInfo -> persists on re-entry
      const storyPushPromise = tcp1.waitForPush(PUSH_EVENTS.onStoryInfo);
      const startResp = await tcp1.request(ROUTES.stageStart, { heroId: 10000, stageId: 4001, grade: 2 });
      assert.equal(startResp.code, 0);
      const clearResp = await tcp1.request(ROUTES.stageClear, { stageId: 4001, isWin: true });
      assert.equal(clearResp.code, 0);
      const storyPush = await storyPushPromise;
      const pushedStories = storyPush.body.storyInfo as Array<{
        heroId: number;
        stageInfo: Array<{ stageId: number; grade: number }>;
      }>;
      assert.deepEqual(pushedStories, [{ heroId: 10000, stageInfo: [{ stageId: 4001, grade: 2 }] }]);

      // 2. Lobby World Chat & widelyInvite
      const worldChat1 = tcp1.waitForPush(PUSH_EVENTS.onChatInfo);
      const worldChat2 = tcp2.waitForPush(PUSH_EVENTS.onChatInfo);
      const sendWorldResp = await tcp1.request(ROUTES.sendChatInfo, { chId: 1, content: '大家好！' });
      assert.equal(sendWorldResp.code, 0);
      const [wc1, wc2] = await Promise.all([worldChat1, worldChat2]);
      const wc1Channels = wc1.body.chatInfo as Array<{
        chId: number;
        chKey: string;
        chatArr: Array<{ chat: { chatTypeId: number; params: Array<string | number>; timestamp: number } }>;
      }>;
      assert.equal(wc1Channels[0].chId, 1);
      assert.equal(wc1Channels[0].chKey, '1');
      assert.deepEqual(wc1Channels[0].chatArr[0].chat.params, ['大家好！']);
      assert.ok(wc1Channels[0].chatArr[0].chat.timestamp < 1e11);
      assert.ok(entry1.userStatInfo !== undefined);
      assert.equal(
        (wc2.body.chatInfo as Array<{ chId: number }>)[0].chId,
        1,
      );

      const userCountResp = await tcp1.request(ROUTES.getUserCount, {});
      assert.equal(userCountResp.code, 0);
      assert.equal((userCountResp.userCount as { totalUserCount: number }).totalUserCount, 2);

      const latestWorld = await tcp2.request(ROUTES.getLatestChatMsgId, { chId: 1 });
      assert.equal(latestWorld.code, 0);
      assert.ok(Number(latestWorld.chatMsgId) >= 1);

      // Re-fetching with no new messages should NOT push duplicate onChatInfo
      const histResp = await tcp2.request(ROUTES.getChatInfo, { chIds: [1] });
      assert.equal(histResp.code, 0);

      const createResp = await tcp1.request(ROUTES.createRoom, { battleMode: 1, type: 5 });
      assert.equal(createResp.code, 0);
      const roomId = Number(createResp.roomId);
      await tcp1.waitForPush(PUSH_EVENTS.onEnterRoom);

      const inviteBroadcast1Promise = tcp1.waitForPush(PUSH_EVENTS.onChatInfo);
      const inviteBroadcastPromise = tcp2.waitForPush(PUSH_EVENTS.onChatInfo);
      const widelyResp = await tcp1.request(ROUTES.widelyInvite, {});
      assert.equal(widelyResp.code, 0);
      const [, inviteBroadcast] = await Promise.all([
        inviteBroadcast1Promise,
        inviteBroadcastPromise,
      ]);
      const inviteChat = (
        inviteBroadcast.body.chatInfo as Array<{
          chatArr: Array<{ chat: { chatTypeId: number; params: Array<string | number> } }>;
        }>
      )[0].chatArr[0].chat;
      assert.equal(inviteChat.chatTypeId, 2);
      assert.deepEqual(inviteChat.params, [roomId, roomId]);

      // 3. Friend System: apply -> approve -> private chat -> friend fight invite -> reply -> join room
      const applyPushPromise = tcp2.waitForPush(PUSH_EVENTS.onFriendApply);
      const applyResp = await tcp1.request(ROUTES.applyForFriend, { userId: login2.userId });
      assert.equal(applyResp.code, 0);
      const applyPush = await applyPushPromise;
      assert.equal(
        (applyPush.body.applyInfo as Array<{ userId: number }>)[0].userId,
        login1.userId,
      );

      const rmApplyPromise = tcp2.waitForPush(PUSH_EVENTS.onRemoveFriendInfo);
      const addFriend1Promise = tcp1.waitForPush(PUSH_EVENTS.onFriendInfo);
      const addFriend2Promise = tcp2.waitForPush(PUSH_EVENTS.onFriendInfo);
      const approveResp = await tcp2.request(ROUTES.approveFriendApplication, {
        userId: login1.userId,
        isAccept: true,
      });
      assert.equal(approveResp.code, 0);
      const [rmApply, af1, af2] = await Promise.all([rmApplyPromise, addFriend1Promise, addFriend2Promise]);
      assert.equal((rmApply.body.applyInfo as Array<{ userId: number }>)[0].userId, login1.userId);
      assert.equal((af1.body.friendInfo as Array<{ userId: number; offlineTimestamp: number }>)[0].offlineTimestamp, -1);
      assert.equal((af2.body.friendInfo as Array<{ userId: number }>)[0].userId, login1.userId);

      // Private friend chat (chId: 2)
      const pm1Promise = tcp1.waitForPush(PUSH_EVENTS.onChatInfo);
      const pm2Promise = tcp2.waitForPush(PUSH_EVENTS.onChatInfo);
      const pmResp = await tcp1.request(ROUTES.sendChatInfo, {
        chId: 2,
        receiverUid: login2.userId,
        content: '来一把',
      });
      assert.equal(pmResp.code, 0);
      const [pm1, pm2] = await Promise.all([pm1Promise, pm2Promise]);
      const expectedKey = `${Math.min(login1.userId, login2.userId)}_${Math.max(login1.userId, login2.userId)}`;
      assert.equal((pm1.body.chatInfo as Array<{ chKey: string }>)[0].chKey, expectedKey);
      assert.equal((pm2.body.chatInfo as Array<{ chKey: string }>)[0].chKey, expectedKey);

      // Friend fight invite & accept (replyInvitation has NO roomId, matching client Lua)
      const invTargetPromise = tcp2.waitForPush(PUSH_EVENTS.onInvitation);
      const invSenderPromise = tcp1.waitForPush(PUSH_EVENTS.onInvitation);
      const invResp = await tcp1.request(ROUTES.sendInvitation, { userId: login2.userId });
      assert.equal(invResp.code, 0);
      const [invTarget, invSender] = await Promise.all([invTargetPromise, invSenderPromise]);
      assert.equal(
        (invTarget.body.senderArr as Array<{ userId: number; roomId: number }>)[0].roomId,
        roomId,
      );
      assert.equal(
        (invSender.body.receiverArr as Array<{ userId: number }>)[0].userId,
        login2.userId,
      );

      const rmInv1Promise = tcp1.waitForPush(PUSH_EVENTS.onRemoveInvitation);
      const rmInv2Promise = tcp2.waitForPush(PUSH_EVENTS.onRemoveInvitation);
      const joinPushPromise = tcp2.waitForPush(PUSH_EVENTS.onEnterRoom);
      const replyResp = await tcp2.request(ROUTES.replyInvitation, {
        userId: login1.userId,
        isAccept: true,
      });
      assert.equal(replyResp.code, 0);
      await Promise.all([rmInv1Promise, rmInv2Promise]);
      const joinPush = await joinPushPromise;
      assert.equal(joinPush.body.roomId, roomId);

      // Re-enter tcp1 to confirm storyInfo persistence
      tcp1.close();
      tcp1 = undefined;
      tcp1Reload = await TestTcpClient.connect('127.0.0.1', srv.ports.tcp);
      const reloaded = await tcp1Reload.request(ROUTES.tcpEntry, {
        userId: login1.userId,
        deviceId: 'social-p1',
      });
      assert.deepEqual(reloaded.storyInfo, [
        { heroId: 10000, stageInfo: [{ stageId: 4001, grade: 2 }] },
      ]);
      assert.equal(
        ((reloaded.friend as { friendInfo: Array<{ userId: number }> }).friendInfo)[0].userId,
        login2.userId,
      );
    } finally {
      tcp1?.close();
      tcp2?.close();
      tcp1Reload?.close();
      await srv.stop();
    }
  });

  it('supports ranking, mail, achievements, shop, check-in, custom avatar upload, reports, and gated admin ban', async () => {
    const srv = await startServer({
      publicHost: '127.0.0.1',
      bindHost: '127.0.0.1',
      httpPort: 0,
      tcpPort: 0,
      kcpPort: 0,
      dbPath: ':memory:',
      adminToken: 'test-secret-token',
      logLevel: 'error',
    });

    const httpBase = `http://127.0.0.1:${srv.ports.http}`;
    let tcp1: TestTcpClient | undefined;
    try {
      const login1 = (await (await fetch(`${httpBase}/login?deviceId=full-p1&accType=1`)).json()) as {
        userId: number;
      };
      const login2 = (await (await fetch(`${httpBase}/login?deviceId=full-p2&accType=1`)).json()) as {
        userId: number;
      };

      tcp1 = await TestTcpClient.connect('127.0.0.1', srv.ports.tcp);
      const entry = await tcp1.request(ROUTES.tcpEntry, { userId: login1.userId, deviceId: 'full-p1' });
      assert.equal(entry.code, 0);

      // 1. Welcome mail -> read -> claim -> delete
      const mails = entry.mails as Array<{ mailId: number; isUnread: boolean; isReceived: boolean }>;
      assert.ok(mails.length >= 1);
      const welcomeMailId = mails[0].mailId;
      assert.equal(mails[0].isUnread, true);
      assert.equal((await tcp1.request(ROUTES.readMail, { mailId: welcomeMailId })).code, 0);
      assert.equal((await tcp1.request(ROUTES.receiveMailAttachment, { mailId: welcomeMailId })).code, 0);
      assert.equal((await tcp1.request(ROUTES.deleteMail, { mailId: welcomeMailId })).code, 0);

      // 2. Achievement claim + show slot + unlock slot
      const achClaim = await tcp1.request(ROUTES.receiveReward, { id: 101 });
      assert.equal(achClaim.code, 0);
      assert.equal(srv.meta.getOrCreate(login1.userId).achievement.achievePoint, 1);
      assert.equal((await tcp1.request(ROUTES.equipShowSlot, { achieveShowSlotList: [101] })).code, 0);
      assert.equal((await tcp1.request(ROUTES.unlockAchieveShowSlot, {})).code, 0);
      assert.equal(srv.meta.getOrCreate(login1.userId).achievement.unlockShowSlot, 2);

      // 3. 7-day check-in
      assert.equal((await tcp1.request(ROUTES.receiveReward, { type: 9, id: 1 })).code, 0);
      assert.equal(srv.meta.getOrCreate(login1.userId).dailyInfo.checkInAcitivty, true);

      // 4. Shop catalog + buyItem (client omits price) + buyItems + avatars + ornaments + UI anim
      const shopInfo = entry.shopInfo as {
        hero: unknown[];
        heroSkin: unknown[];
        heroAnim: unknown[];
        emoji: unknown[];
        ornaments: unknown[];
      };
      assert.ok(shopInfo.hero.length >= 10);
      assert.ok(shopInfo.heroSkin.length >= 30);
      assert.ok(shopInfo.emoji.length >= 40);
      assert.ok(shopInfo.ornaments.length >= 15);
      const heroPushPromise = tcp1.waitForPush(PUSH_EVENTS.onHeroInfoUpdate);
      const buyResp = await tcp1.request(ROUTES.buyItem, { itemId: 10001, currencyId: 50002 });
      assert.equal(buyResp.code, 0);
      assert.ok((buyResp.heroSkinInfo as Array<{ heroSkinId: number }>).some((x) => x.heroSkinId === 10001));
      const heroPush = await heroPushPromise;
      // Must NOT include heroAnimInfo when buying a skin (crashes UIHeroSkinView.lua:114 nil AnimWrap)
      assert.equal(heroPush.body.heroAnimInfo, undefined);
      assert.ok(Array.isArray(heroPush.body.heroSkinInfo));
      // Buying a base hero (e.g. 11000) sends heroInfo only (no heroAnimInfo)
      const baseHeroPushPromise = tcp1.waitForPush(PUSH_EVENTS.onHeroInfoUpdate);
      const buyHero = await tcp1.request(ROUTES.buyItem, { itemId: 11000, currencyId: 50001 });
      assert.equal(buyHero.code, 0);
      const baseHeroPush = await baseHeroPushPromise;
      assert.equal(baseHeroPush.body.heroAnimInfo, undefined);
      assert.ok(Array.isArray(baseHeroPush.body.heroInfo));
      assert.equal((baseHeroPush.body.heroInfo as Array<{ equipedAnim?: unknown }>)[0].equipedAnim, undefined);
      const buyEmoji = await tcp1.request(ROUTES.buyItem, { itemId: 61001, currencyId: 50001 });
      assert.equal(buyEmoji.code, 0);
      assert.ok((buyEmoji.emojiInfo as Array<{ emojiId: number }>).some((x) => x.emojiId === 61001));
      const buyOrn = await tcp1.request(ROUTES.buyItems, { items: [{ itemId: 110201, currencyId: 50002 }] });
      assert.equal(buyOrn.code, 0);
      assert.ok((buyOrn.ornamentsInfo as Array<{ oid: number }>).some((x) => x.oid === 110201));
      assert.equal((await tcp1.request(ROUTES.buySysAvatar, { avatarId: 30002 })).code, 0);
      assert.equal((await tcp1.request(ROUTES.buySysAvatarFrame, { frameId: 40002 })).code, 0);
      assert.equal((await tcp1.request(ROUTES.equipOrnament, { heroId: 10000, oids: [110201] })).code, 0);
      assert.equal((await tcp1.request(ROUTES.editUIAnimSetting, { '1': 81001 })).code, 0);

      // 5. Ranking & leaderboard
      const rankInit = await tcp1.request(ROUTES.initRankingInfo, {});
      assert.equal(rankInit.code, 0);
      const rankArr = rankInit.rankingInfo as Array<{ skillPoint: number; maxSkillPoint: number; activeValue: number }>;
      assert.ok(Array.isArray(rankArr) && rankArr.length === 1);
      assert.equal(typeof rankArr[0].skillPoint, 'number');
      assert.ok(rankArr[0].maxSkillPoint > 0);
      assert.equal(typeof rankArr[0].activeValue, 'number');
      const topResp = await tcp1.request(ROUTES.getTopInfo, { types: [1, 3, 4, 5] });
      assert.equal(topResp.code, 0);
      assert.equal((topResp.tops as unknown[]).length, 4);

      // 6. Custom avatar upload & serve
      const fakePng = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
      const upInit = await tcp1.request(ROUTES.uploadCustomAvatar, {});
      assert.equal(upInit.code, 0);
      const upRes = await fetch(`${httpBase}/uploadAvatar?userId=${login1.userId}&name=test_av1.png`, {
        method: 'POST',
        body: fakePng,
      });
      assert.equal(upRes.status, 200);
      const getAv = await fetch(`${httpBase}/avatars/test_av1.png`);
      assert.equal(getAv.status, 200);
      assert.deepEqual(Buffer.from(await getAv.arrayBuffer()), fakePng);
      const avOk = await tcp1.request(ROUTES.uploadCustomAvatarSuccess, { customAvatarName: 'test_av1.png' });
      assert.equal(avOk.code, 0);
      assert.equal((avOk.avatarInfo as { avatar: { type: number } }).avatar.type, 2);

      // 7. Report & gated admin ban
      assert.equal((await tcp1.request(ROUTES.tipOff, { userId: login2.userId, reason: 'spam' })).code, 0);
      assert.equal(
        (await tcp1.request(ROUTES.forbidManageAdd, { userId: login2.userId, action: 'ban' })).code,
        403,
      );
      assert.equal(
        (
          await tcp1.request(ROUTES.forbidManageAdd, {
            adminToken: 'test-secret-token',
            userId: login2.userId,
            action: 'ban',
            reason: 'test',
          })
        ).code,
        0,
      );
      const bannedLogin = (await (
        await fetch(`${httpBase}/login?deviceId=full-p2&accType=1`)
      ).json()) as { code: number };
      assert.equal(bannedLogin.code, 403);
    } finally {
      tcp1?.close();
      await srv.stop();
    }
  });

  it('backfills AI bots for fast match and ranked match when no human opponent joins', async () => {
    const srv = await startServer({
      publicHost: '127.0.0.1',
      bindHost: '127.0.0.1',
      httpPort: 0,
      tcpPort: 0,
      kcpPort: 0,
      dbPath: ':memory:',
      matchAiTimeoutMs: 80,
      logLevel: 'error',
    });

    const httpBase = `http://127.0.0.1:${srv.ports.http}`;
    let tcp1: TestTcpClient | undefined;
    try {
      const login1 = (await (await fetch(`${httpBase}/login?deviceId=ai-p1&accType=1`)).json()) as {
        userId: number;
      };
      tcp1 = await TestTcpClient.connect('127.0.0.1', srv.ports.tcp);
      await tcp1.request(ROUTES.tcpEntry, { userId: login1.userId, deviceId: 'ai-p1' });

      // 1. Ranked Match (battleType=6) -> AI_4 backfill -> ready -> startLoading -> matchAiEnd updates stars
      const rankedRoomPromise = tcp1.waitForPush(PUSH_EVENTS.onEnterRoom);
      const findRanked = await tcp1.request(ROUTES.findMatch, { battleType: 6, mode: 1 });
      assert.equal(findRanked.code, 0);
      assert.equal(findRanked.matched, false);

      const rankedRoom = await rankedRoomPromise;
      const rankedRed = rankedRoom.body.red as { userInfo: { tagline: string }; arenaInfo: unknown };
      const rankedBlue = rankedRoom.body.blue as {
        aiLevel: string;
        isReady: boolean;
        userId: number;
        heroId: number;
        userInfo: { tagline: string };
        arenaInfo: unknown;
      };
      assert.equal(rankedBlue.aiLevel, 'AI_4');
      assert.equal(rankedBlue.isReady, true);
      assert.ok(rankedBlue.userId >= 900001);
      assert.ok(rankedBlue.heroId > 0);
      assert.equal(typeof rankedRed.userInfo.tagline, 'string');
      assert.equal(typeof rankedBlue.userInfo.tagline, 'string');
      assert.ok(rankedRed.arenaInfo);
      assert.ok(rankedBlue.arenaInfo);

      await tcp1.request(ROUTES.chooseHero, { heroSkinIds: [10000, 0, 0] });
      const loadingPromise = tcp1.waitForPush(PUSH_EVENTS.onStartLoading);
      await tcp1.request(ROUTES.ready, { isReady: true });
      await loadingPromise;

      const endPromise = tcp1.waitForPush(PUSH_EVENTS.onBattleEnd);
      const leavePromise = tcp1.waitForPush(PUSH_EVENTS.onLeaveBattle);
      // GameResultState.LeftWin = 2
      const aiEndResp = await tcp1.request(ROUTES.matchAiEnd, {
        grsArr: [2, 2],
        red: { battleHighlightIds: [1] },
        blue: {},
      });
      assert.equal(aiEndResp.code, 0);
      const endMsg = await endPromise;
      assert.equal(endMsg.body.gameResultState, 2);
      assert.equal(endMsg.body.winnerUserId, login1.userId);
      assert.deepEqual(endMsg.body.battleHighlightIds, [1]);
      const rankRec = srv.rankings.getOrCreate(login1.userId);
      assert.equal(rankRec.stars, 1);
      assert.equal(rankRec.inningCount, 1);
      assert.equal(rankRec.inningWinCount, 1);
      const leaveMsg = await leavePromise;
      assert.equal(leaveMsg.body.to, 1);

      // 1b. Ranked Match loss (GameResultState.RightWin = 3) decrements stars
      const lossRoomPromise = tcp1.waitForPush(PUSH_EVENTS.onEnterRoom);
      await tcp1.request(ROUTES.findMatch, { battleType: 6, mode: 1 });
      await lossRoomPromise;
      const lossEndPromise = tcp1.waitForPush(PUSH_EVENTS.onBattleEnd);
      await tcp1.request(ROUTES.matchAiEnd, { grsArr: [3, 3], red: {}, blue: {} });
      const lossEnd = await lossEndPromise;
      assert.equal(lossEnd.body.gameResultState, 3);
      assert.notEqual(lossEnd.body.winnerUserId, login1.userId);
      assert.equal(srv.rankings.getOrCreate(login1.userId).stars, 0);
      assert.equal(srv.rankings.getOrCreate(login1.userId).inningCount, 2);
      assert.equal(srv.rankings.getOrCreate(login1.userId).inningWinCount, 1);

      // 2. Fast Match (battleType=4) -> AI_2 backfill
      const fastRoomPromise = tcp1.waitForPush(PUSH_EVENTS.onEnterRoom);
      await tcp1.request(ROUTES.findMatch, { battleType: 4, mode: 1 });
      const fastRoom = await fastRoomPromise;
      assert.equal((fastRoom.body.blue as { aiLevel: string }).aiLevel, 'AI_2');
      await tcp1.request(ROUTES.leaveRoom, {});
    } finally {
      tcp1?.close();
      await srv.stop();
    }
  });
});
