import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { setting, transaction } from './db.js';
import { actor, hashPassword } from './access.js';
import { recordStock } from './stock.js';

async function seed(db) {
  const passwords = JSON.parse(setting('DEMO_PASSWORDS', '{}'));
  const stores = [];
  for (const name of ['Downtown', 'North']) {
    stores.push(
      (await db.query('INSERT INTO locations(name) VALUES($1) RETURNING id', [name])).rows[0].id,
    );
  }
  let owner;
  for (const [name, role, access] of [
    ['owner', 'owner', []],
    ['manager', 'manager', stores],
    ['staff', 'staff', [stores[0]]],
    ['north', 'staff', [stores[1]]],
  ]) {
    const pass = passwords[name];
    if (typeof pass !== 'string' || pass.length < 12)
      throw new Error('Set generated demo credentials before first start.');
    const {
      rows: [u],
    } = await db.query(
      'INSERT INTO users(username,role,password_hash) VALUES($1,$2,$3) RETURNING id',
      [name, role, await hashPassword(pass)],
    );
    for (const location of access)
      await db.query('INSERT INTO user_locations VALUES($1,$2)', [u.id, location]);
    if (role === 'owner') owner = u.id;
  }
  const product = (
    await db.query("INSERT INTO products(sku,name) VALUES('CAB-001','USB-C Cable') RETURNING id")
  ).rows[0].id;
  const user = await actor(owner, db);
  for (const [idx, loc] of stores.entries()) {
    await db.query('INSERT INTO inventory(product_id,location_id,low_threshold) VALUES($1,$2,$3)', [
      product,
      loc,
      idx === 0 ? 10 : 5,
    ]);
    await recordStock(db, user, {
      type: 'RECEIVE',
      productId: product,
      locationId: loc,
      quantity: idx === 0 ? 12 : 8,
      reason: 'Opening balance',
      requestId: randomUUID(),
    });
  }
  await db.query("INSERT INTO app_flags VALUES('initial_data')");
}
export async function bootstrap() {
  await transaction(async (db) => {
    await db.query('SELECT pg_advisory_xact_lock(17790001)');
    await db.query('CREATE TABLE IF NOT EXISTS schema_migrations(version integer PRIMARY KEY)');
    if (!(await db.query('SELECT 1 FROM schema_migrations WHERE version=1')).rowCount) {
      await db.query(readFileSync(new URL('../db/001.sql', import.meta.url), 'utf8'));
      await db.query('INSERT INTO schema_migrations VALUES(1)');
    }
    if (!(await db.query("SELECT 1 FROM app_flags WHERE name='initial_data'")).rowCount)
      await seed(db);
  });
}
