import type {
  MailRecord,
  RankingRecord,
  RankingRepository,
  UserMetaRecord,
  UserMetaRepository,
  UserRepository,
} from '../db/repositories/types.js';
import { CURRENT_SEASON_ID } from '../db/repositories/rankingRepo.js';

export function formatOwnedCosmetics(meta?: UserMetaRecord): {
  heroSkinInfo: Array<{ heroSkinId: number; isUnlock: boolean; isPublish: boolean }>;
  heroAnimInfo: Array<{ heroAnimId: number }>;
  emojiInfo: Array<{ emojiId: number }>;
  ornamentsInfo: Array<{ oid: number; heroId: number }>;
  uiAnimInfo: number[];
} {
  if (!meta) {
    return {
      heroSkinInfo: [],
      heroAnimInfo: [],
      emojiInfo: [],
      ornamentsInfo: [],
      uiAnimInfo: [],
    };
  }
  const equippedByOid = new Map<number, number>();
  for (const eq of meta.equippedOrnaments) {
    equippedByOid.set(eq.oid, eq.heroId);
  }
  const ornamentIds = new Set<number>([...meta.ownedOrnaments, ...equippedByOid.keys()]);
  return {
    heroSkinInfo: meta.ownedSkins.map((heroSkinId) => ({
      heroSkinId,
      isUnlock: true,
      isPublish: true,
    })),
    heroAnimInfo: meta.ownedAnims.map((heroAnimId) => ({ heroAnimId })),
    emojiInfo: meta.ownedEmojis.map((emojiId) => ({ emojiId })),
    ornamentsInfo: [...ornamentIds].map((oid) => ({
      oid,
      heroId: equippedByOid.get(oid) ?? 0,
    })),
    uiAnimInfo: meta.ownedUiAnims,
  };
}

export function getSeasonWindow(): { seasonId: number; seasonStartTime: number; seasonEndTime: number } {
  const now = Math.floor(Date.now() / 1000);
  const seasonStartTime = now - 86400 * 7;
  const seasonEndTime = now + 86400 * 83;
  return { seasonId: CURRENT_SEASON_ID, seasonStartTime, seasonEndTime };
}

export function serializeRankingRecord(rec: RankingRecord): Record<string, unknown> {
  const { seasonStartTime, seasonEndTime } = getSeasonWindow();
  const winRate = rec.inningCount > 0 ? Number((rec.inningWinCount / rec.inningCount).toFixed(4)) : 0;
  return {
    seasonId: rec.seasonId,
    seasonStartTime,
    seasonEndTime,
    rankId: rec.rankLevel,
    rankLevel: rec.rankLevel,
    rankStar: rec.stars,
    skillPoint: 0,
    maxSkillPoint: 100,
    activeValue: rec.score,
    score: rec.score,
    record: {
      inningCount: rec.inningCount,
      inningWinCount: rec.inningWinCount,
      inningWinRate: winRate,
      highestInningWinStreak: 0,
    },
  };
}

export function serializeMail(mail: MailRecord): Record<string, unknown> {
  const hasAttachments = mail.attachments.length > 0;
  const button = hasAttachments
    ? {
        config: '0|4;领取',
        data: {
          item: mail.attachments.map((a) => `${a.itemId},${a.count}`).join('|'),
        },
      }
    : { config: '0|1;关闭' };
  return {
    mailId: mail.mailId,
    title: mail.title,
    content: mail.content,
    sender: '系统管理员',
    sendTime: mail.createdAt,
    createTime: mail.createdAt,
    isUnread: !mail.isRead,
    isReceived: mail.isClaimed,
    canDelete: !hasAttachments || mail.isClaimed,
    button,
    attachments: mail.attachments,
  };
}

export function buildRankingTops(
  types: number[],
  users: UserRepository,
  rankings: RankingRepository,
  metaRepo: UserMetaRepository,
  selfUserId: number,
): Array<{ type: number; top: Array<Record<string, unknown>>; myTop: number | string }> {
  const seasonRecs = rankings.listTopBySeason(CURRENT_SEASON_ID, 50);
  const allUsers = seasonRecs
    .map((r) => ({ rec: r, user: users.findById(r.userId) }))
    .filter((x): x is { rec: RankingRecord; user: NonNullable<typeof x.user> } => x.user !== null);

  return types.map((type) => {
    const sorted = [...allUsers];
    if (type === 3) {
      // Battle power
      sorted.sort(
        (a, b) =>
          b.user.arenaInfo.eloScore +
          b.user.arenaInfo.operateScore -
          (a.user.arenaInfo.eloScore + a.user.arenaInfo.operateScore),
      );
    } else if (type === 4) {
      // Level
      sorted.sort((a, b) => b.user.level - a.user.level || b.user.exp - a.user.exp);
    } else if (type === 5) {
      // Achievement points
      sorted.sort(
        (a, b) =>
          metaRepo.getOrCreate(b.user.userId).achievement.achievePoint -
          metaRepo.getOrCreate(a.user.userId).achievement.achievePoint,
      );
    }

    const top = sorted.map((item) => {
      const m = metaRepo.getOrCreate(item.user.userId);
      return {
        change: 0,
        userInfo: {
          userId: item.user.userId,
          userName: item.user.userName,
          tagline: item.user.tagline,
          level: item.user.level,
          exp: item.user.exp,
          vipGrade: item.user.vipGrade,
          changeNameTimes: item.user.changeNameTimes,
        },
        avatarInfo: item.user.avatarInfo,
        arenaInfo: item.user.arenaInfo,
        achievement: m.achievement,
        rankingSeasonInfo: serializeRankingRecord(item.rec),
      };
    });

    const myIdx = sorted.findIndex((x) => x.user.userId === selfUserId);
    return {
      type,
      top,
      myTop: myIdx >= 0 ? myIdx + 1 : '',
    };
  });
}
