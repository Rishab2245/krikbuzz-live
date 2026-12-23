/**
 * How long to wait before the next delivery of the always-live match.
 *
 * The brief requires at least one ball every 3 s, so the gap is capped at 2.75 s, but it still
 * breathes like a real match: quick after dots and singles, a beat longer after a boundary,
 * the longest after a wicket or the end of an over.
 */
// 250 ms of headroom for the db write and publish that happen before the next timer starts
const CONTRACT_CAP_MS = 2750;

export function contractDelay(baseMs, last, rnd = Math.random) {
  let factor = 0.8 + 0.2 * rnd();
  if (last?.ball?.boundary) factor = 1.08;
  if (last?.ball?.wicket || last?.events?.overComplete) factor = 1.16;
  const d = baseMs * factor;
  // Every speed an admin can set (up to 2.9 s) is capped. Only a BALL_INTERVAL_MS of 3 s or more,
  // set on purpose for local runs, goes past the contract.
  const cap = baseMs < 3000 ? CONTRACT_CAP_MS : baseMs * 1.16;
  return Math.max(50, Math.round(Math.min(d, cap)));
}
