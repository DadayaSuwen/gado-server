import { createHash } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type {
  LoginOrRegisterInput,
  UserHeroRecord,
  UserRecord,
  UserRepository,
} from './types.js';

/** Default unlocked starter roster IDs compatible with Gado Fight's hero schema (type == 1). */
export const DEFAULT_HERO_IDS = [
  10000, 10100, 10200, 10300, 10400, 10500, 10600, 10700, 10800, 10900,
];

const DEFAULT_VIDEO_SETTINGS = {
  isAA: true,
  isHalo: false,
  isNoise: false,
  isFps: true,
  isRefract: false,
  resolutionLevel: 1,
};

const DEFAULT_AUDIO_SETTINGS = {
  hero: { isOpen: true },
  music: { isOpen: true, volume: 1 },
  effect: { isOpen: true, volume: 1 },
};

const DEFAULT_EMOJI_SETTINGS = {
  '1': 0,
  '2': 0,
  '3': 0,
  '4': 0,
  '5': 0,
};

const FIELD_COLUMN_MAP = {
  videoSettings: 'video_settings_json',
  audioSettings: 'audio_settings_json',
  generalSettings: 'general_settings_json',
  matchSettings: 'match_settings_json',
  emojiSettingInfo: 'emoji_settings_json',
  guideInfo: 'guide_info_json',
  remindInfo: 'remind_info_json',
  comboInfo: 'combo_info_json',
  teachInfo: 'teach_info_json',
  storyProgress: 'story_progress_json',
} as const;

interface RawUserRow {
  user_id: number;
  device_id: string;
  acc_name: string | null;
  passwd_hash: string | null;
  acc_type: number;
  channel_id: number;
  user_name: string;
  tagline: string;
  level: number;
  exp: number;
  vip_grade: number;
  change_name_times: number;
  avatar_type: number;
  avatar_id: number;
  frame_id: number;
  custom_avatar: string;
  copper: number;
  diamond: number;
  elo_score: number;
  operate_score: number;
  video_settings_json: string;
  audio_settings_json: string;
  general_settings_json: string;
  match_settings_json: string;
  emoji_settings_json: string;
  guide_info_json: string;
  remind_info_json: string;
  combo_info_json: string;
  teach_info_json: string;
  story_progress_json: string;
  created_at: number;
  last_login_at: number;
}

interface RawHeroRow {
  hero_id: number;
  is_unlock: number;
  is_publish: number;
  equiped_skin: number;
  equiped_anim: number | string;
  inning_count: number;
  inning_win_count: number;
}

function parseEquipedAnim(raw: number | string): Record<string, number> {
  if (typeof raw === 'string' && raw.trim().startsWith('{')) {
    try {
      const parsed: unknown = JSON.parse(raw);
      if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as Record<string, number>;
      }
    } catch {
      // ignore malformed json
    }
  }
  return {};
}

function hashPassword(passwd: string): string {
  return createHash('sha256').update(`gado:${passwd}`).digest('hex');
}

function safeParseObject(raw: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // ignore malformed json
  }
  return {};
}

export class SqliteUserRepository implements UserRepository {
  constructor(private readonly db: DatabaseSync) {}

