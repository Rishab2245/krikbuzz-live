import { describe, it, expect } from 'vitest';
import { applyOutcome, mulberry32, newGameState, randomOutcome, startSecondInnings } from '../src/cricket/sim.js';
import { computeScorecard } from '../src/cricket/scorecard.js';
import { DEMO_TEAMS } from '../src/cricket/teams.js';
import { classifyQuestion, createAsk, REFUSAL } from '../src/ai/ask.js';
import { localModeration, createModerator } from '../src/ai/moderation.js';
import { createCommentator, lineMatchesBall, templateCommentary } from '../src/ai/commentary.js';
import { buildInningsSummary } from '../src/ai/summary.js';
import { numbersAreGrounded } from '../src/ai/llm.js';

const roster = DEMO_TEAMS.flatMap((t) => t.players);

function game(seed = 7, maxBalls = 80) {
  const rng = mulberry32(seed);
  let s = newGameState(1, 10);
  const balls = [];
  while (!s.matchComplete && balls.length < maxBalls) {
    if (s.inningsComplete) s = startSecondInnings(s);
    const r = applyOutcome(s, randomOutcome(s, rng), DEMO_TEAMS);
    s = r.state;
    balls.push({ ...r.delivery, seq: balls.length + 1, matchId: 'demo' });
  }
  return balls;
}

const fakeLlm = (reply) => ({
  calls: 0,
  async chat() { this.calls += 1; return typeof reply === 'function' ? reply() : reply; },
  async json() { this.calls += 1; return JSON.parse(typeof reply === 'function' ? reply() : reply); },
});

describe('ask the match: routing', () => {
  it.each([
    ['who is the top scorer?', 'top_scorer'],
    ['Who has the most runs', 'top_scorer'],
    ['who took the most wickets', 'best_bowler'],
    ['who is the most economical bowler', 'economy'],
    ["how's the batting going?", 'score'],
    ["what's the score", 'score'],
    ['what is the run rate', 'run_rate'],
    ['how many do they need to win?', 'required'],
    ['how many sixes have been hit', 'sixes'],
    ['how many extras', 'extras'],
    ['who got out last', 'last_wicket'],
    ['who will win this?', 'predict'],
    ["what's the weather like", 'unsupported'],
    ["what is Kabir Rao's career average", 'unsupported'],
  ])('%s -> %s', (q, intent) => {
    expect(classifyQuestion(q, roster).intent).toBe(intent);
  });

  it('recognises a player by surname', () => {
    expect(classifyQuestion('how many runs has Mehta scored?', roster)).toEqual({ intent: 'player', player: 'Aarav Mehta' });
  });
});

