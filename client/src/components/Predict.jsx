import { useEffect, useMemo, useState } from 'react';
import { api } from '../api.js';

const BUCKETS = [
  { id: '0-5', label: '0 – 5', hint: 'tight over' },
  { id: '6-10', label: '6 – 10', hint: 'par' },
  { id: '11+', label: '11+', hint: 'big over' },
];

function openOvers(w, oversPerInnings) {
  // every over that hasn't started yet: rest of this innings, plus the whole 2nd innings
  const out = [];
  for (const inn of w.innings === 1 ? [1, 2] : [2]) {
    for (let o = inn === w.innings ? w.openFrom : 0; o < oversPerInnings; o += 1) out.push([inn, o]);
  }
  return out;
}

export default function Predict({ matchId, window: w, oversPerInnings, user, onNeedLogin, overResultTick, lastOverResult }) {
  const overOptions = useMemo(() => openOvers(w, oversPerInnings), [w, oversPerInnings]);
  const [choice, setChoice] = useState(() => overOptions[0] || [1, 0]);
  const [bucket, setBucket] = useState(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState(null);
  const [mine, setMine] = useState([]);
  const [innings, over] = choice;

  // follow the window: if the selected over has started, jump to the next open one
  const stillOpen = overOptions.some(([i, o]) => i === innings && o === over);
  useEffect(() => {
    if (!stillOpen && overOptions.length) {
      setChoice(overOptions[0]);
      setBucket(null);
    }
  }, [stillOpen, overOptions]);

  useEffect(() => {
    if (!user) { setMine([]); return; }
    api(`/api/matches/${matchId}/predictions/me`).then((r) => setMine(r.predictions)).catch(() => {});
  }, [user, matchId, overResultTick]);

  const alreadyIn = mine.find((p) => p.game === w.game && p.innings === innings && p.over === over);

  async function submit(e) {
    e.preventDefault();
    if (!user) return onNeedLogin();
    if (!bucket) return setMsg({ kind: 'error', text: 'Pick a runs range first.' });
    setBusy(true);
    setMsg(null);
    try {
      await api(`/api/matches/${matchId}/predictions`, { method: 'POST', body: { innings, over, bucket } });
      setMsg({ kind: 'ok', text: `Locked in: ${bucket} runs in over ${over + 1}.` });
      const r = await api(`/api/matches/${matchId}/predictions/me`);
      setMine(r.predictions);
      setBucket(null);
    } catch (err) {
      setMsg({ kind: 'error', text: err.message });
    } finally {
      setBusy(false);
    }
  }


  return (
    <div className="panel predict">
      <h2 className="panel-title">Predict the over</h2>
      <p className="muted small">Guess the runs in an over before it starts. 10 points for the right range, 3 for the one next to it. Locks on the first ball.</p>

      {lastOverResult && (
        <p className="over-result" role="status">
          Over {lastOverResult.over + 1} went for <strong>{lastOverResult.runs}</strong> ({lastOverResult.bucket}).
        </p>
      )}

      {overOptions.length === 0 ? (
        <p className="empty">No overs left to predict in this innings. The next innings opens in a moment.</p>
      ) : (
        <form onSubmit={submit} className="predict-form">
          <div className="row">
            <label className="field">
              <span>Over</span>
              <select value={`${innings}:${over}`} onChange={(e) => { setChoice(e.target.value.split(':').map(Number)); setMsg(null); }}>
                {overOptions.map(([inn, o]) => (
                  <option key={`${inn}:${o}`} value={`${inn}:${o}`}>
                    Innings {inn}, over {o + 1}{o === w.nextOver && inn === w.innings ? ' (next)' : ''}
                  </option>
                ))}
              </select>
            </label>
            {w.ballsUntilLock > 0 && innings === w.innings && over === w.nextOver && (
              <p className="lock-hint" aria-live="polite">Locks in {w.ballsUntilLock} ball{w.ballsUntilLock === 1 ? '' : 's'}</p>
            )}
          </div>

          <fieldset className="buckets" disabled={busy || Boolean(alreadyIn)}>
            <legend className="sr-only">Runs in the over</legend>
            {BUCKETS.map((b) => (
              <label key={b.id} className={`bucket${bucket === b.id || alreadyIn?.bucket === b.id ? ' selected' : ''}`}>
                <input type="radio" name="bucket" value={b.id} checked={bucket === b.id} onChange={() => setBucket(b.id)} />
                <span className="bucket-label num">{b.label}</span>
                <span className="bucket-hint">{b.hint}</span>
              </label>
            ))}
          </fieldset>

          {alreadyIn ? (
            <p className="muted small">You picked {alreadyIn.bucket} for this over. One prediction per over.</p>
          ) : (
            <button className="btn btn-primary" type="submit" disabled={busy || !stillOpen}>
              {user ? (busy ? 'Saving…' : 'Lock prediction') : 'Log in to predict'}
            </button>
          )}
          {msg && <p className={msg.kind === 'error' ? 'form-error' : 'form-ok'} role={msg.kind === 'error' ? 'alert' : 'status'}>{msg.text}</p>}
        </form>
      )}

      {user && mine.length > 0 && (
        <>
          <h3 className="sub-title">Your predictions</h3>
          <ul className="my-preds">
            {mine.slice(0, 8).map((p) => (
              <li key={`${p.game}-${p.innings}-${p.over}`}>
                <span>Inn {p.innings} · Ov {p.over + 1}</span>
                <span className="num">{p.bucket}</span>
                <span className={`pill pill-${p.status}`}>
                  {p.status === 'open' ? 'pending' : p.status === 'void' ? 'void' : `${p.points} pts · ${p.actualRuns} runs`}
                </span>
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}
