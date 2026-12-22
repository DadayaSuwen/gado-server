import type { Logger, ServerConfig } from '../config.js';
import type { UserRecord, UserRepository } from '../db/repositories/types.js';
import { DEFAULT_HERO_IDS } from '../db/repositories/userRepo.js';
import type { KcpBattleServer } from '../kcp/server.js';
import { PUSH_EVENTS } from '../protocol/routes.js';
import type { LobbyServer } from './session.js';

const BOT_PROFILES = [
  { name: '隔壁的少年要逆天', head: 30001, headbox: 40001 },
  { name: '有为青年本少爷', head: 30003, headbox: 40001 },
  { name: '锡纸上燃烧青春', head: 30004, headbox: 40001 },
  { name: '嗯哼少年', head: 30005, headbox: 40001 },
  { name: '奇奇怪怪', head: 30006, headbox: 40001 },
  { name: '人亡深海', head: 30007, headbox: 40001 },
  { name: '素手布衣', head: 30002, headbox: 40001 },
  { name: '梦魇如花', head: 30004, headbox: 40001 },
];

export interface RoomSlot {
  userId?: number;
  userInfo?: {
    userId: number;
    userName: string;
    level: number;
    exp: number;
    vipGrade: number;
    tagline: string;
    changeNameTimes?: number;
  };
  avatarInfo?: UserRecord['avatarInfo'];
  arenaInfo?: UserRecord['arenaInfo'];
  heroId?: number;
  heroSkinIds: number[];
  heroSkinColors: number[];
  isReady: boolean;
  loadingProgress: number;
  aiLevel?: string;
}

export interface RoomState {
  roomId: number;
  type: number; // 4=Fast_Match, 5=Friend_Match, 6=Ranking_Match
  mode: number; // 1=1v1, 3=3v3
  scene: string;
  red: RoomSlot;
  blue: RoomSlot;
  kcpIp: string;
  kcpPort: number;
  conv: number;
  loadingStarted: boolean;
  isAiRoom?: boolean;
  createdAt: number;
}

function emptySlot(): RoomSlot {
  return {
    heroSkinIds: [0, 0, 0],
    heroSkinColors: [1, 1, 1],
    isReady: false,
    loadingProgress: 0,
  };
}

function userToSlot(user: UserRecord): RoomSlot {
  return {
    userId: user.userId,
    userInfo: {
      userId: user.userId,
      userName: user.userName,
      level: user.level,
      exp: user.exp,
      vipGrade: user.vipGrade,
      tagline: user.tagline,
      changeNameTimes: user.changeNameTimes,
    },
    avatarInfo: user.avatarInfo,
    arenaInfo: user.arenaInfo,
    heroId: 0,
    heroSkinIds: [0, 0, 0],
    heroSkinColors: [1, 1, 1],
    isReady: false,
    loadingProgress: 0,
  };
}

export class RoomManager {
  private nextRoomId = 1001;
  private nextConv = 100001;
  private nextBotId = 900001;
  private readonly rooms = new Map<number, RoomState>();
  private readonly userRoom = new Map<number, number>();
  private readonly matchQueues = new Map<string, number[]>();
  private readonly aiTimers = new Map<number, NodeJS.Timeout>();

  constructor(
    private readonly config: ServerConfig,
    private readonly logger: Logger,
    private readonly users: UserRepository,
    private readonly lobby: LobbyServer,
    private readonly kcpServer: KcpBattleServer,
  ) {}

  public get activeRoomCount(): number {
    return this.rooms.size;
  }

  public get matchingUserCount(): number {
    let count = 0;
    for (const q of this.matchQueues.values()) {
      count += q.length;
    }
    return count;
  }

  public getRoom(roomId: number): RoomState | undefined {
    return this.rooms.get(roomId);
  }

  public getRoomByUser(userId: number): RoomState | undefined {
    const roomId = this.userRoom.get(userId);
    return roomId !== undefined ? this.rooms.get(roomId) : undefined;
  }

  public serializeRoom(room: RoomState): Record<string, unknown> {
    return {
      roomId: room.roomId,
      type: room.type,
      mode: room.mode,
      scene: room.scene,
      red: room.red,
      blue: room.blue,
      kcpIp: room.kcpIp,
      kcpPort: room.kcpPort,
      conv: room.conv,
    };
  }

  /**
   * Serializes room updates WITHOUT `mode` to work around a typo in Gado Fight's
   * FightMatchManager:onRoomInfoUpdate (reads `tabJson.mode` instead of `tableJson.mode`).
   */
  public serializeRoomUpdate(room: RoomState): Record<string, unknown> {
    return {
      roomId: room.roomId,
      type: room.type,
      scene: room.scene,
      red: room.red,
      blue: room.blue,
      kcpIp: room.kcpIp,
      kcpPort: room.kcpPort,
      conv: room.conv,
    };
  }

