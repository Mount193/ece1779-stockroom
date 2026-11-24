import { readFileSync } from 'node:fs';
import pg from 'pg';

export function setting(name, fallback) {
  const file = process.env[name + '_FILE'];
  return file ? readFileSync(file, 'utf8').trim() : (process.env[name] ?? fallback);
}
export function connection() {
  return {
    host: setting('PGHOST', 'localhost'),
    port: Number(setting('PGPORT', '5432')),
    database: setting('PGDATABASE', 'inventory'),
    user: setting('PGUSER', 'inventory'),
    password: setting('PGPASSWORD'),
    connectionTimeoutMillis: 5000,
  };
}
export const pool = new pg.Pool({ ...connection(), max: 12 });
pool.on('error', (err) => console.error('Database connection lost:', err.message));

export async function transaction(job) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await job(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}
export function fail(status, code) {
  throw Object.assign(new Error(code), { status, code });
}
export function int(value, name, min = 1) {
  if (typeof value === 'string' && !/^\d+$/.test(value)) fail(400, 'INVALID_' + name);
  const n = typeof value === 'string' ? Number(value) : value;
  if (!Number.isSafeInteger(n) || n < min || n > 2147483647) fail(400, 'INVALID_' + name);
  return n;
}
export function label(value, name, max = 120) {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > max)
    fail(400, 'INVALID_' + name);
  return value.trim();
}
export async function notice(db, data) {
  await db.query("SELECT pg_notify('inventory_events',$1)", [JSON.stringify(data)]);
}
