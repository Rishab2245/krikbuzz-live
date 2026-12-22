import { useCallback, useEffect, useMemo, useReducer, useRef } from 'react';
import { computeScorecard } from '@cricket/scorecard.js';
import { api, wsUrl } from './api.js';

const SNAPSHOT_KEY = (id) => `kb_snapshot_${id}`;

const initial = {
  status: 'loading', // loading | ready | error
  error: null,
  conn: 'connecting', // connecting | live | reconnecting | offline
  fromCache: false,
  match: null,
  game: null,
  balls: [],
  chat: [],
  leaderboard: [],
  summaries: [],
  lastOverResult: null,
  overResultTick: 0,
  replaying: false,
};

function reducer(state, action) {
  switch (action.type) {
    case 'loaded':
      return { ...state, status: 'ready', error: null, fromCache: Boolean(action.fromCache), ...action.data };
    case 'error':
      return { ...state, status: state.match ? 'ready' : 'error', error: action.error };
    case 'conn':
      return { ...state, conn: action.conn };
    case 'replaying':
      return { ...state, replaying: action.value };
    case 'ball': {
      const b = action.ball;
      if (state.game !== null && b.game < state.game) return state;
      if (state.game === null || b.game > state.game) {
        // a new game started (the demo loops forever)
        return { ...state, game: b.game, balls: [b], summaries: state.summaries.filter((s) => s.game >= b.game), fromCache: false };
      }
      const last = state.balls[state.balls.length - 1];
      if (last && b.seq <= last.seq) return state;
      return { ...state, balls: [...state.balls, b], fromCache: false };
    }
    case 'commentary': {
      const idx = state.balls.findIndex((b) => b.seq === action.seq);
      if (idx === -1) return state;
      const balls = state.balls.slice();
      balls[idx] = { ...balls[idx], commentary: action.text, commentarySource: action.source };
      return { ...state, balls };
    }
    case 'chat':
      if (state.chat.some((m) => m.id === action.message.id)) return state;
      return { ...state, chat: [...state.chat.slice(-149), action.message] };
    case 'leaderboard':
      return { ...state, leaderboard: action.top };
    case 'over_result':
      return { ...state, lastOverResult: action.result, overResultTick: state.overResultTick + 1 };
    case 'summary':
      if (state.summaries.some((s) => s.game === action.summary.game && s.innings === action.summary.innings)) return state;
      return { ...state, summaries: [...state.summaries, action.summary] };
    default:
      return state;
  }
}

/** Which overs fans can still predict (mirrors the server's rule). */
export function predictionWindow(balls, oversPerInnings, game) {
  const last = balls[balls.length - 1];
  if (!last) return { game: game ?? 1, innings: 1, openFrom: 0, nextOver: 0, ballsUntilLock: null };
  if (last.result) return { game: last.game + 1, innings: 1, openFrom: 0, nextOver: 0, ballsUntilLock: null };
  const legal = last.score.legalBalls;
  const inningsDone = last.score.wickets >= 10 || legal >= oversPerInnings * 6;
  if (inningsDone && last.innings === 1) return { game: last.game, innings: 2, openFrom: 0, nextOver: 0, ballsUntilLock: null };
  const overJustEnded = legal % 6 === 0 && last.legal;
  const openFrom = overJustEnded ? legal / 6 : last.over + 1;
  return {
    game: last.game,
    innings: last.innings,
    openFrom,
    nextOver: openFrom < oversPerInnings ? openFrom : null,
    ballsUntilLock: overJustEnded ? 0 : 6 - (legal % 6),
  };
}

