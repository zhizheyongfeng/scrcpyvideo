// Page controller: wires Signaling + WebRtcSender to the DOM, derives the
// client's role from server state and renders the takeover-queue UI.
import { Signaling } from './signaling.js';
import { WebRtcSender } from './webrtc-sender.js';

const $ = (id) => document.getElementById(id);

const els = {
  certNotice: $('certNotice'),
  connectPanel: $('connectPanel'),
  nickname: $('nickname'),
  connectBtn: $('connectBtn'),
  mainPanel: $('mainPanel'),
  roleBadge: $('roleBadge'),
  castBtn: $('castBtn'),
  waitingPanel: $('waitingPanel'),
  cancelBtn: $('cancelBtn'),
  stopBtn: $('stopBtn'),
  streamingMsg: $('streamingMsg'),
  noticeArea: $('noticeArea'),
  ownerPanel: $('ownerPanel'),
  ownerTitle: $('ownerTitle'),
  queueList: $('queueList'),
  acceptBtn: $('acceptBtn'),
  rejectBtn: $('rejectBtn'),
};

let sig = null;
let sender = null;
let state = null; // latest server state { owner, queue, pendingGrant }
let myRole = 'idle'; // idle | waiting | granting | owner

// ------------------------------------------------------------ secure context
if (!window.isSecureContext) {
  els.certNotice.innerHTML =
    `为了使用系统级「选择要共享的内容」弹窗，浏览器要求安全的 HTTPS 页面。` +
    `当前证书未被信任，<b>抓屏功能不可用</b>。<br>` +
    `请先下载并安装电视的证书（Windows 当前用户证书库，无需管理员权限，一次性）：<br>` +
    `1. 点击 <a href="/cert.cer">下载证书 lancast.cer</a><br>` +
    `2. 双击打开 → 安装证书 → 选择「当前用户」→ 受信任的根证书颁发机构 → 完成<br>` +
    `3. 回到本页刷新（如仍提示不信任，请用 Chrome/Edge 打开）`;
  els.certNotice.classList.remove('hidden');
}

// ------------------------------------------------------------------- notices
function notice(kind, text) {
  els.noticeArea.innerHTML = `<div class="notice ${kind}">${text}</div>`;
}
function clearNotice() { els.noticeArea.innerHTML = ''; }

// ---------------------------------------------------------------------- roles
const ROLE_LABEL = {
  idle: ['空闲', 'idle'],
  waiting: ['等待接管', 'waiting'],
  granting: ['正在连接…', 'waiting'],
  owner: ['正在投屏', 'streaming'],
};

function deriveRole(s, myId) {
  if (!myId) return 'idle';
  if (s.owner?.clientId === myId) return 'owner';
  if (s.pendingGrant === myId) return 'granting';
  if (s.queue.some((q) => q.clientId === myId)) return 'waiting';
  return 'idle';
}

function render() {
  const [label, cls] = ROLE_LABEL[myRole];
  els.roleBadge.textContent = label;
  els.roleBadge.className = `badge ${cls}`;

  const isOwner = myRole === 'owner';
  const isWaiting = myRole === 'waiting';
  const isGranting = myRole === 'granting';

  els.castBtn.classList.toggle('hidden', isOwner || isWaiting || isGranting);
  els.waitingPanel.classList.toggle('hidden', !isWaiting);
  els.stopBtn.classList.toggle('hidden', !isOwner);
  els.streamingMsg.classList.toggle('hidden', !isOwner);
  els.ownerPanel.classList.toggle('hidden', !isOwner);

  // owner view: incoming requests
  const queue = (state?.queue || []).filter((q) => q.clientId !== sig?.clientId);
  els.ownerTitle.textContent = `请求投屏的电脑（${state?.owner?.nickname || ''} 正在投屏）`;
  if (isOwner) {
    els.queueList.innerHTML = queue.length
      ? queue.map((q, i) => `
          <div class="queue-item">
            <span class="who"><span class="order">${i + 1}</span>${esc(q.nickname)}</span>
            <span class="ts">${relTime(q.ts)}</span>
          </div>`).join('')
      : `<div class="muted small">暂无人请求接管</div>`;
    els.acceptBtn.disabled = queue.length === 0;
    els.rejectBtn.disabled = queue.length === 0;
  }
}

function esc(s) {
  return String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
}
function relTime(ts) {
  const s = Math.max(0, Math.round((Date.now() - ts) / 1000));
  if (s < 60) return `${s} 秒前`;
  return `${Math.round(s / 60)} 分钟前`;
}

function applyState(newState) {
  state = newState;
  myRole = deriveRole(state, sig?.clientId);
  render();
}

// ------------------------------------------------------------------- webrtc
async function startCasting() {
  try {
    sender = new WebRtcSender(sig);
    sender.onError = (m) => notice('error', `投屏失败：${m}`);
    sender.onState = () => applyState(state);
    await sender.start(); // getDisplayMedia picker + offer; castStarted on connect
  } catch (e) {
    clearNotice();
    notice('error', `未能开始投屏：${e.name === 'NotAllowedError' ? '已取消屏幕选择' : e.message}`);
    if (sender) sender.teardown(); // stop any tracks captured before the failure
    sig.giveUp(); // release the grant so the next queued requester can be promoted
    applyState(state);
  }
}

function stopCasting() {
  if (sender) sender.teardown();
  sig.stopCast();
  clearNotice();
}

// ---------------------------------------------------------------- message bus
const handlers = {
  queue_update: (msg) => applyState(msg.state),

  granted: () => {
    applyState(state);
    startCasting();
  },

  grant_expired: () => {
    notice('error', '连接超时，未能在 10 秒内建立投屏，已自动让给下一位。');
    if (sender) sender.teardown();
    applyState(state);
  },

  dethroned: () => {
    notice('warn', '您已被其他电脑接管，投屏已停止。');
    if (sender) sender.teardown();
    applyState(state);
  },

  timeout: () => {
    notice('warn', '控制方 60 秒未响应，本次请求已失效。可重新发起。');
    applyState(state);
  },

  rejected: () => {
    notice('error', '控制方已拒绝本次请求。');
    applyState(state);
  },

  webrtc: (msg) => {
    if (sender) sender.handleSignaling(msg);
  },
};

// -------------------------------------------------------------------- events
els.connectBtn.addEventListener('click', async () => {
  const nickname = els.nickname.value.trim() || '未命名电脑';
  els.connectBtn.disabled = true;
  els.connectBtn.textContent = '连接中…';
  try {
    sig = new Signaling(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/signal`, handlers);
    const initial = await sig.connect(nickname);
    applyState(initial);
    els.connectPanel.classList.add('hidden');
    els.mainPanel.classList.remove('hidden');
  } catch (e) {
    notice('error', `连接失败：${e.message}`);
  } finally {
    els.connectBtn.disabled = false;
    els.connectBtn.textContent = '连接';
  }
});

els.castBtn.addEventListener('click', () => sig.requestCast());
els.cancelBtn.addEventListener('click', () => sig.cancelRequest());
els.acceptBtn.addEventListener('click', () => sig.acceptAll());
els.rejectBtn.addEventListener('click', () => sig.rejectAll());
els.stopBtn.addEventListener('click', stopCasting);
