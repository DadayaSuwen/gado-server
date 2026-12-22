import type { DatabaseSync } from 'node:sqlite';
import type { RankingRecord, RankingRepository } from './types.js';

export const CURRENT_SEASON_ID = 1;

interface RawRankingRow {
  season_id: number;
  user_id: number;
  rank_level: number;
  stars: number;
  score: number;
  inning_count: number;
  inning_win_count: number;
}

function mapRow(row: RawRankingRow): RankingRecord {
  return {
    seasonId: row.season_id,
    userId: row.user_id,
    rankLevel: row.rank_level,
    stars: row.stars,
    score: row.score,
    inningCount: row.inning_count,
    inningWinCount: row.inning_win_count,
  };
}

export class SqliteRankingRepository implements RankingRepository {
  constructor(private readonly db: DatabaseSync) {}

  public getOrCreate(userId: number, seasonId = CURRENT_SEASON_ID): RankingRecord {
    this.db
      .prepare(`
        INSERT OR IGNORE INTO rankings (season_id, user_id, rank_level, stars, score, inning_count, inning_win_count)
        VALUES (?, ?, 1, 0, 1000, 0, 0)
      `)
      .run(seasonId, userId);
    const row = this.db
      .prepare('SELECT * FROM rankings WHERE season_id = ? AND user_id = ?')
      .get(seasonId, userId) as unknown as RawRankingRow;
    return mapRow(row);
  }

  public recordMatch(userId: number, won: boolean, seasonId = CURRENT_SEASON_ID): RankingRecord {
    const cur = this.getOrCreate(userId, seasonId);
    let stars = cur.stars + (won ? 1 : -1);
    let rankLevel = cur.rankLevel;
    if (stars >= 3) {
      stars = 0;
      rankLevel = Math.min(5, rankLevel + 1);
    } else if (stars < 0) {
      if (rankLevel > 1) {
        rankLevel -= 1;
        stars = 2;
      } else {
        stars = 0;
      }
    }
    const score = Math.max(0, cur.score + (won ? 25 : -15));
    const inningCount = cur.inningCount + 1;
    const inningWinCount = cur.inningWinCount + (won ? 1 : 0);

    this.db
      .prepare(`
        UPDATE rankings
        SET rank_level = ?, stars = ?, score = ?, inning_count = ?, inning_win_count = ?
        WHERE season_id = ? AND user_id = ?
      `)
      .run(rankLevel, stars, score, inningCount, inningWinCount, seasonId, userId);

    return { seasonId, userId, rankLevel, stars, score, inningCount, inningWinCount };
  }

  public listTopBySeason(seasonId = CURRENT_SEASON_ID, limit = 50): RankingRecord[] {
    const rows = this.db
      .prepare(`
        SELECT * FROM rankings
        WHERE season_id = ?
        ORDER BY rank_level DESC, stars DESC, score DESC, inning_win_count DESC
        LIMIT ?
      `)
      .all(seasonId, limit) as unknown as RawRankingRow[];
    return rows.map(mapRow);
  }

  public settleSeason(seasonId: number): RankingRecord[] {
    return this.listTopBySeason(seasonId, 100);
  }
}
