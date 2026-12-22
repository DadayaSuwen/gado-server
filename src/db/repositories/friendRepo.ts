import type { DatabaseSync } from 'node:sqlite';
import type { FriendEntry, FriendRepository, FriendStatus } from './types.js';

interface RawFriendRow {
  user_id: number;
  user_name: string;
  level: number;
  status: FriendStatus;
  avatar_type: number;
  avatar_id: number;
  frame_id: number;
  custom_avatar: string;
}

function mapEntry(row: RawFriendRow): FriendEntry {
  return {
    userId: row.user_id,
    userName: row.user_name,
    level: row.level,
    status: row.status,
    avatarInfo: {
      avatar: {
        type: row.avatar_type,
        avatarId: row.avatar_id,
        frameId: row.frame_id,
        customAvatar: row.custom_avatar,
      },
    },
  };
}

export class SqliteFriendRepository implements FriendRepository {
  constructor(private readonly db: DatabaseSync) {}

  private queryByStatus(userId: number, status: FriendStatus, incoming = false): FriendEntry[] {
    const sql = incoming
      ? `
        SELECT u.user_id, u.user_name, u.level, f.status,
               u.avatar_type, u.avatar_id, u.frame_id, u.custom_avatar
        FROM friendships f
        JOIN users u ON u.user_id = f.user_id
        WHERE f.target_id = ? AND f.status = ?
        ORDER BY f.created_at DESC
      `
      : `
        SELECT u.user_id, u.user_name, u.level, f.status,
               u.avatar_type, u.avatar_id, u.frame_id, u.custom_avatar
        FROM friendships f
        JOIN users u ON u.user_id = f.target_id
        WHERE f.user_id = ? AND f.status = ?
        ORDER BY f.created_at DESC
      `;
    const rows = this.db.prepare(sql).all(userId, status) as unknown as RawFriendRow[];
    return rows.map(mapEntry);
  }

  public getFriends(userId: number): FriendEntry[] {
    return this.queryByStatus(userId, 'friend');
  }

  public getPendingApplications(userId: number): FriendEntry[] {
    return this.queryByStatus(userId, 'pending', true);
  }

  public getBlackList(userId: number): FriendEntry[] {
    return this.queryByStatus(userId, 'blocked');
  }

  public apply(fromUserId: number, targetUserId: number): boolean {
    if (fromUserId === targetUserId) return false;
    this.db
      .prepare(`
        INSERT OR REPLACE INTO friendships (user_id, target_id, status, created_at)
        VALUES (?, ?, 'pending', ?)
      `)
      .run(fromUserId, targetUserId, Date.now());
    return true;
  }

  public approve(userId: number, applicantUserId: number, accept: boolean): boolean {
    this.db
      .prepare("DELETE FROM friendships WHERE user_id = ? AND target_id = ? AND status = 'pending'")
      .run(applicantUserId, userId);

    if (!accept) return true;
    const now = Date.now();
    const stmt = this.db.prepare(`
      INSERT OR REPLACE INTO friendships (user_id, target_id, status, created_at)
      VALUES (?, ?, 'friend', ?)
    `);
    stmt.run(userId, applicantUserId, now);
    stmt.run(applicantUserId, userId, now);
    return true;
  }

  public removeFriend(userId: number, targetUserId: number): void {
    this.db
      .prepare('DELETE FROM friendships WHERE (user_id = ? AND target_id = ?) OR (user_id = ? AND target_id = ?)')
      .run(userId, targetUserId, targetUserId, userId);
  }

  public setBlocked(userId: number, targetUserId: number, blocked: boolean): void {
    if (blocked) {
      this.db
        .prepare(`
          INSERT OR REPLACE INTO friendships (user_id, target_id, status, created_at)
          VALUES (?, ?, 'blocked', ?)
        `)
        .run(userId, targetUserId, Date.now());
    } else {
      this.db
        .prepare("DELETE FROM friendships WHERE user_id = ? AND target_id = ? AND status = 'blocked'")
        .run(userId, targetUserId);
    }
  }
}
