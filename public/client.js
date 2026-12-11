const socket = io();
const B = window.FlyBoard;
const home = document.querySelector('#home');
const game = document.querySelector('#game');
const canvas = document.querySelector('#board');
const ctx = canvas.getContext('2d');
const homeError = document.querySelector('#home-error');
const toast = document.querySelector('#toast');
const effectsLayer = document.querySelector('#effects-layer');
const resultDialog = document.querySelector('#result-dialog');
const diceEl = document.querySelector('#dice');

const GRID = 15;
const COLOR_HEX = { r: '#d9483b', g: '#3f9b5a', y: '#e0a823', b: '#3b78c9' };
const COLOR_SOFT = { r: '#f6d9d4', g: '#d8ecdc', y: '#f8eac4', b: '#d6e3f5' };
const COLOR_DARK = { r: '#a8322a', g: '#2c7443', y: '#b07f10', b: '#2a5a9c' };
// 让自己的机场始终在左下角：按颜色决定把棋盘逆时针转几次 90°。
const VIEW_TURNS = { r: 1, g: 2, y: 3, b: 0 };
const PLANE_GLYPH = '✈︎';
const STEP_MS = { takeoff: 320, step: 150, jump: 300, fly: 560 };
const ITEM_META = {
  egg: { icon: '🥚', name: '鸡蛋' },
  tomato: { icon: '🍅', name: '番茄' },
  flower: { icon: '🌹', name: '鲜花' },
  heart: { icon: '❤️', name: '爱心' },
  slipper: { icon: '🩴', name: '拖鞋' },
  bomb: { icon: '💣', name: '炸弹' },
};

let state = null;
let toastTimer;
let announcedGame = null;
let lastSeenDiceSeq = null;
let lastSeenMoveSeq = null;
let diceRollingUntil = 0;
let animation = null;
let frameRequested = false;
let movePending = false;
let itemTarget = null;
let itemCooldownUntil = 0;
let effectsEnabled = true;
let soundEnabled = true;
let audioContext = null;

const colorName = (color) => B.COLOR_NAMES[color];

document.querySelector('#create-room').addEventListener('click', () => {
  homeError.textContent = '';
  if (soundEnabled) primeAudio();
  socket.emit('createRoom');
});
document.querySelector('#join-room').addEventListener('click', joinRoom);
document.querySelector('#room-code-input').addEventListener('keydown', (event) => {
  if (event.key === 'Enter') joinRoom();
});
document.querySelector('#room-code-input').addEventListener('input', (event) => {
  event.target.value = event.target.value.replace(/\D/g, '').slice(0, 4);
});
document.querySelector('#back-home').addEventListener('click', () => {
  if (state?.started && !state.result && !isOut() && !window.confirm('返回首页会退出当前对局，确定吗？')) return;
  socket.emit('leaveRoom');
  game.hidden = true;
  home.hidden = false;
  state = null;
});
document.querySelector('#start-game').addEventListener('click', () => socket.emit('startGame'));
document.querySelector('#roll-dice').addEventListener('click', () => {
  if (soundEnabled) primeAudio();
  socket.emit('rollDice');
});
document.querySelector('#rematch').addEventListener('click', () => socket.emit('rematch'));
document.querySelector('#resign').addEventListener('click', () => {
  if (window.confirm('确定要认输吗？你的飞机会全部撤出本局。')) socket.emit('resign');
});
document.querySelector('#close-result').addEventListener('click', () => { resultDialog.hidden = true; });
document.querySelectorAll('.item-button').forEach((button) => {
  button.addEventListener('click', () => throwItem(button.dataset.item));
});
document.querySelector('#item-fold').addEventListener('click', (event) => {
  const toolbar = document.querySelector('#item-toolbar');
  const expanded = toolbar.classList.toggle('is-open');
  event.currentTarget.setAttribute('aria-expanded', String(expanded));
});
document.querySelector('#effects-toggle').addEventListener('click', (event) => {
  effectsEnabled = !effectsEnabled;
  event.currentTarget.setAttribute('aria-pressed', String(effectsEnabled));
});
document.querySelector('#sound-toggle').addEventListener('click', (event) => {
  soundEnabled = !soundEnabled;
  event.currentTarget.setAttribute('aria-pressed', String(soundEnabled));
  if (soundEnabled) primeAudio();
});
document.querySelector('#player-cards').addEventListener('click', (event) => {
  const card = event.target.closest('.player-card.targetable');
  if (!card) return;
  itemTarget = card.dataset.color;
  renderPlayerCards();
});
setInterval(updateItemButtons, 120);
canvas.addEventListener('click', onBoardClick);
window.addEventListener('resize', requestRender);
if ('ResizeObserver' in window) new ResizeObserver(requestRender).observe(canvas.parentElement);

