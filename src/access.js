import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { fail, pool } from './db.js';
const derive = promisify(scrypt);
export async function hashPassword(password) {
  const salt = randomBytes(16).toString('hex');
  return salt + ':' + (await derive(password, salt, 64)).toString('hex');
}
export async function matches(password, saved) {
  const [salt, digest] = saved.split(':');
  return timingSafeEqual(await derive(password, salt, 64), Buffer.from(digest, 'hex'));
}
export async function actor(id, db = pool, lock = false) {
  if (!id) fail(401, 'LOGIN_REQUIRED');
  const row = (
    await db.query('SELECT id,username,role FROM users WHERE id=$1' + (lock ? ' FOR SHARE' : ''), [
      id,
    ])
  ).rows[0];
  if (!row) fail(401, 'LOGIN_REQUIRED');
  const locations = await db.query(
    `SELECT id,name FROM locations WHERE $1 OR id IN
    (SELECT location_id FROM user_locations WHERE user_id=$2) ORDER BY id`,
    [row.role === 'owner', id],
  );
  return { ...row, locations: locations.rows };
}
export function scope(user, id) {
  if (!user.locations.some((loc) => loc.id === id)) fail(403, 'LOCATION_FORBIDDEN');
}
export function role(user, allowed) {
  if (!allowed.includes(user.role)) fail(403, 'ROLE_FORBIDDEN');
}
