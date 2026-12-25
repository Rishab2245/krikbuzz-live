import { useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../api.js';

const BUCKETS = [
  { id: '0-5', label: '0 – 5', hint: 'tight over' },
  { id: '6-10', label: '6 – 10', hint: 'par' },
  { id: '11+', label: '11+', hint: 'big over' },
];

/** Cricket numbers the balls of the 7th over 6.1-6.6, so say both. */
const overName = (o) => `over ${o + 1} (balls ${o}.1–${o}.6)`;

/** How a pending prediction is doing while its over is being bowled. */
function liveStatus(p, balls) {
  const inOver = balls.filter((b) => b.game === p.game && b.innings === p.innings && b.over === p.over);
  if (!inOver.length) return null;
  const runs = inOver.reduce((s, b) => s + b.total, 0);
  const legal = inOver.filter((b) => b.legal).length;
  let verdict;
  if (p.bucket === '11+') verdict = runs >= 11 ? 'Got it!' : `needs ${11 - runs} more`;
  else if (p.bucket === '6-10') verdict = runs > 10 ? 'gone past 10' : runs >= 6 ? 'in range, hold on' : `needs ${6 - runs} more, max 10`;
  else verdict = runs > 5 ? 'gone past 5' : 'in range, hold on';
  const good = verdict === 'Got it!' || verdict === 'in range, hold on';
  const dead = verdict.startsWith('gone past');
  return { runs, legal, verdict, tone: good ? 'good' : dead ? 'bad' : 'wait' };
}

function openOvers(w, oversPerInnings) {
  // every over that hasn't started yet: rest of this innings, plus the whole 2nd innings
  const out = [];
  for (const inn of w.innings === 1 ? [1, 2] : [2]) {
    for (let o = inn === w.innings ? w.openFrom : 0; o < oversPerInnings; o += 1) out.push([inn, o]);
  }
  return out;
}

export default function Predict({ matchId, window: w, oversPerInnings, user, onNeedLogin, overResultTick, lastOverResult, balls = [] }) {
  const overOptions = useMemo(() => openOvers(w, oversPerInnings), [w, oversPerInnings]);
  const [choice, setChoice] = useState(() => overOptions[0] || [1, 0]);
  const [bucket, setBucket] = useState(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState(null);
  const [mine, setMine] = useState([]);
  const [innings, over] = choice;

  // follow the window: if the selected over has started, jump to the next open one. A new game always
  // starts again from its first over, or the last over of the old game would look open and stay selected.
  const gameRef = useRef(w.game);
  const stillOpen = overOptions.some(([i, o]) => i === innings && o === over);
  useEffect(() => {
    const newGame = gameRef.current !== w.game;
    gameRef.current = w.game;
    if ((newGame || !stillOpen) && overOptions.length) {
      setChoice(overOptions[0]);
      setBucket(null);
      setMsg(null); // the confirmation was about an over that has now started
    }
  }, [stillOpen, overOptions, w.game]);

  useEffect(() => {
    if (!user) { setMine([]); return; }
    api(`/api/matches/${matchId}/predictions/me`).then((r) => setMine(r.predictions)).catch(() => {});
  }, [user, matchId, overResultTick]);

  const alreadyIn = mine.find((p) => p.game === w.game && p.innings === innings && p.over === over);

  // the user's prediction for the over being bowled right now, with its running total
  const last = balls[balls.length - 1];
  const livePick = useMemo(() => {
    if (!last) return null;
    const p = mine.find((x) => x.game === last.game && x.innings === last.innings && x.over === last.over);
    if (!p) return null;
    const live = liveStatus(p, balls);
    const overDone = last.legal && last.score.legalBalls % 6 === 0;
    return live && !overDone ? { p, live } : null;
  }, [mine, balls, last]);

  async function submit(e) {
    e.preventDefault();
    if (!user) return onNeedLogin();
    if (!bucket) return setMsg({ kind: 'error', text: 'Pick a runs range first.' });
    setBusy(true);
    setMsg(null);
    try {
      await api(`/api/matches/${matchId}/predictions`, { method: 'POST', body: { innings, over, bucket } });
      setMsg({ kind: 'ok', text: `Locked in: ${bucket} runs in ${overName(over)}.` });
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
      <p className="muted small">
        Guess the runs in an over before it starts. 10 points for the right range, 3 for the one next to it.
        Locks on the over&apos;s first ball. Decided the moment the over reaches 11 runs, otherwise after its last ball.
      </p>

      {livePick && (
        <div className={`live-pick tone-${livePick.live.tone}`} role="status" aria-live="polite">
          <p className="live-pick-head">
            <span className="mc-live"><span className="conn-dot" aria-hidden="true" /> Your over is live</span>
            <span>Inn {livePick.p.innings} · {overName(livePick.p.over)}</span>
          </p>
          <p className="live-pick-body">
            You picked <strong>{livePick.p.bucket}</strong>: <strong className="num">{livePick.live.runs}</strong> run{livePick.live.runs === 1 ? '' : 's'} off {livePick.live.legal}/6 balls · {livePick.live.verdict}
          </p>
          <div className="live-pick-bar" aria-hidden="true">
            <span style={{ width: `${Math.min(100, (livePick.live.runs / 15) * 100)}%` }} />
            <i style={{ left: `${(5.5 / 15) * 100}%` }} /><i style={{ left: `${(10.5 / 15) * 100}%` }} />
          </div>
        </div>
      )}

      {lastOverResult && lastOverResult.game === last?.game && (
        <p className="over-result" role="status">
          {lastOverResult.early
            ? <>Over {lastOverResult.over + 1} (balls {lastOverResult.over}.1–{lastOverResult.over}.6, still in progress) has already reached <strong>{lastOverResult.runs}</strong> runs: it can only end 11+, so predictions are decided.</>
            : <>Just finished: over {lastOverResult.over + 1} (balls {lastOverResult.over}.1–{lastOverResult.over}.6) went for <strong>{lastOverResult.runs}</strong> runs ({lastOverResult.bucket}).</>}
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
                    Innings {inn}, {overName(o)}{o === w.nextOver && inn === w.innings ? ' · next' : ''}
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

      {user && mine.some((p) => !last || p.game === last.game) && (
        <>
          <h3 className="sub-title">Your predictions</h3>
          <ul className="my-preds">
            {mine.filter((p) => !last || p.game === last.game).slice(0, 8).map((p) => {
              const live = p.status === 'open' ? liveStatus(p, balls) : null;
              return (
                <li key={`${p.game}-${p.innings}-${p.over}`}>
                  <span>Inn {p.innings} · Ov {p.over + 1} <span className="muted small">({p.over}.1–{p.over}.6)</span></span>
                  <span className="num">{p.bucket}</span>
                  <span className={`pill pill-${live ? 'live' : p.status}`}>
                    {p.status === 'void' ? 'void'
                      : p.status === 'scored' ? `${p.points} pts · ${p.actualRuns} runs`
                        : live ? `live · ${live.runs} off ${live.legal}`
                          : 'waiting for the over'}
                  </span>
                </li>
              );
            })}
          </ul>
        </>
      )}
    </div>
  );
}