  public createRoom(hostUserId: number, mode = 1, type = 5, scene = 'huoyanshan'): RoomState | null {
    const user = this.users.findById(hostUserId);
    if (!user) return null;

    this.leaveRoom(hostUserId);
    const roomId = this.nextRoomId++;
    const conv = this.nextConv++;
    const room: RoomState = {
      roomId,
      type,
      mode,
      scene,
      red: userToSlot(user),
      blue: emptySlot(),
      kcpIp: this.config.publicHost,
      kcpPort: this.config.kcpPort,
      conv,
      loadingStarted: false,
      createdAt: Date.now(),
    };
    this.rooms.set(roomId, room);
    this.userRoom.set(hostUserId, roomId);

    const payload = this.serializeRoom(room);
    this.lobby.pushToUser(hostUserId, PUSH_EVENTS.onEnterRoom, payload);
    this.logger.info('Room created', { roomId, conv, hostUserId, mode, type });
    return room;
  }

  public joinRoom(userId: number, roomId: number): { room?: RoomState; error?: string } {
    const room = this.rooms.get(roomId);
    if (!room) return { error: '房间不存在' };
    if (room.red.userId === userId || room.blue.userId === userId) {
      return { room };
    }
    const user = this.users.findById(userId);
    if (!user) return { error: '用户不存在' };

    if (room.blue.userId !== undefined && room.red.userId !== undefined) {
      return { error: '房间已满' };
    }

    this.leaveRoom(userId);
    if (room.red.userId === undefined) {
      room.red = userToSlot(user);
    } else {
      room.blue = userToSlot(user);
    }
    this.userRoom.set(userId, roomId);

    const payload = this.serializeRoom(room);
    this.lobby.pushToUser(userId, PUSH_EVENTS.onEnterRoom, payload);
    this.broadcastRoom(room, PUSH_EVENTS.onRoomInfoUpdate, this.serializeRoomUpdate(room), userId);
    this.logger.info('User joined room', { roomId, userId });
    return { room };
  }

  public enqueueMatch(userId: number, battleType = 4, mode = 1): RoomState | null {
    this.cancelMatch(userId);
    const key = `${battleType}:${mode}`;
    const queue = this.matchQueues.get(key) ?? [];

    // Drop offline or already-in-room users from queue
    const valid = queue.filter(
      (id) => id !== userId && this.lobby.getSessionByUserId(id) !== undefined && !this.userRoom.has(id),
    );

    if (valid.length > 0) {
      const opponentId = valid.shift()!;
      this.clearAiTimer(opponentId);
      this.matchQueues.set(key, valid);
      const room = this.createRoom(opponentId, mode, battleType);
      if (room) {
        this.joinRoom(userId, room.roomId);
        return room;
      }
    }

    valid.push(userId);
    this.matchQueues.set(key, valid);
    this.logger.debug('User queued for match', { userId, key, queueLen: valid.length });

    // Schedule AI bot backfill for Fast Match (4) and Ranked Match (6) when no human opponent joins
    if ((battleType === 4 || battleType === 6) && this.config.matchAiTimeoutMs >= 0) {
      const timer = setTimeout(() => {
        this.aiTimers.delete(userId);
        this.matchWithAi(userId, battleType, mode);
      }, this.config.matchAiTimeoutMs);
      timer.unref?.();
      this.aiTimers.set(userId, timer);
    }
    return null;
  }

  public matchWithAi(userId: number, battleType = 4, mode = 1): RoomState | null {
    if (!this.lobby.getSessionByUserId(userId) || this.userRoom.has(userId)) {
      return null;
    }
    const user = this.users.findById(userId);
    if (!user) return null;

    const key = `${battleType}:${mode}`;
    const queue = this.matchQueues.get(key) ?? [];
    if (!queue.includes(userId)) {
      return null;
    }
    this.cancelMatch(userId);

    const botProfile = BOT_PROFILES[Math.floor(Math.random() * BOT_PROFILES.length)];
    const botId = this.nextBotId++;
    const shuffledHeroes = [...DEFAULT_HERO_IDS].sort(() => Math.random() - 0.5);
    const botHeroes = [
      shuffledHeroes[0],
      mode === 3 ? shuffledHeroes[1] : 0,
      mode === 3 ? shuffledHeroes[2] : 0,
    ];
    const aiLevel = battleType === 6 ? 'AI_4' : 'AI_2';

    const roomId = this.nextRoomId++;
    const conv = this.nextConv++;
    const room: RoomState = {
      roomId,
      type: battleType,
      mode,
      scene: 'huoyanshan',
      red: userToSlot(user),
      blue: {
        userId: botId,
        userInfo: {
          userId: botId,
          userName: botProfile.name,
          level: Math.max(1, user.level),
          exp: 0,
          vipGrade: 0,
          tagline: '',
          changeNameTimes: 1,
        },
        avatarInfo: {
          avatar: {
            type: 1,
            avatarId: botProfile.head,
            frameId: botProfile.headbox,
            customAvatar: '',
          },
        },
        arenaInfo: {
          eloScore: user.arenaInfo.eloScore,
          operateScore: user.arenaInfo.operateScore,
        },
        heroId: botHeroes[0],
        heroSkinIds: botHeroes,
        heroSkinColors: [1, 1, 1],
        isReady: true,
        loadingProgress: 100,
        aiLevel,
      },
      kcpIp: this.config.publicHost,
      kcpPort: this.config.kcpPort,
      conv,
      loadingStarted: false,
      isAiRoom: true,
      createdAt: Date.now(),
    };

    this.rooms.set(roomId, room);
    this.userRoom.set(userId, roomId);
    this.lobby.pushToUser(userId, PUSH_EVENTS.onEnterRoom, this.serializeRoom(room));
    this.logger.info('AI match room created', {
      roomId,
      userId,
      botName: botProfile.name,
      battleType,
      mode,
      aiLevel,
    });
    return room;
  }

