const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const path = require('path');
const G = require('./game');
const C = require('./cards');
const store = require('./store');

const PORT = Number(process.env.PORT) || 3000;
const ITEM_TYPES = new Set(['egg', 'tomato', 'flower', 'heart', 'slipper', 'bomb']);
const AVATARS = ['🐱', '🐶', '🐰', '🦊', '🐼', '🐸', '🐧', '🦄', '🐯', '🐨', '🐹', '🐙'];
const DEFAULT_NAMES = { r: '红方', b: '蓝方' };
const FREE_PASSES = 1;
const FEED_LIMIT = 120;
const app = express();
const server = http.createServer(app);
const io = new Server(server, { maxHttpBufferSize: 2e6 });
const rooms = new Map();
let pool = store.loadPool();

app.use(express.static(path.join(__dirname, 'public')));

function makeRoomCode() {
  let code;
  do {
    code = String(Math.floor(1000 + Math.random() * 9000));
  } while (rooms.has(code));
  return code;
}

const getPlayer = (room, socketId) => room.players.find((player) => player.socketId === socketId);
const playerByColor = (room, color) => room.players.find((player) => player.color === color);
const nameOf = (room, color) => playerByColor(room, color)?.name || DEFAULT_NAMES[color];
const rollDie = () => 1 + Math.floor(Math.random() * 6);

function cleanProfile({ name, avatar } = {}, fallbackName) {
  return {
    name: C.cleanText(String(name || ''), 10) || fallbackName,
    avatar: AVATARS.includes(avatar) ? avatar : AVATARS[Math.floor(Math.random() * AVATARS.length)],
  };
}

let feedId = 0;
function feed(room, entry) {
  room.feed.push({ id: ++feedId, time: Date.now(), ...entry });
  if (room.feed.length > FEED_LIMIT) room.feed.splice(0, room.feed.length - FEED_LIMIT);
}
const system = (room, text, tone = 'info') => feed(room, { type: 'system', text, tone });

const enabledTiers = (room, kind) => Object.keys(C.TIERS[kind]).filter((tier) => room.tiers[tier]);
function tierCounts() {
  const counts = {};
  for (const card of pool.cards) counts[card.tier] = (counts[card.tier] || 0) + 1;
  return counts;
}

function startGame(room) {
  room.board = G.createBoard();
  room.positions = { r: 0, b: 0 };
  room.paused = { r: 0, b: 0 };
  room.freePass = { r: FREE_PASSES, b: FREE_PASSES };
  room.phase = 'playing';
  room.step = 'roll';
  room.turn = room.result ? G.other(room.result.winner) : 'r';
  room.dice = null;
  room.card = null;
  room.lastMove = null;
  room.result = null;
  room.rematchVotes.clear();
  room.gameNumber += 1;
  system(room, `第 ${room.gameNumber} 局开始！${nameOf(room, room.turn)}先掷骰子。`, 'highlight');
}

function backToLobby(room) {
  Object.assign(room, { phase: 'lobby', board: null, positions: null, card: null, lastMove: null, result: null, dice: null });
  room.rematchVotes.clear();
}

function advanceTurn(room) {
  let next = G.other(room.turn);
  if (room.paused[next] > 0) {
    room.paused[next] -= 1;
    system(room, `${nameOf(room, next)}暂停一回合，${nameOf(room, room.turn)}继续掷。`);
    next = room.turn;
  }
  room.turn = next;
  room.step = 'roll';
  room.card = null;
}

function recordMove(room, color, from, path, kind) {
  room.moveSeq += 1;
  room.lastMove = { seq: room.moveSeq, color, from, path, kind };
}

function drawFor(room, kind, excludeId = null) {
  return C.drawCard(room.decks[kind], pool, enabledTiers(room, kind), Math.random, excludeId);
}

function publicState(room, player) {
  return {
    code: room.code,
    myColor: player.color,
    isHost: room.hostId === player.socketId,
    players: room.players.map((participant) => ({
      color: participant.color,
      name: participant.name,
      avatar: participant.avatar,
      isYou: participant.socketId === player.socketId,
      isHost: participant.socketId === room.hostId,
    })),
    phase: room.phase,
    tiers: room.tiers,
    tierCounts: tierCounts(),
    board: room.board,
    positions: room.positions,
    paused: room.paused,
    freePass: room.freePass,
    turn: room.turn,
    step: room.step,
    dice: room.dice,
    card: room.card ? {
      seq: room.card.seq, kind: room.card.kind, tier: room.card.tier, text: room.card.text, color: room.card.color,
      square: room.card.square, canSwap: room.card.kind === 'task' && !room.card.swapped,
    } : null,
    lastMove: room.lastMove,
    result: room.result,
    feed: room.feed.slice(-80),
    finish: G.FINISH,
    gameNumber: room.gameNumber,
    rematchRequested: room.rematchVotes.has(player.socketId),
    rematchVotes: room.rematchVotes.size,
  };
}

