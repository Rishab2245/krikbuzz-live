import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';

export function publicUser(u) {
  return { id: u.id, email: u.email, name: u.name, role: u.role };
}

export function createAuth({ cfg, db }) {
  const dummyHash = bcrypt.hashSync('timing-equaliser', 10);

  function sign(user) {
    return jwt.sign({ sub: String(user.id), role: user.role, name: user.name }, cfg.jwtSecret, {
      expiresIn: cfg.jwtExpiresIn,
      algorithm: 'HS256',
    });
  }

  // role is re-read from the db on each request (cached briefly) so demoting an admin
  // takes effect without waiting for the token to expire
  const roleCache = new Map();
  async function loadUser(id) {
    const hit = roleCache.get(id);
    if (hit && hit.at > Date.now() - 30_000) return hit.user;
    const { rows } = await db.query('SELECT id, email, name, role FROM users WHERE id = $1', [id]);
    const user = rows[0] || null;
    roleCache.set(id, { user, at: Date.now() });
    return user;
  }

  async function userFromRequest(req) {
    const header = req.headers.authorization || '';
    const [scheme, token] = header.split(' ');
    if (scheme !== 'Bearer' || !token) return null;
    try {
      const payload = jwt.verify(token, cfg.jwtSecret, { algorithms: ['HS256'] });
      return await loadUser(Number(payload.sub));
    } catch {
      return null;
    }
  }

  const requireAuth = async (req, res, next) => {
    const user = await userFromRequest(req);
    if (!user) return res.status(401).json({ error: 'Authentication required' });
    req.user = user;
    return next();
  };

  const optionalAuth = async (req, _res, next) => {
    req.user = await userFromRequest(req);
    next();
  };

  const requireRole = (role) => (req, res, next) => {
    if (!req.user) return res.status(401).json({ error: 'Authentication required' });
    if (req.user.role !== role) return res.status(403).json({ error: `Requires ${role} role` });
    return next();
  };

  async function signup({ email, password, name }) {
    const hash = await bcrypt.hash(password, 10);
    try {
      const { rows } = await db.query(
        "INSERT INTO users (email, password_hash, name, role) VALUES ($1, $2, $3, 'fan') RETURNING id, email, name, role",
        [email.toLowerCase(), hash, name],
      );
      return rows[0];
    } catch (err) {
      if (err.code === '23505' || /duplicate key|unique/i.test(err.message)) return null;
      throw err;
    }
  }

  async function login({ email, password }) {
    const { rows } = await db.query('SELECT * FROM users WHERE email = $1', [email.toLowerCase()]);
    const user = rows[0];
    // compare against a dummy hash when the user doesn't exist to keep timing similar
    const ok = await bcrypt.compare(password, user ? user.password_hash : dummyHash);
    return ok && user ? user : null;
  }

  async function ensureAdmin() {
    const hash = await bcrypt.hash(cfg.adminPassword, 10);
    await db.query(
      `INSERT INTO users (email, password_hash, name, role) VALUES ($1, $2, $3, 'admin')
       ON CONFLICT (email) DO UPDATE SET role = 'admin'`,
      [cfg.adminEmail.toLowerCase(), hash, cfg.adminName],
    );
  }

  // The password is reset on every start so the published login keeps working.
  // The WHERE keeps an admin account untouched if both emails are set to the same address.
  async function ensureDemoFan() {
    const hash = await bcrypt.hash(cfg.demoFanPassword, 10);
    await db.query(
      `INSERT INTO users (email, password_hash, name, role) VALUES ($1, $2, 'Demo Fan', 'fan')
       ON CONFLICT (email) DO UPDATE SET password_hash = EXCLUDED.password_hash WHERE users.role = 'fan'`,
      [cfg.demoFanEmail.toLowerCase(), hash],
    );
  }

  return {
    sign, requireAuth, optionalAuth, requireRole, signup, login, ensureAdmin, ensureDemoFan, userFromRequest,
  };
}
