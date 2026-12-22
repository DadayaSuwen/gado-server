import type { ServerConfig } from '../../config.js';
import type {
  AnnouncementRepository,
  FriendRepository,
  MailRepository,
  RankingRepository,
  UserMetaRepository,
  UserRecord,
  UserRepository,
} from '../../db/repositories/types.js';
import type { KcpBattleServer } from '../../kcp/server.js';
import { ROUTES } from '../../protocol/routes.js';
import { formatOwnedCosmetics, serializeMail, serializeRankingRecord } from '../payloads.js';
import { SHOP_CATALOG } from '../shopCatalog.js';
import type { RoomManager } from '../roomManager.js';
import type { LobbyServer, LobbySession } from '../session.js';
import { buildStoryInfoArray } from '../userSummary.js';
import { buildFriendBundle, notifyFriendsStatusChange, type FriendBundle } from './friendHandler.js';

export interface EntryContext {
  meta?: UserMetaRepository;
  mails?: MailRepository;
  rankings?: RankingRepository;
  announcements?: AnnouncementRepository;
}

export function buildEntryPayload(
  user: UserRecord,
  config: ServerConfig,
  friendPayload?: FriendBundle,
  ctx?: EntryContext,
): Record<string, unknown> {
  const rawGuide = typeof user.guideInfo.raw === 'string' ? user.guideInfo.raw : '-1;1;2;';
  const guideInfo = rawGuide.split(';').includes('-1') ? rawGuide : `-1;${rawGuide}`;
  const remindInfo = typeof user.remindInfo.raw === 'string' ? user.remindInfo.raw : '';
  const comboInfo = typeof user.comboInfo.raw === 'string' ? user.comboInfo.raw : '';
  const teachInfo = typeof user.teachInfo.raw === 'string' ? user.teachInfo.raw : '';
  const totalInnings = user.heroes.reduce((sum, h) => sum + h.inningCount, 0);
  const totalWins = user.heroes.reduce((sum, h) => sum + h.inningWinCount, 0);

  const meta = ctx?.meta?.getOrCreate(user.userId);
  const mails = ctx?.mails ? ctx.mails.ensureWelcomeMail(user.userId).map(serializeMail) : [];
  const rankingRec = ctx?.rankings?.getOrCreate(user.userId);
  const rankingInfo = rankingRec ? [serializeRankingRecord(rankingRec)] : [];
  const announcement = ctx?.announcements ? ctx.announcements.listEnabled() : [];
  const cosmetics = formatOwnedCosmetics(meta);
  // Merge any purchased base heroes (e.g. 11000, 11100) stored in ownedSkins into heroInfo
  const heroIdsPresent = new Set(user.heroes.map((h) => h.heroId));
  const extraHeroes = (meta?.ownedSkins ?? [])
    .filter((id) => id >= 10000 && id < 20000 && id % 100 === 0 && !heroIdsPresent.has(id))
    .map((heroId) => ({
      heroId,
      isUnlock: true,
      isPublish: true,
      equipedSkin: heroId,
      equipedAnim: {},
      inningCount: 0,
      inningWinCount: 0,
    }));
  const mergedHeroes = extraHeroes.length > 0 ? [...user.heroes, ...extraHeroes] : user.heroes;

  return {
    code: 0,
    timestamp: Math.floor(Date.now() / 1000),
    userInfo: {
      userId: user.userId,
      userName: user.userName,
      tagline: user.tagline,
      level: user.level,
      exp: user.exp,
      vipGrade: user.vipGrade,
      changeNameTimes: user.changeNameTimes,
    },
    userStatInfo: {
      battle: {
        allMatch: {
          inningCount: totalInnings,
          inningWinCount: totalWins,
          perfectRoundWinCount: 0,
          highestInningWinStreak: 0,
        },
      },
      time: {
        onlineTime: 0,
      },
    },
    avatarInfo: {
      avatar: {
        ...user.avatarInfo.avatar,
        customTimes: meta?.customTimes ?? 0,
      },
      sysAvatarList: meta?.ownedAvatars ?? [30001],
      sysAvatarFrameList: meta?.ownedFrames ?? [40001],
    },
    videoSettings: user.videoSettings,
    audioSettings: user.audioSettings,
    generalSettings: user.generalSettings,
    matchSettings: user.matchSettings,
    emojiSettingInfo: user.emojiSettingInfo,
    currency: user.currency,
    weeklyInfo: { matchGold: 0 },
    dailyInfo: meta?.dailyInfo ?? { checkInAcitivty: false, claimedIds: [] },
    dobi: { todayAdCount: 0, timestamp: Math.floor(Date.now() / 1000) },
    heroInfo: mergedHeroes,
    heroSkinInfo: cosmetics.heroSkinInfo,
    heroAnimInfo: cosmetics.heroAnimInfo,
    emojiInfo: cosmetics.emojiInfo,
    ornamentsInfo: cosmetics.ornamentsInfo,
    uiAnimInfo: cosmetics.uiAnimInfo,
    uiAnimSettingInfo: meta?.uiAnimSettingInfo ?? {},
    arenaInfo: user.arenaInfo,
    rankingInfo,
    battleServers: [
      {
        name: 'cn-1',
        friendlyName: '自建战斗服',
        ip: config.publicHost,
        port: config.kcpPort,
      },
    ],
    battleServerList: [
      {
        id: 1,
        name: '默认战斗服',
        ip: config.publicHost,
        port: config.kcpPort,
      },
    ],
    announcement,
    mails,
    shopInfo: SHOP_CATALOG,
    achievement: meta?.achievement ?? {
      achievePoint: 0,
      maxShowSlot: 3,
      unlockShowSlot: 1,
      achieveShowSlotList: [0],
      achieveList: [],
    },
    achievementInfo: meta?.achievement.achieveList ?? [],
    dobiInfo: {},
    guideInfo,
    remindInfo,
    comboInfo,
    teachInfo,
    storyProgress: user.storyProgress,
    storyInfo: buildStoryInfoArray(user.storyProgress),
    friend: friendPayload ?? {
      friendInfo: [],
      applyInfo: [],
      blackListInfo: [],
      recentChatInfo: [],
      recentBattleInfo: [],
    },
  };
}

