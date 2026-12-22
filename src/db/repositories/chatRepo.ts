import type { DatabaseSync } from 'node:sqlite';
import type { AppendChatInput, ChatMessageRecord, ChatRepository } from './types.js';

interface RawChatRow {
  msg_id: number;
  ch_id: number;
  ch_key: string;
  sender_id: number;
  receiver_id: number;
  chat_type_id: number;
  content: string;
  params_json: string;
  created_at: number;
}

function mapChatRow(row: RawChatRow): ChatMessageRecord {
  let params: Array<string | number> = [];
  try {
    const parsed: unknown = JSON.parse(row.params_json);
    if (Array.isArray(parsed)) {
      params = parsed.filter((x): x is string | number => typeof x === 'string' || typeof x === 'number');
    }
  } catch {
    params = [];
  }
  return {
    msgId: row.msg_id,
    chId: row.ch_id,
    chKey: row.ch_key,
    senderId: row.sender_id,
    receiverId: row.receiver_id,
    chatTypeId: row.chat_type_id,
    content: row.content,
    params,
    createdAt: row.created_at,
  };
}

export class SqliteChatRepository implements ChatRepository {
  constructor(private readonly db: DatabaseSync) {}

  public append(input: AppendChatInput): ChatMessageRecord {
    const createdAt = Date.now();
    const receiverId = input.receiverId ?? 0;
    const chatTypeId = input.chatTypeId ?? 1;
    const params = input.params ?? [input.content];

    const res = this.db
      .prepare(`
        INSERT INTO chat_messages (
          ch_id, ch_key, sender_id, receiver_id, chat_type_id, content, params_json, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `)
      .run(
        input.chId,
        input.chKey,
        input.senderId,
        receiverId,
        chatTypeId,
        input.content,
        JSON.stringify(params),
        createdAt,
      );

    return {
      msgId: Number(res.lastInsertRowid),
      chId: input.chId,
      chKey: input.chKey,
      senderId: input.senderId,
      receiverId,
      chatTypeId,
      content: input.content,
      params,
      createdAt,
    };
  }

  public getLatestWorldMsgId(): number {
    const row = this.db
      .prepare('SELECT COALESCE(MAX(msg_id), 0) AS latest FROM chat_messages WHERE ch_id = 1')
      .get() as unknown as { latest: number } | undefined;
    return row?.latest ?? 0;
  }

  public listWorld(limit = 50): ChatMessageRecord[] {
    const rows = this.db
      .prepare(`
        SELECT msg_id, ch_id, ch_key, sender_id, receiver_id, chat_type_id, content, params_json, created_at
        FROM chat_messages
        WHERE ch_id = 1
        ORDER BY msg_id DESC
        LIMIT ?
      `)
      .all(limit) as unknown as RawChatRow[];
    return rows.reverse().map(mapChatRow);
  }

  public listFriendChannelsForUser(userId: number, limitPerChannel = 30): ChatMessageRecord[] {
    const keys = this.db
      .prepare(`
        SELECT DISTINCT ch_key
        FROM chat_messages
        WHERE ch_id = 2 AND (sender_id = ? OR receiver_id = ?)
      `)
      .all(userId, userId) as unknown as Array<{ ch_key: string }>;

    const result: ChatMessageRecord[] = [];
    const stmt = this.db.prepare(`
      SELECT msg_id, ch_id, ch_key, sender_id, receiver_id, chat_type_id, content, params_json, created_at
      FROM chat_messages
      WHERE ch_id = 2 AND ch_key = ?
      ORDER BY msg_id DESC
      LIMIT ?
    `);

    for (const { ch_key } of keys) {
      const rows = stmt.all(ch_key, limitPerChannel) as unknown as RawChatRow[];
      result.push(...rows.reverse().map(mapChatRow));
    }
    return result;
  }
}
