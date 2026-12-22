import { DEMO_TEAMS } from '@cricket/teams.js';

const byName = new Map(DEMO_TEAMS.map((t) => [t.name, t]));
const FALLBACK = ['#e8590c', '#1c7ed6'];

export function teamColor(name) {
  return byName.get(name)?.color || FALLBACK[(name || '').length % 2];
}

export function teamShort(name) {
  return byName.get(name)?.short || (name || '').split(' ').map((w) => w[0]).join('').slice(0, 3).toUpperCase();
}
