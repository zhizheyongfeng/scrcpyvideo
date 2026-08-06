// WebSocket signaling client for the control page.
// Talks the same JSON protocol as tv-app/SignalingServer.
export class Signaling {
  constructor(url, handlers) {
    this.url = url;
    this.handlers = handlers;
    this.ws = null;
    this.clientId = null;
    this.role = null;
    this.connected = false;
    this.queue = [];       // pending messages before hello handshake
  }

  connect(nickname) {
    return new Promise((resolve, reject) => {
      let settled = false;
      this.ws = new WebSocket(this.url);
      this.ws.onopen = () => {
        this.connected = true;
        this._send({ type: 'hello', nickname, role: 'client' });
      };
      this.ws.onmessage = (ev) => {
        let msg;
        try { msg = JSON.parse(ev.data); } catch { return; }
        if (msg.type === 'welcome') {
          this.clientId = msg.clientId;
          this.role = msg.role;
          if (!settled) { settled = true; resolve(msg.state); }
          for (const p of this.queue) this._send(p);
          this.queue = [];
        }
        if (this.handlers[msg.type]) this.handlers[msg.type](msg);
      };
      this.ws.onerror = () => {
        if (!settled) { settled = true; reject(new Error('WebSocket 连接失败')); }
      };
      this.ws.onclose = () => {
        this.connected = false;
        if (!settled) { settled = true; reject(new Error('WebSocket 已关闭')); }
        if (this.handlers.close) this.handlers.close();
      };
    });
  }

  _send(obj) {
    if (this.connected) this.ws.send(JSON.stringify(obj));
    else this.queue.push(obj);
  }

  requestCast() { this._send({ type: 'request_cast' }); }
  cancelRequest() { this._send({ type: 'cancel_request' }); }
  acceptAll() { this._send({ type: 'accept_all' }); }
  rejectAll() { this._send({ type: 'reject_all' }); }
  giveUp() { this._send({ type: 'give_up' }); }
  stopCast() { this._send({ type: 'stop_cast' }); }
  castStarted() { this._send({ type: 'cast_started' }); }
  sendWebRTC(payload) { this._send({ type: 'webrtc', ...payload }); }
}
