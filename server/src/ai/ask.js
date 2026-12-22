import { numbersAreGrounded, numbersIn } from './llm.js';

/**
 * "Ask the match"
 *
 * How it avoids inventing stats:
 *  1. The answer is always COMPUTED by code from the stored scorecard. The LLM never does maths.
 *  2. The LLM is only used to (a) map a free-form question to one of the supported intents when
 *     the keyword router can't, and (b) rephrase the computed answer to sound natural.
 *  3. The rephrased text is rejected (and the plain computed answer used) if it contains any
 *     number that isn't in the computed answer, or drops one that is.
 *  4. Anything outside the stored data (career stats, weather, predictions of the winner...)
 *     is refused with a fixed message.
 */

export const REFUSAL =
  "I can only answer from this match's ball-by-ball data, and it doesn't cover that. Try asking about the score, top scorer, best bowler, run rate, target, boundaries, extras, wickets or a player in this match.";

const INTENTS = [
  ['result', /\b(who won|who has won|result|winner|won the match)\b/],
  ['predict', /\b(who will win|going to win|will .* win|prediction|predict|favourite|favorite)\b/],
  ['top_scorer', /\b(top|highest|leading|best)\s*(run)?\s*(scorer|score|batter|batsman|bat)\b|\bmost runs\b|\btop[- ]scorer\b/],
  ['economy', /\b(most economical|economy|cheapest bowler|tightest)\b/],
  ['best_bowler', /\b(most wickets|best bowl\w*|top bowler|leading wicket|wicket[- ]taker|best figures|best spell)\b/],
  ['required', /\b(need|needs|needed|target|required|to win|chase|chasing|rrr|asking rate)\b/],
  ['run_rate', /\b(run ?rate|crr|rpo|runs per over|scoring rate)\b/],
  ['sixes', /\b(six|sixes|maximums?)\b/],
  ['fours', /\b(fours?|boundaries|boundary)\b/],
  ['extras', /\b(extras?|wides?|no[- ]?balls?|byes?|leg[- ]?byes?)\b/],
  ['last_wicket', /\b(last wicket|who got out|who is out|latest wicket|fall of wickets?|dismissed|got out)\b/],
  ['partnership', /\b(partnership|stand)\b/],
  ['expensive_over', /\b(most expensive|biggest|best|costliest) over\b/],
  ['this_over', /\b(this over|last over|current over|previous over)\b/],
  ['at_crease', /\b(who('?s| is) (batting|bowling|on strike|at the crease)|batting now|bowling now|at the crease|current (batters?|bowler))\b/],
  ['wickets', /\b(how many wickets|wickets (have )?(fallen|down|lost)|wickets)\b/],
  ['score', /\b(score|total|how many runs|runs (have|did) (they|we)|what('?s| is) the score|scorecard|status|situation|update)\b|\bhow('?s| is| are) .*\bgoing\b/],
];

const OUT_OF_SCOPE = /\b(weather|pitch report|career|average|ranking|last season|previous match|world cup|ipl|salary|net worth|age|born|stadium capacity|tickets?|odds|bet|betting)\b/;

export function classifyQuestion(question, roster = []) {
  const q = question.toLowerCase();
  const player = findPlayer(q, roster);
  if (OUT_OF_SCOPE.test(q)) return { intent: 'unsupported', player: null };
  for (const [intent, re] of INTENTS) {
    if (re.test(q)) {
      // "how many runs has Kabir scored" is about the player, not the team total
      if (player && ['score', 'sixes', 'fours', 'wickets', 'top_scorer', 'best_bowler'].includes(intent) && !/\b(top|most|best|highest|leading)\b/.test(q)) {
        return { intent: 'player', player };
      }
      return { intent, player };
    }
  }
  if (player) return { intent: 'player', player };
  return { intent: null, player: null };
}

function findPlayer(q, roster) {
  const lower = q.toLowerCase();
  // full names first, then unique surnames / first names
  for (const name of roster) if (lower.includes(name.toLowerCase())) return name;
  for (const part of [-1, 0]) {
    const hits = roster.filter((name) => {
      const token = name.split(' ').at(part).toLowerCase();
      return new RegExp(`\\b${token}\\b`).test(lower);
    });
    if (hits.length === 1) return hits[0];
  }
  return null;
}

const ov = (inn) => `${inn.overs} overs`;
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
const fmtBat = (b) => `${b.name} ${b.runs}${b.out ? '' : '*'} (${plural(b.balls, 'ball', 'balls')}, ${plural(b.fours, 'four', 'fours')}, ${plural(b.sixes, 'six', 'sixes')})`;
const fmtBowl = (b) => `${b.name} ${b.wickets}/${b.runs} in ${b.overs} overs`;

function scopeInnings(card, question) {
  const q = question.toLowerCase();
  if (/\b(first|1st) innings\b/.test(q)) return card.innings.filter((i) => i.innings === 1);
  if (/\b(second|2nd) innings\b/.test(q)) return card.innings.filter((i) => i.innings === 2);
  return card.innings;
}

/** Deterministic answer from the scorecard. Returns null when the data can't answer it. */
export function answerFromData(intent, card, { question = '', player = null } = {}) {
  if (!card || !card.innings.length) {
    return { text: "The match hasn't started yet, so there's no data to answer from.", facts: {} };
  }
  const innings = scopeInnings(card, question);
  const cur = card.innings[card.innings.length - 1];

  switch (intent) {
    case 'score': {
      const parts = card.innings.map((i) => `${i.battingTeam} ${i.runs}/${i.wickets} in ${ov(i)}`);
      let text = parts.join('; ') + '.';
      if (card.result) text += ` ${card.result}.`;
      return { text, facts: { innings: card.innings.map((i) => [i.runs, i.wickets, i.overs]) } };
    }
    case 'wickets': {
      const text = innings.map((i) => `${i.battingTeam} have lost ${i.wickets} wicket${i.wickets === 1 ? '' : 's'} (${i.runs}/${i.wickets} after ${ov(i)})`).join('; ') + '.';
      return { text, facts: {} };
    }
    case 'top_scorer': {
      const all = innings.flatMap((i) => i.batters.map((b) => ({ ...b, team: i.battingTeam })));
      if (!all.length) return null;
      const max = Math.max(...all.map((b) => b.runs));
      const top = all.filter((b) => b.runs === max);
      const text = top.length === 1
        ? `The top scorer is ${fmtBat(top[0])} for ${top[0].team}.`
        : `Joint top scorers on ${max}: ${top.map((b) => `${fmtBat(b)} for ${b.team}`).join(', ')}.`;
      return { text, facts: top };
    }
    case 'best_bowler': {
      const all = innings.flatMap((i) => i.bowlers.map((b) => ({ ...b, team: i.bowlingTeam })));
      if (!all.length) return null;
      all.sort((a, b) => b.wickets - a.wickets || a.runs - b.runs);
      const best = all[0];
      if (best.wickets === 0) {
        return { text: `No bowler has taken a wicket yet. The most economical is ${fmtBowl(best)} for ${best.team}.`, facts: best };
      }
      return { text: `The best bowler so far is ${fmtBowl(best)} for ${best.team}.`, facts: best };
    }
    case 'economy': {
      const all = innings.flatMap((i) => i.bowlers.map((b) => ({ ...b, team: i.bowlingTeam }))).filter((b) => b.legalBalls >= 6);
      if (!all.length) return { text: 'No bowler has completed an over yet.', facts: {} };
      all.sort((a, b) => a.economy - b.economy || b.wickets - a.wickets);
      const best = all[0];
      return { text: `The most economical bowler is ${best.name} for ${best.team}: ${best.runs} runs off ${best.overs} overs, economy ${best.economy.toFixed(2)}.`, facts: best };
    }
    case 'run_rate': {
      const text = innings.map((i) => `${i.battingTeam}: run rate ${i.runRate.toFixed(2)} (${i.runs} runs in ${ov(i)})`).join('; ') + '.';
      return { text, facts: {} };
    }
    case 'required': {
      if (card.result) return { text: `The match is over: ${card.result}.`, facts: {} };
      const c = card.current;
      if (!c || !c.target) {
        return { text: `${cur.battingTeam} are batting first, so there is no target yet. They are ${cur.runs}/${cur.wickets} after ${ov(cur)}.`, facts: {} };
      }
      let text = `${c.battingTeam} need ${c.runsNeeded} run${c.runsNeeded === 1 ? '' : 's'} to win`;
      if (c.ballsLeft != null) text += ` from ${c.ballsLeft} ball${c.ballsLeft === 1 ? '' : 's'}`;
      if (c.requiredRunRate != null) text += `, required rate ${c.requiredRunRate.toFixed(2)}`;
      text += ` (target ${c.target}).`;
      return { text, facts: c };
    }
    case 'sixes':
    case 'fours': {
      const key = intent;
      const [one, many] = key === 'sixes' ? ['six', 'sixes'] : ['four', 'fours'];
      const parts = innings.map((i) => {
        const hitters = i.batters.filter((b) => b[key] > 0).sort((a, b) => b[key] - a[key]);
        const who = hitters.length ? ` (most: ${hitters[0].name} with ${hitters[0][key]})` : '';
        return `${i.battingTeam} have hit ${i[key]} ${i[key] === 1 ? one : many}${who}`;
      });
      return { text: parts.join('; ') + '.', facts: {} };
    }
    case 'extras': {
      const text = innings
        .map((i) => `${i.bowlingTeam} have conceded ${i.extras.total} extras (${i.extras.wd} wides, ${i.extras.nb} no-balls, ${i.extras.lb} leg-byes, ${i.extras.b} byes)`)
        .join('; ') + '.';
      return { text, facts: {} };
    }
    case 'last_wicket': {
      const withW = [...innings].reverse().find((i) => i.fallOfWickets.length);
      if (!withW) return { text: 'No wickets have fallen yet.', facts: {} };
      const f = withW.fallOfWickets.at(-1);
      const bat = withW.batters.find((b) => b.name === f.player);
      return {
        text: `The last wicket was ${f.player}${bat ? `, ${bat.dismissal}, for ${bat.runs} off ${bat.balls}` : ''}. ${withW.battingTeam} were ${f.runs}/${f.wicket} at ${f.overs} overs.`,
        facts: f,
      };
    }
    case 'partnership': {
      const p = cur.partnership;
      const c = card.current;
      return {
        text: `The current partnership${c?.batters?.length === 2 ? ` between ${c.batters.join(' and ')}` : ''} is ${p.runs} run${p.runs === 1 ? '' : 's'} off ${p.balls} ball${p.balls === 1 ? '' : 's'}.`,
        facts: p,
      };
    }
    case 'expensive_over': {
      const overs = innings.flatMap((i) => i.overRuns.map((o) => ({ ...o, team: i.battingTeam })));
      if (!overs.length) return null;
      const top = [...overs].sort((a, b) => b.runs - a.runs)[0];
      return { text: `The most expensive over was over ${top.over + 1}, bowled by ${top.bowler}: ${top.runs} runs to ${top.team}.`, facts: top };
    }
    case 'this_over': {
      const c = card.current;
      return { text: `This over so far (${c.bowler} bowling): ${c.thisOver.join(' ')}.`, facts: c.thisOver };
    }
    case 'at_crease': {
      const c = card.current;
      if (card.result) return { text: `The match is over: ${card.result}.`, facts: {} };
      const batters = c.batters.map((n) => {
        const b = cur.batters.find((x) => x.name === n);
        return b ? `${b.name} ${b.runs} (${b.balls})` : n;
      });
      const bw = cur.bowlers.find((x) => x.name === c.bowler);
      return { text: `At the crease: ${batters.join(' and ')}. Bowling: ${bw ? fmtBowl(bw) : c.bowler}.`, facts: {} };
    }
    case 'result': {
      if (card.result) return { text: `${card.result}.`, facts: {} };
      return { text: `The match is still in progress: ${cur.battingTeam} are ${cur.runs}/${cur.wickets} after ${ov(cur)}.`, facts: {} };
    }
    case 'player': {
      if (!player) return null;
      const lines = [];
      for (const i of card.innings) {
        const bat = i.batters.find((b) => b.name === player);
        if (bat) lines.push(`batting: ${bat.runs}${bat.out ? '' : '*'} off ${plural(bat.balls, 'ball', 'balls')} (${plural(bat.fours, 'four', 'fours')}, ${plural(bat.sixes, 'six', 'sixes')})${bat.out ? `, ${bat.dismissal}` : ''}`);
        const bowl = i.bowlers.find((b) => b.name === player);
        if (bowl) lines.push(`bowling: ${bowl.wickets}/${bowl.runs} in ${bowl.overs} overs`);
      }
      if (!lines.length) return { text: `${player} hasn't batted or bowled yet in this match.`, facts: {} };
      return { text: `${player} - ${lines.join('; ')}.`, facts: {} };
    }
    default:
      return null;
  }
}

const ROUTER_SYSTEM = `You route cricket questions about ONE live match to a data lookup.
Allowed intents: score, wickets, top_scorer, best_bowler, economy, run_rate, required, sixes, fours, extras, last_wicket, partnership, expensive_over, this_over, at_crease, result, player, unsupported.
Use "unsupported" for anything that needs data beyond this match's ball-by-ball record (career stats, history, weather, opinions, predicting the winner, anything not about this match).
Reply with JSON only: {"intent": "...", "player": "<exact name from roster or null>"}`;

const PHRASE_SYSTEM = `Rewrite the given cricket answer so it reads like a friendly match-centre assistant in at most 2 sentences.
Do NOT add, remove or change any number, name or fact. Do not add opinions or predictions. Output only the rewritten answer.`;

export function createAsk({ llm, log = console }) {
  return async function ask({ question, card, roster }) {
    const asOfSeq = card?.current?.lastSeq ?? null;
    let { intent, player } = classifyQuestion(question, roster);

    if (intent === null && llm) {
      try {
        const routed = await llm.json(
          [
            { role: 'system', content: ROUTER_SYSTEM },
            { role: 'user', content: JSON.stringify({ question, roster }) },
          ],
          { maxTokens: 60, temperature: 0, timeoutMs: 5000 },
        );
        const allowed = ['score', 'wickets', 'top_scorer', 'best_bowler', 'economy', 'run_rate', 'required', 'sixes', 'fours', 'extras', 'last_wicket', 'partnership', 'expensive_over', 'this_over', 'at_crease', 'result', 'player', 'unsupported'];
        if (allowed.includes(routed.intent)) intent = routed.intent;
        if (routed.player && roster.includes(routed.player)) player = routed.player;
      } catch (err) {
        log.debug?.('ask router failed', err.message);
      }
    }

    if (!intent || intent === 'unsupported' || intent === 'predict') {
      const text = intent === 'predict'
        ? "I won't guess the winner: I only report what has happened. Ask me for the target, required rate or current score instead."
        : REFUSAL;
      return { answer: text, intent: intent || 'unsupported', refused: true, grounded: true, source: 'rules', asOfSeq };
    }

    const computed = answerFromData(intent, card, { question, player });
    if (!computed) return { answer: REFUSAL, intent, refused: true, grounded: true, source: 'rules', asOfSeq };

    let answer = computed.text;
    let source = 'data';
    if (llm && card?.innings?.length) {
      try {
        const phrased = await llm.chat(
          [
            { role: 'system', content: PHRASE_SYSTEM },
            { role: 'user', content: `Question: ${question}\nAnswer: ${computed.text}` },
          ],
          { maxTokens: 120, temperature: 0.3, timeoutMs: 5000 },
        );
        const want = numbersIn(computed.text).sort().join(',');
        const got = numbersIn(phrased).sort().join(',');
        if (phrased && phrased.length < 400 && numbersAreGrounded(phrased, computed.text) && want === got) {
          answer = phrased;
          source = 'ai';
        }
      } catch (err) {
        log.debug?.('ask phrasing failed', err.message);
      }
    }
    return { answer, intent, refused: false, grounded: true, source, asOfSeq };
  };
}
