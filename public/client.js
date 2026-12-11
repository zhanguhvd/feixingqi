const socket = io();
const $ = (selector) => document.querySelector(selector);
const homeEl = $('#home');
const gameEl = $('#game');
const toast = $('#toast');
const effectsLayer = $('#effects-layer');
const diceEl = $('#dice');

const AVATARS = ['🐱', '🐶', '🐰', '🦊', '🐼', '🐸', '🐧', '🦄', '🐯', '🐨', '🐹', '🐙'];
const PLAYER_HEX = { r: '#ff6b5e', b: '#4da3ff' };
const TIER_META = {
  normal: { kind: 'task', label: '普通任务', bg: '#ff8a3d', edge: '#d9661c' },
  deep: { kind: 'task', label: '走心真心话', bg: '#b45cd6', edge: '#8a3aab' },
  light: { kind: 'penalty', label: '轻度', bg: '#2fae84', edge: '#1f8564' },
  medium: { kind: 'penalty', label: '中度', bg: '#e0912a', edge: '#b06f17' },
  heavy: { kind: 'penalty', label: '狠一点', bg: '#f0456a', edge: '#c42a4e' },
};
const TIERS_OF = { task: ['normal', 'deep'], penalty: ['light', 'medium', 'heavy'] };
const STEP_MS = 190;
const ITEM_META = {
  egg: { icon: '🥚', name: '鸡蛋' },
  tomato: { icon: '🍅', name: '番茄' },
  flower: { icon: '🌹', name: '鲜花' },
  heart: { icon: '❤️', name: '爱心' },
  slipper: { icon: '👟', name: '鞋子' },
  bomb: { icon: '💣', name: '炸弹' },
};

let state = null;
let toastTimer = null;
let pool = { cards: [], words: {} };
let display = null;
let diceRollingUntil = 0;
let animGen = 0;
let animating = false;
let timers = [];
let lastDiceSeq = null;
let lastMoveSeq = null;
let shownCardSeq = null;
let builtBoardKey = null;
let renderedFeedId = 0;
let feedRoom = null;
let announcedGame = null;
let poolTab = 'task';
let poolFilter = 'all';
let submitTier = 'light';
let itemCooldownUntil = 0;
let effectsEnabled = true;
let soundEnabled = true;
let audioContext = null;

/* ---------- 本地记住昵称和头像 ---------- */
const storage = {
  get(key) { try { return localStorage.getItem(key); } catch { return null; } },
  set(key, value) { try { localStorage.setItem(key, value); } catch { /* 无痕模式等情况下不保存 */ } },
};
let myAvatar = AVATARS.includes(storage.get('avatar')) ? storage.get('avatar') : AVATARS[Math.floor(Math.random() * AVATARS.length)];
$('#name-input').value = storage.get('name') || '';

function renderAvatarGrid() {
  const grid = $('#avatar-grid');
  grid.textContent = '';
  for (const avatar of AVATARS) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'avatar-opt';
    button.textContent = avatar;
    button.setAttribute('role', 'radio');
    button.setAttribute('aria-checked', String(avatar === myAvatar));
    button.addEventListener('click', () => {
      myAvatar = avatar;
      storage.set('avatar', avatar);
      renderAvatarGrid();
    });
    grid.append(button);
  }
}
renderAvatarGrid();

function profile() {
  const name = $('#name-input').value.trim().slice(0, 10);
  storage.set('name', name);
  return { name, avatar: myAvatar };
}

/* ---------- 首页 ---------- */
$('#create-room').addEventListener('click', () => {
  $('#home-error').textContent = '';
  if (soundEnabled) primeAudio();
  socket.emit('createRoom', profile());
});
$('#join-room').addEventListener('click', joinRoom);
$('#room-code-input').addEventListener('keydown', (event) => { if (event.key === 'Enter') joinRoom(); });
$('#room-code-input').addEventListener('input', (event) => { event.target.value = event.target.value.replace(/\D/g, '').slice(0, 4); });

function joinRoom() {
  $('#home-error').textContent = '';
  const code = $('#room-code-input').value.trim();
  if (!/^\d{4}$/.test(code)) {
    $('#home-error').textContent = '房间码是 4 位数字。';
    return;
  }
  if (soundEnabled) primeAudio();
  socket.emit('joinRoom', { code, ...profile() });
}

/* ---------- 顶栏 ---------- */
$('#back-home').addEventListener('click', () => {
  if (state?.phase === 'playing' && !window.confirm('现在离开会直接判负，确定离开吗？')) return;
  socket.emit('leaveRoom');
  state = null;
  clearTimers();
  gameEl.hidden = true;
  homeEl.hidden = false;
});
$('#room-chip').addEventListener('click', async () => {
  if (!state) return;
  try {
    await navigator.clipboard.writeText(state.code);
    showToast(`房间码 ${state.code} 已复制`);
  } catch {
    showToast(`房间码是 ${state.code}`);
  }
});
$('#sound-toggle').addEventListener('click', (event) => {
  soundEnabled = !soundEnabled;
  event.currentTarget.setAttribute('aria-pressed', String(soundEnabled));
  event.currentTarget.textContent = soundEnabled ? '🔊' : '🔇';
  if (soundEnabled) primeAudio();
});
$('#effects-toggle').addEventListener('click', (event) => {
  effectsEnabled = !effectsEnabled;
  event.currentTarget.setAttribute('aria-pressed', String(effectsEnabled));
});

/* ---------- 对局操作 ---------- */
$('#start-game').addEventListener('click', () => socket.emit('startGame'));
$('#roll-dice').addEventListener('click', () => {
  if (soundEnabled) primeAudio();
  socket.emit('rollDice');
});
$('#rematch').addEventListener('click', () => socket.emit('rematch'));
$('#duel-roll').addEventListener('click', () => {
  if (soundEnabled) { primeAudio(); playDiceSound(); }
  socket.emit('duelRoll');
});
$('#to-lobby').addEventListener('click', () => socket.emit('backToLobby'));
$('#resign').addEventListener('click', () => { if (window.confirm('确定认输吗？')) socket.emit('resign'); });
$('#chat-form').addEventListener('submit', (event) => {
  event.preventDefault();
  const input = $('#chat-input');
  const text = input.value.trim();
  if (!text) return;
  socket.emit('chat', { text });
  input.value = '';
});
document.querySelectorAll('.item').forEach((button) => button.addEventListener('click', () => throwItem(button.dataset.item)));
document.querySelectorAll('[data-close]').forEach((button) => button.addEventListener('click', () => { $(`#${button.dataset.close}`).hidden = true; }));
document.querySelectorAll('.overlay').forEach((overlay) => overlay.addEventListener('click', (event) => { if (event.target === overlay) overlay.hidden = true; }));
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') document.querySelectorAll('.overlay').forEach((overlay) => { overlay.hidden = true; });
});
window.addEventListener('resize', () => placeTokens(0));
if ('ResizeObserver' in window) new ResizeObserver(() => placeTokens(0)).observe(document.querySelector('#map'));
window.matchMedia('(max-width: 760px)').addEventListener('change', () => { builtBoardKey = null; render(); });
setInterval(updateItemButtons, 150);
setInterval(() => {
  if (state && state.phase === 'playing' && !isBusy() && $('#roll-dice').textContent === '…') render();
}, 500);

const isBusy = () => animating || Date.now() < diceRollingUntil;
const other = (color) => (color === 'r' ? 'b' : 'r');
const playerOf = (color) => state?.players.find((player) => player.color === color);
const nameOf = (color) => playerOf(color)?.name || (color === 'r' ? '红方' : '蓝方');

/* ---------- 服务器消息 ---------- */
socket.on('pool', (nextPool) => {
  pool = nextPool;
  if (!$('#pool-dialog').hidden) renderPool();
});

socket.on('roomState', (next) => {
  const previous = state;
  state = next;
  homeEl.hidden = true;
  gameEl.hidden = false;

  const freshGame = !previous || previous.code !== state.code || previous.gameNumber !== state.gameNumber || previous.phase === 'lobby';
  if (freshGame || !state.positions) {
    clearTimers();
    display = state.positions ? { ...state.positions } : null;
    lastDiceSeq = state.dice?.seq ?? null;
    lastMoveSeq = state.lastMove?.seq ?? null;
    shownCardSeq = null;
  }
  let delay = 0;
  if (state.dice && state.dice.seq !== lastDiceSeq) {
    lastDiceSeq = state.dice.seq;
    rollDiceAnimation(state.dice);
    delay = 640;
  } else if (state.dice) {
    setDiceFace(state.dice);
  }
  if (state.lastMove && state.lastMove.seq !== lastMoveSeq) {
    lastMoveSeq = state.lastMove.seq;
    playMoves(state.lastMove, delay);
  } else if (!isBusy() && state.positions) {
    display = { ...state.positions };
  }
  render();
  if (state.phase === 'over' && announcedGame !== `${state.code}:${state.gameNumber}`) {
    announcedGame = `${state.code}:${state.gameNumber}`;
    const waitForCalm = () => (isBusy() ? setTimeout(waitForCalm, 200) : soundEnabled && playFanfare(state.result?.winner === state.myColor));
    waitForCalm();
  }
});

