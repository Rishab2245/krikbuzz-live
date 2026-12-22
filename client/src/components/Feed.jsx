import { BallChip } from './Scoreboard.jsx';

function SummaryCard({ s }) {
  return (
    <li className="summary-card">
      <p className="summary-kicker">End of innings {s.innings} · {s.battingTeam} {s.total} ({s.overs} ov)</p>
      <p>{s.summary}</p>
      <ol className="highlights">
        {s.highlights.map((h, i) => <li key={i}>{h}</li>)}
      </ol>
      <p className="source-tag">{s.source === 'ai' ? 'AI summary, checked against match data' : 'Summary from match data'}</p>
    </li>
  );
}

export default function Feed({ balls, summaries, loading }) {
  if (loading) {
    return (
      <ul className="feed" aria-busy="true">
        {[0, 1, 2, 3].map((i) => <li key={i} className="feed-item"><div className="skeleton skeleton-line" /></li>)}
      </ul>
    );
  }
  if (!balls.length) {
    return <p className="empty">No balls bowled yet in this game. Stay tuned, the feed updates on its own.</p>;
  }

  // newest first; drop innings summaries in after the innings' last ball
  const items = [];
  const reversed = [...balls].reverse();
  for (const b of reversed) {
    const s = summaries.find((x) => x.innings === b.innings && x.game === b.game);
    const isLastOfInnings = s && !balls.some((o) => o.innings === b.innings && o.seq > b.seq);
    if (isLastOfInnings) items.push(<SummaryCard key={`s${s.innings}`} s={s} />);
    if (b.legal && b.ball === 6) {
      // end of over marker
      items.push(
        <li key={`o${b.seq}`} className="over-end" aria-hidden="true">
          End of over {b.over + 1} · {b.battingTeam} {b.score.runs}/{b.score.wickets}
        </li>,
      );
    }
    items.push(
      <li key={b.seq} className={`feed-item${b.wicket ? ' is-wicket' : ''}${b.boundary ? ' is-boundary' : ''}`}>
        <div className="feed-ball">
          <span className="feed-label num">{b.label}</span>
          <BallChip ball={b} />
        </div>
        <div className="feed-body">
          <p className="feed-who">{b.bowler} to {b.batter}</p>
          {b.commentary ? (
            <p className="feed-comm">{b.commentary}</p>
          ) : (
            <p className="feed-comm pending" aria-label="Commentary loading">
              <span className="dots"><span /><span /><span /></span>
            </p>
          )}
        </div>
      </li>,
    );
  }
  return <ol className="feed" aria-label="Ball by ball, newest first">{items}</ol>;
}
