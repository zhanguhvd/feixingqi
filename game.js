/**
 * 任务飞行棋 · 冒险地图版的规则（纯函数 / 纯数据，便于单独测试）。
 *
 * 一局的状态 g：
 *   board      格子数组；0 号是起点，最后一格是终点
 *   pos        { r, b } 两人的位置
 *   paused     { r, b } 还要暂停几回合
 *   passes     { r, b } 免死金牌数量（最多 3）
 *   items      { r: [], b: [] } 背包里的道具（最多 3）
 *   flags      { r: {...}, b: {...} } 下次掷骰的加成或减益
 *
 * 规则：效果只触发一次——被前进、后退、梯子、滑梯、交换带到的新格子不会再触发。
 */

const LENGTHS = [48, 72, 100];
const MAX_ITEMS = 3;
const MAX_PASSES = 3;
const PAIRS = { 48: 3, 72: 4, 100: 5 };

const ITEMS = {
  dice2: { name: '双骰', desc: '下次掷两颗骰子，取大的' },
  boost: { name: '加速', desc: '下次掷骰点数 +3' },
  shield: { name: '护盾', desc: '自动挡掉下一次后退、滑梯或命运坏事' },
  slow: { name: '减速', desc: '对方下回合点数减半' },
  aim: { name: '点将', desc: '对方下一张任务卡必须是走心真心话' },
  swapper: { name: '换位符', desc: '和对方交换位置' },
};
const ITEM_IDS = Object.keys(ITEMS);

// 命运卡：tone 决定卡面颜色，bad 的可以被护盾挡掉。
const FATES = [
  { id: 'forward3', tone: 'good', title: '顺风', text: '再前进 3 格' },
  { id: 'lucky', tone: 'good', title: '幸运骰', text: '下次掷骰点数翻倍' },
  { id: 'pass', tone: 'good', title: '意外之财', text: '得到一块免死金牌' },
  { id: 'chest', tone: 'good', title: '捡到宝箱', text: '直接开一个道具' },
  { id: 'again', tone: 'good', title: '好运连连', text: '再掷一次' },
  { id: 'back3', tone: 'bad', title: '逆风', text: '后退 3 格' },
  { id: 'lost', tone: 'bad', title: '迷路', text: '退回身后最近的空地' },
  { id: 'nap', tone: 'bad', title: '打瞌睡', text: '暂停一回合' },
  { id: 'called', tone: 'bad', title: '被点名', text: '马上抽一张任务卡来做' },
  { id: 'swap', tone: 'mix', title: '乾坤大挪移', text: '和对方交换位置' },
  { id: 'kind', tone: 'mix', title: '好心肠', text: '对方前进 2 格' },
  { id: 'drag', tone: 'mix', title: '拖后腿', text: '对方后退 2 格' },
];

const other = (color) => (color === 'r' ? 'b' : 'r');
const finishOf = (g) => g.board.length - 1;
const randInt = (rng, lo, hi) => lo + Math.floor(rng() * (hi - lo + 1));

