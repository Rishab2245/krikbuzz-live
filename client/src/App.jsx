import { useEffect, useRef, useState } from 'react';
import { useMatchFeed } from './useMatchFeed.js';
import { session } from './api.js';
import { enablePush, pushSupported } from './push.js';
import Scoreboard from './components/Scoreboard.jsx';
import Feed from './components/Feed.jsx';
import ScorecardView from './components/ScorecardView.jsx';
import Charts from './components/Charts.jsx';
import Predict from './components/Predict.jsx';
import Leaderboard from './components/Leaderboard.jsx';
import Chat from './components/Chat.jsx';
import Ask from './components/Ask.jsx';
import AuthDialog from './components/AuthDialog.jsx';
import AdminPanel from './components/AdminPanel.jsx';
import Tabs from './components/Tabs.jsx';

const MATCH_ID = new URLSearchParams(window.location.search).get('match') || 'demo';

function useMedia(query) {
  const [match, setMatch] = useState(() => window.matchMedia(query).matches);
  useEffect(() => {
    const m = window.matchMedia(query);
    const on = () => setMatch(m.matches);
    m.addEventListener('change', on);
    return () => m.removeEventListener('change', on);
  }, [query]);
  return match;
}

const CONN_LABEL = {
  connecting: 'Connecting',
  live: 'Live',
  reconnecting: 'Reconnecting',
  offline: 'Offline',
};