function broadcastRoom(room) {
  for (const player of room.players) io.to(player.socketId).emit('roomState', publicState(room, player));
}

function broadcastPool() {
  io.emit('pool', pool);
  for (const room of rooms.values()) broadcastRoom(room);
}

function changePool(next, message, socket) {
  pool = next;
  store.savePool(pool);
  broadcastPool();
  if (message) socket.emit('gameNotice', message);
}

const sendError = (socket, message) => socket.emit('gameError', message);

function context(socket) {
  const room = rooms.get(socket.data.roomCode);
  const player = room && getPlayer(room, socket.id);
  if (!room || !player) {
    sendError(socket, '请先创建或加入房间。');
    return null;
  }
  return { room, player };
}

function playingContext(socket) {
  const ctx = context(socket);
  if (!ctx) return null;
  if (ctx.room.phase !== 'playing') {
    sendError(socket, ctx.room.phase === 'lobby' ? '游戏还没有开始。' : '本局已经结束。');
    return null;
  }
  if (ctx.room.players.length < 2) {
    sendError(socket, '对方不在房间里。');
    return null;
  }
  return ctx;
}

// 简单限流：同一个连接的同类操作间隔太短就忽略。
function throttled(socket, key, ms) {
  const now = Date.now();
  socket.data.lastAt = socket.data.lastAt || {};
  if (now - (socket.data.lastAt[key] || 0) < ms) return true;
  socket.data.lastAt[key] = now;
  return false;
}

const EFFECT_TEXT = {
  forward: (square) => `前进 ${square.value} 格`,
  back: (square) => `后退 ${square.value} 格`,
  again: () => '再掷一次',
  pause: () => '暂停一回合',
  swap: () => '和对方交换位置',
};

