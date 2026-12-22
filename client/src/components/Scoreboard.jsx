import { ballChip } from '@cricket/scorecard.js';

function chipClass(chip) {
  if (chip === 'W') return 'chip chip-w';
  if (chip === '4' || chip === '6' || /^[46]nb$/.test(chip)) return 'chip chip-b';
  if (/wd|nb|lb|b/.test(chip)) return 'chip chip-x';
  if (chip === '0') return 'chip chip-dot';
  return 'chip';
}

export function BallChip({ ball, chip }) {
  const c = chip ?? ballChip(ball);
  const label = c === '0' ? 'dot ball' : c === 'W' ? 'wicket' : c;
  return <span className={chipClass(c)} aria-label={label}>{c === '0' ? '•' : c}</span>;
}

export default function Scoreboard({ scorecard, match, loading }) {
  if (loading) {
    return (
      <section className="scoreboard" aria-busy="true" aria-label="Scoreboard loading">
        <div className="skeleton skeleton-title" />
        <div className="skeleton skeleton-score" />
        <div className="skeleton skeleton-line" />
      </section>
    );
  }
  const inns = scorecard.innings;
  const cur = inns[inns.length - 1];
  const c = scorecard.current;

  if (!cur) {
    return (
      <section className="scoreboard" aria-label="Scoreboard">
        <p className="sb-teams">{match?.title}</p>
        <p className="sb-waiting">Toss done, players walking out. First ball any second now.</p>
      </section>
    );
  }

  const first = inns.length > 1 ? inns[0] : null;
  const batters = (c?.batters || []).map((name) => cur.batters.find((b) => b.name === name)).filter(Boolean);
  const bowler = cur.bowlers.find((b) => b.name === c?.bowler);

  return (
    <section className="scoreboard" aria-label="Scoreboard">
      <div className="sb-top">
        <p className="sb-teams">{cur.battingTeam} <span className="muted">v {cur.bowlingTeam}</span></p>
        <span className="sb-innings">Inn {cur.innings}</span>
      </div>
      <p className="sb-score">
        <span className="sb-runs">{cur.runs}/{cur.wickets}</span>
        <span className="sb-overs">({cur.overs} ov)</span>
      </p>
      <dl className="sb-stats">
        <div><dt>CRR</dt><dd>{cur.runRate.toFixed(2)}</dd></div>
        {first && <div><dt>{first.battingTeam.split(' ')[1] || first.battingTeam}</dt><dd>{first.runs}/{first.wickets}</dd></div>}
        {c?.target && !scorecard.result && (
          <>
            <div><dt>Target</dt><dd>{c.target}</dd></div>
            <div><dt>RRR</dt><dd>{c.requiredRunRate != null ? c.requiredRunRate.toFixed(2) : '-'}</dd></div>
          </>
        )}
      </dl>
      {scorecard.result ? (
        <p className="sb-result" role="status">{scorecard.result}. Next game starts in a moment.</p>
      ) : c?.target ? (
        <p className="sb-need">{cur.battingTeam} need <strong>{c.runsNeeded}</strong> from <strong>{c.ballsLeft}</strong> balls</p>
      ) : null}

      {!scorecard.result && (
        <div className="sb-players">
          <ul className="sb-batters" aria-label="Batters at the crease">
            {batters.map((b, i) => (
              <li key={b.name}>
                <span>{b.name}{i === 0 ? <span className="striker" aria-label="on strike">*</span> : null}</span>
                <span className="num">{b.runs} <span className="muted">({b.balls})</span></span>
              </li>
            ))}
          </ul>
          {bowler && (
            <p className="sb-bowler">
              <span>{bowler.name}</span>
              <span className="num">{bowler.wickets}-{bowler.runs} <span className="muted">({bowler.overs})</span></span>
            </p>
          )}
        </div>
      )}

      {c?.thisOver?.length > 0 && (
        <div className="sb-over" aria-label="This over">
          <span className="muted small">This over</span>
          <div className="chips">{c.thisOver.map((chip, i) => <BallChip key={i} chip={chip} />)}</div>
        </div>
      )}
    </section>
  );
}