export function useMatchFeed(matchId) {
  const [state, dispatch] = useReducer(reducer, initial);
  const lastSeq = useRef(null);
  const wsRef = useRef(null);
  const retry = useRef({ attempt: 0, timer: null });
  const stopped = useRef(false);

  useEffect(() => {
    const last = state.balls[state.balls.length - 1];
    if (last) lastSeq.current = Math.max(lastSeq.current ?? 0, last.seq);
  }, [state.balls]);

  // keep a small snapshot so the scorecard opens offline (PWA bonus)
  useEffect(() => {
    if (state.status !== 'ready' || state.fromCache || !state.match) return;
    const t = setTimeout(() => {
      try {
        localStorage.setItem(SNAPSHOT_KEY(matchId), JSON.stringify({
          match: state.match, game: state.game, balls: state.balls, summaries: state.summaries, leaderboard: state.leaderboard, savedAt: Date.now(),
        }));
      } catch { /* storage full: ignore */ }
    }, 500);
    return () => clearTimeout(t);
  }, [state.balls, state.status, state.fromCache, state.match, state.game, state.summaries, state.leaderboard, matchId]);

  const load = useCallback(async () => {
    try {
      const info = await api(`/api/matches/${matchId}`);
      const since = info.gameStartSeq ? info.gameStartSeq - 1 : info.latestSeq;
      const [ballsRes, chatRes, lbRes, sumRes] = await Promise.all([
        api(`/api/matches/${matchId}/balls?since=${since}`),
        api(`/api/matches/${matchId}/chat`).catch(() => ({ messages: [] })),
        api(`/api/matches/${matchId}/leaderboard`).catch(() => ({ leaderboard: [] })),
        api(`/api/matches/${matchId}/summaries?game=${info.game}`).catch(() => ({ summaries: [] })),
      ]);
      const balls = ballsRes.balls.filter((b) => b.game === info.game);
      lastSeq.current = ballsRes.balls.length ? ballsRes.balls[ballsRes.balls.length - 1].seq : info.latestSeq;
      dispatch({
        type: 'loaded',
        data: { match: info.match, game: info.game, balls, chat: chatRes.messages, leaderboard: lbRes.leaderboard, summaries: sumRes.summaries },
      });
      return true;
    } catch (err) {
      const cached = localStorage.getItem(SNAPSHOT_KEY(matchId));
      if (cached) {
        const snap = JSON.parse(cached);
        lastSeq.current = snap.balls.length ? snap.balls[snap.balls.length - 1].seq : null;
        dispatch({ type: 'loaded', fromCache: true, data: { ...snap, chat: [] } });
        dispatch({ type: 'error', error: err.message });
        return true;
      }
      dispatch({ type: 'error', error: err.message });
      return false;
    }
  }, [matchId]);

  const connect = useCallback(() => {
    if (stopped.current) return;
    clearTimeout(retry.current.timer);
    if (wsRef.current && wsRef.current.readyState <= 1) return; // already open or opening
    if (!navigator.onLine) {
      dispatch({ type: 'conn', conn: 'offline' });
      return;
    }
    const ws = new WebSocket(wsUrl(matchId, lastSeq.current));
    wsRef.current = ws;
    dispatch({ type: 'conn', conn: retry.current.attempt ? 'reconnecting' : 'connecting' });

    ws.onmessage = (e) => {
      let msg;
      try { msg = JSON.parse(e.data); } catch { return; }
      switch (msg.type) {
        case 'hello':
          retry.current.attempt = 0;
          dispatch({ type: 'conn', conn: 'live' });
          if (lastSeq.current != null && msg.latestSeq > lastSeq.current) dispatch({ type: 'replaying', value: true });
          break;
        case 'replay_done':
          dispatch({ type: 'replaying', value: false });
          break;
        case 'ball':
          lastSeq.current = Math.max(lastSeq.current ?? 0, msg.seq);
          dispatch({ type: 'ball', ball: msg });
          break;
        case 'commentary':
          dispatch({ type: 'commentary', seq: msg.seq, text: msg.text, source: msg.source });
          break;
        case 'chat':
          dispatch({ type: 'chat', message: msg });
          break;
        case 'leaderboard':
          dispatch({ type: 'leaderboard', top: msg.top });
          break;
        case 'over_result':
          dispatch({ type: 'over_result', result: msg });
          break;
        case 'summary':
          dispatch({ type: 'summary', summary: msg });
          break;
        default:
          break;
      }
    };
    ws.onclose = () => {
      if (stopped.current || wsRef.current !== ws) return;
      const attempt = (retry.current.attempt += 1);
      const delay = Math.min(8000, 400 * 2 ** (attempt - 1)) * (0.7 + Math.random() * 0.6);
      dispatch({ type: 'conn', conn: navigator.onLine ? 'reconnecting' : 'offline' });
      retry.current.timer = setTimeout(connect, delay);
    };
  }, [matchId]);

  useEffect(() => {
    stopped.current = false;
    let cancelled = false;
    load().then(() => { if (!cancelled) connect(); });
    const online = () => { retry.current.attempt = 1; connect(); };
    const offline = () => dispatch({ type: 'conn', conn: 'offline' });
    window.addEventListener('online', online);
    window.addEventListener('offline', offline);
    return () => {
      cancelled = true;
      stopped.current = true;
      clearTimeout(retry.current.timer);
      window.removeEventListener('online', online);
      window.removeEventListener('offline', offline);
      wsRef.current?.close();
    };
  }, [load, connect]);

  const overs = state.match?.oversPerInnings ?? 10;
  const scorecard = useMemo(() => computeScorecard(state.balls, overs), [state.balls, overs]);
  const window_ = useMemo(() => predictionWindow(state.balls, overs, state.game), [state.balls, overs, state.game]);

  const retryLoad = useCallback(async () => {
    if (await load()) connect();
  }, [load, connect]);

  return { ...state, scorecard, predictionWindow: window_, retry: retryLoad };
}
