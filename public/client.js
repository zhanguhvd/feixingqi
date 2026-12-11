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
const SQUARE_INFO = {
  start: () => ['🚩', '起点'],
  finish: () => ['🏁', '终点'],
  task: () => ['任', ''],
  forward: (square) => ['⏩', `前进${square.value}`],
  back: (square) => ['⏪', `后退${square.value}`],
  again: () => ['🎲', '再掷'],
  pause: () => ['⏸', '暂停'],
  swap: () => ['🔄', '换位'],
};
const LANDING_TOAST = {
  forward: (square) => `⏩ 前进 ${square.value} 格！`,
  back: (square) => `⏪ 后退 ${square.value} 格`,
  again: () => '🎲 再掷一次！',
  pause: () => '⏸ 暂停一回合',
  swap: () => '🔄 交换位置！',
};
const STEP_MS = 190;
const ITEM_META = {
  egg: { icon: '🥚', name: '鸡蛋' },
  tomato: { icon: '🍅', name: '番茄' },
  flower: { icon: '🌹', name: '鲜花' },
  heart: { icon: '❤️', name: '爱心' },
  slipper: { icon: '🩴', name: '拖鞋' },
  bomb: { icon: '💣', name: '炸弹' },
};

let state = null;
let pool = { cards: [], words: {} };
let display = null;
let busyUntil = 0;
let moveAnimating = false;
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
window.addEventListener('resize', () => scheduleLayout());
window.matchMedia('(max-width: 760px)').addEventListener('change', () => { builtBoardKey = null; render(); });
setInterval(updateItemButtons, 150);

