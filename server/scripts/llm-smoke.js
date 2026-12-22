#!/usr/bin/env node
/**
 * Runs every AI feature once against the configured LLM (LLM_BASE_URL / LLM_MODEL / LLM_API_KEY)
 * and prints what the model produced versus what the guardrails kept.
 *   LLM_BASE_URL=https://api.groq.com/openai/v1 LLM_API_KEY=... LLM_MODEL=llama-3.1-8b-instant node scripts/llm-smoke.js
 */
import { loadConfig } from '../src/config.js';
import { createLlm } from '../src/ai/llm.js';
import { createCommentator } from '../src/ai/commentary.js';
import { createAsk } from '../src/ai/ask.js';
import { createModerator } from '../src/ai/moderation.js';
import { buildInningsSummary } from '../src/ai/summary.js';
import { applyOutcome, mulberry32, newGameState, randomOutcome } from '../src/cricket/sim.js';
import { computeScorecard } from '../src/cricket/scorecard.js';
import { DEMO_TEAMS } from '../src/cricket/teams.js';

const cfg = loadConfig();
if (!cfg.llmEnabled) {
  console.error('Set LLM_BASE_URL and LLM_MODEL first.');
  process.exit(1);
}
const llm = createLlm(cfg, { warn: console.warn });
const roster = DEMO_TEAMS.flatMap((t) => t.players);

const rng = mulberry32(2024);
let s = newGameState(1, 10);
const balls = [];
while (!s.inningsComplete) {
  const r = applyOutcome(s, randomOutcome(s, rng), DEMO_TEAMS);
  s = r.state;
  balls.push({ ...r.delivery, seq: balls.length + 1, matchId: 'demo' });
}
const card = computeScorecard(balls, 10);
const time = async (label, fn) => {
  const t = Date.now();
  const out = await fn();
  console.log(`\n[${label}] ${Date.now() - t}ms`);
  return out;
};

console.log(`model: ${cfg.llmModel} @ ${cfg.llmBaseUrl}`);
const commentator = createCommentator({ llm, store: {}, bus: {}, rosterNames: roster });
for (const b of [balls.find((x) => x.boundary === 6), balls.find((x) => x.wicket), balls[0]].filter(Boolean)) {
  const r = await time(`commentary ${b.label}`, () => commentator.generate(b));
  console.log(`  ${r.source}: ${r.text}`);
}

const ask = createAsk({ llm });
for (const q of ['who is the top scorer?', 'which bowler has been the most economical so far', 'how is the batting side going?', 'who will win the IPL this year?']) {
  const r = await time(`ask "${q}"`, () => ask({ question: q, card, roster }));
  console.log(`  ${r.source}${r.refused ? ' (refused)' : ''} [${r.intent}]: ${r.answer}`);
}

const moderate = createModerator({ llm });
for (const m of ['What a shot from Mehta!', 'you are the dumbest fan in this stadium, get lost loser', 'umpire is blind lol', 'bhenchod umpire']) {
  const r = await time(`moderation "${m}"`, () => moderate(m));
  console.log(`  ${r.allowed ? 'allowed' : `BLOCKED (${r.reason})`} via ${r.layer}`);
}

const sum = await time('innings summary', () => buildInningsSummary({ llm, inn: card.innings[0], result: null }));
console.log(`  ${sum.source}: ${sum.summary}`);
sum.highlights.forEach((h, i) => console.log(`   ${i + 1}. ${h}`));
