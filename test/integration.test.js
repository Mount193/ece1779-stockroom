import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { setTimeout as sleep } from 'node:timers/promises';
import pg from 'pg';
import WebSocket from 'ws';

const origin = 'http://localhost:18171';
const a = 'http://127.0.0.1:18171',
  b = 'http://127.0.0.1:18172';
const accounts = Object.fromEntries(
  ['owner', 'manager', 'staff', 'north'].map((x) => [x, randomBytes(16).toString('hex')]),
);
const secret = randomBytes(32).toString('hex');
const schema = 'test_' + randomBytes(8).toString('hex');
const children = new Set(),
  sockets = new Set();
async function until(fn, msg = 'condition') {
  const end = Date.now() + 12000;
  while (Date.now() < end) {
    if (await fn()) return;
    await sleep(50);
  }
  throw Error('Timed out: ' + msg);
}
async function start(port, id) {
  const proc = spawn(process.execPath, ['src/server.js'], {
    env: {
      ...process.env,
      PORT: String(port),
      INSTANCE_ID: id,
      PGOPTIONS: '-c search_path=' + schema,
      PUBLIC_ORIGIN: origin,
      SESSION_SECRET: secret,
      DEMO_PASSWORDS: JSON.stringify(accounts),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  children.add(proc);
  let log = '';
  for (const stream of [proc.stdout, proc.stderr])
    stream.on('data', (s) => {
      log = (log + s).slice(-4000);
    });
  await until(async () => {
    if (proc.exitCode !== null) throw Error('API stopped: ' + log);
    try {
      return (await fetch('http://127.0.0.1:' + port + '/health/ready')).ok;
    } catch {
      return false;
    }
  }, 'ready ' + id);
  return proc;
}
async function stop(proc) {
  if (!proc || proc.exitCode !== null || proc.signalCode !== null) return;
  const done = once(proc, 'exit');
  proc.kill('SIGTERM');
  await done;
}
async function call(host, path, { method = 'GET', body, cookie, site = origin } = {}) {
  const headers = { origin: site };
  if (cookie) headers.cookie = cookie;
  if (body) headers['Content-Type'] = 'application/json';
  const r = await fetch(host + '/api' + path, {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = r.status === 204 ? null : await r.json();
  return {
    status: r.status,
    data,
    cookie: r.headers.get('set-cookie')?.split(';')[0],
    instance: r.headers.get('x-instance-id'),
  };
}
function expect(r, status) {
  assert.equal(r.status, status, JSON.stringify(r.data));
  return r.data;
}
async function login(name) {
  const r = await call(a, '/auth/login', {
    method: 'POST',
    body: { username: name, password: accounts[name] },
  });
  expect(r, 200);
  return r.cookie;
}
async function feed(host, cookie) {
  const ws = new WebSocket(host.replace('http', 'ws') + '/ws', {
    origin,
    headers: { Cookie: cookie },
  });
  const messages = [];
  sockets.add(ws);
  ws.on('error', () => {});
  ws.on('message', (raw) => messages.push(JSON.parse(raw)));
  await until(() => messages.some((e) => e.type === 'ready'), 'WebSocket ready');
  return { ws, messages };
}
function rejectedSocket(cookie, site) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(a.replace('http', 'ws') + '/ws', {
      origin: site,
      headers: cookie ? { Cookie: cookie } : {},
    });
    ws.on('unexpected-response', (req, res) => {
      res.resume();
      resolve(res.statusCode);
      ws.terminate();
    });
    ws.on('error', () => {});
    ws.on('open', () => {
      ws.close();
      reject(Error('Unexpected accepted socket'));
    });
  });
}

test('Stockroom integration', { timeout: 120000 }, async (t) => {
  assert.equal(process.env.PGDATABASE, 'inventory_test', 'Use the isolated test database.');
  const admin = new pg.Pool();
  await admin.query('CREATE SCHEMA ' + schema);
  t.after(async () => {
    for (const ws of sockets) ws.terminate();
    await Promise.all([...children].map(stop));
    await admin.query('DROP SCHEMA ' + schema + ' CASCADE');
    await admin.end();
  });
  const [procA] = await Promise.all([start(18171, 'test-a'), start(18172, 'test-b')]);
  const owner = await login('owner'),
    mgr = await login('manager'),
    staff = await login('staff'),
    north = await login('north');
  const ownerRead = (p) => call(a, p, { cookie: owner });
  const write = (method, path, body, cookie = owner) => call(a, path, { method, body, cookie });
  const op = (quantity, extra = {}) => ({
    productId: 1,
    locationId: 1,
    type: 'SALE',
    quantity,
    requestId: randomUUID(),
    ...extra,
  });
  const sale = (body, cookie = staff, host = a) =>
    call(host, '/transactions', { method: 'POST', body, cookie });
  const balance = async (productId, loc) =>
    expect(await ownerRead('/inventory?productId=' + productId + '&locationId=' + loc), 200)[0]
      .quantity;
  async function fixture(sku, quantities, threshold = 0) {
    const id = expect(await write('POST', '/products', { sku, name: sku }), 201).id;
    for (const [idx, qty] of quantities.entries()) {
      expect(
        await write('POST', '/inventory', { productId: id, locationId: idx + 1, threshold }),
        201,
      );
      if (qty)
        expect(
          await sale(op(qty, { type: 'RECEIVE', productId: id, locationId: idx + 1 }), owner),
          201,
        );
    }
    return id;
  }
  let proofId;
  await t.test('01 shared session and distinct API instances', async () => {
    const r = await call(b, '/auth/me', { cookie: staff });
    expect(r, 200);
    assert.equal(r.instance, 'test-b');
    assert.equal(r.data.locations.length, 1);
    assert.equal((await call(a, '/auth/me', { cookie: staff })).instance, 'test-a');
  });
  await t.test('02 seed, filtered search and sale 12 to 9', async () => {
    assert.equal(await balance(1, 1), 12);
    assert.equal(await balance(1, 2), 8);
    const r = expect(await sale(op(3)), 201);
    proofId = r.transactionId;
    assert.equal(r.movements[0].after, 9);
    assert.equal(await balance(1, 2), 8);
    const rows = expect(await ownerRead('/inventory?q=cab-001&lowOnly=true'), 200);
    assert.deepEqual(
      rows.map((r) => r.locationId),
      [1],
    );
  });
  await t.test('03 history identifies actor and before/after', async () => {
    const r = expect(await ownerRead('/transactions?locationId=1'), 200).find(
      (x) => x.id === proofId,
    );
    assert.deepEqual([r.actor, r.type, r.before, r.after], ['staff', 'SALE', 12, 9]);
  });
  await t.test('04 concurrent sales cannot oversell', async () => {
    const id = await fixture('CONCURRENT', [5]);
    const rs = await Promise.all([
      sale(op(4, { productId: id }), staff, a),
      sale(op(4, { productId: id }), staff, b),
    ]);
    assert.deepEqual(rs.map((r) => r.status).sort(), [201, 409]);
    assert.equal(await balance(id, 1), 1);
    assert.equal(
      expect(await ownerRead('/transactions?productId=' + id), 200).filter((x) => x.type === 'SALE')
        .length,
      1,
    );
  });
  await t.test('05 duplicate request and payload mismatch', async () => {
    const id = await fixture('RETRY', [10]),
      input = op(2, { productId: id });
    const rs = await Promise.all([sale(input, staff, a), sale(input, staff, b)]);
    assert.deepEqual(rs.map((r) => r.status).sort(), [200, 201]);
    assert.equal(rs[0].data.transactionId, rs[1].data.transactionId);
    expect(await sale({ ...input, quantity: 3 }), 409);
    assert.equal(await balance(id, 1), 8);
  });
  await t.test('06 transfer, rollback and restricted history', async () => {
    const id = await fixture('TRANSFER', [10, 3]);
    const move = (n, src, dst) =>
      op(n, { type: 'TRANSFER', productId: id, locationId: src, toLocationId: dst });
    const ok = expect(await sale(move(4, 1, 2), mgr), 201);
    assert.equal(ok.movements.length, 2);
    expect(await sale(move(99, 2, 1), mgr), 409);
    assert.equal(await balance(id, 1), 6);
    assert.equal(await balance(id, 2), 7);
    const seen = expect(await call(a, '/transactions?productId=' + id, { cookie: north }), 200);
    assert.equal(seen.filter((x) => x.id === ok.transactionId).length, 1);
    assert(seen.every((x) => x.locationId === 2));
  });
  await t.test('07 alerts close at equality and reopen once', async () => {
    const id = await fixture('ALERT', [12], 10);
    const open = async () =>
      expect(await ownerRead('/alerts?productId=' + id + '&status=open'), 200);
    for (const q of [3, 1]) expect(await sale(op(q, { productId: id })), 201);
    const first = await open();
    assert.equal(first.length, 1);
    expect(await sale(op(2, { productId: id, type: 'RECEIVE' })), 201);
    assert.equal((await open()).length, 0);
    expect(await sale(op(1, { productId: id })), 201);
    const second = await open();
    assert.equal(second.length, 1);
    assert.notEqual(first[0].id, second[0].id);
  });
  await t.test('08 roles, location, input and origin checks', async () => {
    expect(await call(a, '/inventory'), 401);
    expect(
      await call(a, '/auth/login', {
        method: 'POST',
        body: { username: 'staff', password: 'invalid' },
      }),
      401,
    );
    for (const path of ['/inventory', '/transactions', '/alerts'])
      expect(await call(a, path + '?locationId=2', { cookie: staff }), 403);
    expect(await write('PATCH', '/inventory/1/1', { threshold: 2 }, staff), 403);
    expect(await sale(op(1, { locationId: 2 })), 403);
    expect(await sale(op(0)), 400);
    expect(
      await call(a, '/transactions', {
        method: 'POST',
        cookie: staff,
        site: 'https://other.invalid',
        body: op(1),
      }),
      403,
    );
    assert.equal(await rejectedSocket(null, origin), 401);
    assert.equal(await rejectedSocket(staff, 'https://other.invalid'), 403);
  });
  await t.test(
    '09 create, rename, threshold, adjustment, write-off, archive and reactivate',
    async () => {
      const id = await fixture('CRUD', [3]);
      expect(await write('PATCH', '/products/' + id, { name: 'Replacement' }), 200);
      expect(await write('PATCH', '/inventory/1/' + id, { threshold: 4 }), 200);
      assert.equal(expect(await ownerRead('/alerts?productId=' + id), 200).length, 1);
      expect(await write('DELETE', '/products/' + id), 409);
      expect(
        await sale(
          op(1, { productId: id, type: 'ADJUST', direction: 'increase', reason: 'Counted' }),
          mgr,
        ),
        201,
      );
      expect(await sale(op(4, { productId: id, type: 'WRITE_OFF', reason: 'Damaged' })), 201);
      expect(await write('DELETE', '/inventory/1/' + id), 204);
      expect(await write('DELETE', '/products/' + id), 204);
      assert.equal(expect(await ownerRead('/inventory?productId=' + id), 200).length, 0);
      assert.equal(expect(await ownerRead('/transactions?productId=' + id), 200).length, 3);
      expect(await write('PATCH', '/products/' + id, { archived: false }), 200);
      expect(
        await write('POST', '/inventory', { productId: id, locationId: 1, threshold: 0 }),
        201,
      );
    },
  );
  await t.test('10 cross-replica push, isolation and failed writes stay silent', async () => {
    const f = await feed(b, mgr),
      n = await feed(b, north);
    assert.equal(f.messages[0].instance, 'test-b');
    const r = expect(await sale(op(1), staff, a), 201);
    await until(() => f.messages.some((m) => m.transactionId === r.transactionId));
    const length = f.messages.length;
    expect(await sale(op(99999)), 409);
    await sleep(180);
    assert.equal(f.messages.length, length);
    assert.equal(n.messages.filter((m) => m.type === 'inventory.changed').length, 0);
  });
  await t.test('11 reconnect recovers missed stock and alert state', async () => {
    const f = await feed(b, mgr);
    f.ws.terminate();
    const r = expect(await sale(op(1)), 201);
    const fresh = await feed(b, mgr);
    assert.equal(fresh.messages[0].type, 'ready');
    assert.equal(await balance(1, 1), r.movements[0].after);
    assert.equal(
      expect(await call(b, '/alerts?locationId=1&productId=1', { cookie: mgr }), 200).length,
      1,
    );
  });
  await t.test('12 membership changes and logout affect open sockets', async () => {
    const f = await feed(b, staff),
      u = expect(await call(a, '/auth/me', { cookie: staff }), 200);
    expect(await write('PUT', '/users/' + u.id + '/locations', { locationIds: [] }), 204);
    await until(() => f.messages.some((m) => m.type === 'resync'));
    expect(await call(b, '/inventory?locationId=1', { cookie: staff }), 403);
    const r = expect(await sale(op(1), owner), 201);
    await sleep(150);
    assert(!f.messages.some((x) => x.transactionId === r.transactionId));
    expect(await write('PUT', '/users/' + u.id + '/locations', { locationIds: [1] }), 204);
    const closed = once(f.ws, 'close');
    expect(await call(a, '/auth/logout', { cookie: staff, method: 'POST' }), 204);
    await closed;
    expect(await call(b, '/auth/me', { cookie: staff }), 401);
  });
  await t.test('13 replace an API process; records, session and seed survive', async () => {
    const before = await balance(1, 1);
    await stop(procA);
    await start(18171, 'test-a-replaced');
    assert.equal(await balance(1, 1), before);
    assert(
      expect(await ownerRead('/transactions?locationId=1'), 200).some((x) => x.id === proofId),
    );
    assert.equal((await ownerRead('/auth/me')).instance, 'test-a-replaced');
  });
});
