import { useState } from 'react';
import { BallChip } from './Scoreboard.jsx';

const FILTERS = [
  { id: 'all', label: 'All' },
  { id: 'key', label: 'Wickets & boundaries' },
  { id: 'overs', label: 'Overs' },
];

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
  const [filter, setFilter] = useState('all');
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
  const overRuns = new Map();
  for (const b of balls) {
    const k = `${b.innings}-${b.over}`;
    overRuns.set(k, (overRuns.get(k) || 0) + b.total);
  }
  for (const b of reversed) {
    const s = summaries.find((x) => x.innings === b.innings && x.game === b.game);
    const isLastOfInnings = s && !balls.some((o) => o.innings === b.innings && o.seq > b.seq);
    if (isLastOfInnings) items.push(<SummaryCard key={`s${s.innings}`} s={s} />);
    if (b.legal && b.ball === 6) {
      // end of over marker
      const runs = overRuns.get(`${b.innings}-${b.over}`);
      items.push(
        <li key={`o${b.seq}`} className={`over-end${filter === 'overs' ? ' over-card' : ''}`} aria-hidden={filter === 'overs' ? undefined : 'true'}>
          End of over {b.over + 1} · {runs} run{runs === 1 ? '' : 's'} · {b.battingTeam} {b.score.runs}/{b.score.wickets}
        </li>,
      );
    }
    if (filter === 'overs' || (filter === 'key' && !b.wicket && !b.boundary)) continue;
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
            <p className="feed-comm pending">
              <span className="sr-only">Commentary loading</span>
              <span className="dots" aria-hidden="true"><span /><span /><span /></span>
            </p>
          )}
        </div>
      </li>,
    );
  }
  return (
    <div className="feed-wrap">
      <div className="filters" role="group" aria-label="Filter commentary">
        {FILTERS.map((f) => (
          <button key={f.id} type="button" className="filter" aria-pressed={filter === f.id} onClick={() => setFilter(f.id)}>
            {f.label}
          </button>
        ))}
      </div>
      {items.length ? (
        <ol className="feed" aria-label={`Ball by ball, newest first${filter === 'all' ? '' : `, filtered: ${FILTERS.find((f) => f.id === filter).label}`}`}>{items}</ol>
      ) : (
        <p className="empty">Nothing here yet in this game.</p>
      )}
    </div>
  );
}