socket.on('gameError', (message) => {
  if (!homeEl.hidden) $('#home-error').textContent = message;
  else showToast(message);
});
socket.on('gameNotice', (message) => {
  showToast(message);
  if (message.includes('投稿成功')) {
    $('#submit-dialog').hidden = true;
    $('#submit-text').value = '';
  }
});
socket.on('itemThrown', onItemThrown);
socket.on('itemError', (message) => {
  itemCooldownUntil = 0;
  showToast(message);
});

/* ---------- 渲染 ---------- */
function render() {
  if (!state) return;
  $('#room-code').textContent = state.code;
  const lobby = state.phase === 'lobby';
  $('#lobby').hidden = !lobby;
  $('#board-zone').hidden = lobby;
  $('#dice-dock').hidden = lobby;
  $('#resign').hidden = state.phase !== 'playing';
  renderSeats();
  if (lobby) renderLobby();
  else {
    renderBoard();
    renderDock();
    renderCard();
    renderDuel();
    renderResult();
  }
  renderFeed();
  updateItemButtons();
}

function renderSeats() {
  const me = state.myColor;
  const rival = other(me);
  const fill = (element, color) => {
    const player = playerOf(color);
    element.textContent = '';
    element.style.setProperty('--seat-color', PLAYER_HEX[color]);
    element.classList.toggle('is-turn', state.phase === 'playing' && state.turn === color && Boolean(player));
    const avatar = document.createElement('div');
    avatar.className = `seat-avatar${player ? '' : ' empty'}`;
    avatar.textContent = player ? player.avatar : '?';
    const info = document.createElement('div');
    info.className = 'seat-info';
    const name = document.createElement('p');
    name.className = 'seat-name';
    name.textContent = player ? `${player.name}${player.isYou ? '（你）' : ''}` : '等对方加入';
    const meta = document.createElement('p');
    meta.className = 'seat-meta';
    if (!player) meta.textContent = '点上面的房间码复制给对方';
    else if (state.phase === 'lobby') meta.textContent = player.isHost ? '房主' : '已就位';
    else {
      const position = display ? display[color] : 0;
      meta.textContent = `第 ${position} / ${state.finish} 格${state.paused?.[color] ? ' · 暂停中' : ''}`;
      const passes = state.freePass?.[color] || 0;
      const pass = document.createElement('span');
      pass.className = `chip-mini${passes ? '' : ' pass-badge used'}`;
      pass.textContent = `金牌 ×${passes}`;
      pass.title = '免死金牌：可以免掉一次惩罚';
      const bag = document.createElement('span');
      bag.className = 'chip-mini';
      bag.textContent = `道具 ${state.items?.[color]?.length || 0}`;
      bag.title = (state.items?.[color] || []).map((item) => ITEM_INFO[item].name).join('、') || '背包是空的';
      meta.append(pass, bag);
    }
    info.append(name, meta);
    element.append(avatar, info);
  };
  fill($('#seat-me'), me);
  fill($('#seat-rival'), rival);
  const arrow = $('#turn-arrow');
  if (state.phase === 'playing') arrow.textContent = state.turn === me ? '◀' : '▶';
  else arrow.textContent = '对';
}

const LENGTH_LABELS = { 48: '约 15 分钟', 72: '约 25 分钟', 100: '约 35 分钟' };
function renderLobby() {
  const lengthRow = $('#length-row');
  lengthRow.textContent = '';
  for (const length of [48, 72, 100]) {
    const on = state.length === length;
    const button = document.createElement('button');
    button.className = 'tier-toggle';
    button.style.setProperty('--tier-bg', '#3c86d8');
    button.style.setProperty('--tier-edge', '#1f5ca3');
    button.setAttribute('aria-pressed', String(on));
    const tick = document.createElement('span');
    tick.className = 'tick';
    tick.textContent = on ? '✓' : '';
    const label = document.createElement('span');
    label.textContent = `${length} 格`;
    const note = document.createElement('small');
    note.textContent = LENGTH_LABELS[length];
    button.append(tick, label, note);
    button.addEventListener('click', () => { if (!on) socket.emit('setLength', { length }); });
    lengthRow.append(button);
  }
  for (const kind of ['task', 'penalty']) {
    const row = $(kind === 'task' ? '#task-tiers' : '#penalty-tiers');
    row.textContent = '';
    for (const tier of TIERS_OF[kind]) {
      const meta = TIER_META[tier];
      const on = Boolean(state.tiers[tier]);
      const button = document.createElement('button');
      button.className = 'tier-toggle';
      button.style.setProperty('--tier-bg', meta.bg);
      button.style.setProperty('--tier-edge', meta.edge);
      button.setAttribute('aria-pressed', String(on));
      const tick = document.createElement('span');
      tick.className = 'tick';
      tick.textContent = on ? '✓' : '';
      const label = document.createElement('span');
      label.textContent = meta.label;
      const count = document.createElement('small');
      count.textContent = `${state.tierCounts[tier] || 0} 张`;
      button.append(tick, label, count);
      button.addEventListener('click', () => socket.emit('setTier', { tier, enabled: !on }));
      row.append(button);
    }
  }
  const ready = state.players.length === 2;
  $('#start-game').disabled = !ready;
  $('#start-game').textContent = ready ? '开始游戏' : '等对方加入后开始';
}

/* ---------- 图标：自己画的 SVG，不依赖系统 emoji ---------- */
const ICONS = {
  card: '<rect x="6" y="3" width="12" height="18" rx="2.5"/><path d="M9 8h6M9 12h6M9 16h3"/>',
  leaf: '<path d="M5 19c0-8 5-13 14-14-1 9-6 14-14 14z"/><path d="M5 19l7-7"/>',
  chest: '<rect x="3" y="9" width="18" height="11" rx="2"/><path d="M3 9c0-3 2-5 5-5h8c3 0 5 2 5 5M3 13h18"/><rect x="10.5" y="11.5" width="3" height="4" rx="1"/>',
  swords: '<path d="M4 4l11 11M20 4L9 15M13 17l4-4M7 13l4 4M15 15l4 4M9 15l-4 4"/>',
  dice: '<rect x="4" y="4" width="16" height="16" rx="3.5"/><circle cx="9" cy="9" r="1.3" fill="currentColor"/><circle cx="12" cy="12" r="1.3" fill="currentColor"/><circle cx="15" cy="15" r="1.3" fill="currentColor"/>',
  pause: '<path d="M9 6v12M15 6v12"/>',
  swap: '<path d="M5 8h13l-3-3M19 16H6l3 3"/>',
  ladder: '<path d="M8 3v18M16 3v18M8 7h8M8 12h8M8 17h8"/>',
  slide: '<path d="M5 4c0 8 4 12 14 15"/><path d="M14 19h5v-5"/>',
  flag: '<path d="M6 21V4M6 4h11l-2.5 4L17 12H6"/>',
  shield: '<path d="M12 3l7 3v6c0 4.5-3 7.5-7 9-4-1.5-7-4.5-7-9V6z"/>',
  bolt: '<path d="M13 3L5 14h6l-1 7 8-11h-6z"/>',
  hourglass: '<path d="M7 3h10M7 21h10M8 3c0 5 8 6 8 9s-8 4-8 9M16 3c0 5-8 6-8 9s8 4 8 9"/>',
  target: '<circle cx="12" cy="12" r="8"/><circle cx="12" cy="12" r="4"/><circle cx="12" cy="12" r="1" fill="currentColor"/>',
  dice2: '<rect x="3" y="8" width="11" height="11" rx="2.5"/><rect x="10" y="4" width="11" height="11" rx="2.5"/><circle cx="8.5" cy="13.5" r="1.1" fill="currentColor"/><circle cx="15.5" cy="9.5" r="1.1" fill="currentColor"/>',
  question: '<path d="M9 9a3 3 0 1 1 4 2.8c-.8.4-1 1-1 1.7V15"/><circle cx="12" cy="18.5" r="1" fill="currentColor"/>',
};
const svgIcon = (name, color) => `<svg viewBox="0 0 24 24" fill="none" stroke="${color}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="color:${color}">${ICONS[name]}</svg>`;

