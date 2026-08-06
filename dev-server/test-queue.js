// Headless test of the signaling + queue state machine.
// Spawns: 1 receiver + clients A, B, C and drives the takeover scenarios.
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
    this.ws.on('message', (d) => this.msgs.push(JSON.parse(d.toString())));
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

const results = { state: { owner: null, queue: [] } };
let current = null;

await (async () => {
  console.log('== 空场：A 请求应直接获权 ==');
  const tv = new Client('TV', 'receiver');
  await tv.waitFor('welcome');
  const a = new Client('A');
  await a.waitFor('welcome');
  await sleep(100);
  a.send({ type: 'request_cast' });
  await a.waitFor('granted');
  check('A 收到 granted', true);
  a.send({ type: 'cast_started' });
  await sleep(150);
  check('A 成为 owner', a.lastState().owner?.clientId === a.ws.clientId || a.lastState()?.owner?.nickname === 'A');

  console.log('== B、C 请求排队 ==');
  const b = new Client('B');
  const c = new Client('C');
  await b.waitFor('welcome');
  await c.waitFor('welcome');
  await sleep(100);
  b.send({ type: 'request_cast' });
  c.send({ type: 'request_cast' });
  await sleep(200);
  let st = a.lastState();
  check('队列里有 B、C', st.queue.length === 2);
  check('A 仍是 owner', st.owner?.nickname === 'A');

  console.log('== B 取消请求 ==');
  b.send({ type: 'cancel_request' });
  await sleep(200);
  st = a.lastState();
  check('队列只剩 C', st.queue.length === 1 && st.queue[0].nickname === 'C');

  console.log('== A 同意接管，应授权给最早未取消者 C ==');
  a.send({ type: 'accept_all' });
  await sleep(150);
  check('C 收到 granted', c.msgs.some((m) => m.type === 'granted'));
  check('B 未收到 granted', !b.msgs.some((m) => m.type === 'granted'));
  c.send({ type: 'cast_started' });
  await sleep(200);
  st = a.lastState();
  check('C 成为新 owner', st.owner?.nickname === 'C');
  check('A 收到 dethroned', a.msgs.some((m) => m.type === 'dethroned'));

  console.log('== C 停止投屏，空队列回空闲 ==');
  c.send({ type: 'stop_cast' });
  await sleep(200);
  st = a.lastState();
  check('owner 为空', st.owner === null);

  console.log('== 空场时 D 请求应被直接授权 ==');
  const d = new Client('D');
  await d.waitFor('welcome');
  await sleep(100);
  d.send({ type: 'request_cast' });
  await sleep(150);
  check('D 收到 granted（空场自动授权）', d.msgs.some((m) => m.type === 'granted'));

  console.log('== 全部拒绝清空队列 ==');
  d.send({ type: 'cast_started' });
  await sleep(200);
  const e = new Client('E');
  await e.waitFor('welcome');
  await sleep(100);
  e.send({ type: 'request_cast' });
  await sleep(150);
  st = d.lastState();
  check('E 进入队列（D 是 owner）', st.queue.length === 1 && st.queue[0].nickname === 'E');
  d.send({ type: 'reject_all' });
  await sleep(150);
  check('E 收到 rejected', e.msgs.some((m) => m.type === 'rejected'));
  st = d.lastState();
  check('队列清空', st.queue.length === 0);

  tv.close(); a.close(); b.close(); c.close(); d.close(); e.close();
})().then(() => {
  console.log(`\n结果：${pass} 通过，${fail} 失败`);
  process.exit(fail ? 1 : 0);
}).catch((e) => { console.error('测试出错：', e); process.exit(1); });
