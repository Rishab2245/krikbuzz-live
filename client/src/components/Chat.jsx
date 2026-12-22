import { useEffect, useRef, useState } from 'react';
import { api } from '../api.js';

const time = (ts) => new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

export default function Chat({ matchId, messages, user, onNeedLogin }) {
  const [text, setText] = useState('');
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const listRef = useRef(null);
  const stick = useRef(true);

  useEffect(() => {
    const el = listRef.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [messages]);

  async function send(e) {
    e.preventDefault();
    if (!user) return onNeedLogin();
    const value = text.trim();
    if (!value) return;
    setBusy(true);
    setError(null);
    try {
      await api(`/api/matches/${matchId}/chat`, { method: 'POST', body: { text: value } });
      setText('');
      stick.current = true;
    } catch (err) {
      if (err.status === 422) setError(`Not posted: ${err.body?.reason || 'that message breaks the chat rules'}. Keep it about the cricket.`);
      else if (err.status === 429) setError('Easy there! Max 5 messages every 10 seconds.');
      else setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="panel chat">
      <h2 className="panel-title">Fan chat</h2>
      <ol
        className="chat-list"
        ref={listRef}
        aria-label="Chat messages"
        aria-live="polite"
        aria-relevant="additions"
        onScroll={(e) => {
          const el = e.currentTarget;
          stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
        }}
      >
        {messages.length === 0 && <li className="empty">Quiet in here. Say something about that last over!</li>}
        {messages.map((m) => (
          <li key={m.id} className={user && m.user.id === user.id ? 'mine' : undefined}>
            <span className="chat-name">{m.user.name}</span>
            <span className="chat-time">{time(m.ts)}</span>
            <p className="chat-text">{m.text}</p>
          </li>
        ))}
      </ol>
      <form className="chat-form" onSubmit={send}>
        <label htmlFor="chat-input" className="sr-only">Message</label>
        <input
          id="chat-input"
          value={text}
          maxLength={280}
          placeholder={user ? 'Cheer, groan, banter…' : 'Log in to chat'}
          onChange={(e) => setText(e.target.value)}
          onFocus={() => !user && onNeedLogin()}
          autoComplete="off"
        />
        <button className="btn btn-primary" type="submit" disabled={busy || (user && !text.trim())}>Send</button>
      </form>
      {error && <p className="form-error" role="alert">{error}</p>}
      {text.length > 240 && <p className="muted small">{280 - text.length} characters left</p>}
    </div>
  );
}