  private hydrate(row: RawUserRow): UserRecord {
    const heroRows = this.db
      .prepare('SELECT * FROM user_heroes WHERE user_id = ? ORDER BY hero_id ASC')
      .all(row.user_id) as unknown as RawHeroRow[];

    const heroes: UserHeroRecord[] = heroRows.map((h) => ({
      heroId: h.hero_id,
      isUnlock: h.is_unlock === 1,
      isPublish: h.is_publish === 1,
      equipedSkin: h.equiped_skin,
      equipedAnim: parseEquipedAnim(h.equiped_anim),
      inningCount: h.inning_count,
      inningWinCount: h.inning_win_count,
    }));

    return {
      userId: row.user_id,
      deviceId: row.device_id,
      accName: row.acc_name,
      passwdHash: row.passwd_hash,
      accType: row.acc_type,
      channelId: row.channel_id,
      userName: row.user_name,
      tagline: row.tagline,
      level: row.level,
      exp: row.exp,
      vipGrade: row.vip_grade,
      changeNameTimes: row.change_name_times ?? 1,
      avatarInfo: {
        avatar: {
          type: row.avatar_type,
          avatarId: row.avatar_id,
          frameId: row.frame_id,
          customAvatar: row.custom_avatar,
        },
      },
      currency: {
        '50001': row.copper,
        '50002': row.diamond,
        '50003': row.exp,
        '50004': 99,
      },
      arenaInfo: {
        eloScore: row.elo_score,
        operateScore: row.operate_score,
      },
      videoSettings: safeParseObject(row.video_settings_json),
      audioSettings: safeParseObject(row.audio_settings_json),
      generalSettings: safeParseObject(row.general_settings_json),
      matchSettings: safeParseObject(row.match_settings_json),
      emojiSettingInfo: safeParseObject(row.emoji_settings_json),
      guideInfo: safeParseObject(row.guide_info_json),
      remindInfo: safeParseObject(row.remind_info_json),
      comboInfo: safeParseObject(row.combo_info_json),
      teachInfo: safeParseObject(row.teach_info_json),
      storyProgress: safeParseObject(row.story_progress_json),
      heroes,
      createdAt: row.created_at,
      lastLoginAt: row.last_login_at,
    };
  }

  private seedDefaultHeroes(userId: number): void {
    const stmt = this.db.prepare(`
      INSERT OR IGNORE INTO user_heroes (user_id, hero_id, is_unlock, is_publish, equiped_skin, equiped_anim)
      VALUES (?, ?, 1, 1, ?, '{}')
    `);
    for (const heroId of DEFAULT_HERO_IDS) {
      stmt.run(userId, heroId, heroId);
    }
  }

  private createUser(input: LoginOrRegisterInput): UserRecord {
    const now = Date.now();
    const accName = input.accName && input.accName.trim() !== '' ? input.accName.trim() : null;
    const passwdHash = input.passwd ? hashPassword(input.passwd) : null;
    const tempName = accName ?? `侠客_${Math.floor(1000 + Math.random() * 9000)}`;

    const result = this.db
      .prepare(`
        INSERT INTO users (
          device_id, acc_name, passwd_hash, acc_type, channel_id, user_name,
          video_settings_json, audio_settings_json, general_settings_json,
          match_settings_json, emoji_settings_json, created_at, last_login_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, '{}', '{}', ?, ?, ?)
      `)
      .run(
        input.deviceId || 'unknown-device',
        accName,
        passwdHash,
        input.accType ?? 1,
        input.channelId ?? 1,
        tempName,
        JSON.stringify(DEFAULT_VIDEO_SETTINGS),
        JSON.stringify(DEFAULT_AUDIO_SETTINGS),
        JSON.stringify(DEFAULT_EMOJI_SETTINGS),
        now,
        now,
      );

    const userId = Number(result.lastInsertRowid);
    if (!accName) {
      const displayName =
        input.displayName && input.displayName.trim() !== ''
          ? input.displayName.trim().slice(0, 14)
          : `侠客${userId}`;
      this.db.prepare('UPDATE users SET user_name = ? WHERE user_id = ?').run(displayName, userId);
    }
    this.seedDefaultHeroes(userId);
    return this.findById(userId)!;
  }

  public findById(userId: number): UserRecord | null {
    const row = this.db
      .prepare('SELECT * FROM users WHERE user_id = ?')
      .get(userId) as unknown as RawUserRow | undefined;
    return row ? this.hydrate(row) : null;
  }