export function registerEntryHandlers(
  lobby: LobbyServer,
  users: UserRepository,
  friends: FriendRepository,
  rooms: RoomManager,
  kcpServer: KcpBattleServer,
  config: ServerConfig,
  ctx?: EntryContext,
): void {
  lobby.registerHandler(ROUTES.tcpEntry, (session: LobbySession, msg) => {
    const rawUserId = msg.body.userId;
    const deviceId = typeof msg.body.deviceId === 'string' ? msg.body.deviceId : 'unknown-device';
    const parsedId =
      typeof rawUserId === 'number'
        ? rawUserId
        : typeof rawUserId === 'string'
          ? Number.parseInt(rawUserId, 10)
          : 0;

    const user = users.loginOrCreate({
      deviceId,
      userId: parsedId > 0 ? parsedId : undefined,
      channelId: typeof msg.body.channelId === 'number' ? msg.body.channelId : 1,
    }).user;

    session.deviceId = deviceId;
    lobby.bindUser(session, user.userId);
    notifyFriendsStatusChange(lobby, users, friends, user.userId, true);
    if (config.logLevel !== 'error') {
      console.log(
        `${new Date().toISOString()} [INFO][TCP] tcpEntry ${JSON.stringify({
          userId: user.userId,
          deviceId,
          heroes: user.heroes.length,
        })}`,
      );
    }
    return buildEntryPayload(user, config, buildFriendBundle(user.userId, users, friends, lobby), ctx);
  });

  lobby.registerHandler(ROUTES.getUserCount, () => {
    const total = lobby.onlineUserCount;
    return {
      code: 0,
      count: total,
      userCount: {
        totalUserCount: total,
        matchingUserCount: rooms.matchingUserCount,
        battleUserCount: kcpServer.activeBattleCount * 2,
      },
    };
  });

  lobby.registerHandler(ROUTES.getIdleUserCount, () => ({
    code: 0,
    count: lobby.onlineUserCount,
  }));

  lobby.registerHandler(ROUTES.kcpDisconnected, () => ({
    code: 0,
  }));
}
