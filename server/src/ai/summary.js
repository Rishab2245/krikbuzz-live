import { numbersIn } from './llm.js';

/**
 * G2: innings summary with 3 highlights. Highlights are picked by code from the
 * scorecard (top bat, best spell, biggest over / boundaries); the LLM only rewrites the
 * wording and every rewritten line is checked against the line it replaces.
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

const SYSTEM = `You polish end-of-innings cricket summaries for a live match app.
You get a summary and exactly 3 highlights. Rewrite each one to sound like an energetic TV presenter.
Keep every player name and every number exactly as given, keep each highlight about the same thing, and add no new facts, numbers or names.
Reply with JSON only: {"summary": "<rewritten summary>", "highlights": ["<rewritten 1>", "<rewritten 2>", "<rewritten 3>"]}`;

const sortedNums = (t) => numbersIn(t).sort((a, b) => a - b).join(',');

/** A rewrite is accepted only if it keeps exactly the same numbers and names as the original. */
export function sameFacts(original, rewrite, names) {
  if (typeof rewrite !== 'string' || !rewrite.trim() || rewrite.length > 320) return false;
  if (sortedNums(original) !== sortedNums(rewrite)) return false;
  return names.every((n) => original.includes(n) === rewrite.includes(n));
}

/**
 * The facts (who top-scored, best spell, biggest over...) are always picked by code.
 * The LLM only rewrites the wording, and each rewritten line must keep the same numbers
 * and names as the line it replaces, otherwise the plain version is used for that line.
 */
export async function buildInningsSummary({ llm, inn, result, log = console }) {
  const facts = inningsFacts(inn);
  if (result) facts.result = result;
  const plain = templateSummary(facts, result);
  const fallback = { ...plain, source: 'template', facts };
  if (!llm) return fallback;
  const names = [...new Set([...inn.batters.map((b) => b.name), ...inn.bowlers.map((b) => b.name), inn.battingTeam, inn.bowlingTeam])];
  try {
    const out = await llm.json(
      [
        { role: 'system', content: SYSTEM },
        { role: 'user', content: JSON.stringify({ summary: plain.summary, highlights: plain.highlights }) },
      ],
      { maxTokens: 400, temperature: 0.6, timeoutMs: 20_000 },
    );
    const summary = sameFacts(plain.summary, out?.summary, names) ? out.summary : plain.summary;
    const highlights = plain.highlights.map((h, i) => (sameFacts(h, out?.highlights?.[i], names) ? out.highlights[i] : h));
    const changed = summary !== plain.summary || highlights.some((h, i) => h !== plain.highlights[i]);
    return { summary, highlights, source: changed ? 'ai' : 'template', facts };
  } catch (err) {
    log.debug?.('summary llm failed', err.message);
    return fallback;
  }
}
