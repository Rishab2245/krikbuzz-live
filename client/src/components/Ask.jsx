import { useEffect, useRef, useState } from 'react';
import { api } from '../api.js';

const SUGGESTIONS = ['Who is the top scorer?', 'Who has taken the most wickets?', 'How many do they need?', 'How many sixes so far?', "What's the run rate?"];

const Recognition = typeof window !== 'undefined' ? (window.SpeechRecognition || window.webkitSpeechRecognition) : null;

export default function Ask({ matchId }) {
  const [question, setQuestion] = useState('');
  const [history, setHistory] = useState([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [listening, setListening] = useState(false);
  const [speak, setSpeak] = useState(false);
  const recRef = useRef(null);

  useEffect(() => () => recRef.current?.abort?.(), []);

  async function ask(q) {
    const value = (q ?? question).trim();
    if (value.length < 2) return;
    setBusy(true);
    setError(null);
    try {
      const r = await api(`/api/matches/${matchId}/ask`, { method: 'POST', body: { question: value } });
      setHistory((h) => [{ q: value, ...r }, ...h].slice(0, 10));
      setQuestion('');
      if (speak && 'speechSynthesis' in window) {
        window.speechSynthesis.cancel();
        window.speechSynthesis.speak(new SpeechSynthesisUtterance(r.answer));
      }
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  function listen() {
    if (!Recognition) return;
    if (listening) {
      recRef.current?.stop();
      return;
    }
    const rec = new Recognition();
    rec.lang = 'en-IN';
    rec.interimResults = true;
    rec.maxAlternatives = 1;
    rec.onresult = (e) => {
      const text = Array.from(e.results).map((r) => r[0].transcript).join(' ');
      setQuestion(text);
      if (e.results[e.results.length - 1].isFinal) {
        setSpeak(true);
        ask(text);
      }
    };
    rec.onerror = (e) => setError(e.error === 'not-allowed' ? 'Microphone permission was denied.' : "Didn't catch that, try again.");
    rec.onend = () => setListening(false);
    recRef.current = rec;
    setListening(true);
    setError(null);
    rec.start();
  }

  return (
    <div className="panel ask">
      <h2 className="panel-title">Ask the match</h2>
      <p className="muted small">Answers come straight from this match&apos;s ball-by-ball data. If the data can&apos;t answer, it says so.</p>
      <form className="ask-form" onSubmit={(e) => { e.preventDefault(); ask(); }}>
        <label htmlFor="ask-input" className="sr-only">Your question</label>
        <input id="ask-input" value={question} maxLength={300} onChange={(e) => setQuestion(e.target.value)} placeholder="Who is the top scorer?" autoComplete="off" />
        {Recognition && (
          <button
            type="button"
            className={`btn btn-icon${listening ? ' recording' : ''}`}
            onClick={listen}
            aria-pressed={listening}
            aria-label={listening ? 'Stop listening' : 'Ask by voice'}
            title="Ask by voice"
          >
            <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path fill="currentColor" d="M12 15a3 3 0 0 0 3-3V6a3 3 0 1 0-6 0v6a3 3 0 0 0 3 3Zm5-3a1 1 0 1 1 2 0 7 7 0 0 1-6 6.92V21h2a1 1 0 1 1 0 2H9a1 1 0 1 1 0-2h2v-2.08A7 7 0 0 1 5 12a1 1 0 1 1 2 0 5 5 0 0 0 10 0Z" /></svg>
          </button>
        )}
        <button className="btn btn-primary" type="submit" disabled={busy || question.trim().length < 2}>{busy ? '…' : 'Ask'}</button>
      </form>
      <div className="suggestions" role="group" aria-label="Suggested questions">
        {SUGGESTIONS.map((s) => (
          <button key={s} type="button" className="suggestion" onClick={() => ask(s)} disabled={busy}>{s}</button>
        ))}
      </div>
      <label className="toggle small">
        <input type="checkbox" checked={speak} onChange={(e) => setSpeak(e.target.checked)} /> Read answers aloud
      </label>
      {error && <p className="form-error" role="alert">{error}</p>}
      <ol className="answers" aria-live="polite">
        {history.map((h, i) => (
          <li key={i} className={h.refused ? 'refused' : undefined}>
            <p className="q">{h.q}</p>
            <p className="a">{h.answer}</p>
            <p className="source-tag">
              {h.refused ? 'Outside the match data' : `From match data${h.asOfSeq ? ` as of ball #${h.asOfSeq}` : ''}`}
            </p>
          </li>
        ))}
      </ol>
    </div>
  );
}
