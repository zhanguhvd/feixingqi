/**
 * 卡池：任务卡、惩罚卡和模板词库。
 *
 * 每张卡 { id, kind, tier, text }：
 *   kind  task 任务 / penalty 惩罚
 *   tier  任务：normal 普通 / deep 走心；惩罚：light 轻度 / medium 中度 / heavy 狠一点
 * 卡面里写 {词库名} 就是模板卡，抽到时会从词库里随机换成具体内容，例如 {语气}。
 */

const TIERS = {
  task: { normal: '普通任务', deep: '走心真心话' },
  penalty: { light: '轻度惩罚', medium: '中度惩罚', heavy: '狠一点' },
};
const MAX_TEXT = 80;
const MAX_CARDS = 600;
const MAX_WORD = 20;
const MAX_WORDS_PER_KEY = 60;
const MAX_WORD_KEYS = 30;

const DEFAULT_CARDS = {
  normal: [
    '真心话：最近一次笑到停不下来是因为什么？',
    '真心话：小时候干过最离谱的一件事',
    '真心话：手机里用得最多的三个 App',
    '真心话：你觉得对方最像什么动物？为什么',
    '真心话：最近单曲循环的是哪首歌？',
    '真心话：说一个你从没告诉过别人的小习惯',
    '真心话：如果明天放假一天，你会怎么过？',
    '真心话：你做过最尴尬的梦',
    '真心话：对方哪句话让你印象最深？',
    '真心话：你最怕的东西是什么？',
    '唱一首歌的副歌部分',
    '讲一个冷笑话，对方没笑就再讲一个',
    '用三种不同的笑声各笑三秒',
    '模仿一种职业的人说话（客服、导游、体育解说……），让对方猜是哪个职业',
    '用念经的调子说出你今天吃了什么',
    '学一句经典广告词',
    '给对方配音：对方说一句话，你用动画片的腔调重复一遍',
    '用倒着念的方式说出自己的名字',
    '10 秒内说出 6 种水果',
    '对方说一个字，你 10 秒内接一个以它开头的成语',
    '连说三遍"四是四，十是十，十四是十四，四十是四十"',
    '对方给你三个随便的词，你用它们编一句话，通顺就算过',
    '30 秒内说出 5 个以"大"字开头的词',
    '和对方玩一轮词语接龙，你先断就算没做到',
    '在聊天框里用三个表情描述你今天的心情，让对方猜',
    '在聊天框里用一句话夸对方，不能用"好""棒""厉害"',
    '给对方起一个新外号，并说明理由',
    '在聊天框里用五个字形容你自己',
    '在聊天框里写一句你的人生格言',
    '说一个你最近看到的好笑的梗',
    '用{角色}的口吻介绍一下{话题}',
    '{秒数} 秒内说出 5 个{类别}',
    '用{语气}的语气讲讲你今天做了什么',
  ],
  deep: [
    '真心话：最近一次哭是因为什么？',
    '真心话：到现在为止，你最遗憾的一件事',
    '真心话：你觉得别人对你最大的误解是什么？',
    '真心话：有没有哪一刻，让你觉得自己真的长大了？',
    '真心话：你最近在为什么事情烦恼？',
    '真心话：你理想中五年后的生活是什么样的？',
    '真心话：你最感谢的一个人是谁，为什么？',
    '真心话：你交朋友最看重什么？',
    '真心话：我们第一次聊天的时候，你对我是什么印象？',
    '真心话：你觉得网上认识的朋友和现实里的朋友，有什么不一样？',
  ],
  light: [
    '用夹子音说"我是小笨蛋，请多关照"',
    '学三种动物叫，对方点哪种你就学哪种',
    '对方说一个词，你用它即兴唱两句',
    '用播音腔念出你最近一条朋友圈',
    '接下来两轮，每句话结尾都要加"喵"',
    '用"我错了"三个字说出五种不同的语气',
    '绕口令"吃葡萄不吐葡萄皮"连说三遍，说错重来',
    '用方言或者怪口音自我介绍一遍',
    '在聊天框里打一句对方指定的话，不能改字',
    '一本正经地说三遍"对方是世界上最聪明的人"',
    '用{语气}的语气把绕口令"{绕口令}"念一遍',
    '学{动物}叫 {次数} 声',
  ],
  medium: [
    '在语音里用一分钟吐槽自己，不许夸自己',
    '把对方的微信备注改成对方指定的名字，维持 24 小时，截图为证',
    '在聊天框里描述你手机相册第 7 张照片拍的是什么',
    '清唱一首对方点的歌的副歌',
    '讲一个你的糗事，讲到对方笑为止',
    '接下来三轮，对方叫你，你都要答"在的，主人"',
    '用最深情的语气朗读对方发来的一段文字',
    '在聊天框里给对方写一段 50 字以上的彩虹屁',
    '学一段你们都知道的广告或者网络热梗',
    '告诉对方你最近一次搜索的三个关键词',
    '让对方从五个表情包里选一个，你用它当头像一小时',
    '扮演{角色}，用一分钟推销{物品}',
  ],
  heavy: [
    '接下来整局，每次掷骰子前都要在语音里喊"骰神保佑"',
    '用对方指定的语气（撒娇、愤怒、哭腔任选）念一段绕口令',
    '让对方给你出一道脑筋急转弯，答错再抽一张惩罚卡',
    '下一局开始前，先给对方唱一首完整的儿歌',
    '把微信签名改成对方指定的话，维持一天',
    '发一条朋友圈，内容由对方定（不能违规、不能伤人），至少保留 1 小时',
  ],
};

