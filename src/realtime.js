import http from 'node:http';
import pg from 'pg';
import { WebSocketServer, WebSocket } from 'ws';
import { actor } from './access.js';
import { connection } from './db.js';

export async function realtime({ server, session, store, origin, instance }) {
  const wss = new WebSocketServer({ noServer: true, maxPayload: 1024 });
  let listener,
    reconnectTimer,
    stopping = false,
    online = false;
  function send(ws, data) {
    if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(data));
  }
  function reject(socket, status) {
    socket.end('HTTP/1.1 ' + status + '\r\nConnection: close\r\n\r\n');
  }
  const getSession = (sid) =>
    new Promise((resolve, reject) => store.get(sid, (err, s) => (err ? reject(err) : resolve(s))));
  async function dispatch(event) {
    for (const ws of wss.clients) {
      if (event.type === 'access.changed' && ws.userId !== event.userId) continue;
      try {
        const saved = await getSession(ws.sid);
        if (!saved?.userId) {
          ws.close(1008, 'Session ended');
          continue;
        }
        const user = await actor(saved.userId);
        if (event.type === 'access.changed') {
          send(ws, { type: 'resync' });
          continue;
        }
        if (user.locations.some((l) => l.id === event.locationId)) send(ws, event);
      } catch {
        ws.close(1011, 'Reconnect');
      }
    }
  }
  async function connect() {
    const client = new pg.Client({
      ...connection(),
      application_name: 'inventory-listener-' + instance,
    });
    listener = client;
    let disconnected = false;
    function lost() {
      if (disconnected || stopping || client !== listener) return;
      disconnected = true;
      online = false;
      for (const ws of wss.clients) ws.close(1012, 'Resubscribe');
      client.end().catch(() => {});
      reconnectTimer = setTimeout(() => connect().catch(() => {}), 1000);
    }
    client.on('error', lost);
    client.on('end', lost);
    client.on('notification', (msg) => {
      try {
        void dispatch(JSON.parse(msg.payload));
      } catch {}
    });
    try {
      await client.connect();
      await client.query('LISTEN inventory_events');
      online = true;
    } catch (err) {
      lost();
      throw err;
    }
  }
  await connect();
  server.on('upgrade', (req, socket, head) => {
    socket.on('error', () => {});
    if (req.url !== '/ws' || req.headers.origin !== origin) return reject(socket, '403 Forbidden');
    if (!online) return reject(socket, '503 Service Unavailable');
    session(req, new http.ServerResponse(req), async (err) => {
      if (err || !req.session?.userId) return reject(socket, '401 Unauthorized');
      try {
        const user = await actor(req.session.userId);
        if (!online) return reject(socket, '503 Service Unavailable');
        wss.handleUpgrade(req, socket, head, (ws) => {
          ws.sid = req.sessionID;
          ws.userId = user.id;
          ws.alive = true;
          ws.on('pong', () => {
            ws.alive = true;
          });
          ws.on('error', () => {});
          ws.on('message', () => ws.close(1008, 'Read-only channel'));
          send(ws, { type: 'ready', instance });
        });
      } catch {
        reject(socket, '401 Unauthorized');
      }
    });
  });
  const heartbeat = setInterval(async () => {
    for (const ws of wss.clients) {
      if (!ws.alive) {
        ws.terminate();
        continue;
      }
      ws.alive = false;
      ws.ping();
      try {
        if (!(await getSession(ws.sid))?.userId) ws.close(1008, 'Session ended');
      } catch {
        ws.close(1011, 'Reconnect');
      }
    }
  }, 25000);
  return {
    ready: () => online,
    async close() {
      stopping = true;
      clearTimeout(reconnectTimer);
      clearInterval(heartbeat);
      for (const ws of wss.clients) ws.terminate();
      wss.close();
      await listener?.end().catch(() => {});
    },
  };
}