  private clearAiTimer(userId: number): void {
    const t = this.aiTimers.get(userId);
    if (t) {
      clearTimeout(t);
      this.aiTimers.delete(userId);
    }
  }

  public cancelMatch(userId: number): void {
    this.clearAiTimer(userId);
    for (const [key, queue] of this.matchQueues.entries()) {
      const filtered = queue.filter((id) => id !== userId);
      if (filtered.length !== queue.length) {
        this.matchQueues.set(key, filtered);
      }
    }
  }

  public chooseHero(userId: number, heroSkinIds: number[], heroSkinColors?: number[]): RoomState | null {
    const room = this.getRoomByUser(userId);
    if (!room) return null;
    const slot = this.getSlot(room, userId);
    if (!slot) return null;

    slot.heroSkinIds = heroSkinIds.slice(0, 3);
    slot.heroId = slot.heroSkinIds.find((id) => id > 0) ?? 0;
    if (heroSkinColors && heroSkinColors.length > 0) {
      slot.heroSkinColors = heroSkinColors.slice(0, 3);
    }
    this.broadcastRoom(room, PUSH_EVENTS.onRoomInfoUpdate, this.serializeRoomUpdate(room));
    return room;
  }

  public setReady(userId: number, ready = true): RoomState | null {
    const room = this.getRoomByUser(userId);
    if (!room) return null;
    const slot = this.getSlot(room, userId);
    if (!slot) return null;

    slot.isReady = ready;
    this.broadcastRoom(room, PUSH_EVENTS.onRoomInfoUpdate, this.serializeRoomUpdate(room));

    if (
      !room.loadingStarted &&
      room.red.userId !== undefined &&
      room.blue.userId !== undefined &&
      room.red.isReady &&
      room.blue.isReady
    ) {
      room.loadingStarted = true;
      if (!room.isAiRoom) {
        this.kcpServer.registerBattleRoom({
          roomId: room.roomId,
          conv: room.conv,
          matchType: room.type,
          scene: room.scene,
          redUserId: room.red.userId,
          blueUserId: room.blue.userId,
          redHeroIds: room.red.heroSkinIds,
          blueHeroIds: room.blue.heroSkinIds,
        });
      }
      this.broadcastRoom(room, PUSH_EVENTS.onStartLoading, this.serializeRoom(room));
      this.logger.info('Room battle loading started', {
        roomId: room.roomId,
        conv: room.conv,
        isAiRoom: Boolean(room.isAiRoom),
      });
    }
    return room;
  }

  public updateLoadingState(userId: number, progress: number): RoomState | null {
    const room = this.getRoomByUser(userId);
    if (!room) return null;
    const slot = this.getSlot(room, userId);
    if (!slot) return null;

    slot.loadingProgress = Math.max(0, Math.min(100, progress));
    this.broadcastRoom(room, PUSH_EVENTS.onRoomInfoUpdate, this.serializeRoomUpdate(room));
    return room;
  }

  public leaveRoom(userId: number): void {
    const roomId = this.userRoom.get(userId);
    if (roomId === undefined) return;
    this.userRoom.delete(userId);

    const room = this.rooms.get(roomId);
    if (!room) return;

    if (room.red.userId === userId) {
      room.red = emptySlot();
    } else if (room.blue.userId === userId) {
      room.blue = emptySlot();
    }

    const hasRed = room.red.userId !== undefined;
    const hasBlue = room.blue.userId !== undefined;
    if ((!hasRed && !hasBlue) || room.isAiRoom) {
      this.rooms.delete(roomId);
      this.logger.info('Room removed (empty or AI finished)', { roomId });
      return;
    }

    if (room.loadingStarted) {
      room.loadingStarted = false;
      this.broadcastRoom(room, PUSH_EVENTS.onLeaveBattle, { roomId, userId });
    }
    this.broadcastRoom(room, PUSH_EVENTS.onRoomInfoUpdate, this.serializeRoomUpdate(room));
  }

  public handleDisconnect(userId: number): void {
    this.cancelMatch(userId);
    this.leaveRoom(userId);
  }

  public broadcastRoom(
    room: RoomState,
    event: string,
    payload: Record<string, unknown>,
    excludeUserId?: number,
  ): void {
    for (const uid of [room.red.userId, room.blue.userId]) {
      if (uid !== undefined && uid !== excludeUserId) {
        this.lobby.pushToUser(uid, event, payload);
      }
    }
  }

  private getSlot(room: RoomState, userId: number): RoomSlot | null {
    if (room.red.userId === userId) return room.red;
    if (room.blue.userId === userId) return room.blue;
    return null;
  }
}
