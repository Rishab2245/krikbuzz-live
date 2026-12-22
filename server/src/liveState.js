import { computeScorecard } from './cricket/scorecard.js';

/**
 * Per-instance cache of the current game for each match, kept fresh from the event bus.
 * Scorecard requests and "Ask the match" read from here instead of re-reading every
 * ball from the database on each request.
 */
export function createLiveState({ store, bus }) {
  const games = new Map(); // matchId -> { game, balls, card, cardSeq, oversPerInnings, loaded }
  const loading = new Map();

  async function load(matchId) {
    const match = await store.getMatch(matchId);
    if (!match) return null;
    const last = await store.latestBallRow(matchId);
    const game = last ? last.game : 1;
    const balls = last ? await store.gameBalls(matchId, game) : [];
    const entry = { game, balls, card: null, cardSeq: -1, oversPerInnings: match.overs_per_innings, match };
    games.set(matchId, entry);
    return entry;
  }

  async function get(matchId) {
    if (games.has(matchId)) return games.get(matchId);
    if (!loading.has(matchId)) {
      loading.set(matchId, load(matchId).finally(() => loading.delete(matchId)));
    }
    return loading.get(matchId);
  }

  bus.subscribe((ev) => {
    const entry = games.get(ev.matchId);
    if (!entry) return;
    if (ev.type === 'ball') {
      if (ev.game !== entry.game) {
        entry.game = ev.game;
        entry.balls = [];
      }
      const last = entry.balls.at(-1);
      if (!last || ev.seq > last.seq) entry.balls.push(ev);
    } else if (ev.type === 'commentary') {
      const b = entry.balls.find((x) => x.seq === ev.seq);
      if (b) {
        b.commentary = ev.text;
        b.commentarySource = ev.source;
      }
    }
  });

  return {
    get,
    async card(matchId) {
      const entry = await get(matchId);
      if (!entry) return null;
      const lastSeq = entry.balls.at(-1)?.seq ?? 0;
      if (entry.cardSeq !== lastSeq || !entry.card) {
        entry.card = computeScorecard(entry.balls, entry.oversPerInnings);
        entry.cardSeq = lastSeq;
      }
      return entry.card;
    },
    /**
     * Which overs are still open for predictions.
     * Everything from `openFrom` onwards in `innings` (and every over of a later innings) is open.
     */
    async predictionWindow(matchId) {
      const entry = await get(matchId);
      if (!entry) return null;
      const last = entry.balls.at(-1);
      const overs = entry.oversPerInnings;
      if (!last) return { game: entry.game, innings: 1, openFrom: 0, nextOver: 0, overs };
      if (last.result) return { game: last.game + 1, innings: 1, openFrom: 0, nextOver: 0, overs };
      const legal = last.score.legalBalls;
      const inningsDone = last.score.wickets >= 10 || legal >= overs * 6;
      if (inningsDone && last.innings === 1) return { game: last.game, innings: 2, openFrom: 0, nextOver: 0, overs };
      const overJustEnded = legal % 6 === 0 && last.legal;
      const openFrom = overJustEnded ? legal / 6 : last.over + 1;
      return {
        game: last.game,
        innings: last.innings,
        openFrom,
        nextOver: openFrom < overs ? openFrom : null,
        overs,
        ballsUntilLock: overJustEnded ? 0 : 6 - (legal % 6),
      };
    },
  };
}