function joinRoom() {
  homeError.textContent = '';
  const code = document.querySelector('#room-code-input').value.trim();
  if (!/^\d{4}$/.test(code)) {
    homeError.textContent = '请输入 4 位数字房间码。';
    return;
  }
  if (soundEnabled) primeAudio();
  socket.emit('joinRoom', { code });
}

socket.on('roomState', (nextState) => {
  const previous = state;
  state = nextState;
  movePending = false;
  home.hidden = true;
  game.hidden = false;
  homeError.textContent = '';

  if (!previous || previous.code !== state.code || previous.gameNumber !== state.gameNumber) {
    // 新房间或新的一局：不回放旧动画。
    lastSeenDiceSeq = state.dice?.seq ?? null;
    lastSeenMoveSeq = state.lastMove?.seq ?? null;
    animation = null;
    resultDialog.hidden = true;
  }
  if (state.dice && state.dice.seq !== lastSeenDiceSeq) {
    lastSeenDiceSeq = state.dice.seq;
    rollDiceAnimation(state.dice.value);
  } else if (state.dice) {
    setDiceFace(state.dice.value);
  }
  if (state.lastMove && state.lastMove.seq !== lastSeenMoveSeq) {
    lastSeenMoveSeq = state.lastMove.seq;
    startMoveAnimation(state.lastMove);
  }
  if (itemTarget && !state.players.some((player) => player.color === itemTarget && !player.isYou)) itemTarget = null;

  renderState();
  if (state.result && announcedGame !== `${state.code}:${state.gameNumber}`) {
    announcedGame = `${state.code}:${state.gameNumber}`;
    // 等最后一步动画放完再弹结果。
    setTimeout(showResult, animation ? animationDuration(animation.move) + 200 : 300);
  }
});

socket.on('gameError', (message) => {
  movePending = false;
  if (home.hidden) showToast(message);
  else homeError.textContent = message;
});
socket.on('gameNotice', showToast);
socket.on('itemThrown', onItemThrown);
socket.on('itemError', (message) => {
  itemCooldownUntil = 0;
  updateItemButtons();
  showToast(message);
});

const me = () => state?.players.find((player) => player.isYou);
const isOut = () => Boolean(me()?.out);
const isMyTurn = () => Boolean(state && state.started && !state.result && state.turn === state.myColor && !isOut());

