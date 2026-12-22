// Data access for matches and balls. Keeps SQL in one place.

export function rowToBall(row) {
  return {
    ...row.data,
    seq: row.seq,
    matchId: row.match_id,
    commentary: row.commentary ?? null,
    commentarySource: row.commentary_source ?? null,
  };
}

export function createStore(db) {
  return {
    async ensureMatch(m) {
      await db.query(
        `INSERT INTO matches (id, title, venue, teams, overs_per_innings)
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (id) DO NOTHING`,
        [m.id, m.title, m.venue, JSON.stringify(m.teams), m.overs_per_innings],
      );
    },

    async getMatch(id) {
      const { rows } = await db.query('SELECT * FROM matches WHERE id = $1', [id]);
      return rows[0] || null;
    },

    async listMatches() {
      const { rows } = await db.query('SELECT * FROM matches ORDER BY created_at');
      return rows;
    },

    async insertBall(matchId, ball, engineState) {
      await db.query(
        `INSERT INTO balls (match_id, seq, game, innings, over_no, ball_no, data, engine_state)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [matchId, ball.seq, ball.game, ball.innings, ball.over, ball.ball, JSON.stringify(ball), JSON.stringify(engineState)],
      );
    },

    async setCommentary(matchId, seq, text, source) {
      await db.query(
        'UPDATE balls SET commentary = $3, commentary_source = $4 WHERE match_id = $1 AND seq = $2',
        [matchId, seq, text, source],
      );
    },

    async latestBallRow(matchId) {
      const { rows } = await db.query(
        'SELECT * FROM balls WHERE match_id = $1 ORDER BY seq DESC LIMIT 1',
        [matchId],
      );
      return rows[0] || null;
    },

    async ballsSince(matchId, since, limit = null) {
      const params = [matchId, since];
      let sql = 'SELECT match_id, seq, data, commentary, commentary_source FROM balls WHERE match_id = $1 AND seq > $2 ORDER BY seq';
      if (limit) {
        params.push(limit);
        sql += ' LIMIT $3';
      }
      const { rows } = await db.query(sql, params);
      return rows.map(rowToBall);
    },

    async gameBalls(matchId, game) {
      const { rows } = await db.query(
        'SELECT match_id, seq, data, commentary, commentary_source FROM balls WHERE match_id = $1 AND game = $2 ORDER BY seq',
        [matchId, game],
      );
      return rows.map(rowToBall);
    },

    async gameStartSeq(matchId, game) {
      const { rows } = await db.query(
        'SELECT MIN(seq) AS s FROM balls WHERE match_id = $1 AND game = $2',
        [matchId, game],
      );
      return rows[0]?.s ?? null;
    },

    async overStarted(matchId, game, innings, over) {
      const { rows } = await db.query(
        'SELECT 1 FROM balls WHERE match_id = $1 AND game = $2 AND innings = $3 AND over_no = $4 LIMIT 1',
        [matchId, game, innings, over],
      );
      return rows.length > 0;
    },

    async summaries(matchId, game = null) {
      const { rows } = game
        ? await db.query('SELECT * FROM summaries WHERE match_id = $1 AND game = $2 ORDER BY innings', [matchId, game])
        : await db.query('SELECT * FROM summaries WHERE match_id = $1 ORDER BY game DESC, innings DESC LIMIT 10', [matchId]);
      return rows.map((r) => ({ game: r.game, innings: r.innings, ...r.data, createdAt: r.created_at }));
    },

    async saveSummary(matchId, game, innings, data) {
      await db.query(
        `INSERT INTO summaries (match_id, game, innings, data) VALUES ($1, $2, $3, $4)
         ON CONFLICT (match_id, game, innings) DO UPDATE SET data = EXCLUDED.data`,
        [matchId, game, innings, JSON.stringify(data)],
      );
    },
  };
}