const ITEM_INFO = {
  dice2: { name: '双骰', desc: '下次掷两颗骰子，取大的', icon: 'dice2' },
  boost: { name: '加速', desc: '下次掷骰点数 +3', icon: 'bolt' },
  shield: { name: '护盾', desc: '自动挡掉下一次后退、滑梯或命运坏事', icon: 'shield' },
  slow: { name: '减速', desc: '对方下回合点数减半', icon: 'hourglass' },
  aim: { name: '点将', desc: '对方下一张任务卡必须是走心真心话', icon: 'target' },
  swapper: { name: '换位符', desc: '和对方交换位置', icon: 'swap' },
};

const STONE = {
  start: { fill: '#fffaf0', rim: '#8a6a3b', icon: 'flag', ink: '#d9483b', label: '起点' },
  finish: { fill: '#ffc83d', rim: '#9a6b00', icon: 'flag', ink: '#5a3b00', label: '终点' },
  task: { fill: '#fff3dc', rim: '#b98a4e', icon: 'card', ink: '#e26a1c', label: '任务' },
  empty: { fill: '#e4f3cf', rim: '#6fa54a', icon: 'leaf', ink: '#4f8a2c', label: '安全空地' },
  fate: { fill: '#8e6bd8', rim: '#5a3f9e', icon: 'question', ink: '#ffffff', label: '命运' },
  chest: { fill: '#f2b632', rim: '#9a6b00', icon: 'chest', ink: '#5a3b00', label: '宝箱' },
  duel: { fill: '#e8553e', rim: '#9c2b1b', icon: 'swords', ink: '#ffffff', label: '对决' },
  forward: { fill: '#37b37e', rim: '#1d7a52', text: (s) => `+${s.value}`, ink: '#ffffff', label: '前进' },
  back: { fill: '#e0475f', rim: '#9c2236', text: (s) => `−${s.value}`, ink: '#ffffff', label: '后退' },
  again: { fill: '#3c86d8', rim: '#1f5ca3', icon: 'dice', ink: '#ffffff', label: '再掷一次' },
  pause: { fill: '#8a62d1', rim: '#5a3a99', icon: 'pause', ink: '#ffffff', label: '暂停一回合' },
  swap: { fill: '#e0912a', rim: '#9a5c0c', icon: 'swap', ink: '#ffffff', label: '交换位置' },
  ladder: { fill: '#2fb5a8', rim: '#16786f', icon: 'ladder', ink: '#ffffff', label: '梯子' },
  slide: { fill: '#e86fae', rim: '#a63a74', icon: 'slide', ink: '#ffffff', label: '滑梯' },
};
const LEGEND_ORDER = ['task', 'empty', 'fate', 'chest', 'duel', 'forward', 'back', 'again', 'pause', 'swap', 'ladder', 'slide'];

function squareTitle(square, index) {
  const label = STONE[square.type].label;
  if (square.type === 'forward' || square.type === 'back') return `第 ${index} 格：${label} ${square.value} 格`;
  if (square.type === 'ladder') return `第 ${index} 格：梯子，爬到第 ${square.to} 格`;
  if (square.type === 'slide') return `第 ${index} 格：滑梯，滑回第 ${square.to} 格`;
  return `第 ${index} 格：${label}`;
}

/* ---------- 地图布局 ---------- */
const MAP_W = 1000;
function seeded(seed) {
  let s = seed >>> 0 || 1;
  return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
}
const hashText = (text) => [...text].reduce((h, ch) => (h * 31 + ch.charCodeAt(0)) >>> 0, 7);

let layout = null;
function computeLayout() {
  const N = state.board.length;
  const mobile = window.matchMedia('(max-width: 760px)').matches;
  const K = mobile ? (N <= 48 ? 6 : 7) : (N <= 48 ? 8 : N <= 72 ? 9 : 10);
  const mx = 78; const my = 90;
  const sx = (MAP_W - 2 * mx) / (K - 1);
  const sy = sx * 1.1;
  const R = Math.ceil(N / K);
  const H = Math.round(2 * my + (R - 1) * sy);
  const rng = seeded(hashText(`${state.code}:${state.gameNumber}`));
  const pts = [];
  for (let i = 0; i < N; i++) {
    const row = Math.floor(i / K);
    const c = i % K;
    const col = row % 2 === 0 ? c : K - 1 - c;
    const wobble = i === 0 || i === N - 1 ? 0 : 1;
    pts.push([mx + col * sx + (rng() - .5) * sx * .24 * wobble, H - my - row * sy + (rng() - .5) * sy * .26 * wobble]);
  }
  return { N, K, R, H, sx, sy, r: sx * .3, pts, seed: hashText(`${state.code}:${state.gameNumber}:scene`) };
}

function smoothPath(pts) {
  let d = `M${pts[0][0].toFixed(1)} ${pts[0][1].toFixed(1)}`;
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[i - 1] || pts[i]; const p1 = pts[i]; const p2 = pts[i + 1]; const p3 = pts[i + 2] || p2;
    const c1 = [p1[0] + (p2[0] - p0[0]) / 6, p1[1] + (p2[1] - p0[1]) / 6];
    const c2 = [p2[0] - (p3[0] - p1[0]) / 6, p2[1] - (p3[1] - p1[1]) / 6];
    d += ` C${c1[0].toFixed(1)} ${c1[1].toFixed(1)} ${c2[0].toFixed(1)} ${c2[1].toFixed(1)} ${p2[0].toFixed(1)} ${p2[1].toFixed(1)}`;
  }
  return d;
}

function stoneSvg(square, index, x, y, r) {
  const style = STONE[square.type];
  const big = square.type === 'finish' ? 1.3 : square.type === 'start' ? 1.12 : 1;
  const rr = r * big;
  let inner;
  if (style.text) {
    inner = `<text x="${x}" y="${y + rr * .32}" text-anchor="middle" font-size="${rr * .95}" font-weight="800" fill="${style.ink}">${style.text(square)}</text>`;
  } else {
    const s = rr * 1.15;
    inner = `<g transform="translate(${x - s / 2} ${y - s / 2}) scale(${s / 24})" fill="none" stroke="${style.ink}" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round" style="color:${style.ink}">${ICONS[style.icon]}</g>`;
  }
  return `<g class="stone" id="stone-${index}"><title>${squareTitle(square, index)}</title>`
    + `<ellipse cx="${x}" cy="${y + rr * .3}" rx="${rr * 1.02}" ry="${rr * .78}" fill="rgba(25,50,15,.28)"/>`
    + `<circle cx="${x}" cy="${y}" r="${rr}" fill="${style.fill}" stroke="${style.rim}" stroke-width="${rr * .14}"/>`
    + `<circle cx="${x - rr * .3}" cy="${y - rr * .35}" r="${rr * .28}" fill="rgba(255,255,255,.22)"/>`
    + inner
    + `<text x="${x}" y="${y + rr + 17}" text-anchor="middle" font-size="15" font-weight="700" fill="rgba(25,55,15,.55)">${index}</text></g>`;
}

