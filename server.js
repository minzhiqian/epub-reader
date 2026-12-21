/*
 * EPUB Reader - 本地服务
 * 提供：静态文件、EPUB 存取、ECDICT 离线词典、在线词典兜底、句子翻译、学习状态持久化
 * 所有数据均保存在本目录内，服务只监听 127.0.0.1。
 */
'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');

const ROOT = __dirname;
const DICT_DB = path.join(ROOT, 'dict', 'ecdict.db');
const BOOKS_DIR = path.join(ROOT, 'books');
const DATA_DIR = path.join(ROOT, 'data');
const AUDIO_DIR = path.join(DATA_DIR, 'audio');
const STATE_FILE = path.join(DATA_DIR, 'state.json');
const BOOKS_META = path.join(DATA_DIR, 'books.json');
const PORT = Number(process.env.EPUB_PORT || process.env.EBUB_PORT || 8787);

for (const dir of [BOOKS_DIR, DATA_DIR, AUDIO_DIR, path.join(ROOT, 'dict')]) {
  fs.mkdirSync(dir, { recursive: true });
}

const db = new DatabaseSync(DICT_DB);
db.exec(`
  CREATE TABLE IF NOT EXISTS online_cache (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL,
    ts INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS trans_cache (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL,
    ts INTEGER NOT NULL
  );
`);

let dictCount = 0;
let hasWkey = false;
try {
  dictCount = Number(db.prepare('SELECT COUNT(*) AS n FROM entries').get().n || 0);
  hasWkey = db.prepare('PRAGMA table_info(entries)').all().some((c) => c.name === 'wkey');
} catch (_) {
  dictCount = 0;
}
const { lookupOnline } = require('./dict-online');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.mp3': 'audio/mpeg',
  '.epub': 'application/epub+zip',
  '.txt': 'text/plain; charset=utf-8',
};

function json(res, status, obj) {
  const body = Buffer.from(JSON.stringify(obj), 'utf8');
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': body.length,
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function readJsonFile(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (_) {
    return fallback;
  }
}

function writeJsonAtomic(file, obj) {
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 2), 'utf8');
  fs.renameSync(tmp, file);
}

function stripWord(s) {
  return String(s || '').toLowerCase().replace(/[’‘]/g, "'").replace(/[^a-z0-9]/g, '');
}

function normalizeWord(raw) {
  return String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/[’‘]/g, "'")
    .replace(/[‐‑‒–—]/g, '-')
    .replace(/\s+/g, ' ')
    .replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '');
}

function cleanField(value) {
  return String(value || '').replace(/\\n/g, '\n').trim();
}

function rowToEntry(row) {
  if (!row) return null;
  return {
    word: row.word,
    sw: row.sw || stripWord(row.word),
    phonetic: cleanField(row.phonetic),
    definition: cleanField(row.definition),
    translation: cleanField(row.translation),
    pos: row.pos || '',
    collins: Number(row.collins || 0),
    oxford: Number(row.oxford || 0),
    tag: row.tag || '',
    bnc: Number(row.bnc || 0),
    frq: Number(row.frq || 0),
    exchange: row.exchange || '',
    source: 'ECDICT',
  };
}

function candidateForms(word) {
  const out = [];
  const add = (w) => {
    if (w && w.length > 2 && !out.includes(w)) out.push(w);
  };
  if (/ies$/.test(word)) {
    add(word.replace(/ies$/, 'y'));
    add(word.replace(/ies$/, 'ie'));
  }
  if (/ves$/.test(word)) {
    add(word.replace(/ves$/, 'f'));
    add(word.replace(/ves$/, 'fe'));
  }
  if (/ied$/.test(word)) add(word.replace(/ied$/, 'y'));
  if (/ing$/.test(word)) {
    const base = word.replace(/ing$/, '');
    add(base);
    add(`${base}e`);
    if (/([^aeiou])\1$/.test(base)) add(base.slice(0, -1));
  }
  if (/ed$/.test(word)) {
    const base = word.replace(/ed$/, '');
    add(base);
    add(`${base}e`);
    if (/([^aeiou])\1$/.test(base)) add(base.slice(0, -1));
  }
  if (/es$/.test(word)) {
    add(word.replace(/es$/, ''));
    add(word.replace(/es$/, 'e'));
  }
  if (/s$/.test(word) && !/ss$/.test(word)) add(word.replace(/s$/, ''));
  if (/er$/.test(word)) {
    const base = word.replace(/er$/, '');
    add(base);
    add(`${base}e`);
    if (/([^aeiou])\1$/.test(base)) add(base.slice(0, -1));
  }
  if (/est$/.test(word)) {
    const base = word.replace(/est$/, '');
    add(base);
    add(`${base}e`);
    if (/([^aeiou])\1$/.test(base)) add(base.slice(0, -1));
  }
  if (/ly$/.test(word)) add(word.replace(/ly$/, ''));
  return out;
}

function lemmaFromExchange(exchange) {
  if (!exchange) return '';
  for (const part of exchange.split('/')) {
    if (part.startsWith('0:')) return part.slice(2).toLowerCase();
  }
  return '';
}