  public findByDeviceId(deviceId: string): UserRecord | null {
    const row = this.db
      .prepare('SELECT * FROM users WHERE device_id = ? ORDER BY last_login_at DESC LIMIT 1')
      .get(deviceId) as unknown as RawUserRow | undefined;
    return row ? this.hydrate(row) : null;
  }

  public findByAccName(accName: string): UserRecord | null {
    const row = this.db
      .prepare('SELECT * FROM users WHERE acc_name = ?')
      .get(accName) as unknown as RawUserRow | undefined;
    return row ? this.hydrate(row) : null;
  }

  public loginOrCreate(input: LoginOrRegisterInput): { user: UserRecord; isCreate: boolean } {
    let existing: UserRecord | null = null;
    if (input.accName && input.accName.trim() !== '') {
      existing = this.findByAccName(input.accName.trim());
    } else if (input.userId && input.userId > 0) {
      existing = this.findById(input.userId);
    }
    if (!existing && input.deviceId) {
      existing = this.findByDeviceId(input.deviceId);
    }

    if (existing) {
      this.db.prepare('UPDATE users SET last_login_at = ? WHERE user_id = ?').run(Date.now(), existing.userId);
      this.seedDefaultHeroes(existing.userId);
      return { user: this.findById(existing.userId)!, isCreate: false };
    }

    return { user: this.createUser(input), isCreate: true };
  }

  public register(
    input: Required<Pick<LoginOrRegisterInput, 'deviceId' | 'accName' | 'passwd'>> & LoginOrRegisterInput,
  ): { user: UserRecord; error?: string } {
    const existing = this.findByAccName(input.accName.trim());
    if (existing) {
      return { user: existing, error: 'Account already exists' };
    }
    return { user: this.createUser(input) };
  }

  public updateProfile(
    userId: number,
    patch: Partial<Pick<UserRecord, 'userName' | 'tagline' | 'level' | 'exp' | 'changeNameTimes'>>,
  ): UserRecord | null {
    const current = this.findById(userId);
    if (!current) return null;
    this.db
      .prepare(
        'UPDATE users SET user_name = ?, tagline = ?, level = ?, exp = ?, change_name_times = ? WHERE user_id = ?',
      )
      .run(
        patch.userName ?? current.userName,
        patch.tagline ?? current.tagline,
        patch.level ?? current.level,
        patch.exp ?? current.exp,
        patch.changeNameTimes ?? current.changeNameTimes,
        userId,
      );
    return this.findById(userId);
  }

  public updateAvatar(
    userId: number,
    patch: Partial<UserRecord['avatarInfo']['avatar']>,
  ): UserRecord | null {
    const current = this.findById(userId);
    if (!current) return null;
    const av = current.avatarInfo.avatar;
    this.db
      .prepare(
        'UPDATE users SET avatar_type = ?, avatar_id = ?, frame_id = ?, custom_avatar = ? WHERE user_id = ?',
      )
      .run(
        patch.type ?? av.type,
        patch.avatarId ?? av.avatarId,
        patch.frameId ?? av.frameId,
        patch.customAvatar ?? av.customAvatar,
        userId,
      );
    return this.findById(userId);
  }

  public updateJsonField(
    userId: number,
    field: keyof typeof FIELD_COLUMN_MAP,
    value: Record<string, unknown>,
  ): UserRecord | null {
    const col = FIELD_COLUMN_MAP[field];
    this.db
      .prepare(`UPDATE users SET ${col} = ? WHERE user_id = ?`)
      .run(JSON.stringify(value), userId);
    return this.findById(userId);
  }

  public equipHeroSkin(userId: number, heroId: number, skinId: number): void {
    this.db
      .prepare(`
        INSERT INTO user_heroes (user_id, hero_id, is_unlock, is_publish, equiped_skin, equiped_anim)
        VALUES (?, ?, 1, 1, ?, 0)
        ON CONFLICT(user_id, hero_id) DO UPDATE SET equiped_skin = excluded.equiped_skin
      `)
      .run(userId, heroId, skinId);
  }

