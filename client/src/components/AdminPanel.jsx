import { useState } from 'react';
import { api } from '../api.js';

const ACTIONS = [
  { label: 'Next ball now', body: { action: 'step' } },
  { label: 'Force a SIX', body: { action: 'inject', outcome: { kind: 'run', runs: 6 } } },
  { label: 'Force a wicket', body: { action: 'inject', outcome: { kind: 'wicket', how: 'caught' } } },
  { label: 'Pause', body: { action: 'pause' } },
  { label: 'Resume', body: { action: 'resume' } },
  { label: 'Fast (0.8s)', body: { action: 'speed', intervalMs: 800 } },
  { label: 'Normal (2.5s)', body: { action: 'speed', intervalMs: 2500 } },
  { label: 'New game', body: { action: 'new_game' }, danger: true },
];

export default function AdminPanel({ matchId }) {
  const [status, setStatus] = useState(null);
  const [error, setError] = useState(null);

  async function run(body) {
    setError(null);
    try {
      const r = await api(`/api/matches/${matchId}/simulate`, { method: 'POST', body });
      setStatus(r.status);
    } catch (err) {
      setError(err.message);
    }
  }

  return (
    <details className="admin">
      <summary>Admin: simulator controls</summary>
      <div className="admin-actions">
        {ACTIONS.map((a) => (
          <button key={a.label} type="button" className={`btn btn-small${a.danger ? ' btn-danger' : ''}`} onClick={() => run(a.body)}>{a.label}</button>
        ))}
      </div>
      {status && (
        <p className="small muted">
          {status.paused ? 'Paused' : 'Running'} · {status.intervalMs}ms/ball · seq {status.seq} · game {status.game}
        </p>
      )}
      {error && <p className="form-error" role="alert">{error}</p>}
    </details>
  );
}
