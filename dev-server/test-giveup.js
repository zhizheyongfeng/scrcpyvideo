// Headless test: granted client gives up (cancels the screen picker) →
// server promotes the next queued requester instead of waiting 10s.
import WebSocket from 'ws';

const URL = 'wss://127.0.0.1:8443/signal';
const KEY = { rejectUnauthorized: false };

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let pass = 0;
let fail = 0;
function check(name, cond) {
  if (cond) { pass++; console.log(`  ✓ ${name}`); }
  else { fail++; console.log(`  ✗ ${name}`); }
}

class Client {
  constructor(name, role = 'client') {
    this.name = name;
    this.msgs = [];
    this.ws = new WebSocket(URL, KEY);
    this.ws.on('message', (d) => {
      const m = JSON.parse(d.toString());
      if (m.type === 'welcome') this.clientId = m.clientId;
      this.msgs.push(m);
    });
    this.ws.on('open', () => this.send({ type: 'hello', nickname: name, role }));
  }
  send(o) { this.ws.send(JSON.stringify(o)); }
  waitFor(type, timeout = 5000) {
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error(`${this.name}: no ${type}`)), timeout);
      const iv = setInterval(() => {
        const m = this.msgs.find((x) => x.type === type);
        if (m) { clearTimeout(t); clearInterval(iv); resolve(m); }
      }, 20);
    });
  }
  lastState() {
    const u = [...this.msgs].reverse().find((m) => m.type === 'queue_update' || m.type === 'welcome');
    return u?.state;
  }
  close() { try { this.ws.close(); } catch { /* ignore */ } }
}

await (async () => {
  console.log('== A 成为 owner，B、C 排队 ==');
  const tv = new Client('TV', 'receiver');
  await tv.waitFor('welcome');
  const a = new Client('A');
  await a.waitFor('welcome');
  await sleep(100);
  a.send({ type: 'request_cast' });
  await a.waitFor('granted');
  a.send({ type: 'cast_started' });
  await sleep(150);
  check('A 成为 owner', a.lastState().owner?.nickname === 'A');

  const b = new Client('B');
  const c = new Client('C');
  await b.waitFor('welcome');
  await c.waitFor('welcome');
  await sleep(100);
  b.send({ type: 'request_cast' });
  c.send({ type: 'request_cast' });
  await sleep(200);
  let st = a.lastState();
  check('队列有 B、C', st.queue.length === 2);

  console.log('== A 同意 → B 获权 → B give_up → C 应被授权 ==');
  a.send({ type: 'accept_all' });
  await sleep(150);
  check('B 收到 granted', b.msgs.some((m) => m.type === 'granted'));
  st = b.lastState();
  check('B 是 pendingGrant', st.pendingGrant === b.clientId);

  b.send({ type: 'give_up' });
  await sleep(200);
  check('C 收到 granted（跳过 B 后 promote）', c.msgs.some((m) => m.type === 'granted'));
  st = c.lastState();
  check('C 是 pendingGrant', st.pendingGrant === c.clientId);
  check('B 未收到 grant_expired', !b.msgs.some((m) => m.type === 'grant_expired'));

  c.send({ type: 'cast_started' });
  await sleep(200);
  st = a.lastState();
  check('C 成为 owner', st.owner?.nickname === 'C');

  tv.close(); a.close(); b.close(); c.close();
})().then(() => {
  console.log(`\n结果：${pass} 通过，${fail} 失败`);
  process.exit(fail ? 1 : 0);
}).catch((e) => { console.error('测试出错：', e); process.exit(1); });
