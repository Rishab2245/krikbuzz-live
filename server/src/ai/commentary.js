import { numbersIn } from './llm.js';

const surname = (n) => String(n).split(' ').slice(-1)[0];
const pickBy = (seq, arr) => arr[Math.abs(seq) % arr.length];

/** Deterministic commentary from the ball data, used when the LLM is off, slow or ungrounded. */
export function templateCommentary(b) {
  const bowler = surname(b.bowler);
  const batter = surname(b.batter);
  const s = b.seq || 0;
  const score = `${b.score.runs}/${b.score.wickets}`;
  if (b.wicket) {
    const out = surname(b.wicket.playerOut);
    const how = {
      caught: `${out} goes for it and is caught by ${surname(b.wicket.fielder || '')}! ${bowler} strikes.`,
      bowled: `Bowled him! ${bowler} crashes into the stumps and ${out} has to walk.`,
      lbw: `Plumb in front! ${out} is given out lbw to ${bowler}.`,
      'run out': `Mix-up in the middle and ${out} is run out by ${surname(b.wicket.fielder || '')}.`,
      stumped: `Down the track, misses, and ${out} is stumped. ${bowler} has his man.`,
    }[b.wicket.how] || `${out} is out, ${bowler} gets the breakthrough.`;
    return `${how} ${b.battingTeam} ${score}.`;
  }
  if (b.extraType === 'wd') return pickBy(s, [`Wide from ${bowler}, drifting down leg.`, `${bowler} loses his line, that's called wide.`]);
  if (b.extraType === 'nb') {
    return b.runs ? `No-ball from ${bowler} and ${batter} takes ${b.runs} off it.` : `Overstepped! No-ball from ${bowler}.`;
  }
  if (b.extraType === 'lb') return `Off the pads, they scamper ${b.extras === 1 ? 'a leg-bye' : `${b.extras} leg-byes`}.`;
  if (b.extraType === 'b') return `Beats the keeper too, ${b.extras === 1 ? 'a bye' : `${b.extras} byes`} taken.`;
  if (b.runs === 6) return pickBy(s, [`SIX! ${batter} launches ${bowler} into the stands.`, `That's huge from ${batter}, six over long-on!`, `${batter} clears the rope with ease. Six!`]);
  if (b.runs === 4) return pickBy(s, [`FOUR! ${batter} threads it through the covers.`, `Cracking shot from ${batter}, races away for four.`, `${batter} punishes the width from ${bowler}, four runs.`]);
  if (b.runs === 0) return pickBy(s, [`Dot ball. ${bowler} keeps it tight to ${batter}.`, `${batter} defends solidly, no run.`, `Beaten! ${bowler} past the outside edge.`, `Good length from ${bowler}, ${batter} can't get it away.`]);
  if (b.runs === 1) return pickBy(s, [`${batter} works it into the gap for a single.`, `Pushed to mid-off, quick single taken.`, `${batter} rotates the strike with a single.`]);
  if (b.runs === 2) return pickBy(s, [`${batter} places it wide of deep square, they come back for two.`, `Good running, two runs to ${batter}.`]);
  return `${batter} finds the gap and they run ${b.runs}.`;
}

function factsFor(b) {
  return {
    over: b.label,
    bowler: b.bowler,
    batter: b.batter,
    runsOffBat: b.runs,
    extras: b.extras,
    extraType: { wd: 'wide', nb: 'no-ball', lb: 'leg-bye', b: 'bye' }[b.extraType] || null,
    boundary: b.boundary ? (b.boundary === 6 ? 'six' : 'four') : null,
    wicket: b.wicket ? { how: b.wicket.how, playerOut: b.wicket.playerOut, fielder: b.wicket.fielder } : null,
    battingTeam: b.battingTeam,
    scoreAfterBall: `${b.score.runs}/${b.score.wickets}`,
    oversAfterBall: b.score.overs,
    target: b.score.target,
  };
}

/**
 * Checks an LLM line against the delivery. Two layers:
 *  - numbers: the only digits allowed are the exact score ("14/1"), the over ("1.4"),
 *    the overs after the ball, the target, and the runs/extras off this ball. A number that
 *    is real but attached to the wrong thing ("unbeaten on 14" when 14 is the team score)
 *    is therefore rejected too.
 *  - claims: words that assert an event (six, four, wicket, dot, wide, no-ball) must match it.
 */
