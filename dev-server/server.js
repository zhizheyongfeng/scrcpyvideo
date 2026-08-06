// LANCast dev server.
// Serves web/ over HTTPS, runs the WebSocket signaling hub, and mirrors the
// authoritative cast-queue state machine that the Android TV app will own.
//
// Roles:
//   receiver  - one browser tab acting as the "TV" (receiver.html)
//   client    - PC browser tabs acting as senders/controllers (index.html)
//
// Protocol (JSON text frames):
//   C->S: hello{nickname,role}, request_cast, cancel_request, accept_all,
//         stop_cast, cast_started, webrtc{sdp|ice}
//   S->C: welcome{clientId,state}, queue_update{owner,queue}, granted,
//         timeout, dethroned, grant_expired, start_webrtc{peerId},
//         webrtc{sdp|ice}   (relayed between granted client and receiver)

import { createServer } from 'node:https';
import { readFileSync, existsSync, statSync } from 'node:fs';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer, WebSocket } from 'ws';

const PORT = process.env.PORT || 8443;
const WEB_ROOT = fileURLToPath(new URL('../web/', import.meta.url));
const CERT_DIR = fileURLToPath(new URL('./cert/', import.meta.url));

const REQUEST_TIMEOUT_MS = 60_000; // waiting for the owner to respond
const GRANT_TIMEOUT_MS = 10_000;   // waiting for the granted client to connect

// ---------------------------------------------------------------- HTTP/HTTPS
const mime = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

function serveStatic(req, res) {
  let urlPath = decodeURIComponent((req.url || '/').split('?')[0]);
  if (urlPath === '/') urlPath = '/index.html';
  if (urlPath === '/cert.cer') {
    res.writeHead(200, {
      'Content-Type': 'application/x-x509-ca-cert',
      'Content-Disposition': 'attachment; filename="lancast-dev.cer"',
    });
    res.end(readFileSync(join(CERT_DIR, 'cert.pem')));
    return;
  }
  const filePath = normalize(join(WEB_ROOT, urlPath));
  if (!filePath.startsWith(WEB_ROOT) || !existsSync(filePath) || statSync(filePath).isDirectory()) {
    res.writeHead(404).end('Not found');
    return;
  }
  const type = mime[extname(filePath).toLowerCase()] || 'application/octet-stream';
  res.writeHead(200, { 'Content-Type': type });
  res.end(readFileSync(filePath));
}

const httpsServer = createServer(
  {
    cert: readFileSync(join(CERT_DIR, 'cert.pem')),
    key: readFileSync(join(CERT_DIR, 'key.pem')),
  },
  serveStatic,
);

// ------------------------------------------------------------ State machine
// Mirrors tv-app CastQueue. Authoritative; single-threaded in Node.
const clients = new Map(); // clientId -> { ws, nickname, role, queueSeq }
const state = {
  owner: null,        // { clientId, nickname } | null
  queue: [],          // [{ clientId, nickname, ts }] FIFO
  pendingGrant: null, // clientId | null
  timeoutTimer: null,
  grantTimer: null,
};
let receiverWs = null;
let seq = 0;

function broadcastQueue() {
  const msg = JSON.stringify({
    type: 'queue_update',
    state: { owner: state.owner, queue: state.queue, pendingGrant: state.pendingGrant },
  });
  for (const c of clients.values()) if (c.ws.readyState === WebSocket.OPEN) c.ws.send(msg);
  if (receiverWs && receiverWs.readyState === WebSocket.OPEN) receiverWs.send(msg);
}

function clearTimeoutTimer() {
  if (state.timeoutTimer) { clearTimeout(state.timeoutTimer); state.timeoutTimer = null; }
}
function clearGrantTimer() {
  if (state.grantTimer) { clearTimeout(state.grantTimer); state.grantTimer = null; }
}

function grantNext() {
  // Grant the earliest still-connected requester; the rest keep queuing.
  while (state.queue.length) {
    const req = state.queue.shift();
    if (!clients.has(req.clientId)) continue; // requester went away
    state.pendingGrant = req.clientId;
    const c = clients.get(req.clientId);
    c.ws.send(JSON.stringify({ type: 'granted' }));
    if (receiverWs && receiverWs.readyState === WebSocket.OPEN) {
      receiverWs.send(JSON.stringify({ type: 'start_webrtc', peerId: req.clientId, nickname: req.nickname }));
    }
    clearGrantTimer();
    state.grantTimer = setTimeout(onGrantTimeout, GRANT_TIMEOUT_MS);
    broadcastQueue(); // surface pendingGrant so every client sees the granting state
    return req;
  }
  state.pendingGrant = null;
  broadcastQueue();
  return null;
}

function onGrantTimeout() {
  state.grantTimer = null;
  const expired = state.pendingGrant;
  state.pendingGrant = null;
  if (expired && clients.has(expired)) {
    clients.get(expired).ws.send(JSON.stringify({ type: 'grant_expired' }));
  }
  grantNext(); // auto-promote the next queued requester
}

function onOwnerGone() {
  state.owner = null;
  clearTimeoutTimer();
  grantNext();
}