function renderState() {
  if (!state) return;
  document.querySelector('#room-code').textContent = state.code;
  document.querySelector('#player-color').textContent = `你是${colorName(state.myColor)}`;
  document.querySelector('#player-count').textContent = `${state.players.length} / 4`;
  const status = document.querySelector('#game-status');
  const turnLabel = document.querySelector('#turn-label');
  const sideHint = document.querySelector('#side-hint');
  const rolling = Date.now() < diceRollingUntil;

  const lobby = !state.started;
  document.querySelector('#dice-panel').hidden = lobby;
  const startButton = document.querySelector('#start-game');
  startButton.hidden = !lobby || !state.isHost;
  startButton.disabled = state.players.length < 2;
  startButton.textContent = state.players.length < 2 ? '至少 2 人才能开始' : `开始游戏（${state.players.length} 人）`;

  const rollButton = document.querySelector('#roll-dice');
  rollButton.disabled = !(isMyTurn() && state.phase === 'roll') || rolling;
  rollButton.textContent = isMyTurn() && state.phase === 'roll' ? '掷骰子' : isMyTurn() && state.phase === 'move' ? '选择飞机' : '等待中';
  diceEl.classList.toggle('is-six', Boolean(state.dice && state.dice.value === 6 && !rolling));

  document.querySelector('#live-actions').hidden = !(state.started && !state.result && !isOut());
  const rematch = document.querySelector('#rematch');
  rematch.hidden = !state.result;
  rematch.disabled = state.rematchRequested;
  rematch.textContent = state.rematchRequested ? '已申请再来一局' : '再来一局';
  document.querySelector('#rematch-status').textContent = state.result && state.rematchVotes > 0
    ? `已同意 ${state.rematchVotes}/${state.players.length}，全部同意后开始` : '';

  if (lobby) {
    status.textContent = '等待开始'; status.className = 'status-pill waiting';
    turnLabel.textContent = '等待开始';
    sideHint.textContent = state.isHost
      ? '把房间码分享给朋友。2–4 人到齐后点击「开始游戏」。'
      : '已加入房间，等待房主开始游戏。';
  } else if (state.result) {
    const won = state.result.winner === state.myColor;
    status.textContent = won ? '你获胜了！' : '本局结束'; status.className = 'status-pill active';
    turnLabel.textContent = `${colorName(state.result.winner)}获胜`;
    sideHint.textContent = '所有人都点击「再来一局」后开始新的一局；新朋友也可以在这时加入。';
  } else if (isOut()) {
    status.textContent = '你已退出本局'; status.className = 'status-pill';
    turnLabel.textContent = colorName(state.turn);
    sideHint.textContent = '你可以继续观战，本局结束后可以一起再来一局。';
  } else if (isMyTurn()) {
    const picking = state.phase === 'move' && !rolling;
    status.textContent = picking ? '选择要走的飞机' : '轮到你掷骰子';
    status.className = 'status-pill active';
    turnLabel.textContent = `${colorName(state.turn)}（你）`;
    sideHint.textContent = picking
      ? `你掷出了 ${state.dice.value}，点击棋盘上闪烁的飞机。`
      : '点击「掷骰子」。掷出 6 可以起飞，并且能再掷一次。';
  } else {
    status.textContent = `等待${colorName(state.turn)}`; status.className = 'status-pill';
    turnLabel.textContent = colorName(state.turn);
    sideHint.textContent = state.phase === 'move' ? `${colorName(state.turn)}正在选择飞机…` : `${colorName(state.turn)}正在掷骰子…`;
  }

  renderPlayerCards();
  renderLog();
  updateItemButtons();
  canvas.classList.toggle('can-pick', isMyTurn() && state.phase === 'move');
  requestRender();
}

function renderPlayerCards() {
  const container = document.querySelector('#player-cards');
  container.textContent = '';
  if (!itemTarget && state) {
    const others = state.players.filter((player) => !player.isYou);
    itemTarget = others[0]?.color || null;
  }
  for (const color of B.COLORS) {
    const player = state.players.find((participant) => participant.color === color);
    const card = document.createElement('div');
    card.className = 'player-card';
    card.id = `card-${color}`;
    card.dataset.color = color;
    card.style.setProperty('--turn-color', COLOR_HEX[color]);
    const chip = document.createElement('span');
    chip.className = `player-chip chip-${color}`;
    const copy = document.createElement('span');
    copy.className = 'player-card-copy';
    const title = document.createElement('strong');
    const sub = document.createElement('small');
    if (player) {
      title.textContent = player.isYou ? `${colorName(color)}（你）` : colorName(color);
      sub.textContent = player.out ? '已退出' : player.isHost ? '房主' : '玩家';
      if (state.started && state.turn === color && !state.result) card.classList.add('is-turn');
      if (player.out) card.classList.add('is-out');
      if (!player.isYou) {
        card.classList.add('targetable');
        card.title = '点选后可以向他扔道具';
        if (itemTarget === color) card.classList.add('is-target');
      }
    } else {
      chip.className = 'player-chip waiting-chip';
      card.classList.add('is-empty');
      title.textContent = colorName(color);
      sub.textContent = state.started && !state.result ? '本局未参加' : '空位';
    }
    copy.append(title, sub);
    card.append(chip, copy);
    if (player && state.started) {
      const arrived = document.createElement('span');
      arrived.className = 'arrived';
      arrived.textContent = `${player.arrived}/4`;
      arrived.title = '已到达终点的飞机';
      card.append(arrived);
    }
    container.append(card);
  }
  const target = document.querySelector('#item-target');
  target.textContent = itemTarget ? `→ ${colorName(itemTarget)}` : '';
}

