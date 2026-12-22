import type { ServerConfig } from '../../config.js';
import type { BattleRecordRepository, UserRepository } from '../../db/repositories/types.js';
import type { KcpBattleServer } from '../../kcp/server.js';
import { PUSH_EVENTS, ROUTES } from '../../protocol/routes.js';
import type { LobbyServer } from '../session.js';
import { buildEntryPayload } from './entryHandler.js';

export function registerUserHandlers(
  lobby: LobbyServer,
  users: UserRepository,
  battles: BattleRecordRepository,
  kcpServer: KcpBattleServer,
  config: ServerConfig,
): void {
  const jsonSettingHandler = (
    field:
      | 'videoSettings'
      | 'audioSettings'
      | 'generalSettings'
      | 'matchSettings'
      | 'emojiSettingInfo'
      | 'guideInfo'
      | 'remindInfo'
      | 'comboInfo'
      | 'teachInfo',
  ) => (session: { userId: number | null }, msg: { body: Record<string, unknown> }) => {
    if (session.userId !== null) {
      users.updateJsonField(session.userId, field, msg.body);
    }
    return { code: 0 };
  };

  lobby.registerHandler(ROUTES.alterVideoSettings, jsonSettingHandler('videoSettings'));
  lobby.registerHandler(ROUTES.alterAudioSettings, jsonSettingHandler('audioSettings'));
  lobby.registerHandler(ROUTES.alterGeneralSettings, jsonSettingHandler('generalSettings'));
  lobby.registerHandler(ROUTES.alterMatchSettings, jsonSettingHandler('matchSettings'));
  lobby.registerHandler(ROUTES.editEmojiSetting, jsonSettingHandler('emojiSettingInfo'));
  lobby.registerHandler(ROUTES.saveGuideInfo, (session, msg) => {
    if (session.userId !== null) {
      users.updateJsonField(session.userId, 'guideInfo', { raw: String(msg.body.guideInfo ?? '') });
    }
    return { code: 0 };
  });
  lobby.registerHandler(ROUTES.saveRemindInfo, (session, msg) => {
    if (session.userId !== null) {
      users.updateJsonField(session.userId, 'remindInfo', { raw: String(msg.body.remindInfo ?? '') });
    }
    return { code: 0 };
  });
  lobby.registerHandler(ROUTES.saveComboInfo, (session, msg) => {
    if (session.userId !== null) {
      users.updateJsonField(session.userId, 'comboInfo', { raw: String(msg.body.comboInfo ?? '') });
    }
    return { code: 0 };
  });
  lobby.registerHandler(ROUTES.saveTeachInfo, (session, msg) => {
    if (session.userId !== null) {
      users.updateJsonField(session.userId, 'teachInfo', { raw: String(msg.body.teachInfo ?? '') });
    }
    return { code: 0 };
  });

  lobby.registerHandler(ROUTES.getMatchSettings, (session) => {
    const user = session.userId !== null ? users.findById(session.userId) : null;
    return { code: 0, matchSettings: user?.matchSettings ?? {} };
  });

  lobby.registerHandler(ROUTES.setUserName, (session, msg) => {
    if (session.userId === null) return { code: 401, errMsg: '未登录' };
    const userName = typeof msg.body.userName === 'string' ? msg.body.userName.trim() : '';
    if (!userName) return { code: 1, errMsg: '昵称不能为空' };
    const current = users.findById(session.userId);
    const changeNameTimes = (current?.changeNameTimes ?? 0) + 1;
    const updated = users.updateProfile(session.userId, { userName, changeNameTimes });
    if (updated) {
      session.push(PUSH_EVENTS.onUserInfoUpdate, {
        userInfo: {
          userId: updated.userId,
          userName: updated.userName,
          tagline: updated.tagline,
          level: updated.level,
          exp: updated.exp,
          vipGrade: updated.vipGrade,
          changeNameTimes: updated.changeNameTimes,
        },
      });
    }
    return { code: 0, userName, changeNameTimes };
  });

  lobby.registerHandler(ROUTES.updateTagline, (session, msg) => {
    if (session.userId === null) return { code: 401, errMsg: '未登录' };
    const tagline = typeof msg.body.tagline === 'string' ? msg.body.tagline : '';
    users.updateProfile(session.userId, { tagline });
    return { code: 0, tagline };
  });

  lobby.registerHandler(ROUTES.useSysAvatar, (session, msg) => {
    if (session.userId === null) return { code: 401, errMsg: '未登录' };
    const avatarId = Number(msg.body.avatarId) || 30001;
    users.updateAvatar(session.userId, { type: 1, avatarId });
    return { code: 0, avatarId };
  });

  lobby.registerHandler(ROUTES.useSysAvatarFrame, (session, msg) => {
    if (session.userId === null) return { code: 401, errMsg: '未登录' };
    const frameId = Number(msg.body.frameId) || 40001;
    users.updateAvatar(session.userId, { frameId });
    return { code: 0, frameId };
  });

  lobby.registerHandler(ROUTES.buySysAvatar, () => ({ code: 0 }));
  lobby.registerHandler(ROUTES.buySysAvatarFrame, () => ({ code: 0 }));
  lobby.registerHandler(ROUTES.uploadCustomAvatar, () => ({ code: 0 }));
  lobby.registerHandler(ROUTES.uploadCustomAvatarSuccess, () => ({ code: 0 }));

  lobby.registerHandler(ROUTES.getAvatarInfo, (session, msg) => {
    const targetId = Number(msg.body.userId) || session.userId || 0;
    const user = targetId > 0 ? users.findById(targetId) : null;
    return { code: 0, avatarInfo: user?.avatarInfo ?? null };
  });

  lobby.registerHandler(ROUTES.equipHeroSkin, (session, msg) => {
    if (session.userId === null) return { code: 401, errMsg: '未登录' };
    const heroId = Number(msg.body.heroId) || 0;
    const skinId = Number(msg.body.skinId ?? msg.body.heroSkinId) || heroId;
    if (heroId > 0) users.equipHeroSkin(session.userId, heroId, skinId);
    return { code: 0 };
  });

  lobby.registerHandler(ROUTES.equipHeroAnim, (session, msg) => {
    if (session.userId === null) return { code: 401, errMsg: '未登录' };
    const heroId = Number(msg.body.heroId) || 0;
    const animId = Number(msg.body.animId) || 0;
    const subtype = Number(msg.body.subtype ?? msg.body.animType) || 1;
    if (heroId > 0) users.equipHeroAnim(session.userId, heroId, animId, subtype);
    return { code: 0 };
  });

  lobby.registerHandler(ROUTES.getFullUserInfo, (session, msg) => {
    const targetId = Number(msg.body.userId) || session.userId || 0;
    const user = targetId > 0 ? users.findById(targetId) : null;
    if (!user) return { code: 1, errMsg: '用户不存在' };
    return buildEntryPayload(user, config);
  });

  lobby.registerHandler(ROUTES.getUserStat, (session) => {
    const user = session.userId !== null ? users.findById(session.userId) : null;
    return { code: 0, heroInfo: user?.heroes ?? [], arenaInfo: user?.arenaInfo ?? null };
  });

  lobby.registerHandler(ROUTES.battleRecordList, (session) => {
    const list = session.userId !== null ? battles.listByUser(session.userId) : [];
    return {
      code: 0,
      records: list.map((r) => ({
        recordId: r.recordId,
        roomId: r.roomId,
        matchType: r.matchType,
        scene: r.scene,
        redUserId: r.redUserId,
        blueUserId: r.blueUserId,
        winnerUserId: r.winnerUserId,
        summary: r.summary,
        likes: r.likes,
        createdAt: r.createdAt,
      })),
    };
  });

  lobby.registerHandler(ROUTES.searchBattleRecord, (_session, msg) => {
    const recordId = Number(msg.body.recordId) || 0;
    const record = recordId > 0 ? battles.findById(recordId) : null;
    return { code: record ? 0 : 1, record };
  });

  lobby.registerHandler(ROUTES.likeTopBattleRecord, (_session, msg) => {
    const recordId = Number(msg.body.recordId) || 0;
    const likes = recordId > 0 ? battles.like(recordId) : 0;
    return { code: 0, likes };
  });

  lobby.registerHandler(ROUTES.getTopInfo, () => ({
    code: 0,
    records: battles.listTop(20),
  }));

  // Phase C extension points (return success defaults cleanly)
  lobby.registerHandler(ROUTES.closeKcpConn, (session) => {
    if (session.userId !== null) {
      kcpServer.closeClientByConvOrUser(session.userId);
    }
    return { code: 0 };
  });
  lobby.registerHandler(ROUTES.selectBattleServer, () => ({
    code: 0,
    ip: config.publicHost,
    port: config.kcpPort,
  }));
  lobby.registerHandler(ROUTES.readMail, () => ({ code: 0 }));
  lobby.registerHandler(ROUTES.receiveMailAttachment, () => ({ code: 0 }));
  lobby.registerHandler(ROUTES.receiveReward, () => ({ code: 0 }));
  lobby.registerHandler(ROUTES.deleteMail, () => ({ code: 0 }));
  lobby.registerHandler(ROUTES.equipShowSlot, () => ({ code: 0 }));
  lobby.registerHandler(ROUTES.equipOrnament, () => ({ code: 0 }));
  lobby.registerHandler(ROUTES.unlockAchieveShowSlot, () => ({ code: 0 }));
  lobby.registerHandler(ROUTES.getGiftPackageInfo, () => ({ code: 0, giftPackages: [] }));
  lobby.registerHandler(ROUTES.rankingSettlementTest, () => ({ code: 0 }));
}