const DEFAULT_WORDS = {
  语气: ['撒娇', '愤怒', '哭腔', '新闻联播', '机器人', '老师训话', '恐怖故事', '深情告白', '相声', '广告推销'],
  角色: ['外卖小哥', '霸道总裁', '小学生', '导游', '客服', '老奶奶', '体育解说', '天气预报员'],
  话题: ['早餐', '你的手机', '睡觉', '最近的天气', '周末', '你的房间'],
  类别: ['水果', '动物', '国家', '颜色', '零食', '交通工具'],
  动物: ['猫', '狗', '羊', '鸭子', '猪', '鸡', '牛', '青蛙'],
  物品: ['一支笔', '一双袜子', '一瓶水', '一个枕头', '一张纸巾'],
  绕口令: ['吃葡萄不吐葡萄皮', '八百标兵奔北坡', '四是四十是十'],
  秒数: ['10', '15', '20'],
  次数: ['3', '5'],
};

const kindOfTier = (tier) => (TIERS.task[tier] ? 'task' : TIERS.penalty[tier] ? 'penalty' : null);

let idCounter = 0;
const newId = () => `c${Date.now().toString(36)}${(idCounter++).toString(36)}${Math.random().toString(36).slice(2, 6)}`;

function cleanText(text, max = MAX_TEXT) {
  if (typeof text !== 'string') return '';
  return text.replace(/\s+/g, ' ').trim().slice(0, max);
}

function makeCard(tier, text) {
  const kind = kindOfTier(tier);
  const clean = cleanText(text);
  if (!kind || !clean) return null;
  return { id: newId(), kind, tier, text: clean };
}

function defaultPool() {
  const cards = [];
  for (const [tier, texts] of Object.entries(DEFAULT_CARDS)) {
    for (const text of texts) cards.push(makeCard(tier, text));
  }
  return { cards, words: JSON.parse(JSON.stringify(DEFAULT_WORDS)) };
}

function cleanWords(words) {
  const result = {};
  if (!words || typeof words !== 'object' || Array.isArray(words)) return result;
  for (const [rawKey, list] of Object.entries(words).slice(0, MAX_WORD_KEYS)) {
    const key = cleanText(rawKey, 8).replace(/[{}]/g, '');
    if (!key || !Array.isArray(list)) continue;
    const values = [...new Set(list.map((word) => cleanText(String(word), MAX_WORD)).filter(Boolean))].slice(0, MAX_WORDS_PER_KEY);
    if (values.length) result[key] = values;
  }
  return result;
}