function renderLog() {
  const list = document.querySelector('#event-log');
  list.textContent = '';
  for (const line of state.log) {
    const li = document.createElement('li');
    li.textContent = line;
    list.append(li);
  }
  if (!state.log.length) {
    const li = document.createElement('li');
    li.textContent = '开局后这里会显示掷骰子、起飞、撞机等动态。';
    list.append(li);
  }
  list.scrollTop = list.scrollHeight;
}

/* ---------- 骰子 ---------- */

function setDiceFace(value) {
  diceEl.dataset.value = String(value);
  diceEl.setAttribute('aria-label', `骰子：${value} 点`);
}

function rollDiceAnimation(finalValue) {
  const duration = 600;
  diceRollingUntil = Date.now() + duration;
  diceEl.classList.remove('rolling');
  void diceEl.offsetWidth;
  diceEl.classList.add('rolling');
  if (soundEnabled) playDiceSound();
  const timer = setInterval(() => setDiceFace(1 + Math.floor(Math.random() * 6)), 70);
  setTimeout(() => {
    clearInterval(timer);
    setDiceFace(finalValue);
    diceEl.classList.remove('rolling');
    renderState();
  }, duration);
}

/* ---------- 棋盘坐标与绘制 ---------- */

function metrics() {
  const rect = canvas.getBoundingClientRect();
  return { rect, size: rect.width, cell: rect.width / GRID };
}

// 输入浮点格坐标 [row, col]，返回旋转后画布上的像素点。
function toPixel(row, col, cell) {
  let x = col; let y = row;
  const turns = state ? VIEW_TURNS[state.myColor] : 0;
  for (let i = 0; i < turns; i++) [x, y] = [y, GRID - x];
  return [x * cell, y * cell];
}

function cellRect(row, col, cell, inset = 0) {
  const corners = [toPixel(row, col, cell), toPixel(row + 1, col + 1, cell)];
  const x = Math.min(corners[0][0], corners[1][0]) + inset;
  const y = Math.min(corners[0][1], corners[1][1]) + inset;
  return [x, y, cell - inset * 2, cell - inset * 2];
}