function shuffle(list, rng = Math.random) {
  const copy = list.slice();
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

/* ---------- 棋盘生成 ---------- */

function createBoard(length = 72, rng = Math.random) {
  const N = LENGTHS.includes(length) ? length : 72;
  const last = N - 1;
  const board = Array.from({ length: N }, () => null);
  board[0] = { type: 'start' };
  board[last] = { type: 'finish' };
  const taken = new Set([0, last]);
  const reserved = new Set(); // 梯子 / 滑梯的落点：只放任务格或空地

  const pairs = PAIRS[N];
  const place = (kind) => {
    for (let attempt = 0; attempt < 400; attempt++) {
      const span = randInt(rng, 6, 15);
      const from = kind === 'ladder' ? randInt(rng, 3, last - 9) : randInt(rng, 10, last - 2);
      const to = kind === 'ladder' ? from + span : from - span;
      if (to < 1 || to > last - 2) continue;
      if (taken.has(from) || taken.has(to) || reserved.has(from) || reserved.has(to)) continue;
      // 起点附近不放，相邻两格也别都是梯子或滑梯
      if ([from - 1, from + 1].some((i) => board[i] && ['ladder', 'slide'].includes(board[i].type))) continue;
      board[from] = { type: kind, to };
      taken.add(from);
      reserved.add(to);
      return true;
    }
    return false;
  };
  for (let i = 0; i < pairs; i++) { place('ladder'); place('slide'); }

  const count = (ratio, min = 0) => Math.max(min, Math.round(N * ratio));
  const specials = [
    ...Array(count(0.10)).fill({ type: 'fate' }),
    ...Array(count(0.06, 2)).fill({ type: 'chest' }),
    ...Array(count(0.05, 2)).fill({ type: 'duel' }),
    ...Array(count(0.02, 1)).fill({ type: 'forward', value: 2 }),
    ...Array(count(0.02, 1)).fill({ type: 'forward', value: 3 }),
    ...Array(count(0.02, 1)).fill({ type: 'back', value: 2 }),
    ...Array(count(0.02, 1)).fill({ type: 'back', value: 3 }),
    ...Array(count(0.03, 1)).fill({ type: 'again' }),
    ...Array(count(0.02, 1)).fill({ type: 'pause' }),
    ...Array(N >= 100 ? 2 : 1).fill({ type: 'swap' }),
  ];
  const free = shuffle(Array.from({ length: N }, (_, i) => i).filter((i) => !taken.has(i) && !reserved.has(i)), rng);
  for (const special of shuffle(specials, rng)) {
    // 开头 5 格不放后退格
    const index = free.findIndex((i) => !(special.type === 'back' && i < 5) && board[i - 1]?.type !== special.type && board[i + 1]?.type !== special.type);
    if (index === -1) continue;
    const [slot] = free.splice(index, 1);
    board[slot] = { ...special };
  }
  // 剩下的：约一成做安全空地，其余是任务格
  const rest = Array.from({ length: N }, (_, i) => i).filter((i) => !board[i]);
  const emptyCount = count(0.12);
  shuffle(rest, rng).forEach((i, k) => { board[i] = { type: k < emptyCount && i > 1 ? 'empty' : 'task' }; });
  return board;
}

function newGame(length, rng = Math.random) {
  const flags = () => ({ twoDice: false, boost: false, lucky: false, slowed: false, forceDeep: false });
  return {
    board: createBoard(length, rng),
    pos: { r: 0, b: 0 },
    paused: { r: 0, b: 0 },
    passes: { r: 1, b: 1 },
    items: { r: [], b: [] },
    flags: { r: flags(), b: flags() },
  };
}

/* ---------- 掷骰 ---------- */

function computeRoll(g, color, rng = Math.random) {
  const f = g.flags[color];
  const faces = [randInt(rng, 1, 6)];
  const mods = [];
  if (f.twoDice) { faces.push(randInt(rng, 1, 6)); mods.push('双骰取大'); }
  let value = Math.max(...faces);
  if (f.lucky) { value *= 2; mods.push('翻倍'); }
  if (f.boost) { value += 3; mods.push('+3'); }
  if (f.slowed) { value = Math.ceil(value / 2); mods.push('减半'); }
  f.twoDice = false; f.boost = false; f.lucky = false; f.slowed = false;
  return { value, faces, mods };
}

/* ---------- 移动 ---------- */

function moveBy(g, color, delta, kind) {
  const from = g.pos[color];
  const path = [];
  let p = from;
  const step = delta > 0 ? 1 : -1;
  for (let i = 0; i < Math.abs(delta); i++) {
    const next = p + step;
    if (next < 0 || next > finishOf(g)) break;
    p = next;
    path.push(p);
    if (p === finishOf(g)) break;
  }
  g.pos[color] = p;
  return { color, from, path, kind };
}

function jumpTo(g, color, target, kind) {
  const from = g.pos[color];
  g.pos[color] = target;
  return { color, from, path: [target], kind };
}

function takeShield(g, color) {
  const index = g.items[color].indexOf('shield');
  if (index === -1) return false;
  g.items[color].splice(index, 1);
  return true;
}

function gainItem(g, color, rng = Math.random) {
  if (g.items[color].length >= MAX_ITEMS) return null;
  const item = ITEM_IDS[Math.floor(rng() * ITEM_IDS.length)];
  g.items[color].push(item);
  return item;
}

const onSafe = (g, color) => g.board[g.pos[color]]?.type === 'empty';

/** 交换位置；对方站在安全空地上就换不动。 */
function trySwap(g, color) {
  const rival = other(color);
  if (onSafe(g, rival)) return { ok: false, moves: [], note: '对方站在安全空地上，换不动！' };
  if (g.pos[color] === g.pos[rival]) return { ok: false, moves: [], note: '你们在同一格，换了个寂寞。' };
  const mine = g.pos[color];
  const theirs = g.pos[rival];
  return { ok: true, moves: [jumpTo(g, color, theirs, 'swap'), jumpTo(g, rival, mine, 'swap')], note: '两人交换了位置！' };
}

/**
 * 掷出 value 后走棋并结算落点。返回：
 * { moves, notes, action, fate, item, winner }
 *   action：null | 'task'（抽任务）| 'duel'（对决）| 'again'（再掷）
 */
function playRoll(g, color, value, rng = Math.random) {
  const result = { moves: [], notes: [], action: null, fate: null, item: null, winner: null, landed: null };
  result.moves.push(moveBy(g, color, value, 'step'));
  if (g.pos[color] === finishOf(g)) {
    result.winner = color;
    return result;
  }
  const square = g.board[g.pos[color]];
  result.landed = { index: g.pos[color], type: square.type };
  const blocked = (what) => {
    if (takeShield(g, color)) {
      result.notes.push(`🛡️ 护盾挡住了${what}！`);
      return true;
    }
    return false;
  };

  switch (square.type) {
    case 'task': result.action = 'task'; break;
    case 'duel': result.action = 'duel'; break;
    case 'empty': result.notes.push('安全空地，歇口气。'); break;
    case 'again': result.action = 'again'; result.notes.push('再掷一次！'); break;
    case 'forward': result.moves.push(moveBy(g, color, square.value, 'jump')); result.notes.push(`前进 ${square.value} 格！`); break;
    case 'back':
      if (!blocked(`后退 ${square.value} 格`)) { result.moves.push(moveBy(g, color, -square.value, 'jump')); result.notes.push(`后退 ${square.value} 格。`); }
      break;
    case 'pause':
      if (!blocked('暂停')) { g.paused[color] += 1; result.notes.push('暂停一回合。'); }
      break;
    case 'swap': {
      const swap = trySwap(g, color);
      result.moves.push(...swap.moves);
      result.notes.push(swap.note);
      break;
    }
    case 'ladder': result.moves.push(jumpTo(g, color, square.to, 'ladder')); result.notes.push(`爬梯子，直接到第 ${square.to} 格！`); break;
    case 'slide':
      if (!blocked('滑梯')) { result.moves.push(jumpTo(g, color, square.to, 'slide')); result.notes.push(`坐滑梯，一路滑回第 ${square.to} 格……`); }
      break;
    case 'chest': {
      const item = gainItem(g, color, rng);
      result.item = item;
      result.notes.push(item ? `打开宝箱：得到「${ITEMS[item].name}」！` : '背包满了（最多 3 个），宝箱只能留给下一位了。');
      break;
    }
    case 'fate': {
      const fate = FATES[Math.floor(rng() * FATES.length)];
      result.fate = fate;
      applyFate(g, color, fate, result, rng, blocked);
      break;
    }
    default: break;
  }
  for (const who of [color, other(color)]) {
    if (g.pos[who] === finishOf(g)) { result.winner = who; break; }
  }
  return result;
}

function applyFate(g, color, fate, result, rng, blocked) {
  const rival = other(color);
  switch (fate.id) {
    case 'forward3': result.moves.push(moveBy(g, color, 3, 'jump')); break;
    case 'lucky': g.flags[color].lucky = true; break;
    case 'pass':
      if (g.passes[color] < MAX_PASSES) g.passes[color] += 1;
      else result.notes.push('免死金牌已经有 3 块了，这块揣不下。');
      break;
    case 'chest': {
      const item = gainItem(g, color, rng);
      result.item = item;
      result.notes.push(item ? `得到「${ITEMS[item].name}」！` : '背包满了，这个道具没拿到。');
      break;
    }
    case 'again': result.action = 'again'; break;
    case 'back3': if (!blocked('后退')) result.moves.push(moveBy(g, color, -3, 'jump')); break;
    case 'lost':
      if (!blocked('迷路')) {
        let target = 0;
        for (let i = g.pos[color] - 1; i > 0; i--) if (g.board[i].type === 'empty') { target = i; break; }
        result.moves.push(jumpTo(g, color, target, 'slide'));
        result.notes.push(target ? `退回到第 ${target} 格的空地。` : '附近没有空地，退回起点！');
      }
      break;
    case 'nap': if (!blocked('暂停')) g.paused[color] += 1; break;
    case 'called': result.action = 'task'; break;
    case 'swap': {
      const swap = trySwap(g, color);
      result.moves.push(...swap.moves);
      result.notes.push(swap.note);
      break;
    }
    case 'kind': result.moves.push(moveBy(g, rival, 2, 'jump')); break;
    case 'drag':
      if (takeShield(g, rival)) result.notes.push('🛡️ 对方的护盾挡住了！');
      else result.moves.push(moveBy(g, rival, -2, 'jump'));
      break;
    default: break;
  }
}

/** 使用背包里的道具（自己回合、掷骰之前）。返回 { ok, error, moves, note }。 */
function useItem(g, color, item) {
  const index = g.items[color].indexOf(item);
  if (index === -1) return { ok: false, error: '背包里没有这个道具。' };
  const f = g.flags[color];
  const rivalFlags = g.flags[other(color)];
  let moves = [];
  let note = '';
  switch (item) {
    case 'shield': return { ok: false, error: '护盾不用手动用，遇到坏事会自动挡。' };
    case 'dice2':
      if (f.twoDice) return { ok: false, error: '已经用过双骰了，先掷了这次再说。' };
      f.twoDice = true; note = '下次掷两颗骰子，取大的。'; break;
    case 'boost':
      if (f.boost) return { ok: false, error: '加速已经生效了。' };
      f.boost = true; note = '下次掷骰点数 +3。'; break;
    case 'slow':
      if (rivalFlags.slowed) return { ok: false, error: '对方已经被减速了。' };
      rivalFlags.slowed = true; note = '对方下回合点数减半。'; break;
    case 'aim':
      if (rivalFlags.forceDeep) return { ok: false, error: '已经点过将了。' };
      rivalFlags.forceDeep = true; note = '对方下一张任务卡必须是走心真心话。'; break;
    case 'swapper': {
      const swap = trySwap(g, color);
      if (!swap.ok) return { ok: false, error: swap.note };
      moves = swap.moves; note = '和对方交换了位置！'; break;
    }
    default: return { ok: false, error: '这个道具无效。' };
  }
  g.items[color].splice(index, 1);
  return { ok: true, moves, note };
}

module.exports = {
  LENGTHS, ITEMS, ITEM_IDS, FATES, MAX_ITEMS, MAX_PASSES,
  createBoard, newGame, computeRoll, playRoll, useItem, trySwap, moveBy, other, shuffle, finishOf,
};
