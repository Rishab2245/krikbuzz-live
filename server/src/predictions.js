import { bucketFor } from './cricket/sim.js';

/**
 * Predictions: one per fan per over, locked the moment the over's first delivery is stored.
 * Settled as soon as the result is certain: the moment the over reaches 11 runs (it can only
 * finish as 11+), otherwise when its last ball is bowled.
 */
export function createPredictions({ db, bus, log = console }) {
  async function place({ matchId, userId, game, innings, over, bucket }) {
    // The NOT EXISTS guard makes the lock check and the insert one statement, so a prediction
    // can't slip in after the over's first ball has been written.
    try {
      const { rows } = await db.query(
        `INSERT INTO predictions (match_id, user_id, game, innings, over_no, bucket)
         SELECT $1, $2, $3, $4, $5, $6
         WHERE NOT EXISTS (
           SELECT 1 FROM balls WHERE match_id = $1 AND game = $3 AND innings = $4 AND over_no = $5
         )
         RETURNING id, game, innings, over_no, bucket, status, created_at`,
        [matchId, userId, game, innings, over, bucket],
      );
      if (!rows.length) return { error: 'locked' };
      const r = rows[0];
      return { prediction: { id: r.id, game: r.game, innings: r.innings, over: r.over_no, bucket: r.bucket, status: r.status, createdAt: r.created_at } };
    } catch (err) {
      if (err.code === '23505' || /duplicate key|unique/i.test(err.message)) return { error: 'duplicate' };
      throw err;
    }
  }

  /**
   * @param {{ early?: boolean }} opts early = mid-over settlement because the bucket can no
   *   longer change (11+ reached). The final call at the end of the over records the real total.
   */
  async function settleOver(matchId, game, innings, over, { early = false } = {}) {
    const { rows } = await db.query(
      `SELECT COALESCE(SUM((data->>'total')::int), 0) AS runs, MIN(created_at) AS started
       FROM balls WHERE match_id = $1 AND game = $2 AND innings = $3 AND over_no = $4`,
      [matchId, game, innings, over],
    );
    const runs = Number(rows[0].runs);
    const actual = bucketFor(runs);
    if (early && actual !== '11+') return { runs, bucket: actual, settled: 0 }; // not decided yet
    // right bucket = 10, neighbouring bucket = 3, else 0. Anything created after the over
    // started (only possible in a race) is voided rather than scored.
    const res = await db.query(
      `UPDATE predictions SET
         status = CASE WHEN created_at < $6 THEN 'scored' ELSE 'void' END,
         actual_runs = $5,
         scored_at = now(),
         points = CASE
           WHEN created_at >= $6 THEN 0
           WHEN bucket = $7 THEN 10
           WHEN ($7 = '6-10' AND bucket IN ('0-5', '11+')) OR ($7 <> '6-10' AND bucket = '6-10') THEN 3
           ELSE 0 END
       WHERE match_id = $1 AND game = $2 AND innings = $3 AND over_no = $4 AND status = 'open'
       RETURNING user_id, points`,
      [matchId, game, innings, over, runs, rows[0].started, actual],
    );
    if (!early) {
      // predictions decided early were scored on a partial total; record the over's real total
      await db.query(
        `UPDATE predictions SET actual_runs = $5
         WHERE match_id = $1 AND game = $2 AND innings = $3 AND over_no = $4 AND status = 'scored'`,
        [matchId, game, innings, over, runs],
      );
    }
    bus.publish({ type: 'over_result', matchId, game, innings, over, runs, bucket: actual, settled: res.rows.length, early });
    if (res.rows.length) {
      const top = await leaderboard(matchId, 10);
      bus.publish({ type: 'leaderboard', matchId, top });
    }
    return { runs, bucket: actual, settled: res.rows.length };
  }

  /** Overs that will never be bowled (innings ended early) are voided. */
  async function voidAfter(matchId, game, innings, lastOver) {
    await db.query(
      `UPDATE predictions SET status = 'void', points = 0, scored_at = now()
       WHERE match_id = $1 AND game = $2 AND innings = $3 AND over_no > $4 AND status = 'open'`,
      [matchId, game, innings, lastOver],
    );
  }

  async function leaderboard(matchId, limit = 20) {
    const { rows } = await db.query(
      `SELECT u.id AS user_id, u.name,
              COALESCE(SUM(p.points), 0)::int AS points,
              COUNT(*)::int AS predictions,
              COUNT(*) FILTER (WHERE p.points = 10)::int AS exact
       FROM predictions p JOIN users u ON u.id = p.user_id
       WHERE p.match_id = $1
       GROUP BY u.id, u.name
       ORDER BY points DESC, exact DESC, MIN(p.created_at) ASC
       LIMIT $2`,
      [matchId, limit],
    );
    return rows.map((r, i) => ({ rank: i + 1, userId: r.user_id, name: r.name, points: r.points, predictions: r.predictions, exact: r.exact }));
  }

  async function mine(matchId, userId, limit = 30) {
    const { rows } = await db.query(
      `SELECT game, innings, over_no, bucket, status, points, actual_runs, created_at
       FROM predictions WHERE match_id = $1 AND user_id = $2
       ORDER BY created_at DESC LIMIT $3`,
      [matchId, userId, limit],
    );
    return rows.map((r) => ({ game: r.game, innings: r.innings, over: r.over_no, bucket: r.bucket, status: r.status, points: r.points, actualRuns: r.actual_runs }));
  }

  return { place, settleOver, voidAfter, leaderboard, mine, log };
}