function buildMap() {
  layout = computeLayout();
  const { N, K, R, H, sx, sy, r, pts } = layout;
  const rng = seeded(layout.seed);
  const svg = $('#map-svg');
  svg.setAttribute('viewBox', `0 0 ${MAP_W} ${H}`);
  const parts = [];
  // 草地
  parts.push(`<rect width="${MAP_W}" height="${H}" fill="#7cc35e"/>`);
  for (let i = 0; i < 18 + R * 2; i++) {
    parts.push(`<ellipse cx="${rng() * MAP_W}" cy="${rng() * H}" rx="${60 + rng() * 120}" ry="${30 + rng() * 60}" fill="${rng() < .5 ? '#8bcf6b' : '#71b955'}" opacity=".7"/>`);
  }
  // 小河：横穿地图，小路从桥上过
  const rivers = R >= 6 ? [Math.floor(R / 3) - 1, Math.floor((2 * R) / 3) - 1] : [Math.floor(R / 2) - 1];
  const bands = [];
  for (const row of rivers) {
    if (row < 0 || row >= R - 1) continue;
    const yMid = H - 90 - (row + .5) * sy;
    const w = sy * .3;
    bands.push([yMid - w, yMid + w]);
    let d = `M-20 ${yMid}`;
    for (let x = 0; x <= MAP_W + 40; x += 80) d += ` Q${x + 40} ${yMid + (rng() - .5) * 30} ${x + 80} ${yMid}`;
    parts.push(`<path d="${d}" stroke="#4d9fd8" stroke-width="${w * 2}" fill="none" stroke-linecap="round"/>`);
    parts.push(`<path d="${d}" stroke="#7fc0ec" stroke-width="${w * 1.1}" fill="none" opacity=".7"/>`);
    parts.push(`<path d="${d}" stroke="#d7efff" stroke-width="3" fill="none" stroke-dasharray="14 26" opacity=".8"/>`);
    // 桥：行末的转弯处跨过河
    const endIndex = Math.min(N - 1, (row + 1) * K - 1);
    const bx = (pts[endIndex][0] + pts[Math.min(N - 1, endIndex + 1)][0]) / 2;
    parts.push(`<rect x="${bx - sx * .34}" y="${yMid - w - 10}" width="${sx * .68}" height="${w * 2 + 20}" rx="6" fill="#a8743f" stroke="#6e4823" stroke-width="4"/>`);
    for (let k = 1; k < 5; k++) parts.push(`<path d="M${bx - sx * .34} ${yMid - w - 10 + (k * (w * 2 + 20)) / 5}h${sx * .68}" stroke="#6e4823" stroke-width="2.5"/>`);
  }
  // 小路
  const road = smoothPath(pts);
  parts.push(`<path d="${road}" fill="none" stroke="#c9a26a" stroke-width="${r * 1.9}" stroke-linecap="round" stroke-linejoin="round"/>`);
  parts.push(`<path d="${road}" fill="none" stroke="#ead1a0" stroke-width="${r * 1.55}" stroke-linecap="round" stroke-linejoin="round"/>`);
  parts.push(`<path d="${road}" fill="none" stroke="#d8b982" stroke-width="3" stroke-dasharray="3 16" stroke-linecap="round"/>`);
  // 树和花：离小路和小河远一点
  const farFromRoad = (x, y, gap) => pts.every(([px, py]) => Math.hypot(px - x, py - y) > gap) && bands.every(([a, b]) => y < a - 20 || y > b + 20);
  for (let i = 0; i < 40 + R * 10; i++) {
    const x = rng() * MAP_W; const y = rng() * H;
    if (!farFromRoad(x, y, sx * .66)) continue;
    const kind = rng();
    if (kind < .55) {
      const s = 16 + rng() * 16;
      parts.push(`<ellipse cx="${x}" cy="${y + s * .8}" rx="${s * .9}" ry="${s * .35}" fill="rgba(25,50,15,.25)"/>`
        + `<circle cx="${x}" cy="${y}" r="${s}" fill="#3d8f45"/><circle cx="${x - s * .3}" cy="${y - s * .3}" r="${s * .55}" fill="#56aa55"/>`);
    } else if (kind < .8) {
      const color = ['#ffd84d', '#ff9ec7', '#ffffff', '#ffb35c'][Math.floor(rng() * 4)];
      for (let k = 0; k < 4; k++) parts.push(`<circle cx="${x + (rng() - .5) * 26}" cy="${y + (rng() - .5) * 18}" r="${3 + rng() * 2}" fill="${color}"/>`);
    } else {
      parts.push(`<ellipse cx="${x}" cy="${y}" rx="${10 + rng() * 10}" ry="${6 + rng() * 5}" fill="#9aa39a"/><ellipse cx="${x - 3}" cy="${y - 3}" rx="${5 + rng() * 4}" ry="${3 + rng() * 2}" fill="#c3c9c1"/>`);
    }
  }
  // 滑梯和梯子（画在格子下面）
  state.board.forEach((square, index) => {
    if (square.type !== 'slide') return;
    const [x1, y1] = pts[index]; const [x2, y2] = pts[square.to];
    const len = Math.hypot(x2 - x1, y2 - y1); const nx = -(y2 - y1) / len; const ny = (x2 - x1) / len;
    const cx = (x1 + x2) / 2 + nx * len * .28; const cy = (y1 + y2) / 2 + ny * len * .28;
    const d = `M${x1} ${y1} Q${cx} ${cy} ${x2} ${y2}`;
    parts.push(`<path d="${d}" fill="none" stroke="#a63a74" stroke-width="${r * .95}" stroke-linecap="round" opacity=".95"/>`
      + `<path d="${d}" fill="none" stroke="#f28cc4" stroke-width="${r * .62}" stroke-linecap="round"/>`
      + `<path d="${d}" fill="none" stroke="#ffe0f0" stroke-width="4" stroke-linecap="round" stroke-dasharray="1 0"/>`);
  });
  state.board.forEach((square, index) => {
    if (square.type !== 'ladder') return;
    const [x1, y1] = pts[index]; const [x2, y2] = pts[square.to];
    const len = Math.hypot(x2 - x1, y2 - y1); const ux = (x2 - x1) / len; const uy = (y2 - y1) / len; const nx = -uy; const ny = ux;
    const off = r * .5;
    for (const sgn of [-1, 1]) {
      const d = `M${x1 + nx * off * sgn} ${y1 + ny * off * sgn} L${x2 + nx * off * sgn} ${y2 + ny * off * sgn}`;
      parts.push(`<path d="${d}" stroke="#6e4823" stroke-width="10" stroke-linecap="round"/><path d="${d}" stroke="#c98d4f" stroke-width="5" stroke-linecap="round"/>`);
    }
    for (let t = r * 1.1; t < len - r * .9; t += 30) {
      const px = x1 + ux * t; const py = y1 + uy * t;
      parts.push(`<path d="M${px - nx * off} ${py - ny * off} L${px + nx * off} ${py + ny * off}" stroke="#6e4823" stroke-width="6" stroke-linecap="round"/>`);
    }
  });
  // 格子
  state.board.forEach((square, index) => parts.push(stoneSvg(square, index, pts[index][0], pts[index][1], r)));
  svg.innerHTML = parts.join('');
  renderLegend();
}

function renderLegend() {
  const legend = $('#legend');
  legend.textContent = '';
  for (const type of LEGEND_ORDER) {
    const style = STONE[type];
    const item = document.createElement('span');
    const inner = style.text
      ? `<text x="12" y="16" text-anchor="middle" font-size="11" font-weight="800" fill="${style.ink}">${type === 'forward' ? '+' : '−'}</text>`
      : `<g transform="translate(5 5) scale(.58)" fill="none" stroke="${style.ink}" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" style="color:${style.ink}">${ICONS[style.icon]}</g>`;
    item.innerHTML = `<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="10.5" fill="${style.fill}" stroke="${style.rim}" stroke-width="2"/>${inner}</svg>`;
    item.append(style.label);
    legend.append(item);
  }
}

function tokenPoint(index) {
  if (!layout) return null;
  const point = layout.pts[index];
  if (!point) return null;
  const scale = $('#map').clientWidth / MAP_W;
  return { x: point[0] * scale, y: point[1] * scale, r: layout.r * scale };
}

function placeTokens(duration = 0) {
  if (!display || !layout) return;
  const same = display.r === display.b;
  for (const color of ['r', 'b']) {
    const token = $(`#token-${color}`);
    const point = tokenPoint(display[color]);
    if (!token || !point) continue;
    token.hidden = !playerOf(color) && state.phase !== 'over';
    const size = Math.max(26, Math.round(point.r * 2.05));
    const shift = same ? (color === state.myColor ? -1 : 1) * size * .36 : 0;
    token.style.setProperty('--size', `${size}px`);
    token.style.setProperty('--dur', `${duration}ms`);
    token.style.transform = `translate(${point.x - size / 2 + shift}px, ${point.y - size * .95}px)`;
    token.style.zIndex = color === state.turn ? '3' : '2';
    token.classList.toggle('is-turn', state.phase === 'playing' && state.turn === color);
  }
}

function followToken(color, smooth = true) {
  const scroller = $('#map-scroll');
  const point = display && tokenPoint(display[color]);
  if (!scroller || !point) return;
  const top = scroller.scrollTop; const height = scroller.clientHeight;
  if (point.y < top + 90 || point.y > top + height - 70) {
    scroller.scrollTo({ top: Math.max(0, point.y - height / 2), behavior: smooth ? 'smooth' : 'auto' });
  }
}

function renderBoard() {
  if (!state.board) return;
  const mobile = window.matchMedia('(max-width: 760px)').matches;
  const key = `${state.code}:${state.gameNumber}:${mobile}`;
  if (builtBoardKey !== key) {
    builtBoardKey = key;
    buildMap();
    const tokens = $('#tokens');
    tokens.textContent = '';
    for (const color of ['r', 'b']) {
      const token = document.createElement('div');
      token.className = 'token';
      token.id = `token-${color}`;
      token.style.setProperty('--token-color', PLAYER_HEX[color]);
      const bob = document.createElement('span');
      bob.className = 'bob';
      token.append(bob);
      tokens.append(token);
    }
    placeTokens(0);
    requestAnimationFrame(() => followToken(state.myColor, false));
  }
  for (const color of ['r', 'b']) {
    const token = $(`#token-${color}`);
    if (token) token.querySelector('.bob').textContent = playerOf(color)?.avatar || (color === 'r' ? '🔴' : '🔵');
  }
  if (!animating) placeTokens(180);
}

