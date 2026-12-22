import type { DatabaseSync } from 'node:sqlite';
import type {
  BattleRecord,
  BattleRecordInput,
  BattleRecordRepository,
} from './types.js';

interface RawBattleRow {
  record_id: number;
  room_id: number;
  conv: number;
  match_type: number;
  scene: string;
  red_user_id: number;
  blue_user_id: number;
  winner_user_id: number;
  game_result_state: number;
  summary_json: string;
  frames_json: string;
  likes: number;
  created_at: number;
}

function hydrate(row: RawBattleRow): BattleRecord {
  return {
    recordId: row.record_id,
    roomId: row.room_id,
    conv: row.conv,
    matchType: row.match_type,
    scene: row.scene,
    redUserId: row.red_user_id,
    blueUserId: row.blue_user_id,
    winnerUserId: row.winner_user_id,
    gameResultState: row.game_result_state,
    summary: JSON.parse(row.summary_json) as Record<string, unknown>,
    frames: JSON.parse(row.frames_json) as Array<{ i: number; k: Array<{ f: number[] }> }>,
    likes: row.likes,
    createdAt: row.created_at,
  };
}

export class SqliteBattleRecordRepository implements BattleRecordRepository {
  constructor(private readonly db: DatabaseSync) {}

  public save(input: BattleRecordInput): BattleRecord {
    const now = Date.now();
    const res = this.db
      .prepare(`
        INSERT INTO battle_records (
          room_id, conv, match_type, scene, red_user_id, blue_user_id,
          winner_user_id, game_result_state, summary_json, frames_json, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `)
      .run(
        input.roomId,
        input.conv,
        input.matchType,
        input.scene,
        input.redUserId,
        input.blueUserId,
        input.winnerUserId,
        input.gameResultState,
        JSON.stringify(input.summary),
        JSON.stringify(input.frames),
        now,
      );
    return this.findById(Number(res.lastInsertRowid))!;
  }

  public findById(recordId: number): BattleRecord | null {
    const row = this.db
      .prepare('SELECT * FROM battle_records WHERE record_id = ?')
      .get(recordId) as unknown as RawBattleRow | undefined;
    return row ? hydrate(row) : null;
  }

  public listByUser(userId: number, limit = 20): BattleRecord[] {
    const rows = this.db
      .prepare(`
        SELECT * FROM battle_records
        WHERE red_user_id = ? OR blue_user_id = ?
        ORDER BY created_at DESC
        LIMIT ?
      `)
      .all(userId, userId, limit) as unknown as RawBattleRow[];
    return rows.map(hydrate);
  }

  public listTop(limit = 20): BattleRecord[] {
    const rows = this.db
      .prepare('SELECT * FROM battle_records ORDER BY likes DESC, created_at DESC LIMIT ?')
      .all(limit) as unknown as RawBattleRow[];
    return rows.map(hydrate);
  }

  public like(recordId: number): number {
    this.db
      .prepare('UPDATE battle_records SET likes = likes + 1 WHERE record_id = ?')
      .run(recordId);
    const row = this.db
      .prepare('SELECT likes FROM battle_records WHERE record_id = ?')
      .get(recordId) as unknown as { likes: number } | undefined;
    return row?.likes ?? 0;
  }
}