const isBusy = () => Date.now() < busyUntil;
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
    rollDiceAnimation(state.dice.value);
    delay = 640;
  } else if (state.dice) {
    setDiceFace(state.dice.value);
  }
  if (state.lastMove && state.lastMove.seq !== lastMoveSeq) {
    lastMoveSeq = state.lastMove.seq;
    playMove(state.lastMove, delay);
  } else if (!isBusy() && state.positions) {
    display = { ...state.positions };
  }
  render();
  if (state.phase === 'over' && announcedGame !== `${state.code}:${state.gameNumber}`) {
    announcedGame = `${state.code}:${state.gameNumber}`;
    if (soundEnabled) setTimeout(() => playFanfare(state.result?.winner === state.myColor), Math.max(0, busyUntil - Date.now()));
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
      meta.textContent = `第 ${position} 格${state.paused?.[color] ? ' · 暂停中' : ''}`;
      const pass = document.createElement('span');
      pass.className = `pass-badge${state.freePass?.[color] > 0 ? '' : ' used'}`;
      pass.textContent = ' 🛡️';
      pass.title = state.freePass?.[color] > 0 ? '免死金牌还在' : '免死金牌已用掉';
      meta.append(pass);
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

function renderLobby() {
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

/* ---------- 棋盘 ---------- */
const boardCols = () => (window.matchMedia('(max-width: 760px)').matches ? 6 : 8);

function renderBoard() {
  if (!state.board) return;
  const cols = boardCols();
  const key = `${state.code}:${state.gameNumber}:${cols}`;
  if (builtBoardKey !== key) {
    builtBoardKey = key;
    const tiles = $('#tiles');
    tiles.textContent = '';
    tiles.style.setProperty('--cols', cols);
    state.board.forEach((square, index) => {
      const row = Math.floor(index / cols);
      const offset = index % cols;
      const col = row % 2 === 0 ? offset : cols - 1 - offset;
      const tile = document.createElement('div');
      tile.className = `tile t-${square.type}`;
      tile.id = `tile-${index}`;
      tile.style.gridRow = String(row + 1);
      tile.style.gridColumn = String(col + 1);
      const [icon, label] = SQUARE_INFO[square.type](square);
      tile.title = square.type === 'task' ? `第 ${index} 格：任务格，踩到抽一张任务卡` : `第 ${index} 格：${label || icon}`;
      const no = document.createElement('span'); no.className = 'tile-no'; no.textContent = index;
      const iconEl = document.createElement('span'); iconEl.className = 'tile-icon'; iconEl.textContent = icon;
      tile.append(no, iconEl);
      if (label) {
        const labelEl = document.createElement('span'); labelEl.className = 'tile-label'; labelEl.textContent = label;
        tile.append(labelEl);
      }
      tiles.append(tile);
    });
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
    scheduleLayout();
  }
  for (const color of ['r', 'b']) {
    const token = $(`#token-${color}`);
    if (token) token.querySelector('.bob').textContent = playerOf(color)?.avatar || (color === 'r' ? '🔴' : '🔵');
  }
  placeTokens();
}

let layoutFrame = 0;
function scheduleLayout() {
  if (layoutFrame) return;
  layoutFrame = requestAnimationFrame(() => {
    layoutFrame = 0;
    drawRoad();
    placeTokens(false);
  });
}

function tileCenter(index) {
  const tile = $(`#tile-${index}`);
  if (!tile) return null;
  return { x: tile.offsetLeft + tile.offsetWidth / 2, y: tile.offsetTop + tile.offsetHeight / 2, size: tile.offsetWidth };
}

// 把所有格子的中心连成一条虚线小路，看出蛇形的走向。
function drawRoad() {
  const svg = $('#road');
  if (!state?.board || !svg) return;
  const points = state.board.map((_, index) => tileCenter(index)).filter(Boolean);
  if (!points.length) return;
  const d = points.map((point, i) => `${i ? 'L' : 'M'}${point.x.toFixed(1)} ${point.y.toFixed(1)}`).join(' ');
  svg.innerHTML = `<path d="${d}" fill="none" stroke="rgba(255,255,255,.09)" stroke-width="${Math.max(10, points[0].size * .32)}" stroke-linejoin="round" stroke-linecap="round"/>`
    + `<path d="${d}" fill="none" stroke="rgba(255,255,255,.22)" stroke-width="2" stroke-dasharray="2 9" stroke-linecap="round"/>`;
}

function placeTokens(animate = true) {
  if (!display || !state?.board) return;
  const same = display.r === display.b;
  for (const color of ['r', 'b']) {
    const token = $(`#token-${color}`);
    const center = tileCenter(display[color]);
    if (!token || !center) continue;
    const present = Boolean(playerOf(color)) || state.phase === 'over';
    token.hidden = !present;
    const size = Math.round(center.size * .56);
    const shift = same ? (color === state.myColor ? -1 : 1) * size * .3 : 0;
    token.style.setProperty('--size', `${size}px`);
    if (!animate) token.style.transition = 'none';
    token.style.transform = `translate(${center.x - size / 2 + shift}px, ${center.y - size / 2 - (same ? 0 : size * .08)}px)`;
    if (!animate) requestAnimationFrame(() => { token.style.transition = ''; });
    token.style.zIndex = color === state.turn ? '2' : '1';
  }
}

function hopToken(color) {
  const token = $(`#token-${color}`);
  if (!token) return;
  token.classList.remove('hop');
  void token.offsetWidth;
  token.classList.add('hop');
}

/* ---------- 骰子与走棋动画 ---------- */
function setDiceFace(value) {
  diceEl.dataset.value = String(value);
  diceEl.setAttribute('aria-label', `骰子 ${value} 点`);
}

function rollDiceAnimation(finalValue) {
  const duration = 620;
  busyUntil = Math.max(busyUntil, Date.now() + duration);
  diceEl.classList.remove('rolling');
  void diceEl.offsetWidth;
  diceEl.classList.add('rolling');
  if (soundEnabled) playDiceSound();
  const ticker = setInterval(() => setDiceFace(1 + Math.floor(Math.random() * 6)), 80);
  timers.push(ticker);
  timers.push(setTimeout(() => {
    clearInterval(ticker);
    setDiceFace(finalValue);
    diceEl.classList.remove('rolling');
    if (!moveAnimating && state?.positions) display = { ...state.positions };
    render();
  }, duration));
}

function clearTimers() {
  for (const timer of timers) { clearTimeout(timer); clearInterval(timer); }
  timers = [];
  busyUntil = 0;
  moveAnimating = false;
}

function playMove(move, delay) {
  if (!display) display = { r: 0, b: 0 };
  display[move.color] = move.from;
  moveAnimating = true;
  const total = delay + move.path.length * STEP_MS;
  busyUntil = Math.max(busyUntil, Date.now() + total + 120);
  move.path.forEach((position, index) => {
    timers.push(setTimeout(() => {
      display[move.color] = position;
      const last = index === move.path.length - 1;
      if (move.kind === 'swap' && last) display = { ...state.positions };
      hopToken(move.color);
      if (move.kind === 'swap' && last) hopToken(other(move.color));
      if (soundEnabled) playTone(320 + index * 22, .05, 'triangle', .035);
      placeTokens();
      renderSeats();
    }, delay + (index + 1) * STEP_MS));
  });
  timers.push(setTimeout(() => {
    display = { ...state.positions };
    busyUntil = 0;
    moveAnimating = false;
    afterLanding(move);
    render();
  }, total + 140));
}

function afterLanding(move) {
  const landing = Math.min(state.finish, move.from + (state.dice?.value || 0));
  const square = state.board?.[landing];
  const tile = $(`#tile-${landing}`);
  if (tile) {
    tile.classList.remove('pulse');
    void tile.offsetWidth;
    tile.classList.add('pulse');
  }
  if (square && LANDING_TOAST[square.type]) {
    const who = move.color === state.myColor ? '你' : nameOf(move.color);
    showToast(`${who}踩到 ${LANDING_TOAST[square.type](square)}`);
    if (soundEnabled) {
      if (['forward', 'again'].includes(square.type)) { playTone(660, .1, 'triangle', .05); setTimeout(() => playTone(880, .14, 'triangle', .05), 90); }
      else if (['back', 'pause'].includes(square.type)) { playTone(330, .12, 'triangle', .05); setTimeout(() => playTone(220, .16, 'triangle', .05), 100); }
      else if (square.type === 'swap') { playTone(520, .1, 'sine', .05); setTimeout(() => playTone(520, .1, 'sine', .05), 140); }
    }
  }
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
  else text = myTurn ? '轮到你了！' : `等${nameOf(state.turn)}掷骰子`;
  $('#turn-text').textContent = text;
  $('#roll-dice').textContent = canRoll ? '掷骰子' : myTurn && state.step === 'roll' ? '…' : '等待中';
}

/* ---------- 抽卡 ---------- */
function renderCard() {
  const stage = $('#card-stage');
  const card = state.card;
  if (!card || state.phase !== 'playing' || isBusy()) {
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
  $('#card-owner').textContent = `${owner?.avatar || ''} ${mine ? '你' : nameOf(card.color)}抽到 · 第 ${card.square} 格`;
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
