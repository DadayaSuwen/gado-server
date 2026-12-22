import type { ServerConfig } from '../../config.js';
import type {
  BattleRecordRepository,
  MailRepository,
  RankingRepository,
  ReportRepository,
  UserMetaRepository,
  UserRepository,
} from '../../db/repositories/types.js';
import type { KcpBattleServer } from '../../kcp/server.js';
import { PUSH_EVENTS, ROUTES } from '../../protocol/routes.js';
import { buildRankingTops, serializeMail } from '../payloads.js';
import type { LobbyServer } from '../session.js';
import { buildEntryPayload, type EntryContext } from './entryHandler.js';

export function registerUserHandlers(
  lobby: LobbyServer,
  users: UserRepository,
  battles: BattleRecordRepository,
  kcpServer: KcpBattleServer,
  config: ServerConfig,
  deps: {
    meta: UserMetaRepository;
    mails: MailRepository;
    rankings: RankingRepository;
    reports: ReportRepository;
    entryCtx: EntryContext;
  },
): void {
  const { meta, mails, rankings, entryCtx } = deps;

  const formatAvatarInfo = (userId: number) => {
    const u = users.findById(userId);
    const m = meta.getOrCreate(userId);
    if (!u) return null;
    return {
      avatar: {
        ...u.avatarInfo.avatar,
        customTimes: m.customTimes,
      },
      sysAvatarList: m.ownedAvatars,
      sysAvatarFrameList: m.ownedFrames,
    };
  };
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

  lobby.registerHandler(ROUTES.buySysAvatar, (session, msg) => {
    if (session.userId === null) return { code: 401, errMsg: '未登录' };
    const avatarId = Number(msg.body.avatarId) || 0;
    if (avatarId <= 0) return { code: 1, errMsg: '无效头像' };
    const cur = meta.getOrCreate(session.userId);
    if (!cur.ownedAvatars.includes(avatarId)) {
      const currency = users.spendCurrency(session.userId, 50002, avatarId === 30001 ? 0 : 100);
      if (!currency) return { code: 2, errMsg: '货币不足' };
      meta.addOwnedItem(session.userId, avatarId);
      session.push(PUSH_EVENTS.onCurrencyUpdate, { currency, isShow: true });
    }
    return { code: 0, avatarId, avatarInfo: formatAvatarInfo(session.userId) };
  });

  lobby.registerHandler(ROUTES.buySysAvatarFrame, (session, msg) => {
    if (session.userId === null) return { code: 401, errMsg: '未登录' };
    const frameId = Number(msg.body.frameId) || 0;
    if (frameId <= 0) return { code: 1, errMsg: '无效头像框' };
    const cur = meta.getOrCreate(session.userId);
    if (!cur.ownedFrames.includes(frameId)) {
      const currency = users.spendCurrency(session.userId, 50002, frameId === 40001 ? 0 : 100);
      if (!currency) return { code: 2, errMsg: '货币不足' };
      meta.addOwnedItem(session.userId, frameId);
      session.push(PUSH_EVENTS.onCurrencyUpdate, { currency, isShow: true });
    }
    return { code: 0, frameId, avatarInfo: formatAvatarInfo(session.userId) };
  });

  lobby.registerHandler(ROUTES.uploadCustomAvatar, (session) => {
    if (session.userId === null) return { code: 401, errMsg: '未登录' };
    const customAvatarName = `u${session.userId}_${Date.now()}.png`;
    const portSuffix = config.httpPort === 80 ? '' : `:${config.httpPort}`;
    const uploadUrl = `http://${config.publicHost}${portSuffix}/uploadAvatar?userId=${session.userId}&name=${customAvatarName}`;
    return { code: 0, uploadUrl, customAvatarName };
  });

  lobby.registerHandler(ROUTES.uploadCustomAvatarSuccess, (session, msg) => {
    if (session.userId === null) return { code: 401, errMsg: '未登录' };
    const name = String(msg.body.customAvatarName ?? '').trim();
    if (!/^[a-zA-Z0-9_-]{1,64}\.(png|jpg|jpeg)$/i.test(name)) {
      return { code: 1, errMsg: '无效头像文件名' };
    }
    users.updateAvatar(session.userId, { type: 2, customAvatar: name });
    meta.incrementCustomTimes(session.userId);
    return { code: 0, avatarInfo: formatAvatarInfo(session.userId) };
  });

  lobby.registerHandler(ROUTES.getAvatarInfo, (session, msg) => {
    const targetId = Number(msg.body.userId) || session.userId || 0;
    return { code: 0, avatarInfo: targetId > 0 ? formatAvatarInfo(targetId) : null };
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
    return buildEntryPayload(user, config, undefined, entryCtx);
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

  lobby.registerHandler(ROUTES.getTopInfo, (session, msg) => {
    const selfId = session.userId ?? 0;
    const rawTypes = Array.isArray(msg.body.types)
      ? msg.body.types.map((x) => Number(x)).filter((n) => Number.isFinite(n) && n > 0)
      : [1, 2, 3, 4, 5];
    const tops = buildRankingTops(rawTypes.length > 0 ? rawTypes : [1, 2, 3, 4, 5], users, rankings, meta, selfId);
    return {
      code: 0,
      tops,
      records: battles.listTop(20),
    };
  });

  // Battle / KCP helpers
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

  // Mail handlers
  lobby.registerHandler(ROUTES.readMail, (session, msg) => {
    if (session.userId === null) return { code: 401, errMsg: '未登录' };
    const mailId = Number(msg.body.mailId) || 0;
    const updated = mailId > 0 ? mails.markRead(session.userId, mailId) : null;
    if (updated) {
      session.push(PUSH_EVENTS.onMailUpdate, { mail: [serializeMail(updated)] });
    }
    return { code: 0 };
  });

  lobby.registerHandler(ROUTES.receiveMailAttachment, (session, msg) => {
    if (session.userId === null) return { code: 401, errMsg: '未登录' };
    const mailId = Number(msg.body.mailId) || 0;
    const { mail, attachments } = mails.claimAttachment(session.userId, mailId);
    if (attachments.length > 0) {
      const deltas: Record<string, number> = {};
      for (const a of attachments) {
        const key = String(a.itemId);
        deltas[key] = (deltas[key] ?? 0) + a.count;
      }
      const currency = users.addCurrency(session.userId, deltas);
      if (currency) {
        session.push(PUSH_EVENTS.onCurrencyUpdate, { currency, isShow: true });
      }
    }
    if (mail) {
      session.push(PUSH_EVENTS.onMailUpdate, { mail: [serializeMail(mail)] });
    }
    return { code: 0 };
  });

  lobby.registerHandler(ROUTES.deleteMail, (session, msg) => {
    if (session.userId === null) return { code: 401, errMsg: '未登录' };
    const mailId = Number(msg.body.mailId) || 0;
    if (mailId > 0 && mails.delete(session.userId, mailId)) {
      session.push(PUSH_EVENTS.onMailDelete, { mailId: [mailId] });
    }
    return { code: 0 };
  });

  // Unified reward handler (mail, achievement, 7-day check-in)
  lobby.registerHandler(ROUTES.receiveReward, (session, msg) => {
    if (session.userId === null) return { code: 401, errMsg: '未登录' };
    const type = Number(msg.body.type) || 0;
    const id = Number(msg.body.id) || 0;

    if (type === 9 && id > 0) {
      // 7-day check-in activity
      const cur = meta.getOrCreate(session.userId);
      if (!cur.dailyInfo.claimedIds.includes(id)) {
        const claimedIds = [...cur.dailyInfo.claimedIds, id];
        meta.update(session.userId, { dailyInfo: { checkInAcitivty: true, claimedIds } });
        const currency = users.addCurrency(session.userId, { '50001': 300 * id, '50002': 50 });
        if (currency) session.push(PUSH_EVENTS.onCurrencyUpdate, { currency, isShow: true });
      }
      return { code: 0 };
    }

    if (id === -1) {
      // Claim all mails
      const list = mails.listByUser(session.userId);
      const deltas: Record<string, number> = {};
      const updatedMails: Array<Record<string, unknown>> = [];
      for (const m of list) {
        const res = mails.claimAttachment(session.userId, m.mailId);
        if (res.attachments.length > 0 && res.mail) {
          for (const a of res.attachments) {
            deltas[String(a.itemId)] = (deltas[String(a.itemId)] ?? 0) + a.count;
          }
          updatedMails.push(serializeMail(res.mail));
        }
      }
      if (Object.keys(deltas).length > 0) {
        const currency = users.addCurrency(session.userId, deltas);
        if (currency) session.push(PUSH_EVENTS.onCurrencyUpdate, { currency, isShow: true });
      }
      if (updatedMails.length > 0) {
        session.push(PUSH_EVENTS.onMailUpdate, { mail: updatedMails });
      }
      return { code: 0 };
    }

    if (id > 0 && mails.findById(id)?.userId === session.userId) {
      const { mail, attachments } = mails.claimAttachment(session.userId, id);
      if (attachments.length > 0) {
        const deltas: Record<string, number> = {};
        for (const a of attachments) {
          deltas[String(a.itemId)] = (deltas[String(a.itemId)] ?? 0) + a.count;
        }
        const currency = users.addCurrency(session.userId, deltas);
        if (currency) session.push(PUSH_EVENTS.onCurrencyUpdate, { currency, isShow: true });
      }
      if (mail) session.push(PUSH_EVENTS.onMailUpdate, { mail: [serializeMail(mail)] });
      return { code: 0 };
    }

    // Achievement claim fallback
    if (id > 0) {
      const cur = meta.getOrCreate(session.userId);
      const idx = cur.achievement.achieveList.findIndex((a) => a.achieveId === id);
      if (idx >= 0 && cur.achievement.achieveList[idx].status === 1) {
        const nextList = [...cur.achievement.achieveList];
        nextList[idx] = { ...nextList[idx], status: 2 };
        const nextAch = {
          ...cur.achievement,
          achievePoint: cur.achievement.achievePoint + 1,
          achieveList: nextList,
        };
        meta.update(session.userId, { achievement: nextAch });
        const currency = users.addCurrency(session.userId, { '50001': 200 });
        if (currency) session.push(PUSH_EVENTS.onCurrencyUpdate, { currency, isShow: true });
        session.push(PUSH_EVENTS.onAchievementUpdate, { achievement: nextAch });
      }
    }
    return { code: 0 };
  });

  // Achievements & Cosmetics persistence
  lobby.registerHandler(ROUTES.equipShowSlot, (session, msg) => {
    if (session.userId === null) return { code: 401, errMsg: '未登录' };
    const list = Array.isArray(msg.body.achieveShowSlotList)
      ? msg.body.achieveShowSlotList.map((x) => Number(x) || 0)
      : [];
    const cur = meta.getOrCreate(session.userId);
    const nextAch = { ...cur.achievement, achieveShowSlotList: list };
    meta.update(session.userId, { achievement: nextAch });
    session.push(PUSH_EVENTS.onAchievementUpdate, { achievement: nextAch });
    return { code: 0 };
  });

  lobby.registerHandler(ROUTES.unlockAchieveShowSlot, (session) => {
    if (session.userId === null) return { code: 401, errMsg: '未登录' };
    const cur = meta.getOrCreate(session.userId);
    if (cur.achievement.unlockShowSlot < cur.achievement.maxShowSlot) {
      const currency = users.spendCurrency(session.userId, 50002, 100);
      if (!currency) return { code: 2, errMsg: '货币不足' };
      session.push(PUSH_EVENTS.onCurrencyUpdate, { currency, isShow: true });
      const nextUnlock = cur.achievement.unlockShowSlot + 1;
      const nextSlots = [...cur.achievement.achieveShowSlotList];
      while (nextSlots.length < nextUnlock) nextSlots.push(0);
      const nextAch = {
        ...cur.achievement,
        unlockShowSlot: nextUnlock,
        achieveShowSlotList: nextSlots,
      };
      meta.update(session.userId, { achievement: nextAch });
      session.push(PUSH_EVENTS.onAchievementUpdate, { achievement: nextAch });
    }
    return { code: 0 };
  });

  lobby.registerHandler(ROUTES.equipOrnament, (session, msg) => {
    if (session.userId === null) return { code: 401, errMsg: '未登录' };
    const heroId = Number(msg.body.heroId) || 0;
    const oids = Array.isArray(msg.body.oids) ? msg.body.oids.map((x) => Number(x) || 0).filter((n) => n > 0) : [];
    const cur = meta.getOrCreate(session.userId);
    const kept = cur.equippedOrnaments.filter((x) => x.heroId !== heroId);
    const next = [...kept, ...oids.map((oid) => ({ heroId, oid }))];
    meta.update(session.userId, { equippedOrnaments: next });
    return { code: 0, ornamentsInfo: next };
  });

  lobby.registerHandler(ROUTES.editUIAnimSetting, (session, msg) => {
    if (session.userId === null) return { code: 401, errMsg: '未登录' };
    const cur = meta.getOrCreate(session.userId);
    const next: Record<string, number> = { ...cur.uiAnimSettingInfo };
    for (const [k, v] of Object.entries(msg.body)) {
      if (typeof v === 'number') next[k] = v;
    }
    meta.update(session.userId, { uiAnimSettingInfo: next });
    return { code: 0, uiAnimSettingInfo: next };
  });

  lobby.registerHandler(ROUTES.getGiftPackageInfo, () => ({ code: 0, giftPackageInfo: [] }));
  lobby.registerHandler(ROUTES.rankingSettlementTest, (session) => {
    if (session.userId === null) return { code: 401, errMsg: '未登录' };
    const settled = rankings.settleSeason(1);
    return { code: 0, settledCount: settled.length };
  });
}
