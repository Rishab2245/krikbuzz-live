import { describe, it, expect } from 'vitest';
import { applyOutcome, newGameState } from '../src/cricket/sim.js';
import { computeScorecard } from '../src/cricket/scorecard.js';
import { DEMO_TEAMS } from '../src/cricket/teams.js';

function build(outcomes) {
  let s = newGameState(1, 5);
  return outcomes.map((o, i) => {
    const r = applyOutcome(s, o, DEMO_TEAMS);
    s = r.state;
    return { ...r.delivery, seq: i + 1 };
  });
}

describe('computeScorecard', () => {
  const balls = build([
    { kind: 'run', runs: 4 }, // Mehta 4
    { kind: 'wide', runs: 0 }, // +1 wd
    { kind: 'run', runs: 1 }, // Mehta 5, strike to Rao
    { kind: 'legbye', runs: 1 }, // +1 lb, strike back to Mehta
    { kind: 'noball', runs: 6 }, // Mehta 11, +1 nb
    { kind: 'wicket', how: 'caught', fielderIdx: 2 }, // Mehta out
    { kind: 'run', runs: 0 },
    { kind: 'run', runs: 0 }, // over ends
  ]);
  const card = computeScorecard(balls, 5);
  const inn = card.innings[0];

  it('totals runs, wickets and overs from legal balls only', () => {
    expect(inn.runs).toBe(4 + 1 + 1 + 1 + 7);
    expect(inn.wickets).toBe(1);
    expect(inn.legalBalls).toBe(6);
    expect(inn.overs).toBe('1.0');
    expect(inn.runRate).toBe(14);
  });

  it('splits extras by type', () => {
    expect(inn.extras).toEqual({ wd: 1, nb: 1, lb: 1, b: 0, total: 3 });
  });

  it('credits batters and bowlers correctly', () => {
    const mehta = inn.batters.find((b) => b.name === 'Aarav Mehta');
    expect(mehta.runs).toBe(11);
    expect(mehta.balls).toBe(4); // 4, 1, no-ball, wicket (wide doesn't count)
    expect(mehta.fours).toBe(1);
    expect(mehta.sixes).toBe(1);
    expect(mehta.out).toBe(true);
    expect(mehta.dismissal).toBe('c Sameer Banerjee b Farhan Ali');

    const bowler = inn.bowlers[0];
    expect(bowler.name).toBe('Farhan Ali');
    expect(bowler.overs).toBe('1.0');
    expect(bowler.runs).toBe(13); // leg-bye not charged
    expect(bowler.wickets).toBe(1);
  });

  it('tracks fall of wickets and the current partnership', () => {
    expect(inn.fallOfWickets).toEqual([{ wicket: 1, runs: 14, overs: '0.4', player: 'Aarav Mehta' }]);
    expect(inn.partnership).toEqual({ runs: 0, balls: 2 });
  });

  it('describes the current over and who is in', () => {
    expect(card.current.thisOver).toEqual(['4', 'wd', '1', '1lb', '6nb', 'W', '0', '0']);
    expect(card.current.batters).not.toContain('Aarav Mehta');
  });

  it('returns an empty card when no balls exist', () => {
    expect(computeScorecard([]).innings).toEqual([]);
  });
});