describe('ask the match: grounded answers', () => {
  const balls = game();
  const card = computeScorecard(balls, 10);
  const ask = createAsk({ llm: null });

  it('names the real top scorer with numbers from the data', async () => {
    const r = await ask({ question: 'who is the top scorer?', card, roster });
    const all = card.innings.flatMap((i) => i.batters);
    const max = Math.max(...all.map((b) => b.runs));
    const top = all.find((b) => b.runs === max);
    expect(r.refused).toBe(false);
    expect(r.answer).toContain(top.name);
    expect(r.answer).toContain(String(top.runs));
  });

  it('gives the current score', async () => {
    const r = await ask({ question: 'score?', card, roster });
    const cur = card.innings.at(-1);
    expect(r.answer).toContain(`${cur.runs}/${cur.wickets}`);
  });

  it('refuses questions the data cannot answer', async () => {
    const r = await ask({ question: 'what is the pitch report for tomorrow?', card, roster });
    expect(r.refused).toBe(true);
    expect(r.answer).toBe(REFUSAL);
  });

  it('refuses to predict a winner', async () => {
    const r = await ask({ question: 'who will win?', card, roster });
    expect(r.refused).toBe(true);
  });

  it('says so when the match has not started', async () => {
    const r = await ask({ question: 'who is the top scorer', card: computeScorecard([]), roster });
    expect(r.answer).toMatch(/hasn't started/);
  });

  it('rejects an LLM rephrasing that invents a number', async () => {
    const llm = fakeLlm('The top scorer smashed 999 runs off 3 balls!');
    const r = await createAsk({ llm })({ question: 'who is the top scorer?', card, roster });
    expect(r.source).toBe('data');
    expect(r.answer).not.toContain('999');
  });

  it('accepts an LLM rephrasing that keeps every number', async () => {
    const plain = await ask({ question: 'what is the run rate', card, roster });
    const llm = fakeLlm(() => `Here you go: ${plain.answer}`);
    const r = await createAsk({ llm })({ question: 'what is the run rate', card, roster });
    expect(r.source).toBe('ai');
  });

  it('uses the LLM router for odd phrasings but still answers from data', async () => {
    const llm = fakeLlm('{"intent":"best_bowler","player":null}');
    const r = await createAsk({ llm })({ question: 'which trundler is causing the most damage?', card, roster });
    expect(r.intent).toBe('best_bowler');
    expect(r.refused).toBe(false);
  });
});

describe('moderation', () => {
  it.each([
    'you are a chutiya',
    'F U C K this umpire',
    'sh1t team',
    'i will kill you',
    'b h e n c h o d',
    'you are an idiot',
    "you're pathetic",
    'shut up loser',
    'kill yourself',
    'tu ullu hai',
  ])('blocks %s', (text) => {
    expect(localModeration(text).allowed).toBe(false);
  });

  it.each([
    'What a shot! This hit was massive',
    'terrible bowling from Ali today',
    'Come on Kites!!!',
    'scunthorpe is a town', // no substring false positives on short words
    'umpire is blind lol',
    'that shot was stupid',
    'you are a legend',
    'bowling is garbage today',
  ])('allows %s', (text) => {
    expect(localModeration(text).allowed).toBe(true);
  });

  it('asks the LLM for messages the local filter lets through', async () => {
    const moderate = createModerator({ llm: fakeLlm('{"allowed": false, "reason": "insult"}') });
    const r = await moderate('you are the dumbest fan alive');
    expect(r).toMatchObject({ allowed: false, layer: 'ai' });
  });

  it('fails open (local filter only) when the LLM errors', async () => {
    const moderate = createModerator({ llm: { json: async () => { throw new Error('down'); } } });
    expect((await moderate('nice six')).allowed).toBe(true);
    expect((await moderate('madarchod')).allowed).toBe(false);
  });
});

describe('commentary', () => {
  const balls = game(3, 30);

  it('template lines pass the same checks as AI lines', () => {
    for (const b of game(5, 400)) {
      const line = templateCommentary(b);
      expect(line.length).toBeGreaterThan(5);
      expect(numbersAreGrounded(line, b)).toBe(true);
      expect(lineMatchesBall(line, b), line).toBe(true);
    }
  });

  it('rejects lines that misdescribe the ball or misplace a number', () => {
    const two = { ...balls[0], runs: 2, total: 2, extras: 0, extraType: null, boundary: null, wicket: null, label: '0.1', score: { runs: 14, wickets: 1, overs: '0.1', target: null } };
    expect(lineMatchesBall('Good running, they come back for 2.', two)).toBe(true);
    expect(lineMatchesBall('Dot ball, well bowled.', two)).toBe(false);
    expect(lineMatchesBall('Massive six into the stands!', two)).toBe(false);
    expect(lineMatchesBall('Caught! Big wicket.', two)).toBe(false);
    expect(lineMatchesBall('He moves on to 14 with a couple.', two)).toBe(false); // 14 is the team score
    expect(lineMatchesBall('Two more, Blazers 14/1.', two)).toBe(true);
  });

  it('falls back to the template when the LLM invents a number', async () => {
    const c = createCommentator({ llm: fakeLlm('Massive 120 metre six!'), store: {}, bus: {}, rosterNames: roster });
    const res = await c.generate(balls[0]);
    expect(res.source).toBe('template');
  });

  it('falls back when the LLM names a player not involved in the ball', async () => {
    const b = balls[0];
    const c = createCommentator({ llm: fakeLlm('Brilliant fielding by Farhan Ali and Omkar Das!'), store: {}, bus: {}, rosterNames: roster });
    const res = await c.generate({ ...b, bowler: 'Aditya Sen', batter: 'Aarav Mehta', nonStriker: 'Kabir Rao', wicket: null });
    expect(res.source).toBe('template');
  });

  it('keeps a grounded LLM line', async () => {
    const b = balls[0];
    const c = createCommentator({ llm: fakeLlm(`${b.bowler.split(' ')[1]} to ${b.batter.split(' ')[1]}, what a delivery.`), store: {}, bus: {}, rosterNames: roster });
    const res = await c.generate(b);
    expect(res.source).toBe('ai');
  });

  it('broadcasts commentary after the ball, in order, even when the LLM is slow', async () => {
    const published = [];
    const store = { setCommentary: async () => {} };
    const bus = { publish: (e) => published.push(e) };
    const slow = { chat: () => new Promise((r) => setTimeout(() => r('Lovely shot.'), 30)) };
    const c = createCommentator({ llm: slow, store, bus, rosterNames: roster });
    balls.slice(0, 6).forEach((b) => c.enqueue(b));
    await new Promise((r) => setTimeout(r, 400));
    expect(published.map((p) => p.seq)).toEqual([1, 2, 3, 4, 5, 6]);
    // queue was backed up, so some lines were templated instead of waiting
    expect(published.some((p) => p.source === 'template')).toBe(true);
  });
});

describe('innings summary', () => {
  const balls = game(11, 400);
  const card = computeScorecard(balls, 10);
  const inn = card.innings[0];

  it('produces a template summary with exactly 3 highlights when there is no LLM', async () => {
    const s = await buildInningsSummary({ llm: null, inn, result: null });
    expect(s.highlights).toHaveLength(3);
    expect(s.summary).toContain(`${inn.runs}/${inn.wickets}`);
  });

  it('rejects an LLM summary with an invented stat', async () => {
    const llm = fakeLlm(JSON.stringify({ summary: 'A record 450 runs!', highlights: ['a', 'b', 'c'] }));
    const s = await buildInningsSummary({ llm, inn, result: null });
    expect(s.source).toBe('template');
  });

  it('rejects a highlight that moves a real number onto the wrong player', async () => {
    const plain = await buildInningsSummary({ llm: null, inn, result: null });
    const other = inn.batters.find((b) => !plain.highlights[0].includes(b.name));
    // same numbers, wrong player: must not be accepted
    const swapped = plain.highlights[0].replace(/^[A-Z][a-z]+ [A-Z][a-z]+/, other.name);
    const llm = fakeLlm(JSON.stringify({ summary: plain.summary, highlights: [swapped, `What a spell! ${plain.highlights[1]}`, plain.highlights[2]] }));
    const s = await buildInningsSummary({ llm, inn, result: null });
    expect(s.highlights[0]).toBe(plain.highlights[0]);
    expect(s.highlights[1]).toBe(`What a spell! ${plain.highlights[1]}`);
    expect(s.source).toBe('ai');
  });
});
