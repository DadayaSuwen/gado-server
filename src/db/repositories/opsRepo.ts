import type { DatabaseSync } from 'node:sqlite';
import type { AnnouncementRecord, AnnouncementRepository, ReportRepository } from './types.js';

interface RawAnncRow {
  annc_id: number;
  type: number;
  grp: number;
  idx: number;
  autoopen: string;
  title: string;
  content: string;
  button_json: string;
}

export class SqliteAnnouncementRepository implements AnnouncementRepository {
  constructor(private readonly db: DatabaseSync) {}

  public listEnabled(): AnnouncementRecord[] {
    const rows = this.db
      .prepare('SELECT * FROM announcements WHERE enabled = 1 ORDER BY grp ASC, idx ASC, annc_id DESC')
      .all() as unknown as RawAnncRow[];
    return rows.map((r) => {
      let button: Record<string, unknown> = { config: '0|1;知道了' };
      try {
        button = JSON.parse(r.button_json) as Record<string, unknown>;
      } catch {
        // fallback default
      }
      return {
        anncId: r.annc_id,
        type: r.type,
        group: r.grp,
        index: r.idx,
        autoopen: r.autoopen,
        title: r.title,
        content: r.content,
        button,
      };
    });
  }
}

export class SqliteReportRepository implements ReportRepository {
  constructor(private readonly db: DatabaseSync) {}

  public create(reporterId: number, targetId: number, reason: string): number {
    const res = this.db
      .prepare('INSERT INTO reports (reporter_id, target_id, reason, created_at) VALUES (?, ?, ?, ?)')
      .run(reporterId, targetId, reason.slice(0, 500), Math.floor(Date.now() / 1000));
    return Number(res.lastInsertRowid);
  }

  public isBanned(userId: number): boolean {
    const row = this.db
      .prepare('SELECT expires_at FROM banned_users WHERE user_id = ?')
      .get(userId) as unknown as { expires_at: number } | undefined;
    if (!row) return false;
    if (row.expires_at === 0) return true; // permanent ban
    return row.expires_at > Math.floor(Date.now() / 1000);
  }

  public banUser(userId: number, reason: string, durationSec = 0): void {
    const now = Math.floor(Date.now() / 1000);
    const expiresAt = durationSec > 0 ? now + durationSec : 0;
    this.db
      .prepare(`
        INSERT OR REPLACE INTO banned_users (user_id, reason, expires_at, created_at)
        VALUES (?, ?, ?, ?)
      `)
      .run(userId, reason.slice(0, 300), expiresAt, now);
  }

  public unbanUser(userId: number): void {
    this.db.prepare('DELETE FROM banned_users WHERE user_id = ?').run(userId);
  }
}
