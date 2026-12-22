import { mulberry32, randomOutcome } from './sim.js';

/**
 * Win probability by Monte Carlo: play out the rest of the match many times with the same
 * ball-outcome model the live simulator uses, and count who wins. No fitted constants and no
 * LLM involved, so the number is reproducible (seeded) and explainable in one sentence.
 *
 * Shared by the server and the client (the client imports it through the @cricket alias).
 */

function totals(o) {
  switch (o.kind) {
    case 'run': return { runs: o.runs, legal: true, wicket: false };
    case 'wicket': return { runs: 0, legal: true, wicket: true };
    case 'wide':
    case 'noball': return { runs: 1 + o.runs, legal: false, wicket: false };
    default: return { runs: o.runs, legal: true, wicket: false }; // byes, leg byes
  }
}

function playOut(rng, oversPerInnings, runs, wickets, legalBalls, target) {
  const st = { legalBalls, oversPerInnings };
  const maxBalls = oversPerInnings * 6;
  while (st.legalBalls < maxBalls && wickets < 10 && !(target && runs >= target)) {
    const t = totals(randomOutcome(st, rng));
    runs += t.runs;
    if (t.wicket) wickets += 1;
    if (t.legal) st.legalBalls += 1;
  }
  return runs;
}

/**
 * @param {{innings:number, runs:number, wickets:number, legalBalls:number, target?:number|null}} s
 * @returns {number} probability (0..1) that the team batting in `s.innings` wins. Ties count half.
 */
export function winProbability(s, oversPerInnings, { sims = 600, seed = 7 } = {}) {
  const rng = mulberry32(seed);
  let wins = 0;
  for (let i = 0; i < sims; i += 1) {
    if (s.innings === 2) {
      if (s.runs >= s.target) { wins += 1; continue; }
      const final = playOut(rng, oversPerInnings, s.runs, s.wickets, s.legalBalls, s.target);
      if (final >= s.target) wins += 1;
      else if (final === s.target - 1) wins += 0.5;
    } else {
      const first = playOut(rng, oversPerInnings, s.runs, s.wickets, s.legalBalls, null);
      const chase = playOut(rng, oversPerInnings, 0, 0, 0, first + 1);
      if (chase < first) wins += 1;
      else if (chase === first) wins += 0.5;
    }
  }
  return wins / sims;
}

const cache = new Map();

/** Probability that the side batting first wins, after a given ball (memoised, it never changes). */
export function firstBattingWinProb(ball, oversPerInnings, opts) {
  const sc = ball.score;
  const key = `${ball.game}|${ball.innings}|${sc.runs}|${sc.wickets}|${sc.legalBalls}|${sc.target}|${oversPerInnings}`;
  if (cache.has(key)) return cache.get(key);
  const done = ball.innings === 2 && (sc.runs >= sc.target || sc.wickets >= 10 || sc.legalBalls >= oversPerInnings * 6);
  let p;
  if (done) {
    p = sc.runs >= sc.target ? 0 : sc.runs === sc.target - 1 ? 0.5 : 1;
  } else {
    const pBat = winProbability({ innings: ball.innings, ...sc }, oversPerInnings, opts);
    p = ball.innings === 1 ? pBat : 1 - pBat;
  }
  if (cache.size > 5000) cache.clear();
  cache.set(key, p);
  return p;
}

/**
 * One point per completed over plus the latest ball: what the win-probability chart draws.
 * x counts legal balls from the start of the match (innings 2 starts at oversPerInnings*6).
 */
export function winProbSeries(balls, oversPerInnings, opts) {
  if (!balls.length) return null;
  const first = balls[0];
  const pts = [{ x: 0, p: winProbability({ innings: 1, runs: 0, wickets: 0, legalBalls: 0 }, oversPerInnings, opts), label: 'Start' }];
  const ballsPerInnings = oversPerInnings * 6;
  balls.forEach((b, i) => {
    const last = i === balls.length - 1;
    const next = balls[i + 1];
    const overEnd = b.legal && b.score.legalBalls % 6 === 0;
    const inningsEnd = next && next.innings !== b.innings;
    if (!(overEnd || inningsEnd || last)) return;
    pts.push({
      x: (b.innings - 1) * ballsPerInnings + b.score.legalBalls,
      p: firstBattingWinProb(b, oversPerInnings, opts),
      label: `Inn ${b.innings}, ${b.score.overs} ov`,
      wicket: Boolean(b.wicket),
    });
  });
  return { team: first.battingTeam, other: first.bowlingTeam, points: pts };
}