// 同一个拼写可能对应多条记录（如 AM / A. M.），优先常用、完整单词，避免缩写抢答
const ENTRY_RANK_ORDER = `
  ORDER BY
    CASE WHEN instr(word, ' ') = 0 AND instr(word, '.') = 0 AND instr(word, '-') = 0 THEN 0
         WHEN instr(word, ' ') = 0 AND instr(word, '.') = 0 THEN 1
         WHEN instr(word, ' ') = 0 THEN 2
         ELSE 3 END,
    (COALESCE(tag, '') <> '') DESC,
    COALESCE(collins, 0) DESC,
    CASE WHEN COALESCE(frq, 0) > 0 THEN 0 ELSE 1 END,
    length(word) ASC
  LIMIT 1`;

function lookupEntryByKey(key) {
  if (!key) return null;
  try {
    if (hasWkey) {
      const row = db.prepare(`SELECT * FROM entries WHERE wkey = ? ${ENTRY_RANK_ORDER}`).get(key);
      if (row) return row;
    } else {
      const row = db.prepare(`SELECT * FROM entries WHERE lower(word) = ? ${ENTRY_RANK_ORDER}`).get(key);
      if (row) return row;
    }
    const sw = stripWord(key);
    if (sw && sw !== key) {
      const row2 = db.prepare(`SELECT * FROM entries WHERE sw = ? ${ENTRY_RANK_ORDER}`).get(sw);
      if (row2) return row2;
    } else if (sw) {
      const row2 = db.prepare(`SELECT * FROM entries WHERE sw = ? ${ENTRY_RANK_ORDER}`).get(sw);
      if (row2) return row2;
    }
  } catch (_) { /* ignore query errors */ }
  return null;
}

