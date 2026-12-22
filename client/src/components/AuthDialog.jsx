import { useEffect, useRef, useState } from 'react';
import { api, session } from '../api.js';

export default function AuthDialog({ open, onClose, onAuthed }) {
  const ref = useRef(null);
  const [mode, setMode] = useState('login');
  const [form, setForm] = useState({ name: '', email: '', password: '' });
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close();
  }, [open]);

  async function submit(e) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const body = mode === 'signup' ? form : { email: form.email, password: form.password };
      const res = await api(`/api/auth/${mode}`, { method: 'POST', body });
      session.save(res);
      onAuthed(res.user);
      setForm({ name: '', email: '', password: '' });
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }));

  return (
    <dialog ref={ref} className="dialog" onClose={onClose} aria-labelledby="auth-title">
      <form onSubmit={submit} className="auth-form">
        <h2 id="auth-title">{mode === 'login' ? 'Log in' : 'Create your fan account'}</h2>
        <p className="muted small">Predict overs, climb the leaderboard and join the chat.</p>
        {mode === 'signup' && (
          <label className="field">
            <span>Display name</span>
            <input value={form.name} onChange={set('name')} required maxLength={50} autoComplete="nickname" />
          </label>
        )}
        <label className="field">
          <span>Email</span>
          <input type="email" value={form.email} onChange={set('email')} required autoComplete="email" />
        </label>
        <label className="field">
          <span>Password</span>
          <input type="password" value={form.password} onChange={set('password')} required minLength={mode === 'signup' ? 6 : 1} autoComplete={mode === 'login' ? 'current-password' : 'new-password'} />
        </label>
        {error && <p className="form-error" role="alert">{error}</p>}
        <div className="dialog-actions">
          <button type="button" className="btn btn-ghost" onClick={onClose}>Cancel</button>
          <button type="submit" className="btn btn-primary" disabled={busy}>{busy ? 'Please wait…' : mode === 'login' ? 'Log in' : 'Sign up'}</button>
        </div>
        <p className="small switch-mode">
          {mode === 'login' ? 'New here? ' : 'Already have an account? '}
          <button type="button" className="link" onClick={() => { setMode(mode === 'login' ? 'signup' : 'login'); setError(null); }}>
            {mode === 'login' ? 'Create an account' : 'Log in'}
          </button>
        </p>
      </form>
    </dialog>
  );
}
