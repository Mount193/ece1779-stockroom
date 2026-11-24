import express from 'express';
import { actor, role, scope } from './access.js';
import { pool, transaction, fail, int, label, notice } from './db.js';
import { productLock, recordStock, syncAlert } from './stock.js';

const managers = ['manager', 'owner'];
export const routes = express.Router();
routes.use(async (req, res, next) => {
  req.user = await actor(req.session.userId);
  next();
});
routes.get('/auth/me', (req, res) => res.json(req.user));
function write(req, fn) {
  return transaction(async (db) => fn(db, await actor(req.session.userId, db, true)));
}
function filters(req) {
  const q = req.query;
  const loc = q.locationId ? int(q.locationId, 'LOCATION') : null;
  if (loc) scope(req.user, loc);
  const product = q.productId ? int(q.productId, 'PRODUCT') : null;
  const limit = q.limit ? Math.min(100, int(q.limit, 'LIMIT')) : 50;
  const offset = q.offset ? int(q.offset, 'OFFSET', 0) : 0;
  return { ids: loc ? [loc] : req.user.locations.map((l) => l.id), product, limit, offset };
}
routes.get('/inventory', async (req, res) => {
  const { ids, product, limit, offset } = filters(req);
  const q = String(req.query.q || '').slice(0, 120);
  const { rows } = await pool.query(
    `SELECT i.product_id AS "productId",p.name,p.sku,i.location_id AS "locationId", l.name AS location,
    i.quantity,i.low_threshold AS threshold,i.quantity<i.low_threshold AS low FROM inventory i
    JOIN products p ON p.id=i.product_id JOIN locations l ON l.id=i.location_id
    WHERE NOT i.archived AND NOT p.archived AND i.location_id=ANY($1::int[]) AND ($2::int IS NULL OR p.id=$2)
    AND (strpos(lower(p.sku||' '||p.name),lower($3))>0 OR p.id::text=$3)
    AND (NOT $4::boolean OR i.quantity<i.low_threshold) ORDER BY p.sku,i.location_id LIMIT $5 OFFSET $6`,
    [ids, product, q, req.query.lowOnly === 'true', limit, offset],
  );
  res.json(rows);
});
routes.get('/transactions', async (req, res) => {
  const { ids, product, limit, offset } = filters(req);
  const r = await pool.query(
    `SELECT t.id,t.created_at AS time,u.username AS actor,t.payload->>'type' AS type,
    t.payload->>'reason' AS reason,p.sku,l.name AS location,m.location_id AS "locationId",m.delta,m.qty_before AS before,m.qty_after AS after
    FROM stock_movements m JOIN stock_transactions t ON t.id=m.transaction_id JOIN users u ON u.id=t.actor_id
    JOIN products p ON p.id=m.product_id JOIN locations l ON l.id=m.location_id
    WHERE m.location_id=ANY($1::int[]) AND ($2::int IS NULL OR p.id=$2)
    ORDER BY t.id DESC,m.location_id LIMIT $3 OFFSET $4`,
    [ids, product, limit, offset],
  );
  res.json(r.rows);
});
routes.post('/transactions', async (req, res) => {
  const result = await write(req, (db, user) => recordStock(db, user, req.body));
  res.status(result.replay ? 200 : 201).json(result);
});
routes.get('/alerts', async (req, res) => {
  const { ids, product, limit, offset } = filters(req);
  const status = req.query.status || 'open';
  if (!['open', 'closed', 'all'].includes(status)) fail(400, 'INVALID_STATUS');
  const r = await pool.query(
    `SELECT a.id,p.sku,l.name AS location,a.location_id AS "locationId",a.opened_at AS opened,a.closed_at AS closed,
    i.quantity,i.low_threshold AS threshold FROM low_stock_alerts a JOIN products p ON p.id=a.product_id
    JOIN locations l ON l.id=a.location_id JOIN inventory i USING(product_id,location_id)
    WHERE a.location_id=ANY($1::int[]) AND ($2::int IS NULL OR p.id=$2)
    AND ($3='all' OR ($3='open')=(a.closed_at IS NULL)) ORDER BY a.id DESC LIMIT $4 OFFSET $5`,
    [ids, product, status, limit, offset],
  );
  res.json(r.rows);
});
routes.get('/products', async (req, res) => {
  role(req.user, managers);
  res.json((await pool.query('SELECT id,sku,name,archived FROM products ORDER BY sku')).rows);
});
routes.post('/products', async (req, res) => {
  const result = await write(req, async (db, user) => {
    role(user, ['owner']);
    return (
      await db.query('INSERT INTO products(sku,name) VALUES($1,$2) RETURNING *', [
        label(req.body.sku, 'SKU', 50),
        label(req.body.name, 'NAME'),
      ])
    ).rows[0];
  });
  res.status(201).json(result);
});
routes.patch('/products/:id', async (req, res) => {
  const id = int(req.params.id, 'PRODUCT');
  const result = await write(req, async (db, user) => {
    role(user, ['owner']);
    await productLock(db, id, true);
    const { name, archived } = req.body;
    if (name === undefined && archived !== false) fail(400, 'NAME_OR_REACTIVATION_REQUIRED');
    const r = await db.query(
      'UPDATE products SET name=COALESCE($2,name),archived=CASE WHEN $3 THEN false ELSE archived END WHERE id=$1 RETURNING *',
      [id, name === undefined ? null : label(name, 'NAME'), archived === false],
    );
    for (const loc of (
      await db.query('SELECT location_id FROM inventory WHERE product_id=$1', [id])
    ).rows)
      await notice(db, { type: 'inventory.changed', locationId: loc.location_id, productId: id });
    return r.rows[0];
  });
  res.json(result);
});
routes.delete('/products/:id', async (req, res) => {
  await write(req, async (db, user) => {
    role(user, ['owner']);
    const id = int(req.params.id, 'PRODUCT');
    await productLock(db, id, true);
    const items = (
      await db.query(
        'SELECT * FROM inventory WHERE product_id=$1 ORDER BY location_id FOR UPDATE',
        [id],
      )
    ).rows;
    if (items.some((i) => i.quantity !== 0)) fail(409, 'STOCK_REMAINS');
    await db.query('UPDATE products SET archived=true WHERE id=$1', [id]);
    await db.query('UPDATE inventory SET archived=true WHERE product_id=$1', [id]);
    for (const item of items) {
      await syncAlert(db, { ...item, archived: true });
      await notice(db, { type: 'inventory.changed', locationId: item.location_id, productId: id });
    }
  });
  res.sendStatus(204);
});
async function editInventory(req, kind) {
  const productId = int(req.params.productId ?? req.body.productId, 'PRODUCT');
  const locationId = int(req.params.locationId ?? req.body.locationId, 'LOCATION');
  return write(req, async (db, user) => {
    role(user, managers);
    scope(user, locationId);
    if ((await productLock(db, productId)).archived) fail(409, 'PRODUCT_ARCHIVED');
    const keys = [productId, locationId];
    let result;
    if (kind === 'create') {
      result = await db.query(
        `INSERT INTO inventory(product_id,location_id,low_threshold) VALUES($1,$2,$3)
        ON CONFLICT(product_id,location_id) DO UPDATE SET archived=false,low_threshold=EXCLUDED.low_threshold WHERE inventory.archived RETURNING *`,
        [...keys, int(req.body.threshold, 'THRESHOLD', 0)],
      );
      if (!result.rowCount) fail(409, 'ALREADY_ACTIVE');
    } else {
      const old = (
        await db.query(
          'SELECT * FROM inventory WHERE product_id=$1 AND location_id=$2 AND NOT archived FOR UPDATE',
          keys,
        )
      ).rows[0];
      if (!old) fail(404, 'INVENTORY_NOT_FOUND');
      if (kind === 'archive' && old.quantity !== 0) fail(409, 'STOCK_REMAINS');
      result = await db.query(
        'UPDATE inventory SET archived=$3,low_threshold=$4 WHERE product_id=$1 AND location_id=$2 RETURNING *',
        [
          ...keys,
          kind === 'archive',
          kind === 'archive' ? old.low_threshold : int(req.body.threshold, 'THRESHOLD', 0),
        ],
      );
    }
    await syncAlert(db, result.rows[0]);
    await notice(db, { type: 'inventory.changed', locationId, productId });
    return result.rows[0];
  });
}
routes.post('/inventory', async (req, res) =>
  res.status(201).json(await editInventory(req, 'create')),
);
routes.patch('/inventory/:locationId/:productId', async (req, res) =>
  res.json(await editInventory(req, 'threshold')),
);
routes.delete('/inventory/:locationId/:productId', async (req, res) => {
  await editInventory(req, 'archive');
  res.sendStatus(204);
});
routes.get('/users', async (req, res) => {
  role(req.user, ['owner']);
  res.json(
    (
      await pool.query(`SELECT u.id,username,role,ARRAY(SELECT location_id FROM user_locations WHERE user_id=u.id ORDER BY location_id) AS locations
    FROM users u ORDER BY u.id`)
    ).rows,
  );
});
routes.put('/users/:id/locations', async (req, res) => {
  await write(req, async (db, user) => {
    role(user, ['owner']);
    const id = int(req.params.id, 'USER');
    const target = (await db.query('SELECT role FROM users WHERE id=$1 FOR UPDATE', [id])).rows[0];
    if (!target) fail(404, 'USER_NOT_FOUND');
    if (target.role === 'owner') fail(400, 'OWNER_HAS_ALL_LOCATIONS');
    if (!Array.isArray(req.body.locationIds)) fail(400, 'INVALID_LOCATIONS');
    const ids = [...new Set(req.body.locationIds.map((x) => int(x, 'LOCATION')))];
    for (const loc of ids) scope(user, loc);
    await db.query('DELETE FROM user_locations WHERE user_id=$1', [id]);
    await db.query('INSERT INTO user_locations SELECT $1,unnest($2::int[])', [id, ids]);
    await notice(db, { type: 'access.changed', userId: id });
  });
  res.sendStatus(204);
});
