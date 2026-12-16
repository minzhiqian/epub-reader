/*
 * EPUB Reader - 在线词典补充
 * 本地 ECDICT 未收录（或缺少中文释义）时，依次向多个公开在线词典查询并合并：
 *   1. 有道词典 jsonapi  —— 中文释义、英美音标、词形变化、双语例句
 *   2. 欧路词典网页      —— 音标、释义（少量字符被网站用图片替换时会跳过）、例句
 *   3. 海词词典 dict.cn  —— 中文释义、音标
 *   4. Wiktionary (dictionaryapi.dev) —— 英文释义、例句
 * 所有结果会被归一化为统一结构，由 server.js 写入 SQLite 缓存。
 */
'use strict';

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';
const ZH_RE = /[\u4e00-\u9fff]/;

async function fetchTimed(url, options = {}, ms = 5500) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ms);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

function decodeHtml(s) {
  return String(s || '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function plainLine(html) {
  return decodeHtml(String(html || '').replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
}

// ---------------------------------------------------------------- 有道词典
function extractYoudao(data, word) {
  if (!data || typeof data !== 'object') return null;
  const ec = data?.ec?.word?.[0];
  const lines = [];
  for (const t of ec?.trs || []) {
    for (const tr of t.tr || []) {
      const arr = tr?.l?.i;
      if (Array.isArray(arr)) {
        for (const item of arr) if (item) lines.push(String(item).trim());
      }
    }
  }
  const phones = {
    us: String(ec?.usphone || '').trim(),
    uk: String(ec?.ukphone || '').trim(),
  };
  const forms = (ec?.wfs || [])
    .map((x) => `${x?.wf?.name || ''} ${x?.wf?.value || ''}`.trim())
    .filter(Boolean)
    .join('；');

  const definitions = [];
  for (const t of data?.ee?.word?.trs || []) {
    const pos = String(t?.pos || '').replace(/\.$/, '').trim();
    for (const tr of t?.tr || []) {
      const text = tr?.l?.i;
      if (text) definitions.push({ pos, text: String(text).trim() });
    }
  }

  const examples = [];
  for (const pair of data?.blng_sents_part?.['sentence-pair'] || []) {
    const en = plainLine(pair?.sentence);
    if (!en) continue;
    examples.push({ en, zh: decodeHtml(pair?.['sentence-translation'] || '') });
    if (examples.length >= 3) break;
  }

  let translation = lines.join('\n');
  if (!translation) {
    // 网页释义兜底：只取与词头同名、支持度较高的整词释义，避免把例句片段当词义
    for (const w of data?.web_trans?.['web-translation'] || []) {
      if (String(w?.['@same']) !== 'true') continue;
      const best = (w.trans || [])
        .filter((t) => Number(t?.support) >= 20 && t?.value)
        .sort((a, b) => Number(b.support) - Number(a.support))[0];
      if (best) {
        translation = decodeHtml(best.value).trim();
        break;
      }
    }
  }

  const suggestions = (data?.typos?.typo || []).map((t) => t?.word).filter(Boolean).slice(0, 4);
  if (!translation && !definitions.length && !phones.us && !phones.uk) return null;

  return {
    name: '有道词典',
    url: `https://dict.youdao.com/result?word=${encodeURIComponent(word)}&lang=en`,
    phonetic: phones.us || phones.uk,
    phones,
    translation,
    definitions: definitions.slice(0, 6),
    examples,
    forms,
    suggestions,
  };
}

async function fromYoudao(word) {
  const res = await fetchTimed(
    `https://dict.youdao.com/jsonapi?q=${encodeURIComponent(word)}`,
    { headers: { 'User-Agent': UA, Accept: 'application/json, text/plain, */*' } },
    5500
  );
  if (!res.ok) return null;
  const data = await res.json().catch(() => null);
  return extractYoudao(data, word);
}

// ---------------------------------------------------------------- 有道拼写建议
async function fromYoudaoSuggest(word) {
  try {
    const res = await fetchTimed(
      `https://dict.youdao.com/suggest?num=6&ver=3.0&doctype=json&cache=false&le=en&q=${encodeURIComponent(word)}`,
      { headers: { 'User-Agent': UA, Accept: 'application/json' } },
      4000
    );
    if (!res.ok) return null;
    const data = await res.json().catch(() => null);
    const entries = data?.data?.entries || [];
    const suggestions = [];
    for (const e of entries) {
      const w = String(e?.entry || '').trim();
      if (w && w.toLowerCase() !== word.toLowerCase() && !suggestions.includes(w)) suggestions.push(w);
    }
    if (!suggestions.length) return null;
    return {
      name: '有道词典',
      url: `https://dict.youdao.com/result?word=${encodeURIComponent(word)}&lang=en`,
      phonetic: '',
      translation: '',
      definitions: [],
      examples: [],
      forms: '',
      suggestions: suggestions.slice(0, 5),
    };
  } catch (_) {
    return null;
  }
}

// ---------------------------------------------------------------- 欧路词典
async function fromEudic(word) {
  const res = await fetchTimed(
    `https://dict.eudic.net/dicts/en/${encodeURIComponent(word)}`,
    { headers: { 'User-Agent': UA, 'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8' } },
    5500
  );
  if (!res.ok) return null;
  const html = await res.text();
  const head = html.match(/class="explain-Word"[\s\S]{0,200}?<span class="word">([\s\S]*?)<\/span>/);
  if (!head) return null;
  const headWord = decodeHtml(head[1]).trim();
  if (!headWord || headWord.toLowerCase() !== word.toLowerCase()) return null;

  const phMatch = html.match(/<span class="Phonitic">\s*\/?([^<]+?)\/?\s*<\/span>/);
  const phonetic = phMatch ? decodeHtml(phMatch[1]).trim() : '';

  let translation = '';
  const fcStart = html.indexOf('id="ExpFCchild"');
  if (fcStart >= 0) {
    const section = html.slice(fcStart, fcStart + 6000);
    const endIdx = section.search(/id="Exp(SYN|SPEC|LJ)/);
    const block = endIdx > 0 ? section.slice(0, endIdx) : section;
    const exps = [...block.matchAll(/<div class="exp">([\s\S]*?)<\/div>/g)].map((m) => m[1]);
    // 欧路把部分汉字替换为图片，出现图片时宁可不采用，避免给出残缺词义
    if (exps.length && !exps.some((e) => /dictimgtoword/.test(e))) {
      translation = exps.map((e) => plainLine(e)).filter(Boolean).join('\n').slice(0, 600);
    }
  }

  const examples = [];
  const ljStart = html.indexOf('id="ExpLJchild"');
  if (ljStart >= 0) {
    const lj = html.slice(ljStart, ljStart + 12000);
    for (const m of lj.matchAll(/<div class="lj_item"[\s\S]*?<p class="line">([\s\S]*?)<\/p>(?:[\s\S]*?<p class="exp">([\s\S]*?)<\/p>)?/g)) {
      const en = plainLine(m[1]);
      const rawZh = m[2] || '';
      const zh = /dictimgtoword/.test(rawZh) ? '' : plainLine(rawZh);
      if (!en) continue;
      examples.push({ en, zh });
      if (examples.length >= 3) break;
    }
  }

  if (!phonetic && !translation && !examples.length) return null;
  return {
    name: '欧路词典',
    url: `https://dict.eudic.net/dicts/en/${encodeURIComponent(word)}`,
    phonetic,
    translation,
    examples,
  };
}

// ---------------------------------------------------------------- 海词词典
async function fromDictCn(word) {
  const res = await fetchTimed(
    `https://dict.cn/${encodeURIComponent(word)}`,
    { headers: { 'User-Agent': UA, 'Accept-Language': 'zh-CN,zh;q=0.9' } },
    5500
  );
  if (!res.ok) return null;
  const html = await res.text();
  const ul = html.match(/<ul class="dict-basic-ul">([\s\S]*?)<\/ul>/);
  if (!ul) return null;
  const phM = html.match(/<div class="phonetic">[\s\S]*?<bdo[^>]*>([\s\S]*?)<\/bdo>/i);
  const phonetic = phM ? decodeHtml(phM[1]).replace(/^\[|\]$/g, '').trim() : '';
  const lines = [];
  for (const li of ul[1].matchAll(/<li[^>]*>([\s\S]*?)<\/li>/g)) {
    if (/<script/i.test(li[1])) continue;
    const strongM = li[1].match(/<strong[^>]*>([\s\S]*?)<\/strong>/);
    if (!strongM) continue;
    const posM = li[1].match(/<span[^>]*>([\s\S]*?)<\/span>/);
    const pos = posM ? decodeHtml(posM[1]).trim() : '';
    const mean = decodeHtml(strongM[1]).trim();
    if (mean) lines.push(`${pos} ${mean}`.trim());
  }
  const translation = lines.join('\n').slice(0, 600);
  // 未收录词会被海词当作“灌水用语”等词条，没有音标，必须过滤
  if (!phonetic || !ZH_RE.test(translation)) return null;
  return {
    name: '海词词典',
    url: `https://dict.cn/${encodeURIComponent(word)}`,
    phonetic,
    translation,
  };
}

// ---------------------------------------------------------------- Wiktionary
async function fromDictionaryApi(word) {
  const res = await fetchTimed(
    `https://api.dictionaryapi.dev/api/v2/entries/en/${encodeURIComponent(word)}`,
    { headers: { 'User-Agent': UA, Accept: 'application/json' } },
    5500
  );
  if (!res.ok) return null;
  const data = await res.json().catch(() => null);
  const first = Array.isArray(data) ? data[0] : null;
  if (!first) return null;

  let audio = '';
  for (const p of first.phonetics || []) {
    if (p?.audio && /^https?:/.test(p.audio)) {
      audio = p.audio.startsWith('http://') ? `https://${p.audio.slice(7)}` : p.audio;
      break;
    }
  }
  const definitions = [];
  const examples = [];
  for (const mean of first.meanings || []) {
    const pos = String(mean.partOfSpeech || '');
    for (const d of (mean.definitions || []).slice(0, 3)) {
      if (d?.definition) definitions.push({ pos, text: d.definition, example: d.example || '' });
      if (d?.example) examples.push({ en: d.example, zh: '' });
    }
  }
  const phoneticRaw = first.phonetic || (first.phonetics || []).map((p) => p?.text).find(Boolean) || '';
  const phonetic = String(phoneticRaw).replace(/^\/|\/$/g, '').trim();
  if (!phonetic && !definitions.length) return null;
  return {
    name: 'Wiktionary',
    url: `https://en.wiktionary.org/wiki/${encodeURIComponent(word)}`,
    phonetic,
    translation: '',
    definitions: definitions.slice(0, 6),
    examples: examples.slice(0, 3),
    audio,
  };
}

// ---------------------------------------------------------------- 合并
async function lookupOnline(word, cache) {
  const q = String(word || '').trim().toLowerCase().replace(/[’‘]/g, "'");
  if (!q) return null;
  const key = `online:v2:${q}`;
  if (cache?.get) {
    const hit = cache.get(key, 45 * 24 * 3600 * 1000);
    if (hit) return hit.empty ? null : hit;
  }

  const settled = await Promise.allSettled([
    fromYoudao(q),
    fromYoudaoSuggest(q),
    fromEudic(q),
    fromDictCn(q),
    fromDictionaryApi(q),
  ]);
  const providers = [];
  for (const s of settled) {
    if (s.status === 'fulfilled' && s.value) providers.push(s.value);
  }
  if (!providers.length) {
    // 记下“确实查不到”，短时间内避免每次点词都等一轮网络请求
    if (cache?.set) cache.set(key, { empty: true });
    return null;
  }

  const contentProviders = providers.filter(
    (p) => p.translation || p.phonetic || p.definitions?.length || p.examples?.length
  );
  const pickZh = contentProviders.find((p) => p.translation && ZH_RE.test(p.translation)) || null;
  const pickPhonetic = contentProviders.find((p) => p.phonetic) || null;

  const definitions = [];
  const seenDefs = new Set();
  for (const p of providers) {
    for (const d of p.definitions || []) {
      if (!d?.text) continue;
      const k = `${d.pos}|${d.text}`;
      if (seenDefs.has(k)) continue;
      seenDefs.add(k);
      definitions.push(d);
      if (definitions.length >= 8) break;
    }
    if (definitions.length >= 8) break;
  }

  const examples = [];
  const seenEx = new Set();
  for (const p of providers) {
    for (const e of p.examples || []) {
      if (!e?.en) continue;
      const k = e.en.toLowerCase();
      if (seenEx.has(k)) continue;
      seenEx.add(k);
      examples.push(e);
      if (examples.length >= 3) break;
    }
    if (examples.length >= 3) break;
  }

  const suggestions = [];
  for (const p of providers) {
    for (const s of p.suggestions || []) {
      if (s && s.toLowerCase() !== q && !suggestions.includes(s)) suggestions.push(s);
    }
  }

  const out = {
    translation: pickZh?.translation || '',
    phonetic: pickPhonetic?.phonetic || '',
    phones: pickPhonetic?.phones || { us: '', uk: '' },
    definitions,
    examples,
    forms: providers.map((p) => p.forms).find(Boolean) || '',
    audio: providers.map((p) => p.audio).find(Boolean) || '',
    suggestions: suggestions.slice(0, 4),
    zhSource: pickZh?.name || '',
    sources: contentProviders.map((p) => ({ name: p.name, url: p.url })),
  };
  if (cache?.set) cache.set(key, out);
  return out;
}

module.exports = { lookupOnline };
