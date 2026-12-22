/**
 * Repository interfaces decoupling game logic from the storage engine.
 * Phase B uses SQLite (node:sqlite); Phase C can swap in PostgreSQL + Redis without changing handlers.
 */

export interface UserHeroRecord {
  heroId: number;
  isUnlock: boolean;
  isPublish: boolean;
  equipedSkin: number;
  equipedAnim: Record<string, number>;
  inningCount: number;
  inningWinCount: number;
}

export interface UserRecord {
  userId: number;
  deviceId: string;
  accName: string | null;
  passwdHash: string | null;
  accType: number;
  channelId: number;
  userName: string;
  tagline: string;
  level: number;
  exp: number;
  vipGrade: number;
  changeNameTimes: number;
  avatarInfo: {
    avatar: {
      type: number;
      avatarId: number;
      frameId: number;
      customAvatar: string;
    };
  };
  currency: Record<string, number>;
  arenaInfo: {
    eloScore: number;
    operateScore: number;
  };
  videoSettings: Record<string, unknown>;
  audioSettings: Record<string, unknown>;
  generalSettings: Record<string, unknown>;
  matchSettings: Record<string, unknown>;
  emojiSettingInfo: Record<string, unknown>;
  guideInfo: Record<string, unknown>;
  remindInfo: Record<string, unknown>;
  comboInfo: Record<string, unknown>;
  teachInfo: Record<string, unknown>;
  storyProgress: Record<string, unknown>;
  heroes: UserHeroRecord[];
  createdAt: number;
  lastLoginAt: number;
}

export interface LoginOrRegisterInput {
  deviceId: string;
  userId?: number;
  accName?: string;
  passwd?: string;
  accType?: number;
  channelId?: number;
  displayName?: string;
}

export interface UserRepository {
  findById(userId: number): UserRecord | null;
  findByDeviceId(deviceId: string): UserRecord | null;
  findByAccName(accName: string): UserRecord | null;
  loginOrCreate(input: LoginOrRegisterInput): { user: UserRecord; isCreate: boolean };
  register(input: Required<Pick<LoginOrRegisterInput, 'deviceId' | 'accName' | 'passwd'>> & LoginOrRegisterInput): {
    user: UserRecord;
    error?: string;
  };
  updateProfile(
    userId: number,
    patch: Partial<Pick<UserRecord, 'userName' | 'tagline' | 'level' | 'exp' | 'changeNameTimes'>>,
  ): UserRecord | null;
  updateAvatar(userId: number, patch: Partial<UserRecord['avatarInfo']['avatar']>): UserRecord | null;
  updateJsonField(
    userId: number,
    field:
      | 'videoSettings'
      | 'audioSettings'
      | 'generalSettings'
      | 'matchSettings'
      | 'emojiSettingInfo'
      | 'guideInfo'
      | 'remindInfo'
      | 'comboInfo'
      | 'teachInfo'
      | 'storyProgress',
    value: Record<string, unknown>,
  ): UserRecord | null;
  equipHeroSkin(userId: number, heroId: number, skinId: number): void;
  equipHeroAnim(userId: number, heroId: number, animId: number, subtype?: number): void;
  recordMatchOutcome(userId: number, heroIds: number[], won: boolean): void;
  searchByNameOrId(query: string, limit?: number): UserRecord[];
}

export type FriendStatus = 'friend' | 'pending' | 'blocked';

export interface FriendEntry {
  userId: number;
  userName: string;
  level: number;
  status: FriendStatus;
  avatarInfo: UserRecord['avatarInfo'];
}

export interface FriendRepository {
  getFriends(userId: number): FriendEntry[];
  getPendingApplications(userId: number): FriendEntry[];
  getBlackList(userId: number): FriendEntry[];
  apply(fromUserId: number, targetUserId: number): boolean;
  approve(userId: number, applicantUserId: number, accept: boolean): boolean;
  removeFriend(userId: number, targetUserId: number): void;
  setBlocked(userId: number, targetUserId: number, blocked: boolean): void;
}

export interface BattleRecordInput {
  roomId: number;
  conv: number;
  matchType: number;
  scene: string;
  redUserId: number;
  blueUserId: number;
  winnerUserId: number;
  gameResultState: number;
  summary: Record<string, unknown>;
  frames: Array<{ i: number; k: Array<{ f: number[] }> }>;
}

export interface BattleRecord {
  recordId: number;
  roomId: number;
  conv: number;
  matchType: number;
  scene: string;
  redUserId: number;
  blueUserId: number;
  winnerUserId: number;
  gameResultState: number;
  summary: Record<string, unknown>;
  frames: Array<{ i: number; k: Array<{ f: number[] }> }>;
  likes: number;
  createdAt: number;
}

export interface BattleRecordRepository {
  save(record: BattleRecordInput): BattleRecord;
  findById(recordId: number): BattleRecord | null;
  listByUser(userId: number, limit?: number): BattleRecord[];
  listTop(limit?: number): BattleRecord[];
  like(recordId: number): number;
}

export interface ChatMessageRecord {
  msgId: number;
  chId: number;
  chKey: string;
  senderId: number;
  receiverId: number;
  chatTypeId: number;
  content: string;
  params: Array<string | number>;
  createdAt: number;
}

export interface AppendChatInput {
  chId: number;
  chKey: string;
  senderId: number;
  receiverId?: number;
  chatTypeId?: number;
  content: string;
  params?: Array<string | number>;
}

export interface ChatRepository {
  append(input: AppendChatInput): ChatMessageRecord;
  getLatestWorldMsgId(): number;
  listWorld(limit?: number): ChatMessageRecord[];
  listFriendChannelsForUser(userId: number, limitPerChannel?: number): ChatMessageRecord[];
}
