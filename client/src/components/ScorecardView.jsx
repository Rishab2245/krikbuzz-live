import { teamColor } from '../teams.js';

function Partnerships({ inn }) {
  if (!inn.partnerships?.length) return null;
  const max = Math.max(...inn.partnerships.map((p) => p.runs), 1);
  return (
    <div className="partnerships">
      <h4 className="sub-title">Partnerships</h4>
      <ol>
        {inn.partnerships.map((p) => (
          <li key={p.wicket}>
            <span className="pship-who">
              <span className="pship-wkt num">{p.wicket}</span>
              {p.batters.join(' & ')}{p.unbroken ? <span className="tag">unbroken</span> : null}
            </span>
            <span className="pship-bar" aria-hidden="true">
              <span style={{ width: `${(p.runs / max) * 100}%`, background: teamColor(inn.battingTeam) }} />
            </span>
            <span className="num pship-runs">{p.runs} <span className="muted">({p.balls})</span></span>
          </li>
        ))}
      </ol>
    </div>
  );
}

export default function ScorecardView({ scorecard }) {
  if (!scorecard.innings.length) return <p className="empty">The scorecard fills in once the first ball is bowled.</p>;
  return (
    <div className="scorecard">
      {[...scorecard.innings].reverse().map((inn) => (
        <section key={inn.innings} className="card-innings" aria-label={`Innings ${inn.innings}, ${inn.battingTeam}`}>
          <header className="card-head">
            <h3>{inn.battingTeam}</h3>
            <p className="num"><strong>{inn.runs}/{inn.wickets}</strong> ({inn.overs} ov, RR {inn.runRate.toFixed(2)})</p>
          </header>
          <div className="table-wrap">
            <table>
              <caption className="sr-only">Batting, {inn.battingTeam}</caption>
              <thead>
                <tr><th scope="col">Batter</th><th scope="col">R</th><th scope="col">B</th><th scope="col">4s</th><th scope="col">6s</th><th scope="col">SR</th></tr>
              </thead>
              <tbody>
                {inn.batters.map((b) => (
                  <tr key={b.name}>
                    <th scope="row">
                      {b.name}
                      <span className="dismissal">{b.dismissal}</span>
                    </th>
                    <td className="num strong">{b.runs}</td>
                    <td className="num">{b.balls}</td>
                    <td className="num">{b.fours}</td>
                    <td className="num">{b.sixes}</td>
                    <td className="num">{b.strikeRate.toFixed(1)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="extras small">
            Extras {inn.extras.total} (wd {inn.extras.wd}, nb {inn.extras.nb}, lb {inn.extras.lb}, b {inn.extras.b})
          </p>
          <div className="table-wrap">
            <table>
              <caption className="sr-only">Bowling, {inn.bowlingTeam}</caption>
              <thead>
                <tr><th scope="col">Bowler</th><th scope="col">O</th><th scope="col">R</th><th scope="col">W</th><th scope="col">Econ</th></tr>
              </thead>
              <tbody>
                {inn.bowlers.map((b) => (
                  <tr key={b.name}>
                    <th scope="row">{b.name}</th>
                    <td className="num">{b.overs}</td>
                    <td className="num">{b.runs}</td>
                    <td className="num strong">{b.wickets}</td>
                    <td className="num">{b.economy.toFixed(2)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {inn.fallOfWickets.length > 0 && (
            <p className="fow small">
              <strong>Fall of wickets: </strong>
              {inn.fallOfWickets.map((f) => `${f.runs}-${f.wicket} (${f.player}, ${f.overs})`).join(', ')}
            </p>
          )}
          <Partnerships inn={inn} />
        </section>
      ))}
    </div>
  );
}
