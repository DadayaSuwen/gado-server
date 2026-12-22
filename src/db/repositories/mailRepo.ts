import type { DatabaseSync } from 'node:sqlite';
import type { MailAttachment, MailRecord, MailRepository } from './types.js';

interface RawMailRow {
  mail_id: number;
  user_id: number;
  title: string;
  content: string;
  attachments_json: string;
  is_read: number;
  is_claimed: number;
  created_at: number;
}

function mapMailRow(row: RawMailRow): MailRecord {
  let attachments: MailAttachment[] = [];
  try {
    const parsed: unknown = JSON.parse(row.attachments_json);
    if (Array.isArray(parsed)) {
      attachments = parsed.filter(
        (x): x is MailAttachment =>
          x !== null &&
          typeof x === 'object' &&
          typeof (x as MailAttachment).itemId === 'number' &&
          typeof (x as MailAttachment).count === 'number',
      );
    }
  } catch {
    attachments = [];
  }
  return {
    mailId: row.mail_id,
    userId: row.user_id,
    title: row.title,
    content: row.content,
    attachments,
    isRead: row.is_read === 1,
    isClaimed: row.is_claimed === 1,
    createdAt: row.created_at,
  };
}

export class SqliteMailRepository implements MailRepository {
  constructor(private readonly db: DatabaseSync) {}

  public listByUser(userId: number): MailRecord[] {
    const rows = this.db
      .prepare('SELECT * FROM mails WHERE user_id = ? ORDER BY mail_id DESC')
      .all(userId) as unknown as RawMailRow[];
    return rows.map(mapMailRow);
  }

  public findById(mailId: number): MailRecord | null {
    const row = this.db
      .prepare('SELECT * FROM mails WHERE mail_id = ?')
      .get(mailId) as unknown as RawMailRow | undefined;
    return row ? mapMailRow(row) : null;
  }

  public create(
    userId: number,
    title: string,
    content: string,
    attachments: MailAttachment[] = [],
  ): MailRecord {
    const createdAt = Math.floor(Date.now() / 1000);
    const res = this.db
      .prepare(`
        INSERT INTO mails (user_id, title, content, attachments_json, is_read, is_claimed, created_at)
        VALUES (?, ?, ?, ?, 0, 0, ?)
      `)
      .run(userId, title, content, JSON.stringify(attachments), createdAt);
    return {
      mailId: Number(res.lastInsertRowid),
      userId,
      title,
      content,
      attachments,
      isRead: false,
      isClaimed: false,
      createdAt,
    };
  }

  public ensureWelcomeMail(userId: number): MailRecord[] {
    const existing = this.listByUser(userId);
    if (existing.length > 0) return existing;
    this.create(
      userId,
      '欢迎来到鬼斗私服',
      '感谢游玩！这是一份新手补给礼包，祝你和好友联机愉快。',
      [
        { itemId: 50001, count: 5000 },
        { itemId: 50002, count: 1000 },
      ],
    );
    return this.listByUser(userId);
  }

  public markRead(userId: number, mailId: number): MailRecord | null {
    this.db
      .prepare('UPDATE mails SET is_read = 1 WHERE mail_id = ? AND user_id = ?')
      .run(mailId, userId);
    const mail = this.findById(mailId);
    return mail && mail.userId === userId ? mail : null;
  }

  public claimAttachment(
    userId: number,
    mailId: number,
  ): { mail: MailRecord | null; attachments: MailAttachment[] } {
    const mail = this.findById(mailId);
    if (!mail || mail.userId !== userId) {
      return { mail: null, attachments: [] };
    }
    if (mail.isClaimed || mail.attachments.length === 0) {
      return { mail, attachments: [] };
    }
    this.db
      .prepare('UPDATE mails SET is_read = 1, is_claimed = 1 WHERE mail_id = ? AND user_id = ?')
      .run(mailId, userId);
    return { mail: this.findById(mailId), attachments: mail.attachments };
  }

  public delete(userId: number, mailId: number): boolean {
    const res = this.db
      .prepare('DELETE FROM mails WHERE mail_id = ? AND user_id = ?')
      .run(mailId, userId);
    return Number(res.changes) > 0;
  }
}
