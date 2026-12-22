import { useMemo } from 'react';
import { winProbSeries } from '@cricket/winprob.js';
import { teamColor, teamShort } from '../teams.js';

const W = 340;
const H = 190;
const PAD = { l: 34, r: 10, t: 12, b: 26 };
const IW = W - PAD.l - PAD.r;
const IH = H - PAD.t - PAD.b;

function niceMax(v, step = 10) {
  return Math.max(step, Math.ceil(v / step) * step);
}

function Axis({ xTicks, yTicks, xScale, yScale, yFmt = (v) => v }) {
  return (
    <g className="axis" aria-hidden="true">
      {yTicks.map((v) => (
        <g key={`y${v}`}>
          <line x1={PAD.l} x2={W - PAD.r} y1={yScale(v)} y2={yScale(v)} className="grid" />
          <text x={PAD.l - 6} y={yScale(v)} dy="0.32em" textAnchor="end">{yFmt(v)}</text>
        </g>
      ))}
      {xTicks.map((v) => (
        <text key={`x${v.value}`} x={xScale(v.value)} y={H - 8} textAnchor="middle">{v.label}</text>
      ))}
    </g>
  );
}

function Legend({ items }) {
  return (
    <ul className="legend" aria-hidden="true">
      {items.map((it) => (
        <li key={it.label}><span className="swatch" style={{ background: it.color }} />{it.label}</li>
      ))}
    </ul>
  );
}

function Worm({ innings, overs }) {
  const series = innings.map((inn) => {
    let total = 0;
    const pts = [{ over: 0, runs: 0, wickets: 0 }];
    for (const o of inn.overRuns) {
      total += o.runs;
      // the over in progress is drawn up to the balls bowled so far
      pts.push({ over: Math.min(o.over + 1, inn.legalBalls / 6), runs: total, wickets: o.wickets });
    }
    return { inn, pts };
  });
  const maxRuns = niceMax(Math.max(...innings.map((i) => i.runs), innings[0]?.target || 0), 20);
  const x = (v) => PAD.l + (v / overs) * IW;
  const y = (v) => PAD.t + IH - (v / maxRuns) * IH;
  const yTicks = [0, maxRuns / 2, maxRuns];
  const xTicks = Array.from({ length: overs / 2 + 1 }, (_, i) => ({ value: i * 2, label: i * 2 }));
  const desc = innings.map((i) => `${i.battingTeam} ${i.runs}/${i.wickets} in ${i.overs} overs`).join('; ');

  return (
    <figure className="chart">
      <figcaption><strong>Worm</strong> <span className="muted">runs by over</span></figcaption>
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`Worm chart. ${desc}.`}>
        <Axis xTicks={xTicks} yTicks={yTicks} xScale={x} yScale={y} />
        {series.map(({ inn, pts }) => (
          <g key={inn.innings}>
            <polyline
              fill="none"
              stroke={teamColor(inn.battingTeam)}
              strokeWidth="2.5"
              strokeLinejoin="round"
              points={pts.map((p) => `${x(p.over)},${y(p.runs)}`).join(' ')}
            />
            {pts.filter((p) => p.wickets > 0).map((p) => (
              <circle key={p.over} cx={x(p.over)} cy={y(p.runs)} r={3 + p.wickets} className="wkt-dot" stroke={teamColor(inn.battingTeam)} />
            ))}
          </g>
        ))}
      </svg>
      <Legend items={innings.map((i) => ({ label: `${teamShort(i.battingTeam)} (dots = wickets)`, color: teamColor(i.battingTeam) }))} />
    </figure>
  );
}

