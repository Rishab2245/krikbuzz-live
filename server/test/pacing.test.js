import { describe, expect, it } from 'vitest';
import { contractDelay } from '../src/cricket/pacing.js';

const tick = (ball = {}, events = {}) => ({ ball: { legal: true, ...ball }, events });

describe('demo (contract) pacing', () => {
  it('never waits 3 s or more at the default pace, whatever happened', () => {
    const cases = [null, tick(), tick({ boundary: 6 }), tick({ wicket: { how: 'bowled' } }), tick({}, { overComplete: true })];
    for (const last of cases) {
      for (const r of [0, 0.5, 0.999]) {
        const d = contractDelay(2500, last, () => r);
        expect(d).toBeLessThan(3000);
        expect(d).toBeGreaterThanOrEqual(1900);
      }
    }
  });

  it('stays under 3 s at the slowest speed an admin can set', () => {
    for (const last of [tick(), tick({ boundary: 4 }), tick({ wicket: {} }), tick({}, { overComplete: true })]) {
      expect(contractDelay(2900, last, () => 1)).toBeLessThanOrEqual(2750);
    }
  });

  it('pauses longer after a wicket than after a dot ball', () => {
    expect(contractDelay(2500, tick({ wicket: {} }), () => 0.5)).toBeGreaterThan(contractDelay(2500, tick(), () => 0.5));
  });

  it('scales with a faster admin interval and respects a deliberately slow BALL_INTERVAL_MS', () => {
    expect(contractDelay(300, tick(), () => 1)).toBe(300);
    expect(contractDelay(10_000, tick(), () => 1)).toBe(10_000);
  });
});