function roundRect(x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function requestRender() {
  if (frameRequested) return;
  frameRequested = true;
  requestAnimationFrame(() => {
    frameRequested = false;
    drawBoard();
    const pulsing = isMyTurn() && state.phase === 'move' && Date.now() >= diceRollingUntil;
    if (animation || pulsing) requestRender();
  });
}

function drawBoard() {
  if (!state || game.hidden) return;
  const { rect, size, cell } = metrics();
  if (!rect.width) return;
  const dpr = window.devicePixelRatio || 1;
  canvas.width = Math.round(size * dpr);
  canvas.height = Math.round(size * dpr);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

  ctx.fillStyle = '#fbf8f1';
  roundRect(0, 0, size, size, cell * .35);
  ctx.fill();

  drawHangars(cell);
  drawCenter(cell);
  drawTrack(cell);
  drawFlights(cell);
  drawPlanes(cell);
}

function drawHangars(cell) {
  for (const color of B.COLORS) {
    const [r0, c0] = B.HANGAR[color];
    const [x, y] = cellRect(r0, c0, cell, 0);
    const [x2, y2] = cellRect(r0 + 5, c0 + 5, cell, 0);
    const left = Math.min(x, x2); const top = Math.min(y, y2);
    const side = 6 * cell;
    const present = state.players.some((player) => player.color === color);
    ctx.save();
    ctx.globalAlpha = present ? 1 : .45;
    roundRect(left + cell * .25, top + cell * .25, side - cell * .5, side - cell * .5, cell * .6);
    ctx.fillStyle = COLOR_SOFT[color];
    ctx.fill();
    ctx.lineWidth = Math.max(1.5, cell * .06);
    ctx.strokeStyle = COLOR_HEX[color];
    ctx.stroke();
    for (let i = 0; i < 4; i++) {
      const [cr, cc] = B.cellOf(color, -1, i);
      const [px, py] = toPixel(cr, cc, cell);
      ctx.beginPath(); ctx.arc(px, py, cell * .62, 0, Math.PI * 2);
      ctx.fillStyle = '#fffdf7'; ctx.fill();
      ctx.lineWidth = Math.max(1, cell * .04); ctx.strokeStyle = COLOR_HEX[color] + '88'; ctx.stroke();
    }
    const [lr, lc] = [r0 + 3, c0 + 3];
    const [lx, ly] = toPixel(lr, lc, cell);
    ctx.fillStyle = COLOR_DARK[color];
    ctx.font = `600 ${cell * .36}px "DM Sans", "Noto Sans SC", sans-serif`;
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.globalAlpha = present ? .75 : .35;
    ctx.fillText('机场', lx, ly);
    ctx.restore();
  }
}

function drawCenter(cell) {
  const center = toPixel(7.5, 7.5, cell);
  const corners = { tl: toPixel(6, 6, cell), tr: toPixel(6, 9, cell), br: toPixel(9, 9, cell), bl: toPixel(9, 6, cell) };
  const triangles = { r: [corners.tl, corners.bl], g: [corners.tl, corners.tr], y: [corners.tr, corners.br], b: [corners.bl, corners.br] };
  for (const color of B.COLORS) {
    const [a, b] = triangles[color];
    ctx.beginPath(); ctx.moveTo(...a); ctx.lineTo(...b); ctx.lineTo(...center); ctx.closePath();
    ctx.fillStyle = COLOR_HEX[color]; ctx.fill();
    ctx.lineWidth = 2; ctx.strokeStyle = '#fbf8f1'; ctx.stroke();
  }
  ctx.beginPath(); ctx.arc(...center, cell * .42, 0, Math.PI * 2);
  ctx.fillStyle = '#fffdf7'; ctx.fill();
  ctx.fillStyle = '#5d5a52';
  ctx.font = `700 ${cell * .3}px "DM Sans", "Noto Sans SC", sans-serif`;
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.fillText('终点', ...center);
}

function drawTrack(cell) {
  const inset = cell * .06;
  const radius = cell * .2;
  const paint = (row, col, color, strong) => {
    const [x, y, w, h] = cellRect(row, col, cell, inset);
    roundRect(x, y, w, h, radius);
    ctx.fillStyle = strong ? COLOR_HEX[color] : COLOR_SOFT[color];
    ctx.fill();
    ctx.lineWidth = 1; ctx.strokeStyle = COLOR_HEX[color]; ctx.stroke();
    return [x + w / 2, y + h / 2];
  };
  B.TRACK.forEach(([row, col], index) => {
    const color = B.trackColor(index);
    const [cx, cy] = paint(row, col, color, true);
    const startOf = B.COLORS.find((c) => B.START[c] === index);
    const flyOf = B.COLORS.find((c) => B.trackIndex(c, B.FLY_FROM) === index);
    ctx.fillStyle = 'rgba(255,255,255,.95)';
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    if (startOf) {
      ctx.font = `700 ${cell * .38}px "Noto Sans SC", sans-serif`;
      ctx.fillText('起', cx, cy);
    } else if (flyOf) {
      ctx.font = `${cell * .5}px "Segoe UI Symbol", "Noto Sans Symbols 2", "DejaVu Sans", sans-serif`;
      ctx.fillText(PLANE_GLYPH, cx, cy);
    }
  });
  for (const color of B.COLORS) {
    for (const [row, col] of B.LANES[color]) paint(row, col, color, false);
  }
}

function drawFlights(cell) {
  ctx.save();
  ctx.setLineDash([cell * .18, cell * .14]);
  ctx.lineWidth = Math.max(1.5, cell * .07);
  ctx.lineCap = 'round';
  for (const color of B.COLORS) {
    const from = B.cellOf(color, B.FLY_FROM, 0);
    const to = B.cellOf(color, B.FLY_TO, 0);
    const [x1, y1] = toPixel(...from, cell);
    const [x2, y2] = toPixel(...to, cell);
    ctx.strokeStyle = COLOR_HEX[color] + 'aa';
    ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); ctx.stroke();
  }
  ctx.restore();
}