function hopToken(color) {
  const token = $(`#token-${color}`);
  if (!token) return;
  token.classList.remove('hop');
  void token.offsetWidth;
  token.classList.add('hop');
}

/* ---------- 骰子 ---------- */
function setDiceFace(dice) {
  const value = typeof dice === 'number' ? dice : dice.value;
  const showNumber = typeof dice === 'object' && (value > 6 || dice.mods?.length);
  diceEl.classList.toggle('show-num', Boolean(showNumber));
  diceEl.dataset.value = String(showNumber ? 0 : value);
  diceEl.querySelector('.num').textContent = showNumber ? value : '';
  diceEl.title = typeof dice === 'object' && dice.mods?.length ? `掷出 ${dice.faces.join('、')}，${dice.mods.join('、')} → ${value}` : '';
  diceEl.setAttribute('aria-label', `骰子 ${value} 点`);
}

function rollDiceAnimation(dice) {
  const duration = 620;
  diceRollingUntil = Date.now() + duration;
  diceEl.classList.remove('rolling');
  void diceEl.offsetWidth;
  diceEl.classList.add('rolling');
  if (soundEnabled) playDiceSound();
  const ticker = setInterval(() => setDiceFace(1 + Math.floor(Math.random() * 6)), 80);
  timers.push(ticker);
  timers.push(setTimeout(() => {
    clearInterval(ticker);
    setDiceFace(dice);
    diceEl.classList.remove('rolling');
    if (!animating && state?.positions) display = { ...state.positions };
    render();
  }, duration));
}

function clearTimers() {
  for (const timer of timers) { clearTimeout(timer); clearInterval(timer); }
  timers = [];
  diceRollingUntil = 0;
  animGen += 1;
  animating = false;
  $('#flash-stage').hidden = true;
}

const sleep = (ms) => new Promise((resolve) => { timers.push(setTimeout(resolve, ms)); });

async function playMoves(lastMove, delay) {
  const gen = ++animGen;
  animating = true;
  display = { ...state.positions };
  for (const move of [...lastMove.moves].reverse()) display[move.color] = move.from;
  placeTokens(0);
  try {
    if (delay) await sleep(delay);
    for (let k = 0; k < lastMove.moves.length; k++) {
      if (gen !== animGen) return;
      const move = lastMove.moves[k];
      if (move.kind === 'step' || move.kind === 'jump') {
        for (const [i, position] of move.path.entries()) {
          display[move.color] = position;
          placeTokens(150);
          hopToken(move.color);
          followToken(move.color);
          if (soundEnabled) playTone(move.kind === 'jump' ? 520 + i * 40 : 320 + i * 22, .05, 'triangle', .035);
          await sleep(STEP_MS);
          if (gen !== animGen) return;
        }
      } else {
        // 梯子、滑梯、交换：一口气滑过去；连续两个交换同时动
        const group = [move];
        if (move.kind === 'swap' && lastMove.moves[k + 1]?.kind === 'swap') { group.push(lastMove.moves[k + 1]); k += 1; }
        const duration = move.kind === 'ladder' ? 750 : move.kind === 'slide' ? 900 : 550;
        for (const m of group) display[m.color] = m.path[m.path.length - 1];
        if (soundEnabled) playGlideSound(move.kind);
        placeTokens(duration);
        await sleep(duration + 80);
        followToken(move.color);
      }
      if (k === 0 && (lastMove.fate || lastMove.item)) {
        await showFlash(lastMove);
        if (gen !== animGen) return;
      }
    }
    if (!lastMove.moves.length && (lastMove.fate || lastMove.item)) await showFlash(lastMove);
  } finally {
    if (gen === animGen) {
      animating = false;
      display = state?.positions ? { ...state.positions } : display;
      render();
      try { afterLanding(lastMove); } catch (error) { console.error(error); }
    }
  }
}

async function showFlash(lastMove) {
  const card = $('#flash-card');
  const stage = $('#flash-stage');
  card.className = 'flash-card';
  if (lastMove.fate) {
    card.classList.add(lastMove.fate.tone);
    $('#flash-kind').textContent = '命运';
    $('#flash-title').textContent = lastMove.fate.title;
    const extra = lastMove.item ? `：${ITEM_INFO[lastMove.item].name}` : '';
    $('#flash-text').textContent = lastMove.fate.text + extra;
    $('#flash-icon').innerHTML = svgIcon('question', lastMove.fate.tone === 'bad' ? '#e0475f' : lastMove.fate.tone === 'good' ? '#2fae84' : '#8e6bd8');
    if (soundEnabled) { playTone(523, .12, 'sine', .05); setTimeout(() => playTone(lastMove.fate.tone === 'bad' ? 392 : 784, .2, 'sine', .05), 120); }
  } else {
    card.classList.add('chest');
    $('#flash-kind').textContent = '宝箱';
    const info = ITEM_INFO[lastMove.item];
    $('#flash-title').textContent = info.name;
    $('#flash-text').textContent = info.desc;
    $('#flash-icon').innerHTML = svgIcon(info.icon, '#e8a21a');
    if (soundEnabled) [660, 880, 1100].forEach((f, i) => setTimeout(() => playTone(f, .12, 'triangle', .045), i * 90));
  }
  stage.hidden = false;
  await sleep(1900);
  stage.hidden = true;
}

function afterLanding(lastMove) {
  if (!lastMove.notes?.length) return;
  const who = lastMove.color === state.myColor ? '你' : nameOf(lastMove.color);
  const important = lastMove.notes.filter((note) => !note.startsWith('安全空地'));
  if (important.length) showToast(`${who}：${important.join(' ')}`);
  else showToast(`${who}站在安全空地，歇口气`);
}

function playGlideSound(kind) {
  primeAudio();
  if (!audioContext) return;
  const oscillator = audioContext.createOscillator();
  const gain = audioContext.createGain();
  const start = audioContext.currentTime;
  const up = kind === 'ladder';
  oscillator.type = 'sine';
  oscillator.frequency.setValueAtTime(up ? 330 : 990, start);
  oscillator.frequency.exponentialRampToValueAtTime(up ? 990 : 260, start + .6);
  gain.gain.setValueAtTime(.05, start);
  gain.gain.exponentialRampToValueAtTime(.001, start + .7);
  oscillator.connect(gain); gain.connect(audioContext.destination);
  oscillator.start(start); oscillator.stop(start + .7);
}

/* ---------- 操作台 ---------- */
function renderDock() {
  const dock = $('#dice-dock');
  const me = state.myColor;
  const myTurn = state.phase === 'playing' && state.turn === me;
  const canRoll = myTurn && state.step === 'roll' && !isBusy();
  dock.classList.toggle('my-turn', canRoll);
  $('#roll-dice').disabled = !canRoll;
  let text;
  if (state.phase === 'over') text = state.result.winner === me ? '你赢了 🎉' : `${nameOf(state.result.winner)}赢了`;
  else if (state.players.length < 2) text = '对方离开了';
  else if (state.step === 'task') text = state.card?.color === me ? '你在做任务' : `${nameOf(state.card?.color)}在做任务`;
  else if (state.step === 'penalty') text = state.card?.color === me ? '你在受罚 😈' : `${nameOf(state.card?.color)}在受罚 😈`;
  else if (state.step === 'duel') text = '⚔️ 对决中';
  else text = myTurn ? '轮到你了！' : `等${nameOf(state.turn)}掷骰子`;
  $('#turn-text').textContent = text;
  $('#roll-dice').textContent = canRoll ? '掷骰子' : myTurn && state.step === 'roll' ? '…' : '等待中';
  renderBag(canRoll);
}

function renderBag(canUse) {
  const me = state.myColor;
  const items = state.items?.[me] || [];
  const slots = $('#bag-slots');
  slots.textContent = '';
  $('#dice-dock').classList.toggle('show-bag', items.length > 0);
  for (let i = 0; i < 3; i++) {
    const item = items[i];
    const button = document.createElement('button');
    button.className = 'bag-slot';
    if (!item) {
      button.classList.add('empty');
      button.textContent = '空';
      button.disabled = true;
      button.title = '踩宝箱可以开出道具';
    } else {
      const info = ITEM_INFO[item];
      const usable = canUse && item !== 'shield';
      button.classList.toggle('usable', usable);
      button.disabled = !usable;
      button.innerHTML = svgIcon(info.icon, item === 'shield' ? '#8ff0c9' : '#ffc83d');
      button.append(info.name);
      button.title = `${info.name}：${info.desc}${item === 'shield' ? '（自动生效）' : usable ? '（点击使用）' : '（轮到你、掷骰前可以用）'}`;
      if (usable) button.addEventListener('click', () => socket.emit('useItem', { item }));
    }
    slots.append(button);
  }
  const buffs = $('#buffs');
  buffs.textContent = '';
  const flags = state.flags?.[me] || {};
  const add = (text, bad) => {
    const chip = document.createElement('span');
    chip.className = `buff${bad ? ' bad' : ''}`;
    chip.textContent = text;
    buffs.append(chip);
  };
  if (flags.twoDice) add('双骰');
  if (flags.boost) add('+3');
  if (flags.lucky) add('点数翻倍');
  if (flags.slowed) add('被减速', true);
  if (flags.forceDeep) add('被点将', true);
}

