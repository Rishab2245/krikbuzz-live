import { describe, it, expect } from 'vitest';
import {
  applyOutcome, bucketFor, mulberry32, newGameState, pointsFor, randomOutcome, startSecondInnings,
} from '../src/cricket/sim.js';
import { computeScorecard, runsInOver } from '../src/cricket/scorecard.js';
import { DEMO_TEAMS } from '../src/cricket/teams.js';

const T = DEMO_TEAMS;

function play(state, outcomes) {
  const balls = [];
  let s = state;
  for (const o of outcomes) {
    const r = applyOutcome(s, o, T);
    s = r.state;
    balls.push({ ...r.delivery, seq: balls.length + 1, events: r.events });
  }
  return { state: s, balls };
}

describe('buckets and points', () => {
  it('maps runs to buckets', () => {
    expect(bucketFor(0)).toBe('0-5');
    expect(bucketFor(5)).toBe('0-5');
    expect(bucketFor(6)).toBe('6-10');
    expect(bucketFor(10)).toBe('6-10');
    expect(bucketFor(11)).toBe('11+');
    expect(bucketFor(36)).toBe('11+');
  });

  it('scores 10 for the right bucket, 3 for the neighbouring one, 0 otherwise', () => {
    expect(pointsFor('6-10', 8)).toBe(10);
    expect(pointsFor('0-5', 8)).toBe(3);
    expect(pointsFor('11+', 8)).toBe(3);
    expect(pointsFor('11+', 2)).toBe(0);
    expect(pointsFor('0-5', 14)).toBe(0);
    expect(pointsFor('6-10', 14)).toBe(3);
  });
});

describe('applyOutcome', () => {
  it('counts only legal balls towards the over and keeps strike on a dot', () => {
    const { state, balls } = play(newGameState(1, 5), [{ kind: 'wide', runs: 0 }, { kind: 'noball', runs: 0 }, { kind: 'run', runs: 0 }]);
    expect(state.legalBalls).toBe(1);
    expect(state.runs).toBe(2);
    expect(balls.map((b) => b.label)).toEqual(['0.0', '0.0', '0.1']);
    expect(balls[0].legal).toBe(false);
    expect(balls[2].batter).toBe(T[0].players[0]);
  });

  it('rotates strike on odd runs and at the end of the over', () => {
    const { state, balls } = play(newGameState(1, 5), [
      { kind: 'run', runs: 1 }, { kind: 'run', runs: 0 }, { kind: 'run', runs: 0 },
      { kind: 'run', runs: 0 }, { kind: 'run', runs: 0 }, { kind: 'run', runs: 0 },
    ]);
    expect(balls[1].batter).toBe(T[0].players[1]); // after the single
    expect(balls[5].events.overComplete).toBe(true);
    // end of over: the batter who faced the last ball is now at the non-striker's end
    expect(T[0].players[state.nonStriker]).toBe(balls[5].batter);
    // and a new bowler takes over
    const next = applyOutcome(state, { kind: 'run', runs: 0 }, T);
    expect(next.delivery.bowler).not.toBe(balls[5].bowler);
    expect(next.delivery.label).toBe('1.1');
  });

  it('brings in the next batter after a wicket and ends the innings at 10 down', () => {
    const outcomes = Array.from({ length: 10 }, () => ({ kind: 'wicket', how: 'bowled' }));
    const { state, balls } = play(newGameState(1, 5), outcomes);
    expect(balls[1].batter).toBe(T[0].players[2]);
    expect(state.wickets).toBe(10);
    expect(state.inningsComplete).toBe(true);
    expect(balls[9].events.inningsComplete).toBe(true);
    expect(() => applyOutcome(state, { kind: 'run', runs: 1 }, T)).toThrow();
  });

  it('ends the innings when the overs run out', () => {
    const { state } = play(newGameState(1, 1), Array.from({ length: 6 }, () => ({ kind: 'run', runs: 2 })));
    expect(state.inningsComplete).toBe(true);
    expect(state.runs).toBe(12);
  });

  it('finishes the chase as soon as the target is passed and names the winner', () => {
    let s = play(newGameState(1, 1), Array.from({ length: 6 }, () => ({ kind: 'run', runs: 1 }))).state;
    s = startSecondInnings(s);
    expect(s.target).toBe(7);
    const r = play(s, [{ kind: 'run', runs: 6 }, { kind: 'run', runs: 1 }]);
    expect(r.state.matchComplete).toBe(true);
    expect(r.balls[1].result).toBe(`${T[1].name} won by 10 wickets`);
  });

  it('reports a win by runs when the chase falls short', () => {
    let s = play(newGameState(1, 1), Array.from({ length: 6 }, () => ({ kind: 'run', runs: 4 }))).state;
    s = startSecondInnings(s);
    const r = play(s, Array.from({ length: 6 }, () => ({ kind: 'run', runs: 0 })));
    expect(r.state.result).toBe(`${T[0].name} won by 24 runs`);
  });
});

describe('a full random game', () => {
  it('keeps the scorecard consistent with the ball data', () => {
    const rng = mulberry32(42);
    let s = newGameState(1, 10);
    const balls = [];
    let seq = 0;
    while (!s.matchComplete) {
      if (s.inningsComplete) s = startSecondInnings(s);
      const r = applyOutcome(s, randomOutcome(s, rng), T);
      s = r.state;
      balls.push({ ...r.delivery, seq: (seq += 1) });
    }
    const card = computeScorecard(balls, 10);
    expect(card.result).toBeTruthy();
    for (const inn of card.innings) {
      const ib = balls.filter((b) => b.innings === inn.innings);
      expect(inn.runs).toBe(ib.reduce((a, b) => a + b.total, 0));
      expect(inn.legalBalls).toBe(ib.filter((b) => b.legal).length);
      expect(inn.legalBalls).toBeLessThanOrEqual(60);
      // batters' runs + extras = team total
      expect(inn.batters.reduce((a, b) => a + b.runs, 0) + inn.extras.total).toBe(inn.runs);
      // bowlers' wickets never exceed team wickets (run outs aren't credited)
      expect(inn.bowlers.reduce((a, b) => a + b.wickets, 0)).toBeLessThanOrEqual(inn.wickets);
      // over-by-over runs add up
      expect(inn.overRuns.reduce((a, o) => a + o.runs, 0)).toBe(inn.runs);
      expect(runsInOver(balls, inn.innings, 0)).toBe(inn.overRuns[0].runs);
      // last ball's snapshot agrees with the recomputed card
      expect(ib.at(-1).score.runs).toBe(inn.runs);
      expect(ib.at(-1).score.wickets).toBe(inn.wickets);
    }
  });
});