  public equipHeroAnim(userId: number, heroId: number, animId: number, subtype = 1): void {
    const existing = this.db
      .prepare('SELECT equiped_anim FROM user_heroes WHERE user_id = ? AND hero_id = ?')
      .get(userId, heroId) as unknown as { equiped_anim: number | string } | undefined;
    const animMap = existing ? parseEquipedAnim(existing.equiped_anim) : {};
    animMap[String(subtype)] = animId;
    this.db
      .prepare(`
        INSERT INTO user_heroes (user_id, hero_id, is_unlock, is_publish, equiped_skin, equiped_anim)
        VALUES (?, ?, 1, 1, ?, ?)
        ON CONFLICT(user_id, hero_id) DO UPDATE SET equiped_anim = excluded.equiped_anim
      `)
      .run(userId, heroId, heroId, JSON.stringify(animMap));
  }

  public recordMatchOutcome(userId: number, heroIds: number[], won: boolean): void {
    const winInc = won ? 1 : 0;
    const eloDelta = won ? 20 : -15;
    this.db
      .prepare('UPDATE users SET elo_score = MAX(0, elo_score + ?), exp = exp + ? WHERE user_id = ?')
      .run(eloDelta, won ? 50 : 20, userId);

    const stmt = this.db.prepare(`
      UPDATE user_heroes
      SET inning_count = inning_count + 1, inning_win_count = inning_win_count + ?
      WHERE user_id = ? AND hero_id = ?
    `);
    for (const heroId of heroIds) {
      if (heroId > 0) stmt.run(winInc, userId, heroId);
    }
  }

  public addCurrency(userId: number, deltas: Record<string, number>): Record<string, number> | null {
    const current = this.findById(userId);
    if (!current) return null;
    const copperDelta = Math.floor(deltas['50001'] ?? 0);
    const diamondDelta = Math.floor(deltas['50002'] ?? 0);
    const expDelta = Math.floor(deltas['50003'] ?? 0);
    this.db
      .prepare('UPDATE users SET copper = MAX(0, copper + ?), diamond = MAX(0, diamond + ?), exp = MAX(0, exp + ?) WHERE user_id = ?')
      .run(copperDelta, diamondDelta, expDelta, userId);
    return this.findById(userId)?.currency ?? null;
  }

  public spendCurrency(userId: number, currencyId: number, amount: number): Record<string, number> | null {
    const current = this.findById(userId);
    if (!current) return null;
    const cost = Math.max(0, Math.floor(amount));
    if (cost === 0) return current.currency;
    if (currencyId === 50001) {
      const res = this.db
        .prepare('UPDATE users SET copper = copper - ? WHERE user_id = ? AND copper >= ?')
        .run(cost, userId, cost);
      return Number(res.changes) > 0 ? this.findById(userId)!.currency : null;
    }
    if (currencyId === 50002) {
      const res = this.db
        .prepare('UPDATE users SET diamond = diamond - ? WHERE user_id = ? AND diamond >= ?')
        .run(cost, userId, cost);
      return Number(res.changes) > 0 ? this.findById(userId)!.currency : null;
    }
    return current.currency;
  }

  public searchByNameOrId(query: string, limit = 20): UserRecord[] {
    const trimmed = query.trim();
    if (trimmed === '') return [];
    const asNum = Number.parseInt(trimmed, 10);
    const rows = (
      Number.isFinite(asNum) && String(asNum) === trimmed
        ? this.db
            .prepare('SELECT * FROM users WHERE user_id = ? OR user_name LIKE ? LIMIT ?')
            .all(asNum, `%${trimmed}%`, limit)
        : this.db
            .prepare('SELECT * FROM users WHERE user_name LIKE ? LIMIT ?')
            .all(`%${trimmed}%`, limit)
    ) as unknown as RawUserRow[];
    return rows.map((r) => this.hydrate(r));
  }
}
