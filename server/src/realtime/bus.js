import { EventEmitter } from 'node:events';

const CHANNEL = 'krikbuzz:events';

/**
 * Event bus between the match engine and the WebSocket hub(s).
 * - in-memory when running a single instance
 * - redis pub/sub when REDIS_URL is set, so every instance receives every ball
 *   and pushes it to its own sockets (G1: scale the hub across instances).
 * The bus also offers a leader lock so only one instance runs the simulator.
 */
export async function createBus(cfg, log = console) {
  if (!cfg.redisUrl) return memoryBus();

  const { default: Redis } = await import('ioredis');
  const pub = new Redis(cfg.redisUrl, { maxRetriesPerRequest: 2 });
  const sub = new Redis(cfg.redisUrl, { maxRetriesPerRequest: 2 });
  const emitter = new EventEmitter();
  emitter.setMaxListeners(0);

  await sub.subscribe(CHANNEL);
  sub.on('message', (_ch, raw) => {
    try {
      emitter.emit('event', JSON.parse(raw));
    } catch (err) {
      log.warn?.('bad bus message', err.message);
    }
  });

  return {
    kind: 'redis',
    publish(event) {
      return pub.publish(CHANNEL, JSON.stringify(event));
    },
    subscribe(fn) {
      emitter.on('event', fn);
      return () => emitter.off('event', fn);
    },
    // SET NX PX: whoever holds the key runs the simulator; renewed while alive
    async acquireLock(key, owner, ttlMs) {
      const ok = await pub.set(key, owner, 'PX', ttlMs, 'NX');
      if (ok) return true;
      const holder = await pub.get(key);
      if (holder === owner) {
        await pub.pexpire(key, ttlMs);
        return true;
      }
      return false;
    },
    // shared fixed-window counter, so the chat rate limit holds across instances
    async incrWindow(key, windowMs) {
      const n = await pub.incr(key);
      if (n === 1) await pub.pexpire(key, windowMs);
      return n;
    },
    async close() {
      sub.disconnect();
      pub.disconnect();
    },
  };
}

function memoryBus() {
  const emitter = new EventEmitter();
  emitter.setMaxListeners(0);
  return {
    kind: 'memory',
    publish(event) {
      emitter.emit('event', event);
    },
    subscribe(fn) {
      emitter.on('event', fn);
      return () => emitter.off('event', fn);
    },
    async acquireLock() {
      return true;
    },
    incrWindow: null,
    async close() {},
  };
}