function onRequestTimeout() {
  state.timeoutTimer = null;
  const queued = state.queue.slice();
  state.queue = [];
  for (const req of queued) {
    if (clients.has(req.clientId)) {
      clients.get(req.clientId).ws.send(JSON.stringify({ type: 'timeout' }));
    }
  }
  broadcastQueue();
}

// ---------------------------------------------------------------- WebSocket
const wss = new WebSocketServer({ server: httpsServer, path: '/signal' });

wss.on('connection', (ws) => {
  const clientId = `c${++seq}`;
  let nickname = 'unknown';
  let role = 'client';
  let myOwnerCycle = false;

  const send = (obj) => { if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(obj)); };

  ws.on('message', (raw) => {
    let msg;
    try { msg = JSON.parse(raw.toString()); } catch { return; }

    switch (msg.type) {
      case 'hello': {
        nickname = (msg.nickname || 'PC').slice(0, 24);
        role = msg.role === 'receiver' ? 'receiver' : 'client';
        if (role === 'receiver') {
          receiverWs = ws;
          send({ type: 'welcome', clientId, role, state: { owner: state.owner, queue: state.queue } });
        } else {
          clients.set(clientId, { ws, nickname, role });
          send({ type: 'welcome', clientId, role, state: { owner: state.owner, queue: state.queue } });
        }
        broadcastQueue();
        break;
      }

      case 'request_cast': {
        if (role !== 'client') break;
        if (state.owner?.clientId === clientId || state.pendingGrant === clientId) break;
        if (state.queue.some((q) => q.clientId === clientId)) break;
        state.queue.push({ clientId, nickname, ts: Date.now() });
        if (state.owner === null) {
          // Empty room: grant immediately, no need to wait for a human to accept.
          clearTimeoutTimer();
          grantNext();
        } else if (!state.timeoutTimer) {
          state.timeoutTimer = setTimeout(onRequestTimeout, REQUEST_TIMEOUT_MS);
        }
        broadcastQueue();
        break;
      }

      case 'cancel_request': {
        if (role !== 'client') break;
        state.queue = state.queue.filter((q) => q.clientId !== clientId);
        if (!state.queue.length) clearTimeoutTimer();
        broadcastQueue();
        break;
      }

      case 'accept_all': {
        if (role !== 'client') break;
        clearTimeoutTimer();
        if (state.queue.length) grantNext(); else broadcastQueue();
        break;
      }

      case 'reject_all': {
        if (role !== 'client') break;
        clearTimeoutTimer();
        const queued = state.queue.slice();
        state.queue = [];
        for (const req of queued) {
          if (clients.has(req.clientId)) {
            clients.get(req.clientId).ws.send(JSON.stringify({ type: 'rejected' }));
          }
        }
        broadcastQueue();
        break;
      }

      case 'stop_cast': {
        if (state.owner?.clientId === clientId) onOwnerGone();
        break;
      }

      case 'give_up': {
        if (state.pendingGrant !== clientId) break;
        state.pendingGrant = null;
        clearGrantTimer();
        grantNext();
        break;
      }

      case 'cast_started': {
        if (state.pendingGrant !== clientId) break;
        clearGrantTimer();
        const old = state.owner;
        state.owner = { clientId, nickname };
        state.pendingGrant = null;
        if (old && clients.has(old.clientId)) {
          clients.get(old.clientId).ws.send(JSON.stringify({ type: 'dethroned' }));
        }
        myOwnerCycle = true;
        broadcastQueue();
        break;
      }

      case 'webrtc': {
        // Relay SDP/ICE between the active peer and the receiver.
        const activePeerId = state.pendingGrant || state.owner?.clientId || null;
        if (role === 'client' && activePeerId === clientId && receiverWs?.readyState === WebSocket.OPEN) {
          const out = { type: 'webrtc', from: clientId };
          if (msg.sdp) out.sdp = msg.sdp;
          if (msg.ice) out.ice = msg.ice;
          receiverWs.send(JSON.stringify(out));
        } else if (role === 'receiver') {
          const targetId = state.pendingGrant || state.owner?.clientId;
          if (targetId && clients.has(targetId)) {
            const out = { type: 'webrtc', from: 'receiver' };
            if (msg.sdp) out.sdp = msg.sdp;
            if (msg.ice) out.ice = msg.ice;
            clients.get(targetId).ws.send(JSON.stringify(out));
          }
        }
        break;
      }
    }
  });

  const onClose = () => {
    if (role === 'receiver') {
      if (receiverWs === ws) receiverWs = null;
      return;
    }
    clients.delete(clientId);
    if (state.owner?.clientId === clientId) {
      onOwnerGone();
    } else {
      const wasPending = state.pendingGrant === clientId;
      state.pendingGrant = null;
      state.queue = state.queue.filter((q) => q.clientId !== clientId);
      if (!state.queue.length) clearTimeoutTimer();
      if (wasPending) { clearGrantTimer(); grantNext(); }
      broadcastQueue();
    }
  };
  ws.on('close', onClose);
  ws.on('error', onClose);
});

httpsServer.listen(PORT, '0.0.0.0', () => {
  console.log(`LANCast dev server: https://0.0.0.0:${PORT}`);
  console.log(`  control page  : https://<your-lan-ip>:${PORT}/`);
  console.log(`  dev receiver  : https://<your-lan-ip>:${PORT}/receiver.html`);
});
