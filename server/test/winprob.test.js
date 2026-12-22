import { describe, expect, it } from 'vitest';
import { winProbability, firstBattingWinProb, winProbSeries } from '../src/cricket/winprob.js';
import { applyOutcome, mulberry32, newGameState, randomOutcome, startSecondInnings } from '../src/cricket/sim.js';
import { DEMO_TEAMS as TEAMS } from '../src/cricket/teams.js';

describe('win probability', () => {
  it('is close to a coin flip before the first ball', () => {
    const p = winProbability({ innings: 1, runs: 0, wickets: 0, legalBalls: 0 }, 10, { sims: 2000 });
    expect(p).toBeGreaterThan(0.35);
    expect(p).toBeLessThan(0.65);
  });

  it('follows the chase situation', () => {
    const easy = winProbability({ innings: 2, runs: 80, wickets: 2, legalBalls: 54, target: 81 }, 10);
    const hopeless = winProbability({ innings: 2, runs: 40, wickets: 2, legalBalls: 54, target: 81 }, 10);
    const tight = winProbability({ innings: 2, runs: 60, wickets: 6, legalBalls: 48, target: 81 }, 10);
    expect(easy).toBeGreaterThan(0.95);
    expect(hopeless).toBe(0);
    expect(tight).toBeGreaterThan(0.05);
    expect(tight).toBeLessThan(0.95);
  });

  it('is monotonic in wickets lost', () => {
    const base = { innings: 2, runs: 50, legalBalls: 36, target: 81 };
    const p2 = winProbability({ ...base, wickets: 2 }, 10);
    const p8 = winProbability({ ...base, wickets: 8 }, 10);
    expect(p2).toBeGreaterThan(p8);
  });

  it('is deterministic for the same seed', () => {
    const s = { innings: 1, runs: 40, wickets: 3, legalBalls: 30 };
    expect(winProbability(s, 10)).toBe(winProbability(s, 10));
  });

  it('settles to 0 or 1 once the match is over', () => {
    const won = { game: 1, innings: 2, score: { runs: 81, wickets: 4, legalBalls: 50, target: 81 } };
    const lost = { game: 1, innings: 2, score: { runs: 70, wickets: 10, legalBalls: 50, target: 81 } };
    expect(firstBattingWinProb(won, 10)).toBe(0);
    expect(firstBattingWinProb(lost, 10)).toBe(1);
  });

  it('builds one chart point per over across a whole simulated match', () => {
    const rng = mulberry32(3);
    let state = newGameState(1, 2);
    const balls = [];
    for (let i = 0; i < 200 && !state.matchComplete; i += 1) {
      if (state.inningsComplete) state = startSecondInnings(state);
      const r = applyOutcome(state, randomOutcome(state, rng), TEAMS);
      state = r.state;
      balls.push({ ...r.delivery, game: 1, innings: r.delivery.innings ?? state.innings });
    }
    const series = winProbSeries(balls, 2, { sims: 100 });
    expect(series.points[0].x).toBe(0);
    expect(series.points.length).toBeGreaterThanOrEqual(4);
    const lastP = series.points.at(-1).p;
    expect([0, 0.5, 1]).toContain(lastP);
    for (let i = 1; i < series.points.length; i += 1) expect(series.points[i].x).toBeGreaterThanOrEqual(series.points[i - 1].x);
  });
});

describe('partnerships', () => {
  it('splits the innings total across partnerships, one per wicket', async () => {
    const { computeScorecard } = await import('../src/cricket/scorecard.js');
    let state = newGameState(1, 10);
    const rng = mulberry32(5);
    const balls = [];
    for (let i = 0; !state.inningsComplete; i += 1) {
      const r = applyOutcome(state, randomOutcome(state, rng), TEAMS);
      state = r.state;
      balls.push({ ...r.delivery, seq: i + 1, game: 1 });
    }
    const inn = computeScorecard(balls, 10).innings[0];
    expect(inn.partnerships.reduce((a, p) => a + p.runs, 0)).toBe(inn.runs);
    expect(inn.partnerships.filter((p) => !p.unbroken).length).toBe(inn.wickets);
    expect(inn.partnerships.map((p) => p.wicket)).toEqual(inn.partnerships.map((_, i) => i + 1));
  });
});