export default function App() {
  const feed = useMatchFeed(MATCH_ID);
  const [user, setUser] = useState(session.user);
  const [authOpen, setAuthOpen] = useState(false);
  const [toast, setToast] = useState(null);
  const [announce, setAnnounce] = useState('');
  const [burst, setBurst] = useState(null);
  const [pushState, setPushState] = useState(() => (typeof Notification !== 'undefined' && Notification.permission === 'granted' && localStorage.getItem('kb_push') ? 'on' : 'off'));
  const wide = useMedia('(min-width: 960px)');
  const [theme, setTheme] = useState(() => document.documentElement.dataset.theme || 'light');
  const toggleTheme = () => {
    const next = theme === 'dark' ? 'light' : 'dark';
    document.documentElement.dataset.theme = next;
    localStorage.setItem('kb_theme', next);
    setTheme(next);
  };
  const lastSeen = useRef(null);

  const loading = feed.status === 'loading';
  const overs = feed.match?.oversPerInnings ?? 10;
  const needLogin = () => setAuthOpen(true);

  // wicket / boundary announcements: a toast for everyone, a polite live region for screen readers
  useEffect(() => {
    const last = feed.balls[feed.balls.length - 1];
    if (!last || feed.replaying) return;
    if (lastSeen.current === null) { lastSeen.current = last.seq; return; }
    if (last.seq <= lastSeen.current) return;
    lastSeen.current = last.seq;
    const score = `${last.battingTeam} ${last.score.runs}/${last.score.wickets} after ${last.score.overs} overs`;
    if (last.wicket) setBurst({ kind: 'wicket', text: 'WICKET!', key: last.seq });
    else if (last.boundary === 6) setBurst({ kind: 'six', text: 'SIX!', key: last.seq });
    else if (last.boundary === 4) setBurst({ kind: 'four', text: 'FOUR!', key: last.seq });
    if (last.wicket) {
      setToast({ kind: 'wicket', text: `WICKET! ${last.wicket.playerOut} ${last.wicket.how}. ${score}` });
      setAnnounce(`Wicket. ${last.wicket.playerOut} is out, ${last.wicket.how}. ${score}.`);
    } else if (last.boundary) {
      setAnnounce(`${last.boundary === 6 ? 'Six' : 'Four'} by ${last.batter}. ${score}.`);
    } else if (last.legal && last.ball === 6) {
      setAnnounce(`End of over. ${score}.`);
    }
    if (last.result) setAnnounce(last.result);
  }, [feed.balls, feed.replaying]);

  useEffect(() => {
    if (!burst) return undefined;
    const t = setTimeout(() => setBurst(null), 1600);
    return () => clearTimeout(t);
  }, [burst]);

  useEffect(() => {
    if (!toast) return undefined;
    const t = setTimeout(() => setToast(null), 4500);
    return () => clearTimeout(t);
  }, [toast]);

  async function togglePush() {
    if (pushState === 'on') {
      localStorage.removeItem('kb_push');
      setPushState('off');
      return;
    }
    setPushState('pending');
    try {
      await enablePush(MATCH_ID);
      localStorage.setItem('kb_push', '1');
      setPushState('on');
      setToast({ kind: 'info', text: "Wicket alerts on. We'll notify you even when the app is closed." });
    } catch (err) {
      setPushState('off');
      setToast({ kind: 'info', text: err.message });
    }
  }

  const logout = () => { session.clear(); setUser(null); };

  const panels = {
    live: { label: 'Live', render: () => <Feed balls={feed.balls} summaries={feed.summaries} loading={loading} /> },
    card: { label: 'Scorecard', render: () => <ScorecardView scorecard={feed.scorecard} /> },
    charts: { label: 'Charts', render: () => <Charts scorecard={feed.scorecard} balls={feed.balls} overs={overs} /> },
    predict: {
      label: 'Predict',
      render: () => (
        <Predict
          matchId={MATCH_ID}
          window={feed.predictionWindow}
          oversPerInnings={overs}
          user={user}
          onNeedLogin={needLogin}
          overResultTick={feed.overResultTick}
          lastOverResult={feed.lastOverResult}
          balls={feed.balls}
        />
      ),
    },
    board: { label: 'Leaders', render: () => <Leaderboard rows={feed.leaderboard} user={user} /> },
    chat: { label: 'Chat', render: () => <Chat matchId={MATCH_ID} messages={feed.chat} user={user} onNeedLogin={needLogin} /> },
    ask: { label: 'Ask', render: () => <Ask matchId={MATCH_ID} /> },
  };

  if (feed.status === 'error') {
    return (
      <div className="fatal" role="alert">
        <h1>Krikbuzz Live</h1>
        <p>We couldn&apos;t load the match: {feed.error}</p>
        <button className="btn btn-primary" type="button" onClick={feed.retry}>Try again</button>
      </div>
    );
  }

  return (
    <>
      <a className="skip-link" href="#main">Skip to match</a>
      <header className="topbar">
        <div className="brand">
          <img className="brand-logo" src="/logo.png" alt="" width="40" height="40" />
          <span>Krikbuzz <em>Live</em></span>
        </div>
        <span className={`conn conn-${feed.conn}`} role="status" aria-label={`Connection: ${CONN_LABEL[feed.conn]}`}>
          <span className="conn-dot" aria-hidden="true" /><span className="conn-text">{CONN_LABEL[feed.conn]}</span>
        </span>
        <div className="topbar-actions">
          <button
            type="button"
            className="btn btn-icon"
            onClick={toggleTheme}
            aria-label={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
            title="Theme"
          >
            {theme === 'dark' ? (
              <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><circle cx="12" cy="12" r="4.5" fill="currentColor" /><g stroke="currentColor" strokeWidth="2" strokeLinecap="round"><path d="M12 2v2M12 20v2M2 12h2M20 12h2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" /></g></svg>
            ) : (
              <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path fill="currentColor" d="M20.5 14.6A8.5 8.5 0 0 1 9.4 3.5a8.5 8.5 0 1 0 11.1 11.1Z" /></svg>
            )}
          </button>
          {pushSupported() && (
            <button
              type="button"
              className={`btn btn-icon${pushState === 'on' ? ' active' : ''}`}
              onClick={togglePush}
              aria-pressed={pushState === 'on'}
              aria-label={pushState === 'on' ? 'Turn off wicket alerts' : 'Turn on wicket alerts'}
              title="Wicket alerts"
              disabled={pushState === 'pending'}
            >
              <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path fill="currentColor" d="M12 22a2.5 2.5 0 0 0 2.45-2h-4.9A2.5 2.5 0 0 0 12 22Zm7-6V11a7 7 0 0 0-5.5-6.84V3.5a1.5 1.5 0 0 0-3 0v.66A7 7 0 0 0 5 11v5l-1.7 1.7A1 1 0 0 0 4 19.4h16a1 1 0 0 0 .7-1.7Z" /></svg>
            </button>
          )}
          {user ? (
            <div className="user-chip">
              <span className="user-name" title={user.email}>{user.name}{user.role === 'admin' ? ' · admin' : ''}</span>
              <button type="button" className="btn btn-ghost btn-small" onClick={logout}>Log out</button>
            </div>
          ) : (
            <button type="button" className="btn btn-primary btn-small" onClick={needLogin}>Log in</button>
          )}
        </div>
      </header>

      {(feed.fromCache || feed.conn === 'offline') && (
        <p className="banner banner-offline" role="status">
          You&apos;re offline. Showing the last score we saved{feed.fromCache ? '' : ''}. It&apos;ll catch up automatically when you&apos;re back.
        </p>
      )}
      {feed.conn === 'reconnecting' && !feed.fromCache && (
        <p className="banner" role="status">Connection dropped. Reconnecting, you won&apos;t miss a ball.</p>
      )}
      {feed.replaying && <p className="banner" role="status">Catching up on balls you missed…</p>}

      <main id="main" className="layout">
        <div className="col-main">
          <h1 className="sr-only">{feed.match?.title || 'Live match'}</h1>
          <Scoreboard scorecard={feed.scorecard} match={feed.match} loading={loading} lastBall={feed.balls[feed.balls.length - 1]} overs={overs} burst={burst} onShared={(text) => setToast({ kind: 'info', text })} />
          {user?.role === 'admin' && <AdminPanel matchId={MATCH_ID} />}
          {wide ? (
            <Tabs id="main" tabs={['live', 'card', 'charts']} panels={panels} />
          ) : (
            <Tabs id="mobile" tabs={['live', 'card', 'charts', 'predict', 'board', 'chat', 'ask']} panels={panels} scrollable />
          )}
        </div>
        {wide && (
          <aside className="col-side" aria-label="Fan zone">
            <Tabs id="side" tabs={['predict', 'board', 'chat', 'ask']} panels={panels} />
          </aside>
        )}
      </main>

      <div className="sr-only" aria-live="polite" aria-atomic="true">{announce}</div>
      {toast && <div className={`toast toast-${toast.kind}`} role="status">{toast.text}</div>}

      <AuthDialog open={authOpen} onClose={() => setAuthOpen(false)} onAuthed={(u) => { setUser(u); setAuthOpen(false); }} />
    </>
  );
}
