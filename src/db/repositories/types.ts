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
  addCurrency(userId: number, deltas: Record<string, number>): Record<string, number> | null;
  spendCurrency(userId: number, currencyId: number, amount: number): Record<string, number> | null;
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

export interface AchievementItem {
  achieveId: number;
  status: number; // 0=Progressing, 1=Complete, 2=Received
  progress: number;
  maxProgress: number;
}

export interface AchievementState {
  achievePoint: number;
  maxShowSlot: number;
  unlockShowSlot: number;
  achieveShowSlotList: number[];
  achieveList: AchievementItem[];
}

export interface DailyInfoState {
  checkInAcitivty: boolean;
  claimedIds: number[];
}

export interface UserMetaRecord {
  userId: number;
  ownedSkins: number[];
  ownedAnims: number[];
  ownedEmojis: number[];
  ownedOrnaments: number[];
  ownedUiAnims: number[];
  ownedAvatars: number[];
  ownedFrames: number[];
  uiAnimSettingInfo: Record<string, number>;
  equippedOrnaments: Array<{ heroId: number; oid: number }>;
  achievement: AchievementState;
  dailyInfo: DailyInfoState;
  customTimes: number;
}

export interface UserMetaRepository {
  getOrCreate(userId: number): UserMetaRecord;
  update(userId: number, patch: Partial<Omit<UserMetaRecord, 'userId'>>): UserMetaRecord;
  addOwnedItem(userId: number, itemId: number): UserMetaRecord;
  incrementCustomTimes(userId: number): number;
}

export interface MailAttachment {
  itemId: number;
  count: number;
}

export interface MailRecord {
  mailId: number;
  userId: number;
  title: string;
  content: string;
  attachments: MailAttachment[];
  isRead: boolean;
  isClaimed: boolean;
  createdAt: number;
}

export interface MailRepository {
  listByUser(userId: number): MailRecord[];
  findById(mailId: number): MailRecord | null;
  create(userId: number, title: string, content: string, attachments?: MailAttachment[]): MailRecord;
  ensureWelcomeMail(userId: number): MailRecord[];
  markRead(userId: number, mailId: number): MailRecord | null;
  claimAttachment(userId: number, mailId: number): { mail: MailRecord | null; attachments: MailAttachment[] };
  delete(userId: number, mailId: number): boolean;
}

export interface RankingRecord {
  seasonId: number;
  userId: number;
  rankLevel: number;
  stars: number;
  score: number;
  inningCount: number;
  inningWinCount: number;
}

export interface RankingRepository {
  getOrCreate(userId: number, seasonId?: number): RankingRecord;
  recordMatch(userId: number, won: boolean, seasonId?: number): RankingRecord;
  listTopBySeason(seasonId?: number, limit?: number): RankingRecord[];
  settleSeason(seasonId: number): RankingRecord[];
}

export interface AnnouncementRecord {
  anncId: number;
  type: number;
  group: number;
  index: number;
  autoopen: string;
  title: string;
  content: string;
  button: Record<string, unknown>;
}

export interface AnnouncementRepository {
  listEnabled(): AnnouncementRecord[];
}

export interface ReportRepository {
  create(reporterId: number, targetId: number, reason: string): number;
  isBanned(userId: number): boolean;
  banUser(userId: number, reason: string, durationSec?: number): void;
  unbanUser(userId: number): void;
}
