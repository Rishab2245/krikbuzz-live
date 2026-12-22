import { WebSocketServer } from 'ws';

const CACHE_SIZE = 600; // recent balls kept in memory per match for cheap reconnect replay
const MAX_BUFFERED_BYTES = 1_000_000; // slow consumer: drop it, it will reconnect and replay

/**
 * WebSocket hub: /ws?matchId=<id>&since=<seq>
 *
 * Reconnect replay without gaps or duplicates:
 *   1. the socket joins the room first, in "catching up" mode: live events are buffered
 *   2. missed balls (seq > since) are read from the recent-ball cache, or the db for big gaps
 *   3. they are sent in order, then the buffer is flushed, skipping any seq already sent
 *   4. the socket switches to live mode
 * Balls are written to the db before they are published, so anything published after
 * step 1 is in the buffer and anything published before is in the db/cache.
 */
export function createHub({ server, bus, store, log = console, metrics = null }) {
  const sentTotal = metrics?.counter('krikbuzz_ws_messages_sent_total', 'WebSocket messages written to clients');
  const droppedTotal = metrics?.counter('krikbuzz_ws_slow_consumers_dropped_total', 'Sockets closed because they fell more than 1 MB behind');
  const fanout = metrics?.histogram('krikbuzz_ball_fanout_seconds', 'Time from ball creation to the last socket write on this instance', [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2]);
  const wss = new WebSocketServer({ noServer: true, maxPayload: 4096, perMessageDeflate: false });
  const rooms = new Map(); // matchId -> Set<client>
  const recent = new Map(); // matchId -> ball[] (ascending seq)
  const latestSeq = new Map(); // matchId -> seq

  const roomOf = (id) => {
    if (!rooms.has(id)) rooms.set(id, new Set());
    return rooms.get(id);
  };

  function remember(ball) {
    if (!recent.has(ball.matchId)) recent.set(ball.matchId, []);
    const arr = recent.get(ball.matchId);
    const last = arr[arr.length - 1];
    if (last && ball.seq <= last.seq) return;
    arr.push(ball);
    if (arr.length > CACHE_SIZE) arr.splice(0, arr.length - CACHE_SIZE);
    latestSeq.set(ball.matchId, ball.seq);
  }

  function rememberCommentary(ev) {
    const arr = recent.get(ev.matchId);
    if (!arr) return;
    const b = arr.find((x) => x.seq === ev.seq);
    if (b) {
      b.commentary = ev.text;
      b.commentarySource = ev.source;
    }
  }

  async function missedBalls(matchId, since) {
    const arr = recent.get(matchId) || [];
    if (arr.length && since >= arr[0].seq - 1) {
      return arr.filter((b) => b.seq > since);
    }
    return store.ballsSince(matchId, since);
  }

  function sendRaw(client, str) {
    const { ws } = client;
    if (ws.readyState !== ws.OPEN) return;
    if (ws.bufferedAmount > MAX_BUFFERED_BYTES) {
      droppedTotal?.inc();
      ws.terminate();
      return;
    }
    ws.send(str);
    sentTotal?.inc();
  }

  function deliver(client, event, str) {
    if (!client.live) {
      client.buffer.push(event);
      return;
    }
    if (event.type === 'ball') {
      if (event.seq <= client.lastSeq) return;
      client.lastSeq = event.seq;
    }
    sendRaw(client, str);
  }

  // every event from the bus fans out to the sockets on this instance
  const unsubscribe = bus.subscribe((event) => {
    if (!event || !event.matchId) return;
    if (event.type === 'ball') remember(event);
    if (event.type === 'commentary') rememberCommentary(event);
    const room = rooms.get(event.matchId);
    if (!room || room.size === 0) return;
    const str = JSON.stringify(event); // serialise once, send to everyone
    for (const client of room) deliver(client, event, str);
    if (event.type === 'ball' && event.ts && fanout) fanout.observe(Math.max(0, Date.now() - new Date(event.ts).getTime()) / 1000);
  });

  async function onConnection(ws, req, matchId, since) {
    const client = { ws, matchId, live: false, buffer: [], lastSeq: since ?? -1, alive: true };
    const room = roomOf(matchId);
    room.add(client);
    ws.on('pong', () => { client.alive = true; });
    ws.on('close', () => room.delete(client));
    ws.on('error', () => room.delete(client));
    ws.on('message', (raw) => {
      // clients may ping at app level to measure latency
      try {
        const msg = JSON.parse(raw.toString());
        if (msg.type === 'ping') ws.send(JSON.stringify({ type: 'pong', t: msg.t, serverTime: Date.now() }));
      } catch {
        /* ignore */
      }
    });

    try {
      let latest = latestSeq.get(matchId);
      if (latest === undefined) {
        const row = await store.latestBallRow(matchId);
        latest = row ? row.seq : 0;
      }
      ws.send(JSON.stringify({ type: 'hello', matchId, latestSeq: latest, since, serverTime: Date.now() }));

      if (since !== null) {
        const missed = await missedBalls(matchId, since);
        for (const b of missed) {
          if (b.seq <= client.lastSeq) continue;
          client.lastSeq = b.seq;
          sendRaw(client, JSON.stringify({ ...b, replay: true }));
        }
      }
      // flush whatever arrived while we were reading history
      for (const ev of client.buffer) {
        if (ev.type === 'ball') {
          if (ev.seq <= client.lastSeq) continue;
          client.lastSeq = ev.seq;
        }
        sendRaw(client, JSON.stringify(ev));
      }
      client.buffer = [];
      client.live = true;
      if (since !== null) {
        sendRaw(client, JSON.stringify({ type: 'replay_done', matchId, lastSeq: client.lastSeq }));
      }
    } catch (err) {
      log.error?.('ws replay failed', err);
      ws.close(1011, 'replay failed');
    }
  }

  server.on('upgrade', async (req, socket, head) => {
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname !== '/ws') {
      socket.destroy();
      return;
    }
    const matchId = url.searchParams.get('matchId') || '';
    const sinceRaw = url.searchParams.get('since');
    const since = sinceRaw === null || sinceRaw === '' ? null : Number.parseInt(sinceRaw, 10);
    let match = null;
    try {
      match = matchId ? await store.getMatch(matchId) : null;
    } catch {
      match = null;
    }
    if (!match || (since !== null && (!Number.isFinite(since) || since < 0))) {
      socket.write('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => onConnection(ws, req, matchId, since));
  });

  // drop dead connections so the fan-out set stays accurate
  const heartbeat = setInterval(() => {
    for (const room of rooms.values()) {
      for (const c of room) {
        if (!c.alive) {
          c.ws.terminate();
          room.delete(c);
          continue;
        }
        c.alive = false;
        try { c.ws.ping(); } catch { /* ignore */ }
      }
    }
  }, 30_000);
  heartbeat.unref();

  return {
    connections(matchId) {
      if (matchId) return rooms.get(matchId)?.size || 0;
      let n = 0;
      for (const r of rooms.values()) n += r.size;
      return n;
    },
    async close() {
      clearInterval(heartbeat);
      unsubscribe();
      for (const room of rooms.values()) for (const c of room) c.ws.terminate();
      await new Promise((r) => wss.close(r));
    },
  };
}