export function lineMatchesBall(text, b) {
  let rest = ` ${text} `;
  for (const token of [`${b.score.runs}/${b.score.wickets}`, `${b.score.runs}-${b.score.wickets}`, b.label, b.score.overs]) {
    rest = rest.split(token).join(' ');
  }
  const loose = new Set([b.runs, b.extras, b.total, b.score.target].filter((n) => n != null && n > 0));
  if (!numbersIn(rest).every((n) => loose.has(n))) return false;

  const t = text.toLowerCase();
  const has = (re) => re.test(t);
  if (has(/\bsix(es)?\b|\bmaximum\b/) && b.boundary !== 6) return false;
  if (has(/\bfour\b/) && b.boundary !== 4) return false;
  const wicketWords = /\b(wicket|bowled him|caught|lbw|stumped|run out|dismiss\w*|departs|gone|breakthrough|walks back)\b/;
  if (has(wicketWords) && !b.wicket) return false;
  if (b.wicket && !has(wicketWords) && !has(/\bout\b/)) return false;
  if (has(/\bdot\b|\bno run\b/) && b.total > 0) return false;
  if (has(/\bwide\b(?!\s+(of|outside|long|mid))/) && b.extraType !== 'wd') return false; // "wide of deep square" is fine
  if (has(/no[- ]ball|overstep/) && b.extraType !== 'nb') return false;
  return true;
}

const SYSTEM = `You are a lively T20 cricket radio commentator.
Write exactly ONE line (max 22 words) describing the delivery in the JSON facts.
Rules: use ONLY the facts given. Do not invent players, records, or any number that is not in the facts.
Do not mention any batter's or bowler's personal score: you are not given it. If you mention the score, write it exactly as scoreAfterBall.
No hashtags, no emojis, no quotes. Output only the line.`;

/**
 * Commentary runs off the hot path: the ball is already broadcast before this starts.
 * One queue per match, processed in order; if the LLM falls behind, older balls get
 * template lines so commentary never lags the feed by more than a couple of balls.
 */
export function createCommentator({ llm, store, bus, rosterNames = [], log = console }) {
  const queues = new Map();
  const running = new Set();

  function knownNamesOk(text, facts) {
    // reject lines that mention a squad player who isn't part of this delivery
    const allowed = JSON.stringify(facts).toLowerCase();
    return rosterNames.every((full) => {
      const last = surname(full).toLowerCase();
      if (!new RegExp(`\\b${last}\\b`, 'i').test(text)) return true;
      return allowed.includes(last);
    });
  }

  async function generate(ball) {
    const fallback = { text: templateCommentary(ball), source: 'template' };
    if (!llm) return fallback;
    const facts = factsFor(ball);
    try {
      const out = await llm.chat(
        [
          { role: 'system', content: SYSTEM },
          { role: 'user', content: JSON.stringify(facts) },
        ],
        { maxTokens: 60, temperature: 0.8, timeoutMs: 5000 },
      );
      const line = out.split('\n').map((l) => l.trim()).find(Boolean) || '';
      const clean = line.replace(/^["']|["']$/g, '');
      if (!clean || clean.length > 220) return fallback;
      if (!lineMatchesBall(clean, ball)) return fallback;
      if (!knownNamesOk(clean, facts)) return fallback;
      return { text: clean, source: 'ai' };
    } catch (err) {
      log.debug?.('commentary llm failed', err.message);
      return fallback;
    }
  }

  async function drain(matchId) {
    if (running.has(matchId)) return;
    running.add(matchId);
    const q = queues.get(matchId);
    try {
      while (q.length) {
        const ball = q.shift();
        const behind = q.length >= 2;
        const res = behind ? { text: templateCommentary(ball), source: 'template' } : await generate(ball);
        try {
          await store.setCommentary(matchId, ball.seq, res.text, res.source);
        } catch (err) {
          log.warn?.('saving commentary failed', err.message);
        }
        bus.publish({ type: 'commentary', matchId, seq: ball.seq, text: res.text, source: res.source });
      }
    } finally {
      running.delete(matchId);
    }
  }

  return {
    enqueue(ball) {
      if (!queues.has(ball.matchId)) queues.set(ball.matchId, []);
      queues.get(ball.matchId).push(ball);
      drain(ball.matchId).catch((err) => log.error?.('commentary drain', err));
    },
    generate,
  };
}