/* ---------- 对决 ---------- */
function renderDuel() {
  const stage = $('#duel-stage');
  const duel = state.duel;
  if (state.step !== 'duel' || !duel || state.phase !== 'playing' || isBusy()) {
    stage.hidden = true;
    return;
  }
  const wasHidden = stage.hidden;
  stage.hidden = false;
  if (wasHidden && soundEnabled) { playTone(196, .18, 'sawtooth', .05); setTimeout(() => playTone(294, .25, 'sawtooth', .05), 160); }
  const me = state.myColor;
  const fill = (element, color) => {
    const player = playerOf(color);
    element.textContent = '';
    element.style.setProperty('--c', PLAYER_HEX[color]);
    const avatar = document.createElement('div');
    avatar.className = 'avatar';
    avatar.textContent = player?.avatar || '?';
    const who = document.createElement('div');
    who.className = 'who';
    who.textContent = color === me ? '你' : nameOf(color);
    const die = document.createElement('div');
    const rolled = duel.rolls[color];
    die.className = `duel-die ${rolled ? 'done' : 'wait'}`;
    die.textContent = rolled ? '✓' : '?';
    die.title = rolled ? '已经掷了，两人都掷完才揭晓' : '还没掷';
    element.append(avatar, who, die);
  };
  fill($('#duel-me'), me);
  fill($('#duel-rival'), other(me));
  $('#duel-note').textContent = duel.last
    ? `上一轮 ${duel.last[me]} : ${duel.last[other(me)]} 平局，再来一次！`
    : duel.rolls[me] ? `等${nameOf(other(me))}掷…` : '点数小的人做任务。';
  const button = $('#duel-roll');
  button.disabled = Boolean(duel.rolls[me]);
  button.textContent = duel.rolls[me] ? '已掷，等对方' : '掷骰子';
}

/* ---------- 抽卡 ---------- */
function renderCard() {
  const stage = $('#card-stage');
  const card = state.card;
  if (!card || state.phase !== 'playing' || state.step === 'duel' || isBusy()) {
    stage.hidden = true;
    if (!card) shownCardSeq = null;
    return;
  }
  const me = state.myColor;
  const mine = card.color === me;
  const flip = $('#flip-card');
  const isNew = shownCardSeq !== card.seq;
  stage.hidden = false;
  flip.classList.toggle('kind-penalty', card.kind === 'penalty');
  $('#card-kind').textContent = card.kind === 'task' ? '任务' : '惩罚';
  $('#card-tier').textContent = TIER_META[card.tier]?.label || '';
  $('#card-text').textContent = card.text;
  const owner = playerOf(card.color);
  const duelNote = card.fromDuel ? ` · 对决 ${card.fromDuel[me]} : ${card.fromDuel[other(me)]}` : '';
  $('#card-owner').textContent = `${owner?.avatar || ''} ${mine ? '你' : nameOf(card.color)}抽到 · 第 ${card.square} 格${duelNote}`;
  if (isNew) {
    shownCardSeq = card.seq;
    flip.classList.remove('is-open');
    void flip.offsetWidth;
    setTimeout(() => flip.classList.add('is-open'), 120);
    if (soundEnabled) {
      if (card.kind === 'task') { playTone(660, .12, 'sine', .05); setTimeout(() => playTone(990, .16, 'sine', .045), 110); }
      else { playTone(392, .14, 'sawtooth', .04); setTimeout(() => playTone(277, .22, 'sawtooth', .04), 140); }
    }
  }

  const actions = $('#card-actions');
  actions.textContent = '';
  const add = (label, className, handler) => {
    const button = document.createElement('button');
    button.className = `btn ${className}`;
    button.textContent = label;
    button.addEventListener('click', handler);
    actions.append(button);
    return button;
  };
  const doer = nameOf(card.color);
  const judge = nameOf(other(card.color));
  if (card.kind === 'task' && mine) {
    $('#card-hint').textContent = `做完等${judge}判定。真心话可以在右边聊天框里打字回答。`;
    if (card.canSwap) add('换一张（限一次）', 'btn-ghost', () => socket.emit('swapCard'));
  } else if (card.kind === 'task') {
    $('#card-hint').textContent = `${doer}做到了吗？没做到要抽一张惩罚卡。`;
    add('没做到', 'btn-danger', () => socket.emit('judgeTask', { done: false }));
    add('完成了 ✓', 'btn-good', () => socket.emit('judgeTask', { done: true }));
  } else if (mine) {
    $('#card-hint').textContent = `执行完由${judge}确认。${state.freePass[me] > 0 ? '实在不想做，可以用掉这局唯一的免死金牌。' : '免死金牌已经用掉了，乖乖受罚吧。'}`;
    if (state.freePass[me] > 0) add('🛡️ 用免死金牌', 'btn-pass', () => {
      if (window.confirm('这局只有一块免死金牌，确定现在用吗？')) socket.emit('usePass');
    });
  } else {
    $('#card-hint').textContent = `看${doer}执行完惩罚，再点确认。`;
    add('已执行 ✓', 'btn-good', () => socket.emit('confirmPenalty'));
  }
}

function renderResult() {
  const stage = $('#result-stage');
  if (state.phase !== 'over' || isBusy()) {
    stage.hidden = true;
    return;
  }
  stage.hidden = false;
  const won = state.result.winner === state.myColor;
  $('#result-mark').textContent = won ? '🏆' : (playerOf(state.result.winner)?.avatar || '🎲');
  $('#result-title').textContent = won ? '你赢了！' : `${nameOf(state.result.winner)}赢了`;
  let desc = won ? '第一个冲到了终点。' : '对方先到了终点，下一局扳回来！';
  if (state.result.resigned) desc = won ? '对方认输了。' : '你认输了。';
  if (state.result.left) desc = '对方离开了房间。等对方回来，或者把房间码发给新朋友。';
  $('#result-desc').textContent = desc;
  const twoPlayers = state.players.length === 2;
  $('#rematch').disabled = state.rematchRequested || !twoPlayers;
  $('#rematch').textContent = state.rematchRequested ? '等对方同意…' : '再来一局';
  $('#to-lobby').disabled = !twoPlayers;
  $('#rematch-status').textContent = state.rematchVotes > 0 && !state.rematchRequested ? '对方想再来一局！' : '再来一局时棋盘会重新打乱，输家先掷。';
}

/* ---------- 动态与聊天 ---------- */
function renderFeed() {
  const list = $('#feed');
  if (feedRoom !== state.code) {
    feedRoom = state.code;
    renderedFeedId = 0;
    list.textContent = '';
  }
  const nearBottom = list.scrollHeight - list.scrollTop - list.clientHeight < 80;
  let added = false;
  for (const entry of state.feed) {
    if (entry.id <= renderedFeedId) continue;
    renderedFeedId = entry.id;
    added = true;
    const li = document.createElement('li');
    if (entry.type === 'chat') {
      const mine = entry.color === state.myColor;
      li.className = `msg${mine ? ' mine' : ''}`;
      li.style.setProperty('--c', PLAYER_HEX[entry.color]);
      const avatar = document.createElement('span');
      avatar.className = 'av';
      avatar.textContent = playerOf(entry.color)?.avatar || '🙂';
      const bubble = document.createElement('span');
      bubble.className = 'bubble';
      bubble.textContent = entry.text;
      li.append(avatar, bubble);
      if (!mine && soundEnabled) playTone(880, .06, 'sine', .03);
    } else {
      li.className = `sys ${entry.tone || ''}`;
      li.textContent = entry.text;
    }
    list.append(li);
  }
  while (list.children.length > 150) list.firstChild.remove();
  if (added && nearBottom) list.scrollTop = list.scrollHeight;
}

/* ---------- 卡池管理 ---------- */
$('#open-pool').addEventListener('click', () => {
  $('#pool-dialog').hidden = false;
  renderPool();
});
document.querySelectorAll('.tab').forEach((tab) => tab.addEventListener('click', () => {
  poolTab = tab.dataset.tab;
  poolFilter = 'all';
  renderPool();
}));

