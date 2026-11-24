import http from 'node:http';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import express from 'express';
import sessionLib from 'express-session';
import pgSession from 'connect-pg-simple';
import { randomUUID } from 'node:crypto';
import { pool, setting, fail, notice } from './db.js';
import { matches, hashPassword, actor } from './access.js';
import { bootstrap } from './bootstrap.js';
import { realtime } from './realtime.js';
import { routes } from './routes.js';

const app = express();
const origin = new URL(setting('PUBLIC_ORIGIN', 'http://localhost:8080')).origin;
const secure = origin.startsWith('https://');
const cookieName = 'inventory.' + (new URL(origin).port || 'web') + '.sid';
const instance = setting('INSTANCE_ID', os.hostname());
const secret = setting('SESSION_SECRET', '');
if (secret.length < 32) throw new Error('Set SESSION_SECRET (at least 32 characters).');
if (secure) app.set('trust proxy', 1);
app.disable('x-powered-by');
const store = new (pgSession(sessionLib))({
  pool,
  tableName: 'sessions',
  pruneSessionInterval: 900,
});
const session = sessionLib({
  name: cookieName,
  secret,
  store,
  resave: false,
  saveUninitialized: false,
  cookie: { httpOnly: true, sameSite: 'strict', secure, maxAge: 8 * 60 * 60 * 1000 },
});
let live;
const server = http.createServer(app);
const dummyHash = await hashPassword(randomUUID());
app.use((req, res, next) => {
  res.set('X-Content-Type-Options', 'nosniff');
  res.set('Referrer-Policy', 'same-origin');
  res.set(
    'Content-Security-Policy',
    "default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self' " +
      origin.replace(/^http/, 'ws') +
      "; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
  );
  res.set('X-Instance-Id', instance);
  if (req.path.startsWith('/api')) {
    res.set('Cache-Control', 'no-store');
    const id = randomUUID();
    res.set('X-Request-Id', id);
    res.on('finish', () =>
      console.log(
        JSON.stringify({
          id,
          instance,
          method: req.method,
          path: req.path,
          status: res.statusCode,
        }),
      ),
    );
  }
  if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method) && req.get('origin') !== origin)
    return res.status(403).json({ error: 'ORIGIN_FORBIDDEN' });
  next();
});
app.get('/health/live', (req, res) => res.json({ instance, ok: true }));
app.get('/health/ready', async (req, res) => {
  try {
    await pool.query('SELECT 1');
    if (!live?.ready()) throw Error();
    res.json({ instance, ok: true });
  } catch {
    res.status(503).json({ ok: false });
  }
});
app.use('/api', express.json({ limit: '16kb' }), session);
app.post('/api/auth/login', async (req, res) => {
  const { username, password } = req.body || {};
  if (
    typeof username !== 'string' ||
    username.length > 100 ||
    typeof password !== 'string' ||
    password.length > 256
  )
    fail(400, 'INVALID_CREDENTIAL_FORMAT');
  const u = (await pool.query('SELECT id,password_hash FROM users WHERE username=$1', [username]))
    .rows[0];
  const valid = await matches(password, u?.password_hash ?? dummyHash);
  if (!valid || !u) fail(401, 'INVALID_CREDENTIALS');
  await new Promise((ok, bad) => req.session.regenerate((e) => (e ? bad(e) : ok())));
  req.session.userId = u.id;
  await new Promise((ok, bad) => req.session.save((e) => (e ? bad(e) : ok())));
  res.json(await actor(u.id));
});
app.post('/api/auth/logout', async (req, res) => {
  const id = req.session.userId;
  await new Promise((ok, bad) => req.session.destroy((e) => (e ? bad(e) : ok())));
  if (id) await notice(pool, { type: 'access.changed', userId: id });
  res.clearCookie(cookieName, { path: '/' }).sendStatus(204);
});
app.use(
  '/api',
  (req, res, next) => {
    req.body ??= {};
    next();
  },
  routes,
);
app.use(express.static(fileURLToPath(new URL('../public', import.meta.url))));
app.use((req, res) => res.status(404).json({ error: 'NOT_FOUND' }));
app.use((err, req, res, next) => {
  if (res.headersSent) return next(err);
  if (err.code === '23505') return res.status(409).json({ error: 'DUPLICATE_RECORD' });
  if (err.type === 'entity.parse.failed') return res.status(400).json({ error: 'INVALID_JSON' });
  if (err.status && err.status < 500)
    return res.status(err.status).json({ error: err.code || 'BAD_REQUEST' });
  console.error('Request failed', err.message);
  res.status(500).json({ error: 'INTERNAL_ERROR' });
});
try {
  await bootstrap();
  live = await realtime({ server, session, store, origin, instance });
  server.listen(Number(setting('PORT', '3000')), '0.0.0.0', () => console.log('Ready:', instance));
} catch (err) {
  console.error('Startup failed:', err.message);
  process.exit(1);
}
async function stop() {
  await live?.close();
  server.close(async () => {
    await store.close();
    await pool.end();
    process.exit(0);
  });
  server.closeIdleConnections();
  setTimeout(() => process.exit(0), 5000).unref();
}
process.once('SIGTERM', stop);
process.once('SIGINT', stop);