/** 返回所有飞机要画的位置；动画进行中的飞机和被撞飞机单独处理。 */
function planePlacements() {
  const placements = [];
  const animating = animation && animation.move;
  for (const color of Object.keys(state.planes || {})) {
    state.planes[color].forEach((progress, plane) => {
      if (animating && animating.color === color && animating.plane === plane) return;
      const hit = animating?.captured.find((entry) => entry.color === color && entry.plane === plane);
      const shownProgress = hit && !animation.impactShown ? hit.progress : progress;
      placements.push({ color, plane, progress: shownProgress });
    });
  }
  return placements;
}

function drawPlanes(cell) {
  const groups = new Map();
  for (const placement of planePlacements()) {
    const [row, col] = B.cellOf(placement.color, placement.progress, placement.plane);
    const key = `${placement.color}:${row}:${col}`;
    if (!groups.has(key)) groups.set(key, { ...placement, row, col, count: 0, planes: [] });
    const group = groups.get(key);
    group.count += 1;
    group.planes.push(placement.plane);
  }
  const movable = isMyTurn() && state.phase === 'move' && Date.now() >= diceRollingUntil && !movePending ? state.movable : [];
  const pulse = (Math.sin(Date.now() / 180) + 1) / 2;
  for (const group of groups.values()) {
    const [x, y] = toPixel(group.row, group.col, cell);
    const canMove = group.color === state.myColor && group.planes.some((plane) => movable.includes(plane));
    drawPlane(x, y, cell, group.color, canMove ? pulse : null, group.count);
  }
  if (animation) {
    const position = animationPosition(animation, cell);
    if (position) drawPlane(position.x, position.y, cell * position.scale, animation.move.color, null, 1, position.lift);
  }
}

function drawPlane(x, y, cell, color, pulse, count, lift = 0) {
  const radius = cell * .4;
  ctx.save();
  if (pulse !== null) {
    ctx.beginPath(); ctx.arc(x, y, radius + cell * (.12 + pulse * .14), 0, Math.PI * 2);
    ctx.fillStyle = `rgba(255, 214, 92, ${.35 + pulse * .35})`; ctx.fill();
  }
  ctx.shadowColor = 'rgba(40, 30, 15, .35)';
  ctx.shadowBlur = cell * (.12 + lift * .4);
  ctx.shadowOffsetY = cell * (.05 + lift * .3);
  ctx.beginPath(); ctx.arc(x, y, radius, 0, Math.PI * 2);
  ctx.fillStyle = COLOR_HEX[color]; ctx.fill();
  ctx.shadowColor = 'transparent';
  ctx.lineWidth = Math.max(1.5, cell * .07); ctx.strokeStyle = '#ffffff'; ctx.stroke();
  ctx.fillStyle = '#ffffff';
  ctx.font = `${radius * 1.25}px "Segoe UI Symbol", "Noto Sans Symbols 2", "DejaVu Sans", sans-serif`;
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.fillText(PLANE_GLYPH, x, y + radius * .05);
  if (count > 1) {
    const bx = x + radius * .78; const by = y - radius * .78;
    ctx.beginPath(); ctx.arc(bx, by, radius * .48, 0, Math.PI * 2);
    ctx.fillStyle = '#2d302c'; ctx.fill();
    ctx.fillStyle = '#fff';
    ctx.font = `700 ${radius * .62}px "DM Sans", sans-serif`;
    ctx.fillText(String(count), bx, by + radius * .03);
  }
  ctx.restore();
}