function renderPool() {
  document.querySelectorAll('.tab').forEach((tab) => tab.classList.toggle('is-on', tab.dataset.tab === poolTab));
  $('#pool-cards').hidden = poolTab === 'words';
  $('#pool-words').hidden = poolTab !== 'words';
  $('#pool-count').textContent = `共 ${pool.cards.length} 张卡`;
  if (poolTab === 'words') return renderWords();

  const tiers = TIERS_OF[poolTab];
  const filter = $('#pool-filter');
  filter.textContent = '';
  for (const key of ['all', ...tiers]) {
    const chip = document.createElement('button');
    chip.className = `chip-btn${poolFilter === key ? ' is-on' : ''}`;
    const count = key === 'all' ? pool.cards.filter((card) => card.kind === poolTab).length : pool.cards.filter((card) => card.tier === key).length;
    chip.textContent = `${key === 'all' ? '全部' : TIER_META[key].label} ${count}`;
    chip.addEventListener('click', () => { poolFilter = key; renderPool(); });
    filter.append(chip);
  }
  const select = $('#add-tier');
  const keep = select.value;
  select.textContent = '';
  for (const tier of tiers) {
    const option = document.createElement('option');
    option.value = tier;
    option.textContent = TIER_META[tier].label;
    select.append(option);
  }
  select.value = tiers.includes(poolFilter) ? poolFilter : tiers.includes(keep) ? keep : tiers[0];

  const list = $('#card-list');
  list.textContent = '';
  const cards = pool.cards.filter((card) => card.kind === poolTab && (poolFilter === 'all' || card.tier === poolFilter)).slice().reverse();
  if (!cards.length) {
    const li = document.createElement('li');
    li.className = 'empty';
    li.textContent = '这一档还没有卡，在上面加一张吧。';
    list.append(li);
  }
  for (const card of cards) {
    const li = document.createElement('li');
    const dot = document.createElement('span');
    dot.className = 'tier-dot';
    dot.style.setProperty('--dot', TIER_META[card.tier].bg);
    dot.title = TIER_META[card.tier].label;
    const text = document.createElement('span');
    text.className = 'text';
    // 模板词高亮显示
    for (const part of card.text.split(/(\{[^{}]{1,8}\})/)) {
      if (!part) continue;
      if (/^\{[^{}]{1,8}\}$/.test(part)) {
        const slot = document.createElement('span');
        slot.className = 'slot';
        slot.textContent = part.slice(1, -1);
        slot.title = pool.words[part.slice(1, -1)] ? `从「${part.slice(1, -1)}」词库随机抽` : '词库里没有这个名字，会原样显示';
        text.append(slot);
      } else {
        text.append(document.createTextNode(part));
      }
    }
    const del = document.createElement('button');
    del.className = 'del';
    del.textContent = '✕';
    del.title = '删除这张卡';
    del.setAttribute('aria-label', `删除：${card.text}`);
    del.addEventListener('click', () => socket.emit('deleteCard', { id: card.id }));
    li.append(dot, text, del);
    list.append(li);
  }
}

$('#add-card-form').addEventListener('submit', (event) => {
  event.preventDefault();
  const text = $('#add-text').value.trim();
  if (!text) return;
  socket.emit('submitCard', { tier: $('#add-tier').value, text });
  $('#add-text').value = '';
});

const splitWords = (value) => value.split(/[\s,，、;；]+/).map((word) => word.trim()).filter(Boolean);

function renderWords() {
  const list = $('#word-list');
  list.textContent = '';
  for (const [key, words] of Object.entries(pool.words)) {
    const row = document.createElement('div');
    row.className = 'word-row';
    const label = document.createElement('span');
    label.className = 'key';
    label.textContent = `{${key}}`;
    const input = document.createElement('input');
    input.className = 'text-input';
    input.value = words.join('，');
    input.setAttribute('aria-label', `${key}词库`);
    input.addEventListener('change', () => {
      const next = splitWords(input.value);
      if (!next.length && !window.confirm(`清空后会删除「${key}」词库，确定吗？`)) {
        input.value = words.join('，');
        return;
      }
      socket.emit('setWords', { key, words: next });
      showToast(next.length ? `「${key}」词库已保存` : `已删除「${key}」词库`);
    });
    const del = document.createElement('button');
    del.className = 'icon-btn';
    del.textContent = '🗑';
    del.title = `删除「${key}」词库`;
    del.addEventListener('click', () => {
      if (window.confirm(`删除「${key}」词库？用到它的卡会原样显示 {${key}}。`)) socket.emit('setWords', { key, words: [] });
    });
    row.append(label, input, del);
    list.append(row);
  }
}

$('#add-word-form').addEventListener('submit', (event) => {
  event.preventDefault();
  const key = $('#new-word-key').value.trim().replace(/[{}]/g, '');
  const words = splitWords($('#new-word-values').value);
  if (!key || !words.length) return showToast('词库名和词都要填。');
  socket.emit('setWords', { key, words });
  $('#new-word-key').value = '';
  $('#new-word-values').value = '';
  showToast(`新建了「${key}」词库，卡面里写 {${key}} 就能用`);
});

$('#export-pool').addEventListener('click', () => {
  const data = { version: 1, exportedAt: new Date().toISOString(), cards: pool.cards, words: pool.words };
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.download = `任务飞行棋卡池-${new Date().toISOString().slice(0, 10)}.json`;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
});
$('#import-file').addEventListener('change', async (event) => {
  const file = event.target.files[0];
  event.target.value = '';
  if (!file) return;
  try {
    const data = JSON.parse(await file.text());
    if (window.confirm('把文件里的卡合并进现有卡池？已有的卡不会重复添加。')) socket.emit('importPool', { data, mode: 'merge' });
  } catch {
    showToast('这个文件读不出来，请选导出的 .json 备份文件。');
  }
});
$('#reset-pool').addEventListener('click', () => {
  if (window.confirm('把被删掉的默认卡补回来？你们自己加的卡不会受影响。')) socket.emit('resetPool');
});

/* ---------- 投稿 ---------- */
$('#open-submit').addEventListener('click', () => {
  $('#submit-dialog').hidden = false;
  renderSubmitTiers();
  setTimeout(() => $('#submit-text').focus(), 50);
});
function renderSubmitTiers() {
  const row = $('#submit-tiers');
  row.textContent = '';
  for (const tier of [...TIERS_OF.task, ...TIERS_OF.penalty]) {
    const meta = TIER_META[tier];
    const chip = document.createElement('button');
    chip.className = 'chip-btn';
    chip.style.setProperty('--tier-bg', meta.bg);
    chip.setAttribute('aria-pressed', String(tier === submitTier));
    chip.textContent = `${meta.kind === 'task' ? '任务' : '惩罚'} · ${meta.label}`;
    chip.addEventListener('click', () => { submitTier = tier; renderSubmitTiers(); });
    row.append(chip);
  }
}
$('#submit-card').addEventListener('click', () => {
  const text = $('#submit-text').value.trim();
  if (!text) return showToast('写点内容再投稿吧。');
  socket.emit('submitCard', { tier: submitTier, text });
});

/* ---------- 道具 ---------- */
function updateItemButtons() {
  const ready = Boolean(state && state.players.length === 2);
  const cooling = Date.now() < itemCooldownUntil;
  document.querySelectorAll('.item').forEach((button) => { button.disabled = !ready || cooling; });
}

function throwItem(item) {
  if (!ITEM_META[item] || !state || state.players.length !== 2 || Date.now() < itemCooldownUntil) return;
  itemCooldownUntil = Date.now() + 2_000;
  updateItemButtons();
  socket.emit('throwItem', { item });
}

function playDiceSound() {
  primeAudio();
  if (!audioContext) return;
  for (let i = 0; i < 5; i++) setTimeout(() => playNoise(.04, .07, 2400), i * 95 + Math.random() * 30);
}

function playFanfare(won) {
  primeAudio();
  if (!audioContext) return;
  const notes = won ? [523, 659, 784, 1047] : [392, 349, 330];
  notes.forEach((frequency, index) => setTimeout(() => playTone(frequency, .2, 'triangle', .055), index * 140));
}

function onItemThrown(event) {
  const meta = ITEM_META[event.item];
  if (!meta || !state) return;
  const isSender = event.fromSocketId === socket.id;
  const senderIsMe = event.fromColor === state.myColor;
  const fromCard = document.querySelector(senderIsMe ? '#seat-me' : '#seat-rival');
  const toCard = document.querySelector(senderIsMe ? '#seat-rival' : '#seat-me');
  const arrive = () => handleItemArrival(event, meta, isSender);
  if (!effectsEnabled) {
    arrive();
    return;
  }
  animateItemFlight(meta.icon, fromCard, toCard, event.item === 'slipper').then(arrive);
}

