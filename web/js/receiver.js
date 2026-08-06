// Dev "TV" receiver: answers WebRTC offers, renders the incoming stream to
// a <video>. Mirrors tv-app/CastReceiver. Same signaling protocol as clients,
// but with role:'receiver'.
const video = document.getElementById('video');
const statusEl = document.getElementById('status');
const ownerEl = document.getElementById('owner');
const queueEl = document.getElementById('queue');

let ws = null;
let pc = null;
let activePeer = null;
let lastState = null;

function status(text, kind) {
  statusEl.textContent = text;
  statusEl.className = kind || '';
}

function renderState(s) {
  lastState = s;
  ownerEl.textContent = s.owner ? `${s.owner.nickname} 正在投屏` : '空闲';
  const others = (s.queue || []).filter((q) => q.clientId !== activePeer);
  queueEl.innerHTML = others.length
    ? others.map((q) => `<div>· ${q.nickname}（等待中）</div>`).join('')
    : '<div class="muted">无排队请求</div>';
}

function send(obj) { ws.send(JSON.stringify(obj)); }

function teardownPc() {
  if (pc) {
    pc.onicecandidate = null;
    pc.ontrack = null;
    pc.onconnectionstatechange = null;
    try { pc.close(); } catch { /* ignore */ }
    pc = null;
  }
  video.srcObject = null;
}

function createPc(peerId) {
  teardownPc();
  activePeer = peerId;
  pc = new RTCPeerConnection({ iceServers: [] });
  pc.ontrack = (e) => { video.srcObject = e.streams[0]; };
  pc.onicecandidate = (e) => {
    if (e.candidate) send({ type: 'webrtc', ice: e.candidate.toJSON() });
  };
  pc.onconnectionstatechange = () => {
    const st = pc.connectionState;
    if (st === 'connected') status(`已连接：${activePeer}`, 'ok');
    else if (st === 'failed') { status('连接断开', 'err'); teardownPc(); }
    else if (st === 'disconnected') status('连接不稳定…', 'err');
  };
  status('等待投屏信号…', 'muted');
}

function handleSignaling(msg) {
  if (!pc) return;
  if (msg.sdp) {
    if (msg.sdp.type === 'offer') {
      (async () => {
        await pc.setRemoteDescription(msg.sdp);
        const answer = await pc.createAnswer();
        await pc.setLocalDescription(answer);
        send({ type: 'webrtc', sdp: answer });
      })().catch((e) => status(`应答失败: ${e.message}`, 'err'));
    }
  } else if (msg.ice) {
    try { pc.addIceCandidate(new RTCIceCandidate(msg.ice)); } catch { /* harmless */ }
  }
}

function connect() {
  ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/signal`);
  ws.onopen = () => send({ type: 'hello', nickname: '电视', role: 'receiver' });
  ws.onmessage = (ev) => {
    let msg;
    try { msg = JSON.parse(ev.data); } catch { return; }
    switch (msg.type) {
      case 'welcome':
        status('电视接收端已就绪', 'ok');
        renderState(msg.state);
        break;
      case 'queue_update':
        renderState(msg.state);
        break;
      case 'start_webrtc':
        createPc(msg.peerId);
        renderState(lastState || { owner: null, queue: [] });
        status(`正在接收 ${msg.nickname} 的投屏信号…`, 'muted');
        break;
      case 'webrtc':
        handleSignaling(msg);
        break;
    }
  };
  ws.onclose = () => {
    status('连接已断开，正在重连…', 'err');
    setTimeout(connect, 2000);
  };
  ws.onerror = () => { /* handled by onclose */ };
}

connect();
