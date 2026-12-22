import { oversLabel, runRate } from './sim.js';

function emptyInnings(ball) {
  return {
    innings: ball.innings,
    battingTeam: ball.battingTeam,
    bowlingTeam: ball.bowlingTeam,
    runs: 0,
    wickets: 0,
    legalBalls: 0,
    overs: '0.0',
    runRate: 0,
    extras: { wd: 0, nb: 0, lb: 0, b: 0, total: 0 },
    fours: 0,
    sixes: 0,
    batters: [],
    bowlers: [],
    fallOfWickets: [],
    overRuns: [],
    partnership: { runs: 0, balls: 0 },
    partnerships: [],
    target: null,
  };
}

function dismissalText(w, bowler) {
  switch (w.how) {
    case 'caught':
      return w.fielder === bowler ? `c & b ${bowler}` : `c ${w.fielder} b ${bowler}`;
    case 'bowled':
      return `b ${bowler}`;
    case 'lbw':
      return `lbw b ${bowler}`;
    case 'stumped':
      return `st ${w.fielder} b ${bowler}`;
    case 'run out':
      return `run out (${w.fielder})`;
    default:
      return w.how;
  }
}

/**
 * Builds the full scorecard for ONE game from its deliveries (in seq order).
 * Everything the UI and "Ask the match" shows is derived here, from stored balls only.
 */
export function computeScorecard(balls, oversPerInnings = null) {
  const inningsMap = new Map();
  let result = null;

  for (const b of balls) {
    if (!inningsMap.has(b.innings)) inningsMap.set(b.innings, emptyInnings(b));
    const inn = inningsMap.get(b.innings);
    const batter = (name) => {
      let row = inn.batters.find((x) => x.name === name);
      if (!row) {
        row = { name, runs: 0, balls: 0, fours: 0, sixes: 0, out: false, dismissal: 'not out', strikeRate: 0 };
        inn.batters.push(row);
      }
      return row;
    };
    const bowler = (name) => {
      let row = inn.bowlers.find((x) => x.name === name);
      if (!row) {
        row = { name, legalBalls: 0, overs: '0.0', runs: 0, wickets: 0, economy: 0, dots: 0 };
        inn.bowlers.push(row);
      }
      return row;
    };

    const striker = batter(b.batter);
    batter(b.nonStriker);
    const bw = bowler(b.bowler);

    inn.runs += b.total;
    inn.target = b.score?.target ?? inn.target;
    if (b.legal) inn.legalBalls += 1;

    // batter: wides don't count as balls faced, no-balls do
    if (b.extraType !== 'wd') striker.balls += 1;
    striker.runs += b.runs;
    if (b.boundary === 4) { striker.fours += 1; inn.fours += 1; }
    if (b.boundary === 6) { striker.sixes += 1; inn.sixes += 1; }

    // bowler: byes and leg-byes are not charged to the bowler
    if (b.legal) bw.legalBalls += 1;
    const charged = b.runs + (b.extraType === 'wd' || b.extraType === 'nb' ? b.extras : 0);
    bw.runs += charged;
    if (b.legal && b.total === 0) bw.dots += 1;

    if (b.extraType) {
      inn.extras[b.extraType] += b.extras;
      inn.extras.total += b.extras;
    }

    if (!inn.openPartnership) {
      inn.openPartnership = { wicket: inn.wickets + 1, runs: 0, balls: 0, batters: [b.batter, b.nonStriker], unbroken: true };
      inn.partnerships.push(inn.openPartnership);
    }
    inn.openPartnership.runs += b.total;
    if (b.legal) inn.openPartnership.balls += 1;
    inn.partnership.runs += b.total;
    if (b.legal) inn.partnership.balls += 1;

    if (!inn.overRuns[b.over]) inn.overRuns[b.over] = { over: b.over, runs: 0, wickets: 0, bowler: b.bowler };
    inn.overRuns[b.over].runs += b.total;

    if (b.wicket) {
      inn.wickets += 1;
      inn.overRuns[b.over].wickets += 1;
      const out = batter(b.wicket.playerOut);
      out.out = true;
      out.dismissal = dismissalText(b.wicket, b.bowler);
      if (b.wicket.bowlerCredit) bw.wickets += 1;
      inn.fallOfWickets.push({
        wicket: inn.wickets,
        runs: inn.runs,
        overs: oversLabel(inn.legalBalls),
        player: b.wicket.playerOut,
      });
      inn.partnership = { runs: 0, balls: 0 };
      inn.openPartnership.unbroken = false;
      inn.openPartnership = null;
    }
    if (b.result) result = b.result;
  }

  const innings = [...inningsMap.values()].sort((a, b) => a.innings - b.innings);
  for (const inn of innings) {
    inn.overs = oversLabel(inn.legalBalls);
    inn.runRate = runRate(inn.runs, inn.legalBalls);
    inn.overRuns = inn.overRuns.filter(Boolean);
    delete inn.openPartnership;
    for (const bt of inn.batters) {
      bt.strikeRate = bt.balls ? Math.round((bt.runs / bt.balls) * 10000) / 100 : 0;
    }
    for (const bw of inn.bowlers) {
      bw.overs = oversLabel(bw.legalBalls);
      bw.economy = runRate(bw.runs, bw.legalBalls);
    }
    if (inn.target) {
      inn.runsNeeded = Math.max(0, inn.target - inn.runs);
    }
  }

  const last = balls[balls.length - 1];
  let current = null;
  if (last) {
    const inn = inningsMap.get(last.innings);
    const thisOver = balls
      .filter((b) => b.innings === last.innings && b.over === last.over)
      .map((b) => ballChip(b));
    current = {
      innings: last.innings,
      battingTeam: last.battingTeam,
      bowlingTeam: last.bowlingTeam,
      batters: [last.batter, last.nonStriker].filter((n) => !(last.wicket && last.wicket.playerOut === n)),
      bowler: last.bowler,
      thisOver,
      lastSeq: last.seq,
    };
    if (inn.target && !result) {
      current.target = inn.target;
      current.runsNeeded = inn.runsNeeded;
      if (oversPerInnings) {
        current.ballsLeft = oversPerInnings * 6 - inn.legalBalls;
        current.requiredRunRate = current.ballsLeft
          ? Math.round((inn.runsNeeded / (current.ballsLeft / 6)) * 100) / 100
          : null;
      }
    }
  }

  return { game: last ? last.game : null, innings, current, result };
}

export function ballChip(b) {
  if (b.wicket) return 'W';
  if (b.extraType === 'wd') return b.extras > 1 ? `${b.extras}wd` : 'wd';
  if (b.extraType === 'nb') return b.runs ? `${b.runs}nb` : 'nb';
  if (b.extraType === 'lb') return `${b.extras}lb`;
  if (b.extraType === 'b') return `${b.extras}b`;
  return String(b.runs);
}

/** Runs off a single over, used to settle predictions. */
export function runsInOver(balls, innings, over) {
  return balls
    .filter((b) => b.innings === innings && b.over === over)
    .reduce((s, b) => s + b.total, 0);
}