function animateItemFlight(icon, fromCard, toCard, spins) {
  if (!fromCard || !toCard) return Promise.resolve();
  const startRect = fromCard.getBoundingClientRect();
  const endRect = toCard.getBoundingClientRect();
  const startX = startRect.left + startRect.width / 2;
  const startY = startRect.top + startRect.height / 2;
  const endX = endRect.left + endRect.width / 2;
  const endY = endRect.top + endRect.height / 2;
  const projectile = document.createElement('div');
  projectile.className = 'item-flight';
  projectile.textContent = icon;
  projectile.style.left = `${startX}px`;
  projectile.style.top = `${startY}px`;
  effectsLayer.append(projectile);

  return new Promise((resolve) => {
    let finished = false;
    const finish = () => {
      if (finished) return;
      finished = true;
      projectile.remove();
      resolve();
    };
    if (typeof projectile.animate === 'function') {
      const dx = endX - startX;
      const dy = endY - startY;
      const rotation = spins ? '900deg' : '360deg';
      const animation = projectile.animate([
        { transform: 'translate(-50%, -50%) scale(.65) rotate(0deg)' },
        { transform: `translate(calc(-50% + ${dx}px), calc(-50% + ${dy}px)) scale(1.2) rotate(${rotation})` },
      ], { duration: 680, easing: 'cubic-bezier(.18,.72,.22,1)', fill: 'forwards' });
      animation.onfinish = finish;
    }
    setTimeout(finish, 900);
  });
}

function handleItemArrival(event, meta, isSender) {
  if (soundEnabled) playItemSound(event.item);
  if (isSender) {
    showToast('命中！');
    return;
  }
  showToast(`对手向你扔了一个${meta.name}`);
  if (!effectsEnabled) return;

  if (event.item === 'egg' || event.item === 'tomato') spawnSplatter(event.item);
  else if (event.item === 'flower') spawnPetalRain();
  else if (event.item === 'heart') spawnHeartRise();
  else if (event.item === 'slipper') shakeScreen(false);
  else if (event.item === 'bomb') {
    spawnBombFlash();
    shakeScreen(true);
  }
}

function spawnSplatter(kind) {
  const group = document.createElement('div');
  group.className = `effect-splat effect-${kind}`;
  group.style.left = `${18 + Math.random() * 64}%`;
  group.style.top = `${20 + Math.random() * 60}%`;
  const core = document.createElement('span');
  core.className = 'splat-core';
  group.append(core);
  for (let i = 0; i < 13; i++) {
    const bit = document.createElement('span');
    const angle = Math.random() * Math.PI * 2;
    const distance = 28 + Math.random() * 75;
    bit.className = 'splat-bit';
    bit.style.setProperty('--x', `${Math.cos(angle) * distance}px`);
    bit.style.setProperty('--y', `${Math.sin(angle) * distance}px`);
    bit.style.setProperty('--rot', `${Math.random() * 180}deg`);
    bit.style.setProperty('--size', `${7 + Math.random() * 13}px`);
    bit.style.setProperty('--delay', `${Math.random() * .1}s`);
    group.append(bit);
  }
  for (let i = 0; i < 5; i++) {
    const drip = document.createElement('span');
    drip.className = 'splat-drip';
    drip.style.setProperty('--left', `${28 + i * 11 + Math.random() * 5}%`);
    drip.style.setProperty('--width', `${9 + Math.random() * 10}px`);
    drip.style.setProperty('--height', `${22 + Math.random() * 25}px`);
    drip.style.setProperty('--delay', `${Math.random() * .2}s`);
    group.append(drip);
  }
  effectsLayer.append(group);
  setTimeout(() => group.remove(), 3_300);
}

function spawnPetalRain() {
  const group = document.createElement('div');
  group.className = 'screen-effect';
  const colors = ['#f28bac', '#ffc5d3', '#e8678c', '#fff0f4'];
  for (let i = 0; i < 28; i++) {
    const petal = document.createElement('span');
    petal.className = 'petal';
    petal.style.setProperty('--left', `${Math.random() * 100}%`);
    petal.style.setProperty('--drift', `${-70 + Math.random() * 140}px`);
    petal.style.setProperty('--spin', `${180 + Math.random() * 720}deg`);
    petal.style.setProperty('--delay', `${Math.random() * .7}s`);
    petal.style.setProperty('--petal-color', colors[Math.floor(Math.random() * colors.length)]);
    group.append(petal);
  }
  effectsLayer.append(group);
  setTimeout(() => group.remove(), 3_500);
}

function spawnHeartRise() {
  const group = document.createElement('div');
  group.className = 'screen-effect';
  for (let i = 0; i < 9; i++) {
    const heart = document.createElement('span');
    heart.className = 'floating-heart';
    heart.textContent = '❤️';
    heart.style.setProperty('--left', `${18 + Math.random() * 64}%`);
    heart.style.setProperty('--drift', `${-45 + Math.random() * 90}px`);
    heart.style.setProperty('--delay', `${Math.random() * .75}s`);
    heart.style.setProperty('--size', `${22 + Math.random() * 24}px`);
    group.append(heart);
  }
  effectsLayer.append(group);
  setTimeout(() => group.remove(), 3_500);
}

function spawnBombFlash() {
  const flash = document.createElement('div');
  flash.className = 'white-flash';
  effectsLayer.append(flash);
  setTimeout(() => flash.remove(), 600);
}

function shakeScreen(heavy) {
  const className = heavy ? 'hit-shake-heavy' : 'hit-shake';
  document.body.classList.remove('hit-shake', 'hit-shake-heavy');
  requestAnimationFrame(() => document.body.classList.add(className));
  setTimeout(() => document.body.classList.remove(className), heavy ? 560 : 280);
}

/* ---------- 音效 ---------- */

function primeAudio() {
  const AudioContextClass = window.AudioContext || window.webkitAudioContext;
  if (!AudioContextClass) return;
  try {
    if (!audioContext) audioContext = new AudioContextClass();
    if (audioContext.state === 'suspended') audioContext.resume().catch(() => {});
  } catch { /* Web Audio 不可用时只跳过音效 */ }
}

function playItemSound(item) {
  primeAudio();
  if (!audioContext) return;
  if (item === 'flower' || item === 'heart') {
    const frequency = item === 'heart' ? 880 : 660;
    playTone(frequency, .22, 'sine', .07);
    if (item === 'heart') setTimeout(() => playTone(1175, .2, 'sine', .045), 90);
  } else if (item === 'bomb') {
    playNoise(.42, .18, 90);
    playTone(62, .4, 'sawtooth', .09);
  } else if (item === 'slipper') {
    playNoise(.13, .12, 220);
    playTone(155, .14, 'triangle', .045);
  } else {
    playNoise(item === 'egg' ? .17 : .12, .1, item === 'egg' ? 1200 : 520);
  }
}

function playTone(frequency, duration, type, volume) {
  if (!audioContext) return;
  const oscillator = audioContext.createOscillator();
  const gain = audioContext.createGain();
  const start = audioContext.currentTime;
  oscillator.type = type;
  oscillator.frequency.setValueAtTime(frequency, start);
  gain.gain.setValueAtTime(volume, start);
  gain.gain.exponentialRampToValueAtTime(.001, start + duration);
  oscillator.connect(gain);
  gain.connect(audioContext.destination);
  oscillator.start(start);
  oscillator.stop(start + duration);
}

function playNoise(duration, volume, highpass) {
  if (!audioContext) return;
  const sampleRate = audioContext.sampleRate;
  const buffer = audioContext.createBuffer(1, Math.ceil(sampleRate * duration), sampleRate);
  const samples = buffer.getChannelData(0);
  for (let i = 0; i < samples.length; i++) samples[i] = (Math.random() * 2 - 1) * (1 - i / samples.length);
  const source = audioContext.createBufferSource();
  const filter = audioContext.createBiquadFilter();
  const gain = audioContext.createGain();
  const start = audioContext.currentTime;
  source.buffer = buffer;
  filter.type = 'highpass';
  filter.frequency.setValueAtTime(highpass, start);
  gain.gain.setValueAtTime(volume, start);
  gain.gain.exponentialRampToValueAtTime(.001, start + duration);
  source.connect(filter);
  filter.connect(gain);
  gain.connect(audioContext.destination);
  source.start(start);
  source.stop(start + duration);
}

function showToast(message) {
  toast.textContent = message;
  toast.classList.add('visible');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.remove('visible'), 2600);
}
