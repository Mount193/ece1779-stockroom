const $ = (sel) => document.querySelector(sel);
const area = ['stock', 'history', 'alerts', 'manage'];
const title = {
  stock: 'Inventory',
  history: 'Transaction history',
  alerts: 'Stock alerts',
  manage: 'Management',
};
const pageSize = 20;
let user,
  tab = 'stock',
  offset = 0,
  socket,
  timer,
  version = 0,
  users = [],
  retry;
const el = (tag, text) => Object.assign(document.createElement(tag), { textContent: text ?? '' });
function message(text = '', error = false) {
  const box = user ? $('#msg') : $('#loginMsg');
  box.textContent = text;
  box.classList.toggle('error', error);
}
async function api(path, method = 'GET', body) {
  const r = await fetch('/api' + path, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!r.ok) {
    const data = await r.json().catch(() => ({}));
    if (r.status === 401 && user) signedOut();
    throw Error(data.error || 'Request failed (' + r.status + ')');
  }
  return r.status === 204 ? null : r.json();
}
function choices(select, entries, empty) {
  const old = select.value;
  select.replaceChildren(...entries.map(([value, name]) => new Option(name, String(value))));
  if (empty) select.prepend(new Option(empty, ''));
  if ([...select.options].some((o) => o.value === old)) select.value = old;
}
function table(id, labels, rows) {
  const target = $(id);
  target.replaceChildren();
  if (!rows.length) {
    target.append(Object.assign(el('p', 'No matching records.'), { className: 'empty' }));
    return;
  }
  const wrap = el('div');
  wrap.className = 'tablewrap';
  const t = el('table'),
    head = t.createTHead().insertRow(),
    body = t.createTBody();
  labels.forEach((l) => head.append(el('th', l)));
  rows.forEach((cols) => {
    const row = body.insertRow();
    cols.forEach((c) => row.append(el('td', c)));
  });
  wrap.append(t);
  target.append(wrap);
}
const fmt = (t) => (t ? new Date(t).toLocaleString() : 'Open');
function showTab(name) {
  tab = name;
  offset = 0;
  for (const t of area) $('#' + t).hidden = t !== tab;
  for (const b of $('#tabs').children) b.classList.toggle('active', b.dataset.tab === tab);
  $('#title').textContent = title[tab];
  $('#pager').hidden = tab === 'manage';
  message();
  refresh().catch((e) => message(e.message, true));
}
function movementOptions() {
  const f = $('#movement'),
    op = f.elements.type.value;
  $('#destLabel').hidden = op !== 'TRANSFER';
  $('#dirLabel').hidden = op !== 'ADJUST';
  f.elements.reason.required = op === 'ADJUST';
}
async function refresh() {
  const token = ++version;
  if (!user) return;
  if (tab === 'manage') {
    const products = await api('/products');
    const people = user.role === 'owner' ? await api('/users') : [];
    if (token !== version) return;
    for (const name of ['#productForm', '#stockForm'])
      choices(
        $(name).elements.productId,
        products.map((p) => [p.id, p.sku + ' · ' + p.name + (p.archived ? ' (archived)' : '')]),
      );
    users = people.filter((u) => u.role !== 'owner');
    choices(
      $('#accessForm').elements.userId,
      users.map((u) => [u.id, u.username]),
    );
    renderAccess();
    return;
  }
  const query = new URLSearchParams({
    locationId: $('#location').value,
    offset,
    limit: pageSize + 1,
  });
  if (tab === 'stock') {
    query.set('q', $('#search').value);
    query.set('lowOnly', $('#lowOnly').checked);
  }
  if (tab === 'alerts') query.set('status', $('#alertState').value);
  const path = { stock: 'inventory', history: 'transactions', alerts: 'alerts' }[tab];
  const data = await api('/' + path + '?' + query);
  if (token !== version) return;
  const rows = data.slice(0, pageSize);
  $('#prev').disabled = offset === 0;
  $('#next').disabled = data.length <= pageSize;
  $('#page').textContent = 'Page ' + (1 + offset / pageSize);
  if (tab === 'stock') {
    table(
      '#stockList',
      ['SKU', 'Product', 'Store', 'On hand', 'Threshold', 'Status'],
      rows.map((r) => [
        r.sku,
        r.name,
        r.location,
        r.quantity,
        r.threshold,
        r.low ? 'Low' : 'In stock',
      ]),
    );
    choices(
      $('#stockChoice'),
      rows.map((r) => [r.productId + ':' + r.locationId, r.sku + ' · ' + r.location]),
    );
  } else if (tab === 'history') {
    table(
      '#historyList',
      [
        'Transaction',
        'Time',
        'User',
        'Operation',
        'SKU',
        'Store',
        'Change',
        'Before → after',
        'Reason',
      ],
      rows.map((r) => [
        r.id,
        fmt(r.time),
        r.actor,
        r.type,
        r.sku,
        r.location,
        r.delta,
        r.before + ' → ' + r.after,
        r.reason,
      ]),
    );
  } else {
    table(
      '#alertList',
      ['Alert', 'SKU', 'Store', 'Current stock', 'Threshold', 'Opened', 'Recovered'],
      rows.map((r) => [
        r.id,
        r.sku,
        r.location,
        r.quantity,
        r.threshold,
        fmt(r.opened),
        fmt(r.closed),
      ]),
    );
  }
}
function renderAccess() {
  const box = $('#accessLocations');
  box.replaceChildren(el('legend', 'Allowed locations'));
  const target = users.find((u) => u.id === Number($('#accessForm').elements.userId.value));
  for (const loc of user.locations) {
    const input = el('input');
    input.type = 'checkbox';
    input.value = loc.id;
    input.checked = !!target?.locations.includes(loc.id);
    const label = el('label');
    label.className = 'check';
    label.append(input, document.createTextNode(loc.name));
    box.append(label);
  }
}
function configure() {
  $('#who').textContent = user.username + ' · ' + user.role;
  $('#tabs [data-tab=manage]').hidden = user.role === 'staff';
  $('#catalog').hidden = $('#access').hidden = user.role !== 'owner';
  const locs = user.locations.map((l) => [l.id, l.name]);
  choices($('#location'), locs, 'All permitted stores');
  choices($('#stockForm').elements.locationId, locs);
  choices($('#movement').elements.toLocationId, locs);
  const types = [
    'RECEIVE',
    'SALE',
    'WRITE_OFF',
    ...(user.role === 'staff' ? [] : ['ADJUST', 'TRANSFER']),
  ];
  choices(
    $('#movement').elements.type,
    types.map((t) => [t, t.replace('_', ' ')]),
  );
  movementOptions();
}
function connect() {
  if (!user) return;
  const w = new WebSocket(
    (location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + '/ws',
  );
  socket = w;
  w.onmessage = async (ev) => {
    if (w !== socket || !user) return;
    try {
      const m = JSON.parse(ev.data);
      if (m.type === 'ready') $('#connection').textContent = 'Live · ' + m.instance;
      if (m.type === 'resync' || m.type === 'ready') {
        const updated = await api('/auth/me');
        if (w !== socket) return;
        user = updated;
        configure();
      }
      await refresh();
    } catch (e) {
      message(e.message, true);
    }
  };
  w.onclose = () => {
    if (w === socket && user) {
      $('#connection').textContent = 'Reconnecting…';
      timer = setTimeout(async () => {
        try {
          const updated = await api('/auth/me');
          if (w !== socket) return;
          user = updated;
        } catch {
          if (!user) return;
        }
        connect();
      }, 1200);
    }
  };
}
async function signedIn(u) {
  user = u;
  $('#login').hidden = true;
  $('#workspace').hidden = false;
  $('#loginMsg').textContent = '';
  configure();
  showTab('stock');
  connect();
}
function signedOut() {
  user = null;
  version++;
  retry = null;
  clearTimeout(timer);
  const w = socket;
  socket = null;
  w?.close();
  $('#workspace').hidden = true;
  $('#login').hidden = false;
  $('#loginForm').elements.password.value = '';
  $('#msg').textContent = '';
}
function formHandler(id, fn) {
  $(id).addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = e.currentTarget,
      b = f.querySelector('button');
    b.disabled = true;
    try {
      await fn(f);
    } catch (err) {
      message(err.message, true);
    } finally {
      b.disabled = false;
    }
  });
}
formHandler('#loginForm', async (f) =>
  signedIn(await api('/auth/login', 'POST', Object.fromEntries(new FormData(f)))),
);
$('#logout').onclick = async () => {
  try {
    await api('/auth/logout', 'POST');
    signedOut();
  } catch (e) {
    message(e.message, true);
  }
};
for (const b of $('#tabs').children) b.onclick = () => showTab(b.dataset.tab);
for (const id of ['#search', '#lowOnly', '#location', '#alertState'])
  $(id).addEventListener(id === '#search' ? 'input' : 'change', () => {
    offset = 0;
    refresh().catch((e) => message(e.message, true));
  });