function Manhattan({ innings, overs }) {
  const maxRuns = niceMax(Math.max(6, ...innings.flatMap((i) => i.overRuns.map((o) => o.runs))), 6);
  const band = IW / overs;
  const n = innings.length;
  const bw = Math.max(3, (band - 4) / n);
  const y = (v) => PAD.t + IH - (v / maxRuns) * IH;
  const x = (over) => PAD.l + over * band + band / 2;
  const yTicks = [0, maxRuns / 2, maxRuns];
  const xTicks = Array.from({ length: overs }, (_, i) => ({ value: i, label: i + 1 }));
  const best = innings.map((i) => {
    const top = [...i.overRuns].sort((a, b) => b.runs - a.runs)[0];
    return top ? `${i.battingTeam}'s biggest over: ${top.runs} runs in over ${top.over + 1}` : '';
  }).filter(Boolean).join('; ');

  return (
    <figure className="chart">
      <figcaption><strong>Manhattan</strong> <span className="muted">runs per over</span></figcaption>
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`Manhattan chart. ${best || 'No overs completed yet'}.`}>
        <Axis xTicks={xTicks} yTicks={yTicks} xScale={x} yScale={y} />
        {innings.map((inn, k) => inn.overRuns.map((o) => {
          const bx = PAD.l + o.over * band + 2 + k * bw;
          return (
            <g key={`${inn.innings}-${o.over}`}>
              <rect x={bx} y={y(o.runs)} width={bw - 1} height={Math.max(0, y(0) - y(o.runs))} rx="1.5" fill={teamColor(inn.battingTeam)}>
                <title>{`${teamShort(inn.battingTeam)} over ${o.over + 1}: ${o.runs} runs${o.wickets ? `, ${o.wickets} wkt` : ''}`}</title>
              </rect>
              {o.wickets > 0 && <text x={bx + (bw - 1) / 2} y={y(o.runs) - 4} textAnchor="middle" className="wkt-label">{'W'.repeat(Math.min(o.wickets, 3))}</text>}
            </g>
          );
        }))}
      </svg>
      <Legend items={innings.map((i) => ({ label: teamShort(i.battingTeam), color: teamColor(i.battingTeam) }))} />
    </figure>
  );
}

function WinProb({ balls, overs }) {
  // fewer simulations per point for longer matches keeps the first render fast
  const sims = Math.round(4000 / overs);
  const series = useMemo(() => winProbSeries(balls, overs, { sims }), [balls, overs, sims]);
  if (!series) return null;
  const total = overs * 12;
  const x = (v) => PAD.l + (v / total) * IW;
  const y = (p) => PAD.t + IH - p * IH;
  const pts = series.points;
  const cA = teamColor(series.team);
  const cB = teamColor(series.other);
  const line = pts.map((p) => `${x(p.x)},${y(p.p)}`).join(' ');
  const area = `${x(pts[0].x)},${y(0.5)} ${line} ${x(pts[pts.length - 1].x)},${y(0.5)}`;
  const now = pts[pts.length - 1];
  const xTicks = [
    { value: 0, label: 'Inn 1' },
    { value: overs * 6, label: 'Inn 2' },
    { value: total, label: 'End' },
  ];
  const swing = pts.slice(1).reduce((acc, p, i) => {
    const d = Math.abs(p.p - pts[i].p);
    return d > acc.d ? { d, at: p.label } : acc;
  }, { d: 0, at: null });

  return (
    <figure className="chart">
      <figcaption>
        <strong>Win probability</strong>{' '}
        <span className="muted">{teamShort(series.team)} {Math.round(now.p * 100)}% · {teamShort(series.other)} {Math.round((1 - now.p) * 100)}%</span>
      </figcaption>
      <svg
        viewBox={`0 0 ${W} ${H}`}
        role="img"
        aria-label={`Win probability chart. ${series.team} now ${Math.round(now.p * 100)} percent.${swing.at ? ` Biggest swing ${Math.round(swing.d * 100)} points at ${swing.at}.` : ''}`}
      >
        <defs>
          <clipPath id="wp-top"><rect x={PAD.l} y={PAD.t} width={IW} height={IH / 2} /></clipPath>
          <clipPath id="wp-bottom"><rect x={PAD.l} y={y(0.5)} width={IW} height={IH / 2} /></clipPath>
        </defs>
        <Axis
          xTicks={xTicks}
          yTicks={[0, 0.5, 1]}
          xScale={x}
          yScale={y}
          yFmt={(v) => (v === 0.5 ? '50%' : v === 1 ? teamShort(series.team) : teamShort(series.other))}
        />
        <line x1={x(overs * 6)} x2={x(overs * 6)} y1={PAD.t} y2={PAD.t + IH} className="grid strong" />
        <polygon points={area} fill={cA} opacity="0.22" clipPath="url(#wp-top)" />
        <polygon points={area} fill={cB} opacity="0.22" clipPath="url(#wp-bottom)" />
        <polyline points={line} fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" />
        <circle cx={x(now.x)} cy={y(now.p)} r="4" fill={now.p >= 0.5 ? cA : cB} stroke="var(--surface)" strokeWidth="1.5" />
      </svg>
      <p className="chart-note small muted">
        Computed, not guessed: each point replays the rest of the match {sims} times with the same ball model the simulator uses.
      </p>
    </figure>
  );
}

export default function Charts({ scorecard, balls, overs }) {
  const innings = scorecard.innings;
  if (!innings.length) return <p className="empty">Charts appear once the first ball is bowled.</p>;
  return (
    <div className="charts">
      <WinProb balls={balls} overs={overs} />
      <Worm innings={innings} overs={overs} />
      <Manhattan innings={innings} overs={overs} />
    </div>
  );
}
