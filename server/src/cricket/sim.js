// Pure cricket state machine used by the ball simulator.
// No I/O here: given a state and an outcome it returns the delivery record and the next state,
// which keeps it easy to unit test and to persist (state is plain JSON).

export const BUCKETS = ['0-5', '6-10', '11+'];

export function bucketFor(runs) {
  if (runs <= 5) return '0-5';
  if (runs <= 10) return '6-10';
  return '11+';
}

/** 10 for the right bucket, 3 for the neighbouring bucket, 0 otherwise. */
export function pointsFor(predicted, actualRuns) {
  const a = BUCKETS.indexOf(bucketFor(actualRuns));
  const p = BUCKETS.indexOf(predicted);
  if (p === -1) return 0;
  if (p === a) return 10;
  if (Math.abs(p - a) === 1) return 3;
  return 0;
}

export function oversLabel(legalBalls) {
  return `${Math.floor(legalBalls / 6)}.${legalBalls % 6}`;
}

export function runRate(runs, legalBalls) {
  if (!legalBalls) return 0;
  return Math.round((runs / (legalBalls / 6)) * 100) / 100;
}

// small seedable PRNG so tests (and replays) are deterministic
export function mulberry32(seed) {
  let a = seed >>> 0;
  return function rand() {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const BOWLER_SLOTS = [10, 9, 8, 7, 6];

export function newGameState(game, oversPerInnings) {
  // alternate which side bats first so the loop doesn't feel identical every game
  const battingIdx = (game - 1) % 2;
  return {
    game,
    oversPerInnings,
    innings: 1,
    battingIdx,
    bowlingIdx: 1 - battingIdx,
    runs: 0,
    wickets: 0,
    legalBalls: 0,
    striker: 0,
    nonStriker: 1,
    nextBatter: 2,
    target: null,
    firstInnings: null,
    inningsComplete: false,
    matchComplete: false,
    result: null,
  };
}

export function startSecondInnings(state) {
  return {
    ...state,
    innings: 2,
    battingIdx: state.bowlingIdx,
    bowlingIdx: state.battingIdx,
    firstInnings: { runs: state.runs, wickets: state.wickets, legalBalls: state.legalBalls },
    target: state.runs + 1,
    runs: 0,
    wickets: 0,
    legalBalls: 0,
    striker: 0,
    nonStriker: 1,
    nextBatter: 2,
    inningsComplete: false,
  };
}

export function currentBowlerIdx(state) {
  return BOWLER_SLOTS[Math.floor(state.legalBalls / 6) % BOWLER_SLOTS.length];
}

const pick = (rng, weighted) => {
  const total = weighted.reduce((s, [, w]) => s + w, 0);
  let r = rng() * total;
  for (const [v, w] of weighted) {
    r -= w;
    if (r <= 0) return v;
  }
  return weighted[weighted.length - 1][0];
};

/** Random but plausible outcome of the next delivery. */
export function randomOutcome(state, rng = Math.random) {
  const overNo = Math.floor(state.legalBalls / 6);
  const death = overNo >= state.oversPerInnings - 2;
  const kind = pick(rng, [
    ['run', 84],
    ['wicket', death ? 6 : 4.5],
    ['wide', 3],
    ['noball', 1],
    ['legbye', 2],
    ['bye', 0.5],
  ]);
  if (kind === 'run') {
    const runs = pick(rng, [
      [0, death ? 26 : 34], [1, 31], [2, 9], [3, 1.5], [4, death ? 16 : 12], [6, death ? 9 : 5],
    ]);
    return { kind, runs };
  }
  if (kind === 'wicket') {
    const how = pick(rng, [['caught', 45], ['bowled', 25], ['lbw', 15], ['run out', 10], ['stumped', 5]]);
    return { kind, how, runs: 0, fielderIdx: Math.floor(rng() * 11) };
  }
  if (kind === 'noball') return { kind, runs: pick(rng, [[0, 4], [1, 3], [4, 2], [6, 1]]) };
  if (kind === 'wide') return { kind, runs: pick(rng, [[0, 9], [4, 1]]) };
  return { kind, runs: pick(rng, [[1, 6], [2, 2], [4, 1]]) };
}

/**
 * Apply one outcome to the state.
 * Returns { delivery, state, events } where delivery is the stored/broadcast ball body
 * (minus seq/matchId/ts which the engine adds).
 */
export function applyOutcome(state, outcome, teams) {
  if (state.inningsComplete || state.matchComplete) {
    throw new Error('innings is complete, start the next one before bowling');
  }
  const bat = teams[state.battingIdx];
  const bowl = teams[state.bowlingIdx];
  const bowlerIdx = currentBowlerIdx(state);
  const overNo = Math.floor(state.legalBalls / 6);

  let batRuns = 0;
  let extras = 0;
  let extraType = null;
  let legal = true;
  let wicket = null;
  let swap = false;

  switch (outcome.kind) {
    case 'run':
      batRuns = outcome.runs;
      swap = batRuns % 2 === 1;
      break;
    case 'wide':
      legal = false;
      extraType = 'wd';
      extras = 1 + (outcome.runs || 0);
      swap = (outcome.runs || 0) % 2 === 1;
      break;
    case 'noball':
      legal = false;
      extraType = 'nb';
      extras = 1;
      batRuns = outcome.runs || 0;
      swap = batRuns % 2 === 1;
      break;
    case 'legbye':
    case 'bye':
      extraType = outcome.kind === 'legbye' ? 'lb' : 'b';
      extras = outcome.runs || 1;
      swap = extras % 2 === 1;
      break;
    case 'wicket': {
      const how = outcome.how || 'bowled';
      const fielder = bowl.players[outcome.fielderIdx ?? 0];
      wicket = {
        how,
        playerOut: bat.players[state.striker],
        bowlerCredit: how !== 'run out',
        fielder: how === 'caught' || how === 'run out' || how === 'stumped' ? fielder : null,
      };
      break;
    }
    default:
      throw new Error(`unknown outcome kind ${outcome.kind}`);
  }

  const total = batRuns + extras;
  const next = { ...state };
  next.runs += total;
  if (legal) next.legalBalls += 1;

  const ballInOver = legal ? (state.legalBalls % 6) + 1 : state.legalBalls % 6;
  const delivery = {
    type: 'ball',
    game: state.game,
    innings: state.innings,
    over: overNo,
    ball: ballInOver,
    label: `${overNo}.${ballInOver}`,
    battingTeam: bat.name,
    bowlingTeam: bowl.name,
    batter: bat.players[state.striker],
    nonStriker: bat.players[state.nonStriker],
    bowler: bowl.players[bowlerIdx],
    runs: batRuns,
    extras,
    extraType,
    legal,
    total,
    boundary: outcome.kind === 'run' || outcome.kind === 'noball' ? (batRuns === 4 || batRuns === 6 ? batRuns : null) : null,
    wicket,
  };

  if (wicket) {
    next.wickets += 1;
    if (next.wickets < 10) {
      next.striker = next.nextBatter;
      next.nextBatter += 1;
    }
  } else if (swap) {
    [next.striker, next.nonStriker] = [next.nonStriker, next.striker];
  }

  const overComplete = legal && next.legalBalls % 6 === 0;
  if (overComplete) {
    [next.striker, next.nonStriker] = [next.nonStriker, next.striker];
  }

  const maxBalls = state.oversPerInnings * 6;
  const chased = state.innings === 2 && next.runs >= state.target;
  const inningsComplete = next.wickets >= 10 || next.legalBalls >= maxBalls || chased;
  next.inningsComplete = inningsComplete;

  if (inningsComplete && state.innings === 2) {
    next.matchComplete = true;
    next.result = resultText(next, teams);
  }

  delivery.score = {
    runs: next.runs,
    wickets: next.wickets,
    overs: oversLabel(next.legalBalls),
    legalBalls: next.legalBalls,
    runRate: runRate(next.runs, next.legalBalls),
    target: next.target,
  };
  if (next.matchComplete) delivery.result = next.result;

  return {
    delivery,
    state: next,
    events: {
      overComplete: overComplete || inningsComplete,
      overNo,
      inningsComplete,
      matchComplete: next.matchComplete,
    },
  };
}

export function resultText(state, teams) {
  const chasing = teams[state.battingIdx].name;
  const defending = teams[state.bowlingIdx].name;
  if (state.runs >= state.target) {
    const w = 10 - state.wickets;
    return `${chasing} won by ${w} wicket${w === 1 ? '' : 's'}`;
  }
  if (state.runs === state.target - 1) return 'Match tied';
  const r = state.target - 1 - state.runs;
  return `${defending} won by ${r} run${r === 1 ? '' : 's'}`;
}