function queryLocal(word) {
  const w = normalizeWord(word);
  if (!w || !dictCount) return null;

  const keys = [];
  const addKey = (k) => {
    const v = normalizeWord(k);
    if (v && !keys.includes(v)) keys.push(v);
  };
  addKey(w);
  // 所有格：museum's / students'
  if (/[']s$/.test(w)) addKey(w.slice(0, -2));
  else if (/s[']$/.test(w)) addKey(w.slice(0, -2));
  // 连字符/撇号写法差异：e-mail ↔ email，don't ↔ dont
  if (/[-']/.test(w)) {
    addKey(w.replace(/[-]/g, ''));
    addKey(w.replace(/['-]/g, ''));
  }
  for (const cand of candidateForms(w)) addKey(cand);

  let row = null;
  let matchedKey = '';
  for (const k of keys) {
    row = lookupEntryByKey(k);
    if (row) { matchedKey = k; break; }
  }
  if (!row) return null;

  const entry = rowToEntry(row);
  entry.matchType = matchedKey === w ? 'exact' : `form:${matchedKey}`;

  const lemma = lemmaFromExchange(entry.exchange);
  if (lemma && lemma !== entry.word.toLowerCase()) {
    const lemmaRow = lookupEntryByKey(lemma);
    if (lemmaRow) {
      const lemmaEntry = rowToEntry(lemmaRow);
      entry.lemma = lemmaEntry.word;
      if (!entry.translation) entry.translation = lemmaEntry.translation;
      if (!entry.phonetic) entry.phonetic = lemmaEntry.phonetic;
      if (!entry.definition) entry.definition = lemmaEntry.definition;
    }
  }
  // 命中变形词（如 museums）时，把原形也带给前端展示
  if (matchedKey !== w && entry.word.toLowerCase() === w) {
    const base = candidateForms(w).find((c) => c !== w);
    if (base) {
      const baseRow = lookupEntryByKey(base);
      if (baseRow) entry.lemma = rowToEntry(baseRow).word;
    }
  }
  return entry;
}

// 本地未收录时给出相近词，方便纠正拼写（如 museam → museum）
function localSuggestions(word) {
  const w = normalizeWord(word);
  if (!w || w.length < 2 || !dictCount) return [];
  const out = [];
  try {
    if (hasWkey) {
      // 用词前 3~4 个字母缩小范围，再按“常用/完整词”排序，比死板前缀更宽容
      const prefixLen = w.length <= 4 ? w.length : Math.min(4, w.length - 1);
      const prefix = w.slice(0, prefixLen);
      const end = prefix.slice(0, -1) + String.fromCharCode(prefix.charCodeAt(prefix.length - 1) + 1);
      const minLen = Math.max(1, w.length - 2);
      const maxLen = w.length + 2;
      const rows = db.prepare(
        `SELECT word FROM entries
         WHERE wkey >= ? AND wkey < ? AND length(word) BETWEEN ? AND ? AND instr(word, ' ') = 0
         ORDER BY (COALESCE(tag, '') <> '') DESC, COALESCE(collins, 0) DESC,
                  CASE WHEN COALESCE(frq, 0) > 0 THEN 0 ELSE 1 END,
                  frq ASC, length(word) ASC
         LIMIT 10`
      ).all(prefix, end, minLen, maxLen);
      for (const r of rows) {
        if (r.word && r.word.toLowerCase() !== w && !out.includes(r.word)) out.push(r.word);
      }
      if (out.length < 3) {
        const rows2 = db.prepare(
          `SELECT word FROM entries
           WHERE wkey >= ? AND wkey < ? AND length(word) <= 24 AND instr(word, ' ') = 0
           ORDER BY (COALESCE(tag, '') <> '') DESC, COALESCE(collins, 0) DESC,
                    CASE WHEN COALESCE(frq, 0) > 0 THEN 0 ELSE 1 END,
                    frq ASC, length(word) ASC
           LIMIT 8`
        ).all(w, w.slice(0, -1) + String.fromCharCode(w.charCodeAt(w.length - 1) + 1));
        for (const r of rows2) {
          if (r.word && r.word.toLowerCase() !== w && !out.includes(r.word)) out.push(r.word);
        }
      }
    } else {
      const rows = db.prepare(
        `SELECT word FROM entries WHERE lower(word) LIKE ? AND length(word) <= 24 LIMIT 8`
      ).all(`${w}%`);
      for (const r of rows) if (r.word && r.word.toLowerCase() !== w) out.push(r.word);
    }
  } catch (_) { /* ignore suggestion errors */ }
  return out.slice(0, 6);
}

function cacheGet(table, key, maxAgeMs) {
  try {
    const row = db.prepare(`SELECT value, ts FROM ${table} WHERE key = ?`).get(key);
    if (!row) return null;
    if (Date.now() - Number(row.ts) > maxAgeMs) return null;
    return JSON.parse(row.value);
  } catch (_) {
    return null;
  }
}

function cacheSet(table, key, value) {
  try {
    db.prepare(
      `INSERT INTO ${table} (key, value, ts) VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, ts = excluded.ts`
    ).run(key, JSON.stringify(value), Date.now());
  } catch (_) {
    /* cache failure never breaks lookup */
  }
}

async function fetchWithTimeout(url, options = {}, ms = 7000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ms);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

function mergeWordResult(local, online, requested) {
  const out = local ? { ...local } : {
    word: requested,
    sw: stripWord(requested),
    phonetic: '',
    definition: '',
    translation: '',
    pos: '',
    collins: 0,
    oxford: 0,
    tag: '',
    bnc: 0,
    frq: 0,
    exchange: '',
    source: '',
  };
  const hasLocal = !!(local && (local.translation || local.definition || local.phonetic));
  const hasOnline = !!(online && (online.translation || online.definitions?.length || online.phonetic));
  if (online) {
    const localTr = String(out.translation || '').trim();
    const onlineTr = String(online.translation || '').trim();
    if (!localTr) out.translation = onlineTr;
    else if (onlineTr && /^\[[^\]]+\]/.test(localTr) && !/^\[[^\]]+\]/.test(onlineTr)) {
      // 本地只有标注了领域的冷僻义项时，以在线释义为主（如 Chiron）
      out.translation = onlineTr;
    }
    if (!out.phonetic) out.phonetic = online.phonetic || '';
    if (!out.definition && online.definitions?.length) {
      out.definition = online.definitions
        .map((d) => (d.pos ? `${d.pos}. ${d.text}` : d.text))
        .join('\n');
    }
    out.audio = online.audio || '';
    out.online = {
      translation: online.translation || '',
      phonetic: online.phonetic || '',
      phones: online.phones || { us: '', uk: '' },
      definitions: online.definitions || [],
      examples: online.examples || [],
      forms: online.forms || '',
      audio: online.audio || '',
      zhSource: online.zhSource || '',
      sources: hasOnline ? (online.sources || []) : [],
    };
    const names = hasOnline ? (online.sources || []).map((s) => s.name).filter(Boolean) : [];
    out.sources = [...new Set([hasLocal ? 'ECDICT' : '', ...names].filter(Boolean))];
    if (!local && hasOnline) out.source = online.zhSource || names[0] || '';
  } else {
    out.sources = hasLocal ? [out.source || 'ECDICT'].filter(Boolean) : [];
  }
  out.found = hasLocal || hasOnline;
  return out;
}

// 常见缩写：句点后不切开（Mr. / Dr. / e.g. 等）
const SENTENCE_ABBREVIATIONS = new Set([
  'mr', 'mrs', 'ms', 'dr', 'prof', 'sr', 'jr', 'st', 'vs', 'etc', 'eg', 'ie', 'no', 'fig',
  'vol', 'ch', 'pp', 'p', 'ed', 'eds', 'inc', 'ltd', 'co', 'corp', 'dept', 'univ', 'approx',
  'min', 'max', 'jan', 'feb', 'mar', 'apr', 'jun', 'jul', 'aug', 'sep', 'sept', 'oct', 'nov', 'dec',
  'mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun', 'mt', 'ft', 'gen', 'gov', 'sen', 'rep', 'capt',
  'col', 'lt', 'sgt', 'rev', 'hon', 'pres', 'supt', 'det',
]);

// 按句子边界切分（保留缩写、小数、首字母缩写与连写标点，不把句子拆散）
function splitSentences(text) {
  const s = String(text || '').replace(/\s+/g, ' ').trim();
  if (!s) return [];
  const out = [];
  const n = s.length;
  let start = 0;
  let i = 0;
  const isCjkEnd = (ch) => ch === '。' || ch === '！' || ch === '？' || ch === '…';
  const isEndChar = (ch) => ch === '.' || ch === '!' || ch === '?' || isCjkEnd(ch);
  while (i < n) {
    if (!isEndChar(s[i])) { i += 1; continue; }
    let j = i;
    while (j + 1 < n && isEndChar(s[j + 1])) j += 1;
    let k = j + 1;
    while (k < n && /["'”’」』）)\]】]/.test(s[k])) k += 1;
    const hadSpace = k < n && /\s/.test(s[k]);
    let nextCh = '';
    if (k < n) {
      const m = s.slice(k).match(/^\s*([\s\S])/);
      nextCh = m ? m[1] : '';
    }
    let boundary = true;
    if (isCjkEnd(s[i])) {
      boundary = true;
    } else if (nextCh && !hadSpace) {
      // 标点后无空格紧接文字（小数、网址、U.S.A 之类）不切开
      boundary = false;
    } else if (s[i] === '.') {
      const before = s.slice(0, i);
      const last = (before.match(/([A-Za-z][A-Za-z.]*)$/) || [])[1] || '';
      const token = last.replace(/\./g, '').toLowerCase();
      if (j > i) boundary = true; // 省略号 ... 视为句末
      else if (last && /^[A-Za-z]$/.test(last)) boundary = false; // 人名首字母缩写
      else if (last && /^(?:[A-Za-z]\.)+[A-Za-z]$/.test(last)) boundary = false; // e.g. / i.e. / U.S
      else if (token && SENTENCE_ABBREVIATIONS.has(token)) boundary = false; // Mr. / Dr. / etc.
      else if (nextCh && /[a-z]/.test(nextCh)) boundary = false; // 句点后接小写，多半不是句末
    }
    if (boundary) {
      const piece = s.slice(start, k).trim();
      if (piece) out.push(piece);
      start = k;
      i = k;
      continue;
    }
    i = j + 1;
  }
  const tail = s.slice(start).trim();
  if (tail) out.push(tail);
  return out;
}

// 单句过长时再按从句标点切分（尽量保留完整的短语）
function splitClauses(text) {
  const s = String(text || '');
  const out = [];
  let cur = '';
  for (let i = 0; i < s.length; i += 1) {
    cur += s[i];
    if (/[,;:，；：、—–]/.test(s[i])) {
      while (i + 1 < s.length && /\s/.test(s[i + 1])) { i += 1; cur += s[i]; }
      const t = cur.trim();
      if (t) out.push(t);
      cur = '';
    }
  }
  const tail = cur.trim();
  if (tail) out.push(tail);
  return out.length ? out : [s.trim()];
}

function makeChunkFits(options = {}) {
  const maxChars = Math.max(80, Number(options.maxChars) || 900);
  const maxBytes = Math.max(0, Number(options.maxBytes) || 0);
  return (s) => s.length <= maxChars && (!maxBytes || Buffer.byteLength(s, 'utf8') <= maxBytes);
}

// 长段落拆分：先按句子合并成不超过上限的片段，绝不把正常句子拆散；
// 只有单句本身超限时才按从句 -> 单词 -> 字符逐级切分。
function splitForTranslation(text, options = {}) {
  const raw = String(text || '').replace(/\s+/g, ' ').trim();
  if (!raw) return [];
  const fits = makeChunkFits(options);
  const units = [];
  const addUnit = (rawUnit) => {
    const u = String(rawUnit || '').trim();
    if (u) units.push(u);
  };
  const splitChars = (piece) => {
    let buf = '';
    for (const ch of piece) {
      if (buf && !fits(buf + ch)) { addUnit(buf); buf = ch; } else buf += ch;
    }
    if (buf) addUnit(buf);
  };
  const splitWords = (piece) => {
    const words = piece.split(/\s+/).filter(Boolean);
    if (words.length <= 1) { splitChars(piece); return; }
    let buf = '';
    for (const w of words) {
      if (!fits(w)) {
        if (buf) { addUnit(buf); buf = ''; }
        splitChars(w);
        continue;
      }
      const cand = buf ? `${buf} ${w}` : w;
      if (buf && !fits(cand)) { addUnit(buf); buf = w; } else buf = cand;
    }
    if (buf) addUnit(buf);
  };

  splitSentences(raw).forEach((sentence) => {
    if (fits(sentence)) { addUnit(sentence); return; }
    splitClauses(sentence).forEach((clause) => {
      if (fits(clause)) addUnit(clause);
      else splitWords(clause);
    });
  });

  const parts = [];
  let buf = '';
  units.forEach((u) => {
    const cand = buf ? `${buf} ${u}` : u;
    if (buf && !fits(cand)) { parts.push(buf); buf = u; } else buf = cand;
  });
  if (buf) parts.push(buf);
  return parts.length ? parts : [raw];
}

// 拼接分段译文：中文之间不额外插入空格，英文等保留空格
function joinTranslatedParts(parts) {
  const cjk = /[\u2e80-\u303f\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\uff00-\uffef]/;
  let out = '';
  (parts || []).forEach((raw) => {
    const t = String(raw || '').trim();
    if (!t) return;
    if (!out) { out = t; return; }
    const a = out[out.length - 1];
    const b = t[0];
    out += ((cjk.test(a) || cjk.test(b)) ? '' : ' ') + t;
  });
  return out;
}

function normalizeMyMemoryEmail(raw) {
  const v = String(raw || '').trim().slice(0, 200);
  if (!v) return '';
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v) ? v : '';
}

async function translateWithMyMemory(text, email) {
  const params = new URLSearchParams({ q: text, langpair: 'en|zh-CN' });
  // MyMemory：带上有效邮箱作为 de 参数可提高每日免费字符额度
  if (email) params.set('de', email);
  const res = await fetchWithTimeout(`https://api.mymemory.translated.net/get?${params}`, {}, 8000);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const data = await res.json();
  if (Number(data.responseStatus) !== 200) throw new Error(data.responseDetails || 'MyMemory failed');
  const translated = String(data.responseData?.translatedText || '').trim();
  if (/MYMEMORY WARNING/i.test(translated)) {
    throw new Error('MyMemory 今日免费额度已用完（可在设置中填写邮箱提高额度，或切换本地引擎）');
  }
  if (!translated || /QUERY LENGTH LIMIT/i.test(translated)) {
    throw new Error('MyMemory empty result');
  }
  return { text: translated, source: 'MyMemory' };
}

async function translateWithGoogleUnofficial(text) {
  const params = new URLSearchParams({
    client: 'dict-chrome-ex',
    sl: 'en',
    tl: 'zh-CN',
    dt: 't',
    q: text,
  });
  const res = await fetchWithTimeout(
    `https://translate.googleapis.com/translate_a/single?${params}`,
    { headers: { 'User-Agent': 'Mozilla/5.0' } },
    8000
  );
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const data = await res.json();
  const pieces = Array.isArray(data?.[0]) ? data[0].map((x) => x?.[0] || '').join('') : '';
  if (!pieces.trim()) throw new Error('empty translation');
  return { text: pieces.trim(), source: 'Google Translate (非官方接口)' };
}

// 搜狗翻译（网页匿名接口，无需注册）：先取页面里的会话 uuid 与 Cookie，再按固定规则签名调用
async function translateWithSogou(text) {
  const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';
  const pageUrl = `https://fanyi.sogou.com/text?keyword=${encodeURIComponent(String(text || '').slice(0, 60))}&transfrom=auto&transto=zh-CHS&model=general`;
  const pageRes = await fetchWithTimeout(pageUrl, {
    headers: { 'User-Agent': UA, 'Accept-Language': 'zh-CN,zh;q=0.9', Referer: 'https://fanyi.sogou.com/' },
  }, 9000);
  if (!pageRes.ok) throw new Error(`页面 HTTP ${pageRes.status}`);
  const cookies = typeof pageRes.headers.getSetCookie === 'function' ? pageRes.headers.getSetCookie() : [];
  const cookie = cookies.map((c) => String(c).split(';')[0]).filter(Boolean).join('; ');
  const html = await pageRes.text();
  const meta = html.match(/name="reqinfo"\s+content="([^"]+)"/);
  const uuidMatch = meta ? meta[1].match(/uuid:([^,]+)/) : null;
  const uuid = uuidMatch ? uuidMatch[1].trim() : '';
  if (!uuid) throw new Error('未获取到会话标识');
  const salt = '109984457';
  const sign = crypto.createHash('md5').update(`auto${'zh-CHS'}${text}${salt}`).digest('hex');
  const form = new URLSearchParams({
    from: 'auto', to: 'zh-CHS', text, client: 'pc', fr: 'browser_pc', needQc: '1', s: sign, uuid, exchange: 'false',
  });
  const res = await fetchWithTimeout('https://fanyi.sogou.com/api/transpc/text/result', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
      'User-Agent': UA,
      Referer: pageUrl,
      Origin: 'https://fanyi.sogou.com',
      Cookie: cookie,
      'X-Requested-With': 'XMLHttpRequest',
    },
    body: form.toString(),
  }, 9000);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const data = await res.json();
  const tr = data?.data?.translate;
  if (tr?.errorCode && String(tr.errorCode) !== '0') throw new Error(`搜狗翻译错误 ${tr.errorCode}`);
  const out = String(tr?.dit || '').trim();
  if (!out) throw new Error('搜狗翻译返回空结果');
  return { text: out, source: '搜狗翻译（网页匿名接口）' };
}

// 彩云小译（网页匿名接口，无需注册，可能有频率限制）
async function translateWithCaiyun(text) {
  const res = await fetchWithTimeout('https://api.interpreter.caiyunai.com/v1/translator', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-authorization': 'token 3975l6lr5pcbvidl6jl2',
      Origin: 'https://fanyi.caiyunapp.com',
      Referer: 'https://fanyi.caiyunapp.com/',
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
    },
    body: JSON.stringify({
      source: [text],
      trans_type: 'en2zh',
      request_id: `web${Date.now()}${Math.random().toString(36).slice(2, 7)}`,
      detect: true,
    }),
  }, 12000);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const data = await res.json();
  if (Number(data?.rc) !== 0) throw new Error(data?.message || '彩云小译请求被拒绝');
  const out = Array.isArray(data.target) ? data.target.join('') : '';
  if (!out.trim()) throw new Error('彩云小译返回空结果');
  return { text: out.trim(), source: '彩云小译（匿名接口）' };
}

const DEFAULT_LIBRE_URL = process.env.LIBRETRANSLATE_URL || 'http://127.0.0.1:5000';

function normalizeLibreUrl(raw) {
  let base = String(raw || DEFAULT_LIBRE_URL).trim() || DEFAULT_LIBRE_URL;
  if (!/^https?:\/\//i.test(base)) base = `http://${base}`;
  try {
    const u = new URL(base);
    if (!/^https?:$/.test(u.protocol)) return DEFAULT_LIBRE_URL;
    return u.toString().replace(/\/+$/, '');
  } catch (_) {
    return DEFAULT_LIBRE_URL;
  }
}

// 自建 LibreTranslate（Argos 引擎）本地接口：POST {base}/translate
async function translateWithLibre(text, baseUrl) {
  const base = normalizeLibreUrl(baseUrl);
  const res = await fetchWithTimeout(`${base}/translate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ q: text, source: 'en', target: 'zh', format: 'text' }),
  }, 30000);
  if (!res.ok) {
    let detail = '';
    try {
      const raw = await res.text();
      const m = raw.match(/"error"\s*:\s*"([^"]+)"/);
      if (m) detail = `：${m[1]}`;
    } catch (_) { /* ignore */ }
    throw new Error(`HTTP ${res.status}${detail}`);
  }
  const data = await res.json();
  const translated = String(data?.translatedText || '').trim();
  if (!translated) throw new Error('本地引擎返回空结果');
  return { text: translated, source: 'LibreTranslate（本地 Argos）' };
}

function providerErrorReason(err, pref, libreUrl) {
  const detail = err?.message || '未知错误';
  const cause = err?.cause?.code || err?.code || '';
  if (pref === 'local') {
    if (/abort|timeout/i.test(detail)) return `本地引擎响应超时（${libreUrl}）`;
    if (cause === 'ECONNREFUSED') return `无法连接 ${libreUrl}（LibreTranslate 未启动？）`;
    if (cause === 'ENOTFOUND') return `地址无效或无法解析（${libreUrl}）`;
    return detail;
  }
  return detail;
}

async function translateText(text, preferred = 'auto', options = {}) {
  const q = String(text || '').trim();
  if (!q) return { text: '', source: '' };
  const pref = ['auto', 'google', 'local', 'sogou', 'caiyun'].includes(preferred) ? preferred : 'auto';
  const libreUrl = normalizeLibreUrl(options.libreUrl || options.baseUrl || DEFAULT_LIBRE_URL);
  const mmEmail = normalizeMyMemoryEmail(options.email);
  const nocache = !!options.nocache;
  const cacheTag = pref === 'local' ? `local@${libreUrl}` : pref;
  // v2：改为按句拆分长段落，旧缓存键不再复用，避免继续返回此前被截断的译文
  const key = `tr2:${cacheTag}:${crypto.createHash('sha1').update(q).digest('hex')}`;
  if (!nocache) {
    const cached = cacheGet('trans_cache', key, 60 * 24 * 3600 * 1000);
    if (cached) {
      cached.cached = true;
      return cached;
    }
  }

  // 各引擎单次请求的文本上限：按句分组，避免过长导致丢句/丢词
  const chunkOptionsByProvider = {
    local: { maxChars: 900 },
    google: { maxChars: 900 },
    sogou: { maxChars: 1000 },
    caiyun: { maxChars: 900 },
    mymemory: { maxChars: 420, maxBytes: 420 },
  };
  const sogou = { name: 'sogou', run: translateWithSogou };
  const caiyun = { name: 'caiyun', run: translateWithCaiyun };
  const google = { name: 'google', run: translateWithGoogleUnofficial };
  const mymemory = { name: 'mymemory', run: (chunk) => translateWithMyMemory(chunk, mmEmail) };
  const providers = pref === 'local'
    ? [{ name: 'local', run: (chunk) => translateWithLibre(chunk, libreUrl) }]
    : pref === 'google'
      ? [google, sogou, mymemory, caiyun]
      : pref === 'sogou'
        ? [sogou, mymemory, google, caiyun]
        : pref === 'caiyun'
          ? [caiyun, sogou, mymemory, google]
          : [mymemory, sogou, google, caiyun];

  let lastError = null;
  let result = null;
  for (const provider of providers) {
    try {
      const chunks = splitForTranslation(q, chunkOptionsByProvider[provider.name] || {});
      const translated = [];
      let source = '';
      for (const chunk of chunks) {
        const r = await provider.run(chunk);
        if (r && r.text) translated.push(r.text);
        source = r?.source || source;
      }
      if (!translated.length) throw new Error('翻译结果为空');
      result = { text: joinTranslatedParts(translated), source, provider: pref, parts: chunks.length };
      break;
    } catch (err) {
      lastError = err;
    }
  }

  if (!result) {
    const reason = providerErrorReason(lastError, pref, libreUrl);
    return {
      text: '',
      source: '',
      error: pref === 'local'
        ? `本地翻译服务暂不可用：${reason}`
        : `翻译服务暂不可用：${reason}`,
    };
  }
  cacheSet('trans_cache', key, result);
  return result;
}

// ---------------------------------------------------------------- 发音音频
// 有道词典真人发音（美音 type=2，英音 type=1），本地缓存到 data/audio，离线也能重播
async function getWordAudio(rawWord, accent) {
  const word = String(rawWord || '').trim().toLowerCase().slice(0, 60);
  if (!word || !/^[a-z][a-z'’\-\s.]*$/i.test(word)) return null;
  const type = accent === 'uk' ? 1 : 2;
  const tag = accent === 'uk' ? 'uk' : 'us';
  const key = crypto.createHash('sha1').update(`${tag}:${word}`).digest('hex');
  const file = path.join(AUDIO_DIR, `${key}.mp3`);
  try {
    if (fs.existsSync(file) && fs.statSync(file).size > 600) return fs.readFileSync(file);
  } catch (_) { /* ignore cache read error */ }

  try {
    const url = `https://dict.youdao.com/dictvoice?audio=${encodeURIComponent(word)}&type=${type}`;
    const res = await fetchWithTimeout(url, {
      headers: { 'User-Agent': 'Mozilla/5.0', Accept: 'audio/mpeg,*/*' },
    }, 6500);
    if (!res.ok) return null;
    const contentType = String(res.headers.get('content-type') || '');
    const buf = Buffer.from(await res.arrayBuffer());
    // 有效音频通常大于 1KB 且是音频类型；失败时接口会返回空内容或 HTML
    if (buf.length < 600 || /text\/|json|html/i.test(contentType)) return null;
    try { fs.writeFileSync(file, buf); } catch (_) { /* cache write is optional */ }
    return buf;
  } catch (_) {
    return null;
  }
}

function readBody(req, limit = 12 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) {
        reject(new Error('文件过大（上限 12MB）'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

async function readJsonBody(req, limit = 4 * 1024 * 1024) {
  const buf = await readBody(req, limit);
  return JSON.parse(buf.toString('utf8') || '{}');
}

function safeBookName(raw) {
  let decoded;
  try {
    decoded = decodeURIComponent(raw || 'book.epub');
  } catch (_) {
    decoded = String(raw || 'book.epub');
  }
  let name = path.basename(decoded).replace(/[\\/:*?"<>|]/g, '_').trim();
  if (!name) return 'book.epub';
  // 截断时保留扩展名，否则长书名会被截掉 .epub 导致误判为非 EPUB
  const ext = path.extname(name);
  const max = 120;
  if (name.length > max) {
    name = name.slice(0, Math.max(1, max - ext.length)) + ext;
  }
  return name;
}

function listBooks() {
  const arr = readJsonFile(BOOKS_META, []);
  return Array.isArray(arr) ? arr : [];
}

function serveStatic(req, res, pathname) {
  let rel = decodeURIComponent(pathname);
  if (rel === '/' || rel === '/index.html') rel = '/index.html';
  const full = path.join(ROOT, rel.replace(/^\/+/, ''));
  if (!full.startsWith(ROOT)) return json(res, 403, { error: 'forbidden' });
  if (!fs.existsSync(full) || fs.statSync(full).isDirectory()) {
    return json(res, 404, { error: 'not found' });
  }
  const ext = path.extname(full).toLowerCase();
  res.writeHead(200, {
    'Content-Type': MIME[ext] || 'application/octet-stream',
    'Cache-Control': 'no-cache, must-revalidate',
  });
  fs.createReadStream(full).pipe(res);
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, `http://${req.headers.host || '127.0.0.1'}`);
    const p = url.pathname;

    // ---------- 词典 ----------
    if (p === '/api/dict' && req.method === 'GET') {
      const raw = url.searchParams.get('q') || '';
      const word = normalizeWord(raw);
      if (!word) return json(res, 400, { error: '缺少查询词' });
      const local = queryLocal(word);
      const wantOnline = url.searchParams.get('online') !== '0';
      // 本地词条过弱（只有领域标签释义、缺音标等）时也联网补充，例如专有名词 Chiron
      const weakLocal = !!local && (
        !local.translation ||
        /^\[[^\]]+\]/.test(String(local.translation || '').trim())
      );
      let online = null;
      // 本地词库命中且中文释义完整时直接返回，保持双击收录即时响应；
      // 本地未收录、缺中文释义或词条过弱时向有道/欧路/海词/Wiktionary 补充。
      if (wantOnline && (!local || weakLocal)) {
        const onlineWord = local?.lemma || local?.word || word;
        online = await lookupOnline(onlineWord, {
          get: (key, maxAge) => cacheGet('online_cache', key, maxAge),
          set: (key, value) => cacheSet('online_cache', key, value),
        });
      }
      const merged = mergeWordResult(local, online, word);
      if (!merged.found) {
        merged.suggestions = [...new Set([
          ...(online?.suggestions || []),
          ...localSuggestions(word),
        ])].slice(0, 6);
      } else if (online?.suggestions?.length) {
        merged.suggestions = online.suggestions;
      }
      return json(res, 200, merged);
    }

    if (p === '/api/dict/batch' && req.method === 'POST') {
      const body = await readJsonBody(req);
      const words = Array.isArray(body.words) ? body.words.slice(0, 100) : [];
      const results = {};
      for (const w of words) {
        const key = normalizeWord(w);
        if (!key) continue;
        const local = queryLocal(key);
        results[key] = local ? {
          word: local.word,
          phonetic: local.phonetic,
          translation: local.translation,
          definition: local.definition,
          tag: local.tag,
          source: 'ECDICT',
        } : null;
      }
      return json(res, 200, { results });
    }

    // ---------- 单词真人发音 ----------
    if (p === '/api/audio' && req.method === 'GET') {
      const word = url.searchParams.get('word') || url.searchParams.get('q') || '';
      const accent = (url.searchParams.get('accent') || 'us').toLowerCase() === 'uk' ? 'uk' : 'us';
      const audio = await getWordAudio(word, accent);
      if (!audio) return json(res, 404, { error: '暂无该词的真人发音' });
      res.writeHead(200, {
        'Content-Type': 'audio/mpeg',
        'Content-Length': audio.length,
        'Cache-Control': 'public, max-age=31536000, immutable',
      });
      res.end(audio);
      return;
    }

    // ---------- 翻译 ----------
    if (p === '/api/translate' && req.method === 'POST') {
      const body = await readJsonBody(req);
      const text = String(body.q || '').slice(0, 12000);
      const result = await translateText(text, body.provider || 'auto', { libreUrl: body.libreUrl || body.baseUrl, email: body.email, nocache: !!body.force });
      return json(res, 200, result);
    }

    // 检测本地 LibreTranslate 是否可用
    if (p === '/api/libre/status' && req.method === 'GET') {
      const base = normalizeLibreUrl(url.searchParams.get('url'));
      try {
        const upstream = await fetchWithTimeout(`${base}/languages`, {}, 4000);
        if (!upstream.ok) throw new Error(`HTTP ${upstream.status}`);
        const langs = await upstream.json();
        const codes = Array.isArray(langs)
          ? langs.map((l) => (typeof l === 'string' ? l : l?.code)).filter(Boolean)
          : [];
        return json(res, 200, { ok: true, url: base, languages: codes });
      } catch (err) {
        const cause = err?.cause?.code || err?.code || '';
        const msg = /abort|timeout/i.test(err?.message || '')
          ? '连接超时'
          : cause === 'ECONNREFUSED'
            ? '连接被拒绝（引擎可能未启动）'
            : (err?.message || '连接失败');
        return json(res, 200, { ok: false, url: base, error: msg });
      }
    }

    // ---------- 状态 ----------
    if (p === '/api/state' && req.method === 'GET') {
      return json(res, 200, readJsonFile(STATE_FILE, {
        vocabulary: {},
        translations: {},
        settings: {},
        lastBookId: '',
        stats: { learned: 0, translated: 0 },
      }));
    }

    if (p === '/api/state' && req.method === 'POST') {
      const body = await readJsonBody(req, 16 * 1024 * 1024);
      const current = readJsonFile(STATE_FILE, {});
      const merged = { ...current, ...body };
      writeJsonAtomic(STATE_FILE, merged);
      return json(res, 200, { ok: true });
    }

    // ---------- 书籍 ----------
    if (p === '/api/books' && req.method === 'GET') {
      return json(res, 200, { books: listBooks(), dictCount });
    }

    if (p === '/api/books' && req.method === 'POST') {
      const name = safeBookName(req.headers['x-file-name'] || '');
      if (!/\.epub$/i.test(name)) return json(res, 400, { error: '仅支持 .epub 文件' });
      const buf = await readBody(req);
      if (buf.length < 20 || buf.readUInt32LE(0) !== 0x04034b50) {
        // EPUB 本质是 zip；允许部分阅读器把 local header 放在中间的情况
        if (buf.subarray(0, 4).toString() !== 'PK\x03\x04' && buf.subarray(0, 2).toString() !== 'PK') {
          return json(res, 400, { error: '文件不是有效的 EPUB/ZIP' });
        }
      }
      const id = crypto.randomUUID().replace(/-/g, '').slice(0, 12);
      const file = path.join(BOOKS_DIR, `${id}.epub`);
      fs.writeFileSync(file, buf);
      const meta = {
        id,
        name: name.replace(/\.epub$/i, ''),
        fileName: `${id}.epub`,
        size: buf.length,
        addedAt: Date.now(),
        cfi: '',
        progress: 0,
      };
      const books = listBooks();
      books.unshift(meta);
      writeJsonAtomic(BOOKS_META, books);
      return json(res, 200, { book: meta, dictCount });
    }

    const bookFileMatch = p.match(/^\/api\/books\/([a-zA-Z0-9]+)\/file$/);
    if (bookFileMatch && req.method === 'GET') {
      const books = listBooks();
      const meta = books.find((b) => b.id === bookFileMatch[1]);
      if (!meta) return json(res, 404, { error: '书籍不存在' });
      const file = path.join(BOOKS_DIR, meta.fileName);
      if (!fs.existsSync(file)) return json(res, 404, { error: '书籍文件丢失' });
      res.writeHead(200, {
        'Content-Type': 'application/epub+zip',
        'Content-Length': fs.statSync(file).size,
      });
      fs.createReadStream(file).pipe(res);
      return;
    }

    const bookMatch = p.match(/^\/api\/books\/([a-zA-Z0-9]+)$/);
    if (bookMatch) {
      const books = listBooks();
      const idx = books.findIndex((b) => b.id === bookMatch[1]);
      if (idx < 0) return json(res, 404, { error: '书籍不存在' });
      if (req.method === 'DELETE') {
        const file = path.join(BOOKS_DIR, books[idx].fileName);
        if (fs.existsSync(file)) fs.unlinkSync(file);
        books.splice(idx, 1);
        writeJsonAtomic(BOOKS_META, books);
        return json(res, 200, { ok: true });
      }
      if (req.method === 'PATCH') {
        const body = await readJsonBody(req);
        const patch = { ...body };
        if (patch.cover !== undefined) {
          const cover = String(patch.cover || '');
          // 只接受内嵌图片的 data URL，限制大小避免 books.json 被异常数据撑大
          if (!/^data:image\/(?:png|jpe?g|webp|gif|bmp|svg\+xml)[;,]/.test(cover) || cover.length > 1600000) {
            delete patch.cover;
          }
        }
        books[idx] = { ...books[idx], ...patch, id: books[idx].id, fileName: books[idx].fileName };
        writeJsonAtomic(BOOKS_META, books);
        return json(res, 200, { book: books[idx] });
      }
    }

    if (p === '/api/health') {
      return json(res, 200, { ok: true, dictCount, node: process.version });
    }

    if (p.startsWith('/api/')) return json(res, 404, { error: '未知接口' });

    return serveStatic(req, res, p);
  } catch (err) {
    console.error('[server]', err);
    if (!res.headersSent) json(res, 500, { error: err.message || '服务器错误' });
    else res.end();
  }
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`EPUB Reader 已启动: http://127.0.0.1:${PORT}`);
  console.log(`离线词库条目: ${dictCount.toLocaleString()}`);
  console.log(`书籍目录: ${BOOKS_DIR}`);
  if (!dictCount) {
    console.warn('警告: 未找到 dict/ecdict.db，请先运行 tools/build_dict.py');
  }
});
