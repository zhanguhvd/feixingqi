/**
 * 卡池的永久保存：存成 data/pool.json（可用 DATA_DIR 环境变量改目录）。
 * 写入时先写临时文件再改名，避免写到一半断电导致文件损坏。
 */
const fs = require('fs');
const path = require('path');
const { defaultPool, sanitizePool } = require('./cards');

const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const FILE = path.join(DATA_DIR, 'pool.json');

function loadPool() {
  try {
    const raw = JSON.parse(fs.readFileSync(FILE, 'utf8'));
    const pool = sanitizePool(raw);
    if (pool && pool.cards.length) return pool;
  } catch (error) {
    if (error.code !== 'ENOENT') console.warn('读取卡池失败，改用默认卡池：', error.message);
  }
  return defaultPool();
}

let saveTimer = null;
function savePool(pool) {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    try {
      fs.mkdirSync(DATA_DIR, { recursive: true });
      const tmp = `${FILE}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify({ version: 1, savedAt: new Date().toISOString(), ...pool }, null, 2));
      fs.renameSync(tmp, FILE);
    } catch (error) {
      console.warn('保存卡池失败：', error.message);
    }
  }, 300);
}

module.exports = { loadPool, savePool, FILE };
