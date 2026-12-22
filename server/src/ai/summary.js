import { numbersAreGrounded } from './llm.js';

/**
 * G2: innings summary with 3 highlights. Highlights are picked by code from the
 * scorecard (top bat, best spell, biggest over / boundaries); the LLM may only write the
 * prose around them and is checked for invented numbers like every other AI output.
 */
export function inningsFacts(inn) {
  const topBat = [...inn.batters].sort((a, b) => b.runs - a.runs || a.balls - b.balls)[0];
  const topBowl = [...inn.bowlers].sort((a, b) => b.wickets - a.wickets || a.runs - b.runs)[0];
  const bigOver = [...inn.overRuns].sort((a, b) => b.runs - a.runs)[0];
  return {
    battingTeam: inn.battingTeam,
    bowlingTeam: inn.bowlingTeam,
    innings: inn.innings,
    total: `${inn.runs}/${inn.wickets}`,
    overs: inn.overs,
    runRate: inn.runRate,
    fours: inn.fours,
    sixes: inn.sixes,
    extras: inn.extras.total,
    target: inn.target,
    topBatter: topBat ? { name: topBat.name, runs: topBat.runs, balls: topBat.balls, out: topBat.out } : null,
    topBowler: topBowl ? { name: topBowl.name, wickets: topBowl.wickets, runs: topBowl.runs, overs: topBowl.overs } : null,
    biggestOver: bigOver ? { over: bigOver.over + 1, runs: bigOver.runs, bowler: bigOver.bowler } : null,
  };
}

export function templateSummary(f, result) {
  const highlights = [];
  if (f.topBatter) highlights.push(`${f.topBatter.name} top-scored with ${f.topBatter.runs}${f.topBatter.out ? '' : '*'} off ${f.topBatter.balls} balls.`);
  if (f.topBowler) highlights.push(`${f.topBowler.name} returned ${f.topBowler.wickets}/${f.topBowler.runs} from ${f.topBowler.overs} overs.`);
  if (f.biggestOver) highlights.push(`Over ${f.biggestOver.over} from ${f.biggestOver.bowler} went for ${f.biggestOver.runs} runs.`);
  while (highlights.length < 3) highlights.push(`${f.battingTeam} hit ${f.fours} fours and ${f.sixes} sixes.`);
  let summary = `${f.battingTeam} finished on ${f.total} from ${f.overs} overs at a run rate of ${f.runRate}.`;
  if (result) summary += ` ${result}.`;
  else if (f.innings === 1) summary += ` ${f.bowlingTeam} need ${Number(f.total.split('/')[0]) + 1} to win.`;
  return { summary, highlights: highlights.slice(0, 3) };
}

const SYSTEM = `You write short end-of-innings cricket summaries for a live match app.
Use ONLY the JSON facts. Never invent numbers, players or events.
Reply with JSON only: {"summary": "<2 sentences>", "highlights": ["<one sentence>", "<one sentence>", "<one sentence>"]}`;

export async function buildInningsSummary({ llm, inn, result, log = console }) {
  const facts = inningsFacts(inn);
  if (result) facts.result = result;
  if (facts.innings === 1) facts.targetForChase = inn.runs + 1;
  const fallback = { ...templateSummary(facts, result), source: 'template', facts };
  if (!llm) return fallback;
  try {
    const out = await llm.json(
      [
        { role: 'system', content: SYSTEM },
        { role: 'user', content: JSON.stringify(facts) },
      ],
      { maxTokens: 300, temperature: 0.5, timeoutMs: 10_000 },
    );
    const ok = out
      && typeof out.summary === 'string'
      && Array.isArray(out.highlights)
      && out.highlights.length === 3
      && out.highlights.every((h) => typeof h === 'string' && h.length < 240)
      && numbersAreGrounded([out.summary, ...out.highlights].join(' '), facts, [1, 2, 3]);
    if (!ok) return fallback;
    return { summary: out.summary, highlights: out.highlights, source: 'ai', facts };
  } catch (err) {
    log.debug?.('summary llm failed', err.message);
    return fallback;
  }
}