/* ---------- 走棋动画 ---------- */

function animationDuration(move) {
  return move.path.reduce((total, step) => total + STEP_MS[step.kind], 0);
}

function startMoveAnimation(move) {
  if (!effectsEnabled) {
    afterMoveEffects(move);
    return;
  }
  animation = { move, start: performance.now(), impactShown: false, soundIndex: -1 };
  requestRender();
}

function animationPosition(anim, cell) {
  const { move } = anim;
  const elapsed = performance.now() - anim.start;
  let consumed = 0;
  let previous = B.cellOf(move.color, move.from, move.plane);
  for (let i = 0; i < move.path.length; i++) {
    const step = move.path[i];
    const duration = STEP_MS[step.kind];
    const target = B.cellOf(move.color, step.progress, move.plane);
    if (elapsed < consumed + duration) {
      if (anim.soundIndex < i) {
        anim.soundIndex = i;
        if (soundEnabled) playStepSound(step.kind);
      }
      const t = (elapsed - consumed) / duration;
      const eased = t < .5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2;
      const row = previous[0] + (target[0] - previous[0]) * eased;
      const col = previous[1] + (target[1] - previous[1]) * eased;
      const [x, y] = toPixel(row, col, cell);
      const hop = Math.sin(Math.PI * t);
      const lift = step.kind === 'fly' ? hop * 1 : step.kind === 'jump' ? hop * .6 : hop * .25;
      return { x, y: y - lift * cell * .5, scale: 1 + lift * .35, lift };
    }
    consumed += duration;
    previous = target;
  }
  // 动画结束
  const finished = animation;
  animation = null;
  if (finished) afterMoveEffects(finished.move);
  return null;
}

function afterMoveEffects(move) {
  if (move.captured.length) {
    if (soundEnabled) playCaptureSound();
    if (effectsEnabled) shakeScreen(false);
    if (move.color === state?.myColor) showToast(`撞回了${move.captured.map((hit) => colorName(hit.color)).join('、')}的飞机！`);
    else if (move.captured.some((hit) => hit.color === state?.myColor)) showToast(`你的飞机被${colorName(move.color)}撞回机场了！`);
  } else if (move.path.at(-1)?.progress >= B.GOAL && soundEnabled) {
    playTone(880, .18, 'sine', .06);
    setTimeout(() => playTone(1320, .22, 'sine', .05), 110);
  }
  requestRender();
}

/* ---------- 点击飞机 ---------- */

function onBoardClick(event) {
  if (!isMyTurn() || state.phase !== 'move' || movePending || Date.now() < diceRollingUntil) return;
  const { rect, cell } = metrics();
  const x = event.clientX - rect.left;
  const y = event.clientY - rect.top;
  let best = null;
  for (const plane of state.movable) {
    const progress = state.planes[state.myColor][plane];
    const [px, py] = toPixel(...B.cellOf(state.myColor, progress, plane), cell);
    const distance = Math.hypot(px - x, py - y);
    if (distance < cell * .75 && (!best || distance < best.distance)) best = { plane, distance };
  }
  if (!best) {
    showToast('点击闪烁的飞机来移动它。');
    return;
  }
  movePending = true;
  socket.emit('movePlane', { plane: best.plane });
}

/* ---------- 结果 ---------- */