for (const [id, step] of [
  ['#prev', -1],
  ['#next', 1],
])
  $(id).onclick = () => {
    offset = Math.max(0, offset + step * pageSize);
    refresh().catch((e) => message(e.message, true));
  };
$('#movement').elements.type.onchange = movementOptions;
formHandler('#movement', async (f) => {
  const [productId, locationId] = $('#stockChoice').value.split(':').map(Number);
  const b = {
    productId,
    locationId,
    type: f.elements.type.value,
    quantity: Number(f.elements.quantity.value),
    reason: f.elements.reason.value,
  };
  if (b.type === 'TRANSFER') b.toLocationId = Number(f.elements.toLocationId.value);
  if (b.type === 'ADJUST') b.direction = f.elements.direction.value;
  const key = JSON.stringify(b);
  if (retry?.key !== key) retry = { key, id: crypto.randomUUID() };
  const r = await api('/transactions', 'POST', { ...b, requestId: retry.id });
  retry = null;
  message('Recorded transaction #' + r.transactionId + '.');
  await refresh();
});
formHandler('#productForm', async (f) => {
  const { action, productId, name, sku } = Object.fromEntries(new FormData(f));
  if (action === 'create') await api('/products', 'POST', { name, sku });
  else if (action === 'archive') await api('/products/' + productId, 'DELETE');
  else
    await api(
      '/products/' + productId,
      'PATCH',
      action === 'restore' ? { archived: false } : { name },
    );
  message('Product saved.');
  await refresh();
});
formHandler('#stockForm', async (f) => {
  const { action, productId, locationId, threshold } = Object.fromEntries(new FormData(f)),
    url = '/inventory/' + locationId + '/' + productId;
  if (action === 'add')
    await api('/inventory', 'POST', { productId, locationId, threshold: Number(threshold) });
  else if (action === 'archive') await api(url, 'DELETE');
  else await api(url, 'PATCH', { threshold: Number(threshold) });
  message('Stock record saved.');
  await refresh();
});
$('#accessForm').elements.userId.onchange = renderAccess;
formHandler('#accessForm', async (f) => {
  const ids = [...$('#accessLocations').querySelectorAll('input:checked')].map((b) =>
    Number(b.value),
  );
  await api('/users/' + f.elements.userId.value + '/locations', 'PUT', { locationIds: ids });
  message('Access saved.');
  await refresh();
});
api('/auth/me')
  .then(signedIn)
  .catch(() => {});
