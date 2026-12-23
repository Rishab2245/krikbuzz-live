import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createEngine, MAX_PAUSE_MS } from '../src/engine.js';
import { DEMO_TEAMS } from '../src/cricket/teams.js';
import { quietLog } from './helpers.js';

// The admin login may be shared with evaluators, so no admin action may stop the demo for good.
let engine; let balls;

beforeEach(async () => {
  vi.useFakeTimers();
  balls = [];
  engine = createEngine({
    matchId: 'demo',
    store: {
      getMatch: async () => ({ id: 'demo', teams: DEMO_TEAMS, overs_per_innings: 10 }),
      latestBallRow: async () => null,
      insertBall: async () => {},
      gameBalls: async () => [],
    },
    bus: { acquireLock: async () => true, publish: (e) => { if (e.type === 'ball') balls.push(e); } },
    predictions: { settleOver: async () => {}, voidAfter: async () => {} },
    cfg: { ballIntervalMs: 2500, instanceId: 'test' },
    log: quietLog,
  });
  await engine.init();
  engine.start();
});
afterEach(() => {
  engine.stop();
  vi.useRealTimers();
});

describe('admin safeguards', () => {
  it('a pause ends by itself after 2 minutes', async () => {
    expect(MAX_PAUSE_MS).toBe(120_000);
    engine.pause();
    await vi.advanceTimersByTimeAsync(60_000);
    engine.pause(); // pausing again must not extend it
    await vi.advanceTimersByTimeAsync(59_999);
    expect(engine.status().paused).toBe(true);
    expect(balls).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(engine.status().paused).toBe(false);
    await vi.advanceTimersByTimeAsync(3000);
    expect(balls.length).toBeGreaterThan(0);
  });

  it('a manual resume cancels the pending auto-resume', async () => {
    engine.pause();
    await vi.advanceTimersByTimeAsync(60_000);
    engine.resume();
    engine.pause();
    await vi.advanceTimersByTimeAsync(119_999);
    expect(engine.status().paused).toBe(true); // the first pause's timer did not fire
  });

  it('repeated speed or resume calls cannot hold back the next ball', async () => {
    for (let i = 0; i < 6; i += 1) {
      engine.setInterval(2900);
      engine.resume();
      await vi.advanceTimersByTimeAsync(1000);
    }
    expect(balls.length).toBeGreaterThanOrEqual(2);
  });

  it('bowls at least one ball every 3 s at the slowest allowed speed', async () => {
    engine.setInterval(2900);
    for (let i = 1; i <= 20; i += 1) {
      const before = balls.length;
      await vi.advanceTimersByTimeAsync(3000);
      expect(balls.length).toBeGreaterThan(before);
    }
  });
});
