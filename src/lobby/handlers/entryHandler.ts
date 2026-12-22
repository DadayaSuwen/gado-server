import type { ServerConfig } from '../../config.js';
import type { UserRecord, UserRepository } from '../../db/repositories/types.js';
import { ROUTES } from '../../protocol/routes.js';
import type { LobbyServer, LobbySession } from '../session.js';

export function buildEntryPayload(user: UserRecord, config: ServerConfig): Record<string, unknown> {
  return {
    code: 0,
    timestamp: Date.now(),
    userInfo: {
      userId: user.userId,
      userName: user.userName,
      tagline: user.tagline,
      level: user.level,
      exp: user.exp,
      vipGrade: user.vipGrade,
    },
    avatarInfo: user.avatarInfo,
    videoSettings: user.videoSettings,
    audioSettings: user.audioSettings,
    generalSettings: user.generalSettings,
    matchSettings: user.matchSettings,
    emojiSettingInfo: user.emojiSettingInfo,
    currency: user.currency,
    heroInfo: user.heroes,
    arenaInfo: user.arenaInfo,
    rankingInfo: [],
    battleServerList: [
      {
        id: 1,
        name: '默认战斗服',
        ip: config.publicHost,
        port: config.kcpPort,
      },
    ],
    announcement: [],
    mails: [],
    shopInfo: {},
    achievementInfo: [],
    dobiInfo: {},
    guideInfo: user.guideInfo,
    remindInfo: user.remindInfo,
    comboInfo: user.comboInfo,
    teachInfo: user.teachInfo,
    storyProgress: user.storyProgress,
  };
}

export function registerEntryHandlers(
  lobby: LobbyServer,
  users: UserRepository,
  config: ServerConfig,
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

    let user = parsedId > 0 ? users.findById(parsedId) : null;
    if (!user) {
      user = users.loginOrCreate({
        deviceId,
        userId: parsedId > 0 ? parsedId : undefined,
        channelId: typeof msg.body.channelId === 'number' ? msg.body.channelId : 1,
      }).user;
    }

    session.deviceId = deviceId;
    lobby.bindUser(session, user.userId);
    return buildEntryPayload(user, config);
  });

  lobby.registerHandler(ROUTES.getUserCount, () => ({
    code: 0,
    count: lobby.onlineUserCount,
  }));

  lobby.registerHandler(ROUTES.getIdleUserCount, () => ({
    code: 0,
    count: lobby.onlineUserCount,
  }));

  lobby.registerHandler(ROUTES.kcpDisconnected, () => ({
    code: 0,
  }));
}