/** 校验导入的卡池文件；返回干净的卡池，或者 null。 */
function sanitizePool(raw) {
  if (!raw || typeof raw !== 'object' || !Array.isArray(raw.cards)) return null;
  const seen = new Set();
  const ids = new Set();
  const cards = [];
  for (const card of raw.cards) {
    if (!card || typeof card !== 'object') continue;
    const made = makeCard(card.tier, card.text);
    if (!made) continue;
    const key = `${made.tier}|${made.text}`;
    if (seen.has(key)) continue;
    seen.add(key);
    // 保留原来的 id（抽牌堆靠它对应），重复或格式不对就用新的。
    if (typeof card.id === 'string' && /^[a-z0-9]{4,40}$/.test(card.id) && !ids.has(card.id)) made.id = card.id;
    ids.add(made.id);
    cards.push(made);
    if (cards.length >= MAX_CARDS) break;
  }
  return { cards, words: cleanWords(raw.words) };
}

/** 合并导入：已有的卡不重复添加，词库按词合并。 */
function mergePools(base, incoming) {
  const seen = new Set(base.cards.map((card) => `${card.tier}|${card.text}`));
  const ids = new Set(base.cards.map((card) => card.id));
  const cards = base.cards.slice();
  for (const card of incoming.cards) {
    const key = `${card.tier}|${card.text}`;
    if (seen.has(key) || cards.length >= MAX_CARDS) continue;
    seen.add(key);
    cards.push(ids.has(card.id) ? { ...card, id: newId() } : card);
    ids.add(card.id);
  }
  const words = JSON.parse(JSON.stringify(base.words));
  for (const [key, list] of Object.entries(incoming.words)) {
    words[key] = [...new Set([...(words[key] || []), ...list])].slice(0, MAX_WORDS_PER_KEY);
  }
  return { cards, words };
}

/** 把卡面上的 {词库名} 换成随机的词；词库里没有的保持原样。 */
function fillTemplate(text, words, rng = Math.random) {
  return text.replace(/\{([^{}]{1,8})\}/g, (match, key) => {
    const list = words[key];
    return list && list.length ? list[Math.floor(rng() * list.length)] : match;
  });
}

const isTemplate = (text) => /\{[^{}]{1,8}\}/.test(text);

function shuffle(list, rng = Math.random) {
  const copy = list.slice();
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

/**
 * 抽牌堆：把符合条件的卡洗成一叠，一张张抽，抽完再重新洗，
 * 所以整个卡池轮完一遍之前不会抽到重复的卡。
 * deck = { pile: [id...], lastId }
 */
function drawCard(deck, pool, tiers, rng = Math.random, excludeId = null) {
  const eligible = pool.cards.filter((card) => tiers.includes(card.tier));
  if (!eligible.length) return null;
  const byId = new Map(eligible.map((card) => [card.id, card]));
  deck.pile = (deck.pile || []).filter((id) => byId.has(id));
  if (!deck.pile.length || (deck.pile.length === 1 && deck.pile[0] === excludeId)) {
    let fresh = shuffle(eligible.map((card) => card.id), rng);
    // 新的一叠，第一张不要和刚抽过的一样。
    if (fresh.length > 1 && (fresh[fresh.length - 1] === deck.lastId || fresh[fresh.length - 1] === excludeId)) {
      fresh = [fresh[fresh.length - 1], ...fresh.slice(0, -1)];
    }
    deck.pile = fresh;
  }
  let index = deck.pile.length - 1;
  if (deck.pile[index] === excludeId && deck.pile.length > 1) index -= 1;
  const [id] = deck.pile.splice(index, 1);
  deck.lastId = id;
  const card = byId.get(id);
  return { id: card.id, tier: card.tier, kind: card.kind, text: fillTemplate(card.text, pool.words, rng), template: isTemplate(card.text) };
}

/** 投稿的新卡塞进当前牌堆的随机位置，本局就有机会抽到。 */
function insertIntoDeck(deck, id, rng = Math.random) {
  deck.pile = deck.pile || [];
  deck.pile.splice(Math.floor(rng() * (deck.pile.length + 1)), 0, id);
}

module.exports = {
  TIERS, MAX_TEXT, MAX_CARDS, kindOfTier, cleanText, makeCard, defaultPool, sanitizePool, mergePools,
  cleanWords, fillTemplate, isTemplate, drawCard, insertIntoDeck, shuffle,
};