io.on('connection', (socket) => {
  socket.emit('pool', pool);

  socket.on('createRoom', (profile = {}) => {
    leaveCurrentRoom(socket);
    const code = makeRoomCode();
    const room = {
      code,
      hostId: socket.id,
      players: [{ socketId: socket.id, color: 'r', ...cleanProfile(profile, DEFAULT_NAMES.r) }],
      phase: 'lobby',
      tiers: { normal: true, deep: true, light: true, medium: true, heavy: true },
      decks: { task: {}, penalty: {} },
      board: null,
      positions: null,
      paused: { r: 0, b: 0 },
      freePass: { r: FREE_PASSES, b: FREE_PASSES },
      turn: 'r',
      step: 'roll',
      dice: null,
      diceSeq: 0,
      moveSeq: 0,
      cardSeq: 0,
      card: null,
      lastMove: null,
      result: null,
      feed: [],
      gameNumber: 0,
      rematchVotes: new Set(),
    };
    rooms.set(code, room);
    socket.data.roomCode = code;
    socket.join(code);
    system(room, `${room.players[0].name}创建了房间。`);
    broadcastRoom(room);
  });

  socket.on('joinRoom', ({ code, ...profile } = {}) => {
    const normalizedCode = String(code || '').trim();
    const room = rooms.get(normalizedCode);
    if (!/^\d{4}$/.test(normalizedCode) || !room) return sendError(socket, '房间码无效，请检查后重试。');
    if (room.players.some((player) => player.socketId === socket.id)) return broadcastRoom(room);
    if (room.players.length >= 2) return sendError(socket, '这个房间已经满员了。');
    leaveCurrentRoom(socket);
    const color = room.players[0]?.color === 'r' ? 'b' : 'r';
    const joined = { socketId: socket.id, color, ...cleanProfile(profile, DEFAULT_NAMES[color]) };
    // 两人头像一样时，给后加入的换一个，方便区分。
    if (room.players[0]?.avatar === joined.avatar) joined.avatar = AVATARS.find((avatar) => avatar !== joined.avatar);
    room.players.push(joined);
    socket.data.roomCode = room.code;
    socket.join(room.code);
    if (room.phase !== 'lobby') backToLobby(room);
    system(room, `${joined.name}加入了房间。`, 'highlight');
    broadcastRoom(room);
  });

  socket.on('setTier', ({ tier, enabled } = {}) => {
    const ctx = context(socket);
    if (!ctx) return;
    const { room, player } = ctx;
    if (room.phase !== 'lobby') return sendError(socket, '对局中不能改设置。');
    const kind = C.kindOfTier(tier);
    if (!kind) return;
    const next = { ...room.tiers, [tier]: Boolean(enabled) };
    if (!Object.keys(C.TIERS[kind]).some((key) => next[key])) {
      return sendError(socket, kind === 'task' ? '至少要开一档任务。' : '至少要开一档惩罚。');
    }
    room.tiers = next;
    system(room, `${player.name}${enabled ? '开启' : '关闭'}了「${C.TIERS[kind][tier]}」。`);
    broadcastRoom(room);
  });

  socket.on('startGame', () => {
    const ctx = context(socket);
    if (!ctx) return;
    const { room } = ctx;
    if (room.phase !== 'lobby') return sendError(socket, '游戏已经开始了。');
    if (room.players.length < 2) return sendError(socket, '等对方加入后才能开始。');
    const counts = tierCounts();
    for (const kind of ['task', 'penalty']) {
      if (!enabledTiers(room, kind).some((tier) => counts[tier] > 0)) {
        return sendError(socket, kind === 'task' ? '开启的任务档里没有卡，先加几张。' : '开启的惩罚档里没有卡，先加几张。');
      }
    }
    startGame(room);
    broadcastRoom(room);
  });

  socket.on('rollDice', () => {
    const ctx = playingContext(socket);
    if (!ctx) return;
    const { room, player } = ctx;
    const { color } = player;
    if (room.turn !== color) return sendError(socket, '还没有轮到你。');
    if (room.step !== 'roll') return sendError(socket, '先把当前的卡处理完。');

    const value = rollDie();
    room.diceSeq += 1;
    room.dice = { value, color, seq: room.diceSeq };
    const from = room.positions[color];
    const outcome = G.resolveRoll(room.board, room.positions, color, value);
    room.positions = outcome.positions;
    recordMove(room, color, from, outcome.path, outcome.effect);
    const landedIndex = Math.min(G.FINISH, from + value);
    const landed = room.board[landedIndex];
    const name = player.name;

    if (outcome.finished) {
      system(room, `${name}掷出 ${value}，到达终点！`, 'highlight');
      room.result = { winner: color };
      room.phase = 'over';
      room.card = null;
    } else if (outcome.task) {
      const card = drawFor(room, 'task');
      room.cardSeq += 1;
      room.card = { ...card, seq: room.cardSeq, color, square: outcome.task.square, swapped: false };
      room.step = 'task';
      system(room, `${name}掷出 ${value}，抽到任务：${card.text}`);
    } else {
      const effect = EFFECT_TEXT[landed.type];
      system(room, effect ? `${name}掷出 ${value}，踩到「${effect(landed)}」。` : `${name}掷出 ${value}。`, landed.type === 'back' || landed.type === 'pause' ? 'bad' : effect ? 'good' : 'info');
      if (outcome.pause) room.paused[color] += 1;
      if (outcome.again) room.step = 'roll';
      else advanceTurn(room);
    }
    broadcastRoom(room);
  });

  socket.on('swapCard', () => {
    const ctx = playingContext(socket);
    if (!ctx) return;
    const { room, player } = ctx;
    const card = room.card;
    if (!card || room.step !== 'task') return sendError(socket, '现在没有可以换的任务。');
    if (card.color !== player.color) return sendError(socket, '只有做任务的一方可以换。');
    if (card.swapped) return sendError(socket, '这次已经换过了。');
    const next = drawFor(room, 'task', card.id);
    if (!next || (next.id === card.id && next.text === card.text)) return sendError(socket, '没有别的任务可以换了。');
    room.cardSeq += 1;
    room.card = { ...next, seq: room.cardSeq, color: card.color, square: card.square, swapped: true };
    system(room, `${player.name}换了一个任务：${next.text}`);
    broadcastRoom(room);
  });

  socket.on('judgeTask', ({ done } = {}) => {
    const ctx = playingContext(socket);
    if (!ctx) return;
    const { room, player } = ctx;
    const card = room.card;
    if (!card || room.step !== 'task') return sendError(socket, '现在没有待判定的任务。');
    if (card.color === player.color) return sendError(socket, '任务要由对方来判定。');
    const doer = nameOf(room, card.color);
    if (done === true) {
      system(room, `${player.name}判定：${doer}完成了任务 ✓`, 'good');
      advanceTurn(room);
    } else {
      const penalty = drawFor(room, 'penalty');
      room.cardSeq += 1;
      room.card = { ...penalty, seq: room.cardSeq, color: card.color, square: card.square, swapped: false };
      room.step = 'penalty';
      system(room, `${player.name}判定：${doer}没做到 ✗ 抽到惩罚：${penalty.text}`, 'bad');
    }
    broadcastRoom(room);
  });

  socket.on('usePass', () => {
    const ctx = playingContext(socket);
    if (!ctx) return;
    const { room, player } = ctx;
    if (!room.card || room.step !== 'penalty') return sendError(socket, '现在没有惩罚。');
    if (room.card.color !== player.color) return sendError(socket, '只有受罚的一方能用免死金牌。');
    if (room.freePass[player.color] <= 0) return sendError(socket, '这局的免死金牌已经用掉了。');
    room.freePass[player.color] -= 1;
    system(room, `${player.name}亮出了免死金牌 🛡️ 这次惩罚免了！`, 'highlight');
    advanceTurn(room);
    broadcastRoom(room);
  });

  socket.on('confirmPenalty', () => {
    const ctx = playingContext(socket);
    if (!ctx) return;
    const { room, player } = ctx;
    if (!room.card || room.step !== 'penalty') return sendError(socket, '现在没有惩罚。');
    if (room.card.color === player.color) return sendError(socket, '要由对方确认你执行了惩罚。');
    system(room, `${player.name}确认：${nameOf(room, room.card.color)}已执行惩罚。`);
    advanceTurn(room);
    broadcastRoom(room);
  });

  socket.on('chat', ({ text } = {}) => {
    const ctx = context(socket);
    if (!ctx) return;
    const { room, player } = ctx;
    const clean = C.cleanText(String(text || ''), 200);
    if (!clean) return;
    if (throttled(socket, 'chat', 350)) return sendError(socket, '发得太快了，歇一下。');
    feed(room, { type: 'chat', color: player.color, text: clean });
    broadcastRoom(room);
  });

  socket.on('submitCard', ({ tier, text } = {}) => {
    const ctx = context(socket);
    if (!ctx) return;
    const { room, player } = ctx;
    if (throttled(socket, 'submit', 1500)) return sendError(socket, '投稿太快了，稍等一下。');
    const card = C.makeCard(tier, text);
    if (!card) return sendError(socket, '卡片内容不能为空。');
    if (pool.cards.some((existing) => existing.tier === card.tier && existing.text === card.text)) {
      return sendError(socket, '卡池里已经有这张卡了。');
    }
    if (pool.cards.length >= C.MAX_CARDS) return sendError(socket, `卡池最多 ${C.MAX_CARDS} 张，先删掉一些吧。`);
    pool = { ...pool, cards: [...pool.cards, card] };
    if (room.phase === 'playing' && room.tiers[tier]) C.insertIntoDeck(room.decks[card.kind], card.id);
    // 动态里不公开内容，留个悬念。
    system(room, `${player.name}投稿了一张「${C.TIERS[card.kind][tier]}」卡，已经洗进牌堆 🤫`, 'highlight');
    changePool(pool, '投稿成功，已加入卡池！', socket);
  });

  socket.on('deleteCard', ({ id } = {}) => {
    if (!context(socket)) return;
    if (throttled(socket, 'delete', 60)) return sendError(socket, '操作太快了，再点一次。');
    const next = pool.cards.filter((card) => card.id !== id);
    if (next.length === pool.cards.length) return;
    changePool({ ...pool, cards: next }, null, socket);
  });

  socket.on('setWords', ({ key, words } = {}) => {
    if (!context(socket)) return;
    if (throttled(socket, 'words', 60)) return sendError(socket, '操作太快了，再点一次。');
    const cleaned = C.cleanWords({ [key]: Array.isArray(words) ? words : [] });
    const nextWords = { ...pool.words };
    const cleanKey = Object.keys(cleaned)[0];
    if (cleanKey) nextWords[cleanKey] = cleaned[cleanKey];
    else delete nextWords[C.cleanText(String(key || ''), 8)];
    changePool({ ...pool, words: nextWords }, null, socket);
  });

  socket.on('importPool', ({ data, mode } = {}) => {
    if (!context(socket)) return;
    if (throttled(socket, 'import', 1000)) return sendError(socket, '导入太快了，稍等一下。');
    const incoming = C.sanitizePool(data);
    if (!incoming || !incoming.cards.length) return sendError(socket, '文件格式不对，或者里面没有卡片。');
    const next = mode === 'replace' ? incoming : C.mergePools(pool, incoming);
    const added = next.cards.length - (mode === 'replace' ? 0 : pool.cards.length);
    changePool(next, mode === 'replace' ? `已替换为导入的卡池（${next.cards.length} 张）。` : `导入完成，新增 ${added} 张卡。`, socket);
  });

  socket.on('resetPool', () => {
    if (!context(socket)) return;
    changePool(C.mergePools(C.defaultPool(), pool), '已把默认卡补回卡池（你们加的卡都还在）。', socket);
  });

  socket.on('resign', () => {
    const ctx = playingContext(socket);
    if (!ctx) return;
    const { room, player } = ctx;
    room.result = { winner: G.other(player.color), resigned: true };
    room.phase = 'over';
    room.card = null;
    system(room, `${player.name}认输了。`, 'bad');
    broadcastRoom(room);
  });

  socket.on('rematch', () => {
    const ctx = context(socket);
    if (!ctx) return;
    const { room } = ctx;
    if (room.phase !== 'over') return sendError(socket, '本局结束后才能再来一局。');
    room.rematchVotes.add(socket.id);
    if (room.rematchVotes.size >= 2 && room.players.length === 2) startGame(room);
    broadcastRoom(room);
  });

  socket.on('backToLobby', () => {
    const ctx = context(socket);
    if (!ctx) return;
    const { room } = ctx;
    if (room.phase !== 'over') return sendError(socket, '本局结束后才能回到准备阶段。');
    backToLobby(room);
    system(room, '回到准备阶段。');
    broadcastRoom(room);
  });

  socket.on('throwItem', ({ item } = {}) => {
    const ctx = context(socket);
    if (!ctx) return socket.emit('itemError', '请先加入房间。');
    const { room, player } = ctx;
    if (room.players.length !== 2) return socket.emit('itemError', '对方在房间里时才能扔道具。');
    if (!ITEM_TYPES.has(item)) return socket.emit('itemError', '这个道具无效。');
    const now = Date.now();
    const throwTimes = (socket.data.itemThrowTimes || []).filter((time) => now - time < 10_000);
    if (now - (socket.data.lastItemThrowAt || 0) < 2_000) {
      socket.data.itemThrowTimes = throwTimes;
      return socket.emit('itemError', '道具冷却中，请稍后再扔。');
    }
    if (throwTimes.length >= 5) {
      socket.data.itemThrowTimes = throwTimes;
      return socket.emit('itemError', '扔得太频繁了，请稍后再试。');
    }
    throwTimes.push(now);
    socket.data.itemThrowTimes = throwTimes;
    socket.data.lastItemThrowAt = now;
    const event = { item, fromColor: player.color, fromSocketId: socket.id };
    socket.emit('itemThrown', event);
    socket.to(room.code).emit('itemThrown', event);
  });

  socket.on('leaveRoom', () => leaveCurrentRoom(socket));
  socket.on('disconnect', () => leaveCurrentRoom(socket));
});

function leaveCurrentRoom(socket) {
  const oldCode = socket.data.roomCode;
  if (!oldCode) return;
  const room = rooms.get(oldCode);
  socket.leave(oldCode);
  delete socket.data.roomCode;
  if (!room) return;
  const player = getPlayer(room, socket.id);
  room.players = room.players.filter((participant) => participant.socketId !== socket.id);
  room.rematchVotes.delete(socket.id);
  if (room.players.length === 0) {
    rooms.delete(oldCode);
    return;
  }
  if (room.hostId === socket.id) room.hostId = room.players[0].socketId;
  if (player) system(room, `${player.name}离开了房间。`, 'bad');
  if (room.phase === 'playing' && player) {
    room.result = { winner: G.other(player.color), left: true };
    room.phase = 'over';
    room.card = null;
  }
  broadcastRoom(room);
}

if (require.main === module) {
  server.listen(PORT, () => {
    console.log(`任务飞行棋服务器已启动：http://localhost:${PORT}`);
  });
}

module.exports = { server, rooms, broadcastRoom, getPool: () => pool };
