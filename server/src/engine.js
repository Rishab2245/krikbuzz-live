import {
  applyOutcome, newGameState, randomOutcome, startSecondInnings,
} from './cricket/sim.js';
import { computeScorecard } from './cricket/scorecard.js';
import { buildInningsSummary } from './ai/summary.js';
import { contractDelay } from './cricket/pacing.js';

// a paused match starts again on its own, so a forgotten (or abused) pause can't stop the demo
export const MAX_PAUSE_MS = 2 * 60_000;

/**
 * Drives one simulated match forever: one delivery every `intervalMs` (default 2.5s),
 * new innings / new game transitions happen in the same tick as the next ball so the
 * feed never goes quiet for more than one interval.
 *
 * Order on every ball: write to db -> publish on the bus (hub fans out) -> side jobs
 * (commentary, prediction settlement, summary, push) which never block the next ball.
 */
export function createEngine({
  matchId, store, bus, predictions, commentator, push, llm, cfg, log = console, rng = Math.random,
}) {
  let lastTick = null; // { ball, events } of the latest delivery, drives the pacing
  let overTally = { key: null, runs: 0, decided: false }; // runs in the over being bowled
  let match;
  let teams;
  let state;
  let seq = 0;
  let timer = null;
  let ticking = false;
  let paused = false;
  let pauseTimer = null;
  let nextBallAt = Infinity; // when the scheduled delivery is due
  let intervalMs = cfg.ballIntervalMs;
  let leader = false;
  const pendingOutcomes = [];

  async function init() {
    match = await store.getMatch(matchId);
    if (!match) throw new Error(`match ${matchId} missing`);
    teams = match.teams;
    const last = await store.latestBallRow(matchId);
    if (last) {
      seq = last.seq;
      state = last.engine_state;
    } else {
      state = newGameState(1, match.overs_per_innings);
    }
  }

  async function tick(forced) {
    if (ticking) return null;
    ticking = true;
    try {
      if (state.matchComplete) {
        state = newGameState(state.game + 1, match.overs_per_innings);
        bus.publish({ type: 'game_start', matchId, game: state.game });
      } else if (state.inningsComplete) {
        state = startSecondInnings(state);
        bus.publish({ type: 'innings_start', matchId, game: state.game, innings: 2, target: state.target });
      }

      const outcome = forced || pendingOutcomes.shift() || randomOutcome(state, rng);
      const { delivery, state: next, events } = applyOutcome(state, outcome, teams);
      const ball = { ...delivery, seq: seq + 1, matchId, ts: Date.now(), commentary: null };

      await store.insertBall(matchId, ball, next); // durable first...
      seq = ball.seq;
      state = next;
      bus.publish(ball); // ...then fan out

      lastTick = { ball, events };
      afterBall(ball, events);
      return ball;
    } finally {
      ticking = false;
    }
  }

  function afterBall(ball, events) {
    commentator?.enqueue(ball);
    if (ball.wicket && push) push.notifyWicket(ball).catch((err) => log.warn?.('push', err.message));
    const key = `${ball.game}:${ball.innings}:${ball.over}`;
    if (overTally.key !== key) overTally = { key, runs: 0, decided: false };
    overTally.runs += ball.total;
    if (events.overComplete) {
      predictions.settleOver(matchId, ball.game, ball.innings, events.overNo)
        .catch((err) => log.error?.('settle over failed', err));
    } else if (overTally.runs >= 11 && !overTally.decided) {
      // 11 runs reached mid-over: the bucket can only be 11+, so settle now, not in 3 balls' time
      overTally.decided = true;
      predictions.settleOver(matchId, ball.game, ball.innings, ball.over, { early: true })
        .catch((err) => log.error?.('early settle failed', err));
    }
    if (events.inningsComplete) {
      predictions.voidAfter(matchId, ball.game, ball.innings, events.overNo)
        .catch((err) => log.error?.('void predictions failed', err));
      summarise(ball).catch((err) => log.error?.('summary failed', err));
    }
  }

  async function summarise(ball) {
    const balls = await store.gameBalls(matchId, ball.game);
    const card = computeScorecard(balls, match.overs_per_innings);
    const inn = card.innings.find((i) => i.innings === ball.innings);
    if (!inn) return;
    const s = await buildInningsSummary({ llm, inn, result: ball.result || null, log });
    const data = { summary: s.summary, highlights: s.highlights, source: s.source, battingTeam: inn.battingTeam, total: `${inn.runs}/${inn.wickets}`, overs: inn.overs };
    await store.saveSummary(matchId, ball.game, ball.innings, data);
    bus.publish({ type: 'summary', matchId, game: ball.game, innings: ball.innings, ...data });
  }

  function nextDelay() {
    return contractDelay(intervalMs, lastTick);
  }

  function schedule(maxDelay = Infinity) {
    clearTimeout(timer);
    if (paused) return;
    const delay = Math.min(nextDelay(), maxDelay);
    nextBallAt = Date.now() + delay;
    timer = setTimeout(async () => {
      try {
        // hold the lock well past the next gap so a follower never bowls early
        if (await bus.acquireLock(`krikbuzz:sim:${matchId}`, cfg.instanceId, Math.max(delay * 2 + 5000, 10_000))) {
          if (!leader) {
            leader = true;
            await init(); // pick up where the previous leader stopped
            log.info?.(`[engine] ${cfg.instanceId} is driving match ${matchId}`);
          }
          await tick();
        } else if (leader) {
          leader = false;
        }
      } catch (err) {
        log.error?.('[engine] tick failed', err);
      }
      schedule();
    }, delay);
    timer.unref?.();
  }

  function resume() {
    clearTimeout(pauseTimer);
    pauseTimer = null;
    if (!paused && timer) return; // already running: don't push the next ball back
    paused = false;
    schedule();
  }

  return {
    init,
    tick,
    start() {
      paused = false;
      schedule();
    },
    stop() {
      clearTimeout(pauseTimer);
      pauseTimer = null;
      clearTimeout(timer);
      timer = null;
    },
    // admin controls
    pause() {
      if (paused) return; // pausing again doesn't extend the 2 minutes
      paused = true;
      clearTimeout(timer);
      pauseTimer = setTimeout(resume, MAX_PAUSE_MS);
      pauseTimer.unref?.();
    },
    resume,
    setInterval(ms) {
      intervalMs = ms;
      // keep the ball that is already due, so repeated speed changes can't hold it back
      if (!paused) schedule(Math.max(0, nextBallAt - Date.now()));
    },
    queueOutcome(o) {
      pendingOutcomes.push(o);
    },
    async newGame() {
      // admin reset: open predictions for the abandoned game will never be settled
      for (const inn of [1, 2]) await predictions.voidAfter(matchId, state.game, inn, -1);
      state = { ...state, matchComplete: true };
      return tick();
    },
    status() {
      return {
        matchId,
        paused,
        intervalMs,
        nextDelayMs: nextDelay(),
        seq,
        game: state?.game,
        innings: state?.innings,
        leader,
        queuedOutcomes: pendingOutcomes.length,
      };
    },
  };
}
