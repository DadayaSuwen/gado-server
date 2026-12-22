import type { DatabaseSync } from 'node:sqlite';
import type { AchievementState, DailyInfoState, UserMetaRecord, UserMetaRepository } from './types.js';

interface RawMetaRow {
  user_id: number;
  owned_skins_json: string;
  owned_anims_json: string;
  owned_emojis_json: string;
  owned_ornaments_json: string;
  owned_ui_anims_json: string;
  owned_avatars_json: string;
  owned_frames_json: string;
  ui_anim_setting_json: string;
  equipped_ornaments_json: string;
  achieve_json: string;
  daily_info_json: string;
  custom_times: number;
}

const DEFAULT_ACHIEVEMENT: AchievementState = {
  achievePoint: 0,
  maxShowSlot: 3,
  unlockShowSlot: 1,
  achieveShowSlotList: [0],
  achieveList: [
    { achieveId: 101, status: 1, progress: 10, maxProgress: 10 },
  ],
};

const DEFAULT_DAILY: DailyInfoState = {
  checkInAcitivty: false,
  claimedIds: [],
};

function parseJson<T>(raw: string, fallback: T): T {
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function hydrate(row: RawMetaRow): UserMetaRecord {
  const achieve = parseJson<AchievementState>(row.achieve_json, DEFAULT_ACHIEVEMENT);
  return {
    userId: row.user_id,
    ownedSkins: parseJson<number[]>(row.owned_skins_json, []),
    ownedAnims: parseJson<number[]>(row.owned_anims_json, []),
    ownedEmojis: parseJson<number[]>(row.owned_emojis_json, []),
    ownedOrnaments: parseJson<number[]>(row.owned_ornaments_json, []),
    ownedUiAnims: parseJson<number[]>(row.owned_ui_anims_json, []),
    ownedAvatars: parseJson<number[]>(row.owned_avatars_json, [30001]),
    ownedFrames: parseJson<number[]>(row.owned_frames_json, [40001]),
    uiAnimSettingInfo: parseJson<Record<string, number>>(row.ui_anim_setting_json, {}),
    equippedOrnaments: parseJson<Array<{ heroId: number; oid: number }>>(row.equipped_ornaments_json, []),
    achievement: {
      achievePoint: achieve.achievePoint ?? 0,
      maxShowSlot: achieve.maxShowSlot ?? 3,
      unlockShowSlot: achieve.unlockShowSlot ?? 1,
      achieveShowSlotList: Array.isArray(achieve.achieveShowSlotList) ? achieve.achieveShowSlotList : [0],
      achieveList: Array.isArray(achieve.achieveList) ? achieve.achieveList : [],
    },
    dailyInfo: parseJson<DailyInfoState>(row.daily_info_json, DEFAULT_DAILY),
    customTimes: row.custom_times ?? 0,
  };
}

export class SqliteUserMetaRepository implements UserMetaRepository {
  constructor(private readonly db: DatabaseSync) {}

  public getOrCreate(userId: number): UserMetaRecord {
    this.db
      .prepare('INSERT OR IGNORE INTO user_meta (user_id, achieve_json) VALUES (?, ?)')
      .run(userId, JSON.stringify(DEFAULT_ACHIEVEMENT));
    const row = this.db
      .prepare('SELECT * FROM user_meta WHERE user_id = ?')
      .get(userId) as unknown as RawMetaRow;
    return hydrate(row);
  }

  public update(userId: number, patch: Partial<Omit<UserMetaRecord, 'userId'>>): UserMetaRecord {
    const cur = this.getOrCreate(userId);
    const next: UserMetaRecord = {
      ...cur,
      ...patch,
      userId,
    };
    this.db
      .prepare(`
        UPDATE user_meta SET
          owned_skins_json = ?,
          owned_anims_json = ?,
          owned_emojis_json = ?,
          owned_ornaments_json = ?,
          owned_ui_anims_json = ?,
          owned_avatars_json = ?,
          owned_frames_json = ?,
          ui_anim_setting_json = ?,
          equipped_ornaments_json = ?,
          achieve_json = ?,
          daily_info_json = ?,
          custom_times = ?
        WHERE user_id = ?
      `)
      .run(
        JSON.stringify(next.ownedSkins),
        JSON.stringify(next.ownedAnims),
        JSON.stringify(next.ownedEmojis),
        JSON.stringify(next.ownedOrnaments),
        JSON.stringify(next.ownedUiAnims),
        JSON.stringify(next.ownedAvatars),
        JSON.stringify(next.ownedFrames),
        JSON.stringify(next.uiAnimSettingInfo),
        JSON.stringify(next.equippedOrnaments),
        JSON.stringify(next.achievement),
        JSON.stringify(next.dailyInfo),
        next.customTimes,
        userId,
      );
    return next;
  }

  public addOwnedItem(userId: number, itemId: number): UserMetaRecord {
    const cur = this.getOrCreate(userId);
    const pushUnique = (arr: number[], id: number): number[] => (arr.includes(id) ? arr : [...arr, id]);

    if (itemId >= 10000 && itemId < 20000) {
      return this.update(userId, { ownedSkins: pushUnique(cur.ownedSkins, itemId) });
    }
    if (itemId >= 30000 && itemId < 40000) {
      return this.update(userId, { ownedAvatars: pushUnique(cur.ownedAvatars, itemId) });
    }
    if (itemId >= 40000 && itemId < 50000) {
      return this.update(userId, { ownedFrames: pushUnique(cur.ownedFrames, itemId) });
    }
    if (itemId >= 60000 && itemId < 70000) {
      return this.update(userId, { ownedEmojis: pushUnique(cur.ownedEmojis, itemId) });
    }
    if (itemId >= 70000 && itemId < 80000) {
      return this.update(userId, { ownedAnims: pushUnique(cur.ownedAnims, itemId) });
    }
    if (itemId >= 80000 && itemId < 90000) {
      return this.update(userId, { ownedUiAnims: pushUnique(cur.ownedUiAnims, itemId) });
    }
    if (itemId >= 100000) {
      return this.update(userId, { ownedOrnaments: pushUnique(cur.ownedOrnaments, itemId) });
    }
    return this.update(userId, { ownedSkins: pushUnique(cur.ownedSkins, itemId) });
  }

  public incrementCustomTimes(userId: number): number {
    const cur = this.getOrCreate(userId);
    const next = cur.customTimes + 1;
    this.update(userId, { customTimes: next });
    return next;
  }
}
