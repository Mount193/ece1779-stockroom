import { fail, int, label, notice } from './db.js';
import { role, scope } from './access.js';
const types = ['RECEIVE', 'SALE', 'WRITE_OFF', 'ADJUST', 'TRANSFER'];

export function parseOperation(body) {
  const { type, requestId } = body;
  if (!types.includes(type)) fail(400, 'INVALID_TYPE');
  if (
    typeof requestId !== 'string' ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(requestId)
  )
    fail(400, 'INVALID_REQUEST_ID');
  const op = {
    type,
    productId: int(body.productId, 'PRODUCT'),
    locationId: int(body.locationId, 'LOCATION'),
    quantity: int(body.quantity, 'QUANTITY'),
    reason: body.reason ? label(body.reason, 'REASON', 300) : '',
  };
  if (type === 'TRANSFER') {
    op.toLocationId = int(body.toLocationId, 'DESTINATION');
    if (op.toLocationId === op.locationId) fail(400, 'SAME_LOCATION');
  }
  if (type === 'ADJUST') {
    if (!['increase', 'decrease'].includes(body.direction) || !op.reason)
      fail(400, 'ADJUSTMENT_REQUIRES_DIRECTION_AND_REASON');
    op.direction = body.direction;
  }
  return { op, requestId };
}
export async function syncAlert(db, row, txId = null) {
  const keys = [row.product_id, row.location_id];
  if (!row.archived && row.quantity < row.low_threshold) {
    await db.query(
      `INSERT INTO low_stock_alerts(product_id,location_id,transaction_id)
      VALUES ($1,$2,$3) ON CONFLICT (product_id,location_id) WHERE closed_at IS NULL DO NOTHING`,
      [...keys, txId],
    );
  } else {
    await db.query(
      'UPDATE low_stock_alerts SET closed_at=now() WHERE product_id=$1 AND location_id=$2 AND closed_at IS NULL',
      keys,
    );
  }
}
export async function productLock(db, id, exclusive = false) {
  const row = (
    await db.query('SELECT * FROM products WHERE id=$1 FOR ' + (exclusive ? 'UPDATE' : 'SHARE'), [
      id,
    ])
  ).rows[0];
  if (!row) fail(404, 'PRODUCT_NOT_FOUND');
  return row;
}
export async function recordStock(db, user, body) {
  const { op, requestId } = parseOperation(body);
  scope(user, op.locationId);
  if (['ADJUST', 'TRANSFER'].includes(op.type)) role(user, ['owner', 'manager']);
  if (op.toLocationId) scope(user, op.toLocationId);

  const args = [user.id, requestId, JSON.stringify(op)];
  const inserted = await db.query(
    `INSERT INTO stock_transactions(actor_id,request_id,payload)
    VALUES($1,$2,$3) ON CONFLICT(actor_id,request_id) DO NOTHING RETURNING id`,
    args,
  );
  if (!inserted.rowCount) {
    const past = (
      await db.query(
        'SELECT id, payload=$3::jsonb AS same FROM stock_transactions WHERE actor_id=$1 AND request_id=$2',
        args,
      )
    ).rows[0];
    if (!past.same) fail(409, 'REQUEST_ID_CONFLICT');
    return { transactionId: past.id, movements: await movements(db, past.id), replay: true };
  }
  const txId = inserted.rows[0].id;
  if ((await productLock(db, op.productId)).archived) fail(409, 'PRODUCT_ARCHIVED');
  const ids = op.toLocationId ? [op.locationId, op.toLocationId] : [op.locationId];
  const rows = (
    await db.query(
      `SELECT * FROM inventory WHERE product_id=$1 AND location_id=ANY($2::int[])
    ORDER BY location_id FOR UPDATE`,
      [op.productId, ids],
    )
  ).rows;
  if (rows.length !== ids.length || rows.some((r) => r.archived))
    fail(409, 'INVENTORY_UNAVAILABLE');
  for (const row of rows) {
    const positive =
      op.type === 'RECEIVE' || op.direction === 'increase' || row.location_id === op.toLocationId;
    const delta = positive ? op.quantity : -op.quantity;
    const before = row.quantity;
    row.quantity = before + delta;
    if (row.quantity < 0) fail(409, 'INSUFFICIENT_STOCK');
    if (row.quantity > 2147483647) fail(409, 'QUANTITY_LIMIT');
    await db.query('UPDATE inventory SET quantity=$3 WHERE product_id=$1 AND location_id=$2', [
      op.productId,
      row.location_id,
      row.quantity,
    ]);
    await db.query(
      'INSERT INTO stock_movements(transaction_id,product_id,location_id,delta,qty_before,qty_after) VALUES($1,$2,$3,$4,$5,$6)',
      [txId, op.productId, row.location_id, delta, before, row.quantity],
    );
    await syncAlert(db, row, txId);
    await notice(db, {
      type: 'inventory.changed',
      locationId: row.location_id,
      productId: op.productId,
      transactionId: txId,
    });
  }
  return { transactionId: txId, movements: await movements(db, txId), replay: false };
}
function movements(db, id) {
  return db
    .query(
      `SELECT location_id AS "locationId",product_id AS "productId",delta,qty_before AS before,qty_after AS after
    FROM stock_movements WHERE transaction_id=$1 ORDER BY location_id`,
      [id],
    )
    .then((r) => r.rows);
}