function showResult() {
  if (!state?.result) return;
  const { winner, reason } = state.result;
  const won = winner === state.myColor;
  document.querySelector('#result-mark').textContent = won ? '🏆' : '✈︎';
  document.querySelector('#result-title').textContent = won ? '恭喜你获胜！' : `${colorName(winner)}获胜`;
  document.querySelector('#result-description').textContent = reason === 'last'
    ? '其他玩家都已退出本局。'
    : won ? '你的四架飞机全部到达终点。' : `${colorName(winner)}的四架飞机最先全部到达终点，再接再厉！`;
  resultDialog.hidden = false;
}

/* ---------- 道具 ---------- */

function updateItemButtons() {
  const ready = Boolean(state && state.players.length >= 2 && itemTarget);
  const remaining = Math.max(0, itemCooldownUntil - Date.now());
  const seconds = Math.ceil(remaining / 1000);
  document.querySelectorAll('.item-button').forEach((button) => {
    button.disabled = !ready || remaining > 0;
    button.textContent = remaining > 0 ? `${button.dataset.label} ${seconds}s` : button.dataset.label;
  });
}

function throwItem(item) {
  if (!ITEM_META[item] || !state || !itemTarget || Date.now() < itemCooldownUntil) return;
  itemCooldownUntil = Date.now() + 2_000;
  updateItemButtons();
  socket.emit('throwItem', { item, target: itemTarget });
}

function onItemThrown(event) {
  const meta = ITEM_META[event.item];
  if (!meta || !state) return;
  const fromCard = document.querySelector(`#card-${event.fromColor}`);
  const toCard = document.querySelector(`#card-${event.toColor}`);
  const arrive = () => handleItemArrival(event, meta);
  if (!effectsEnabled) {
    arrive();
    return;
  }
  animateItemFlight(meta.icon, fromCard, toCard, event.item === 'slipper').then(arrive);
}

function handleItemArrival(event, meta) {
  const iAmSender = event.fromColor === state.myColor;
  const iAmTarget = event.toColor === state.myColor;
  if (soundEnabled && (iAmSender || iAmTarget)) playItemSound(event.item);
  if (iAmSender) {
    showToast('命中！');
    return;
  }
  if (!iAmTarget) return;
  showToast(`${colorName(event.fromColor)}向你扔了一个${meta.name}`);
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
      const animationHandle = projectile.animate([
        { transform: 'translate(-50%, -50%) scale(.65) rotate(0deg)' },
        { transform: `translate(calc(-50% + ${dx}px), calc(-50% + ${dy}px)) scale(1.2) rotate(${rotation})` },
      ], { duration: 680, easing: 'cubic-bezier(.18,.72,.22,1)', fill: 'forwards' });
      animationHandle.onfinish = finish;
    }
    setTimeout(finish, 900);
  });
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

function playDiceSound() {
  primeAudio();
  if (!audioContext) return;
  for (let i = 0; i < 5; i++) setTimeout(() => playNoise(.04, .07, 2400), i * 95 + Math.random() * 30);
}

function playStepSound(kind) {
  if (!audioContext) return;
  if (kind === 'fly') {
    const oscillator = audioContext.createOscillator();
    const gain = audioContext.createGain();
    const start = audioContext.currentTime;
    oscillator.type = 'sine';
    oscillator.frequency.setValueAtTime(380, start);
    oscillator.frequency.exponentialRampToValueAtTime(1100, start + .45);
    gain.gain.setValueAtTime(.05, start);
    gain.gain.exponentialRampToValueAtTime(.001, start + .5);
    oscillator.connect(gain); gain.connect(audioContext.destination);
    oscillator.start(start); oscillator.stop(start + .5);
  } else if (kind === 'jump') {
    playTone(520, .1, 'triangle', .05);
    setTimeout(() => playTone(780, .12, 'triangle', .045), 80);
  } else if (kind === 'takeoff') {
    playTone(330, .16, 'triangle', .05);
    setTimeout(() => playTone(495, .16, 'triangle', .045), 90);
  } else {
    playTone(300 + Math.random() * 40, .05, 'triangle', .035);
  }
}

function playCaptureSound() {
  primeAudio();
  if (!audioContext) return;
  playNoise(.3, .14, 120);
  playTone(90, .3, 'sawtooth', .06);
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
