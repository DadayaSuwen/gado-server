import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const MIGRATIONS: string[] = [
  `
  CREATE TABLE IF NOT EXISTS schema_migrations (
    id INTEGER PRIMARY KEY,
    applied_at INTEGER NOT NULL
  );
  `,
  `
  CREATE TABLE IF NOT EXISTS users (
    user_id INTEGER PRIMARY KEY AUTOINCREMENT,
    device_id TEXT NOT NULL,
    acc_name TEXT UNIQUE,
    passwd_hash TEXT,
    acc_type INTEGER NOT NULL DEFAULT 1,
    channel_id INTEGER NOT NULL DEFAULT 1,
    user_name TEXT NOT NULL,
    tagline TEXT NOT NULL DEFAULT '',
    level INTEGER NOT NULL DEFAULT 1,
    exp INTEGER NOT NULL DEFAULT 0,
    vip_grade INTEGER NOT NULL DEFAULT 0,
    avatar_type INTEGER NOT NULL DEFAULT 1,
    avatar_id INTEGER NOT NULL DEFAULT 30001,
    frame_id INTEGER NOT NULL DEFAULT 40001,
    custom_avatar TEXT NOT NULL DEFAULT '',
    copper INTEGER NOT NULL DEFAULT 999999,
    diamond INTEGER NOT NULL DEFAULT 999999,
    elo_score INTEGER NOT NULL DEFAULT 1000,
    operate_score INTEGER NOT NULL DEFAULT 1000,
    video_settings_json TEXT NOT NULL,
    audio_settings_json TEXT NOT NULL,
    general_settings_json TEXT NOT NULL,
    match_settings_json TEXT NOT NULL,
    emoji_settings_json TEXT NOT NULL,
    guide_info_json TEXT NOT NULL DEFAULT '{}',
    remind_info_json TEXT NOT NULL DEFAULT '{}',
    combo_info_json TEXT NOT NULL DEFAULT '{}',
    teach_info_json TEXT NOT NULL DEFAULT '{}',
    story_progress_json TEXT NOT NULL DEFAULT '{}',
    created_at INTEGER NOT NULL,
    last_login_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_users_device_id ON users(device_id);
  `,
  `
  CREATE TABLE IF NOT EXISTS user_heroes (
    user_id INTEGER NOT NULL,
    hero_id INTEGER NOT NULL,
    is_unlock INTEGER NOT NULL DEFAULT 1,
    is_publish INTEGER NOT NULL DEFAULT 1,
    equiped_skin INTEGER NOT NULL,
    equiped_anim INTEGER NOT NULL DEFAULT 0,
    inning_count INTEGER NOT NULL DEFAULT 0,
    inning_win_count INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (user_id, hero_id),
    FOREIGN KEY (user_id) REFERENCES users(user_id) ON DELETE CASCADE
  );
  `,
  `
  CREATE TABLE IF NOT EXISTS friendships (
    user_id INTEGER NOT NULL,
    target_id INTEGER NOT NULL,
    status TEXT NOT NULL, -- 'friend' | 'pending' | 'blocked'
    created_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, target_id),
    FOREIGN KEY (user_id) REFERENCES users(user_id) ON DELETE CASCADE,
    FOREIGN KEY (target_id) REFERENCES users(user_id) ON DELETE CASCADE
  );
  `,
  `
  CREATE TABLE IF NOT EXISTS battle_records (
    record_id INTEGER PRIMARY KEY AUTOINCREMENT,
    room_id INTEGER NOT NULL,
    conv INTEGER NOT NULL,
    match_type INTEGER NOT NULL,
    scene TEXT NOT NULL,
    red_user_id INTEGER NOT NULL,
    blue_user_id INTEGER NOT NULL,
    winner_user_id INTEGER NOT NULL DEFAULT 0,
    game_result_state INTEGER NOT NULL DEFAULT 0,
    summary_json TEXT NOT NULL,
    frames_json TEXT NOT NULL,
    likes INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_battle_records_red ON battle_records(red_user_id);
  CREATE INDEX IF NOT EXISTS idx_battle_records_blue ON battle_records(blue_user_id);
  `,
  `
  CREATE TABLE IF NOT EXISTS mails (
    mail_id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    title TEXT NOT NULL,
    content TEXT NOT NULL,
    attachments_json TEXT NOT NULL DEFAULT '[]',
    is_read INTEGER NOT NULL DEFAULT 0,
    is_claimed INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    FOREIGN KEY (user_id) REFERENCES users(user_id) ON DELETE CASCADE
  );
  `,
  `
  CREATE TABLE IF NOT EXISTS rankings (
    season_id INTEGER NOT NULL,
    user_id INTEGER NOT NULL,
    rank_level INTEGER NOT NULL DEFAULT 1,
    stars INTEGER NOT NULL DEFAULT 0,
    score INTEGER NOT NULL DEFAULT 1000,
    inning_count INTEGER NOT NULL DEFAULT 0,
    inning_win_count INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (season_id, user_id),
    FOREIGN KEY (user_id) REFERENCES users(user_id) ON DELETE CASCADE
  );
  `,
  `
  ALTER TABLE users ADD COLUMN change_name_times INTEGER NOT NULL DEFAULT 1;
  `,
  `
  CREATE TABLE IF NOT EXISTS chat_messages (
    msg_id INTEGER PRIMARY KEY AUTOINCREMENT,
    ch_id INTEGER NOT NULL,
    ch_key TEXT NOT NULL,
    sender_id INTEGER NOT NULL,
    receiver_id INTEGER NOT NULL DEFAULT 0,
    chat_type_id INTEGER NOT NULL DEFAULT 1,
    content TEXT NOT NULL,
    params_json TEXT NOT NULL DEFAULT '[]',
    created_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_chat_ch ON chat_messages(ch_id, ch_key, msg_id);
  `,
  `
  CREATE TABLE IF NOT EXISTS user_meta (
    user_id INTEGER PRIMARY KEY,
    owned_skins_json TEXT NOT NULL DEFAULT '[]',
    owned_anims_json TEXT NOT NULL DEFAULT '[]',
    owned_emojis_json TEXT NOT NULL DEFAULT '[]',
    owned_ornaments_json TEXT NOT NULL DEFAULT '[]',
    owned_ui_anims_json TEXT NOT NULL DEFAULT '[]',
    owned_avatars_json TEXT NOT NULL DEFAULT '[30001]',
    owned_frames_json TEXT NOT NULL DEFAULT '[40001]',
    ui_anim_setting_json TEXT NOT NULL DEFAULT '{}',
    equipped_ornaments_json TEXT NOT NULL DEFAULT '[]',
    achieve_json TEXT NOT NULL DEFAULT '{"achievePoint":0,"maxShowSlot":3,"unlockShowSlot":1,"achieveShowSlotList":[0],"achieveList":[]}',
    daily_info_json TEXT NOT NULL DEFAULT '{"checkInAcitivty":false,"claimedIds":[]}',
    custom_times INTEGER NOT NULL DEFAULT 0,
    FOREIGN KEY (user_id) REFERENCES users(user_id) ON DELETE CASCADE
  );
  CREATE TABLE IF NOT EXISTS reports (
    report_id INTEGER PRIMARY KEY AUTOINCREMENT,
    reporter_id INTEGER NOT NULL,
    target_id INTEGER NOT NULL,
    reason TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS announcements (
    annc_id INTEGER PRIMARY KEY AUTOINCREMENT,
    type INTEGER NOT NULL DEFAULT 2,
    grp INTEGER NOT NULL DEFAULT 1,
    idx INTEGER NOT NULL DEFAULT 1,
    autoopen TEXT NOT NULL DEFAULT '0',
    title TEXT NOT NULL,
    content TEXT NOT NULL,
    button_json TEXT NOT NULL DEFAULT '{"config":"0|1;知道了"}',
    enabled INTEGER NOT NULL DEFAULT 1,
    created_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS banned_users (
    user_id INTEGER PRIMARY KEY,
    reason TEXT NOT NULL DEFAULT '',
    expires_at INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL
  );
  INSERT INTO announcements (type, grp, idx, autoopen, title, content, button_json, enabled, created_at)
  SELECT 2, 1, 1, '0', '欢迎来到鬼斗自建私服', '私服已支持好友联机、快速匹配、世界与私聊、冒险存档、邮件、排行榜、商店与成就系统。祝玩得开心！', '{"config":"0|1;知道了"}', 1, 1700000000
  WHERE NOT EXISTS (SELECT 1 FROM announcements);
  `,
];

export class GameDatabase {
  public readonly db: DatabaseSync;

  constructor(dbPath: string) {
    if (dbPath !== ':memory:') {
      mkdirSync(dirname(dbPath), { recursive: true });
    }
    this.db = new DatabaseSync(dbPath);
    this.db.exec('PRAGMA foreign_keys = ON;');
    if (dbPath !== ':memory:') {
      this.db.exec('PRAGMA journal_mode = WAL;');
    }
    this.migrate();
  }

  private migrate(): void {
    this.db.exec(MIGRATIONS[0]);
    const existing = new Set<number>(
      (this.db.prepare('SELECT id FROM schema_migrations').all() as Array<{ id: number }>).map(
        (r) => r.id,
      ),
    );
    const insert = this.db.prepare(
      'INSERT INTO schema_migrations (id, applied_at) VALUES (?, ?)',
    );
    for (let i = 1; i < MIGRATIONS.length; i++) {
      if (!existing.has(i)) {
        this.db.exec(MIGRATIONS[i]);
        insert.run(i, Date.now());
      }
    }
  }

  public close(): void {
    this.db.close();
  }
}
