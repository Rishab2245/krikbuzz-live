import 'dotenv/config';

const num = (v, d) => (v === undefined || v === '' || Number.isNaN(Number(v)) ? d : Number(v));

export function loadConfig(overrides = {}) {
  const env = process.env;
  const cfg = {
    env: env.NODE_ENV || 'development',
    port: num(env.PORT, 4000),
    jwtSecret: env.JWT_SECRET || 'dev-only-secret-change-me',
    jwtExpiresIn: env.JWT_EXPIRES_IN || '7d',

    // storage: real Postgres when DATABASE_URL is set, embedded Postgres (PGlite) otherwise
    databaseUrl: env.DATABASE_URL || '',
    pgliteDir: env.PGLITE_DIR || './data/pglite',

    // scale-out: when REDIS_URL is set, balls/chat fan out over redis pub/sub
    redisUrl: env.REDIS_URL || '',
    instanceId: env.INSTANCE_ID || `node-${process.pid}`,

    // ball simulator
    simulator: env.SIMULATOR !== 'off',
    ballIntervalMs: num(env.BALL_INTERVAL_MS, 2500),
    oversPerInnings: num(env.OVERS_PER_INNINGS, 10),

    // seeded admin account
    adminEmail: env.ADMIN_EMAIL || 'admin@krikbuzz.test',
    adminPassword: env.ADMIN_PASSWORD || 'Admin@123',
    adminName: env.ADMIN_NAME || 'Match Admin',

    // seeded demo fan, public on purpose so anyone can try the fan features
    demoFanEmail: env.DEMO_FAN_EMAIL || 'fan@krikbuzz.test',
    demoFanPassword: env.DEMO_FAN_PASSWORD || 'Fan@12345',

    // LLM: any OpenAI-compatible chat endpoint (Groq, OpenRouter, Gemini's openai endpoint, Ollama...)
    llmBaseUrl: (env.LLM_BASE_URL || '').replace(/\/$/, ''),
    llmApiKey: env.LLM_API_KEY || '',
    llmModel: env.LLM_MODEL || '',
    llmTimeoutMs: num(env.LLM_TIMEOUT_MS, 6000),

    // chat
    chatLimit: num(env.CHAT_RATE_LIMIT, 5),
    chatWindowMs: num(env.CHAT_RATE_WINDOW_MS, 10_000),

    // web push (generated and stored in the db when not provided)
    vapidPublicKey: env.VAPID_PUBLIC_KEY || '',
    vapidPrivateKey: env.VAPID_PRIVATE_KEY || '',
    vapidSubject: env.VAPID_SUBJECT || 'mailto:admin@krikbuzz.test',

    clientDist: env.CLIENT_DIST || '',
    corsOrigin: env.CORS_ORIGIN || '*',
    ...overrides,
  };
  // A hosted provider needs a key; a local one (Ollama, LM Studio) does not.
  const localLlm = /\/\/(localhost|127\.0\.0\.1|\[::1\]|host\.docker\.internal|ollama)(?=[:/]|$)/.test(cfg.llmBaseUrl);
  cfg.llmEnabled = Boolean(cfg.llmBaseUrl && cfg.llmModel && (cfg.llmApiKey || localLlm));
  return cfg;
}
