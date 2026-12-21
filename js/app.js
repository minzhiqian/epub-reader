/* EPUB Reader - 前端交互逻辑
 * 依赖：vendor/epub.min.js（epub.js 0.3.93）
 */
(function () {
  'use strict';

  const $ = (s) => document.querySelector(s);
  const DEFAULT_SETTINGS = {
    fontSize: 19,
    lineHeight: 1.95,
    pageWidth: 720,
    twoPage: false,
    theme: 'paper',
    showGloss: true,
    onlineDict: true,
    voiceRate: 0.9,
    accent: 'us',
    readAutoPage: false,
    translateProvider: 'local',
    libreUrl: 'http://127.0.0.1:5000',
    translateEmail: '',
    transFontSize: 15,
    transCardsCollapsed: false,
    rightWidth: 0,
    paraTransMode: 'fold',
    leftCollapsed: false,
    rightCollapsed: false,
    shelfView: 'grid',
  };

  const TAG_NAMES = {
    zk: '中考', gk: '高考', cet4: '四级', cet6: '六级',
    ky: '考研', ielts: '雅思', toefl: '托福', GRE: 'GRE',
  };
  // 朗读语速范围（与设置面板滑块、控制条下拉框保持一致）
  const READ_RATE_MIN = 0.5;
  const READ_RATE_MAX = 2;
  const READ_RATE_DEFAULT = 0.9;
  function normalizeVoiceRate(value) {
    const n = Number(value);
    if (!Number.isFinite(n)) return READ_RATE_DEFAULT;
    return Math.round(Math.min(READ_RATE_MAX, Math.max(READ_RATE_MIN, n)) * 10) / 10;
  }

  // 记忆曲线：10分钟 → 1小时 → 1天 → 2天 → 4天 → 7天 → 15天 → 30天 → 60天
  const REVIEW_INTERVALS = [
    10 * 60 * 1000,
    60 * 60 * 1000,
    24 * 60 * 60 * 1000,
    2 * 24 * 60 * 60 * 1000,
    4 * 24 * 60 * 60 * 1000,
    7 * 24 * 60 * 60 * 1000,
    15 * 24 * 60 * 60 * 1000,
    30 * 24 * 60 * 60 * 1000,
    60 * 24 * 60 * 60 * 1000,
  ];
  const MASTER_STAGE = 7; // 达到 30 天间隔视为已掌握
  const RATINGS = {
    again: { label: '不认识', sub: '10 分钟后' },
    hard: { label: '模糊', sub: '缩短间隔' },
    good: { label: '认识', sub: '按曲线推进' },
    easy: { label: '简单', sub: '拉长间隔' },
  };

  const state = {
    vocab: {},
    translations: {},
    settings: { ...DEFAULT_SETTINGS },
    books: [],
    book: null,
    rendition: null,
    toc: [],
    tocTree: [],
    tocFlat: [],
    tocCollapsed: new Set(),
    activeTocKey: '',
    _tocBuiltFrom: null,
    currentBookId: '',
    currentCfi: '',
    currentHref: '',
    currentChapterKey: '',
    shelfOpen: false,
    selectionText: '',
    selectionPos: null,
    popoverWord: '',
    dictCount: 0,
    review: null,
    selected: new Set(),
    boundDocs: new WeakSet(),
    annotatedDocs: new WeakSet(),
    activeDoc: null,
    activeIframe: null,
    sideDict: null,
    popoverState: null,
    selectionToken: 0,
    analysisToken: 0,
    ignoreClickUntil: 0,
    phraseHandledAt: 0,
    pressInfo: null,
    paraView: null,
    paraToken: 0,
    paraEntries: [],
    paraEntriesByBook: {},
    bookmarks: [],
    activeTransCardKey: '',
    transOpenChapters: new Set(),
    transSelected: new Set(),
    rightTab: 'dict',
    tocPinKey: '',
    tocPinUntil: 0,
  };

  let saveTimer = null;
  let progressTimer = null;
  let selectionTimer = null;
  let toastTimer = null;
  let vocabVersion = 1;
  let scrollRaf = 0;
  let relocateTimer = 0;
  let wheelLockUntil = 0;
  let wheelAcc = 0;
  let wheelResetTimer = 0;
  // 章节导航状态：翻到章节边界后进入下一章/上一章、拖动底部章节条
  let chapterNavLockUntil = 0;
  let chapterNavPending = false;
  let chapterBoundaryAcc = 0;
  let chapterBoundaryTimer = 0;
  let navDrag = null;
  let navBuiltFor = '';
  let navLastIdx = -1;
  let popoverSeq = 0;
  let transEditKey = '';
  let coverBackfillRunning = false;
  let pendingAnchor = null;
  let anchorTries = 0;
  // 纵向连续滚动读位：记录最近一次 epub.js 上报的位置
  let lastLocation = null;
  const wordCache = new Map();
  const trPending = new Map();
  let tocJumpToken = 0;
  let speakToken = 0;
  let shownVocabKeys = [];
  let audioPlayer = null;
  // 点词联动高亮：原文单词 <-> 当前段落译文中对应词
  let wordLinkSeq = 0;
  let wordLinkActive = null;
  let sourceHlSpans = [];
  let sourceHlBlocks = [];
  const alignCache = new Map();
  const alignPending = new Map();
  // 连续朗读状态：仅使用浏览器内置 speechSynthesis，不引入语音模型或音频文件
  const readAloud = {
    token: 0,
    active: false,
    paused: false,
    resumeAfterPause: false,
    kind: '',
    chapterKey: '',
    items: [],
    paras: [],
    idx: 0,
    utter: null,
    paraBlock: null,
    transKey: '',
    transEntries: [],
    seeking: false,
  };
  const READ_HIGHLIGHT_NAME = 'epub-read-aloud';
  let readFocusBlock = null;
  // 空闲时拖动朗读进度条（仅滚动定位，不启动朗读）
  let idleReadSeeking = false;
  // 拖动设置里的语速滑块时合并多次调整，稍后再重启当前句
  let readRateRestartTimer = 0;
  // 最近一次在正文里指定的朗读起点：鼠标点击的光标位置，或划选文字的起点
  let readAnchor = null;

  // ---------------------------------------------------------------- utils
  function el(tag, cls, text) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }

  function cleanWord(raw) {
    return String(raw || '')
      .trim()
      .replace(/[’‘]/g, "'")
      .replace(/[‐‑‒–—]/g, '-')
      .replace(/\s+/g, ' ')
      .replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '')
      .replace(/[\d_]/g, '')
      .slice(0, 120);
  }

  function wordKey(raw) {
    return cleanWord(raw).toLowerCase();
  }

  function isPhraseKey(key) {
    return /\s/.test(String(key || ''));
  }

  function hashText(text) {
    const s = String(text || '');
    let h = 5381;
    for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0;
    return `${(h >>> 0).toString(36)}_${s.length}`;
  }

  // 从划选文本中提取用于精析的重点词（去重、去停用词）
  const EN_STOPWORDS = new Set(('a an the and or but if then than so as of to in on at by for from with without into onto about over under again further once here there when where why how all any both each few more most other some such no nor not only own same too very can will just should now is are was were be been being am do does did doing have has had having i you he she it we they me him her them my your his its our their this that these those what which who whom whose').split(' '));

  // 行间注释只取最核心的 1-2 个义项，避免注释过长撑乱排版
  function shortGloss(entry) {
    const src = normalizeMeaning(entry?.translation || entry?.definition || '');
    if (!src) return '';
    const firstLine = (src.split('\n').find((x) => x.trim()) || '').trim();
    let text = firstLine
      .replace(/^[a-z]+\.\s*/i, '')
      .replace(/[（(][^）)]*[）)]/g, '')
      .replace(/[[【][^\]】]*[\]】]/g, '')
      .trim();
    text = text.split(/[;；]/)[0].trim();
    const senses = text.split(/[,，、]/).map((s) => s.trim()).filter(Boolean).slice(0, 2);
    text = senses.join('、') || text;
    return text.length > 9 ? `${text.slice(0, 9)}…` : text;
  }

  function normalizeMeaning(text) {
    return String(text || '')
      .replace(/\\n/g, '\n')
      .replace(/\s*\n\s*/g, '\n')
      .replace(/\s*\/\s*/g, ' / ')
      .trim();
  }

  function toast(msg) {
    const t = $('#toast');
    t.textContent = msg;
    t.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { t.hidden = true; }, 2200);
  }

  async function api(url, options) {
    const res = await fetch(url, options);
    let body;
    try { body = await res.json(); } catch (_) { body = {}; }
    if (!res.ok) throw new Error(body.error || `HTTP ${res.status}`);
    return body;
  }

  function saveState() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      api('/api/state', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          vocabulary: state.vocab,
          translations: state.translations,
          paraEntriesByBook: state.paraEntriesByBook || {},
          settings: state.settings,
          bookmarks: state.bookmarks,
          lastBookId: state.currentBookId,
        }),
      }).catch((e) => console.warn('保存状态失败', e));
    }, 350);
  }

  function pickEnglishVoice(accent) {
    try {
      const voices = window.speechSynthesis?.getVoices?.() || [];
      const want = accent === 'uk' ? 'en-gb' : 'en-us';
      const english = voices.filter((v) => /^en([-_]|$)/i.test(String(v.lang || '')));
      const score = (v) => {
        const lang = String(v.lang || '').toLowerCase().replace('_', '-');
        const name = String(v.name || '');
        let s = 0;
        if (lang === want) s += 12;
        else if (lang.startsWith(want.slice(0, 2))) s += 4;
        if (/natural|neural|online|premium/i.test(name)) s += 6;
        if (/google|aria|jenny|guy|samantha|daniel|serena|zira|david|mark|allison|ava|tom/i.test(name)) s += 3;
        if (/chinese|中文|普通话|xiaoxiao|xiaoyi|yunxi|huihui|kangkang/i.test(name)) s -= 30;
        return s;
      };
      return english.sort((a, b) => score(b) - score(a))[0] || null;
    } catch (_) {
      return null;
    }
  }

  // 中文朗读语音：优先普通话本地语音
  function pickChineseVoice() {
    try {
      const voices = window.speechSynthesis?.getVoices?.() || [];
      const zh = voices.filter((v) => /^zh([-_]|$)/i.test(String(v.lang || '')));
      const score = (v) => {
        const lang = String(v.lang || '').toLowerCase().replace('_', '-');
        const name = String(v.name || '');
        let s = 0;
        if (lang === 'zh-cn' || lang === 'zh-hans-cn' || lang === 'cmn-hans-cn') s += 12;
        else if (lang.startsWith('zh') || lang.startsWith('cmn')) s += 5;
        if (/xiaoxiao|xiaoyi|yunxi|huihui|yaoyao|tingting|meijia|sinji/i.test(name)) s += 6;
        if (/natural|neural|online|premium/i.test(name)) s += 4;
        if (v.localService) s += 3;
        if (/kangkang|lili|yating/i.test(name)) s += 1;
        return s;
      };
      return zh.sort((a, b) => score(b) - score(a))[0] || null;
    } catch (_) {
      return null;
    }
  }

  // 通用朗读（句子/译文），单词请优先用 speakWord 的真人发音
  // opts.queue=true：不打断正在进行的连续朗读，把这段语音排到当前句之后（用于朗读中查词兜底）
  function speakText(text, lang = 'en-US', opts = {}) {
    const value = String(text || '').trim();
    if (!value) return false;
    const queue = !!opts.queue;
    if (!queue && readAloud.active) stopReadAloud();
    try {
      if (!('speechSynthesis' in window)) return false;
      const synth = window.speechSynthesis;
      const isZh = /^zh/i.test(lang);
      const accent = state.settings.accent === 'uk' ? 'uk' : 'us';
      const targetLang = isZh ? 'zh-CN' : (accent === 'uk' ? 'en-GB' : 'en-US');
      const utter = new SpeechSynthesisUtterance(value.slice(0, 400));
      utter.lang = targetLang;
      utter.rate = normalizeVoiceRate(state.settings.voiceRate);
      utter.pitch = 1;
      const chosen = isZh
        ? ((synth.getVoices() || []).find((v) => /^zh/i.test(String(v.lang || ''))) || null)
        : pickEnglishVoice(accent);
      if (chosen) utter.voice = chosen;
      if (!queue) synth.cancel();
      synth.speak(utter);
      return true;
    } catch (_) {
      return false;
    }
  }

  // 只停止单词发音的音频播放器，不影响连续朗读
  function stopWordAudio() {
    try {
      if (audioPlayer) {
        audioPlayer.onerror = null;
        audioPlayer.onloadeddata = null;
        audioPlayer.pause();
        audioPlayer.currentTime = 0;
      }
    } catch (_) { /* ignore */ }
  }

  function stopSpeaking() {
    if (readAloud.active) stopReadAloud();
    stopWordAudio();
  }

  // 单词发音：优先播放有道的真人音频（服务端代理并本地缓存），失败时回退系统英文语音。
  // 连续朗读进行中点击单词/双击加词时，只播放单词音频，不停止也不取消正在朗读的内容。
  function speakWord(rawWord) {
    const word = wordKey(rawWord);
    if (!word) return;
    const token = ++speakToken;
    const accent = state.settings.accent === 'uk' ? 'uk' : 'us';
    stopWordAudio();
    const audio = new Audio();
    audio.preload = 'auto';
    audio.src = `/api/audio?word=${encodeURIComponent(word)}&accent=${accent}`;
    audioPlayer = audio;
    let settled = false;
    const fallback = () => {
      if (settled || token !== speakToken) return;
      settled = true;
      const lang = accent === 'uk' ? 'en-GB' : 'en-US';
      if (readAloud.active) {
        // 朗读中：不取消、不停止当前朗读；未暂停时把单词排到当前句后补读
        if (!readAloud.paused) speakText(word, lang, { queue: true });
        return;
      }
      speakText(word, lang);
    };
    audio.onerror = fallback;
    audio.onloadeddata = () => { settled = true; };
    try {
      const p = audio.play();
      if (p && typeof p.catch === 'function') p.catch(fallback);
    } catch (_) {
      fallback();
    }
  }

  // 兼容旧调用：英文文本用系统语音（不用于单词）
  function speak(text, lang = 'en-US') {
    if (/^zh/i.test(lang)) return speakText(text, lang);
    const value = String(text || '').trim();
    if (/^[A-Za-z][A-Za-z'’\-]*$/.test(value)) return speakWord(value);
    return speakText(value, lang);
  }

  // ---------------------------------------------------------------- 连续朗读（浏览器内置语音）
  // 不打包任何语音模型/音频文件：使用 Edge / Chrome 自带的 speechSynthesis 语音，
  // 按句排队朗读，配合 CSS Custom Highlight API 高亮当前句并跟随滚动。

  function readKindName(kind) {
    return kind === 'chapter' ? '本章' : kind === 'trans' ? '译文' : '本段';
  }

  function readingPaneBounds() {
    const c = getContainer();
    if (c) {
      const r = c.getBoundingClientRect();
      if (r.width > 0 && r.height > 0) return r;
    }
    return $('#reading-pane')?.getBoundingClientRect() || null;
  }

  // 把文本节点映射为「规范化文本 + 原始节点/偏移」，
  // 用于切分句子后精确创建 Range，高亮而不改动正文 DOM。
  function buildSpeechMappedText(root) {
    const out = { text: '', map: [] };
    if (!root) return out;
    const doc = root.ownerDocument || root;
    let walker;
    try {
      walker = doc.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
        acceptNode(node) {
          if (!node.nodeValue) return NodeFilter.FILTER_REJECT;
          const parent = node.parentElement;
          if (!parent) return NodeFilter.FILTER_REJECT;
          if (parent.closest('.epub-gloss, .epub-para-trans, .epub-para-btn, .epub-para-play, script, style, noscript, button, rt, sup')) {
            return NodeFilter.FILTER_REJECT;
          }
          return NodeFilter.FILTER_ACCEPT;
        },
      });
    } catch (_) {
      return out;
    }
    let lastSpace = true;
    const append = (ch, node, offset) => {
      if (/\s/.test(ch)) {
        if (lastSpace) return;
        out.text += ' ';
        out.map.push({ node, offset });
        lastSpace = true;
        return;
      }
      out.text += ch;
      out.map.push({ node, offset });
      lastSpace = false;
    };
    while (walker.nextNode()) {
      const node = walker.currentNode;
      const raw = node.nodeValue || '';
      for (let i = 0; i < raw.length; i += 1) append(raw[i], node, i);
    }
    while (out.text.endsWith(' ') && out.map.length) {
      out.text = out.text.slice(0, -1);
      out.map.pop();
    }
    return out;
  }

  function trimSpeechRange(text, start, end) {
    let s = start;
    let e = end;
    while (s < e && /\s/.test(text[s])) s += 1;
    while (e > s && /\s/.test(text[e - 1])) e -= 1;
    return s < e ? { start: s, end: e, text: text.slice(s, e) } : null;
  }

  function splitLongSpeechChunk(text, start, end, maxLen, zh) {
    const out = [];
    let pos = start;
    let guard = 0;
    while (pos < end && guard < 200) {
      guard += 1;
      const first = trimSpeechRange(text, pos, end);
      if (!first) break;
      pos = first.start;
      if (end - pos <= maxLen) {
        const tail = trimSpeechRange(text, pos, end);
        if (tail) out.push(tail);
        break;
      }
      const limit = Math.min(end, pos + maxLen);
      const minCut = pos + Math.max(1, Math.floor(maxLen * 0.45));
      let cut = -1;
      for (let i = limit - 1; i >= minCut; i -= 1) {
        const ch = text[i];
        if (zh) {
          if ('，、；：,;:'.includes(ch)) { cut = i + 1; break; }
        } else if (/[,;:—–\-]/.test(ch) || /\s/.test(ch)) {
          cut = i + 1;
          break;
        }
      }
      if (cut <= pos) cut = limit;
      const piece = trimSpeechRange(text, pos, cut);
      if (piece) out.push(piece);
      pos = Math.max(cut, pos + 1);
    }
    return out;
  }

  function splitSpeechChunks(text, lang) {
    const value = String(text || '');
    if (!value) return [];
    const zh = /^zh/i.test(lang || '');
    const segs = [];
    let usedSegmenter = false;
    try {
      if (!zh && typeof Intl !== 'undefined' && Intl.Segmenter) {
        const segmenter = new Intl.Segmenter('en', { granularity: 'sentence' });
        for (const s of segmenter.segment(value)) {
          if (!s || !s.segment) continue;
          const r = trimSpeechRange(value, s.index, s.index + s.segment.length);
          if (r) segs.push(r);
        }
        usedSegmenter = segs.length > 0;
      }
    } catch (_) { /* ignore */ }
    if (!usedSegmenter) {
      const re = zh
        ? /[^。！？；!?;…]+[。！？；!?;…]*[”’」』）)\]]*/g
        : /[^.!?…]+[.!?…]*|[.!?…]+/g;
      let m;
      while ((m = re.exec(value)) !== null) {
        if (!m[0]) { re.lastIndex += 1; continue; }
        const r = trimSpeechRange(value, m.index, m.index + m[0].length);
        if (r) segs.push(r);
      }
      if (!segs.length) {
        const r = trimSpeechRange(value, 0, value.length);
        if (r) segs.push(r);
      }
    }
    const maxLen = zh ? 110 : 240;
    const chunks = [];
    segs.forEach((s) => {
      if (s.end - s.start <= maxLen) chunks.push(s);
      else splitLongSpeechChunk(value, s.start, s.end, maxLen, zh).forEach((c) => chunks.push(c));
    });
    return chunks;
  }

  function speechItemsFromRoot(root, opts = {}) {
    const lang = opts.lang || 'en-US';
    const mapped = buildSpeechMappedText(root);
    if (!mapped.text) return [];
    const chunks = splitSpeechChunks(mapped.text, lang);
    const items = [];
    chunks.forEach((c) => {
      const a = mapped.map[c.start];
      const b = mapped.map[c.end - 1];
      if (!a || !b) return;
      items.push({
        kind: opts.kind || 'en',
        lang,
        doc: opts.doc || root.ownerDocument,
        block: opts.block || null,
        row: opts.row || null,
        entryKey: opts.entryKey || '',
        charStart: c.start,
        charEnd: c.end,
        text: c.text,
        startNode: a.node,
        startOffset: a.offset,
        endNode: b.node,
        endOffset: b.offset + 1,
      });
    });
    return items;
  }

  // 连续朗读整章时收集标题、段落、列表、引用等最内层文本块
  function chapterReadBlocks(doc) {
    if (!doc || !doc.body) return [];
    const sel = 'h1, h2, h3, h4, h5, h6, p, li, blockquote, dd, dt, figcaption, td, th, pre, div';
    let nodes = [];
    try { nodes = Array.from(doc.body.querySelectorAll(sel)); } catch (_) { return []; }
    return nodes.filter((node) => {
      if (!node || !node.isConnected) return false;
      try {
        if (node.closest('.epub-para-trans, script, style, noscript, nav, button, rt, sup, #epub-reader-style')) return false;
        if (node.querySelector(sel)) return false;
        const style = doc.defaultView?.getComputedStyle?.(node);
        if (style && (style.display === 'none' || style.visibility === 'hidden')) return false;
        if (!node.getClientRects().length) return false;
        const text = plainTextOf(node);
        return /[\p{L}\p{N}]/u.test(text);
      } catch (_) {
        return false;
      }
    });
  }

  function currentReadDoc() {
    const href = state.currentHref || lastLocation?.start?.href || '';
    if (href) {
      try {
        const view = findViewForHref(href);
        const doc = view?.contents?.document || view?.document;
        if (doc && doc.body) return doc;
      } catch (_) { /* ignore */ }
    }
    return getDoc();
  }

  function isBlockInReadingPane(block, cr) {
    if (!block || !block.isConnected || !cr) return false;
    const r = viewportRectOf(block);
    if (!r || r.width <= 0 || r.height <= 0) return false;
    return r.bottom > cr.top + 4 && r.top < cr.bottom - 4 && r.right > cr.left + 4 && r.left < cr.right - 4;
  }

  function currentReadingBlock(doc) {
    const d = doc || currentReadDoc();
    if (!d || !d.body) return null;
    const cr = readingPaneBounds();
    if (!cr || cr.width <= 0 || cr.height <= 0) return null;
    if (readFocusBlock && readFocusBlock.isConnected && readFocusBlock.ownerDocument === d && isBlockInReadingPane(readFocusBlock, cr)) {
      return readFocusBlock;
    }
    const blocks = paraBlocks(d);
    if (!blocks.length) return null;
    const cy = cr.top + cr.height / 2;
    const twoPage = !!state.settings.twoPage && isPaginated();
    const cx = twoPage ? cr.left + cr.width * 0.25 : cr.left + cr.width / 2;
    let best = null;
    let bestScore = Infinity;
    blocks.forEach((b) => {
      const r = viewportRectOf(b);
      if (!r || r.width <= 0 || r.height <= 0) return;
      if (r.bottom <= cr.top + 4 || r.top >= cr.bottom - 4) return;
      if (r.right <= cr.left + 4 || r.left >= cr.right - 4) return;
      const contains = cy >= r.top && cy <= r.bottom;
      let score = Math.abs((r.top + r.bottom) / 2 - cy);
      if (contains) score -= 10000;
      if (cx < r.left - 8 || cx > r.right + 8) score += 300;
      if (score < bestScore) {
        bestScore = score;
        best = b;
      }
    });
    return best || blocks[0] || null;
  }

  // 当前段没有译文时，寻找当前视口内最近的有译文段落
  function findVisibleTranslatedEntry(doc) {
    const d = doc || currentReadDoc();
    const cr = readingPaneBounds();
    if (!cr) return null;
    const cy = cr.top + cr.height / 2;
    const cx = cr.left + cr.width / 2;
    let best = null;
    let bestScore = Infinity;
    (state.paraEntries || []).forEach((entry) => {
      if (!entry || entry.status !== 'done' || !entry.result?.text) return;
      const block = findParaBlockByKey(entry.key);
      if (!block || !block.isConnected || (d && block.ownerDocument !== d)) return;
      const r = viewportRectOf(block);
      if (!r || r.width <= 0 || r.height <= 0) return;
      if (r.bottom <= cr.top + 4 || r.top >= cr.bottom - 4) return;
      if (r.right <= cr.left + 4 || r.left >= cr.right - 4) return;
      let score = Math.abs((r.top + r.bottom) / 2 - cy) + Math.abs((r.left + r.right) / 2 - cx) * 0.05;
      if (cy >= r.top && cy <= r.bottom) score -= 1000;
      if (score < bestScore) {
        bestScore = score;
        best = { entry, block };
      }
    });
    return best;
  }

  // 整章朗读计划：从本章开头收集全部可读段落及其句子，供进度条/上一段/下一段跳转
  function speechPlanForChapter() {
    const doc = currentReadDoc();
    if (!doc || !doc.body) return { items: [], paras: [] };
    const blocks = chapterReadBlocks(doc);
    const items = [];
    const paras = [];
    blocks.forEach((block) => {
      const start = items.length;
      speechItemsFromRoot(block, { lang: 'en-US', kind: 'en', doc, block }).forEach((it) => items.push(it));
      const end = items.length;
      if (end > start) paras.push({ block, start, end });
    });
    return { items, paras };
  }

  // 判断段落是否已经位于当前阅读位置之前（已翻过的页面/已滚过的上方）
  function isBlockBeforeReadingPosition(block, cr) {
    if (!block || !block.isConnected || !cr) return false;
    const r = viewportRectOf(block);
    if (!r || (!r.width && !r.height)) return true;
    return isPaginated() ? r.right <= cr.left + 8 : r.bottom <= cr.top + 8;
  }

  // 当前视口 / 当前页中第一个尚未翻过的可读段落，作为「从此处读」/首次朗读的起点与空闲进度位置
  function visibleChapterParaIndex(paras) {
    if (!paras || !paras.length) return 0;
    const cr = readingPaneBounds();
    if (!cr) return 0;
    let lastBefore = -1;
    for (let i = 0; i < paras.length; i += 1) {
      const block = paras[i]?.block;
      if (!block || !block.isConnected) continue;
      const r = viewportRectOf(block);
      if (!r || (!r.width && !r.height)) continue;
      if (isBlockBeforeReadingPosition(block, cr)) {
        lastBefore = i;
        continue;
      }
      return i;
    }
    return lastBefore >= 0 ? lastBefore : 0;
  }

  // ---------------------------------------------------------------- 朗读起点：光标 / 划选
  // 记录最近一次在正文里点击（光标位置）或划选的起点，「从此处读」/「朗读本章」优先从该位置所在句开始，
  // 而不是总是回到当前视口第一段。没有指定过位置时才回退到视口顶部第一段。
  const READ_ANCHOR_SKIP = '.epub-gloss, .epub-para-trans, .epub-para-btn, .epub-para-play, script, style, noscript, button, rt, sup';
  const READ_BLOCK_SEL = 'h1, h2, h3, h4, h5, h6, p, li, blockquote, dd, dt, figcaption, td, th, pre, div';

  function readBlockClosest(node) {
    const el = node?.nodeType === 1 ? node : node?.parentElement;
    if (!el) return null;
    try { return el.closest(READ_BLOCK_SEL) || null; } catch (_) { return null; }
  }

  function isReadableTextPoint(node) {
    if (!node || node.nodeType !== 3) return false;
    const parent = node.parentElement;
    if (!parent || !node.isConnected) return false;
    if (!/\S/.test(node.nodeValue || '')) return false;
    try {
      if (parent.closest(READ_ANCHOR_SKIP)) return false;
    } catch (_) { return false; }
    const block = readBlockClosest(node);
    if (!block) return false;
    try { return /[A-Za-z]{2,}/.test(block.textContent || ''); } catch (_) { return false; }
  }

  function resolveReadPoint(container, offset) {
    if (!container) return null;
    if (container.nodeType === 3) {
      if (!isReadableTextPoint(container)) return null;
      const block = readBlockClosest(container);
      if (!block) return null;
      return {
        node: container,
        offset: Math.max(0, Math.min(Number(offset) || 0, (container.nodeValue || '').length)),
        block,
      };
    }
    if (container.nodeType !== 1 && container.nodeType !== 11) return null;
    let children = [];
    try { children = Array.from(container.childNodes || []); } catch (_) { return null; }
    const walk = (nodes, reverse = false) => {
      if (reverse) {
        for (let i = nodes.length - 1; i >= 0; i -= 1) {
          const child = nodes[i];
          if (child.nodeType === 3) {
            if (isReadableTextPoint(child)) {
              const block = readBlockClosest(child);
              if (block) return { node: child, offset: (child.nodeValue || '').length, block };
            }
          } else if (child.nodeType === 1) {
            const r = walk(Array.from(child.childNodes || []), true);
            if (r) return r;
          }
        }
        return null;
      }
      for (const child of nodes) {
        if (child.nodeType === 3) {
          if (isReadableTextPoint(child)) {
            const block = readBlockClosest(child);
            if (block) return { node: child, offset: 0, block };
          }
        } else if (child.nodeType === 1) {
          const r = walk(Array.from(child.childNodes || []), false);
          if (r) return r;
        }
      }
      return null;
    };
    const startAt = Math.max(0, Math.min(Number(offset) || 0, children.length));
    for (let i = startAt; i < children.length; i += 1) {
      const child = children[i];
      if (child.nodeType === 3) {
        if (isReadableTextPoint(child)) {
          const block = readBlockClosest(child);
          if (block) return { node: child, offset: 0, block };
        }
      } else if (child.nodeType === 1) {
        const r = walk(Array.from(child.childNodes || []), false);
        if (r) return r;
      }
    }
    // 边界落在元素末尾（例如段末）：向前找最后一个可朗读文本
    for (let i = startAt - 1; i >= 0; i -= 1) {
      const child = children[i];
      if (child.nodeType === 3) {
        if (isReadableTextPoint(child)) {
          const block = readBlockClosest(child);
          if (block) return { node: child, offset: (child.nodeValue || '').length, block };
        }
      } else if (child.nodeType === 1) {
        const r = walk(Array.from(child.childNodes || []), true);
        if (r) return r;
      }
    }
    return null;
  }

  function updateReadStartButtonUI() {
    const hereBtn = $('#read-btn-here');
    if (!hereBtn) return;
    let source = 'viewport';
    try {
      const doc = currentReadDoc();
      if (doc) {
        const sel = doc.defaultView?.getSelection?.();
        if (sel && !sel.isCollapsed && String(sel.toString() || '').trim()) {
          source = 'selection';
        } else if (readAnchor && readAnchor.doc === doc && (readAnchor.block?.isConnected || readAnchor.node?.isConnected)) {
          source = readAnchor.kind === 'selection' ? 'selection' : 'caret';
        }
      }
    } catch (_) { /* ignore */ }
    hereBtn.textContent = source === 'selection' ? '从选中处读' : source === 'caret' ? '从光标处读' : '从此处读';
    hereBtn.title = source === 'selection'
      ? '从选中的文字开始，继续往后朗读本章'
      : source === 'caret'
        ? '从光标所在的位置开始，继续往后朗读本章'
        : '从当前视口第一段开始朗读本章';
  }

  function setReadAnchor(doc, point, kind) {
    if (!doc || !point || !point.node || !point.node.isConnected) return;
    const block = point.block || readBlockClosest(point.node);
    if (!block || !block.isConnected) return;
    // 用「段落 + 归一化文本字符下标」记录位置：点击单词后原文会包一层高亮 span，
    // 原文本节点可能被替换断开，但段落和字符位置仍然有效。
    let charIndex = null;
    let snippet = '';
    try {
      const mapped = buildSpeechMappedText(block);
      charIndex = speechCharIndexForPoint(mapped, point.node, point.offset);
      if (charIndex != null) snippet = mapped.text.slice(Math.max(0, charIndex), charIndex + 32);
    } catch (_) { /* ignore */ }
    const prev = readAnchor;
    if (prev && prev.doc === doc && prev.block === block && prev.charIndex === charIndex && prev.kind === kind && prev.snippet === snippet) return;
    readAnchor = {
      doc,
      node: point.node,
      offset: point.offset,
      block,
      charIndex,
      snippet,
      kind,
      at: Date.now(),
    };
    updateReadStartButtonUI();
  }

  function clearReadAnchor() {
    if (!readAnchor) return;
    readAnchor = null;
    updateReadStartButtonUI();
  }

  // 鼠标点击正文：记录点击处的字符位置（不是整段/视口）
  function rememberReadAnchorFromPoint(doc, ev) {
    if (!doc || !ev) return;
    try {
      const range = caretAt(doc, ev.clientX, ev.clientY);
      if (!range) return;
      const point = resolveReadPoint(range.startContainer, range.startOffset);
      if (point) setReadAnchor(doc, point, 'caret');
    } catch (_) { /* ignore */ }
  }

  // 划选文字：以选区起点作为朗读起点
  function rememberReadAnchorFromLiveSelection(doc) {
    if (!doc) return false;
    try {
      const sel = doc.defaultView?.getSelection?.();
      if (!sel || sel.isCollapsed || !sel.rangeCount) return false;
      const text = String(sel.toString() || '').replace(/\s+/g, ' ').trim();
      if (!text) return false;
      const range = sel.getRangeAt(0);
      const point = resolveReadPoint(range.startContainer, range.startOffset);
      if (!point) return false;
      setReadAnchor(doc, point, 'selection');
      return true;
    } catch (_) {
      return false;
    }
  }

  function currentReadAnchorForDoc(doc) {
    if (!doc) return null;
    // 正文此刻仍有划选时，以划选起点为准（避免点击外部按钮后选区被浏览器清除）
    if (rememberReadAnchorFromLiveSelection(doc)) return readAnchor;
    if (readAnchor && readAnchor.doc === doc && (readAnchor.block?.isConnected || readAnchor.node?.isConnected)) return readAnchor;
    return null;
  }

  // 计算某个光标位置（文本节点 + 字符偏移）在规范化朗读文本中的字符下标
  function speechCharIndexForPoint(mapped, node, offset) {
    const entries = mapped?.map || [];
    if (!entries.length || !node) return null;
    if (node.nodeType !== 3) {
      if (node.nodeType !== 1) return null;
      const off = Math.max(0, Number(offset) || 0);
      const children = node.childNodes || [];
      if (off < children.length) {
        const target = children[off];
        for (let i = 0; i < entries.length; i += 1) {
          const m = entries[i];
          if (m.node === target || (target.nodeType === 1 && target.contains(m.node))) return i;
        }
      }
      if (off >= children.length && entries.length) {
        const last = entries[entries.length - 1];
        if (node.contains(last.node)) return entries.length;
      }
      return null;
    }
    const off = Math.max(0, Number(offset) || 0);
    let lastHit = -1;
    let afterHit = -1;
    for (let i = 0; i < entries.length; i += 1) {
      const m = entries[i];
      if (m.node === node) {
        lastHit = i;
        if (m.offset >= off) return i;
      } else if (lastHit >= 0 && afterHit < 0) {
        afterHit = i;
      }
    }
    if (afterHit >= 0) return afterHit;
    if (lastHit >= 0) return lastHit + 1;
    return null;
  }

  // 把起点落到整章朗读计划的某一项（所在句）
  function readAnchorSpeechIndex(plan, anchor) {
    if (!plan || !anchor) return -1;
    const paras = plan.paras || [];
    const items = plan.items || [];
    if (!paras.length || !items.length) return -1;
    let target = null;
    for (const p of paras) {
      if (!p?.block) continue;
      try {
        if (p.block === anchor.block || p.block.contains(anchor.node)) { target = p; break; }
      } catch (_) { /* ignore */ }
    }
    if (!target && anchor.block) {
      for (const p of paras) {
        if (!p?.block) continue;
        try {
          if (p.block.contains(anchor.block) || anchor.block.contains(p.block)) { target = p; break; }
        } catch (_) { /* ignore */ }
      }
    }
    if (!target) return -1;
    const mapped = buildSpeechMappedText(target.block);
    if (!mapped.text) return -1;
    let charIdx = null;
    if (target.block === anchor.block && Number.isFinite(anchor.charIndex)) {
      charIdx = Math.max(0, Math.min(mapped.text.length, anchor.charIndex));
    }
    if (charIdx == null && anchor.node?.isConnected) {
      charIdx = speechCharIndexForPoint(mapped, anchor.node, anchor.offset);
    }
    if (charIdx == null && anchor.snippet) {
      const at = mapped.text.indexOf(anchor.snippet.slice(0, Math.min(anchor.snippet.length, 24)));
      if (at >= 0) charIdx = at;
    }
    if (charIdx == null) return -1;
    for (let i = target.start; i < target.end; i += 1) {
      const it = items[i];
      if (!it) continue;
      if (charIdx < (Number(it.charEnd) || 0)) return i;
    }
    return Math.max(target.start, target.end - 1);
  }

  function speechItemsForBlock(block) {
    if (!block || !block.isConnected) return [];
    return speechItemsFromRoot(block, { lang: 'en-US', kind: 'en', doc: block.ownerDocument, block });
  }

  // 当前章节中已经完成、可以朗读的译文条目（按原文段落顺序）
  function availableTranslationEntries(doc) {
    const d = doc || currentReadDoc();
    if (!d) return [];
    const out = [];
    paraBlocks(d).forEach((block) => {
      const key = block?.dataset?.paraKey || '';
      if (!key) return;
      const entry = paraEntryOf(key);
      if (!entry || entry.status !== 'done' || !entry.result?.text) return;
      const rowTxt = translatedRowTextEl(key);
      if (!rowTxt) return;
      out.push({ key, block, rowTxt });
    });
    return out;
  }

  // 从当前页面阅读位置往后，第一条尚未读到的译文条目下标；没有则返回 -1
  function translationReadingStartIndex(entries, cr) {
    if (!entries || !entries.length) return -1;
    const bounds = cr || readingPaneBounds();
    if (!bounds) return 0;
    for (let i = 0; i < entries.length; i += 1) {
      const block = entries[i]?.block;
      if (!block || !block.isConnected) continue;
      if (!isBlockBeforeReadingPosition(block, bounds)) return i;
    }
    return -1;
  }

  // 整章译文朗读计划：按原文顺序收集本章所有可用译文段落及其句子
  function speechPlanForTranslations(doc) {
    const d = doc || currentReadDoc();
    if (!d) return { items: [], entries: [] };
    const list = availableTranslationEntries(d);
    const items = [];
    const entries = [];
    list.forEach(({ key, block, rowTxt }) => {
      const start = items.length;
      speechItemsFromRoot(rowTxt, { lang: 'zh-CN', kind: 'trans', doc: document, block, row: rowTxt, entryKey: key })
        .forEach((it) => items.push(it));
      const end = items.length;
      if (end > start) entries.push({ key, block, start, end });
    });
    return { items, entries };
  }

  function prepareTranslationReading(preferredKey = '') {
    const doc = currentReadDoc();
    if (!doc) return { error: '请先打开一本书' };
    const box = document.querySelector('#para-trans-body');
    if (box && !box.querySelector('.para-tr .para-tr-text') && (state.paraEntries || []).length) renderParaTransPane();
    const plan = speechPlanForTranslations(doc);
    if (!plan.entries.length || !plan.items.length) return { error: '无译文可读' };
    let target = -1;
    if (preferredKey) {
      target = plan.entries.findIndex((e) => e.key === preferredKey);
    } else {
      // 点击「朗读译文」：默认从本章当前页面之后的第一条译文开始
      target = translationReadingStartIndex(plan.entries, readingPaneBounds());
    }
    if (target < 0) return { error: '无译文可读' };
    const picked = plan.entries[target];
    const entry = paraEntryOf(picked.key);
    if (!entry) return { error: '无译文可读' };
    if (state.rightTab !== 'trans' || state.settings.rightCollapsed) showTransPanel();
    return {
      items: plan.items,
      entries: plan.entries,
      startIdx: picked.start,
      targetIdx: target,
      entry,
      block: picked.block,
    };
  }

  function translatedRowTextEl(entryKey) {
    if (!entryKey) return null;
    return document.querySelector(`#para-trans-body .para-tr[data-key=${JSON.stringify(entryKey)}] .para-tr-text`);
  }

  // 正文句子：生词注释（annotateDoc）会重建文本节点，朗读计划里记录的旧节点可能已失效。
  // 每次按段落最新文本重新定位该句，保证始终只高亮当前这一句，而不是退化成高亮整段。
  function rangeForBlockSpeechItem(item) {
    const block = item?.block;
    if (!block || !block.isConnected) return null;
    const doc = item.doc && item.doc === block.ownerDocument ? item.doc : block.ownerDocument;
    if (!doc) return null;
    const mapped = buildSpeechMappedText(block);
    if (!mapped.text) return null;
    let start = item.charStart;
    let end = item.charEnd;
    const exact = Number.isFinite(start) && Number.isFinite(end)
      && start >= 0 && end <= mapped.text.length && end > start
      && mapped.text.slice(start, end) === item.text;
    if (!exact) {
      let at = -1;
      const text = String(item.text || '');
      if (text && Number.isFinite(start)) {
        at = mapped.text.indexOf(text, Math.max(0, Math.min(mapped.text.length, start - 8)));
        if (at >= 0 && Math.abs(at - start) > 8) at = -1;
      }
      if (at < 0 && text) at = mapped.text.indexOf(text);
      if (at < 0) return null;
      start = at;
      end = at + text.length;
    }
    const a = mapped.map[start];
    const b = mapped.map[end - 1];
    if (!a || !b) return null;
    try {
      const range = doc.createRange();
      range.setStart(a.node, a.offset);
      range.setEnd(b.node, b.offset + 1);
      return range;
    } catch (_) {
      return null;
    }
  }

  function rangeForSpeechItem(item) {
    if (!item) return null;
    // 译文栏可能在朗读期间因布局或重绘替换文本节点：按字符偏移在最新 DOM 中重新定位
    if (item.kind === 'trans' && item.entryKey) {
      const rowTxt = translatedRowTextEl(item.entryKey);
      if (!rowTxt) return null;
      item.row = rowTxt;
      const mapped = buildSpeechMappedText(rowTxt);
      if (!mapped.text) return null;
      let start = item.charStart;
      let end = item.charEnd;
      if (!(Number.isFinite(start) && Number.isFinite(end) && mapped.text.slice(start, end) === item.text)) {
        const at = mapped.text.indexOf(item.text);
        if (at < 0) return null;
        start = at;
        end = at + item.text.length;
      }
      const a = mapped.map[start];
      const b = mapped.map[end - 1];
      if (!a || !b) return null;
      try {
        const range = document.createRange();
        range.setStart(a.node, a.offset);
        range.setEnd(b.node, b.offset + 1);
        return range;
      } catch (_) {
        return null;
      }
    }
    const dynamicRange = rangeForBlockSpeechItem(item);
    if (dynamicRange) return dynamicRange;
    if (!item.startNode || !item.endNode || !item.doc) return null;
    try {
      if (!item.startNode.isConnected || !item.endNode.isConnected) return null;
      const range = item.doc.createRange();
      const startLen = item.startNode.nodeValue?.length || 0;
      const endLen = item.endNode.nodeValue?.length || 0;
      range.setStart(item.startNode, Math.max(0, Math.min(item.startOffset, startLen)));
      range.setEnd(item.endNode, Math.max(0, Math.min(item.endOffset, endLen)));
      return range;
    } catch (_) {
      return null;
    }
  }

  function clearReadHighlight() {
    try {
      const reg = window.CSS && window.CSS.highlights;
      if (reg && reg.delete) reg.delete(READ_HIGHLIGHT_NAME);
    } catch (_) { /* ignore */ }
    allDocs().forEach((doc) => {
      try {
        const win = doc.defaultView;
        const reg = win && win.CSS && win.CSS.highlights;
        if (reg && reg.delete) reg.delete(READ_HIGHLIGHT_NAME);
      } catch (_) { /* ignore */ }
      try {
        doc.querySelectorAll('.epub-read-fallback').forEach((el) => el.classList.remove('epub-read-fallback'));
      } catch (_) { /* ignore */ }
    });
    document.querySelectorAll('#para-trans-body .para-tr.reading').forEach((el) => el.classList.remove('reading'));
  }

  function paintReadHighlight(item) {
    clearReadHighlight();
    if (!item) return;
    const range = rangeForSpeechItem(item);
    if (item.kind === 'trans') {
      const row = item.row?.closest('.para-tr');
      if (row) row.classList.add('reading');
      if (range) {
        try {
          const reg = window.CSS && window.CSS.highlights;
          if (reg && window.Highlight) {
            reg.set(READ_HIGHLIGHT_NAME, new window.Highlight(range));
            return;
          }
        } catch (_) { /* ignore */ }
      }
      return;
    }
    if (range && item.doc?.defaultView) {
      try {
        const win = item.doc.defaultView;
        const reg = win.CSS && win.CSS.highlights;
        if (reg && win.Highlight) {
          reg.set(READ_HIGHLIGHT_NAME, new win.Highlight(range));
          return;
        }
      } catch (_) { /* ignore */ }
    }
    // 定位不到具体句子时不再退回整段高亮，避免干扰阅读
  }

  // 生词注释 / 段落刷新重建文本节点后，重新绘制当前朗读句（不触发滚动）
  function repaintActiveReadHighlight() {
    if (!readAloud.active) return;
    const item = readAloud.items[readAloud.idx];
    if (!item) return;
    if (item.kind === 'trans' && item.entryKey) {
      const rowTxt = translatedRowTextEl(item.entryKey);
      if (rowTxt) item.row = rowTxt;
    }
    paintReadHighlight(item);
  }

  function scrollReadingContainerBy(dy) {
    const c = getContainer();
    if (!c || isPaginated() || !dy) return false;
    const max = Math.max(0, c.scrollHeight - c.clientHeight);
    const before = c.scrollTop || 0;
    const next = Math.max(0, Math.min(max, before + dy));
    if (Math.abs(next - before) < 1) return false;
    c.scrollTop = next;
    scheduleParaLayout();
    scheduleLocationUpdate();
    return true;
  }

  function revealSpeechItem(item) {
    if (!item) return;
    if (item.kind === 'trans') {
      const row = item.row?.closest('.para-tr');
      if (!row || !item.row) return;
      const body = document.querySelector('#para-trans-body');
      if (!body) return;
      const br = body.getBoundingClientRect();
      if (!br.width || !br.height) return;
      const range = rangeForSpeechItem(item);
      let rr = null;
      try { rr = range ? range.getBoundingClientRect() : item.row.getBoundingClientRect(); } catch (_) { rr = null; }
      if (!rr || !rr.width || !rr.height) return;
      const margin = 18;
      let dy = 0;
      if (rr.top < br.top + margin) dy = rr.top - (br.top + margin);
      else if (rr.bottom > br.bottom - margin) dy = rr.bottom - (br.bottom - margin);
      if (dy && scrollReadingContainerBy(dy)) {
        try { layoutParaTrans(); } catch (_) { /* ignore */ }
      }
      return;
    }
    const doc = item.doc;
    const frame = doc?.defaultView?.frameElement;
    const c = getContainer();
    if (!frame || !frame.isConnected || !c) return;
    const range = rangeForSpeechItem(item);
    let rect = null;
    try { rect = range ? range.getBoundingClientRect() : item.block?.getBoundingClientRect(); } catch (_) { rect = null; }
    if (!rect || (!rect.width && !rect.height)) return;
    const cr = c.getBoundingClientRect();
    const fr = frame.getBoundingClientRect();
    if (isPaginated()) {
      const left = fr.left + rect.left;
      const right = fr.left + rect.right;
      if (left < cr.left + 6 || right > cr.right - 6) {
        const delta = Number(state.rendition?.manager?.layout?.delta) || cr.width || 1;
        const contentX = fr.left - cr.left + (c.scrollLeft || 0) + rect.left - 12;
        const max = Math.max(0, c.scrollWidth - c.clientWidth);
        const pageX = Math.floor(Math.max(0, contentX) / delta) * delta;
        c.scrollLeft = Math.max(0, Math.min(max, pageX));
        scheduleLocationUpdate();
      }
      return;
    }
    const top = fr.top + rect.top;
    const bottom = fr.top + rect.bottom;
    const topMargin = Math.min(70, cr.height * 0.12);
    const bottomMargin = Math.min(130, cr.height * 0.24);
    let dy = 0;
    if (bottom < cr.top + 12 || top > cr.bottom - 12) {
      dy = top - (cr.top + Math.min(90, cr.height * 0.16));
    } else if (bottom > cr.bottom - bottomMargin) {
      dy = bottom - (cr.bottom - bottomMargin);
    } else if (top < cr.top + topMargin) {
      dy = top - (cr.top + topMargin);
    }
    if (dy) scrollReadingContainerBy(dy);
  }

  function markReadItemActive(item) {
    if (!item) return;
    if (item.kind === 'trans' && item.entryKey) {
      if (readAloud.transKey !== item.entryKey) readAloud.transKey = item.entryKey;
      // 连续朗读译文时，读到被折叠的段落先展开再高亮/跟随
      const entry = paraEntryOf(item.entryKey);
      if (entry && entry.collapsed) {
        entry.collapsed = false;
        persistParaEntries();
        renderParaTransPane();
      }
      const rowTxt = translatedRowTextEl(item.entryKey);
      if (rowTxt) item.row = rowTxt;
    }
    paintReadHighlight(item);
    if (state.settings.readAutoPage) revealSpeechItem(item);
    updateReadBarUI();
  }

  // 当前朗读项所在段落序号（仅章节连读使用）
  function currentChapterParaIndex() {
    const paras = readAloud.paras || [];
    if (!paras.length || readAloud.kind !== 'chapter') return 0;
    let lo = 0;
    let hi = paras.length - 1;
    let ans = 0;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (paras[mid].start <= readAloud.idx) { ans = mid; lo = mid + 1; } else hi = mid - 1;
    }
    return ans;
  }

  // 同步正文段末播放按钮与右侧译文行播放按钮的图标/状态
  function syncInlineReadButtons() {
    allDocs().forEach((doc) => {
      try {
        doc.querySelectorAll('.epub-para-play').forEach((btn) => {
          const block = btn.closest('p, blockquote, li, h1, h2, h3, h4, h5, h6, dd, dt');
          const on = readAloud.active && readAloud.kind === 'para' && !!readAloud.paraBlock && block === readAloud.paraBlock;
          const paused = on && readAloud.paused;
          btn.classList.toggle('on', on);
          btn.textContent = on && !paused ? '❚❚' : '▶';
          btn.title = on ? (paused ? '继续朗读本段' : '暂停朗读本段') : '朗读本段';
          btn.setAttribute('aria-label', btn.title);
          btn.setAttribute('aria-pressed', on ? 'true' : 'false');
        });
      } catch (_) { /* ignore */ }
    });
    document.querySelectorAll('#para-trans-body .para-tr-play').forEach((btn) => {
      const row = btn.closest('.para-tr');
      const key = row?.dataset.key || '';
      const on = readAloud.active && readAloud.kind === 'trans' && !!readAloud.transKey && readAloud.transKey === key;
      const paused = on && readAloud.paused;
      btn.classList.toggle('on', on);
      btn.textContent = on && !paused ? '❚❚' : '▶';
      btn.title = on ? (paused ? '继续朗读本段译文' : '暂停朗读本段译文') : '朗读本段译文';
      btn.setAttribute('aria-label', btn.title);
      btn.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
  }

  function syncReadProgressFill(prog, value, max) {
    if (!prog) return;
    const m = Number(max) || 0;
    const v = Number(value) || 0;
    const pct = m > 0 ? Math.max(0, Math.min(100, (v / m) * 100)) : 0;
    prog.style.setProperty('--pct', `${pct.toFixed(2)}%`);
  }

  function currentTranslationEntryIndex() {
    const entries = readAloud.transEntries || [];
    if (!entries.length) return 0;
    let lo = 0;
    let hi = entries.length - 1;
    let ans = 0;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (entries[mid].start <= readAloud.idx) { ans = mid; lo = mid + 1; } else hi = mid - 1;
    }
    return ans;
  }

  function readBarText(kind, idx, total) {
    if (!total) return kind === 'trans' ? '译文 0/0 段' : '本章 0/0 段';
    const i = Math.max(0, Math.min(total - 1, idx));
    return kind === 'trans' ? `译文 ${i + 1}/${total} 段` : `本章 ${i + 1}/${total} 段`;
  }

  // 未朗读时的进度：始终显示当前章节的阅读位置（当前视口 / 当前页所在段落）
  function idleReadBarState() {
    const doc = currentReadDoc();
    if (!doc || !doc.body) {
      return { total: 0, idx: 0, max: 0, posText: '', progTitle: '', valueText: '', disabled: true };
    }
    const blocks = chapterReadBlocks(doc);
    const total = blocks.length;
    const paras = blocks.map((block) => ({ block }));
    const idx = total ? visibleChapterParaIndex(paras) : 0;
    return {
      total,
      idx,
      max: Math.max(0, total - 1),
      posText: readBarText('chapter', idx, total),
      progTitle: total ? '拖动调整当前阅读段落' : '当前章节没有可定位的段落',
      valueText: total ? `第 ${idx + 1}/${total} 段` : '没有段落',
      disabled: total === 0,
    };
  }

  // 「朗读译文」入口是否可用：当前阅读位置之后是否还有可用译文
  function translationButtonHint(doc) {
    const list = availableTranslationEntries(doc || currentReadDoc());
    const startIdx = translationReadingStartIndex(list, readingPaneBounds());
    return { list, startIdx, ready: startIdx >= 0 };
  }

  function updateReadProgressPreview(value) {
    const v = Math.max(0, Math.round(Number(value) || 0));
    const pos = $('#read-bar-pos');
    if (pos) {
      if (readAloud.active) {
        if (readAloud.kind === 'chapter') {
          pos.textContent = readBarText('chapter', v, readAloud.paras?.length || 0);
        } else if (readAloud.kind === 'trans') {
          pos.textContent = readBarText('trans', v, readAloud.transEntries?.length || 0);
        } else {
          const n = readAloud.items?.length || 0;
          pos.textContent = n ? `本段 ${Math.min(n, v + 1)}/${n} 句` : '';
        }
      } else {
        const prog = $('#read-progress');
        const total = prog && !prog.disabled ? Number(prog.max) + 1 : 0;
        pos.textContent = readBarText('chapter', v, total);
      }
    }
    const prog = $('#read-progress');
    if (prog) syncReadProgressFill(prog, v, Number(prog.max) || 0);
  }

  function updateReadBarUI() {
    const inline = $('#read-inline');
    const doc = currentReadDoc();
    const hasDoc = !!(state.currentBookId && doc && doc.body);
    const chapterBtn = $('#btn-read-chapter');
    const transBtn = $('#btn-read-trans');
    if (!hasDoc) {
      if (inline) inline.hidden = true;
      document.body.classList.remove('reading-aloud');
      if (chapterBtn) {
        chapterBtn.classList.remove('active');
        chapterBtn.setAttribute('aria-pressed', 'false');
      }
      if (transBtn) {
        transBtn.classList.remove('active');
        transBtn.setAttribute('aria-pressed', 'false');
        transBtn.classList.add('unavailable');
        transBtn.setAttribute('aria-disabled', 'true');
        transBtn.title = '无译文可读';
      }
      return;
    }
    if (inline) inline.hidden = false;
    const active = readAloud.active;
    const kind = active ? readAloud.kind : '';
    const isChapter = kind === 'chapter';
    const isTrans = kind === 'trans';
    const paused = active && readAloud.paused;
    document.body.classList.toggle('reading-aloud', active);
    [['chapter', chapterBtn], ['trans', transBtn]].forEach(([k, btn]) => {
      if (!btn) return;
      const on = active && readAloud.kind === k;
      btn.classList.toggle('active', on);
      btn.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
    syncInlineReadButtons();

    const label = $('#read-bar-label');
    if (label) {
      label.hidden = !active;
      if (active) {
        label.textContent = paused ? '已暂停' : '朗读中';
        label.title = `${paused ? '已暂停' : '正在朗读'}${readKindName(readAloud.kind)}`;
      }
    }
    const controls = $('#read-inline .read-inline-controls');
    if (controls) controls.hidden = !active;

    const pauseBtn = $('#read-btn-pause');
    if (pauseBtn) {
      pauseBtn.classList.toggle('is-paused', paused);
      const pauseLabel = paused ? '继续朗读' : '暂停朗读';
      pauseBtn.title = pauseLabel;
      pauseBtn.setAttribute('aria-label', pauseLabel);
      pauseBtn.setAttribute('aria-pressed', paused ? 'true' : 'false');
    }

    const prevBtn = $('#read-btn-prev-para');
    const nextBtn = $('#read-btn-next-para');
    const hereBtn = $('#read-btn-here');
    if (hereBtn) hereBtn.hidden = false;
    updateReadStartButtonUI();

    let max = 0;
    let val = 0;
    let posText = '';
    let progTitle = '';
    let valueText = '';
    let progDisabled = false;
    let showPrevNext = false;
    let prevDisabled = true;
    let nextDisabled = true;

    if (active) {
      if (isChapter) {
        const paras = readAloud.paras || [];
        const idx = currentChapterParaIndex();
        const total = paras.length;
        max = Math.max(0, total - 1);
        val = idx;
        posText = readBarText('chapter', idx, total);
        progTitle = '拖动调整朗读到的段落';
        valueText = total ? `第 ${idx + 1}/${total} 段` : '没有段落';
        progDisabled = total === 0;
        showPrevNext = true;
        prevDisabled = idx <= 0;
        nextDisabled = idx >= total - 1;
      } else if (isTrans) {
        const entries = readAloud.transEntries || [];
        const idx = currentTranslationEntryIndex();
        const total = entries.length;
        max = Math.max(0, total - 1);
        val = Math.max(0, Math.min(max, idx));
        posText = readBarText('trans', val, total);
        progTitle = '拖动调整朗读到的译文段落';
        valueText = total ? `第 ${val + 1}/${total} 段译文` : '没有译文';
        progDisabled = total === 0;
        showPrevNext = true;
        prevDisabled = idx <= 0;
        nextDisabled = idx >= total - 1;
      } else {
        const total = readAloud.items?.length || 0;
        max = Math.max(0, total - 1);
        val = Math.max(0, Math.min(max, readAloud.idx));
        posText = total ? `本段 ${val + 1}/${total} 句` : '';
        progTitle = '拖动调整朗读到的句子';
        valueText = total ? `第 ${val + 1}/${total} 句` : '没有内容';
        progDisabled = total === 0;
        showPrevNext = false;
      }
      if (prevBtn) {
        if (isTrans) {
          prevBtn.title = '前一段译文';
          prevBtn.setAttribute('aria-label', '前一段译文');
        } else {
          prevBtn.title = '跳到上一段朗读';
          prevBtn.setAttribute('aria-label', '上一段');
        }
      }
      if (nextBtn) {
        if (isTrans) {
          nextBtn.title = '后一段译文';
          nextBtn.setAttribute('aria-label', '后一段译文');
        } else {
          nextBtn.title = '跳到下一段朗读';
          nextBtn.setAttribute('aria-label', '下一段');
        }
      }
    } else {
      const idle = idleReadBarState();
      max = idle.max;
      val = idle.idx;
      posText = idle.posText;
      progTitle = idle.progTitle;
      valueText = idle.valueText;
      progDisabled = idle.disabled;
      if (prevBtn) {
        prevBtn.title = '跳到上一段朗读';
        prevBtn.setAttribute('aria-label', '上一段');
      }
      if (nextBtn) {
        nextBtn.title = '跳到下一段朗读';
        nextBtn.setAttribute('aria-label', '下一段');
      }
    }

    if (prevBtn) {
      prevBtn.hidden = !active || !showPrevNext;
      const off = !active || !showPrevNext || prevDisabled;
      prevBtn.classList.toggle('is-disabled', off);
      prevBtn.setAttribute('aria-disabled', off ? 'true' : 'false');
    }
    if (nextBtn) {
      nextBtn.hidden = !active || !showPrevNext;
      const off = !active || !showPrevNext || nextDisabled;
      nextBtn.classList.toggle('is-disabled', off);
      nextBtn.setAttribute('aria-disabled', off ? 'true' : 'false');
    }

    if (transBtn) {
      const transReady = isTrans ? true : translationButtonHint(doc).ready;
      transBtn.classList.toggle('unavailable', !transReady);
      transBtn.setAttribute('aria-disabled', transReady ? 'false' : 'true');
      if (isTrans) transBtn.title = '停止朗读译文';
      else if (transReady) transBtn.title = '从当前页面之后的一条译文开始连续朗读本章译文（再次点击停止）';
      else transBtn.title = '无译文可读';
    }

    const pos = $('#read-bar-pos');
    if (pos) pos.textContent = posText;

    const prog = $('#read-progress');
    if (prog) {
      prog.disabled = progDisabled;
      prog.max = String(max);
      const seeking = active ? readAloud.seeking : idleReadSeeking;
      if (!seeking) prog.value = String(val);
      syncReadProgressFill(prog, seeking ? Number(prog.value) : val, max);
      prog.title = progTitle;
      prog.setAttribute('aria-valuetext', valueText);
    }
  }

  function resetReadAloudState() {
    readAloud.active = false;
    readAloud.paused = false;
    readAloud.resumeAfterPause = false;
    readAloud.seeking = false;
    readAloud.kind = '';
    readAloud.chapterKey = '';
    readAloud.items = [];
    readAloud.paras = [];
    readAloud.idx = 0;
    readAloud.utter = null;
    readAloud.paraBlock = null;
    readAloud.transKey = '';
    readAloud.transEntries = [];
    idleReadSeeking = false;
    clearTimeout(readRateRestartTimer);
    readRateRestartTimer = 0;
    clearReadHighlight();
    updateReadBarUI();
  }

  // 朗读中调整语速：从当前句开头用新语速重新朗读；暂停状态下等继续时生效
  function scheduleReadRateRestart() {
    if (!readAloud.active) return;
    clearTimeout(readRateRestartTimer);
    readRateRestartTimer = setTimeout(() => {
      readRateRestartTimer = 0;
      if (!readAloud.active) return;
      const token = ++readAloud.token;
      readAloud.utter = null;
      if (readAloud.paused) {
        readAloud.resumeAfterPause = true;
        try { window.speechSynthesis?.resume?.(); } catch (_) { /* ignore */ }
      }
      try { window.speechSynthesis?.cancel?.(); } catch (_) { /* ignore */ }
      if (readAloud.token !== token || !readAloud.active) return;
      if (!readAloud.paused) speakNextSpeechItem();
    }, 140);
  }

  function finishReadAloud() {
    const wasActive = readAloud.active;
    readAloud.token += 1;
    resetReadAloudState();
    if (wasActive) toast('朗读完毕');
  }

  function stopReadAloud(opts = {}) {
    if (!readAloud.active) {
      clearReadHighlight();
      updateReadBarUI();
      return;
    }
    readAloud.token += 1;
    resetReadAloudState();
    try { window.speechSynthesis?.resume?.(); } catch (_) { /* ignore */ }
    try { window.speechSynthesis?.cancel?.(); } catch (_) { /* ignore */ }
    if (opts && opts.toast) toast('已停止朗读');
  }

  function toggleReadAloudPause() {
    if (!readAloud.active) return;
    const synth = window.speechSynthesis;
    if (!synth) return;
    if (readAloud.paused) {
      const resumeAfterPause = readAloud.resumeAfterPause;
      readAloud.paused = false;
      readAloud.resumeAfterPause = false;
      if (resumeAfterPause) {
        updateReadBarUI();
        speakNextSpeechItem();
        return;
      }
      try { synth.resume(); } catch (_) { /* ignore */ }
    } else {
      readAloud.paused = true;
      try { synth.pause(); } catch (_) { /* ignore */ }
    }
    updateReadBarUI();
  }

  function speakNextSpeechItem() {
    if (!readAloud.active || readAloud.paused) return;
    if (readAloud.idx >= readAloud.items.length) {
      finishReadAloud();
      return;
    }
    const synth = window.speechSynthesis;
    if (!synth || typeof SpeechSynthesisUtterance === 'undefined') {
      stopReadAloud();
      toast('当前浏览器不支持系统朗读，请使用 Edge 或 Chrome');
      return;
    }
    const item = readAloud.items[readAloud.idx];
    if (!item || !item.text) {
      readAloud.idx += 1;
      speakNextSpeechItem();
      return;
    }
    const token = readAloud.token;
    try {
      const u = new SpeechSynthesisUtterance(item.text);
      const zh = /^zh/i.test(item.lang || '');
      const accent = state.settings.accent === 'uk' ? 'uk' : 'us';
      u.lang = item.lang || (zh ? 'zh-CN' : (accent === 'uk' ? 'en-GB' : 'en-US'));
      u.rate = normalizeVoiceRate(state.settings.voiceRate);
      u.pitch = 1;
      const voice = zh ? pickChineseVoice() : pickEnglishVoice(accent);
      if (voice) u.voice = voice;
      u.onstart = () => {
        if (token !== readAloud.token || !readAloud.active) return;
        markReadItemActive(item);
      };
      u.onend = () => {
        if (token !== readAloud.token || !readAloud.active) return;
        readAloud.idx += 1;
        if (readAloud.paused) {
          readAloud.resumeAfterPause = true;
          return;
        }
        if (readAloud.idx >= readAloud.items.length) finishReadAloud();
        else speakNextSpeechItem();
      };
      u.onerror = (ev) => {
        if (token !== readAloud.token || !readAloud.active) return;
        const err = String(ev?.error || '');
        if (err === 'canceled' || err === 'interrupted') return;
        readAloud.idx += 1;
        setTimeout(() => {
          if (token !== readAloud.token || !readAloud.active) return;
          if (readAloud.idx >= readAloud.items.length) finishReadAloud();
          else speakNextSpeechItem();
        }, 40);
      };
      readAloud.utter = u;
      markReadItemActive(item);
      synth.speak(u);
    } catch (err) {
      console.warn('朗读失败', err);
      stopReadAloud();
      toast(`朗读失败：${err?.message || '未知错误'}`);
    }
  }

  function seekReadAloud(targetIdx) {
    if (!readAloud.active) return;
    const total = readAloud.items.length;
    if (!total) return;
    const idx = Math.max(0, Math.min(total - 1, Math.round(Number(targetIdx) || 0)));
    readAloud.token += 1;
    readAloud.paused = false;
    readAloud.resumeAfterPause = false;
    readAloud.seeking = false;
    readAloud.idx = idx;
    readAloud.utter = null;
    if (readAloud.kind === 'trans' && readAloud.transEntries?.length) {
      const ei = currentTranslationEntryIndex();
      readAloud.transKey = readAloud.transEntries[ei]?.key || readAloud.transKey;
    }
    try { window.speechSynthesis?.cancel?.(); } catch (_) { /* ignore */ }
    updateReadBarUI();
    speakNextSpeechItem();
  }

  function stepChapterParagraph(delta) {
    if (!readAloud.active) return;
    if (readAloud.kind === 'chapter') {
      const paras = readAloud.paras || [];
      if (!paras.length) return;
      const cur = currentChapterParaIndex();
      const next = Math.max(0, Math.min(paras.length - 1, cur + delta));
      if (next === cur) return;
      seekReadAloud(paras[next].start);
      return;
    }
    if (readAloud.kind === 'trans') {
      const entries = readAloud.transEntries || [];
      if (!entries.length) return;
      const cur = currentTranslationEntryIndex();
      const next = Math.max(0, Math.min(entries.length - 1, cur + delta));
      if (next === cur) return;
      readAloud.transKey = entries[next].key || '';
      seekReadAloud(entries[next].start);
    }
  }

  function commitReadProgress(value) {
    if (!readAloud.active) return;
    const v = Math.max(0, Math.round(Number(value) || 0));
    if (readAloud.kind === 'chapter') {
      const para = readAloud.paras?.[v];
      if (para) seekReadAloud(para.start);
      else readAloud.seeking = false;
    } else if (readAloud.kind === 'trans') {
      const entry = readAloud.transEntries?.[v];
      if (entry) {
        readAloud.transKey = entry.key || '';
        seekReadAloud(entry.start);
      } else readAloud.seeking = false;
    } else {
      seekReadAloud(v);
    }
  }

  // 未朗读时拖动进度条：直接滚动到对应阅读段落，不启动朗读
  function commitIdleReadProgress(value) {
    const doc = currentReadDoc();
    if (!doc) return;
    const v = Math.max(0, Math.round(Number(value) || 0));
    const blocks = chapterReadBlocks(doc);
    if (!blocks.length) {
      updateReadBarUI();
      return;
    }
    const block = blocks[Math.max(0, Math.min(blocks.length - 1, v))];
    if (block) scrollReadingBlockToTop(block, 8);
    scheduleLocationUpdate();
    setTimeout(() => { if (!readAloud.active) updateReadBarUI(); }, 160);
  }

  function readChapterFromHere() {
    startReadAloud('chapter', { force: true });
  }

  // 正文段末的播放按钮：再次点击时可暂停/继续本段朗读
  function toggleParagraphReading(block) {
    if (!block || !block.isConnected) return;
    if (readAloud.active && readAloud.kind === 'para' && readAloud.paraBlock === block) {
      toggleReadAloudPause();
      return;
    }
    startReadAloud('para', { block, force: true });
  }

  // 译文行播放按钮：再次点击时可暂停/继续该段译文朗读
  function toggleTranslationReading(entryKey) {
    if (!entryKey) return;
    if (readAloud.active && readAloud.kind === 'trans' && readAloud.transKey === entryKey) {
      toggleReadAloudPause();
      return;
    }
    startReadAloud('trans', { entryKey, force: true });
  }

  function startReadAloud(kind, opts = {}) {
    if (!state.currentBookId || !state.rendition) {
      toast('请先打开一本书');
      return;
    }
    if (readAloud.active && readAloud.kind === kind && !opts.force) {
      stopReadAloud({ toast: true });
      return;
    }
    if (!('speechSynthesis' in window) || typeof SpeechSynthesisUtterance === 'undefined') {
      toast('当前浏览器不支持系统朗读，请使用 Edge 或 Chrome');
      return;
    }
    let items = [];
    let paras = [];
    let startIdx = 0;
    let paraBlock = null;
    let transKey = '';
    let transEntries = [];
    if (kind === 'chapter') {
      const plan = speechPlanForChapter();
      if (!plan.items.length) {
        toast('当前章节没有可朗读的英文内容');
        return;
      }
      items = plan.items;
      paras = plan.paras;
      // 优先从用户指定的位置（正文划选起点 / 光标点击处）所在句开始；没有指定过才回退到视口顶部第一段
      let anchorIdx = -1;
      try {
        const doc = currentReadDoc();
        const anchor = currentReadAnchorForDoc(doc);
        if (anchor) anchorIdx = readAnchorSpeechIndex(plan, anchor);
      } catch (_) { anchorIdx = -1; }
      startIdx = anchorIdx >= 0 ? anchorIdx : (paras[visibleChapterParaIndex(paras)]?.start || 0);
    } else if (kind === 'para') {
      const block = opts.block || currentReadingBlock();
      if (!block) {
        toast('未找到当前段落');
        return;
      }
      items = speechItemsForBlock(block);
      if (!items.length) {
        toast('当前段落没有可朗读的内容');
        return;
      }
      paraBlock = block;
    } else if (kind === 'trans') {
      const prep = prepareTranslationReading(opts.entryKey || '');
      if (prep.error) {
        toast(prep.error);
        return;
      }
      items = prep.items;
      if (!items.length) {
        toast('无译文可读');
        return;
      }
      transEntries = prep.entries;
      startIdx = prep.startIdx;
      transKey = prep.entry.key;
    } else {
      return;
    }
    if (readAloud.active) stopReadAloud();
    try { window.speechSynthesis.cancel(); } catch (_) { /* ignore */ }
    try {
      if (audioPlayer) {
        audioPlayer.pause();
        audioPlayer.currentTime = 0;
      }
    } catch (_) { /* ignore */ }
    speakToken += 1;
    idleReadSeeking = false;
    readAloud.token += 1;
    readAloud.active = true;
    readAloud.paused = false;
    readAloud.resumeAfterPause = false;
    readAloud.seeking = false;
    readAloud.kind = kind;
    readAloud.chapterKey = state.currentChapterKey || '';
    readAloud.items = items;
    readAloud.paras = paras;
    readAloud.idx = startIdx;
    readAloud.utter = null;
    readAloud.paraBlock = paraBlock;
    readAloud.transKey = transKey;
    readAloud.transEntries = transEntries;
    try { window.speechSynthesis.getVoices?.(); } catch (_) { /* ignore */ }
    updateReadBarUI();
    speakNextSpeechItem();
    // 朗读译文时右侧栏可能需要重新布局，稍后再对齐一次当前句位置
    if (kind === 'trans') {
      const recheck = () => {
        if (!readAloud.active || readAloud.kind !== 'trans') return;
        const item = readAloud.items[readAloud.idx];
        if (item) markReadItemActive(item);
      };
      setTimeout(recheck, 180);
      setTimeout(recheck, 650);
    }
  }

  function bindReadAloudUI() {
    const chapterBtn = $('#btn-read-chapter');
    if (chapterBtn) chapterBtn.onclick = () => startReadAloud('chapter');
    const transBtn = $('#btn-read-trans');
    if (transBtn) transBtn.onclick = () => startReadAloud('trans');
    const pauseBtn = $('#read-btn-pause');
    if (pauseBtn) pauseBtn.onclick = toggleReadAloudPause;
    const stopBtn = $('#read-btn-stop');
    if (stopBtn) stopBtn.onclick = () => stopReadAloud({ toast: true });
    const prevBtn = $('#read-btn-prev-para');
    if (prevBtn) prevBtn.onclick = () => stepChapterParagraph(-1);
    const nextBtn = $('#read-btn-next-para');
    if (nextBtn) nextBtn.onclick = () => stepChapterParagraph(1);
    const hereBtn = $('#read-btn-here');
    if (hereBtn) hereBtn.onclick = readChapterFromHere;
    const readRateSel = $('#read-rate');
    if (readRateSel) {
      if (!readRateSel.options.length) {
        const steps = Math.round((READ_RATE_MAX - READ_RATE_MIN) / 0.1) + 1;
        for (let i = 0; i < steps; i += 1) {
          const v = (READ_RATE_MIN + i * 0.1).toFixed(1);
          const opt = document.createElement('option');
          opt.value = v;
          opt.textContent = `${v}×`;
          readRateSel.appendChild(opt);
        }
      }
      readRateSel.onchange = () => changeSetting('voiceRate', normalizeVoiceRate(readRateSel.value));
    }
    const prog = $('#read-progress');
    if (prog) {
      prog.oninput = () => {
        if (readAloud.active) {
          readAloud.seeking = true;
        } else {
          idleReadSeeking = true;
        }
        updateReadProgressPreview(Number(prog.value));
      };
      prog.onchange = () => {
        const v = Number(prog.value);
        if (readAloud.active) {
          readAloud.seeking = false;
          commitReadProgress(v);
        } else {
          idleReadSeeking = false;
          commitIdleReadProgress(v);
        }
      };
    }
    try { window.speechSynthesis?.getVoices?.(); } catch (_) { /* ignore */ }
    updateReadBarUI();
  }

  // ---------------------------------------------------------------- reader theme
  function bookThemeCss() {
    const s = state.settings;
    const palettes = {
      paper: { bg: '#fbf9f3', fg: '#262b29', gloss: '#96703a', mark: '#bf8a2e', rule: 'rgba(60,70,66,.14)', link: '#2f6d5e', sel: 'rgba(191,138,46,.18)' },
      sepia: { bg: '#f4ecdb', fg: '#3a3227', gloss: '#8c6a38', mark: '#b07a2a', rule: 'rgba(90,70,40,.16)', link: '#2f6d5e', sel: 'rgba(176,122,42,.20)' },
      night: { bg: '#1b2125', fg: '#d7dedb', gloss: '#b9a072', mark: '#cfa85f', rule: 'rgba(220,230,225,.12)', link: '#7fc3b0', sel: 'rgba(207,168,95,.20)' },
    };
    const palette = palettes[s.theme] || palettes.paper;
    const lineHeight = Math.min(2.4, Math.max(1.5, Number(s.lineHeight) || 1.95));
    const pageWidth = Math.min(1100, Math.max(440, Number(s.pageWidth) || 720));
    const twoPage = !!s.twoPage;
    // 注音式（ruby）行间注释：中文释义排在单词正上方，并由浏览器自动为整行
    // 预留注音高度，不会压住上一行或遮挡原文。
    return `
      html, body {
        background: ${palette.bg} !important;
        color: ${palette.fg} !important;
        font-family: "Iowan Old Style", "Palatino Linotype", "Book Antiqua", Georgia, "Songti SC", "Noto Serif CJK SC", serif !important;
        font-size: ${s.fontSize}px !important;
        line-height: ${lineHeight} !important;
        -webkit-font-smoothing: antialiased;
      }
      body {
        max-width: ${twoPage ? 'none' : `${pageWidth}px`} !important;
        margin: ${twoPage ? '0' : '0 auto'} !important;
        padding: ${twoPage ? '14px 0 26px' : '54px 46px 130px'} !important;
        text-align: left !important;
        overflow-wrap: break-word;
        word-break: normal;
        ${twoPage ? `column-rule: 1px solid ${palette.rule} !important;` : ''}
      }
      /* 正文字号统一由阅读设置控制：覆盖 EPUB 内嵌样式给段落/容器写死的字号 */
      p, div, li, blockquote, td, th, dd, dt, figcaption, article, section, aside, main {
        font-size: 1em !important;
        line-height: inherit !important;
      }
      p {
        margin: 0 0 1.05em !important;
        text-indent: 0 !important;
      }
      h1, h2, h3, h4 {
        font-weight: 600 !important;
        line-height: 1.32 !important;
        margin: 1.5em 0 .7em !important;
        letter-spacing: .01em;
      }
      h1 { font-size: 1.5em !important; }
      h2 { font-size: 1.3em !important; }
      h3 { font-size: 1.12em !important; }
      blockquote {
        margin: 1.2em 0 !important;
        padding: 0 0 0 1em !important;
        border-left: 2px solid ${palette.rule} !important;
        color: ${palette.gloss} !important;
      }
      img, svg, video { max-width: 100% !important; height: auto !important; }
      hr { border: 0 !important; height: 1px !important; background: ${palette.rule} !important; margin: 2em 0 !important; }
      a { color: ${palette.link} !important; text-decoration: none !important; }
      ::selection { background: ${palette.sel} !important; }

      span.epub-vocab {
        display: inline-block;
        vertical-align: baseline;
        cursor: pointer;
        background: transparent !important;
        border: 0 !important;
        padding: 0 !important;
        margin: 0 !important;
        font: inherit !important;
        color: inherit !important;
        text-indent: 0 !important;
        text-shadow: none !important;
        text-align: center;
        line-height: 1.15 !important;
        white-space: nowrap;
      }
      span.epub-vocab .epub-gloss {
        display: block;
        font-family: -apple-system, "Segoe UI", "Microsoft YaHei", "PingFang SC", sans-serif !important;
        font-size: .47em !important;
        line-height: 1.15 !important;
        font-weight: 500 !important;
        letter-spacing: 0 !important;
        color: ${palette.gloss} !important;
        background: transparent !important;
        white-space: nowrap;
        text-decoration: none !important;
        text-transform: none !important;
        user-select: none;
        -webkit-user-select: none;
        pointer-events: none;
      }
      span.epub-vocab .epub-word {
        display: block;
        border-bottom: 1.5px solid ${palette.mark} !important;
        padding-bottom: .5px;
        border-radius: 1px;
      }
      span.epub-vocab:hover .epub-word { background: ${palette.sel}; }
      .epub-hide-gloss span.epub-vocab .epub-gloss { display: none !important; }
      span.epub-vocab.epub-phrase .epub-word {
        border-bottom-style: double !important;
        border-bottom-width: 3px !important;
      }
      button.epub-para-btn, button.epub-para-play {
        all: unset;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        width: 1.35em;
        height: 1.35em;
        margin-left: .32em;
        vertical-align: middle;
        border: 1px solid ${palette.rule};
        border-radius: 50%;
        font-family: -apple-system, "Segoe UI", "Microsoft YaHei", "PingFang SC", sans-serif;
        font-size: .52em;
        line-height: 1;
        color: ${palette.gloss};
        background: transparent;
        cursor: pointer;
        opacity: .38;
        user-select: none;
        -webkit-user-select: none;
        transition: opacity .15s, background .15s, border-color .15s;
      }
      button.epub-para-play { opacity: .56; }
      p:hover button.epub-para-btn, button.epub-para-btn:hover, button.epub-para-btn.on,
      p:hover button.epub-para-play, button.epub-para-play:hover, button.epub-para-play.on {
        opacity: 1;
        border-color: ${palette.mark};
        background: ${palette.sel};
      }
      .epub-para-flash {
        animation: epub-para-flash 1.25s ease-out;
        border-radius: 3px;
      }
      @keyframes epub-para-flash {
        0% { background-color: ${palette.sel}; }
        100% { background-color: transparent; }
      }
      /* 点击译文词汇时，在原文中高亮对应的单词（不改变字号与行高） */
      .epub-word-hl {
        background-color: ${palette.mark}59 !important;
        box-shadow: 0 0 0 2px ${palette.mark}66 !important;
        border-radius: 2px;
      }
      /* 换译词按近似语句段定位时，原文中对应小句使用更淡的标记 */
      .epub-word-hl-approx {
        background-color: ${palette.mark}55 !important;
        box-shadow: 0 0 0 2px ${palette.mark}77 !important;
        border-radius: 2px;
        border-bottom: 2px solid ${palette.mark}cc;
      }
      /* 连续朗读当前句：使用浏览器 Highlighter 高亮，不改变正文结构 */
      ::highlight(epub-read-aloud) {
        background-color: ${palette.mark}66;
        color: #1b1f1e;
      }
    `;
  }

  function injectStyleInto(doc) {
    if (!doc || !doc.documentElement) return;
    const css = bookThemeCss();
    // 相同 CSS 不重复写入，避免每次渲染都触发整章样式重算
    if (doc.__epubCss !== css) {
      let style = doc.getElementById('epub-reader-style');
      if (!style) {
        style = doc.createElement('style');
        style.id = 'epub-reader-style';
        (doc.head || doc.documentElement).appendChild(style);
      }
      style.textContent = css;
      doc.__epubCss = css;
    }
    doc.documentElement.classList.toggle('epub-hide-gloss', !state.settings.showGloss);
  }

  function applyBookTheme() {
    // epub.js 0.3.93 的 themes.inject 不处理 registerCss 的字符串，
    // 因此直接向每个章节文档注入 <style>，确保行间注释样式生效。
    allDocs().forEach(injectStyleInto);
    // 字号/行距改变后让连续滚动模式重新计算每章高度
    if (state.rendition?.manager?.views) {
      clearTimeout(applyBookTheme._t);
      applyBookTheme._t = setTimeout(() => {
        try {
          const m = state.rendition?.manager;
          const views = m?.views?.all?.() || m?.views?._views || [];
          views.forEach((v) => {
            try { v.expand?.(true); } catch (_) { /* ignore */ }
          });
          m?.check?.();
          scheduleLocationUpdate();
          updateBookNav();
        } catch (_) { /* ignore */ }
        scheduleParaLayout();
      }, 30);
    }
  }

  function clampRightWidth(width) {
    const ws = document.querySelector('.workspace');
    const total = ws ? ws.getBoundingClientRect().width : window.innerWidth;
    const leftEl = $('#sidebar-left');
    const leftW = leftEl && getComputedStyle(leftEl).display !== 'none' ? leftEl.getBoundingClientRect().width : 0;
    const max = Math.max(300, Math.min(760, total - leftW - 360));
    const min = Math.min(280, max);
    return Math.round(Math.max(min, Math.min(max, Number(width) || 0)));
  }

  // 应用用户拖动保存的右侧栏宽度；未设置时沿用默认栏宽
  function applyRightWidth() {
    const ws = document.querySelector('.workspace');
    if (!ws) return;
    const raw = Number(state.settings.rightWidth) || 0;
    if (!raw || state.settings.rightCollapsed) {
      ws.style.removeProperty('--right-w');
    } else {
      ws.style.setProperty('--right-w', `${clampRightWidth(raw)}px`);
    }
    syncShelfSidebarSpace();
  }

  function applyPanelLayout() {
    const ws = document.querySelector('.workspace');
    if (!ws) return;
    const lc = !!state.settings.leftCollapsed;
    const rc = !!state.settings.rightCollapsed;
    ws.classList.toggle('left-collapsed', lc);
    ws.classList.toggle('right-collapsed', rc);
    ws.classList.toggle('trans-tab', state.rightTab === 'trans' && !rc);
    const expL = $('#btn-expand-left');
    const expR = $('#btn-expand-right');
    if (expL) expL.hidden = !lc;
    if (expR) expR.hidden = !rc;
    applyRightWidth();
  }

  function applyReaderLayout() {
    const v = $('#viewer');
    if (!v) return;
    const s = state.settings;
    const pageWidth = Math.min(1100, Math.max(440, Number(s.pageWidth) || 720));
    if (s.twoPage) {
      // 双页并排：版心总宽受 pageWidth 控制，左右两页并排显示
      v.style.left = '0';
      v.style.right = '0';
      v.style.margin = '0 auto';
      v.style.width = `min(100%, ${pageWidth}px)`;
    } else {
      v.style.left = '';
      v.style.right = '';
      v.style.margin = '';
      v.style.width = '';
    }
    document.body.dataset.spread = s.twoPage ? '1' : '0';
  }

  function approxCharsPerLine() {
    const s = state.settings;
    const pageWidth = Math.min(1100, Math.max(440, Number(s.pageWidth) || 720));
    const fontSize = Number(s.fontSize) || 19;
    const paneW = $('#reading-pane')?.clientWidth || 900;
    let textW;
    if (s.twoPage) {
      // 双页：跨页总宽 = min(可用宽度, pageWidth)，每页再减去中缝/内边距
      const viewerW = Math.min(paneW, pageWidth);
      textW = viewerW / 2 - 44;
    } else {
      // 单页：版心宽度内再减去左右页面留白
      textW = Math.min(paneW, pageWidth) - 92;
    }
    // 英文平均字宽约 0.52em
    return Math.max(10, Math.round(Math.max(120, textW) / (fontSize * 0.52)));
  }

  function applyTransFontSize() {
    const transFont = Math.min(26, Math.max(12, Number(state.settings.transFontSize) || 15));
    document.documentElement.style.setProperty('--trans-font-size', `${transFont}px`);
    const setTransFont = $('#set-transfontsize');
    if (setTransFont) setTransFont.value = transFont;
    const setTransFontVal = $('#set-transfontsize-val');
    if (setTransFontVal) setTransFontVal.textContent = `${transFont}px`;
    const transFontVal = $('#trans-font-val');
    if (transFontVal) transFontVal.textContent = `${transFont}px`;
  }

  function applySettings() {
    const s = state.settings;
    document.body.dataset.theme = s.theme;
    $('#theme-select').value = s.theme;
    $('#gloss-toggle').checked = !!s.showGloss;
    const pageWidth = Math.min(1100, Math.max(440, Number(s.pageWidth) || 720));
    $('#set-fontsize').value = s.fontSize;
    $('#set-fontsize-val').textContent = `${s.fontSize}px`;
    applyTransFontSize();
    $('#set-pagewidth').value = pageWidth;
    $('#toolbar-width').value = pageWidth;
    $('#set-pagewidth-val').textContent = `${pageWidth}px · 约 ${approxCharsPerLine()} 字/行`;
    $('#set-twopage').checked = !!s.twoPage;
    const spreadBtn = $('#spread-toggle');
    spreadBtn.textContent = s.twoPage ? '双页' : '单页';
    spreadBtn.classList.toggle('active', !!s.twoPage);
    $('#set-lineheight').value = s.lineHeight;
    $('#set-lineheight-val').textContent = s.lineHeight.toFixed(1);
    const rate = normalizeVoiceRate(s.voiceRate);
    $('#set-rate').value = rate;
    $('#set-rate-val').textContent = `${rate.toFixed(1)}×`;
    const readRateSel = $('#read-rate');
    if (readRateSel) {
      const rv = rate.toFixed(1);
      if (readRateSel.value !== rv) readRateSel.value = rv;
      const rateTitle = `朗读语速 ${rv}×`;
      readRateSel.title = rateTitle;
      readRateSel.setAttribute('aria-label', rateTitle);
      const rateWrap = readRateSel.closest('.read-rate-wrap');
      if (rateWrap) rateWrap.title = rateTitle;
    }
    const accentSel = $('#set-accent');
    if (accentSel) accentSel.value = s.accent === 'uk' ? 'uk' : 'us';
    const autoPageEl = $('#set-read-autopage');
    if (autoPageEl) autoPageEl.checked = !!s.readAutoPage;
    $('#set-theme').value = s.theme;
    $('#set-gloss').checked = !!s.showGloss;
    $('#set-online').checked = !!s.onlineDict;
    syncTranslateUI();
    applyPanelLayout();
    applyReaderLayout();
    applyBookTheme();
    scheduleParaLayout();
  }

  function allIframes() { return Array.from(document.querySelectorAll('#viewer iframe')); }

  function getIframe() {
    if (state.activeIframe && state.activeIframe.isConnected) return state.activeIframe;
    return allIframes()[0] || null;
  }

  function getDoc() {
    if (state.activeDoc && state.activeDoc.defaultView && state.activeDoc.defaultView.frameElement?.isConnected) {
      return state.activeDoc;
    }
    const f = getIframe();
    return f ? (f.contentDocument || (f.contentWindow && f.contentWindow.document)) : null;
  }

  function allDocs() {
    const docs = allIframes().map((f) => f.contentDocument || (f.contentWindow && f.contentWindow.document));
    const active = getDoc();
    if (active && !docs.includes(active)) docs.push(active);
    return docs.filter(Boolean);
  }

  // ---------------------------------------------------------------- annotations
  const WORD_RE_SRC = /[\p{L}]+(?:['’\-][\p{L}]+)*/gu;

  function phraseRegex(key) {
    const tokens = String(key || '').split(' ').filter(Boolean).map((tok) =>
      tok.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
        .replace(/'/g, "['’]")
        .replace(/-/g, '[-‐‑‒–—]')
    );
    if (!tokens.length) return null;
    try {
      return new RegExp(`(?<![\\p{L}\\p{N}])${tokens.join('\\s+')}(?![\\p{L}\\p{N}])`, 'giu');
    } catch (_) {
      return null;
    }
  }

  function annotateDoc(doc, force = false) {
    if (!doc || !doc.body) return;
    doc.documentElement?.classList.toggle('epub-hide-gloss', !state.settings.showGloss);
    // 同一版生词表已标注过就跳过：避免滚动/翻页时反复扫描整章
    if (!force && doc.__epubVocabVersion === vocabVersion) return;
    doc.__epubVocabVersion = vocabVersion;

    const vocabKeys = Object.keys(state.vocab);
    const hasVocab = vocabKeys.length > 0;
    if (!hasVocab) {
      unwrapAllMarks(doc);
      repaintActiveReadHighlight();
      return;
    }

    const walker = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT, {
      acceptNode(node) {
        const parent = node.parentElement;
        if (!parent || !node.nodeValue || !/\p{L}/u.test(node.nodeValue)) return NodeFilter.FILTER_REJECT;
        if (parent.closest('.epub-vocab, .epub-para-trans, .epub-para-btn, .epub-para-play, script, style, noscript, a, button, sup, rt')) return NodeFilter.FILTER_REJECT;
        return NodeFilter.FILTER_ACCEPT;
      },
    });
    const nodes = [];
    while (walker.nextNode()) nodes.push(walker.currentNode);

    // 词组优先：按长度从长到短匹配，避免被单个生词切碎
    const phraseEntries = vocabKeys
      .filter((k) => isPhraseKey(k) && state.vocab[k])
      .sort((a, b) => b.length - a.length)
      .map((k) => ({ key: k, re: phraseRegex(k) }))
      .filter((x) => x.re);
    const wordRe = new RegExp(WORD_RE_SRC.source, 'gu');

    for (const node of nodes) {
      if (!node.parentNode) continue;
      const text = node.nodeValue;
      const hits = [];

      if (phraseEntries.length) {
        for (const { key, re } of phraseEntries) {
          re.lastIndex = 0;
          let m;
          while ((m = re.exec(text)) !== null) {
            if (!m[0]) { re.lastIndex += 1; continue; }
            hits.push({ index: m.index, length: m[0].length, text: m[0], key, phrase: true });
          }
        }
      }
      wordRe.lastIndex = 0;
      let match;
      while ((match = wordRe.exec(text)) !== null) {
        const key = match[0].replace(/[’‘]/g, "'").toLowerCase();
        if (state.vocab[key]) hits.push({ index: match.index, length: match[0].length, text: match[0], key });
      }
      // 没有生词的文本节点原样保留，不做 DOM 重建（关键性能优化）
      if (!hits.length) continue;

      // 去掉互相重叠的命中：词组优先，其次更长的匹配
      hits.sort((a, b) => (b.phrase ? 1 : 0) - (a.phrase ? 1 : 0) || b.length - a.length || a.index - b.index);
      const chosen = [];
      const taken = [];
      for (const h of hits) {
        const end = h.index + h.length;
        if (taken.some(([s, e]) => h.index < e && end > s)) continue;
        taken.push([h.index, end]);
        chosen.push(h);
      }
      chosen.sort((a, b) => a.index - b.index);

      const frag = doc.createDocumentFragment();
      let last = 0;
      for (const hit of chosen) {
        if (hit.index > last) frag.appendChild(doc.createTextNode(text.slice(last, hit.index)));
        const entry = state.vocab[hit.key];
        const glossText = shortGloss(entry) || hit.key;
        // 用行内块（上下两行：中文释义在上、单词在下）：整块高度计入行盒，
        // 即使一行里多个词都有注释、或行距调小，也不会与上一行文字重叠。
        const ruby = doc.createElement('span');
        ruby.className = `epub-vocab${hit.phrase ? ' epub-phrase' : ''}`;
        ruby.dataset.word = hit.key;
        ruby.dataset.original = hit.text;
        ruby.dataset.gloss = glossText;
        const base = doc.createElement('span');
        base.className = 'epub-word';
        base.textContent = hit.text;
        const gloss = doc.createElement('span');
        gloss.className = 'epub-gloss';
        gloss.textContent = glossText;
        ruby.append(gloss, base);
        ruby.title = normalizeMeaning(entry.translation || '').split('\n')[0] || hit.key;
        frag.appendChild(ruby);
        last = hit.index + hit.length;
      }
      if (last < text.length) frag.appendChild(doc.createTextNode(text.slice(last)));
      node.parentNode.replaceChild(frag, node);
    }
    // 注释包裹重建了文本节点：若正在朗读，立即按新节点重绘当前句高亮
    repaintActiveReadHighlight();
  }

  function unwrapAllMarks(doc) {
    if (!doc) return;
    doc.querySelectorAll('.epub-vocab').forEach((span) => {
      const parent = span.parentNode;
      if (!parent) return;
      const original = span.dataset.original || span.querySelector('.epub-word')?.textContent || span.textContent;
      parent.replaceChild(doc.createTextNode(original), span);
    });
    doc.body?.normalize();
  }

  function unmarkWord(word) {
    clearWordLinkHighlight();
    allDocs().forEach((doc) => {
      doc.querySelectorAll('.epub-vocab').forEach((span) => {
        if (span.dataset.word === word) {
          const parent = span.parentNode;
          if (!parent) return;
          const original = span.dataset.original || span.querySelector('.epub-word')?.textContent || span.textContent;
          parent.replaceChild(doc.createTextNode(original), span);
          parent.normalize();
        }
      });
    });
  }

  function markAllNow() {
    clearWordLinkHighlight();
    allDocs().forEach((doc) => {
      annotateDoc(doc, true);
      refreshParagraphs(doc);
    });
  }

  // ---------------------------------------------------------------- paragraph translation
  // 段落规范化文本：统一空白，并清理旧版本逐文本节点补空格遗留的“标点/引号旁多空格”，
  // 保证段落 key 在有无单词注释、旧数据迁移前后都保持稳定。
  function canonParaText(text) {
    return String(text || '')
      .replace(/\s+/g, ' ')
      .replace(/\s+([.,;:!?)\]”’»])/g, '$1')
      .replace(/([“‘«(\[])\s+/g, '$1')
      .trim();
  }

  function paragraphText(block) {
    try {
      return canonParaText(plainTextOf(block)).slice(0, 12000);
    } catch (_) {
      return '';
    }
  }

  function paraBlocks(doc) {
    if (!doc || !doc.body) return [];
    return Array.from(doc.body.querySelectorAll('p, blockquote')).filter((b) => {
      if (b.closest('.epub-para-trans')) return false;
      const text = paragraphText(b);
      if (text.length < 12 || !/[A-Za-z]{2,}/.test(text)) return false;
      if (b.querySelector('img, svg, figure') && !/[A-Za-z]{4,}\s+[A-Za-z]{2,}/.test(text)) return false;
      return true;
    });
  }

  function ensureParaButton(block, doc, key) {
    let btn = block.querySelector(':scope > button.epub-para-btn');
    if (!btn) {
      btn = doc.createElement('button');
      btn.type = 'button';
      btn.className = 'epub-para-btn';
      btn.textContent = '译';
      btn.title = '查看本段译文（显示在右侧）';
      btn.setAttribute('aria-label', '查看本段译文');
    }
    let play = block.querySelector(':scope > button.epub-para-play');
    if (!play) {
      play = doc.createElement('button');
      play.type = 'button';
      play.className = 'epub-para-play';
      play.textContent = '▶';
      play.title = '朗读本段';
      play.setAttribute('aria-label', '朗读本段');
    }
    // 固定顺序：段末依次为「▶ 朗读本段」「译」，避免刷新段落时顺序错乱
    const last = block.lastElementChild;
    const secondLast = last?.previousElementSibling;
    if (!(last === btn && secondLast === play)) {
      block.appendChild(play);
      block.appendChild(btn);
    }
    btn.dataset.paraKey = key;
    play.dataset.paraKey = key;
    const entry = paraEntryOf(key);
    btn.classList.toggle('on', !!(entry && !entry.collapsed));
    btn.title = entry
      ? (entry.collapsed ? '展开本段译文' : '收起本段译文')
      : '查看本段译文（显示在右侧）';
    return btn;
  }

  function refreshParaBlock(block, doc) {
    if (!block || !block.isConnected) return false;
    const text = paragraphText(block);
    if (!text) return false;
    const key = hashText(text);
    block.dataset.paraKey = key;
    // 旧数据里只有按原文保存的译文缓存、没有段落清单时，读到该段就自动恢复，无需重新点「译」
    let restored = false;
    if (!paraEntryOf(key)) {
      const saved = savedTranslationOf(text);
      if (saved) {
        state.paraEntries.push({
          key,
          text,
          status: 'done',
          result: saved,
          error: '',
          collapsed: false,
          loc: paraLocationOf(block),
        });
        restored = true;
      }
    }
    ensureParaButton(block, doc, key);
    return restored;
  }

  function refreshParagraphs(doc) {
    if (!doc || !doc.body) return;
    let restored = 0;
    paraBlocks(doc).forEach((b) => { if (refreshParaBlock(b, doc)) restored += 1; });
    if (restored) {
      persistParaEntries();
      syncParaButtons();
      renderParaTransPane();
    }
  }

  function syncParaButtons() {
    allDocs().forEach((doc) => {
      paraBlocks(doc).forEach((block) => {
        const text = paragraphText(block);
        if (!text) return;
        const key = hashText(text);
        ensureParaButton(block, doc, key);
        const btn = block.querySelector(':scope > button.epub-para-btn');
        if (!btn) return;
        const entry = paraEntryOf(key);
        btn.dataset.paraKey = key;
        btn.classList.toggle('on', !!(entry && !entry.collapsed));
        btn.title = entry
          ? (entry.collapsed ? '展开本段译文' : '收起本段译文')
          : '查看本段译文（显示在右侧）';
      });
    });
    syncInlineReadButtons();
  }

  // ---- 段落译文：右侧独立栏，逐段累积显示，与原文段落开头对齐并同步滚动 ----
  function paraEntryOf(key) {
    return (state.paraEntries || []).find((e) => e.key === key) || null;
  }

  function paraStorageKey(bookId) {
    return `epub.paraEntries.${bookId}`;
  }

  // 已保存的译文一律视为可用（不因切换翻译引擎而失效），保证重开书仍能看到上次译文
  function savedTranslationOf(text) {
    if (!text) return null;
    const saved = state.translations?.[text];
    if (saved && saved.text && !saved.error) return { ...saved, cached: true };
    return null;
  }

  function paraEntryRecords() {
    return (state.paraEntries || []).map((e) => {
      const out = {
        key: e.key, text: e.text, collapsed: !!e.collapsed,
        loc: e.loc && (e.loc.cfi || e.loc.href) ? { href: e.loc.href || '', cfi: e.loc.cfi || '', chapter: e.loc.chapter || '' } : null,
      };
      // 译文正文与来源随段落一起存储，即使切换浏览器/换电脑也能恢复显示
      if (e.result && e.result.text) {
        out.result = {
          text: e.result.text,
          source: e.result.source || '',
          provider: e.result.provider || '',
          at: e.result.at || 0,
        };
      }
      return out;
    });
  }

  function normalizeParaEntryRecords(arr) {
    if (!Array.isArray(arr)) return [];
    const rows = [];
    const seen = new Set();
    arr.forEach((it) => {
      const rawText = String(it?.text || '').trim();
      if (!rawText) return;
      const text = canonParaText(rawText);
      const key = hashText(text);
      if (!text || seen.has(key)) return;
      seen.add(key);
      const inlineResult = it?.result && String(it.result.text || '').trim()
        ? { text: String(it.result.text), source: it.result.source || '', provider: it.result.provider || '', at: it.result.at || 0, cached: true }
        : null;
      const saved = inlineResult || savedTranslationOf(text) || (rawText !== text ? savedTranslationOf(rawText) : null);
      rows.push({
        key,
        text,
        status: saved ? 'done' : 'idle',
        result: saved || null,
        error: '',
        collapsed: !!it.collapsed,
        loc: it.loc && (it.loc.cfi || it.loc.href) ? { href: it.loc.href || '', cfi: it.loc.cfi || '', chapter: it.loc.chapter || '' } : null,
      });
    });
    return rows;
  }

  function persistParaEntries() {
    const bookId = state.currentBookId;
    if (!bookId) return;
    const data = paraEntryRecords();
    if (!state.paraEntriesByBook || typeof state.paraEntriesByBook !== 'object') state.paraEntriesByBook = {};
    state.paraEntriesByBook[bookId] = data;
    try {
      localStorage.setItem(paraStorageKey(bookId), JSON.stringify(data));
    } catch (_) { /* localStorage 不可用或已满时仍由服务端文件保存 */ }
    saveState();
  }

  function loadParaEntries(bookId) {
    state.paraEntries = [];
    if (!bookId) return;
    const all = state.paraEntriesByBook && typeof state.paraEntriesByBook === 'object' ? state.paraEntriesByBook : {};
    const hasServer = Array.isArray(all[bookId]);
    let records = null;
    if (hasServer) {
      // 服务端保存的是该书的完整译文清单，换电脑/换浏览器后优先使用它
      records = all[bookId];
    } else {
      try {
        const storeKey = paraStorageKey(bookId);
        let raw = localStorage.getItem(storeKey);
        if (!raw) {
          // 兼容旧版本（原前缀）保存在浏览器本地的段落译文记录
          const legacy = localStorage.getItem(`ebub.paraEntries.${bookId}`);
          if (legacy) {
            raw = legacy;
            try {
              localStorage.setItem(storeKey, legacy);
              localStorage.removeItem(`ebub.paraEntries.${bookId}`);
            } catch (_) { /* ignore */ }
          }
        }
        records = raw ? JSON.parse(raw) : [];
      } catch (_) {
        records = [];
      }
    }
    state.paraEntries = normalizeParaEntryRecords(records);
    // 旧数据迁移：旧版本在单词注释旁会多出空格，重算段落 key 后同步回写服务端/本地
    let migrated = false;
    if (Array.isArray(records)) {
      records.forEach((it) => {
        if (!it || !it.text) return;
        const text = canonParaText(String(it.text));
        if (it.key !== hashText(text) || String(it.text) !== text) migrated = true;
      });
    }
    // 旧版只把清单存在浏览器 localStorage：首次升级时回写到服务端，之后换电脑也能恢复
    if ((!hasServer && state.paraEntries.length) || (migrated && state.paraEntries.length)) persistParaEntries();
  }

  function findParaBlockByKey(key) {
    if (!key) return null;
    for (const doc of allDocs()) {
      if (!doc || !doc.body) continue;
      const blocks = doc.querySelectorAll('p[data-para-key], blockquote[data-para-key]');
      for (const b of blocks) {
        if (b.dataset.paraKey === key) return b;
      }
    }
    return null;
  }

  function updateTransCount() {
    const n = (state.paraEntries || []).length;
    const cnt = $('#trans-count');
    if (cnt) cnt.textContent = n ? `段落译文（${n}）` : '段落译文';
    const btn = $('#trans-fold-all');
    if (btn) {
      const allCollapsed = n > 0 && state.paraEntries.every((e) => e.collapsed);
      btn.textContent = allCollapsed ? '全部展开' : '全部折叠';
      btn.title = allCollapsed ? '展开全部译文' : '折叠全部译文';
      btn.disabled = n === 0;
    }
  }

  let paraLayoutRaf = 0;
  function scheduleParaLayout() {
    if (paraLayoutRaf) return;
    paraLayoutRaf = requestAnimationFrame(() => {
      paraLayoutRaf = 0;
      layoutParaTrans();
    });
  }

  // 让每段译文的顶部跟随对应原文段落的位置；译文比段落高时依次顺延，避免互相遮挡
  function layoutParaTrans() {
    const body = $('#para-trans-body');
    const pane = $('#rpanel-trans');
    if (!body || !pane || pane.hidden) return;
    const nodes = Array.from(body.querySelectorAll('.para-tr'));
    if (!nodes.length) return;
    const bodyRect = body.getBoundingClientRect();
    if (!bodyRect.height || !bodyRect.width) return;
    const paginated = isPaginated();
    const containerEl = getContainer();
    const viewCr = containerEl ? containerEl.getBoundingClientRect() : null;
    const cr = paginated ? viewCr : null;
    const placed = [];
    nodes.forEach((node) => {
      const key = node.dataset.key;
      const block = findParaBlockByKey(key);
      const frame = block?.ownerDocument?.defaultView?.frameElement;
      if (!block || !block.isConnected || !frame || !frame.isConnected) {
        node.style.display = 'none';
        return;
      }
      const fr = frame.getBoundingClientRect();
      const pr = block.getBoundingClientRect();
      if (paginated) {
        // 双页分页模式：只显示当前可见页范围内的译文（按段落实际视口坐标判断）
        if (cr) {
          const left = fr.left + pr.left;
          const right = left + pr.width;
          const top = fr.top + pr.top;
          const bottom = top + pr.height;
          const visible = right > cr.left + 2 && left < cr.right - 2 && bottom > cr.top + 2 && top < cr.bottom - 2;
          if (!visible) {
            node.style.display = 'none';
            return;
          }
        } else if (!(pr.right > 0 && pr.left < frame.clientWidth && pr.bottom > 0 && pr.top < frame.clientHeight)) {
          node.style.display = 'none';
          return;
        }
      }
      node.style.display = '';
      const absTop = fr.top + pr.top;
      placed.push({ node, absTop, desired: Math.round(absTop - bodyRect.top) });
    });
    placed.sort((a, b) => a.desired - b.desired);
    let cursor = -1e9;
    placed.forEach(({ node, desired }) => {
      const top = Math.max(desired, cursor);
      node.style.top = `${top}px`;
      cursor = top + node.offsetHeight + 6;
    });
    if (viewCr && placed.length) {
      // 视口顶部附近的译文卡片自动高亮，便于知道当前读到哪一段
      let bestKey = '';
      let bestDist = Infinity;
      placed.forEach(({ node, absTop }) => {
        if (absTop < viewCr.top - 90 || absTop > viewCr.bottom - 30) return;
        const d = Math.abs(absTop - (viewCr.top + 24));
        if (d < bestDist) { bestDist = d; bestKey = node.dataset.key || ''; }
      });
      if (bestKey) setActiveTransCard(bestKey);
    }
    // 译文栏可见时，为当前视口附近的译文段落异步建立词汇对齐，供单击高亮
    placed.forEach(({ node }) => {
      if (!node || node.classList.contains('collapsed')) return;
      const r = node.getBoundingClientRect();
      if (!r.height || r.bottom < bodyRect.top - 160 || r.top > bodyRect.bottom + 160) return;
      const entry = paraEntryOf(node.dataset.key);
      if (entry && entry.status === 'done' && entry.result?.text) ensureParaAlignment(entry);
    });
    const hint = body.querySelector('.para-trans-hint');
    if (!placed.length) {
      if (!hint) {
        body.appendChild(el('div', 'side-placeholder para-trans-hint', '已翻译的段落不在当前章节，滚动到对应段落时会自动对齐显示。'));
      }
    } else if (hint) {
      hint.remove();
    }
  }

  // 记录段落所在章节/CFI，供摘要卡在没有加载该章时也能跳转定位
  function paraLocationOf(block) {
    try {
      const view = findViewOfDoc(block.ownerDocument);
      const href = view?.section?.href || '';
      let cfi = '';
      if (view?.contents?.cfiFromNode) {
        try { cfi = view.contents.cfiFromNode(block) || ''; } catch (_) { cfi = ''; }
      }
      let chapter = '';
      const tocItem = href ? findTocItem(href) : null;
      if (tocItem?.label) chapter = tocItem.label;
      if (!chapter) {
        try {
          chapter = String($('#chapter-label')?.textContent || '').trim();
          if (chapter === '尚未打开书籍' || chapter === '正文') chapter = '';
        } catch (_) { chapter = ''; }
      }
      return (href || cfi) ? { href, cfi, chapter } : null;
    } catch (_) {
      return null;
    }
  }

  // 章节归属：优先用目录项（按章节归组），否则退化为按正文文件归组
  function chapterInfoForHref(href, fallbackLabel) {
    const raw = String(href || '').trim();
    if (!raw) return { key: '__unknown__', label: fallbackLabel || '未分章', order: 999999 };
    const item = raw ? findTocItem(raw) : null;
    if (item) {
      const idx = (state.tocFlat || []).findIndex((t) => t.key === item.key);
      return { key: item.key, label: item.label || fallbackLabel || '正文', order: idx < 0 ? 99999 : idx };
    }
    let order = 999999;
    try {
      const spine = state.book?.spine;
      const len = Number(spine?.length) || 0;
      for (let i = 0; i < len; i += 1) {
        const sh = spine.get?.(i)?.href;
        if (sh && sameTocPath(sh, raw)) { order = 100000 + i; break; }
      }
    } catch (_) { /* ignore */ }
    return { key: `href:${tocPathKey(raw)}`, label: fallbackLabel || '正文', order };
  }

  function currentChapterInfo() {
    return chapterInfoForHref(state.currentHref || '', '');
  }

  // ---- 译文摘要卡：汇总已翻译段落，小卡片点选后可跳回对应原文段落 ----
  function transCardSummary(entry) {
    if (entry.status === 'loading') return '正在翻译…';
    if (entry.status === 'error') return '翻译失败，点此重试';
    if (entry.status === 'idle') return '未缓存译文，点此翻译';
    const text = String(entry.result?.text || '').replace(/\s+/g, ' ').trim();
    return text || '（暂无译文）';
  }

  function setActiveTransCard(key) {
    if (state.activeTransCardKey === key) return;
    state.activeTransCardKey = key || '';
    document.querySelectorAll('#trans-cards-list .trans-card').forEach((c) => {
      c.classList.toggle('active', c.dataset.key === state.activeTransCardKey);
    });
  }

  function scrollActiveTransCardIntoView() {
    const list = $('#trans-cards-list');
    const card = list?.querySelector('.trans-card.active');
    if (!list || !card) return;
    const lr = list.getBoundingClientRect();
    const cr = card.getBoundingClientRect();
    if (cr.top < lr.top) list.scrollTop -= (lr.top - cr.top) + 4;
    else if (cr.bottom > lr.bottom) list.scrollTop += (cr.bottom - lr.bottom) + 4;
  }

  // 解析 CFI 为数字路径，用于按原文出现顺序排序摘要卡（同一章节内）
  function cfiOrderKey(cfi) {
    const raw = String(cfi || '').trim();
    if (!raw) return null;
    const body = raw.replace(/^epubcfi\(/, '').replace(/\)$/, '');
    const nums = [];
    body.split('!').forEach((side, si) => {
      const path = side.split(',')[0].replace(/\[[^\]]*\]/g, '');
      if (si > 0) nums.push(-1);
      path.split('/').filter((x) => x !== '').forEach((x) => {
        const n = parseInt(x, 10);
        nums.push(Number.isFinite(n) ? n : 0);
      });
    });
    return nums.length ? nums : null;
  }

  function compareCfiOrder(a, b) {
    const ka = cfiOrderKey(a);
    const kb = cfiOrderKey(b);
    if (!ka || !kb) return null;
    const len = Math.min(ka.length, kb.length);
    for (let i = 0; i < len; i += 1) {
      if (ka[i] !== kb[i]) return ka[i] - kb[i];
    }
    return ka.length - kb.length;
  }

  // 摘要卡排序：按原文段落出现位置；缺少定位信息时退回添加顺序
  function compareTransCardOrder(a, b) {
    const la = a.entry.loc || {};
    const lb = b.entry.loc || {};
    if (la.href && lb.href && tocPathKey(la.href) !== tocPathKey(lb.href)) {
      const oa = chapterInfoForHref(la.href, '').order;
      const ob = chapterInfoForHref(lb.href, '').order;
      if (oa !== ob) return oa - ob;
    }
    const byCfi = compareCfiOrder(la.cfi, lb.cfi);
    if (byCfi !== null && byCfi !== 0) return byCfi;
    return a.idx - b.idx;
  }

  function transCardGroups() {
    const entries = state.paraEntries || [];
    const cur = currentChapterInfo();
    const map = new Map();
    entries.forEach((entry, idx) => {
      const info = chapterInfoForHref(entry.loc?.href || '', entry.loc?.chapter || '');
      let g = map.get(info.key);
      if (!g) {
        g = { key: info.key, label: info.label, order: info.order, entries: [], current: false };
        map.set(info.key, g);
      } else if (g.label === '正文' && info.label && info.label !== '正文') {
        g.label = info.label;
      }
      g.entries.push({ entry, idx });
    });
    const groups = Array.from(map.values());
    groups.forEach((g) => {
      g.current = !!cur.key && g.key === cur.key;
      if (g.current && cur.label && g.label === '正文') g.label = cur.label;
      if (g.current && cur.label) g.label = cur.label;
      // 组内按原文位置排序；idx 保留为翻译添加的先后顺序，供卡片序号标签使用
      g.entries.sort(compareTransCardOrder);
    });
    groups.sort((x, y) => (x.order - y.order) || String(x.key).localeCompare(String(y.key)));
    return groups;
  }

  function toggleTransChapterGroup(key) {
    if (!key) return;
    if (state.transOpenChapters.has(key)) state.transOpenChapters.delete(key);
    else state.transOpenChapters.add(key);
    renderTransCards();
  }

  function pruneTransSelected() {
    const keys = new Set((state.paraEntries || []).map((e) => e.key));
    Array.from(state.transSelected || []).forEach((k) => { if (!keys.has(k)) state.transSelected.delete(k); });
  }

  function updateTransBatchUI() {
    const batch = $('#tc-batch');
    const allChk = $('#tc-check-all');
    const countEl = $('#tc-selected-count');
    const delSel = $('#tc-del-selected');
    const delAll = $('#tc-del-all');
    const entries = state.paraEntries || [];
    pruneTransSelected();
    const selCount = entries.filter((e) => state.transSelected.has(e.key)).length;
    if (batch) batch.hidden = entries.length === 0;
    if (countEl) countEl.textContent = selCount ? `已选 ${selCount} 段` : '';
    if (delSel) {
      delSel.disabled = selCount === 0;
      delSel.textContent = selCount ? `删除所选 (${selCount})` : '删除所选';
    }
    if (delAll) delAll.disabled = entries.length === 0;
    if (allChk) {
      allChk.disabled = entries.length === 0;
      allChk.checked = entries.length > 0 && selCount === entries.length;
      allChk.indeterminate = selCount > 0 && selCount < entries.length;
    }
  }

  function setTransCardSelected(key, on) {
    if (!key) return;
    if (on) state.transSelected.add(key);
    else state.transSelected.delete(key);
    const card = document.querySelector(`#trans-cards-list .trans-card[data-key="${key}"]`);
    if (card) card.classList.toggle('selected', !!on);
    updateTransBatchUI();
  }

  // 删除译文条目的同时清理对应缓存，并保持右侧译文栏、段落「译」按钮状态同步
  function deleteTransEntries(keys) {
    const removedKeys = new Set((keys || []).filter(Boolean));
    if (!removedKeys.size) return;
    clearWordLinkHighlight();
    const removed = (state.paraEntries || []).filter((e) => removedKeys.has(e.key));
    if (!removed.length) return;
    state.paraEntries = (state.paraEntries || []).filter((e) => !removedKeys.has(e.key));
    const stillTexts = new Set(state.paraEntries.map((e) => e.text));
    removed.forEach((e) => {
      if (!stillTexts.has(e.text)) delete state.translations[e.text];
      state.transSelected.delete(e.key);
    });
    if (state.activeTransCardKey && removedKeys.has(state.activeTransCardKey)) state.activeTransCardKey = '';
    if (transEditKey && removedKeys.has(transEditKey)) closeTransEditModal();
    persistParaEntries();
    syncParaButtons();
    renderParaTransPane();
    saveState();
    toast(`已删除 ${removed.length} 段译文`);
  }

  function deleteSelectedTransEntries() {
    const entries = state.paraEntries || [];
    const keys = entries.filter((e) => state.transSelected.has(e.key)).map((e) => e.key);
    if (!keys.length) { toast('请先勾选要删除的译文'); return; }
    const msg = keys.length === entries.length
      ? `确定删除全部 ${keys.length} 段译文？对应段落译文与已保存译文都会被清除，此操作不可恢复。`
      : `确定删除所选的 ${keys.length} 段译文？对应段落译文会被清除，此操作不可恢复。`;
    if (!confirm(msg)) return;
    deleteTransEntries(keys);
  }

  function deleteAllTransEntries() {
    const entries = state.paraEntries || [];
    if (!entries.length) return;
    if (!confirm(`确定删除全部 ${entries.length} 段译文？对应段落译文与已保存译文都会被清除，此操作不可恢复。`)) return;
    deleteTransEntries(entries.map((e) => e.key));
  }

  function openTransEditModal(key) {
    const entry = paraEntryOf(key);
    if (!entry) return;
    transEditKey = key;
    $('#trans-edit-original').textContent = entry.text || '';
    const ta = $('#trans-edit-text');
    ta.value = entry.result?.text || '';
    $('#trans-edit-modal').hidden = false;
    setTimeout(() => {
      try {
        ta.focus();
        ta.setSelectionRange(ta.value.length, ta.value.length);
      } catch (_) { /* ignore */ }
    }, 30);
  }

  function closeTransEditModal() {
    const modal = $('#trans-edit-modal');
    if (modal) modal.hidden = true;
    transEditKey = '';
  }

  function saveTransEditDraft() {
    const entry = paraEntryOf(transEditKey);
    if (!entry) { closeTransEditModal(); return; }
    const ta = $('#trans-edit-text');
    const text = String(ta?.value || '').replace(/\r\n?/g, '\n').trim();
    if (!text) {
      toast('译文不能为空');
      ta?.focus();
      return;
    }
    if (text === String(entry.result?.text || '').trim()) {
      closeTransEditModal();
      return;
    }
    const prev = entry.result || {};
    const result = { text, source: '手动编辑', provider: prev.provider || '', at: Date.now() };
    entry.result = result;
    entry.status = 'done';
    entry.error = '';
    entry.collapsed = false;
    // 写入翻译缓存：重新打开书、刷新页面以及再次显示时都保留手工修改后的译文
    clearWordLinkHighlight();
    state.translations[entry.text] = { ...result };
    persistParaEntries();
    syncParaButtons();
    renderParaTransPane();
    saveState();
    closeTransEditModal();
    toast('译文已保存');
  }

  function renderTransCards() {
    const box = $('#trans-cards');
    const list = $('#trans-cards-list');
    if (!box || !list) return;
    const entries = state.paraEntries || [];
    pruneTransSelected();
    const collapsed = !!state.settings.transCardsCollapsed;
    box.classList.toggle('collapsed', collapsed);
    const toggle = $('#trans-cards-toggle');
    if (toggle) {
      toggle.setAttribute('aria-expanded', collapsed ? 'false' : 'true');
      const caret = toggle.querySelector('.tc-caret');
      if (caret) caret.textContent = collapsed ? '▸' : '▾';
    }
    const count = $('#trans-cards-count');
    if (count) count.textContent = entries.length ? `${entries.length} 段` : '';
    const prevScroll = list.scrollTop;
    list.innerHTML = '';
    if (!entries.length) {
      list.appendChild(el('div', 'tc-empty', '翻译过的段落会在这里生成可点选的摘要卡，点卡片即可跳回原文对应段落。'));
      updateTransBatchUI();
      return;
    }
    const groups = transCardGroups();
    groups.forEach((group) => {
      const isCurrent = !!group.current;
      const isUnknown = group.key === '__unknown__';
      const open = isCurrent || isUnknown || state.transOpenChapters.has(group.key);
      const wrap = el('div', `tc-group${isCurrent ? ' current' : ''}${open ? '' : ' collapsed'}`);
      wrap.dataset.chapterKey = group.key;

      const head = el(isCurrent || isUnknown ? 'div' : 'button', 'tc-group-head');
      if (!isCurrent && !isUnknown) head.type = 'button';
      head.appendChild(el('span', 'tc-group-caret', open || isUnknown ? '▾' : '▸'));
      head.appendChild(el('span', 'tc-group-label', group.label || '正文'));
      if (isCurrent) head.appendChild(el('span', 'tc-group-tag', '当前'));
      head.appendChild(el('span', 'tc-group-count', `${group.entries.length} 段`));
      if (!isCurrent && !isUnknown) {
        head.title = open ? '折叠该章节的译文摘要卡' : '展开该章节的译文摘要卡';
        head.setAttribute('aria-expanded', open ? 'true' : 'false');
        head.onclick = () => toggleTransChapterGroup(group.key);
      }
      wrap.appendChild(head);

      const cardsBox = el('div', 'tc-group-cards');
      group.entries.forEach(({ entry, idx }) => {
        const card = el('div', `trans-card${entry.collapsed ? ' collapsed' : ''}${state.activeTransCardKey === entry.key ? ' active' : ''}${state.transSelected.has(entry.key) ? ' selected' : ''}`);
        card.setAttribute('role', 'button');
        card.tabIndex = 0;
        card.dataset.key = entry.key;

        const row = el('div', 'tc-row');
        const check = el('input', 'tc-check');
        check.type = 'checkbox';
        check.checked = state.transSelected.has(entry.key);
        check.title = '选择此段译文';
        check.setAttribute('aria-label', `选择译文 ${idx + 1}`);
        check.onclick = (e) => e.stopPropagation();
        check.onchange = (e) => {
          e.stopPropagation();
          setTransCardSelected(entry.key, check.checked);
        };
        row.appendChild(check);
        row.appendChild(el('span', 'tc-idx', String(idx + 1).padStart(2, '0')));
        const acts = el('span', 'tc-card-acts');
        const edit = el('button', 'tc-card-act tc-edit', '✎');
        edit.type = 'button';
        edit.title = '手动修改本段译文';
        edit.setAttribute('aria-label', '手动修改本段译文');
        edit.onclick = (e) => { e.stopPropagation(); openTransEditModal(entry.key); };
        const del = el('button', 'tc-card-act tc-del', '×');
        del.type = 'button';
        del.title = '删除本段译文';
        del.setAttribute('aria-label', '删除本段译文');
        del.onclick = (e) => {
          e.stopPropagation();
          if (!confirm('确定删除这段译文？对应段落译文与已保存译文都会被清除，此操作不可恢复。')) return;
          deleteTransEntries([entry.key]);
        };
        acts.append(edit, del);
        row.appendChild(acts);
        card.appendChild(row);

        const full = transCardSummary(entry);
        const summary = full.length > 34 ? `${full.slice(0, 34)}…` : full;
        card.appendChild(el('div', 'tc-text', summary));
        card.title = `${entry.collapsed ? '译文已折叠 · ' : ''}${full.slice(0, 220)}\n点击跳到原文对应段落；✎ 修改译文，× 删除`;
        const activate = () => focusTransEntry(entry.key);
        card.onclick = (e) => {
          if (e.target.closest('.tc-check, .tc-card-act')) return;
          activate();
        };
        card.onkeydown = (e) => {
          if (e.target !== card) return;
          if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); activate(); }
        };
        cardsBox.appendChild(card);
      });
      wrap.appendChild(cardsBox);
      list.appendChild(wrap);
    });
    updateTransBatchUI();
    list.scrollTop = prevScroll;
  }

  // 将某个正文段落滚动到阅读区顶部附近（空闲拖动进度条也复用）
  function scrollReadingBlockToTop(block, topOffset = 56) {
    const c = getContainer();
    if (!block || !block.isConnected || !c) return false;
    const frame = block.ownerDocument?.defaultView?.frameElement;
    if (!frame || !frame.isConnected) return false;
    let fr;
    let pr;
    try {
      fr = frame.getBoundingClientRect();
      pr = block.getBoundingClientRect();
    } catch (_) { return false; }
    if (!pr.width && !pr.height) return false;
    const cr = c.getBoundingClientRect();
    if (isPaginated()) {
      const delta = Number(state.rendition?.manager?.layout?.delta) || cr.width || 1;
      const contentX = fr.left - cr.left + (c.scrollLeft || 0) + pr.left;
      const max = Math.max(0, c.scrollWidth - c.clientWidth);
      const pageX = Math.floor(Math.max(0, contentX) / delta) * delta;
      c.scrollLeft = Math.max(0, Math.min(max, pageX));
    } else {
      const contentY = fr.top - cr.top + (c.scrollTop || 0) + pr.top;
      const max = Math.max(0, c.scrollHeight - c.clientHeight);
      // 目标段落在视口顶部留出约 56px，使右侧对应译文和折叠按钮完整可见
      c.scrollTop = Math.max(0, Math.min(max, contentY - Math.max(0, Number(topOffset) || 0)));
    }
    return true;
  }

  // 将对应原文段落滚动到阅读区顶部附近
  function scrollToParaBlock(key) {
    const block = findParaBlockByKey(key);
    if (!block) return false;
    const moved = scrollReadingBlockToTop(block);
    if (!moved) return false;
    scheduleLocationUpdate();
    scheduleParaLayout();
    return true;
  }

  function flashParaBlock(key) {
    const block = findParaBlockByKey(key);
    if (!block) return;
    block.classList.add('epub-para-flash');
    if (!flashParaBlock._t) flashParaBlock._t = {};
    clearTimeout(flashParaBlock._t[key]);
    flashParaBlock._t[key] = setTimeout(() => {
      try { block.classList.remove('epub-para-flash'); } catch (_) { /* ignore */ }
    }, 1400);
  }

  function flashParaEntry(key) {
    const node = document.querySelector(`#para-trans-body .para-tr[data-key="${key}"]`);
    if (!node) return;
    node.classList.remove('flash');
    void node.offsetWidth;
    node.classList.add('flash');
    clearTimeout(flashParaEntry._t);
    flashParaEntry._t = setTimeout(() => {
      try { node.classList.remove('flash'); } catch (_) { /* ignore */ }
    }, 1400);
  }

  let transFocusToken = 0;

  // 章节未加载时加载目标章节并等待段落出现（连续滚动 / 双页分页都适用）
  async function jumpToEntryLocation(entry, token) {
    const loc = entry.loc || {};
    const targets = [];
    if (loc.cfi) targets.push(loc.cfi);
    if (loc.href) targets.push(loc.href);
    for (const target of targets) {
      try { await state.rendition.display(target); } catch (_) { /* ignore */ }
      if (token !== transFocusToken) return false;
      const deadline = Date.now() + 2600;
      while (Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 200));
        if (token !== transFocusToken) return false;
        allDocs().forEach((doc) => { annotateDoc(doc); refreshParagraphs(doc); });
        if (scrollToParaBlock(entry.key)) return true;
      }
    }
    return false;
  }

  // 点摘要卡：展开该段译文（如已折叠），原文滚动到对应段落并短暂高亮
  async function focusTransEntry(key) {
    const entry = paraEntryOf(key);
    if (!entry) return;
    const token = ++transFocusToken;
    state.activeTransCardKey = key;
    const info = chapterInfoForHref(entry.loc?.href || '', entry.loc?.chapter || '');
    if (info.key && info.key !== '__unknown__') state.transOpenChapters.add(info.key);
    if (entry.collapsed) {
      entry.collapsed = false;
      persistParaEntries();
      syncParaButtons();
    }
    renderParaTransPane();
    let moved = scrollToParaBlock(key);
    if (!moved && entry.loc && (entry.loc.cfi || entry.loc.href)) {
      moved = await jumpToEntryLocation(entry, token);
      if (token !== transFocusToken) return;
      allDocs().forEach((doc) => { annotateDoc(doc); refreshParagraphs(doc); });
      renderParaTransPane();
      if (moved) {
        const aligned = scrollToParaBlock(key);
        if (!aligned) moved = true;
      }
    }
    if (moved) flashParaBlock(key);
    flashParaEntry(key);
    scrollActiveTransCardIntoView();
    if (entry.status !== 'done' && entry.status !== 'loading') {
      await requestEntryTranslation(entry);
      if (token === transFocusToken) {
        flashParaEntry(key);
        setActiveTransCard(key);
      }
      return;
    }
    if (!moved) toast('该段落所在位置暂未加载，已展开右侧译文');
  }

  function renderParaTransPane() {
    const box = $('#para-trans-body');
    if (!box) return;
    const entries = state.paraEntries || [];
    box.innerHTML = '';
    if (!entries.length) {
      box.appendChild(el('div', 'side-placeholder', '点击正文段落末尾的「译」标签，译文会显示在原文右侧，并与原文同步滚动。'));
      updateTransCount();
      renderTransCards();
      return;
    }
    entries.forEach((entry) => {
      const item = el('div', 'para-tr');
      item.dataset.key = entry.key;
      if (entry.collapsed) item.classList.add('collapsed');

      if (entry.status === 'done' && entry.result?.text) {
        const play = el('button', 'para-tr-play', '▶');
        play.type = 'button';
        play.dataset.entryKey = entry.key;
        play.title = '朗读本段译文';
        play.setAttribute('aria-label', '朗读本段译文');
        play.onclick = (e) => {
          e.stopPropagation();
          toggleTranslationReading(entry.key);
        };
        item.appendChild(play);
      }

      const retry = el('button', 'para-tr-retry', '↻');
      retry.type = 'button';
      retry.title = `用当前引擎重新翻译本段（${providerLabel()}）`;
      retry.setAttribute('aria-label', '重新翻译本段');
      retry.onclick = (e) => {
        e.stopPropagation();
        retranslateEntry(entry.key);
      };
      item.appendChild(retry);

      const fold = el('button', 'para-tr-fold', '−');
      fold.type = 'button';
      fold.title = '折叠本段译文';
      fold.setAttribute('aria-label', '折叠本段译文');
      fold.onclick = (e) => {
        e.stopPropagation();
        setParaEntryCollapsed(entry.key, true);
      };
      item.appendChild(fold);

      const mini = el('button', 'para-tr-mini', '译文已折叠 · 点击展开');
      mini.type = 'button';
      mini.onclick = () => setParaEntryCollapsed(entry.key, false);
      item.appendChild(mini);

      const txt = el('div', 'para-tr-text');
      if (entry.status === 'loading') {
        txt.classList.add('loading');
        txt.textContent = '正在翻译…';
      } else if (entry.status === 'error') {
        txt.classList.add('error');
        txt.textContent = entry.error || '翻译失败，请点击本段「译」重试';
      } else if (entry.status === 'idle') {
        txt.classList.add('error');
        txt.textContent = '译文未缓存，点击本段「译」重新翻译';
      } else {
        renderTransText(txt, entry);
      }
      item.appendChild(txt);
      box.appendChild(item);
    });
    updateTransCount();
    renderTransCards();
    layoutParaTrans();
    syncInlineReadButtons();
    updateReadBarUI();
  }

  // ---------------------------------------------------------------- 点词联动译文高亮
  // 机器翻译没有词对齐数据：这里用「原文单词的词典中文释义」在译文中做最长匹配，
  // 建立轻量词汇锚点。点原文单词 → 高亮译文对应词；点译文词 → 高亮原文对应单词。
  const GLOSS_SKIP_TERMS = new Set(['一个', '这个', '那个', '这些', '那些', '我们', '你们', '他们', '它们', '什么', '怎么', '可以', '已经', '正在', '以及', '或者', '如果', '但是', '因为', '所以', '然后', '而且', '并且', '不是', '没有', '就是', '还是', '只是', '这样', '那样']);

  function extractGlossTerms(translation) {
    const out = new Set();
    String(translation || '').split('\n').forEach((line) => {
      let s = line.replace(/^\s*(?:[a-z]{1,6}\.\s*)+/i, '');
      s = s.replace(/[（(][^）)]*[）)]/g, ' ');
      s = s.replace(/[【\[][^】\]]*[】\]]/g, ' ');
      s.split(/[,，;；、/|\\…]+/).forEach((part) => {
        const t = part.replace(/[A-Za-z0-9\s.·'"“”‘’\-_:]+/g, '').trim();
        if (!/^[\u4e00-\u9fff]+$/.test(t)) return;
        if (t.length < 2 || t.length > 10) return; // 单字释义歧义太大，不参与匹配
        if (GLOSS_SKIP_TERMS.has(t)) return;
        out.add(t);
      });
    });
    return Array.from(out);
  }

  function paraWordTokens(text) {
    const out = [];
    const re = /[\p{L}]+(?:['’\-][\p{L}]+)*/gu;
    let m;
    while ((m = re.exec(String(text || ''))) !== null) {
      const key = wordKey(m[0]);
      if (!key || key.length < 2 || EN_STOPWORDS.has(key)) continue;
      if (!/^[a-z][a-z'\-]*$/.test(key)) continue;
      out.push({ key, raw: m[0], index: m.index });
    }
    return out;
  }

  // 近似语句段对齐：机器翻译会换词/改写，精确词典匹配不到的单词，
  // 按「原文小句 ↔ 译文小句」的比例位置定位到所在语句段，方便长译文里的快速定位。
  const EN_BOUNDARY_ABBR = new Set(['mr', 'mrs', 'ms', 'dr', 'prof', 'sr', 'jr', 'st', 'vs', 'etc', 'eg', 'ie', 'no', 'fig', 'vol', 'ch', 'pp', 'ed', 'eds', 'inc', 'ltd', 'co', 'corp', 'dept', 'univ', 'approx', 'jan', 'feb', 'mar', 'apr', 'jun', 'jul', 'aug', 'sep', 'sept', 'oct', 'nov', 'dec', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun', 'mt', 'ft', 'gen', 'gov', 'sen', 'rep', 'capt', 'col', 'lt', 'sgt', 'rev', 'hon', 'pres']);

  function unitWeight(text) {
    const t = String(text || '').replace(/\s+/g, '');
    return Math.max(1, t.length);
  }

  // 把 [start, end) 文本按句子/小句标点切成连续区间（含标点本身）
  function splitUnits(text, start, end, kind) {
    const str = String(text || '');
    const s = Math.max(0, start | 0);
    const e = Math.min(str.length, end | 0);
    if (e <= s) return [];
    const out = [];
    const push = (a, b) => {
      if (b <= a) return;
      const slice = str.slice(a, b);
      out.push({ start: a, end: b, weight: unitWeight(slice), text: slice });
    };
    const isClause = kind === 'enClause' || kind === 'zhClause';
    const isZh = kind === 'zhSent' || kind === 'zhClause';
    let cursor = s;
    if (isClause) {
      const re = isZh ? /[，、；：,;:—–]+/g : /[,;:—–]+/g;
      const body = str.slice(s, e);
      re.lastIndex = 0;
      let m;
      while ((m = re.exec(body)) !== null) {
        let b = s + m.index + m[0].length;
        while (b < e && /["'”’」』）)\]]/.test(str[b])) b += 1;
        push(cursor, b);
        cursor = b;
      }
      push(cursor, e);
      return out;
    }
    const re = isZh
      ? /[。！？!?…]+["'”’」』）)\]]*|\n+/g
      : /[.!?]+["'”’»)\]]*|\n+/g;
    const body = str.slice(s, e);
    re.lastIndex = 0;
    let m;
    while ((m = re.exec(body)) !== null) {
      const abs = s + m.index;
      const b = abs + m[0].length;
      if (m[0][0] === '.') {
        const before = str.slice(s, abs);
        const pm = before.match(/([A-Za-z][A-Za-z.]*)$/);
        const prev = pm ? pm[1].replace(/\./g, '').toLowerCase() : '';
        if (prev && EN_BOUNDARY_ABBR.has(prev)) continue;
        let k = b;
        while (k < e && /\s/.test(str[k])) k += 1;
        const nextCh = str[k] || '';
        if (nextCh && /[a-z0-9]/.test(nextCh)) continue; // 小数/网址/缩写
      }
      push(cursor, b);
      cursor = b;
    }
    push(cursor, e);
    return out;
  }

  // 单调按权重比例把 src 单元映射到 dst 单元区间（只做大致定位）
  function alignUnitRanges(srcWeights, dstWeights) {
    const n = srcWeights.length;
    const m = dstWeights.length;
    if (!n || !m) return [];
    if (n === 1) return [{ d0: 0, d1: m }];
    if (m === 1) return srcWeights.map(() => ({ d0: 0, d1: 1 }));
    const totalS = srcWeights.reduce((a, b) => a + b, 0) || 1;
    const totalD = dstWeights.reduce((a, b) => a + b, 0) || 1;
    const dCum = [];
    let acc = 0;
    dstWeights.forEach((w) => { acc += w; dCum.push(acc); });
    const bounds = [0];
    let sAcc = 0;
    for (let i = 0; i < n - 1; i += 1) {
      sAcc += srcWeights[i];
      const target = (sAcc / totalS) * totalD;
      const prev = bounds[bounds.length - 1];
      let best = Math.min(m - 1, Math.max(prev, 1));
      let bestDiff = Infinity;
      for (let j = Math.max(1, prev); j <= m - 1; j += 1) {
        const diff = Math.abs(dCum[j - 1] - target);
        if (diff < bestDiff) { bestDiff = diff; best = j; }
      }
      bounds.push(best);
    }
    bounds.push(m);
    const out = [];
    for (let i = 0; i < n; i += 1) {
      let d0 = bounds[i];
      let d1 = bounds[i + 1];
      if (d1 <= d0) {
        if (d0 < m) d1 = d0 + 1;
        else { d0 = m - 1; d1 = m; }
      }
      out.push({ d0, d1 });
    }
    return out;
  }

  // 生成按译文小句划分、互不重叠的近似段：{ t0, t1, s0, s1 }
  function buildParaSegments(srcText, zhText) {
    const src = String(srcText || '');
    const zh = String(zhText || '');
    if (!src.trim() || !zh.trim()) return [];
    const sSents = splitUnits(src, 0, src.length, 'enSent');
    const zSents = splitUnits(zh, 0, zh.length, 'zhSent');
    if (!sSents.length || !zSents.length) return [];
    const sentMap = alignUnitRanges(sSents.map((u) => u.weight), zSents.map((u) => u.weight));
    const byTarget = new Map();
    const addTargetClause = (clause, s0, s1) => {
      const cur = byTarget.get(clause.start);
      if (!cur) {
        byTarget.set(clause.start, { t0: clause.start, t1: clause.end, s0, s1 });
      } else {
        cur.s0 = Math.min(cur.s0, s0);
        cur.s1 = Math.max(cur.s1, s1);
        cur.t1 = Math.max(cur.t1, clause.end);
      }
    };
    sSents.forEach((sSent, si) => {
      const map = sentMap[si];
      if (!map) return;
      const sClauses = splitUnits(src, sSent.start, sSent.end, 'enClause');
      const tClauses = [];
      for (let j = map.d0; j < map.d1 && j < zSents.length; j += 1) {
        splitUnits(zh, zSents[j].start, zSents[j].end, 'zhClause').forEach((c) => tClauses.push(c));
      }
      if (!sClauses.length || !tClauses.length) return;
      const clauseMap = alignUnitRanges(sClauses.map((u) => u.weight), tClauses.map((u) => u.weight));
      clauseMap.forEach((cm, ci) => {
        const sc = sClauses[ci];
        if (!sc) return;
        for (let ti = cm.d0; ti < cm.d1 && ti < tClauses.length; ti += 1) {
          addTargetClause(tClauses[ti], sc.start, sc.end);
        }
      });
    });
    return Array.from(byTarget.values()).sort((a, b) => a.t0 - b.t0);
  }

  function alignCacheKey(entry) {
    return `${entry?.key || ''}\u0000${entry?.result?.text || ''}`;
  }

  function transAlignmentCached(entry) {
    if (!entry || !entry.result?.text) return null;
    return alignCache.get(alignCacheKey(entry)) || null;
  }

  async function fetchDictBatchLocal(keys) {
    const out = {};
    for (let i = 0; i < keys.length; i += 100) {
      const chunk = keys.slice(i, i + 100);
      try {
        const data = await api('/api/dict/batch', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ words: chunk }),
        });
        Object.assign(out, data?.results || {});
      } catch (_) { /* 忽略，未匹配的词不高亮 */ }
    }
    return out;
  }

  async function computeParaAlignment(entry) {
    const zh = String(entry?.result?.text || '');
    const tokens = paraWordTokens(entry?.text || '');
    const uniqueKeys = Array.from(new Set(tokens.map((t) => t.key)));
    const segments = buildParaSegments(entry?.text || '', zh);
    if (!zh || !uniqueKeys.length) return { terms: [], byKey: new Map(), segments };
    const defs = await fetchDictBatchLocal(uniqueKeys);
    const raw = [];
    const seenPair = new Set();
    uniqueKeys.forEach((key) => {
      const info = defs[key];
      if (!info || !info.translation) return;
      extractGlossTerms(info.translation).forEach((term) => {
        if (!zh.includes(term)) return;
        const pairKey = `${key}\u0000${term}`;
        if (seenPair.has(pairKey)) return;
        seenPair.add(pairKey);
        let from = 0;
        let count = 0;
        while (count < 8) {
          const idx = zh.indexOf(term, from);
          if (idx < 0) break;
          raw.push({ start: idx, end: idx + term.length, key });
          from = idx + term.length;
          count += 1;
        }
      });
    });
    // 位置靠前、长度更长的优先；完全相同的区间合并多个英文词，重叠的短匹配丢弃
    raw.sort((a, b) => a.start - b.start || (b.end - b.start) - (a.end - a.start));
    const terms = [];
    raw.forEach((m) => {
      const last = terms[terms.length - 1];
      if (last && m.start < last.end) {
        if (m.start === last.start && m.end === last.end && !last.keys.includes(m.key)) last.keys.push(m.key);
        return;
      }
      terms.push({ start: m.start, end: m.end, text: zh.slice(m.start, m.end), keys: [m.key] });
    });
    const byKey = new Map();
    terms.forEach((t, i) => {
      t.keys.forEach((k) => {
        if (!byKey.has(k)) byKey.set(k, []);
        byKey.get(k).push(i);
      });
    });
    return { terms, byKey, segments };
  }

  function ensureParaAlignment(entry) {
    if (!entry || entry.status !== 'done' || !entry.result?.text) return Promise.resolve(null);
    const ck = alignCacheKey(entry);
    if (alignCache.has(ck)) return Promise.resolve(alignCache.get(ck));
    if (alignPending.has(ck)) return alignPending.get(ck);
    const p = computeParaAlignment(entry).then((align) => {
      alignPending.delete(ck);
      alignCache.set(ck, align);
      // 对齐完成后重绘该段译文，把可点击的对应词汇包成 span
      const row = document.querySelector(`#para-trans-body .para-tr[data-key=${JSON.stringify(entry.key)}] .para-tr-text`);
      if (row && row.isConnected) renderTransText(row, entry);
      return align;
    }).catch(() => {
      alignPending.delete(ck);
      return null;
    });
    alignPending.set(ck, p);
    return p;
  }

  function applyTransHighlight(txt, entry) {
    if (!txt) return;
    const active = wordLinkActive && entry && wordLinkActive.paraKey === entry.key ? wordLinkActive : null;
    const keySet = active && !active.approx ? new Set(active.keys || []) : null;
    const segSet = active && active.approx ? new Set(active.approxSegs || []) : null;
    txt.querySelectorAll('.tr-term').forEach((span) => {
      let hit = false;
      let picked = false;
      if (keySet && keySet.size) {
        const spanKeys = String(span.dataset.keys || '').split('\n').filter(Boolean);
        hit = spanKeys.some((k) => keySet.has(k));
        picked = hit && active.token != null && Number(span.dataset.token) === Number(active.token);
      }
      span.classList.toggle('hl', hit);
      span.classList.toggle('hl-picked', picked);
    });
    txt.querySelectorAll('.tr-seg').forEach((span) => {
      span.classList.toggle('approx-hl', !!segSet && segSet.has(Number(span.dataset.seg)));
    });
  }

  function transTermsInRange(terms, start, end) {
    const out = [];
    for (let i = 0; i < terms.length; i += 1) {
      const t = terms[i];
      if (!t || t.end <= start) continue;
      if (t.start >= end) break;
      if (t.end > start && t.start < end) out.push({ t, idx: i });
    }
    return out;
  }

  function appendTextWithTerms(parent, text, start, end, terms) {
    let cursor = start;
    transTermsInRange(terms, start, end).forEach(({ t, idx }) => {
      const ts = Math.max(start, t.start);
      const te = Math.min(end, t.end);
      if (te <= ts || ts < cursor) return;
      if (ts > cursor) parent.appendChild(document.createTextNode(text.slice(cursor, ts)));
      const span = document.createElement('span');
      span.className = 'tr-term';
      span.dataset.token = String(idx);
      span.dataset.keys = (t.keys || []).join('\n');
      span.textContent = text.slice(ts, te);
      span.title = '单击可在原文中高亮对应的单词';
      parent.appendChild(span);
      cursor = te;
    });
    if (cursor < end) parent.appendChild(document.createTextNode(text.slice(cursor, end)));
  }

  function renderTransText(txt, entry) {
    if (!txt || !entry) return;
    const text = String(entry.result?.text || '');
    const align = transAlignmentCached(entry);
    txt.textContent = '';
    if (!text) return;
    const terms = align?.terms || [];
    const segments = align?.segments || [];
    if (!segments.length) {
      appendTextWithTerms(txt, text, 0, text.length, terms);
      applyTransHighlight(txt, entry);
      return;
    }
    let cursor = 0;
    segments.forEach((seg, i) => {
      const s = Math.max(cursor, Math.min(text.length, seg.t0));
      const e = Math.max(s, Math.min(text.length, seg.t1));
      if (s > cursor) txt.appendChild(document.createTextNode(text.slice(cursor, s)));
      if (e > s) {
        const span = document.createElement('span');
        span.className = 'tr-seg';
        span.dataset.seg = String(i);
        appendTextWithTerms(span, text, s, e, terms);
        txt.appendChild(span);
      }
      cursor = Math.max(cursor, e);
    });
    if (cursor < text.length) txt.appendChild(document.createTextNode(text.slice(cursor)));
    applyTransHighlight(txt, entry);
  }

  function clearTransLinkHighlights() {
    document.querySelectorAll('#para-trans-body .tr-term.hl, #para-trans-body .tr-term.hl-picked').forEach((span) => {
      span.classList.remove('hl', 'hl-picked');
    });
    document.querySelectorAll('#para-trans-body .tr-seg.approx-hl').forEach((span) => {
      span.classList.remove('approx-hl');
    });
  }

  // 高亮定位后，把右侧译文中被标记的词汇/语句段滚动到可见区域（滚动原文容器，译文栏与其同步）
  function revealTransElement(el) {
    const body = document.querySelector('#para-trans-body');
    if (!body || !el || !el.isConnected) return;
    const br = body.getBoundingClientRect();
    if (!br.height || !br.width) return;
    const r = el.getBoundingClientRect();
    const margin = 28;
    let dy = 0;
    if (r.top < br.top + margin) dy = r.top - (br.top + margin);
    else if (r.bottom > br.bottom - margin) dy = r.bottom - (br.bottom - margin);
    if (!dy) return;
    const c = getContainer();
    if (!c || isPaginated()) return;
    const max = Math.max(0, c.scrollHeight - c.clientHeight);
    const next = Math.max(0, Math.min(max, (c.scrollTop || 0) + dy));
    if (Math.abs(next - (c.scrollTop || 0)) < 1) return;
    c.scrollTop = next;
    scheduleParaLayout();
    scheduleLocationUpdate();
  }

  function revealActiveTransLink(entry) {
    if (!entry) return;
    requestAnimationFrame(() => {
      const row = document.querySelector(`#para-trans-body .para-tr[data-key=${JSON.stringify(entry.key)}] .para-tr-text`);
      if (!row) return;
      const el = row.querySelector('.tr-term.hl-picked, .tr-term.hl, .tr-seg.approx-hl');
      if (el) revealTransElement(el);
    });
  }

  // 点击原文点词时，把点击位置换算成它在段落纯文本里的近似字符偏移
  function sourceOffsetNearEvent(block, ev, paraText, rawWord) {
    let approx = -1;
    try {
      const doc = block?.ownerDocument;
      if (doc && ev && Number.isFinite(ev.clientX) && Number.isFinite(ev.clientY)) {
        let caretNode = null;
        let caretOffset = 0;
        if (doc.caretRangeFromPoint) {
          const r = doc.caretRangeFromPoint(ev.clientX, ev.clientY);
          if (r) { caretNode = r.startContainer; caretOffset = r.startOffset; }
        } else if (doc.caretPositionFromPoint) {
          const p = doc.caretPositionFromPoint(ev.clientX, ev.clientY);
          if (p) { caretNode = p.offsetNode; caretOffset = p.offset; }
        }
        if (caretNode && block.contains(caretNode)) {
          const before = doc.createRange();
          before.setStart(block, 0);
          before.setEnd(caretNode, caretOffset);
          let raw = '';
          const skipTags = new Set(['RT', 'SCRIPT', 'STYLE', 'SUP', 'BUTTON', 'BR', 'HR']);
          const walk = (node) => {
            if (node.nodeType === 3) {
              if (node === caretNode) {
                raw += (node.nodeValue || '').slice(0, caretOffset);
                return true;
              }
              if (before.comparePoint(node, 0) <= 0) raw += node.nodeValue || '';
              return false;
            }
            if (node.nodeType !== 1) return false;
            const tag = node.tagName;
            if (skipTags.has(tag)) {
              if (tag === 'SUP' || tag === 'BR' || tag === 'HR') raw += ' ';
              return false;
            }
            const cls = node.classList;
            if (cls && (cls.contains('epub-gloss') || cls.contains('epub-para-trans') || cls.contains('epub-para-btn') || cls.contains('epub-para-play'))) return false;
            for (let i = 0; i < node.childNodes.length; i += 1) {
              if (walk(node.childNodes[i])) return true;
            }
            return false;
          };
          walk(block);
          approx = canonParaText(raw).length;
        }
      }
    } catch (_) { approx = -1; }
    const text = String(paraText || '');
    const word = String(rawWord || '').trim();
    if (!text || !word) return -1;
    const occurrences = [];
    try {
      const esc = word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const re = new RegExp(`(^|[^\\p{L}])${esc}(?=$|[^\\p{L}])`, 'giu');
      let m;
      while ((m = re.exec(text)) !== null) {
        const at = m.index + (m[1] ? m[1].length : 0);
        occurrences.push(at);
        if (re.lastIndex <= at) re.lastIndex = at + 1;
      }
    } catch (_) { return -1; }
    if (!occurrences.length) return -1;
    if (approx >= 0) {
      let best = occurrences[0];
      let bestD = Infinity;
      occurrences.forEach((at) => {
        const d = Math.abs(at - approx);
        if (d < bestD) { bestD = d; best = at; }
      });
      return best;
    }
    return occurrences[0];
  }

  function approxSegmentIndexes(align, srcOffset) {
    const segs = align?.segments || [];
    if (!segs.length || srcOffset < 0) return [];
    const hit = [];
    segs.forEach((sg, i) => {
      if (srcOffset >= sg.s0 && srcOffset < sg.s1) hit.push(i);
    });
    if (hit.length) return hit;
    let bestD = Infinity;
    let nearest = [];
    segs.forEach((sg, i) => {
      const d = srcOffset < sg.s0 ? sg.s0 - srcOffset : srcOffset >= sg.s1 ? srcOffset - sg.s1 + 1 : 0;
      if (d < bestD) { bestD = d; nearest = [i]; }
      else if (d === bestD) nearest.push(i);
    });
    return bestD <= 4 ? nearest : [];
  }

  function clearSourceWordHighlights() {
    if (sourceHlSpans.length) {
      sourceHlSpans.forEach((span) => {
        if (!span?.parentNode) return;
        span.parentNode.replaceChild(span.ownerDocument.createTextNode(span.textContent || ''), span);
      });
    }
    sourceHlSpans = [];
    (sourceHlBlocks || []).forEach((block) => {
      try { if (block?.isConnected) block.normalize(); } catch (_) { /* ignore */ }
    });
    sourceHlBlocks = [];
  }

  function clearWordLinkHighlight() {
    clearTransLinkHighlights();
    clearSourceWordHighlights();
    wordLinkActive = null;
    wordLinkSeq += 1;
  }

  // 在原文段落中临时包裹高亮匹配的单词（不改变文字内容与段落 key）
  function highlightSourceWords(block, keys, opts = {}) {
    clearSourceWordHighlights();
    if (!block || !block.isConnected || !keys?.length) return 0;
    const className = opts.className || 'epub-word-hl';
    const maxTotal = Math.max(1, Number(opts.limit) || 24);
    const keySet = new Set(keys.map((k) => wordKey(k)).filter(Boolean));
    if (!keySet.size) return 0;
    const doc = block.ownerDocument;
    const walker = doc.createTreeWalker(block, NodeFilter.SHOW_TEXT, {
      acceptNode(n) {
        if (!n.nodeValue || !/[\p{L}]/u.test(n.nodeValue)) return NodeFilter.FILTER_REJECT;
        const p = n.parentElement;
        if (!p) return NodeFilter.FILTER_REJECT;
        if (p.closest('.epub-gloss, .epub-para-trans, .epub-para-btn, .epub-para-play, .epub-word-hl, .epub-word-hl-approx, script, style, button, rt, sup')) return NodeFilter.FILTER_REJECT;
        return NodeFilter.FILTER_ACCEPT;
      },
    });
    const nodes = [];
    while (walker.nextNode()) nodes.push(walker.currentNode);
    const re = /[\p{L}]+(?:['’\-][\p{L}]+)*/gu;
    let count = 0;
    for (const node of nodes) {
      if (count >= maxTotal) break;
      const text = node.nodeValue || '';
      const hits = [];
      re.lastIndex = 0;
      let m;
      while ((m = re.exec(text)) !== null) {
        const key = wordKey(m[0]);
        if (!keySet.has(key)) continue;
        hits.push({ start: m.index, end: m.index + m[0].length });
        if (hits.length >= 10) break;
      }
      if (!hits.length) continue;
      const frag = doc.createDocumentFragment();
      let last = 0;
      for (const h of hits) {
        if (h.start > last) frag.appendChild(doc.createTextNode(text.slice(last, h.start)));
        const span = doc.createElement('span');
        span.className = className;
        span.textContent = text.slice(h.start, h.end);
        sourceHlSpans.push(span);
        frag.appendChild(span);
        last = h.end;
        count += 1;
      }
      if (last < text.length) frag.appendChild(doc.createTextNode(text.slice(last)));
      node.parentNode.replaceChild(frag, node);
    }
    if (count && !sourceHlBlocks.includes(block)) sourceHlBlocks.push(block);
    return count;
  }

  // 反查原文后，如果高亮的原文单词/小句不在当前视口内，自动滚动阅读区到可见位置
  function revealSourceHighlight(block) {
    const el = block?.querySelector('.epub-word-hl, .epub-word-hl-approx');
    if (!el || !el.isConnected) return;
    const c = getContainer();
    const frame = block.ownerDocument?.defaultView?.frameElement;
    if (!c || !frame || isPaginated()) return;
    try {
      const fr = frame.getBoundingClientRect();
      const er = el.getBoundingClientRect();
      const cr = c.getBoundingClientRect();
      const top = fr.top + er.top;
      const bottom = top + er.height;
      const margin = 56;
      let dy = 0;
      if (top < cr.top + margin) dy = top - (cr.top + margin);
      else if (bottom > cr.bottom - margin) dy = bottom - (cr.bottom - margin);
      if (!dy) return;
      const max = Math.max(0, c.scrollHeight - c.clientHeight);
      const next = Math.max(0, Math.min(max, (c.scrollTop || 0) + dy));
      if (Math.abs(next - (c.scrollTop || 0)) < 1) return;
      c.scrollTop = next;
      scheduleParaLayout();
      scheduleLocationUpdate();
    } catch (_) { /* ignore */ }
  }

  // 单击原文单词：若当前段有译文，优先高亮译文中对应的精确词汇；
  // 该词被换译/改写时，退化为高亮它所在的译文小语句段，便于长文定位。
  async function linkSourceWordToTranslation(block, rawWord, ev) {
    const key = wordKey(rawWord);
    const paraKey = block?.dataset?.paraKey || '';
    const entry = paraKey ? paraEntryOf(paraKey) : null;
    if (!key || isPhraseKey(key) || !entry || entry.status !== 'done' || !entry.result?.text) {
      clearWordLinkHighlight();
      return;
    }
    const seq = ++wordLinkSeq;
    clearTransLinkHighlights();
    clearSourceWordHighlights();
    wordLinkActive = null;
    const align = await ensureParaAlignment(entry);
    if (seq !== wordLinkSeq) return;
    const hits = align?.byKey?.get(key) || [];
    let active;
    if (hits.length) {
      active = { paraKey: entry.key, keys: [key], token: null, approx: false, approxSegs: [] };
    } else {
      const srcOffset = sourceOffsetNearEvent(block, ev, entry.text || '', rawWord);
      const segIdxs = approxSegmentIndexes(align, srcOffset);
      if (!segIdxs.length) return;
      active = { paraKey: entry.key, keys: [], token: null, approx: true, approxSegs: segIdxs };
    }
    wordLinkActive = active;
    // 原文被点的单词/小句同步高亮，形成两侧同时标记
    if (active.approx) {
      const seg = (align?.segments || [])[active.approxSegs[0]];
      const srcSlice = seg ? String(entry.text || '').slice(seg.s0, seg.s1) : '';
      let srcKeys = Array.from(new Set(paraWordTokens(srcSlice).map((t) => t.key)));
      if (!srcKeys.length) {
        const rawWords = srcSlice.match(/[A-Za-z]+(?:['’\-][A-Za-z]+)*/g) || [];
        srcKeys = Array.from(new Set(rawWords.map((w) => wordKey(w)).filter(Boolean)));
      }
      if (!srcKeys.includes(key)) srcKeys.push(key);
      highlightSourceWords(block, srcKeys, { className: 'epub-word-hl-approx', limit: 36 });
    } else {
      highlightSourceWords(block, [key]);
    }
    if (entry.collapsed) {
      entry.collapsed = false;
      persistParaEntries();
      renderParaTransPane();
      syncParaButtons();
      revealActiveTransLink(entry);
      return;
    }
    const row = document.querySelector(`#para-trans-body .para-tr[data-key=${JSON.stringify(entry.key)}] .para-tr-text`);
    if (row) {
      renderTransText(row, entry);
      revealActiveTransLink(entry);
    }
  }

  // 单击译文词汇：高亮原文段落中对应的单词
  function activateTranslationToken(entry, align, tokenIdx) {
    const term = align?.terms?.[tokenIdx];
    if (!term) return;
    const keys = term.keys.slice();
    wordLinkSeq += 1; // 取消尚未完成的原文点词异步定位
    clearTransLinkHighlights();
    clearSourceWordHighlights();
    wordLinkActive = { paraKey: entry.key, keys, token: tokenIdx, approx: false, approxSegs: [] };
    const row = document.querySelector(`#para-trans-body .para-tr[data-key=${JSON.stringify(entry.key)}] .para-tr-text`);
    if (row) renderTransText(row, entry);
    const block = findParaBlockByKey(entry.key);
    const n = block ? highlightSourceWords(block, keys) : 0;
    if (!n) toast('原文中未找到对应单词');
    else requestAnimationFrame(() => revealSourceHighlight(block));
  }

  // 单击译文小句（非精确词汇）：按近似语句段高亮原文对应小句
  function activateTranslationSegment(entry, align, segIdx) {
    const seg = align?.segments?.[segIdx];
    if (!seg) return;
    const srcSlice = String(entry.text || '').slice(seg.s0, seg.s1);
    let keys = Array.from(new Set(paraWordTokens(srcSlice).map((t) => t.key)));
    if (!keys.length) {
      // 小句里只有停用词/短词时，退化为该小句的全部英文词，保证仍有可见反馈
      const rawWords = srcSlice.match(/[A-Za-z]+(?:['’\-][A-Za-z]+)*/g) || [];
      keys = Array.from(new Set(rawWords.map((w) => wordKey(w)).filter(Boolean)));
    }
    if (!keys.length) return;
    wordLinkSeq += 1;
    clearTransLinkHighlights();
    clearSourceWordHighlights();
    wordLinkActive = { paraKey: entry.key, keys: [], token: null, approx: true, approxSegs: [segIdx] };
    const row = document.querySelector(`#para-trans-body .para-tr[data-key=${JSON.stringify(entry.key)}] .para-tr-text`);
    if (row) renderTransText(row, entry);
    const block = findParaBlockByKey(entry.key);
    const n = block ? highlightSourceWords(block, keys, { className: 'epub-word-hl-approx', limit: 36 }) : 0;
    if (!n) toast('原文中未找到对应语句');
    else requestAnimationFrame(() => revealSourceHighlight(block));
  }

  async function handleParaTransClick(ev) {
    const target = ev.target?.nodeType === 1 ? ev.target : ev.target?.parentElement;
    if (!target) return;
    if (target.closest('button, a')) return;
    const txt = target.closest('.para-tr-text');
    if (!txt) return;
    const row = txt.closest('.para-tr');
    const entry = row ? paraEntryOf(row.dataset.key) : null;
    if (!entry || entry.status !== 'done' || !entry.result?.text) return;
    if (txt.classList.contains('loading') || txt.classList.contains('error')) return;
    const focusBlock = findParaBlockByKey(entry.key);
    if (focusBlock && focusBlock.isConnected) readFocusBlock = focusBlock;

    const termEl = target.closest('.tr-term');
    if (termEl && txt.contains(termEl)) {
      const align = transAlignmentCached(entry);
      const idx = Number(termEl.dataset.token);
      if (align && Number.isInteger(idx) && align.terms?.[idx]) {
        ev.stopPropagation();
        activateTranslationToken(entry, align, idx);
        return;
      }
    }
    // 直接点在非精确词的译文小句上：按语句段反查原文对应小句
    const segEl = target.closest('.tr-seg');
    if (segEl && txt.contains(segEl)) {
      const align = transAlignmentCached(entry);
      const segIdx = Number(segEl.dataset.seg);
      if (align && Number.isInteger(segIdx) && align.segments?.[segIdx]) {
        ev.stopPropagation();
        activateTranslationSegment(entry, align, segIdx);
        return;
      }
    }
    // 点在对齐词之外或对齐尚未生成：按点击字符位置找最近的对应词
    let offset = -1;
    try {
      let caret = null;
      if (document.caretRangeFromPoint) caret = document.caretRangeFromPoint(ev.clientX, ev.clientY);
      else if (document.caretPositionFromPoint) {
        const p = document.caretPositionFromPoint(ev.clientX, ev.clientY);
        if (p) {
          caret = document.createRange();
          caret.setStart(p.offsetNode, p.offset);
          caret.collapse(true);
        }
      }
      if (caret && txt.contains(caret.startContainer)) {
        const r = document.createRange();
        r.setStart(txt, 0);
        r.setEnd(caret.startContainer, caret.startOffset);
        offset = r.toString().length;
      }
    } catch (_) { offset = -1; }
    if (offset < 0) return;
    ev.stopPropagation();
    const seq = ++wordLinkSeq;
    const align = await ensureParaAlignment(entry);
    if (seq !== wordLinkSeq) return;
    const terms = align?.terms || [];
    const idx = terms.findIndex((t) => offset >= t.start && offset < t.end);
    if (idx >= 0) {
      const rowTxt = document.querySelector(`#para-trans-body .para-tr[data-key=${JSON.stringify(entry.key)}] .para-tr-text`);
      if (rowTxt) renderTransText(rowTxt, entry);
      activateTranslationToken(entry, align, idx);
      return;
    }
    // 没有精确词对齐：按点击位置所在译文小句高亮原文对应小句
    const segs = align?.segments || [];
    let segIdx = segs.findIndex((sg) => offset >= sg.t0 && offset < sg.t1);
    if (segIdx < 0 && segs.length) {
      let bestD = Infinity;
      segs.forEach((sg, i) => {
        const d = offset < sg.t0 ? sg.t0 - offset : offset >= sg.t1 ? offset - sg.t1 + 1 : 0;
        if (d < bestD) { bestD = d; segIdx = i; }
      });
      if (bestD > 2) segIdx = -1;
    }
    if (segIdx >= 0) activateTranslationSegment(entry, align, segIdx);
    else clearWordLinkHighlight();
  }

  // 手动折叠/展开单段译文：只是折叠，不删除；其他段译文保持不变
  function setParaEntryCollapsed(key, collapsed) {
    const entry = paraEntryOf(key);
    if (!entry) return;
    const next = !!collapsed;
    if (!!entry.collapsed === next) return;
    entry.collapsed = next;
    persistParaEntries();
    renderParaTransPane();
    syncParaButtons();
    if (!next && entry.status !== 'done' && entry.status !== 'loading') {
      requestEntryTranslation(entry);
    }
  }

  // 设置里统一折叠/展开全部译文
  function setAllTransCollapsed(collapsed) {
    if (!state.paraEntries || !state.paraEntries.length) {
      toast('还没有段落译文');
      return;
    }
    state.paraEntries.forEach((e) => { e.collapsed = !!collapsed; });
    persistParaEntries();
    renderParaTransPane();
    syncParaButtons();
  }

  async function requestEntryTranslation(entry, opts = {}) {
    if (!entry) return;
    if (!opts.force) {
      const saved = savedTranslationOf(entry.text);
      if (saved) {
        entry.status = 'done';
        entry.result = saved;
        entry.error = '';
        persistParaEntries();
        renderParaTransPane();
        syncParaButtons();
        return;
      }
    }
    entry.status = 'loading';
    entry.error = '';
    renderParaTransPane();
    const result = await translateCached(entry.text, { force: !!opts.force });
    if (result && result.text && !result.error) {
      entry.status = 'done';
      entry.result = result;
      entry.error = '';
      persistParaEntries();
      saveState();
    } else {
      entry.status = 'error';
      entry.error = result?.error || '翻译失败，请稍后重试';
    }
    renderParaTransPane();
    syncParaButtons();
  }

  // 使用当前翻译引擎重新翻译某一段（切换在线/本地引擎后可手动刷新个别段落）
  async function retranslateEntry(key) {
    const entry = paraEntryOf(key);
    if (!entry || entry.status === 'loading') return;
    entry.collapsed = false;
    await requestEntryTranslation(entry, { force: true });
    if (entry.status === 'done') flashParaEntry(key);
  }

  // 展开右侧栏并切到「译文」栏（必要时触发阅读区重排并保持阅读位置）
  function showTransPanel() {
    if (!state.settings.rightCollapsed && state.rightTab === 'trans') return false;
    const anchor = state.currentBookId ? captureReadingAnchor() : null;
    if (state.settings.rightCollapsed) {
      state.settings.rightCollapsed = false;
      saveState();
    }
    applyRightTabDom('trans');
    applyPanelLayout();
    if (anchor) relayoutAfterPanelToggle(anchor);
    return true;
  }

  // 点击段落末尾「译」：首次点击新增一段译文，再次点击折叠/展开该段；不清除其他段落译文
  async function toggleParagraph(block) {
    if (!block) return;
    const text = paragraphText(block);
    if (!text) return;
    const key = hashText(text);
    let entry = paraEntryOf(key);
    if (entry) {
      if (!entry.loc) {
        entry.loc = paraLocationOf(block);
        persistParaEntries();
      }
      const panelVisible = state.rightTab === 'trans' && !state.settings.rightCollapsed;
      if (!panelVisible) {
        // 译文已存在但当前不在「译文」栏：先切过去展示，保持该段展开
        showTransPanel();
        if (entry.collapsed) {
          entry.collapsed = false;
          persistParaEntries();
        }
        renderParaTransPane();
        syncParaButtons();
        if (entry.status !== 'done' && entry.status !== 'loading') await requestEntryTranslation(entry);
        return;
      }
      const nextCollapsed = !entry.collapsed;
      entry.collapsed = nextCollapsed;
      persistParaEntries();
      renderParaTransPane();
      syncParaButtons();
      if (!nextCollapsed && entry.status !== 'done' && entry.status !== 'loading') {
        await requestEntryTranslation(entry);
      }
      return;
    }

    entry = { key, text, status: 'loading', result: null, error: '', collapsed: false, loc: paraLocationOf(block) };
    state.paraEntries.push(entry);
    persistParaEntries();

    showTransPanel();
    renderParaTransPane();
    syncParaButtons();
    await requestEntryTranslation(entry);
  }

  // ---------------------------------------------------------------- context & position
  function plainTextOf(block) {
    if (!block) return '';
    try {
      // 逐节点拼接原始文本，不在文本节点之间额外插入空格：
      // 正文单词加注释后会把段落拆成更多文本节点，若按节点补空格会改变
      // 段落文本与 key（如 “word , who”），导致已保存译文无法匹配显示。
      let out = '';
      const skipTags = new Set(['RT', 'SCRIPT', 'STYLE', 'SUP', 'BUTTON']);
      const walk = (node) => {
        if (node.nodeType === 3) { out += node.nodeValue; return; }
        if (node.nodeType !== 1) return;
        const tag = node.tagName;
        if (tag === 'SUP') { out += ' '; return; }
        if (skipTags.has(tag)) return;
        const cls = node.classList;
        if (cls && (cls.contains('epub-gloss') || cls.contains('epub-para-trans') || cls.contains('epub-para-btn') || cls.contains('epub-para-play'))) return;
        if (cls && cls.contains('epub-word')) { out += node.textContent; return; }
        if (tag === 'BR' || tag === 'HR') { out += ' '; return; }
        const children = node.childNodes;
        for (let i = 0; i < children.length; i++) walk(children[i]);
      };
      walk(block);
      return out.replace(/\s+/g, ' ').trim();
    } catch (_) {
      return String(block.textContent || '').replace(/\s+/g, ' ').trim();
    }
  }

  function getContextSentence(node, word) {
    try {
      const el = node?.nodeType === 1 ? node : node?.parentElement;
      const block = el?.closest('p, li, h1, h2, h3, h4, blockquote, div')
        || el?.parentElement || el?.ownerDocument?.body;
      const text = plainTextOf(block);
      const parts = text.match(/[^.!?。！？]+[.!?。！？]*/g) || [text];
      const found = parts.find((s) => word && s.toLowerCase().includes(word.toLowerCase()));
      return (found || parts[0] || text).trim().slice(0, 320);
    } catch (_) {
      return '';
    }
  }

  function viewportRectOf(node) {
    const r = node && typeof node.getBoundingClientRect === 'function'
      ? node.getBoundingClientRect()
      : node;
    if (!r) return null;
    const ownerFrame = node?.ownerDocument?.defaultView?.frameElement;
    const f = (ownerFrame && ownerFrame.isConnected ? ownerFrame : getIframe())?.getBoundingClientRect();
    if (!f) return null;
    return {
      left: f.left + r.left,
      right: f.left + r.right,
      top: f.top + r.top,
      bottom: f.top + r.bottom,
      width: r.right - r.left,
      height: r.bottom - r.top,
    };
  }

  function paneRect() { return $('#reading-pane').getBoundingClientRect(); }

  function placeFloating(node, pos, gap = 8) {
    if (!pos) return;
    const pane = paneRect();
    const w = node.offsetWidth || 300;
    const h = node.offsetHeight || 120;
    let left = pos.left - pane.left;
    let top = pos.bottom - pane.top + gap;
    if (left + w > pane.width - 10) left = pane.width - w - 10;
    if (pos.top - pane.top - h - gap > 0 && top + h > pane.height - 10) {
      top = pos.top - pane.top - h - gap;
    }
    node.style.left = `${Math.max(8, left)}px`;
    node.style.top = `${Math.max(8, Math.min(top, pane.height - h - 8))}px`;
  }

  // 词典小框定位：围绕当前段落寻找完全落在段落之外的空白（下 / 上 / 右 / 左），
  // 优先保证不遮挡正在查的单词与整段正文，避免影响双击与划选。
  function placeWordPopover(node, blockRect) {
    if (!blockRect) return;
    const pane = paneRect();
    if (!pane.width || !pane.height) return;
    const pad = 8;
    const gap = 8;
    const W = pane.width;
    const H = pane.height;
    const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
    const bl = clamp(blockRect.left - pane.left, 0, W);
    const br = clamp(blockRect.right - pane.left, 0, W);
    const bt = clamp(blockRect.top - pane.top, 0, H);
    const bb = clamp(blockRect.bottom - pane.top, 0, H);

    node.style.width = '';
    node.style.maxHeight = '';
    node.style.left = '0px';
    node.style.top = '0px';
    const wantW = Math.min(node.offsetWidth || 380, Math.max(160, W - pad * 2));
    const wantH = Math.min(node.offsetHeight || 220, Math.max(120, H - pad * 2));

    // 四块位于段落之外的空白区域（阅读区坐标）
    const regions = [
      { key: 'below', x: pad, y: bb + gap, w: W - pad * 2, h: H - pad - (bb + gap), order: 0 },
      { key: 'above', x: pad, y: pad, w: W - pad * 2, h: bt - gap - pad, order: 1 },
      { key: 'right', x: br + gap, y: pad, w: W - pad - (br + gap), h: H - pad * 2, order: 2 },
      { key: 'left', x: pad, y: pad, w: bl - gap - pad, h: H - pad * 2, order: 3 },
    ];

    const MIN_W = 132;
    const MIN_H = 92;
    let best = null;
    let bestScore = -Infinity;
    regions.forEach((r) => {
      if (r.w < MIN_W || r.h < MIN_H) return;
      const cw = Math.min(wantW, r.w);
      const ch = Math.min(wantH, r.h);
      const cover = (cw * ch) / Math.max(1, wantW * wantH);
      const fitBonus = (cw >= wantW && ch >= wantH) ? 0.22 : 0;
      // 同等条件下略偏好下方 / 上方，横向空间足够时再选左右两侧
      const score = cover + fitBonus - r.order * 0.03;
      if (score > bestScore) {
        bestScore = score;
        best = { ...r, cw };
      }
    });

    if (!best) {
      // 极端情况：段落几乎占满整个阅读区。把浮框缩到最小并尽量贴近段落边缘，减少遮挡
      const fallback = regions.slice().sort((a, b) => (b.w * b.h) - (a.w * a.h))[0];
      best = { ...fallback, cw: Math.max(150, Math.min(wantW, Math.max(fallback.w, 150))) };
    }

    const cw = Math.round(Math.max(140, Math.min(best.cw || wantW, W - pad * 2)));
    const maxH = Math.round(Math.max(80, Math.min(best.h || (H - pad * 2), H - pad * 2)));
    let left;
    if (best.key === 'right') left = br + gap;
    else if (best.key === 'left') left = bl - gap - cw;
    else left = bl; // 下方 / 上方：与段落左边缘对齐
    left = clamp(left, pad, Math.max(pad, W - pad - cw));

    node.style.width = cw < 379 ? `${cw}px` : '';
    node.style.maxHeight = `${maxH}px`;
    node.style.overflowY = 'auto';
    node.style.left = `${Math.round(left)}px`;

    // 应用宽度后实际高度可能因换行变化，重新量一次再做上下定位
    const actualH = Math.min(maxH, Math.max(40, node.offsetHeight || wantH));
    let top;
    if (best.key === 'below') top = bb + gap;
    else if (best.key === 'above') top = bt - gap - actualH;
    else top = bt + ((bb - bt) - actualH) / 2;
    top = clamp(top, pad, Math.max(pad, H - pad - actualH));
    node.style.top = `${Math.round(top)}px`;
  }

  // ---------------------------------------------------------------- word lookup / popover
  function libreBaseUrl() {
    return String(state.settings.libreUrl || '').trim() || 'http://127.0.0.1:5000';
  }

  function myMemoryEmail() {
    return String(state.settings.translateEmail || '').trim().slice(0, 200);
  }

  function translateProvider() {
    const p = state.settings.translateProvider || 'auto';
    return ['auto', 'google', 'sogou', 'local'].includes(p) ? p : 'auto';
  }

  function setTranslateProvider(value) {
    const v = ['auto', 'google', 'sogou', 'local'].includes(value) ? value : 'auto';
    if (translateProvider() === v) { syncTranslateUI(); return; }
    state.settings.translateProvider = v;
    syncTranslateUI();
    saveState();
    const names = {
      auto: '在线 API（MyMemory → 搜狗 → Google 自动备用）',
      google: '在线 API（Google 非官方优先）',
      sogou: '搜狗翻译（网页匿名接口优先）',
      local: '本地引擎（LibreTranslate / Argos）',
    };
    toast(`翻译引擎已切换为：${names[v]}`);
    if (v === 'local') checkLibreStatus({ silent: true });
  }

  function providerLabel() {
    const p = translateProvider();
    return p === 'local' ? '本地引擎'
      : p === 'google' ? 'Google 备用'
      : p === 'sogou' ? '搜狗翻译'
      : '在线 API（自动备用）';
  }

  function syncTranslateUI() {
    const p = translateProvider();
    const sel = $('#set-translate');
    if (sel) sel.value = p;
    const eng = $('#trans-engine');
    if (eng) eng.value = p;
    const input = $('#set-libre-url');
    if (input && document.activeElement !== input) input.value = libreBaseUrl();
    const mmEmail = $('#set-mymemory-email');
    if (mmEmail && document.activeElement !== mmEmail) mmEmail.value = myMemoryEmail();
    const mmSetting = $('#mm-email-setting');
    if (mmSetting) mmSetting.hidden = p === 'local';
  }

  async function checkLibreStatus(opts = {}) {
    const statusEl = $('#libre-status');
    const url = libreBaseUrl();
    if (statusEl) { statusEl.textContent = '检测中…'; statusEl.className = 'libre-status'; }
    try {
      const r = await api(`/api/libre/status?url=${encodeURIComponent(url)}`);
      if (r && r.ok) {
        const langs = Array.isArray(r.languages) ? r.languages : [];
        // LibreTranslate 可能返回 zh 或 zh-Hans / zh-Hant
        const hasZh = langs.some((c) => /^zh/i.test(String(c || '')));
        if (statusEl) {
          statusEl.textContent = hasZh || !langs.length ? '可用' : '已连接（未检测到中文模型）';
          statusEl.className = `libre-status ${hasZh || !langs.length ? 'ok' : 'err'}`;
        }
        if (!opts.silent) toast(hasZh || !langs.length ? '本地引擎可用' : '已连接 LibreTranslate，但未检测到中文（zh）语言包');
      } else {
        const msg = r?.error || '无法连接';
        if (statusEl) { statusEl.textContent = `不可用：${msg}`; statusEl.className = 'libre-status err'; }
        if (!opts.silent) toast(`本地引擎不可用：${msg}`);
      }
    } catch (err) {
      const msg = err?.message || String(err);
      if (statusEl) { statusEl.textContent = `不可用：${msg}`; statusEl.className = 'libre-status err'; }
      if (!opts.silent) toast(`本地引擎不可用：${msg}`);
    }
  }

  async function translateCached(text, opts = {}) {
    const q = String(text || '').replace(/\s+/g, ' ').trim();
    if (!q) return { text: '', source: '' };
    const provider = translateProvider();
    if (!opts.force) {
      const saved = savedTranslationOf(q);
      if (saved) return saved;
    }
    const pendingKey = `${opts.force ? 'force:' : ''}${provider}:${q}`;
    if (trPending.has(pendingKey)) return trPending.get(pendingKey);
    const p = (async () => {
      try {
        const payload = { q, provider };
        if (provider === 'local') payload.libreUrl = libreBaseUrl();
        else if (myMemoryEmail()) payload.email = myMemoryEmail();
        if (opts.force) payload.force = true;
        const result = await api('/api/translate', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        });
        if (result && result.text && !result.error) {
          state.translations[q] = {
            text: result.text,
            source: result.source || '',
            provider,
            at: Date.now(),
          };
          saveState();
        }
        return result || { text: '', error: '翻译失败' };
      } catch (err) {
        return { text: '', error: err.message || String(err) };
      } finally {
        trPending.delete(pendingKey);
      }
    })();
    trPending.set(pendingKey, p);
    return p;
  }

  async function fetchPhraseInfo(raw) {
    const key = wordKey(raw);
    let info;
    try {
      info = await fetchWord(key);
    } catch (_) {
      info = { word: key, found: false, sources: [], translation: '', definition: '', phonetic: '' };
    }
    if (!info || typeof info !== 'object') info = { word: key, found: false, sources: [] };
    if (!normalizeMeaning(info.translation)) {
      const tr = await translateCached(key);
      if (tr && tr.text) {
        info = {
          ...info,
          word: info.word || key,
          translation: tr.text,
          found: true,
          sources: [...new Set([...(info.sources || []), tr.source || '翻译'])],
        };
      }
    }
    return info;
  }

  async function fetchWord(word, force = false) {
    const key = wordKey(word);
    if (!force && wordCache.has(key)) return wordCache.get(key);
    const online = state.settings.onlineDict ? '1' : '0';
    const info = await api(`/api/dict?q=${encodeURIComponent(key)}&online=${online}`);
    // 在线词典偶发失败时不要把“未收录”长期缓存，下次点词还能重试
    if (info.found !== false || !online) wordCache.set(key, info);
    return info;
  }

  function tagPills(info) {
    const pills = [];
    const tags = String(info.tag || '').split(/\s+/).filter(Boolean);
    tags.slice(0, 4).forEach((t) => pills.push(TAG_NAMES[t] || t.toUpperCase()));
    if (Number(info.oxford)) pills.push('牛津3000');
    if (Number(info.collins)) pills.push(`柯林斯 ${'★'.repeat(Math.min(5, Number(info.collins)))}`);
    if (Number(info.frq) && Number(info.frq) < 20000) pills.push(`常用词 #${info.frq}`);
    else if (Number(info.bnc) && Number(info.bnc) < 20000) pills.push(`BNC #${info.bnc}`);
    if (info.matchType && info.matchType !== 'exact') pills.push('词形还原');
    return pills;
  }

  function fillWordCard(pop, info, word, pos, context, opts = {}) {
    pop.innerHTML = '';
    const key = wordKey(word);
    const saved = !!state.vocab[key];
    const online = info.online || {};
    const displayWord = info.word || word;
    const localDefs = String(info.definition || '')
      .split('\n')
      .map((s) => s.trim())
      .filter(Boolean)
      .slice(0, 6)
      .map((text) => ({ pos: '', text: text.length > 320 ? `${text.slice(0, 320)}…` : text }));
    const defs = (online.definitions && online.definitions.length)
      ? online.definitions
      : ((info.onlineDefinitions && info.onlineDefinitions.length) ? info.onlineDefinitions : localDefs);

    const head = el('div', 'wp-head');
    head.appendChild(el('span', 'wp-word', displayWord));
    pop.appendChild(head);

    // 音标：优先展示在线返回的英美双音标，其次本地音标
    const phoneRow = el('div', 'wp-phones');
    const phones = online.phones || {};
    const accent = state.settings.accent === 'uk' ? 'uk' : 'us';
    if (phones.us || phones.uk) {
      if (phones.us) phoneRow.appendChild(el('span', `wp-phone${accent === 'us' ? ' on' : ''}`, `美 /${phones.us}/`));
      if (phones.uk) phoneRow.appendChild(el('span', `wp-phone${accent === 'uk' ? ' on' : ''}`, `英 /${phones.uk}/`));
    } else if (info.phonetic) {
      phoneRow.appendChild(el('span', 'wp-phone on', `/${String(info.phonetic).replace(/^\/+|\/+$/g, '')}/`));
    }
    if (phoneRow.childNodes.length) pop.appendChild(phoneRow);

    const pills = tagPills(info);
    if (pills.length) {
      const row = el('div', 'wp-tags');
      pills.forEach((p) => row.appendChild(el('span', 'tag-pill', p)));
      pop.appendChild(row);
    }

    const zh = normalizeMeaning(info.translation);
    if (zh) {
      pop.appendChild(el('div', 'wp-zh', zh));
    } else if (defs.length) {
      pop.appendChild(el('div', 'wp-zh', defs.slice(0, 3).map((d) => `${d.pos ? `${d.pos}. ` : ''}${d.text}`).join('\n')));
    } else if (info.found === false) {
      pop.appendChild(el('div', 'wp-empty', `本地词库与在线词典均未收录「${displayWord}」，可在下方在线词典中继续查看。`));
    } else {
      pop.appendChild(el('div', 'wp-empty', '暂无释义，可点击下方在线词典查看。'));
    }

    if (zh && defs.length) {
      const sec = el('div', 'wp-section');
      sec.appendChild(el('div', 'wp-label', '英文释义'));
      const box = el('div', 'wp-en');
      box.textContent = defs.slice(0, 4).map((d) => `${d.pos ? `${d.pos}. ` : ''}${d.text}`).join('\n');
      sec.appendChild(box);
      pop.appendChild(sec);
    }

    const examples = online.examples || [];
    if (examples.length) {
      const sec = el('div', 'wp-section');
      sec.appendChild(el('div', 'wp-label', '例句'));
      examples.slice(0, 2).forEach((ex) => {
        const item = el('div', 'wp-example');
        item.appendChild(el('div', 'wp-example-en', ex.en));
        if (ex.zh) item.appendChild(el('div', 'wp-example-zh', ex.zh));
        sec.appendChild(item);
      });
      pop.appendChild(sec);
    }

    if (online.forms) pop.appendChild(el('div', 'wp-forms', `词形：${online.forms}`));
    if (context) pop.appendChild(el('div', 'wp-context', context));

    // 释义来源
    const sourceNames = (info.sources && info.sources.length ? info.sources : [info.source]).filter(Boolean);
    const sourceRow = el('div', 'wp-source');
    if (sourceNames.length) sourceRow.appendChild(el('span', '', `释义来源：${sourceNames.join(' · ')}`));
    pop.appendChild(sourceRow);

    // 在线词典链接（欧路词典 + 其它常用词典）
    const links = el('div', 'wp-links');
    const onlineLinks = [
      ['欧路词典', `https://dict.eudic.net/dicts/en/${encodeURIComponent(displayWord)}`],
      ['有道词典', `https://dict.youdao.com/result?word=${encodeURIComponent(displayWord)}&lang=en`],
      ['必应词典', `https://cn.bing.com/dict/search?q=${encodeURIComponent(displayWord)}`],
    ];
    for (const [label, href] of onlineLinks) {
      const a = el('a', '', label);
      a.href = href;
      a.target = '_blank';
      a.rel = 'noopener';
      links.appendChild(a);
    }
    pop.appendChild(links);

    // 拼写相近/在线词典给出的候选词
    const suggestions = (info.suggestions || []).filter((s) => s && s.toLowerCase() !== key);
    if (suggestions.length) {
      const box = el('div', 'wp-suggest');
      box.appendChild(el('span', '', info.found === false ? '试试：' : '相近词：'));
      suggestions.slice(0, 5).forEach((s) => {
        const b = el('button', '', s);
        b.type = 'button';
        b.onclick = () => {
          if (opts.side) showSideLookup(s);
          else showWordPopover(s, pos, context, { analyze: opts.analyze !== false });
        };
        box.appendChild(b);
      });
      pop.appendChild(box);
    }

    const foot = el('div', 'wp-foot');
    const speakBtn = el('button', 'btn ghost', '朗读');
    speakBtn.onclick = () => speakWord(info.word || word);
    foot.appendChild(speakBtn);

    const vocabBtn = el('button', 'btn primary', saved ? '从生词本移除' : '加入生词本');
    vocabBtn.onclick = async () => {
      if (saved) {
        await removeWord(key);
      } else {
        let addInfo = info;
        if (isPhraseKey(key) && !normalizeMeaning(addInfo.translation)) {
          const tr = await translateCached(key);
          if (tr && tr.text) addInfo = { ...addInfo, translation: tr.text };
        }
        await addWord(key, addInfo, context);
      }
      refreshWordViews(key);
      if (state.sideDict && state.sideDict.key === key) analyzeWord(key, info, context);
    };
    foot.appendChild(vocabBtn);

    const copy = el('button', 'btn ghost', '复制释义');
    copy.onclick = () => {
      const text = zh || defs.map((d) => d.text).join('\n');
      navigator.clipboard?.writeText(`${displayWord} ${info.phonetic || online.phonetic || ''}\n${text}`).then(
        () => toast('释义已复制'), () => toast('复制失败')
      );
    };
    foot.appendChild(copy);
    pop.appendChild(foot);

    if (!opts.side) {
      pop.hidden = false;
      if (pos) placeWordPopover(pop, pos);
    }
  }

  function renderPopover(info, word, pos, context) {
    const key = wordKey(word);
    state.popoverState = { info, key, pos, context };
    fillWordCard($('#word-popover'), info, key, pos, context, { pos, popover: true });
  }

  function renderSideDict(info, word, context) {
    const key = wordKey(word);
    if (!key) return;
    state.sideDict = { info, key, context };
    fillWordCard($('#side-dict'), info, key, null, context, { side: true });
  }

  function refreshWordViews(key) {
    const k = key || '';
    const pop = $('#word-popover');
    if (state.popoverState && !pop.hidden && (!k || state.popoverState.key === k)) {
      const ps = state.popoverState;
      renderPopover(ps.info, ps.key, ps.pos, ps.context);
    }
    if (state.sideDict && (!k || state.sideDict.key === k)) {
      const sd = state.sideDict;
      fillWordCard($('#side-dict'), sd.info, sd.key, null, sd.context, { side: true });
    }
  }

  // 单击查词：在段落外侧显示词典小框；右侧栏同步内容但保持原选项卡与折叠状态，不强制跳转到词典
  async function showWordPopover(word, pos, context, opts = {}) {
    const key = wordKey(word);
    if (!key) return;
    const token = ++popoverSeq;
    const pop = $('#word-popover');
    state.popoverWord = key;
    state.popoverState = null;
    pop.innerHTML = '';
    pop.appendChild(el('div', 'wp-loading', `正在查询「${key}」…`));
    pop.hidden = false;
    pop.style.maxHeight = '';
    placeWordPopover(pop, pos);

    const sideBox = $('#side-dict');
    if (sideBox) {
      sideBox.innerHTML = '';
      sideBox.appendChild(el('div', 'side-placeholder', `正在查询「${key}」…`));
    }

    try {
      const info = (opts.phrase || isPhraseKey(key)) ? await fetchPhraseInfo(key) : await fetchWord(key);
      if (token !== popoverSeq) return;
      renderPopover(info, key, pos, context || '');
      if (sideBox) renderSideDict(info, key, context || '');
      if (opts.analyze !== false) analyzeWord(key, info, context || '');
    } catch (err) {
      if (token !== popoverSeq) return;
      pop.innerHTML = '';
      pop.appendChild(el('div', 'wp-empty', `查询失败：${err?.message || err}`));
      placeWordPopover(pop, pos);
    }
  }

  async function showSideLookup(raw, opts = {}) {
    const key = wordKey(raw);
    if (!key) return;
    // 仅显式查词（工具栏 / 划选查词 / 词典栏搜索）才切换并展开词典栏；单击查词保持原选项卡
    if (opts.keepTab !== true) {
      if (state.settings.rightCollapsed) setPanelCollapsed('right', false);
      switchRightTab('dict');
    }
    const box = $('#side-dict');
    box.innerHTML = '';
    box.appendChild(el('div', 'side-placeholder', `正在查询「${key}」…`));
    try {
      const info = (opts.phrase || isPhraseKey(key)) ? await fetchPhraseInfo(key) : await fetchWord(key);
      renderSideDict(info, key, opts.context || '');
      if (opts.analyze !== false) analyzeWord(key, info, opts.context || '');
    } catch (err) {
      box.innerHTML = '';
      box.appendChild(el('div', 'side-placeholder', `查询失败：${err.message}`));
    }
  }

  function hidePopover() {
    popoverSeq += 1;
    clearWordLinkHighlight();
    $('#word-popover').hidden = true;
    $('#word-popover').style.maxHeight = '';
    state.popoverWord = '';
    state.popoverState = null;
  }

  // ---------------------------------------------------------------- vocabulary
  async function addWord(key, info, context) {
    if (state.vocab[key]) return;
    state.vocab[key] = {
      word: info.word || key,
      translation: normalizeMeaning(info.translation || info.definition || '') || '暂无释义',
      phonetic: info.phonetic || '',
      context: context || '',
      bookId: state.currentBookId,
      cfi: state.currentCfi,
      addedAt: Date.now(),
      source: (info.sources || [info.source]).filter(Boolean).join(', '),
      stage: 0,
      reps: 0,
      lapses: 0,
      dueAt: Date.now() + REVIEW_INTERVALS[0],
      lastReviewedAt: 0,
      mastered: false,
    };
    vocabVersion += 1;
    markAllNow();
    renderVocab();
    updateReviewBadge();
    refreshWordViews(key);
    saveState();
  }

  async function removeWord(key) {
    if (!state.vocab[key]) return;
    delete state.vocab[key];
    state.selected?.delete?.(key);
    vocabVersion += 1;
    unmarkWord(key);
    renderVocab();
    updateReviewBadge();
    refreshWordViews(key);
    saveState();
  }

  // 双击正文单词：不在生词本则加入并标注，已在则移出并取消标注
  async function toggleWord(rawWord, context, pos, opts = {}) {
    const word = wordKey(rawWord);
    if (!word) return;
    if (state.vocab[word]) {
      await removeWord(word);
      toast(`已从生词本移除「${word}」`);
      if (state.popoverWord === word) hidePopover();
      return;
    }
    const phrase = opts.phrase || isPhraseKey(word);
    if (phrase) {
      try {
        if (readAloud.active) {
          if (!readAloud.paused) speakText(word, 'en-US', { queue: true });
        } else {
          speakText(word);
        }
      } catch (_) { /* ignore */ }
    } else {
      // 在用户手势内先发音，再查询并入库（本地词库命中时几乎瞬时完成）
      speakWord(word);
    }
    let info;
    if (phrase) {
      info = await fetchPhraseInfo(word);
    } else {
      try {
        info = await fetchWord(word);
      } catch (err) {
        info = { word, phonetic: '', translation: '', definition: '', source: '' };
        console.warn('查词失败，使用占位词条', err);
      }
      if (!normalizeMeaning(info.translation)) {
        try {
          const tr = await translateCached(word);
          if (tr && tr.text) {
            info = { ...info, translation: tr.text, found: true, sources: [...new Set([...(info.sources || []), tr.source || '翻译'])] };
          }
        } catch (_) { /* ignore */ }
      }
    }
    await addWord(word, info, context);
    toast(phrase ? `已加入生词本并标注短语「${word}」` : `已加入生词本并标注「${word}」`);
    refreshWordViews(word);
  }

  // 双击后拖动划选短语 → 查询并加入生词本、加下划线与注释（已在生词本则移除）
  async function togglePhraseFromSelection(rawText, context, pos) {
    const key = wordKey(rawText);
    if (!key) return;
    const words = key.split(' ').filter(Boolean);
    if (words.length < 2) {
      await toggleWord(key, context, pos);
      return;
    }
    if (key.length > 120 || words.length > 20) {
      toast('选中的内容太长，请划选一小段短语');
      return;
    }
    await toggleWord(key, context, pos, { phrase: true });
  }

  // 批量删除选中的生词
  async function deleteSelectedWords() {
    const keys = Array.from(state.selected || []).filter((k) => state.vocab[k]);
    if (!keys.length) {
      toast('请先勾选要删除的单词');
      return;
    }
    if (!confirm(`确定删除选中的 ${keys.length} 个生词？正文中的下划线与注释也会一并取消。`)) return;
    for (const key of keys) {
      delete state.vocab[key];
      state.selected.delete(key);
    }
    vocabVersion += 1;
    markAllNow();
    renderVocab();
    saveState();
    toast(`已删除 ${keys.length} 个生词`);
  }

  function updateVocabBatchUI(shownKeys = shownVocabKeys) {
    const all = $('#vocab-check-all');
    const delBtn = $('#btn-del-selected');
    const count = $('#vocab-selected-count');
    const selected = Array.from(state.selected || []).filter((k) => state.vocab[k]);
    if (count) count.textContent = selected.length ? `已选 ${selected.length} 词` : '';
    if (delBtn) {
      delBtn.disabled = selected.length === 0;
      delBtn.textContent = selected.length ? `删除所选 (${selected.length})` : '删除所选';
    }
    if (all) {
      const shown = shownKeys.filter((k) => state.vocab[k]);
      const selectedShown = shown.filter((k) => state.selected.has(k)).length;
      all.checked = shown.length > 0 && selectedShown === shown.length;
      all.indeterminate = selectedShown > 0 && selectedShown < shown.length;
      all.disabled = shown.length === 0;
    }
  }

  function renderVocab() {
    updateReviewBadge();
    const list = $('#vocab-list');
    list.innerHTML = '';
    const entries = Object.entries(state.vocab).sort((a, b) => (b[1].addedAt || 0) - (a[1].addedAt || 0));
    const filter = ($('#vocab-search').value || '').trim().toLowerCase();
    const shown = filter ? entries.filter(([k, v]) => k.includes(filter) || String(v.translation).includes(filter)) : entries;
    shownVocabKeys = shown.map(([k]) => k);
    $('#vocab-count').textContent = entries.length;
    $('#vocab-count-2').textContent = entries.length;

    // 清理已不存在的勾选项
    Array.from(state.selected || []).forEach((k) => { if (!state.vocab[k]) state.selected.delete(k); });
    updateVocabBatchUI(shownVocabKeys);

    if (!shown.length) {
      list.appendChild(el('div', 'vocab-empty', entries.length ? '没有匹配的生词。' : '生词本还是空的。\n在正文中双击单词即可收录。'));
      return;
    }
    for (const [key, v] of shown) {
      const item = el('div', `vocab-item${state.selected.has(key) ? ' selected' : ''}`);

      const check = el('input', 'vi-check');
      check.type = 'checkbox';
      check.checked = state.selected.has(key);
      check.title = '勾选后可批量删除';
      check.setAttribute('aria-label', `选择生词 ${v.word || key}`);
      check.onchange = () => {
        if (check.checked) state.selected.add(key);
        else state.selected.delete(key);
        item.classList.toggle('selected', check.checked);
        updateVocabBatchUI(shownVocabKeys);
      };
      item.appendChild(check);

      const body = el('div', 'vi-body');
      const head = el('div', 'vi-head');
      head.appendChild(el('span', 'vi-word', v.word || key));
      if (v.phonetic) head.appendChild(el('span', 'vi-phonetic', `/${String(v.phonetic).replace(/^\/+|\/+$/g, '')}/`));
      body.appendChild(head);
      body.appendChild(el('div', 'vi-zh', normalizeMeaning(v.translation).slice(0, 180)));
      if (v.context) body.appendChild(el('div', 'vi-context', v.context));
      const reviewState = reviewStatusOf(v);
      body.appendChild(el('div', `vi-review${reviewState.due ? ' due' : ''}${reviewState.mastered ? ' mastered' : ''}`, reviewState.text));

      const actions = el('div', 'vi-actions');
      const speakBtn = el('button', '', '发音');
      speakBtn.onclick = () => speakWord(v.word || key);
      const locateBtn = el('button', '', '定位');
      locateBtn.onclick = () => {
        if (v.bookId && v.bookId !== state.currentBookId) openBook(v.bookId, v.cfi);
        else if (v.cfi && state.rendition) state.rendition.display(v.cfi);
        else toast('该词没有保存阅读位置');
      };
      const delBtn = el('button', 'del', '移除');
      delBtn.onclick = () => removeWord(key);
      actions.append(speakBtn, locateBtn, delBtn);
      body.appendChild(actions);
      item.appendChild(body);
      list.appendChild(item);
    }
  }

  function exportVocab() {
    const rows = [['word', 'phonetic', 'translation', 'context', 'addedAt', 'book', 'stage', 'reps', 'lapses', 'dueAt', 'mastered']];
    const bookNames = Object.fromEntries(state.books.map((b) => [b.id, b.name]));
    Object.entries(state.vocab).forEach(([k, v]) => {
      rows.push([
        v.word || k, v.phonetic || '', String(v.translation || '').replace(/\n/g, ' / '),
        String(v.context || '').replace(/\s+/g, ' '), new Date(v.addedAt || Date.now()).toLocaleString('zh-CN'),
        bookNames[v.bookId] || '',
        (Number(v.stage) || 0) + 1, v.reps || 0, v.lapses || 0,
        v.dueAt ? new Date(v.dueAt).toLocaleString('zh-CN') : '',
        v.mastered ? '已掌握' : '学习中',
      ]);
    });
    const csv = '\ufeff' + rows.map((r) => r.map((c) => `"${String(c).replace(/"/g, '""')}"`).join(',')).join('\r\n');
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
    a.download = `EPUB生词本_${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(a.href);
  }

  // ---------------------------------------------------------------- review（记忆曲线）
  function dueWords() {
    const now = Date.now();
    return Object.entries(state.vocab)
      .filter(([, v]) => !v.mastered && (Number(v.dueAt) || (Number(v.addedAt) || 0) + REVIEW_INTERVALS[0]) <= now)
      .sort((a, b) => (Number(a[1].dueAt) || 0) - (Number(b[1].dueAt) || 0));
  }

  function unmasteredWords() {
    return Object.entries(state.vocab).filter(([, v]) => !v.mastered);
  }

  function formatDue(at) {
    const diff = Number(at) - Date.now();
    if (!Number.isFinite(diff) || diff <= 0) return '待复习';
    const mins = Math.round(diff / 60000);
    if (mins < 60) return `${mins} 分钟后`;
    const hours = Math.round(mins / 60);
    if (hours < 24) return `${hours} 小时后`;
    return `${Math.round(hours / 24)} 天后`;
  }

  function reviewStatusOf(v) {
    if (v.mastered) return { text: '已掌握 · 定期复查', mastered: true, due: false };
    const due = (Number(v.dueAt) || 0) <= Date.now();
    const stage = Number(v.stage) || 0;
    return {
      text: due ? `待复习 · 第 ${stage + 1} 阶段` : `第 ${stage + 1} 阶段 · ${formatDue(v.dueAt)}复习`,
      due,
      mastered: false,
    };
  }

  function updateReviewBadge() {
    const badge = $('#review-count');
    if (badge) badge.textContent = String(dueWords().length);
  }

  function rateWord(key, rating) {
    const v = state.vocab[key];
    if (!v) return;
    const now = Date.now();
    const stage = Math.max(0, Number(v.stage) || 0);
    let nextStage;
    let interval;
    if (rating === 'again') {
      nextStage = 0;
      interval = REVIEW_INTERVALS[0];
      v.lapses = (v.lapses || 0) + 1;
    } else if (rating === 'hard') {
      nextStage = Math.max(0, stage - 1);
      interval = Math.max(REVIEW_INTERVALS[0], REVIEW_INTERVALS[nextStage] * 0.6);
    } else if (rating === 'easy') {
      nextStage = Math.min(REVIEW_INTERVALS.length - 1, stage + 2);
      interval = REVIEW_INTERVALS[nextStage] * 1.4;
    } else {
      nextStage = Math.min(REVIEW_INTERVALS.length - 1, stage + 1);
      interval = REVIEW_INTERVALS[nextStage];
    }
    v.stage = nextStage;
    v.reps = (v.reps || 0) + 1;
    v.dueAt = now + Math.round(interval);
    v.lastReviewedAt = now;
    v.mastered = nextStage >= MASTER_STAGE;
    if (state.review) state.review.counts[rating] = (state.review.counts[rating] || 0) + 1;
    renderVocab();
    saveState();
  }

  function openReview(mode = 'due') {
    const pool = mode === 'all' ? unmasteredWords() : dueWords();
    state.review = { mode, queue: pool.map(([k]) => k), index: 0, revealed: false, counts: {} };
    $('#review-modal').hidden = false;
    renderReview();
  }

  function closeReview() {
    $('#review-modal').hidden = true;
    state.review = null;
    saveState();
    updateReviewBadge();
  }

  function renderReview() {
    const r = state.review;
    const body = $('#review-body');
    if (!r || !body) return;
    body.innerHTML = '';
    if (!r.queue.length || r.index >= r.queue.length) {
      finishReview();
      return;
    }

    const overview = el('div', 'review-overview');
    overview.appendChild(el('strong', '', '记忆曲线复习'));
    const stats = el('div', 'review-stats');
    stats.appendChild(el('span', '', `待复习 ${dueWords().length} 词`));
    const values = Object.values(state.vocab);
    stats.appendChild(el('span', '', `共 ${values.length} 词 · 已掌握 ${values.filter((v) => v.mastered).length}`));
    overview.appendChild(stats);
    const prog = el('div', 'review-progress');
    const fill = el('i');
    fill.style.width = `${Math.round((r.index / r.queue.length) * 100)}%`;
    prog.appendChild(fill);
    overview.appendChild(prog);
    body.appendChild(overview);

    const key = r.queue[r.index];
    const v = state.vocab[key] || { word: key, translation: '暂无释义' };
    const card = el('div', 'review-stage');
    card.appendChild(el('div', 'rv-word', v.word || key));
    if (v.phonetic) card.appendChild(el('div', 'rv-phonetic', `/${String(v.phonetic).replace(/^\/+|\/+$/g, '')}/`));
    const speakBtn = el('button', 'btn ghost', '朗读单词');
    speakBtn.onclick = () => speakWord(v.word || key);
    card.appendChild(speakBtn);
    card.appendChild(el('div', 'rv-hint', `第 ${(Number(v.stage) || 0) + 1} 阶段 · 先回想中文意思，再揭示答案`));
    if (!r.revealed) {
      const reveal = el('button', 'btn primary reveal-btn', '显示释义（空格）');
      reveal.onclick = revealReview;
      card.appendChild(reveal);
    }
    body.appendChild(card);

    if (r.revealed) {
      const answer = el('div', 'review-answer');
      answer.appendChild(el('div', 'rv-zh', normalizeMeaning(v.translation) || '暂无释义'));
      if (v.context) answer.appendChild(el('div', 'rv-context', v.context));
      body.appendChild(answer);
      const ratings = el('div', 'review-ratings');
      Object.entries(RATINGS).forEach(([id, meta]) => {
        const btn = el('button', `rate-btn ${id}`, meta.label);
        btn.appendChild(el('small', '', meta.sub));
        btn.onclick = () => rateAndNext(id);
        ratings.appendChild(btn);
      });
      body.appendChild(ratings);
    }

    const foot = el('div', 'review-foot');
    const footLeft = el('div', 'foot-left');
    footLeft.appendChild(el('span', 'muted', `${r.index + 1} / ${r.queue.length} · 按 1/2/3/4 评级`));
    const known = el('button', 'review-known-btn', '会了 · 移出生词本');
    known.title = '已经完全记住这个词，直接从生词本删除，不再复习';
    known.onclick = removeReviewWord;
    footLeft.appendChild(known);
    foot.appendChild(footLeft);
    const skip = el('button', 'text-btn', '跳过');
    skip.onclick = skipReview;
    foot.appendChild(skip);
    body.appendChild(foot);
  }

  function revealReview() {
    const r = state.review;
    if (!r || r.revealed) return;
    r.revealed = true;
    speakWord(state.vocab[r.queue[r.index]]?.word || '');
    renderReview();
  }

  // 复习时直接判定「已会」：移出生词本，正文标注同步取消
  async function removeReviewWord() {
    const r = state.review;
    if (!r) return;
    const key = r.queue[r.index];
    if (!key) return;
    await removeWord(key);
    r.counts.deleted = (r.counts.deleted || 0) + 1;
    r.index += 1;
    r.revealed = false;
    toast(`已掌握，移出生词本「${key}」`);
    renderReview();
  }

  function rateAndNext(rating) {
    const r = state.review;
    if (!r || !r.revealed) return;
    rateWord(r.queue[r.index], rating);
    r.index += 1;
    r.revealed = false;
    renderReview();
  }

  function skipReview() {
    const r = state.review;
    if (!r) return;
    r.index += 1;
    r.revealed = false;
    renderReview();
  }

  function finishReview() {
    const r = state.review;
    if (!r) return;
    const total = Object.values(r.counts || {}).reduce((a, b) => a + b, 0);
    const body = $('#review-body');
    body.innerHTML = '';
    const done = el('div', 'review-empty');
    done.appendChild(el('div', 'big', '✓'));
    done.appendChild(el('div', '', r.queue.length
      ? `本轮完成，共复习 ${total} 词。`
      : (r.mode === 'all' ? '生词本里没有待复习的单词。' : '今日待复习已全部完成。')));
    const grid = el('div', 'review-summary-grid');
    [['again', '不认识'], ['hard', '模糊'], ['good', '认识'], ['easy', '简单']].forEach(([id, label]) => {
      const box = el('div');
      box.appendChild(el('b', '', String(r.counts?.[id] || 0)));
      box.appendChild(el('span', '', label));
      grid.appendChild(box);
    });
    done.appendChild(grid);
    const unmastered = unmasteredWords().length;
    done.appendChild(el('div', '', `生词本共 ${Object.keys(state.vocab).length} 词，未掌握 ${unmastered} 词。下次复习时间已按记忆曲线排定。`));
    const foot = el('div', 'review-foot');
    if (unmastered) {
      const allBtn = el('button', 'btn ghost', '复习全部未掌握词');
      allBtn.onclick = () => openReview('all');
      foot.appendChild(allBtn);
    }
    const close = el('button', 'btn primary', '完成');
    close.onclick = closeReview;
    foot.appendChild(close);
    done.appendChild(foot);
    body.appendChild(done);
    updateReviewBadge();
  }

  // ---------------------------------------------------------------- right sidebar tabs
  function applyRightTabDom(name) {
    const tabs = ['dict', 'analysis', 'trans', 'bookmarks', 'vocab', 'settings'];
    const tab = tabs.includes(name) ? name : 'dict';
    state.rightTab = tab;
    document.querySelectorAll('#right-tabs .rtab').forEach((b) => {
      const on = b.dataset.rtab === tab;
      b.classList.toggle('active', on);
      b.setAttribute('aria-selected', on ? 'true' : 'false');
    });
    tabs.forEach((n) => {
      const pane = document.getElementById(`rpanel-${n}`);
      if (pane) pane.hidden = n !== tab;
    });
    const ws = document.querySelector('.workspace');
    if (ws) ws.classList.toggle('trans-tab', tab === 'trans');
    return tab;
  }

  function switchRightTab(name) {
    const tabs = ['dict', 'analysis', 'trans', 'bookmarks', 'vocab', 'settings'];
    const tab = tabs.includes(name) ? name : 'dict';
    if (readAloud.active && readAloud.kind === 'trans' && tab !== 'trans') stopReadAloud();
    const ws = document.querySelector('.workspace');
    const prevWide = !!(ws && ws.classList.contains('trans-tab'));
    const nextWide = tab === 'trans';
    // 译文栏与其他栏宽度不同：切换前记录阅读位置，避免重排后跳走
    const anchor = (prevWide !== nextWide && !state.settings.rightCollapsed && state.currentBookId)
      ? captureReadingAnchor() : null;
    applyRightTabDom(tab);
    if (tab === 'settings') applySettings();
    if (anchor) relayoutAfterPanelToggle(anchor);
    if (tab === 'trans') {
      renderParaTransPane();
      scheduleParaLayout();
    }
    if (tab === 'bookmarks') renderBookmarks();
    syncShelfSidebarSpace();
  }

  // ---------------------------------------------------------------- bookmarks
  let bookmarkDraft = null;
  let bookmarkJumpToken = 0;

  function bookmarksOfCurrentBook() {
    if (!state.currentBookId) return [];
    return (state.bookmarks || []).filter((b) => b && b.bookId === state.currentBookId);
  }

  function formatBookmarkTime(ts) {
    const d = new Date(Number(ts) || Date.now());
    const p = (n) => String(n).padStart(2, '0');
    return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
  }

  function updateBookmarkBadges(bookmarkCount) {
    const n = bookmarkCount == null ? bookmarksOfCurrentBook().length : bookmarkCount;
    const badge = $('#bookmark-count-2');
    if (badge) badge.textContent = String(n);
    const count = $('#bm-count');
    if (count) count.textContent = n ? `共 ${n} 条` : '';
    const addBtn = $('#btn-add-bookmark');
    if (addBtn) addBtn.disabled = !state.currentBookId;
    const paneAdd = $('#bm-add-btn');
    if (paneAdd) paneAdd.disabled = !state.currentBookId;
  }

  // 记录当前阅读位置的定位信息、所在章节与段落摘要
  function captureBookmarkSnapshot() {
    const located = safeCurrentLocation();
    const anchor = captureReadingAnchor();
    let excerpt = '';
    if (anchor) {
      const hit = locateAnchorRange(anchor);
      const node = hit?.range?.startContainer;
      const parent = node?.nodeType === 3 ? node.parentElement : node;
      const block = parent?.closest?.('p, li, blockquote, h1, h2, h3, h4, h5, h6, dd, figcaption, td');
      if (block) excerpt = plainTextOf(block).replace(/\s+/g, ' ').trim();
    }
    if (!excerpt) excerpt = String(anchor?.text || '').replace(/\s+/g, ' ').trim();
    if (!excerpt) {
      const doc = getDoc();
      excerpt = String(doc?.body?.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 120);
    }
    if (excerpt.length > 150) excerpt = `${excerpt.slice(0, 150)}…`;
    const cfi = located?.start?.cfi || state.currentCfi || '';
    const href = located?.start?.href || state.book?.spine?.get?.(located?.start?.index)?.href || anchor?.href || '';
    let chapter = '';
    try { chapter = String($('#chapter-label')?.textContent || '').trim(); } catch (_) { /* ignore */ }
    if (!chapter || chapter === '尚未打开书籍' || chapter === '正文') {
      const tocItem = href ? findTocItem(href) : null;
      if (tocItem?.label) chapter = tocItem.label;
    }
    return {
      cfi,
      href,
      chapter: chapter || '正文',
      excerpt,
      progress: computeProgress(located),
      anchor: anchor || null,
    };
  }

  function closeBookmarkEditor() {
    bookmarkDraft = null;
    const ed = $('#bm-editor');
    if (ed) ed.hidden = true;
  }

  function openBookmarkEditor(editing, snapshot) {
    const ed = $('#bm-editor');
    if (!ed) return;
    if (!editing && !snapshot) return;
    bookmarkDraft = { editingId: editing ? editing.id : '', snapshot: snapshot || editing };
    const snap = snapshot || editing;
    const loc = $('#bm-editor-loc');
    if (loc) {
      const stamp = editing?.createdAt
        ? ` · 记录于 ${formatBookmarkTime(editing.createdAt)}`
        : ' · 当前位置';
      loc.textContent = `${snap.chapter || '正文'} · ${Number(snap.progress) || 0}%${stamp}`;
    }
    const ex = $('#bm-editor-excerpt');
    if (ex) ex.textContent = `“${snap.excerpt || '（此处没有可摘录的文字）'}”`;
    const input = $('#bm-note-input');
    if (input) input.value = editing ? (editing.note || '') : '';
    const hint = $('#bm-editor-hint');
    if (hint) hint.textContent = editing ? '编辑笔记 · Ctrl + Enter 保存 · Esc 取消' : '简短笔记（可留空）· Ctrl + Enter 保存 · Esc 取消';
    const save = $('#bm-save');
    if (save) save.textContent = editing ? '保存修改' : '保存书签';
    ed.hidden = false;
    const pane = $('#rpanel-bookmarks');
    if (pane) pane.scrollTop = 0;
    setTimeout(() => { try { input?.focus(); } catch (_) { /* ignore */ } }, 30);
  }

  function saveBookmarkDraft() {
    if (!bookmarkDraft) return;
    const input = $('#bm-note-input');
    const note = String(input?.value || '').replace(/\s+/g, ' ').trim().slice(0, 200);
    if (bookmarkDraft.editingId) {
      const bm = (state.bookmarks || []).find((b) => b.id === bookmarkDraft.editingId);
      if (!bm) { closeBookmarkEditor(); return; }
      bm.note = note;
      bm.updatedAt = Date.now();
      toast(note ? '书签笔记已更新' : '已清空笔记');
    } else {
      const snap = bookmarkDraft.snapshot || {};
      const bm = {
        id: `bm_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
        bookId: state.currentBookId,
        cfi: snap.cfi || '',
        href: snap.href || '',
        chapter: snap.chapter || '正文',
        excerpt: snap.excerpt || '',
        progress: Number(snap.progress) || 0,
        anchor: snap.anchor || null,
        note,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      };
      if (!Array.isArray(state.bookmarks)) state.bookmarks = [];
      state.bookmarks.unshift(bm);
      toast('书签已添加');
    }
    closeBookmarkEditor();
    saveState();
    renderBookmarks();
  }

  function showBookmarkPanel() {
    if (!state.settings.rightCollapsed && state.rightTab === 'bookmarks') {
      renderBookmarks();
      return false;
    }
    const anchor = state.currentBookId ? captureReadingAnchor() : null;
    if (state.settings.rightCollapsed) {
      state.settings.rightCollapsed = false;
      saveState();
    }
    applyRightTabDom('bookmarks');
    applyPanelLayout();
    if (anchor) relayoutAfterPanelToggle(anchor);
    renderBookmarks();
    return true;
  }

  // 工具栏「＋ 书签」/ 快捷键 Alt+B：先采集当前位置，再在右侧打开书签栏并编辑笔记
  function beginAddBookmark() {
    if (!state.currentBookId || !state.book || !state.rendition) {
      toast('请先打开一本书');
      return;
    }
    const snapshot = captureBookmarkSnapshot();
    showBookmarkPanel();
    openBookmarkEditor(null, snapshot);
  }

  function applyBookmarkAnchor(anchor, token) {
    if (!anchor || !anchor.text || token !== bookmarkJumpToken) return;
    pendingAnchor = anchor;
    anchorTries = 0;
    applyPendingAnchor();
  }

  async function jumpToBookmark(bm) {
    if (!bm || !state.rendition) return;
    closeBookmarkEditor();
    const token = ++bookmarkJumpToken;
    tocJumpToken += 1; // 取消尚未完成的目录对齐
    hideSelectionToolbar();
    const panel = $('#translation-panel');
    if (panel) panel.hidden = true;
    const target = bm.cfi || bm.href || bm.anchor?.href || '';
    if (target) {
      try { await state.rendition.display(target); } catch (_) { /* ignore */ }
    }
    if (token !== bookmarkJumpToken) return;
    if (bm.anchor?.text) {
      requestAnimationFrame(() => {
        applyBookmarkAnchor(bm.anchor, token);
        setTimeout(() => applyBookmarkAnchor(bm.anchor, token), 120);
        setTimeout(() => applyBookmarkAnchor(bm.anchor, token), 420);
        setTimeout(() => applyBookmarkAnchor(bm.anchor, token), 800);
      });
    }
    scheduleLocationUpdate();
    scheduleParaLayout();
    toast(bm.note ? `已跳到书签：${bm.note.slice(0, 24)}` : '已跳到书签位置');
    document.querySelectorAll('#bm-list .bm-card').forEach((c) => {
      c.classList.toggle('current', c.dataset.id === bm.id);
    });
  }

  function deleteBookmark(id) {
    const before = (state.bookmarks || []).length;
    state.bookmarks = (state.bookmarks || []).filter((b) => b.id !== id);
    if (state.bookmarks.length === before) return;
    if (bookmarkDraft?.editingId === id) closeBookmarkEditor();
    saveState();
    renderBookmarks();
    toast('书签已删除');
  }

  function renderBookmarkCard(bm) {
    const card = el('article', 'bm-card');
    card.dataset.id = bm.id || '';
    card.title = '点击跳转到书签对应位置';

    const top = el('div', 'bm-top');
    top.appendChild(el('span', 'bm-chapter', `${bm.chapter || '正文'} · ${Number(bm.progress) || 0}%`));
    top.appendChild(el('span', 'bm-time', formatBookmarkTime(bm.createdAt)));
    card.appendChild(top);

    if (bm.excerpt) card.appendChild(el('div', 'bm-excerpt', bm.excerpt));
    if (bm.note) {
      const noteWrap = el('div', 'bm-note');
      noteWrap.appendChild(el('span', 'bm-note-tag', '笔记'));
      noteWrap.appendChild(el('span', 'bm-note-text', bm.note));
      card.appendChild(noteWrap);
    }

    const actions = el('div', 'bm-actions');
    const edit = el('button', 'bm-act-edit', bm.note ? '编辑笔记' : '添加笔记');
    edit.type = 'button';
    edit.onclick = (e) => {
      e.stopPropagation();
      openBookmarkEditor(bm, bm);
    };
    const del = el('button', 'bm-act-del', '删除');
    del.type = 'button';
    del.onclick = (e) => {
      e.stopPropagation();
      if (del.dataset.armed === '1') { deleteBookmark(bm.id); return; }
      del.dataset.armed = '1';
      del.textContent = '再点一次删除';
      setTimeout(() => {
        if (del.isConnected && del.dataset.armed === '1') {
          del.dataset.armed = '';
          del.textContent = '删除';
        }
      }, 2600);
    };
    actions.appendChild(edit);
    actions.appendChild(del);
    card.appendChild(actions);

    card.onclick = () => jumpToBookmark(bm);
    return card;
  }

  function renderBookmarks() {
    const list = $('#bm-list');
    if (!list) return;
    const items = bookmarksOfCurrentBook()
      .slice()
      .sort((a, b) => (Number(b.createdAt) || 0) - (Number(a.createdAt) || 0));
    updateBookmarkBadges(items.length);
    list.innerHTML = '';
    if (!state.currentBookId) {
      list.appendChild(el('div', 'side-placeholder', '打开一本书后，点击工具栏「＋ 书签」或按 Alt + B，即可标记当前读到的地方，并可写一句简短笔记。'));
      return;
    }
    if (!items.length) {
      list.appendChild(el('div', 'side-placeholder', '还没有书签。\n点击工具栏「＋ 书签」或按 Alt + B，\n可在当前位置添加书签并写下简短笔记；\n点击书签卡片即可跳回对应位置。'));
      return;
    }
    items.forEach((bm) => list.appendChild(renderBookmarkCard(bm)));
  }

  // ---------------------------------------------------------------- selection & translation
  function resetSelectionState() {
    state.selectionText = '';
    state.selectionPos = null;
  }

  // 点击空白：关闭所有浮层、清除选区，不做任何查询，恢复纯粹阅读状态
  function restoreReadingState(doc) {
    hidePopover();
    hideSelectionToolbar();
    const panel = $('#translation-panel');
    if (panel) panel.hidden = true;
    try { (doc || getDoc())?.defaultView?.getSelection()?.removeAllRanges(); } catch (_) { /* ignore */ }
    resetSelectionState();
  }

  function showSelectionToolbar(pos, text) {
    state.selectionText = text;
    state.selectionPos = pos;
    const bar = $('#selection-toolbar');
    bar.hidden = false;
    placeFloating(bar, pos, 6);
  }

  function hideSelectionToolbar() {
    $('#selection-toolbar').hidden = true;
  }

  async function translateSelection(text, pos, opts = {}) {
    const clean = String(text || '').replace(/\s+/g, ' ').trim();
    if (!clean) return null;
    const panel = $('#translation-panel');
    panel.hidden = false;
    $('#tp-original').textContent = clean;
    const cached = savedTranslationOf(clean);
    const hasCached = !!cached;
    $('#tp-result').textContent = hasCached ? cached.text : '正在翻译…';
    $('#tp-result').classList.toggle('error', false);
    $('#tp-source').textContent = hasCached ? `来源：${cached.source || '—'}（缓存）` : '';
    const place = () => { if (pos && !panel.hidden) placeFloating(panel, pos, 8); };
    place();

    let result = hasCached ? { ...cached, cached: true } : null;
    if (!result) {
      result = await translateCached(clean);
      if ($('#tp-original').textContent === clean) {
        $('#tp-result').textContent = result.text || result.error || '翻译失败';
        $('#tp-result').classList.toggle('error', !result.text || !!result.error);
        $('#tp-source').textContent = `来源：${result.source || '—'}${result.cached ? '（缓存）' : ''}`;
        place();
      }
    }
    if (opts.analyze !== false) analyzeText(clean, result);
    return result;
  }

  function getSelectionInfo(doc) {
    try {
      const win = doc?.defaultView;
      const sel = win?.getSelection?.();
      if (!sel || sel.isCollapsed) return null;
      const text = String(sel.toString() || '').replace(/\s+/g, ' ').trim();
      if (!text) return null;
      let pos = null;
      try { pos = viewportRectOf(sel.getRangeAt(0).getBoundingClientRect()); } catch (_) { /* ignore */ }
      if (!pos) pos = viewportRectOf(sel.anchorNode?.parentElement);
      return { text, pos, sel };
    } catch (_) {
      return null;
    }
  }

  function getSelectionContext(doc, sel, text) {
    try {
      const node = sel?.anchorNode;
      const nodeEl = node?.nodeType === 1 ? node : node?.parentElement;
      const block = nodeEl?.closest?.('p, li, blockquote, h1, h2, h3, h4, div') || nodeEl;
      const blockText = plainTextOf(block);
      const probe = String(text || '').toLowerCase().slice(0, 40);
      const idx = probe ? blockText.toLowerCase().indexOf(probe) : -1;
      const parts = blockText.match(/[^.!?。！？]+[.!?。！？]*/g) || [blockText];
      if (idx >= 0) {
        let acc = 0;
        for (const part of parts) {
          if (idx >= acc && idx < acc + part.length + 1) return part.trim().slice(0, 320);
          acc += part.length;
        }
      }
      const firstWord = String(text || '').toLowerCase().split(/\s+/)[0];
      const found = parts.find((s) => firstWord && s.toLowerCase().includes(firstWord));
      return (found || parts[0] || '').trim().slice(0, 320);
    } catch (_) {
      return '';
    }
  }

  function isPhraseQueryCandidate(text) {
    const clean = String(text || '').trim();
    if (!clean || clean.length > 120) return false;
    if (!/^[\p{L}][\p{L}'’\-\s]*$/u.test(clean)) return false;
    const words = clean.split(/\s+/).filter(Boolean);
    return words.length >= 1 && words.length <= 8;
  }

  async function handleSelectionQuery(text, pos) {
    const clean = String(text || '').replace(/\s+/g, ' ').trim();
    if (!clean) return;
    const token = ++state.selectionToken;
    state.selectionText = clean;
    state.selectionPos = pos;
    showSelectionToolbar(pos, clean);
    hidePopover();
    const isPhrase = isPhraseQueryCandidate(clean);

    // 划选只做查询与翻译，绝不加入生词本或改动正文标注
    if (isPhrase) {
      switchRightTab('dict');
      const box = $('#side-dict');
      box.innerHTML = '';
      box.appendChild(el('div', 'side-placeholder', `正在查询「${clean}」…`));
      fetchPhraseInfo(clean).then((info) => {
        if (state.selectionToken !== token) return;
        renderSideDict(info, clean, '');
        analyzeWord(clean, info, '');
      }).catch(() => {
        if (state.selectionToken !== token) return;
        box.innerHTML = '';
        box.appendChild(el('div', 'side-placeholder', `查询「${clean}」失败，可重试`));
      });
    } else {
      switchRightTab('analysis');
    }
    // 翻译面板与精析
    translateSelection(clean, pos);
  }

  // 双击后拖动划选短语的判定
  function detectDoubleDrag(doc, ev, selInfo) {
    const press = state.pressInfo;
    const words = selInfo ? selInfo.text.split(/\s+/).filter(Boolean) : [];
    const moved = press && press.doc === doc
      ? Math.hypot((ev.clientX || 0) - press.x, (ev.clientY || 0) - press.y)
      : 0;
    return !!(press && press.doc === doc && press.detail >= 2 && moved > 6 && words.length >= 2);
  }

  function handleDocSelection(ev) {
    const doc = ev?.currentTarget?.nodeType === 9 ? ev.currentTarget : getDoc();
    if (!doc) return;
    const selInfo = getSelectionInfo(doc);
    if (!selInfo) return;
    rememberReadAnchorFromLiveSelection(doc);

    const words = selInfo.text.split(/\s+/).filter(Boolean);

    // 双击后拖选短语 → 加入生词本并加下划线与注释
    if (detectDoubleDrag(doc, ev, selInfo)) {
      ev.preventDefault();
      state.phraseHandledAt = Date.now();
      state.ignoreClickUntil = Date.now() + 650;
      clearTimeout(selectionTimer);
      hideSelectionToolbar();
      hidePopover();
      const context = getSelectionContext(doc, selInfo.sel, selInfo.text);
      const pos = selInfo.pos;
      try { doc.defaultView?.getSelection()?.removeAllRanges(); } catch (_) { /* ignore */ }
      togglePhraseFromSelection(selInfo.text, context, pos);
      return;
    }

    // 普通划选（单击并滑动）：只查询并翻译
    if (words.length < 2 || selInfo.text.length < 2) {
      hideSelectionToolbar();
      return;
    }
    state.ignoreClickUntil = Date.now() + 450;
    clearTimeout(selectionTimer);
    handleSelectionQuery(selInfo.text, selInfo.pos);
  }

  function wordAtPoint(doc, ev) {
    let range = null;
    try {
      if (doc.caretRangeFromPoint) range = doc.caretRangeFromPoint(ev.clientX, ev.clientY);
      else if (doc.caretPositionFromPoint) {
        const p = doc.caretPositionFromPoint(ev.clientX, ev.clientY);
        if (p) {
          range = doc.createRange();
          range.setStart(p.offsetNode, p.offset);
          range.collapse(true);
        }
      }
    } catch (_) { /* ignore */ }
    if (!range) return '';
    const node = range.startContainer;
    const offset = range.startOffset;
    if (node.nodeType !== Node.TEXT_NODE) return '';
    const text = node.textContent || '';
    const re = /[\p{L}]+(?:['’\-][\p{L}]+)*/gu;
    let m;
    while ((m = re.exec(text)) !== null) {
      if (offset < m.index || offset > m.index + m[0].length) continue;
      // 校验点击坐标确实落在单词字形上，避免点击行尾/段间空白误查相邻单词
      try {
        const r = doc.createRange();
        r.setStart(node, m.index);
        r.setEnd(node, m.index + m[0].length);
        const rects = Array.from(r.getClientRects());
        const hit = rects.some((rect) =>
          ev.clientX >= rect.left - 1 && ev.clientX <= rect.right + 1 &&
          ev.clientY >= rect.top - 1 && ev.clientY <= rect.bottom + 1);
        if (!hit) continue;
      } catch (_) { /* ignore */ }
      return m[0];
    }
    return '';
  }

  // 找到点击位置所在的段落块，用于把查词小框放在段落之外，不遮挡当前单词与段落
  function lookupBlockOf(node) {
    const elem = node?.nodeType === 1 ? node : node?.parentElement;
    if (!elem) return null;
    return elem.closest('p, li, blockquote, h1, h2, h3, h4, h5, h6, dd, figcaption, td, pre') || elem;
  }

  // 从点击事件解析单词：已标注的词直接取 data-word，普通正文按坐标取词
  function wordFromEvent(doc, ev) {
    const target = ev.target?.nodeType === 1 ? ev.target : ev.target?.parentElement;
    const mark = target?.closest?.('.epub-vocab');
    if (mark?.dataset?.word) return { word: mark.dataset.word, anchor: mark, target };
    const word = cleanWord(wordAtPoint(doc, ev));
    if (word && /^[\p{L}][\p{L}'’-]{0,119}$/u.test(word)) return { word, anchor: target, target };
    return { word: '', anchor: target, target };
  }

  // 单击：只查词/发音，不写入生词本；点击空白处关闭浮层并恢复阅读状态
  function handleDocClick(ev) {
    const doc = ev.currentTarget?.nodeType === 9 ? ev.currentTarget : getDoc();
    if (!doc) return;
    const target = ev.target?.nodeType === 1 ? ev.target : ev.target?.parentElement;
    if (!target) return;
    if (!target.closest('.epub-para-btn, .epub-para-play')) rememberReadAnchorFromPoint(doc, ev);
    const clickedBlock = lookupBlockOf(target);
    if (clickedBlock && clickedBlock.matches?.('p, blockquote') && clickedBlock.isConnected && paragraphText(clickedBlock)) {
      readFocusBlock = clickedBlock;
    }

    // 段落末尾「▶」图标：朗读/暂停本段（位置固定，不触发查词）
    const paraPlay = target.closest('.epub-para-play');
    if (paraPlay) {
      ev.preventDefault();
      ev.stopPropagation();
      state.ignoreClickUntil = Date.now() + 300;
      toggleParagraphReading(paraPlay.closest('p, blockquote, li, h1, h2, h3, h4, h5, h6, dd, dt'));
      return;
    }

    // 段落末尾「译」图标：翻译整段
    const paraBtn = target.closest('.epub-para-btn');
    if (paraBtn) {
      ev.preventDefault();
      ev.stopPropagation();
      state.ignoreClickUntil = Date.now() + 300;
      toggleParagraph(paraBtn.closest('p, blockquote'));
      return;
    }
    if (Date.now() < state.ignoreClickUntil) return;
    if (Date.now() - state.phraseHandledAt < 650) return;

    // 划选了多个词时不把 click 当作查词
    const selInfo = getSelectionInfo(doc);
    if (selInfo && selInfo.text.split(/\s+/).filter(Boolean).length >= 2) return;
    if (ev.detail >= 2) return;

    const { word, anchor } = wordFromEvent(doc, ev);
    if (!word) {
      ev.preventDefault();
      restoreReadingState(doc);
      return;
    }
    ev.preventDefault();
    hideSelectionToolbar();
    resetSelectionState();
    const block = lookupBlockOf(anchor || target);
    const pos = viewportRectOf(block || anchor || target);
    const context = getContextSentence(anchor || target, word);
    showWordPopover(word, pos, context);
    speakWord(word);
    linkSourceWordToTranslation(block, word, ev);
  }

  // 双击：加入生词本并添加下划线与行间中文注释；已收录则移出并取消标注；
  // 若双击后拖动选取一段短语，则对该词组加入生词本并标注
  function handleDocDblClick(ev) {
    const doc = ev.currentTarget?.nodeType === 9 ? ev.currentTarget : getDoc();
    if (!doc) return;
    if (Date.now() - state.phraseHandledAt < 650 || Date.now() < state.ignoreClickUntil) return;
    const target = ev.target?.nodeType === 1 ? ev.target : ev.target?.parentElement;
    if (target?.closest('.epub-para-btn, .epub-para-play')) return;

    const selInfo = getSelectionInfo(doc);
    const words = selInfo ? selInfo.text.split(/\s+/).filter(Boolean) : [];
    if (selInfo && words.length >= 2) {
      ev.preventDefault();
      state.phraseHandledAt = Date.now();
      state.ignoreClickUntil = Date.now() + 650;
      clearTimeout(selectionTimer);
      hideSelectionToolbar();
      hidePopover();
      const context = getSelectionContext(doc, selInfo.sel, selInfo.text);
      const pos = selInfo.pos;
      try { doc.defaultView?.getSelection()?.removeAllRanges(); } catch (_) { /* ignore */ }
      togglePhraseFromSelection(selInfo.text, context, pos);
      return;
    }

    const { word, anchor } = wordFromEvent(doc, ev);
    if (!word) return;
    ev.preventDefault();
    try { doc.defaultView?.getSelection()?.removeAllRanges(); } catch (_) { /* ignore */ }
    clearTimeout(selectionTimer);
    hideSelectionToolbar();
    const pos = viewportRectOf(anchor || target);
    toggleWord(word, getContextSentence(anchor || target, word), pos);
  }

  // ---------------------------------------------------------------- 精析
  function extractKeyWords(text) {
    const out = [];
    const seen = new Set();
    const re = /[\p{L}]+(?:['’\-][\p{L}]+)*/gu;
    const s = String(text || '');
    let m;
    while ((m = re.exec(s)) !== null) {
      const raw = m[0];
      const key = raw.replace(/[’‘]/g, "'").toLowerCase();
      if (key.length < 3) continue;
      if (EN_STOPWORDS.has(key)) continue;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ key, raw });
      if (out.length >= 10) break;
    }
    return out;
  }

  async function fetchBatchDefs(keys) {
    if (!keys.length) return {};
    try {
      const data = await api('/api/dict/batch', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ words: keys }),
      });
      return data.results || {};
    } catch (_) {
      return {};
    }
  }

  function makeAnalysisWordItem(raw, key, def) {
    const item = el('div', 'an-word');
    item.title = '点击在词典栏查看';
    const head = el('div', 'an-word-head');
    head.appendChild(el('strong', '', raw));
    if (def && def.phonetic) head.appendChild(el('span', 'ph', `/${def.phonetic}/`));
    item.appendChild(head);
    const zh = def ? normalizeMeaning(def.translation || def.definition || '') : '';
    item.appendChild(el('div', 'zh', zh ? zh.split('\n').slice(0, 2).join('\n') : '本地词库暂无释义，点击查询在线词典'));
    item.onclick = () => showSideLookup(key);
    return item;
  }

  async function analyzeText(text, translationResult = null) {
    const clean = String(text || '').replace(/\s+/g, ' ').trim();
    if (!clean) return;
    const box = $('#side-analysis');
    if (!box) return;
    const token = ++state.analysisToken;
    const keyWords = extractKeyWords(clean);

    const build = (res, defs) => {
      if (token !== state.analysisToken) return;
      box.innerHTML = '';
      const sec1 = el('div', 'an-block');
      sec1.appendChild(el('div', 'an-title', '原文 / 所选内容'));
      sec1.appendChild(el('div', 'an-original', clean));
      box.appendChild(sec1);

      const sec2 = el('div', 'an-block');
      sec2.appendChild(el('div', 'an-title', '中文翻译'));
      const trEl = el('div', 'an-trans');
      if (res && res.text) {
        trEl.textContent = res.text;
        sec2.appendChild(trEl);
        sec2.appendChild(el('div', 'wp-source', `来源：${res.source || '—'}${res.cached ? '（缓存）' : ''}`));
      } else if (res && res.error) {
        trEl.classList.add('error');
        trEl.textContent = res.error || '翻译失败';
        sec2.appendChild(trEl);
      } else {
        trEl.classList.add('loading');
        trEl.textContent = '正在翻译…';
        sec2.appendChild(trEl);
      }
      box.appendChild(sec2);

      const sec3 = el('div', 'an-block');
      sec3.appendChild(el('div', 'an-title', `重点词汇（${keyWords.length}）`));
      if (!keyWords.length) {
        sec3.appendChild(el('div', 'side-placeholder', '没有可分析的英文单词'));
      } else {
        keyWords.slice(0, 8).forEach(({ key, raw }) => {
          sec3.appendChild(makeAnalysisWordItem(raw, key, defs ? defs[key] : null));
        });
      }
      box.appendChild(sec3);
    };

    build(translationResult, null);
    let res = translationResult;
    if (!res) {
      res = await translateCached(clean);
      if (token !== state.analysisToken) return;
      build(res, null);
    }
    const defs = await fetchBatchDefs(keyWords.map((x) => x.key));
    if (token !== state.analysisToken) return;
    build(res, defs);
  }

  async function analyzeWord(word, info, context) {
    const key = wordKey(word);
    const cleanCtx = String(context || '').replace(/\s+/g, ' ').trim();
    if (!cleanCtx || cleanCtx.toLowerCase() === key) {
      await analyzeText(key, null);
      return;
    }
    const box = $('#side-analysis');
    if (!box) return;
    const token = ++state.analysisToken;

    const build = (tr, defs) => {
      if (token !== state.analysisToken) return;
      box.innerHTML = '';
      const s1 = el('div', 'an-block');
      s1.appendChild(el('div', 'an-title', '当前单词'));
      const head = el('div', 'an-original', `${key}${info?.phonetic ? `  /${String(info.phonetic).replace(/^\/+|\/+$/g, '')}/` : ''}`);
      s1.appendChild(head);
      const zh = normalizeMeaning(info?.translation || '');
      if (zh) s1.appendChild(el('div', 'an-trans', zh));
      box.appendChild(s1);

      const s2 = el('div', 'an-block');
      s2.appendChild(el('div', 'an-title', '上下文句子'));
      s2.appendChild(el('div', 'an-original', cleanCtx));
      const trEl = el('div', 'an-trans');
      if (tr && tr.text) {
        trEl.textContent = tr.text;
        s2.appendChild(trEl);
        s2.appendChild(el('div', 'wp-source', `来源：${tr.source || '—'}${tr.cached ? '（缓存）' : ''}`));
      } else if (tr && tr.error) {
        trEl.classList.add('error');
        trEl.textContent = tr.error || '翻译失败';
        s2.appendChild(trEl);
      } else {
        trEl.classList.add('loading');
        trEl.textContent = '正在翻译…';
        s2.appendChild(trEl);
      }
      box.appendChild(s2);

      const others = extractKeyWords(cleanCtx).filter((x) => x.key !== key).slice(0, 7);
      const s3 = el('div', 'an-block');
      s3.appendChild(el('div', 'an-title', '句中的重点词汇'));
      if (!others.length) s3.appendChild(el('div', 'side-placeholder', '本句没有其他需要关注的生词'));
      else others.forEach(({ key: k, raw }) => s3.appendChild(makeAnalysisWordItem(raw, k, defs ? defs[k] : null)));
      box.appendChild(s3);
    };

    build(null, null);
    const keys = extractKeyWords(cleanCtx).map((x) => x.key);
    const [tr, defs] = await Promise.all([translateCached(cleanCtx), fetchBatchDefs(keys)]);
    if (token !== state.analysisToken) return;
    build(tr, defs);
  }

  // ---------------------------------------------------------------- shelf covers / view
  function mimeOfZipPath(p) {
    const ext = String(p || '').toLowerCase().split('.').pop();
    return ext === 'png' ? 'image/png'
      : ext === 'webp' ? 'image/webp'
        : ext === 'gif' ? 'image/gif'
          : ext === 'bmp' ? 'image/bmp'
            : ext === 'svg' ? 'image/svg+xml'
              : 'image/jpeg';
  }

  async function blobToCoverDataUrl(blob) {
    const url = URL.createObjectURL(blob);
    try {
      const img = await new Promise((resolve, reject) => {
        const im = new Image();
        im.onload = () => resolve(im);
        im.onerror = () => reject(new Error('图片解码失败'));
        im.src = url;
      });
      const nw = img.naturalWidth || img.width;
      const nh = img.naturalHeight || img.height;
      if (!nw || !nh) throw new Error('图片尺寸无效');
      const maxW = 420;
      const maxH = 630;
      const scale = Math.min(1, maxW / nw, maxH / nh);
      const cw = Math.max(1, Math.round(nw * scale));
      const ch = Math.max(1, Math.round(nh * scale));
      const canvas = document.createElement('canvas');
      canvas.width = cw;
      canvas.height = ch;
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#f6f3ea';
      ctx.fillRect(0, 0, cw, ch);
      ctx.drawImage(img, 0, 0, cw, ch);
      let data = canvas.toDataURL('image/jpeg', 0.84);
      if (data.length > 700000) data = canvas.toDataURL('image/jpeg', 0.68);
      return data;
    } finally {
      URL.revokeObjectURL(url);
    }
  }

  // 没有封面图时：用第一页正文生成一页书页样式的封面（而不是绿框占位）
  function fallbackPageCover(title, text) {
    const esc = (s) => String(s || '').replace(/[&<>"']/g, (c) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;',
    }[c]));
    const W = 360;
    const H = 540;
    const clean = String(text || '').replace(/\s+/g, ' ').trim();
    const lines = [];
    if (clean) {
      for (let i = 0; i < clean.length && lines.length < 17; i += 25) lines.push(clean.slice(i, i + 25));
    }
    const titleLines = [];
    const t = String(title || '未命名').trim();
    for (let i = 0; i < t.length && titleLines.length < 2; i += 12) titleLines.push(t.slice(i, i + 12));
    const titleSvg = titleLines.map((ln, i) => `<text x="30" y="${60 + i * 25}" font-family="Georgia, 'Songti SC', serif" font-size="18" font-weight="700" fill="#24332f">${esc(ln)}</text>`).join('');
    const bodySvg = lines.map((ln, i) => `<text x="30" y="${142 + i * 21}" font-family="Georgia, 'Songti SC', serif" font-size="11.5" fill="#3c4a46">${esc(ln)}</text>`).join('');
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">`
      + `<rect width="${W}" height="${H}" fill="#f7f3e8"/>`
      + `<rect x="0" y="0" width="10" height="${H}" fill="#2f6d5e" opacity=".86"/>`
      + `<rect x="22" y="22" width="${W - 44}" height="${H - 44}" fill="none" stroke="#ded7c5" stroke-width="1"/>`
      + titleSvg
      + `<line x1="30" y1="106" x2="${W - 30}" y2="106" stroke="#c9c0aa" stroke-width="1"/>`
      + (bodySvg || `<text x="30" y="152" font-family="Georgia, serif" font-size="12" fill="#7a8583">（第一页暂无可用文字）</text>`)
      + `</svg>`;
    return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
  }

  function zipPathJoin(dir, href) {
    let h = String(href || '').split('#')[0].split('?')[0];
    try { h = decodeURIComponent(h); } catch (_) { /* ignore */ }
    const parts = `${dir ? `${dir}/` : ''}${h}`.split('/');
    const out = [];
    parts.forEach((p) => {
      if (!p || p === '.') return;
      if (p === '..') out.pop();
      else out.push(p);
    });
    return out.join('/');
  }

  function zipFindFile(zip, path) {
    const want = String(path || '').replace(/^\/+/, '');
    const files = zip?.files || {};
    if (files[want] && !files[want].dir) return files[want];
    const lower = want.toLowerCase();
    const hit = Object.keys(files).find((k) => !files[k].dir && k.toLowerCase() === lower);
    return hit ? files[hit] : null;
  }

  // 从 EPUB 中提取真实封面图片；没有封面图时取第一页（优先页内图片，其次第一页文字），最后兜底书页封面
  async function extractEpubCover(buffer, fallbackTitle) {
    if (!window.JSZip) return fallbackPageCover(fallbackTitle, '');
    const zip = await window.JSZip.loadAsync(buffer);
    let opfPath = '';
    const containerFile = zipFindFile(zip, 'META-INF/container.xml');
    if (containerFile) {
      try {
        const xml = new DOMParser().parseFromString(await containerFile.async('string'), 'application/xml');
        const rf = xml.getElementsByTagNameNS('*', 'rootfile')[0] || xml.getElementsByTagName('rootfile')[0];
        opfPath = rf?.getAttribute('full-path') || '';
      } catch (_) { /* ignore */ }
    }
    if (!opfPath) {
      opfPath = Object.keys(zip.files).find((k) => /\.opf$/i.test(k)) || '';
    }
    const opfDir = opfPath.includes('/') ? opfPath.slice(0, opfPath.lastIndexOf('/')) : '';
    let titleFromOpf = '';
    let spineHrefs = [];
    const candidates = [];

    if (opfPath) {
      const opfFile = zipFindFile(zip, opfPath);
      if (opfFile) {
        try {
          const xml = new DOMParser().parseFromString(await opfFile.async('string'), 'application/xml');
          const items = Array.from(xml.getElementsByTagNameNS('*', 'item'));
          const manifest = new Map();
          items.forEach((it) => {
            const id = it.getAttribute('id');
            const href = it.getAttribute('href');
            if (!id || !href) return;
            manifest.set(id, { href, type: it.getAttribute('media-type') || '', props: it.getAttribute('properties') || '' });
          });
          const spineItems = Array.from(xml.getElementsByTagNameNS('*', 'itemref'));
          spineHrefs = spineItems.map((it) => manifest.get(it.getAttribute('idref'))?.href).filter(Boolean);
          const titleEl = xml.getElementsByTagNameNS('*', 'title')[0] || xml.getElementsByTagName('dc:title')[0];
          titleFromOpf = titleEl?.textContent?.trim() || '';
          // EPUB3：properties="cover-image"
          items.forEach((it) => {
            if ((it.getAttribute('properties') || '').split(/\s+/).includes('cover-image')) candidates.push(it.getAttribute('href'));
          });
          // EPUB2：<meta name="cover" content="封面 item id">
          Array.from(xml.getElementsByTagNameNS('*', 'meta')).forEach((m) => {
            if (String(m.getAttribute('name') || '').toLowerCase() === 'cover') {
              const item = manifest.get(m.getAttribute('content'));
              if (item) candidates.push(item.href);
            }
          });
          // guide <reference type="cover">
          Array.from(xml.getElementsByTagNameNS('*', 'reference')).forEach((r) => {
            if (String(r.getAttribute('type') || '').toLowerCase() === 'cover') candidates.push(r.getAttribute('href'));
          });
          // 常见命名兜底：id 或文件名包含 cover 的图片
          items.forEach((it) => {
            const href = it.getAttribute('href') || '';
            const type = it.getAttribute('media-type') || '';
            if ((type.startsWith('image/') || /\.(jpe?g|png|webp|gif|bmp|svg)$/i.test(href))
              && (/cover/i.test(it.getAttribute('id') || '') || /cover/i.test(href))) {
              candidates.push(href);
            }
          });
        } catch (err) {
          console.warn('解析 OPF 失败', err);
        }
      }
    }

    const tryImageFile = async (file, path) => {
      if (!file) return '';
      try {
        if (/\.svg$/i.test(path)) {
          const txt = await file.async('string');
          if (txt && txt.length < 400000) return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(txt)}`;
          return '';
        }
        const blob = new Blob([await file.async('uint8array')], { type: mimeOfZipPath(path) });
        return await blobToCoverDataUrl(blob);
      } catch (_) {
        return '';
      }
    };

    // 1) 依次尝试封面候选
    const seen = new Set();
    for (const cand of candidates) {
      const path = zipPathJoin(opfDir, cand);
      if (!path || seen.has(path)) continue;
      seen.add(path);
      const file = zipFindFile(zip, path);
      if (!file) continue;
      if (/\.(x?html?|htm)$/i.test(path)) {
        // guide 指向 XHTML：尝试取其中第一张图，否则继续
        try {
          const html = await file.async('string');
          const src = (html.match(/<(?:img|image)[^>]+(?:src|xlink:href)=["']([^"']+)["']/i) || [])[1];
          if (src) {
            const imgPath = zipPathJoin(path.slice(0, path.lastIndexOf('/')), src);
            const data = await tryImageFile(zipFindFile(zip, imgPath), imgPath);
            if (data) return data;
          }
        } catch (_) { /* ignore */ }
        continue;
      }
      const data = await tryImageFile(file, path);
      if (data) return data;
    }

    // 2) 没有封面：取第一页（优先页内第一张图，否则用第一页文字生成书页封面）
    let firstPageText = '';
    for (const href of spineHrefs.slice(0, 2)) {
      const path = zipPathJoin(opfDir, href);
      const file = zipFindFile(zip, path);
      if (!file) continue;
      let html = '';
      try { html = await file.async('string'); } catch (_) { continue; }
      const src = (html.match(/<(?:img|image)[^>]+(?:src|xlink:href)=["']([^"']+)["']/i) || [])[1];
      if (src) {
        const imgPath = zipPathJoin(path.slice(0, path.lastIndexOf('/')), src);
        const data = await tryImageFile(zipFindFile(zip, imgPath), imgPath);
        if (data) return data;
      }
      try {
        const doc = new DOMParser().parseFromString(html, 'text/html');
        doc.querySelectorAll('script, style, rt, rp').forEach((n) => n.remove());
        const txt = String(doc.body?.textContent || '').replace(/\s+/g, ' ').trim();
        if (txt) { firstPageText = txt.slice(0, 520); break; }
      } catch (_) { /* ignore */ }
    }
    return fallbackPageCover(titleFromOpf || fallbackTitle || '未命名', firstPageText);
  }

  async function persistBookCover(book, cover) {
    if (!book || !cover) return;
    book.cover = cover;
    renderShelf();
    try {
      await api(`/api/books/${book.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ cover }),
      });
    } catch (err) {
      console.warn('封面保存失败', err);
    }
  }

  async function extractCoverForBook(book, buffer) {
    if (!book || book.cover) return;
    try {
      const cover = await extractEpubCover(buffer, book.name);
      if (cover) await persistBookCover(book, cover);
    } catch (err) {
      console.warn(`提取《${book.name}》封面失败`, err);
      const fallback = fallbackPageCover(book.name, '');
      if (fallback) await persistBookCover(book, fallback);
    }
  }

  // 给之前导入、还没有保存封面的书补齐封面（后台逐个处理，避免同时占用过多内存）
  async function ensureBookCovers() {
    if (coverBackfillRunning) return;
    const pending = (state.books || []).filter((b) => b && !b.cover);
    if (!pending.length) return;
    coverBackfillRunning = true;
    try {
      for (const book of pending) {
        if (book.cover || !state.books.includes(book)) continue;
        try {
          const res = await fetch(`/api/books/${book.id}/file`);
          if (res.ok) await extractCoverForBook(book, await res.arrayBuffer());
        } catch (err) {
          console.warn(`读取《${book.name}》生成封面失败`, err);
        }
        await new Promise((r) => setTimeout(r, 20));
      }
    } finally {
      coverBackfillRunning = false;
    }
  }

  // ---------------------------------------------------------------- books / navigation
  function openShelf() {
    if (readAloud.active) stopReadAloud();
    state.shelfOpen = true;
    restoreReadingState();
    document.body.classList.add('shelf-open');
    $('#shelf-page').hidden = false;
    $('#shelf-close').textContent = state.currentBookId ? '继续阅读' : '返回阅读';
    renderShelf();
    syncShelfSidebarSpace();
    ensureBookCovers();
  }

  function closeShelf() {
    state.shelfOpen = false;
    document.body.classList.remove('shelf-open');
    $('#shelf-page').hidden = true;
    const page = $('#shelf-page');
    if (page) page.style.right = '';
  }

  // 书架打开时右侧栏保留可见可用（生词本 / 查词 / 设置等），书架区域自动让出右侧栏宽度
  function syncShelfSidebarSpace() {
    const page = $('#shelf-page');
    if (!page) return;
    if (!state.shelfOpen) { page.style.right = ''; return; }
    const panel = $('#right-panel');
    const hidden = state.settings.rightCollapsed || !panel || getComputedStyle(panel).display === 'none';
    const w = hidden ? 0 : Math.ceil(panel.getBoundingClientRect().width || 0);
    page.style.right = w ? `${w}px` : '0px';
  }

  function renderShelf() {
    const grid = $('#shelf-grid');
    const empty = $('#shelf-empty');
    const countEl = $('#book-count');
    if (!grid || !empty) return;
    const keyword = String($('#shelf-filter')?.value || '').trim().toLowerCase();
    const list = state.books.filter((b) => !keyword || String(b.name || '').toLowerCase().includes(keyword));
    countEl.textContent = keyword
      ? `${list.length} / ${state.books.length} 本`
      : `${state.books.length} 本`;
    grid.innerHTML = '';
    const listView = state.settings.shelfView === 'list';
    grid.classList.toggle('list-view', listView);
    const viewBtn = $('#shelf-view-toggle');
    if (viewBtn) viewBtn.textContent = listView ? '▦ 封面' : '☰ 列表';

    const noBooks = state.books.length === 0;
    const noMatch = !!keyword && !list.length && !noBooks;
    empty.hidden = !(noBooks || noMatch);
    if (noBooks || noMatch) {
      empty.querySelector('h2').textContent = noBooks ? '书架还是空的' : '没有匹配的书';
      empty.querySelector('p').textContent = noBooks ? '导入本地 EPUB 英文书，开始沉浸式精读。' : '换个关键词试试。';
      empty.querySelector('button').hidden = !noBooks;
    }
    if (!list.length) return;

    for (const b of list) {
      const active = b.id === state.currentBookId;
      const card = el('div', `shelf-card${active ? ' active' : ''}`);
      card.title = `打开《${b.name || '未命名'}》`;

      const cover = el('div', `shelf-cover${b.cover ? ' has-img' : ' pending'}`);
      if (b.cover) {
        const img = el('img', 'shelf-cover-img');
        img.src = b.cover;
        img.alt = `《${b.name || '未命名'}》封面`;
        img.loading = 'lazy';
        img.draggable = false;
        cover.appendChild(img);
      } else {
        // 尚未提取封面时的临时占位（后台会很快替换为真实封面 / 第一页）
        cover.appendChild(el('span', 'shelf-cover-letter', (b.name || 'E').trim().slice(0, 1).toUpperCase() || 'E'));
        cover.appendChild(el('span', 'shelf-cover-title', b.name || '未命名'));
      }
      if (active) cover.appendChild(el('span', 'shelf-card-badge', '在读'));
      card.appendChild(cover);

      const body = el('div', 'shelf-card-body');
      body.appendChild(el('div', 'shelf-card-name', b.name || '未命名'));
      const progress = Math.max(0, Math.min(100, Number(b.progress) || 0));
      body.appendChild(el(
        'div',
        'shelf-card-meta',
        `${Math.round((b.size || 0) / 1024)} KB · ${progress ? `已读 ${progress}%` : '未开始'}`
      ));
      const bar = el('div', 'shelf-progress');
      const fill = el('i');
      fill.style.width = `${progress}%`;
      bar.appendChild(fill);
      body.appendChild(bar);
      card.appendChild(body);

      const del = el('button', 'shelf-card-del', '×');
      del.type = 'button';
      del.title = '从书架移除';
      del.onclick = async (e) => {
        e.stopPropagation();
        if (!confirm(`确定从书架移除《${b.name}》？书籍文件也会删除。`)) return;
        await api(`/api/books/${b.id}`, { method: 'DELETE' });
        state.books = state.books.filter((x) => x.id !== b.id);
        if (state.currentBookId === b.id) {
          state.book?.destroy();
          state.book = null;
          state.rendition = null;
          state.currentBookId = '';
          clearReadAnchor();
          state.paraEntries = [];
          state.bookmarks = (state.bookmarks || []).filter((bm) => bm.bookId !== b.id);
          closeBookmarkEditor();
          try { localStorage.removeItem(paraStorageKey(b.id)); } catch (_) { /* ignore */ }
          renderParaTransPane();
          renderBookmarks();
          state.toc = [];
          lastLocation = null;
          $('#viewer').innerHTML = '';
          document.body.classList.remove('book-open');
          renderBookNav();
          $('#empty-state').hidden = false;
          $('#toc-book-name').textContent = '未打开书籍';
          $('#chapter-label').textContent = '尚未打开书籍';
          $('#status-book').textContent = '未打开书籍';
          $('#status-progress').textContent = '阅读进度 0%';
          renderToc();
        }
        renderShelf();
        saveState();
      };
      card.appendChild(del);

      card.onclick = () => openBook(b.id);
      grid.appendChild(card);
    }
  }

  function normalizeTocHref(raw) {
    let v = String(raw || '').trim();
    if (!v) return '';
    v = v.replace(/^\.\//, '').replace(/^\/+/, '');
    try { v = decodeURIComponent(v); } catch (_) { /* ignore */ }
    return v;
  }

  function tocBaseHref(raw) {
    let v = String(raw || '').split('#')[0].split('/').pop().toLowerCase();
    try { v = decodeURIComponent(v); } catch (_) { /* ignore */ }
    // calibre 拆分后的同一章可能叫 xxx_split_001.html，目录指向 xxx_split_000.html
    return v.replace(/_split_\d+(?=\.)/, '');
  }

  // 把 epub.js 的嵌套目录（subitems）整理成树 + 前序扁平索引
  function buildTocIndex() {
    state.tocCollapsed = new Set();
    state.tocTree = [];
    state.tocFlat = [];
    state.activeTocKey = '';
    const walk = (items, depth, prefix, parentKeys) => {
      const out = [];
      (Array.isArray(items) ? items : []).forEach((item, idx) => {
        if (!item) return;
        const key = `${prefix}${idx}`;
        const label = String(item.label || '').replace(/\s+/g, ' ').trim() || '未命名章节';
        const href = typeof item.href === 'string' ? item.href : '';
        const subitems = Array.isArray(item.subitems) ? item.subitems : [];
        const node = { key, label, href, depth, parentKeys, children: [] };
        out.push(node);
        state.tocFlat.push(node);
        if (subitems.length) {
          node.children = walk(subitems, depth + 1, `${key}-`, [...parentKeys, key]);
        }
      });
      return out;
    };
    state.tocTree = walk(state.toc, 0, '', []);
  }

  function renderToc() {
    const box = $('#toc-list');
    if (!box) return;
    if (state._tocBuiltFrom !== state.toc) {
      state._tocBuiltFrom = state.toc;
      buildTocIndex();
    }
    const keepScroll = box.scrollTop;
    box.innerHTML = '';
    if (!state.tocFlat.length) {
      box.appendChild(el('div', 'vocab-empty', '暂无目录'));
      return;
    }
    const renderNodes = (nodes, container) => {
      nodes.forEach((node) => {
        const wrap = el('div', 'toc-node');
        const row = el('div', 'toc-row');
        row.style.setProperty('--toc-depth', String(node.depth));
        const hasKids = node.children.length > 0;

        if (hasKids) {
          const collapsed = state.tocCollapsed.has(node.key);
          const toggle = el('button', 'toc-toggle', collapsed ? '▸' : '▾');
          toggle.type = 'button';
          toggle.title = collapsed ? '展开子目录' : '折叠子目录';
          toggle.setAttribute('aria-expanded', collapsed ? 'false' : 'true');
          toggle.setAttribute('aria-label', collapsed ? '展开子目录' : '折叠子目录');
          toggle.onclick = (ev) => {
            ev.stopPropagation();
            const top = box.scrollTop;
            if (state.tocCollapsed.has(node.key)) state.tocCollapsed.delete(node.key);
            else state.tocCollapsed.add(node.key);
            renderToc();
            box.scrollTop = top;
          };
          row.appendChild(toggle);
        } else {
          const leaf = el('span', 'toc-toggle toc-toggle-leaf');
          leaf.setAttribute('aria-hidden', 'true');
          row.appendChild(leaf);
        }

        const btn = el('button', `toc-item${state.activeTocKey === node.key ? ' active' : ''}`, node.label);
        btn.type = 'button';
        btn.title = node.label;
        btn.dataset.key = node.key;
        btn.dataset.href = node.href || '';
        btn.onclick = () => {
          if (!node.href || !state.rendition) return;
          state.activeTocKey = node.key;
          state.tocPinKey = node.key;
          state.tocPinUntil = Date.now() + 4000;
          $('#chapter-label').textContent = node.label;
          box.querySelectorAll('.toc-item').forEach((x) => {
            x.classList.toggle('active', x.dataset.key === node.key);
          });
          jumpToToc(node);
        };
        row.appendChild(btn);
        wrap.appendChild(row);

        if (hasKids && !state.tocCollapsed.has(node.key)) {
          const kids = el('div', 'toc-children');
          renderNodes(node.children, kids);
          wrap.appendChild(kids);
        }
        container.appendChild(wrap);
      });
    };
    const tree = el('div', 'toc-tree');
    renderNodes(state.tocTree, tree);
    box.appendChild(tree);
    box.scrollTop = keepScroll;
  }

  function safeCurrentLocation() {
    try {
      return state.rendition?.currentLocation?.() || null;
    } catch (_) {
      return null;
    }
  }

  function getContainer() {
    return document.querySelector('#viewer .epub-container');
  }

  // 目录跳转：epub.js 连续滚动模式对 display(href) 的定位有偏移，这里按目标章节/锚点自行精确对齐
  function tocPathKey(raw) {
    let v = String(raw || '').split('#')[0].split('?')[0].replace(/\\/g, '/');
    v = v.replace(/^\.\//, '').replace(/^\/+/, '');
    try { v = decodeURIComponent(v); } catch (_) { /* ignore */ }
    return v.toLowerCase();
  }

  function sameTocPath(a, b) {
    const x = tocPathKey(a);
    const y = tocPathKey(b);
    if (!x || !y) return false;
    if (x === y) return true;
    return x.endsWith(`/${y}`) || y.endsWith(`/${x}`);
  }

  function findViewForHref(href) {
    const m = state.rendition?.manager;
    const views = m?.views?.all?.() || m?.views?._views || [];
    return views.find((v) => v?.section && sameTocPath(v.section.href, href)) || null;
  }

  function tocTargetNode(doc, href) {
    if (!doc || !doc.body) return null;
    const hashAt = String(href || '').indexOf('#');
    if (hashAt >= 0) {
      let frag = String(href).slice(hashAt + 1);
      try { frag = decodeURIComponent(frag); } catch (_) { /* ignore */ }
      if (frag) {
        let el = null;
        try { el = doc.getElementById(frag); } catch (_) { /* ignore */ }
        if (!el) { try { el = doc.getElementsByName(frag)[0] || null; } catch (_) { /* ignore */ } }
        if (!el) {
          try {
            const escaped = frag.replace(/["\\]/g, '\\$&');
            el = doc.querySelector(`[id="${escaped}"], [name="${escaped}"]`);
          } catch (_) { /* ignore */ }
        }
        if (el) return el;
      }
    }
    const kids = Array.from(doc.body.children || []);
    for (const n of kids) {
      if (!n || n.nodeType !== 1) continue;
      if (/^(SCRIPT|STYLE|LINK|META)$/i.test(n.tagName)) continue;
      const text = (n.textContent || '').trim();
      if (text || /^(IMG|SVG|FIGURE|TABLE)$/i.test(n.tagName)) return n;
    }
    return doc.body;
  }

  function alignToTocTarget(href) {
    const view = findViewForHref(href);
    const doc = view?.contents?.document;
    if (!doc || !doc.body) return false;
    const frame = doc.defaultView?.frameElement;
    const c = getContainer();
    if (!frame || !frame.isConnected || !c) return false;
    const target = tocTargetNode(doc, href);
    if (!target) return false;
    let fr;
    let tr;
    try {
      fr = frame.getBoundingClientRect();
      tr = target.getBoundingClientRect();
    } catch (_) { return false; }
    if (!fr || !tr || (!tr.width && !tr.height)) return false;
    const cr = c.getBoundingClientRect();
    if (isPaginated()) {
      const delta = Number(state.rendition?.manager?.layout?.delta) || cr.width || 1;
      const contentX = fr.left - cr.left + (c.scrollLeft || 0) + tr.left;
      const max = Math.max(0, c.scrollWidth - c.clientWidth);
      const pageX = Math.floor(Math.max(0, contentX) / delta) * delta;
      c.scrollLeft = Math.max(0, Math.min(max, pageX));
    } else {
      // 目标在容器内容中的纵坐标：让目标顶部停在阅读区顶部下方 10px
      const delta = (fr.top + tr.top) - (cr.top + 10);
      const max = Math.max(0, c.scrollHeight - c.clientHeight);
      c.scrollTop = Math.max(0, Math.min(max, (c.scrollTop || 0) + delta));
    }
    scheduleLocationUpdate();
    return true;
  }

  async function jumpToToc(node) {
    if (!state.rendition || !node?.href) return;
    if (readAloud.active) stopReadAloud();
    const href = node.href;
    const token = ++tocJumpToken;
    hideSelectionToolbar();
    const panel = $('#translation-panel');
    if (panel) panel.hidden = true;
    try { await state.rendition.display(href); } catch (_) { /* ignore */ }
    if (token !== tocJumpToken) return;
    const apply = () => {
      if (token !== tocJumpToken) return;
      alignToTocTarget(href);
    };
    requestAnimationFrame(() => {
      apply();
      setTimeout(apply, 120);
      setTimeout(apply, 420);
      setTimeout(apply, 800);
    });
  }

  function findTocItem(href) {
    const norm = normalizeTocHref(href);
    if (!norm) return null;
    const flat = state.tocFlat || [];
    const exact = flat.find((t) => t.href && normalizeTocHref(t.href) === norm);
    if (exact) return exact;
    const normBase = tocBaseHref(norm);
    if (!normBase) return null;
    return flat.find((t) => t.href && tocBaseHref(t.href) === normBase)
      || flat.find((t) => t.href && norm.includes(normalizeTocHref(t.href).split('#')[0]))
      || null;
  }

  function computeProgress(loc) {
    // epub.js 未预先生成 locations 时 percentage 不可靠，按「脊柱章节 + 章节内位置」计算
    const book = state.book;
    const container = getContainer();
    const idx = Number(loc?.start?.index);
    const spineLen = Number(book?.spine?.length);
    if (Number.isFinite(idx) && spineLen > 0) {
      let frac = 0;
      if (container) {
        const views = state.rendition?.manager?.views?.all?.() || [];
        const view = views.find((v) => v?.section?.index === idx);
        if (view) {
          try {
            const vr = view.position();
            const cr = container.getBoundingClientRect();
            if (state.rendition?.manager?.isPaginated) {
              // 分页/双页模式：横向卷动，用视口中心落在本章的横向比例估算
              const vw = vr.width || view.width || 1;
              const offsetLeft = vr.left - cr.left + (container.scrollLeft || 0);
              const rel = ((container.scrollLeft || 0) + (container.clientWidth || 0) / 2 - offsetLeft) / vw;
              frac = Math.max(0, Math.min(1, rel));
            } else {
              const offsetTop = vr.top - cr.top + container.scrollTop;
              const vh = vr.height || view.height?.() || 1;
              const rel = (container.scrollTop + container.clientHeight * 0.5 - offsetTop) / vh;
              frac = Math.max(0, Math.min(1, rel));
            }
          } catch (_) { /* ignore */ }
        } else if (state.rendition?.manager?.isPaginated) {
          frac = 0;
        } else {
          const maxY = (container.scrollHeight || 0) - (container.clientHeight || 0);
          if (maxY > 0) frac = Math.max(0, Math.min(1, container.scrollTop / maxY));
        }
      }
      return Math.max(0, Math.min(100, Math.round(((idx + frac) / spineLen) * 100)));
    }
    const percentage = loc?.start?.percentage;
    if (percentage != null && Number.isFinite(Number(percentage))) {
      return Math.round(Math.max(0, Math.min(1, Number(percentage))) * 100);
    }
    if (container) {
      const maxY = (container.scrollHeight || 0) - (container.clientHeight || 0);
      if (maxY > 0) return Math.min(100, Math.round((container.scrollTop / maxY) * 100));
    }
    return 0;
  }

  // 更新阅读进度与章节信息；仅在位置事件/渲染完成时调用，避免滚动中频繁计算 CFI
  function updateLocation(loc) {
    const located = loc || safeCurrentLocation();
    const pct = computeProgress(located);
    lastLocation = located || lastLocation;
    $('#status-progress').textContent = `阅读进度 ${pct}%`;
    updateBookNav(located || lastLocation);
    if (!located) return;
    state.currentCfi = located.start?.cfi || '';
    const href = located.start?.href || state.book?.spine?.get?.(located.start?.index)?.href || '';
    if (href) {
      state.currentHref = href;
      const chap = chapterInfoForHref(href);
      if (chap.key !== state.currentChapterKey) {
        state.currentChapterKey = chap.key;
        if (readAnchor && readAnchor.doc && readAnchor.doc !== currentReadDoc()) {
          clearReadAnchor();
        }
        if (readAloud.active && readAloud.chapterKey && readAloud.chapterKey !== chap.key) stopReadAloud();
        if (state.paraEntries && state.paraEntries.length) renderTransCards();
      }
      // 点击目录后的短时间内保持所点目录项为当前章节（短小的 PART 分节页用自动定位会被相邻章覆盖）
      if (state.tocPinKey && Date.now() < state.tocPinUntil) {
        const pinned = state.tocFlat.find((t) => t.key === state.tocPinKey);
        if (pinned && $('#chapter-label').textContent !== pinned.label) {
          $('#chapter-label').textContent = pinned.label;
        }
      } else {
        state.tocPinKey = '';
        const tocItem = findTocItem(href);
        const label = tocItem?.label || (located.start?.chapter || '正文');
        if ($('#chapter-label').textContent !== label) $('#chapter-label').textContent = label;
        if (tocItem) {
          const prevKey = state.activeTocKey;
          state.activeTocKey = tocItem.key;
          let reopened = false;
          // 当前章节变化时，自动展开它所在的各级父目录
          if (prevKey !== tocItem.key) {
            tocItem.parentKeys.forEach((k) => {
              if (state.tocCollapsed.has(k)) {
                state.tocCollapsed.delete(k);
                reopened = true;
              }
            });
            if (reopened) renderToc();
          }
          $('#toc-list').querySelectorAll('.toc-item').forEach((btn) => {
            btn.classList.toggle('active', btn.dataset.key === tocItem.key);
          });
          if (prevKey !== tocItem.key) {
            const active = $('#toc-list').querySelector('.toc-item.active');
            if (active) {
              try { active.scrollIntoView({ block: 'nearest' }); } catch (_) { /* ignore */ }
            }
          }
        }
      }
    }
    clearTimeout(progressTimer);
    // 翻页/滚动后刷新朗读控制条（空闲时显示当前阅读位置，并同步「朗读译文」是否可用）
    updateReadBarUI();
    progressTimer = setTimeout(() => {
      if (!state.currentBookId) return;
      const book = state.books.find((b) => b.id === state.currentBookId);
      if (!book) return;
      book.cfi = state.currentCfi;
      book.progress = pct;
      api(`/api/books/${book.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ cfi: book.cfi, progress: pct }),
      }).catch(() => {});
    }, 1000);
  }

  function scheduleLocationUpdate() {
    clearTimeout(relocateTimer);
    relocateTimer = setTimeout(() => updateLocation(), 140);
  }

  // ---------------------------------------------------------------- 底部章节导航（全书章节位置条 + 上一章/下一章）
  function spineHrefAt(idx) {
    try { return state.book?.spine?.get?.(Number(idx))?.href || ''; } catch (_) { return ''; }
  }

  function spineLabelAt(idx) {
    const href = spineHrefAt(idx);
    if (!href) return '';
    try {
      const item = findTocItem(href);
      if (item?.label) return item.label;
      const norm = normalizeTocHref(href);
      const base = tocBaseHref(href);
      const hit = (state.tocFlat || []).find((t) => {
        if (!t?.href) return false;
        return normalizeTocHref(t.href) === norm || (base && tocBaseHref(t.href) === base);
      });
      return hit?.label || '';
    } catch (_) { return ''; }
  }

  function chapterProgressInfo(loc) {
    const total = Number(state.book?.spine?.length) || 0;
    if (!total) return { index: 0, frac: 0, total: 0, pct: 0 };
    let index = Number(loc?.start?.index);
    if (!Number.isFinite(index) || index < 0) {
      const view = findViewOfDoc(getDoc());
      index = Number(view?.section?.index);
    }
    if (!Number.isFinite(index) || index < 0) index = 0;
    index = Math.max(0, Math.min(total - 1, Math.round(index)));
    let frac = 0;
    const container = getContainer();
    if (container) {
      if (isPaginated()) {
        const views = state.rendition?.manager?.views?.all?.() || [];
        const view = views.find((v) => v?.section?.index === index);
        if (view) {
          try {
            const vr = view.position();
            const cr = container.getBoundingClientRect();
            const vw = vr.width || view.width?.() || 1;
            const offsetLeft = vr.left - cr.left + (container.scrollLeft || 0);
            const rel = ((container.scrollLeft || 0) + (container.clientWidth || 0) / 2 - offsetLeft) / vw;
            frac = Math.max(0, Math.min(1, rel));
          } catch (_) { /* ignore */ }
        }
      } else {
        const max = Math.max(0, (container.scrollHeight || 0) - (container.clientHeight || 0));
        frac = max > 0 ? Math.max(0, Math.min(1, (container.scrollTop || 0) / max)) : 0;
      }
    }
    const pct = Math.max(0, Math.min(100, Math.round(((index + frac) / total) * 100)));
    return { index, frac, total, pct };
  }

  function updateBookNav(loc) {
    const nav = $('#book-nav');
    if (!nav || nav.hidden) return;
    const total = Number(state.book?.spine?.length) || 0;
    if (!total) return;
    const info = chapterProgressInfo(loc || lastLocation);
    const fracAll = Math.max(0, Math.min(1, (info.index + info.frac) / total));
    const pctAll = Math.round(fracAll * 100);
    const href = spineHrefAt(info.index) || state.currentHref || '';
    let title = '';
    const item = href ? findTocItem(href) : null;
    if (item?.label) title = String(item.label).trim();
    if (!title) {
      const raw = String($('#chapter-label')?.textContent || '').trim();
      if (raw && raw !== '尚未打开书籍') title = raw;
    }
    const chapterEl = $('#bn-chapter');
    if (chapterEl) chapterEl.textContent = `第 ${info.index + 1} / ${total} 章`;
    const titleEl = $('#bn-title');
    if (titleEl) {
      titleEl.textContent = title;
      titleEl.title = title;
    }
    const pctEl = $('#bn-pct');
    if (pctEl) pctEl.textContent = `全书 ${pctAll}% · 本章 ${Math.round(info.frac * 100)}%`;
    const prev = $('#bn-prev');
    if (prev) prev.disabled = info.index <= 0;
    const next = $('#bn-next');
    if (next) next.disabled = info.index >= total - 1;
    const segs = $('#bn-segs');
    if (segs) {
      if (navLastIdx >= 0 && navLastIdx !== info.index) segs.children[navLastIdx]?.classList.remove('on');
      if (segs.children[info.index]) segs.children[info.index].classList.add('on');
      navLastIdx = info.index;
    }
    const track = $('#bn-track');
    if (track) {
      track.setAttribute('aria-valuenow', String(info.index + 1));
      track.setAttribute('aria-valuetext', `第 ${info.index + 1} / ${total} 章${title ? ` ${title}` : ''}，全书 ${pctAll}%`);
    }
    if (!navDrag) {
      const thumb = $('#bn-thumb');
      if (thumb) thumb.style.left = `${(fracAll * 100).toFixed(2)}%`;
      const fill = $('#bn-fill');
      if (fill) fill.style.width = `${(fracAll * 100).toFixed(2)}%`;
    }
  }

  // 重新建立当前书的章节分段条（按书脊章节等分）
  function renderBookNav() {
    const nav = $('#book-nav');
    if (!nav) return;
    const total = Number(state.book?.spine?.length) || 0;
    const show = !!state.currentBookId && !!state.book && total > 0;
    nav.hidden = !show;
    document.body.classList.toggle('book-open', show);
    if (!show) {
      navBuiltFor = '';
      navLastIdx = -1;
      return;
    }
    const sig = `${state.currentBookId}:${total}`;
    const segs = $('#bn-segs');
    if (segs && (navBuiltFor !== sig || segs.children.length !== total)) {
      segs.innerHTML = '';
      const frag = document.createDocumentFragment();
      for (let i = 0; i < total; i += 1) {
        const seg = document.createElement('span');
        seg.className = 'bn-seg';
        seg.dataset.idx = String(i);
        frag.appendChild(seg);
      }
      segs.appendChild(frag);
      navBuiltFor = sig;
      navLastIdx = -1;
    }
    const track = $('#bn-track');
    if (track) {
      track.setAttribute('aria-valuemin', '1');
      track.setAttribute('aria-valuemax', String(total));
    }
    updateBookNav();
  }

  // 跳转到指定章节（0 起始的书脊索引）。edge='bottom' 用于向上跨章时停在上一章末尾
  async function goToChapter(idx, opts = {}) {
    const spine = state.book?.spine;
    const total = Number(spine?.length) || 0;
    if (!state.rendition || !spine || !total || chapterNavPending) return;
    const target = Math.max(0, Math.min(total - 1, Math.round(Number(idx) || 0)));
    const href = spineHrefAt(target);
    if (!href) return;
    if (readAloud.active) stopReadAloud();
    chapterNavPending = true;
    hideSelectionToolbar();
    const panel = $('#translation-panel');
    if (panel) panel.hidden = true;
    try {
      await state.rendition.display(href);
      if (opts.edge === 'bottom') {
        await new Promise((r) => setTimeout(r, 80));
        const c = getContainer();
        if (c) c.scrollTop = Math.max(0, c.scrollHeight - c.clientHeight);
      } else {
        const c = getContainer();
        if (c) c.scrollTop = 0;
      }
    } catch (_) { /* ignore */ }
    chapterNavPending = false;
    scheduleLocationUpdate();
    updateBookNav();
    scheduleParaLayout();
    setTimeout(() => { scheduleLocationUpdate(); updateBookNav(); }, 280);
    setTimeout(() => { scheduleLocationUpdate(); updateBookNav(); }, 720);
  }

  function stepChapter(dir) {
    const total = Number(state.book?.spine?.length) || 0;
    if (!total) return;
    const cur = chapterProgressInfo(lastLocation).index;
    const target = Math.max(0, Math.min(total - 1, cur + dir));
    if (target === cur) return;
    goToChapter(target);
  }

  // 滚到当前章节首/尾后继续滚动：累积一定距离后切换到相邻章节，带冷却避免惯性连翻
  function maybeTurnChapterByWheel(deltaY) {
    if (!state.book || isPaginated()) return;
    const total = Number(state.book?.spine?.length) || 0;
    if (!total) return;
    const now = Date.now();
    if (chapterNavPending || now < chapterNavLockUntil) return;
    const c = getContainer();
    if (!c) return;
    const max = Math.max(0, c.scrollHeight - c.clientHeight);
    const dir = deltaY > 0 ? 1 : -1;
    const atBottom = c.scrollTop >= max - 1;
    const atTop = c.scrollTop <= 0;
    if ((dir > 0 && !atBottom) || (dir < 0 && !atTop)) {
      chapterBoundaryAcc = 0;
      return;
    }
    const cur = chapterProgressInfo(lastLocation).index;
    const target = cur + dir;
    if (target < 0 || target >= total) {
      chapterBoundaryAcc = 0;
      return;
    }
    chapterBoundaryAcc += deltaY;
    clearTimeout(chapterBoundaryTimer);
    chapterBoundaryTimer = setTimeout(() => { chapterBoundaryAcc = 0; }, 220);
    if (Math.abs(chapterBoundaryAcc) < 60) return;
    chapterBoundaryAcc = 0;
    clearTimeout(chapterBoundaryTimer);
    chapterNavLockUntil = now + 700;
    goToChapter(target, { edge: dir < 0 ? 'bottom' : 'top' });
  }

  function bindBookNav() {
    const nav = $('#book-nav');
    if (!nav || nav.dataset.bound) return;
    nav.dataset.bound = '1';
    const prevBtn = $('#bn-prev');
    const nextBtn = $('#bn-next');
    if (prevBtn) prevBtn.onclick = () => stepChapter(-1);
    if (nextBtn) nextBtn.onclick = () => stepChapter(1);
    const track = $('#bn-track');
    const tip = $('#bn-tip');
    if (!track) return;
    const fracFromEvent = (e) => {
      const r = track.getBoundingClientRect();
      if (!r.width) return 0;
      return Math.max(0, Math.min(1, (e.clientX - r.left) / r.width));
    };
    const idxFromFraction = (f) => {
      const total = Number(state.book?.spine?.length) || 0;
      if (!total) return -1;
      return Math.min(total - 1, Math.max(0, Math.floor(f * total)));
    };
    const showTip = (e) => {
      const f = fracFromEvent(e);
      const idx = idxFromFraction(f);
      const total = Number(state.book?.spine?.length) || 0;
      if (idx < 0 || !tip) return idx;
      const label = spineLabelAt(idx);
      tip.textContent = label ? `第 ${idx + 1} / ${total} 章 · ${label}` : `第 ${idx + 1} / ${total} 章`;
      tip.style.left = `${(f * 100).toFixed(2)}%`;
      tip.hidden = false;
      return idx;
    };
    const previewThumb = (f) => {
      const thumb = $('#bn-thumb');
      if (thumb) thumb.style.left = `${(f * 100).toFixed(2)}%`;
      const fill = $('#bn-fill');
      if (fill) fill.style.width = `${(f * 100).toFixed(2)}%`;
    };
    track.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 || !state.book) return;
      const r = track.getBoundingClientRect();
      if (!r.width) return;
      e.preventDefault();
      try { track.setPointerCapture(e.pointerId); } catch (_) { /* ignore */ }
      const f = fracFromEvent(e);
      navDrag = { pointerId: e.pointerId, fraction: f, idx: showTip(e) };
      previewThumb(f);
      track.classList.add('dragging');
    });
    track.addEventListener('pointermove', (e) => {
      if (!navDrag) { showTip(e); return; }
      if (navDrag.pointerId !== e.pointerId) return;
      const f = fracFromEvent(e);
      navDrag.fraction = f;
      navDrag.idx = showTip(e);
      previewThumb(f);
    });
    const endDrag = (e) => {
      if (!navDrag) return;
      const d = navDrag;
      navDrag = null;
      track.classList.remove('dragging');
      if (tip) tip.hidden = true;
      try { track.releasePointerCapture?.(d.pointerId); } catch (_) { /* ignore */ }
      if (!e || e.type === 'pointercancel') { updateBookNav(); return; }
      const total = Number(state.book?.spine?.length) || 0;
      if (!total) return;
      const f = fracFromEvent(e);
      const idx = idxFromFraction(f);
      const info = chapterProgressInfo(lastLocation);
      if (idx === info.index) {
        // 在当前章分段内点击/拖动：滚动模式按比例滚到本章对应位置
        if (!isPaginated()) {
          const c = getContainer();
          if (c) {
            const max = Math.max(0, c.scrollHeight - c.clientHeight);
            const local = Math.max(0, Math.min(1, f * total - idx));
            c.scrollTop = local * max;
            scheduleLocationUpdate();
            updateBookNav();
            return;
          }
        }
        updateBookNav();
        return;
      }
      goToChapter(idx);
    };
    track.addEventListener('pointerup', endDrag);
    track.addEventListener('pointercancel', endDrag);
    track.addEventListener('pointerleave', () => { if (!navDrag && tip) tip.hidden = true; });
    track.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowLeft') { e.preventDefault(); e.stopPropagation(); stepChapter(-1); }
      else if (e.key === 'ArrowRight') { e.preventDefault(); e.stopPropagation(); stepChapter(1); }
      else if (e.key === 'Home') { e.preventDefault(); e.stopPropagation(); goToChapter(0); }
      else if (e.key === 'End') { e.preventDefault(); e.stopPropagation(); goToChapter((Number(state.book?.spine?.length) || 1) - 1); }
    });
  }

  function pageStep() {
    const c = getContainer();
    return Math.max(240, Math.round((c?.clientHeight || 600) * 0.86));
  }

  function scrollContainerBy(delta) {
    const c = getContainer();
    if (!c || !delta) return;
    const max = Math.max(0, c.scrollHeight - c.clientHeight);
    const next = Math.max(0, Math.min(max, c.scrollTop + delta));
    if (next === c.scrollTop) return;
    c.scrollTop = next;
  }

  // 章节滚动到边界后继续翻页：切换到相邻章节
  function nudgeBoundary(dir) {
    if (!state.book || isPaginated()) return;
    const total = Number(state.book?.spine?.length) || 0;
    if (!total) return;
    const now = Date.now();
    if (chapterNavPending || now < chapterNavLockUntil) return;
    const cur = chapterProgressInfo(lastLocation).index;
    const target = cur + dir;
    if (target < 0 || target >= total) return;
    chapterNavLockUntil = now + 700;
    goToChapter(target, { edge: dir < 0 ? 'bottom' : 'top' });
  }

  function isPaginated() {
    return !!(state.rendition?.manager?.isPaginated || state.settings.twoPage);
  }

  // 键盘 / 按钮翻页：连续滚动模式按一屏高度滚动；双页模式交给 epub.js 整页翻页
  function turnPage(dir) {
    if (isPaginated()) {
      if (!state.rendition || !state.book) return;
      hideSelectionToolbar();
      $('#translation-panel').hidden = true;
      try {
        const p = dir > 0 ? state.rendition.next() : state.rendition.prev();
        if (p && typeof p.catch === 'function') p.catch(() => {});
      } catch (_) { /* ignore */ }
      scheduleLocationUpdate();
      return;
    }
    const c = getContainer();
    if (!c) return;
    const before = c.scrollTop;
    scrollContainerBy(dir * pageStep());
    if (c.scrollTop === before) {
      nudgeBoundary(dir);
      return;
    }
    hideSelectionToolbar();
    $('#translation-panel').hidden = true;
    scheduleLocationUpdate();
  }

  // Alt + B：在当前位置新增书签（父页面与正文 iframe 内都生效）
  function handleBookmarkShortcut(e) {
    if (!e.altKey || e.ctrlKey || e.metaKey) return false;
    if (e.key !== 'b' && e.key !== 'B') return false;
    e.preventDefault();
    beginAddBookmark();
    return true;
  }

  function handleKeyNav(e) {
    if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey) return false;
    const target = e.target;
    const tag = String(target?.tagName || '').toLowerCase();
    if (tag === 'input' || tag === 'textarea' || tag === 'select' || target?.isContentEditable) return false;
    if (!$('#review-modal').hidden && state.review) return false;
    if (e.key === 'ArrowRight' || e.key === 'PageDown') {
      e.preventDefault();
      turnPage(1);
      return true;
    }
    if (e.key === 'ArrowLeft' || e.key === 'PageUp') {
      e.preventDefault();
      turnPage(-1);
      return true;
    }
    if (e.key === ' ') {
      if (tag === 'button' || tag === 'a') return false;
      e.preventDefault();
      turnPage(e.shiftKey ? -1 : 1);
      return true;
    }
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (isPaginated()) {
        turnPage(1);
      } else {
        const c = getContainer();
        const before = c?.scrollTop ?? 0;
        scrollContainerBy(pageStep() * 0.35);
        if (!c || c.scrollTop === before) nudgeBoundary(1);
        scheduleLocationUpdate();
      }
      return true;
    }
    if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (isPaginated()) {
        turnPage(-1);
      } else {
        const c = getContainer();
        const before = c?.scrollTop ?? 0;
        scrollContainerBy(-pageStep() * 0.35);
        if (!c || c.scrollTop === before) nudgeBoundary(-1);
        scheduleLocationUpdate();
      }
      return true;
    }
    return false;
  }

  // 纵向连续滚动：滚轮/两指滑动直接驱动外层滚动容器
  function handleDocWheel(ev) {
    if (ev.ctrlKey) return; // 触控板捏合缩放交给浏览器
    if (isPaginated()) {
      const unitP = ev.deltaMode === 1 ? 24 : (ev.deltaMode === 2 ? 300 : 1);
      const delta = (Math.abs(ev.deltaY) >= Math.abs(ev.deltaX) ? ev.deltaY : ev.deltaX) * unitP;
      if (!delta) return;
      ev.preventDefault();
      const now = Date.now();
      if (now < wheelLockUntil) return;
      wheelAcc += delta;
      clearTimeout(wheelResetTimer);
      wheelResetTimer = setTimeout(() => { wheelAcc = 0; }, 160);
      if (Math.abs(wheelAcc) >= 36) {
        const dir = wheelAcc > 0 ? 1 : -1;
        wheelAcc = 0;
        wheelLockUntil = now + 320;
        turnPage(dir);
      }
      return;
    }
    const container = getContainer();
    if (!container) return;
    const maxY = (container.scrollHeight || 0) - (container.clientHeight || 0);
    const unit = ev.deltaMode === 1 ? 24 : (ev.deltaMode === 2 ? container.clientHeight : 1);
    // 纵向滚动优先；纯横向手势也映射为上下滚动
    const deltaY = (Math.abs(ev.deltaY) >= Math.abs(ev.deltaX) ? ev.deltaY : ev.deltaX) * unit;
    if (!deltaY) return;
    ev.preventDefault();
    if (maxY <= 4) {
      // 本章内容不足一屏：滚动直接尝试切换上一章/下一章
      maybeTurnChapterByWheel(deltaY);
      return;
    }
    const before = container.scrollTop;
    container.scrollTop = Math.max(0, Math.min(maxY, before + deltaY));
    if (container.scrollTop === before) {
      // 已到本章首/尾：继续滚动则切换章节
      maybeTurnChapterByWheel(deltaY);
    } else {
      chapterBoundaryAcc = 0;
    }
    scheduleLocationUpdate();
  }

  // 鼠标停在译文栏上滚动：同样驱动原文滚动，使原文与译文同步
  function handleTransWheel(ev) {
    if (ev.ctrlKey) return;
    if (!$('#rpanel-trans') || $('#rpanel-trans').hidden) return;
    const unitP = ev.deltaMode === 1 ? 24 : (ev.deltaMode === 2 ? 300 : 1);
    const delta = (Math.abs(ev.deltaY) >= Math.abs(ev.deltaX) ? ev.deltaY : ev.deltaX) * unitP;
    if (!delta) return;
    ev.preventDefault();
    if (isPaginated()) {
      const now = Date.now();
      if (now < wheelLockUntil) return;
      wheelAcc += delta;
      clearTimeout(wheelResetTimer);
      wheelResetTimer = setTimeout(() => { wheelAcc = 0; }, 160);
      if (Math.abs(wheelAcc) >= 36) {
        const dir = wheelAcc > 0 ? 1 : -1;
        wheelAcc = 0;
        wheelLockUntil = now + 320;
        turnPage(dir);
      }
      return;
    }
    const c = getContainer();
    if (!c) return;
    const max = Math.max(0, c.scrollHeight - c.clientHeight);
    const before = c.scrollTop;
    c.scrollTop = Math.max(0, Math.min(max, before + delta));
    if (max <= 4) {
      maybeTurnChapterByWheel(delta);
    } else if (c.scrollTop === before) {
      maybeTurnChapterByWheel(delta);
    } else {
      chapterBoundaryAcc = 0;
    }
    scheduleLocationUpdate();
    scheduleParaLayout();
  }

  function bindDoc(doc) {
    if (!doc || state.boundDocs.has(doc)) return;
    state.boundDocs.add(doc);
    doc.addEventListener('click', handleDocClick, true);
    doc.addEventListener('dblclick', handleDocDblClick, true);
    doc.addEventListener('selectionchange', () => {
      try {
        const sel = doc.defaultView?.getSelection?.();
        if (sel && !sel.isCollapsed) rememberReadAnchorFromLiveSelection(doc);
      } catch (_) { /* ignore */ }
    });
    doc.addEventListener('mouseup', handleDocSelection);
    doc.addEventListener('mousedown', (e) => {
      if (e.button !== 0) return;
      state.pressInfo = { doc, detail: e.detail, x: e.clientX, y: e.clientY, time: Date.now() };
    }, true);
    // 点击正文后焦点在 iframe 内，键盘事件不会冒泡到父页面，这里单独绑定
    doc.addEventListener('keydown', (e) => {
      if (handleBookmarkShortcut(e)) return;
      handleKeyNav(e);
    });
    doc.addEventListener('wheel', handleDocWheel, { passive: false });
  }

  function onViewportScroll() {
    hideSelectionToolbar();
    if (!$('#translation-panel').hidden) $('#translation-panel').hidden = true;
    if (!scrollRaf) {
      scrollRaf = requestAnimationFrame(() => {
        scrollRaf = 0;
        scheduleLocationUpdate();
        layoutParaTrans();
      });
    }
  }

  // epub.js 的 .epub-container 在 display 后才稳定创建，这里在渲染后补绑滚动监听
  function bindViewportScroll() {
    const container = document.querySelector('#viewer .epub-container');
    if (container && !container.dataset.epubScrollBound) {
      container.dataset.epubScrollBound = '1';
      container.addEventListener('scroll', onViewportScroll, { passive: true });
    }
  }

  function onRendered(event) {
    const doc = event?.document?.nodeType === 9 ? event.document : getDoc();
    if (!doc) return;
    injectStyleInto(doc);
    state.activeDoc = doc;
    state.activeIframe = doc.defaultView?.frameElement || event?.iframe || getIframe();
    bindDoc(doc);
    bindViewportScroll();
    requestAnimationFrame(() => {
      annotateDoc(doc);
      refreshParagraphs(doc);
      updateLocation();
      scheduleParaLayout();
    });
  }

  async function openBook(id, cfi = '') {
    const bookMeta = state.books.find((b) => b.id === id);
    if (!bookMeta) return;
    if (readAloud.active) stopReadAloud();
    if (state.shelfOpen) closeShelf();
    toast(`正在打开《${bookMeta.name}》`);
    try {
      const res = await fetch(`/api/books/${id}/file`);
      if (!res.ok) throw new Error('书籍文件读取失败');
      const buffer = await res.arrayBuffer();

      if (state.book?.destroy) {
        try { state.book.destroy(); } catch (_) { /* ignore */ }
      }
      $('#viewer').innerHTML = '';
      state.activeDoc = null;
      state.activeIframe = null;
      lastLocation = null;
      hidePopover();
      hideSelectionToolbar();
      $('#translation-panel').hidden = true;

      const book = ePub(buffer);
      state.book = book;
      state.currentBookId = id;
      state.currentCfi = '';
      state.currentHref = '';
      state.currentChapterKey = '';
      clearReadAnchor();
      state.transOpenChapters.clear();
      state.transSelected.clear();
      closeTransEditModal();
      loadParaEntries(id);
      renderParaTransPane();
      closeBookmarkEditor();
      renderBookmarks();
      const twoPage = !!state.settings.twoPage;
      // 先切换布局类，确保 #viewer 底部的章节导航条高度在创建 rendition 前生效
      document.body.classList.add('book-open');
      applyReaderLayout();
      const rendition = book.renderTo('viewer', twoPage ? {
        width: '100%',
        height: '100%',
        // 双页并排：epub.js 原生分页，宽屏下左右两页，过窄时自动回退单页
        spread: 'always',
        minSpreadWidth: 420,
        gap: 36,
        manager: 'default',
        flow: 'paginated',
        axis: 'horizontal',
        allowScriptedContent: false,
      } : {
        width: '100%',
        height: '100%',
        spread: 'none',
        // 单页纵向滚动：每次只显示一个章节，滚动条只覆盖当前章节；
        // 到章节首尾继续滚动或使用底部章节条跨章
        manager: 'default',
        flow: 'scrolled',
        axis: 'vertical',
        allowScriptedContent: false,
      });
      state.rendition = rendition;
      applyBookTheme();
      rendition.hooks.content.register((contents) => {
        const doc = contents?.document;
        if (!doc) return;
        injectStyleInto(doc);
        state.activeDoc = doc;
        state.activeIframe = doc.defaultView?.frameElement || null;
        bindDoc(doc);
        annotateDoc(doc);
        refreshParagraphs(doc);
      });
      rendition.on('rendered', onRendered);
      rendition.on('relocated', (loc) => {
        updateLocation(loc);
        scheduleParaLayout();
      });

      const start = cfi || bookMeta.cfi;
      try { await rendition.display(start); } catch (_) { await rendition.display(); }
      // 滚动只做轻量节流更新，完整位置计算放到停止滚动后
      bindViewportScroll();

      state.toc = (book.navigation && book.navigation.toc) || [];
      renderToc();
      renderBookNav();
      renderShelf();
      $('#toc-book-name').textContent = bookMeta.name || '未命名';
      $('#empty-state').hidden = true;
      $('#status-book').textContent = `正在阅读：${bookMeta.name}`;
      $('#chapter-label').textContent = state.tocFlat[0]?.label || state.toc[0]?.label || '正文';
      saveState();
      setTimeout(() => {
        bindViewportScroll();
        allDocs().forEach((doc) => {
          annotateDoc(doc);
          refreshParagraphs(doc);
        });
        updateLocation();
        applyPendingAnchor();
        scheduleParaLayout();
      }, 350);
      setTimeout(() => applyPendingAnchor(), 900);
    } catch (err) {
      toast(`打开失败：${err.message}`);
      console.error(err);
    }
  }

  async function importBooks(files) {
    for (const file of files) {
      if (!/\.epub$/i.test(file.name)) {
        toast(`跳过非 EPUB 文件：${file.name}`);
        continue;
      }
      toast(`正在导入《${file.name}》…`);
      try {
        const buffer = await file.arrayBuffer();
        const res = await fetch('/api/books', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/epub+zip',
            'x-file-name': encodeURIComponent(file.name),
          },
          body: buffer,
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || '导入失败');
        state.books.unshift(data.book);
        renderShelf();
        extractCoverForBook(data.book, buffer);
        await openBook(data.book.id);
        toast(`《${data.book.name}》已导入书架`);
      } catch (err) {
        const raw = String(err?.message || err || '');
        const offline = /Failed to fetch|NetworkError|Load failed|ERR_CONNECTION|fetch/i.test(raw);
        toast(offline
          ? '导入失败：无法连接本地服务，请双击 D:\\temp3\\epub-reader\\启动阅读器.bat 后刷新页面'
          : `导入失败：${raw}`);
      }
    }
  }

  // ---------------------------------------------------------------- UI binding
  function bindUI() {
    bindReadAloudUI();
    $('#btn-import').onclick = () => $('#file-input').click();
    $('#empty-import').onclick = () => $('#file-input').click();
    $('#file-input').onchange = (e) => {
      importBooks(Array.from(e.target.files || []));
      e.target.value = '';
    };

    // 书架作为独立页面，左侧边栏只显示当前书籍目录
    $('#btn-shelf').onclick = openShelf;
    $('#brand-home').onclick = openShelf;
    $('#shelf-close').onclick = closeShelf;
    $('#shelf-import').onclick = () => $('#file-input').click();
    $('#shelf-empty-import').onclick = () => $('#file-input').click();
    $('#shelf-filter').oninput = renderShelf;
    const shelfViewBtn = $('#shelf-view-toggle');
    if (shelfViewBtn) {
      shelfViewBtn.onclick = () => {
        state.settings.shelfView = state.settings.shelfView === 'list' ? 'grid' : 'list';
        saveState();
        renderShelf();
      };
    }
    $('#btn-prev').onclick = () => turnPage(-1);
    $('#btn-next').onclick = () => turnPage(1);
    bindBookNav();
    // 滚轮可能落在正文 iframe 之外的滚动容器空白处（短章节尤其常见），
    // 这里补上统一处理，避免章末继续滚动时无法触发跨章
    const viewerEl = $('#viewer');
    if (viewerEl && !viewerEl.dataset.wheelBound) {
      viewerEl.dataset.wheelBound = '1';
      viewerEl.addEventListener('wheel', handleDocWheel, { passive: false });
    }

    // 左右侧栏折叠 / 展开
    $('#btn-collapse-left').onclick = () => setPanelCollapsed('left', true);
    $('#btn-collapse-right').onclick = () => setPanelCollapsed('right', true);
    $('#btn-expand-left').onclick = () => setPanelCollapsed('left', false);
    $('#btn-expand-right').onclick = () => setPanelCollapsed('right', false);
    bindRightResizer();

    // 右侧边栏栏目切换：词典 / 精析 / 生词 / 设置
    document.querySelectorAll('#right-tabs .rtab').forEach((btn) => {
      btn.onclick = () => switchRightTab(btn.dataset.rtab);
    });
    $('#btn-vocab').onclick = () => {
      if (state.settings.rightCollapsed) setPanelCollapsed('right', false);
      switchRightTab('vocab');
    };
    $('#btn-add-bookmark').onclick = beginAddBookmark;
    $('#bm-add-btn').onclick = beginAddBookmark;
    $('#bm-save').onclick = saveBookmarkDraft;
    $('#bm-cancel').onclick = closeBookmarkEditor;
    const bmInput = $('#bm-note-input');
    if (bmInput) {
      bmInput.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeBookmarkEditor(); }
        else if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); saveBookmarkDraft(); }
      });
    }
    const transCardsToggle = $('#trans-cards-toggle');
    if (transCardsToggle) {
      transCardsToggle.onclick = () => {
        state.settings.transCardsCollapsed = !state.settings.transCardsCollapsed;
        saveState();
        renderTransCards();
        scheduleParaLayout();
      };
    }
    const tcCheckAll = $('#tc-check-all');
    if (tcCheckAll) {
      tcCheckAll.onchange = (e) => {
        const entries = state.paraEntries || [];
        if (e.target.checked) entries.forEach((en) => state.transSelected.add(en.key));
        else state.transSelected.clear();
        renderTransCards();
      };
    }
    const tcDelSelected = $('#tc-del-selected');
    if (tcDelSelected) tcDelSelected.onclick = deleteSelectedTransEntries;
    const tcDelAll = $('#tc-del-all');
    if (tcDelAll) tcDelAll.onclick = deleteAllTransEntries;

    // 手动编辑译文弹窗
    const teClose = $('#trans-edit-close');
    if (teClose) teClose.onclick = closeTransEditModal;
    const teCancel = $('#trans-edit-cancel');
    if (teCancel) teCancel.onclick = closeTransEditModal;
    const teSave = $('#trans-edit-save');
    if (teSave) teSave.onclick = saveTransEditDraft;
    const teModal = $('#trans-edit-modal');
    if (teModal) teModal.addEventListener('click', (e) => { if (e.target === teModal) closeTransEditModal(); });
    const teText = $('#trans-edit-text');
    if (teText) {
      teText.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeTransEditModal(); }
        else if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); saveTransEditDraft(); }
      });
    }
    const paraTransBox = $('#para-trans-body');
    if (paraTransBox) paraTransBox.addEventListener('click', handleParaTransClick);
    $('#btn-settings').onclick = () => {
      if (state.settings.rightCollapsed) setPanelCollapsed('right', false);
      switchRightTab('settings');
    };

    $('#vocab-search').oninput = renderVocab;
    $('#btn-export').onclick = exportVocab;
    $('#btn-review').onclick = () => openReview('due');
    $('#btn-review-panel').onclick = () => openReview('due');
    $('#review-close').onclick = closeReview;
    $('#review-modal').onclick = (e) => { if (e.target.id === 'review-modal') closeReview(); };
    $('#vocab-check-all').onchange = (e) => {
      const keys = shownVocabKeys.filter((k) => state.vocab[k]);
      if (e.target.checked) keys.forEach((k) => state.selected.add(k));
      else keys.forEach((k) => state.selected.delete(k));
      renderVocab();
    };
    $('#btn-del-selected').onclick = deleteSelectedWords;
    $('#btn-clear-vocab').onclick = () => {
      if (!confirm('确定清空整个生词本？此操作不可恢复。')) return;
      state.vocab = {};
      state.selected.clear();
      vocabVersion += 1;
      markAllNow();
      renderVocab();
      updateReviewBadge();
      refreshWordViews();
      saveState();
    };

    $('#font-dec').onclick = () => changeSetting('fontSize', Math.max(14, state.settings.fontSize - 1));
    $('#font-inc').onclick = () => changeSetting('fontSize', Math.min(30, state.settings.fontSize + 1));
    $('#theme-select').onchange = (e) => changeSetting('theme', e.target.value);
    $('#gloss-toggle').onchange = (e) => changeSetting('showGloss', e.target.checked);

    $('#set-fontsize').oninput = (e) => changeSetting('fontSize', Number(e.target.value));
    $('#set-pagewidth').oninput = (e) => changeSetting('pageWidth', Number(e.target.value));
    $('#toolbar-width').oninput = (e) => changeSetting('pageWidth', Number(e.target.value));
    $('#set-twopage').onchange = (e) => changeSetting('twoPage', e.target.checked);
    $('#spread-toggle').onclick = () => changeSetting('twoPage', !state.settings.twoPage);
    $('#set-lineheight').oninput = (e) => changeSetting('lineHeight', Number(e.target.value));
    $('#set-rate').oninput = (e) => changeSetting('voiceRate', Number(e.target.value));
    $('#set-accent').onchange = (e) => changeSetting('accent', e.target.value);
    $('#set-read-autopage').onchange = (e) => changeSetting('readAutoPage', e.target.checked);
    $('#set-theme').onchange = (e) => changeSetting('theme', e.target.value);
    $('#set-gloss').onchange = (e) => changeSetting('showGloss', e.target.checked);
    $('#set-online').onchange = (e) => changeSetting('onlineDict', e.target.checked);
    $('#set-translate').onchange = (e) => setTranslateProvider(e.target.value);
    const transEngineSel = $('#trans-engine');
    if (transEngineSel) transEngineSel.onchange = (e) => setTranslateProvider(e.target.value);
    const libreUrlInput = $('#set-libre-url');
    if (libreUrlInput) {
      const applyLibreUrl = () => {
        const v = String(libreUrlInput.value || '').trim() || 'http://127.0.0.1:5000';
        libreUrlInput.value = v;
        if (state.settings.libreUrl === v) return;
        state.settings.libreUrl = v;
        saveState();
        const statusEl = $('#libre-status');
        if (statusEl) { statusEl.textContent = ''; statusEl.className = 'libre-status'; }
        if (translateProvider() === 'local') checkLibreStatus({ silent: true });
      };
      libreUrlInput.onchange = applyLibreUrl;
      libreUrlInput.onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); libreUrlInput.blur(); } };
    }
    const mmEmailInput = $('#set-mymemory-email');
    if (mmEmailInput) {
      const applyEmail = () => {
        const v = String(mmEmailInput.value || '').trim().slice(0, 200);
        mmEmailInput.value = v;
        if (state.settings.translateEmail === v) return;
        state.settings.translateEmail = v;
        saveState();
        if (v && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v)) toast('邮箱格式可能不正确，MyMemory 可能不会提高额度');
      };
      mmEmailInput.onchange = applyEmail;
      mmEmailInput.onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); mmEmailInput.blur(); } };
    }
    const libreCheckBtn = $('#btn-libre-check');
    if (libreCheckBtn) libreCheckBtn.onclick = () => checkLibreStatus();

    // 译文字号与译文折叠
    const setTransFontSize = (v) => changeSetting('transFontSize', Math.min(26, Math.max(12, Math.round(Number(v) || 15))));
    $('#set-transfontsize').oninput = (e) => setTransFontSize(Number(e.target.value));
    $('#trans-font-dec').onclick = () => setTransFontSize((Number(state.settings.transFontSize) || 15) - 1);
    $('#trans-font-inc').onclick = () => setTransFontSize((Number(state.settings.transFontSize) || 15) + 1);
    $('#trans-fold-all').onclick = () => {
      const n = state.paraEntries.length;
      const allCollapsed = n > 0 && state.paraEntries.every((e) => e.collapsed);
      setAllTransCollapsed(!allCollapsed);
    };
    $('#btn-fold-all-trans').onclick = () => setAllTransCollapsed(true);
    $('#btn-unfold-all-trans').onclick = () => setAllTransCollapsed(false);
    const transPane = $('#rpanel-trans');
    if (transPane) transPane.addEventListener('wheel', handleTransWheel, { passive: false });

    const doSideSearch = () => {
      const raw = String($('#side-dict-search').value || '').trim();
      if (!raw) return;
      showSideLookup(raw);
    };
    $('#btn-side-lookup').onclick = doSideSearch;
    $('#side-dict-search').onkeydown = (e) => { if (e.key === 'Enter') doSideSearch(); };

    const doSearch = () => {
      const word = cleanWord($('#dict-search').value);
      if (!word) return;
      $('#dict-search').value = '';
      showSideLookup(word);
    };
    $('#btn-search').onclick = doSearch;
    $('#dict-search').onkeydown = (e) => { if (e.key === 'Enter') doSearch(); };

    $('#sel-translate').onclick = () => {
      if (state.selectionText) translateSelection(state.selectionText, state.selectionPos);
    };
    $('#sel-speak').onclick = () => speak(state.selectionText);
    $('#sel-word').onclick = () => {
      const text = String(state.selectionText || '').trim();
      if (!text) return;
      const words = text.split(/\s+/).filter(Boolean);
      showSideLookup(text, { phrase: words.length > 1 });
    };
    $('#tp-close').onclick = () => { $('#translation-panel').hidden = true; };
    $('#tp-speak').onclick = () => {
      const text = $('#tp-result').textContent;
      if (!text || /正在翻译|失败/.test(text)) return;
      speak(text, 'zh-CN');
    };

    document.addEventListener('click', (e) => {
      const f = getIframe();
      if (f && e.target === f) return;
      // 点击弹窗本体、搜索框或右/左侧栏内部时保持弹窗
      if (e.target.closest('.word-popover, .selection-toolbar, .translation-panel, .read-inline, .search-wrap, .sidebar, .topbar, .toolbar')) {
        return;
      }
      if (e.target.closest('#reading-pane')) {
        restoreReadingState();
        return;
      }
      hidePopover();
    });

    document.addEventListener('keydown', (e) => {
      if (e.target?.matches?.('input, textarea, select')) return;
      if (!$('#trans-edit-modal')?.hidden) {
        if (e.key === 'Escape') { e.preventDefault(); closeTransEditModal(); }
        return;
      }
      if (state.shelfOpen) {
        if (e.key === 'Escape') closeShelf();
        return;
      }
      if (!$('#review-modal').hidden && state.review) {
        if (e.key === 'Escape') { closeReview(); return; }
        if (e.code === 'Space' || e.key === ' ') { e.preventDefault(); revealReview(); return; }
        const ratingKeys = { 1: 'again', 2: 'hard', 3: 'good', 4: 'easy' };
        if (ratingKeys[e.key] && state.review.revealed) { rateAndNext(ratingKeys[e.key]); return; }
        return;
      }
      if (e.key === 'Escape') {
        restoreReadingState();
        return;
      }
      if (handleBookmarkShortcut(e)) return;
      handleKeyNav(e);
    });

    window.addEventListener('resize', () => {
      applyRightWidth();
      syncShelfSidebarSpace();
      scheduleParaLayout();
      scheduleLocationUpdate();
      updateBookNav();
    });
    window.addEventListener('online', () => $('#online-dot').className = 'online-dot on');
    window.addEventListener('offline', () => $('#online-dot').className = 'online-dot off');
  }

  // 单页连续滚动 <-> 双页分页 / 侧栏折叠时，用「当前可见文字片段」作锚点恢复阅读位置。
  // 只记录段落文本首部会在长段落跨页时跳到段落开头，这里以视口顶部实际字符为准。
  function findViewOfDoc(doc) {
    const views = state.rendition?.manager?.views?.all?.() || [];
    return views.find((v) => v?.contents?.document === doc) || null;
  }

  function caretAt(doc, x, y) {
    try {
      if (typeof doc.caretRangeFromPoint === 'function') return doc.caretRangeFromPoint(x, y);
      if (typeof doc.caretPositionFromPoint === 'function') {
        const pos = doc.caretPositionFromPoint(x, y);
        if (!pos || !pos.offsetNode) return null;
        const range = doc.createRange();
        range.setStart(pos.offsetNode, pos.offset);
        range.collapse(true);
        return range;
      }
    } catch (_) { /* ignore */ }
    return null;
  }

  function captureReadingAnchor() {
    const container = getContainer();
    if (!container) return null;
    const cr = container.getBoundingClientRect();
    const frames = allIframes().map((frame) => ({ frame, doc: frame.contentDocument }));
    for (const { frame, doc } of frames) {
      if (!doc || !doc.body) continue;
      const fr = frame.getBoundingClientRect();
      const clipTop = Math.max(fr.top, cr.top);
      const clipBottom = Math.min(fr.bottom, cr.bottom);
      const clipLeft = Math.max(fr.left, cr.left);
      const clipRight = Math.min(fr.right, cr.right);
      if (clipBottom - clipTop < 24 || clipRight - clipLeft < 80) continue;
      const view = findViewOfDoc(doc);
      const maxDy = Math.min(300, Math.floor(clipBottom - clipTop) - 8);
      for (let dy = 12; dy < maxDy; dy += 10) {
        for (const fx of [0.5, 0.25, 0.75, 0.4, 0.6, 0.15, 0.85]) {
          const gx = clipLeft + (clipRight - clipLeft) * fx;
          const gy = clipTop + dy;
          const range = caretAt(doc, gx - fr.left, gy - fr.top);
          if (!range || !range.startContainer || range.startContainer.nodeType !== 3) continue;
          const node = range.startContainer;
          const parent = node.parentElement;
          if (!parent || parent.closest('.epub-para-btn, .epub-para-play, .epub-gloss, .epub-para-trans, rt, script, style, button, sup')) continue;
          const raw = node.nodeValue || '';
          let off = range.startOffset;
          while (off < raw.length && /\s/.test(raw[off])) off += 1;
          const snippet = raw.slice(off, off + 40).replace(/\s+/g, ' ').trim();
          if (snippet.length < 8) continue;
          let yOffset = dy;
          try {
            const chRange = doc.createRange();
            chRange.setStart(node, off);
            chRange.setEnd(node, Math.min(raw.length, off + 1));
            const rr = chRange.getBoundingClientRect();
            yOffset = Math.round(fr.top + rr.top - cr.top);
          } catch (_) { /* ignore */ }
          return {
            text: snippet,
            index: view?.section?.index,
            href: view?.section?.href || '',
            yOffset,
          };
        }
      }
    }
    return null;
  }

  // 在文档正文中建立「归一化文本 -> DOM 字符位置」的映射，跳过注音/译文等注入节点
  function anchorTextMap(doc) {
    const map = [];
    let text = '';
    try {
      const walker = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT, {
        acceptNode(n) {
          const p = n.parentElement;
          if (!p || !n.nodeValue) return NodeFilter.FILTER_REJECT;
          if (p.closest('.epub-para-btn, .epub-para-play, .epub-gloss, .epub-para-trans, rt, script, style, noscript, button, .epub-vocab rt')) return NodeFilter.FILTER_REJECT;
          return NodeFilter.FILTER_ACCEPT;
        },
      });
      let n;
      while ((n = walker.nextNode())) {
        const v = n.nodeValue || '';
        for (let i = 0; i < v.length; i += 1) {
          const ch = v[i];
          if (/\s/.test(ch)) {
            if (text && text[text.length - 1] !== ' ') {
              text += ' ';
              map.push({ node: n, offset: i });
            }
          } else {
            text += ch;
            map.push({ node: n, offset: i });
          }
        }
      }
    } catch (_) { /* ignore */ }
    return { text, map };
  }

  function locateAnchorRange(anchor) {
    if (!anchor || !anchor.text) return null;
    const needle = String(anchor.text).replace(/\s+/g, ' ').trim();
    if (needle.length < 4) return null;
    const docs = allDocs().slice().sort((a, b) => {
      const ia = findViewOfDoc(a)?.section?.index === anchor.index ? 0 : 1;
      const ib = findViewOfDoc(b)?.section?.index === anchor.index ? 0 : 1;
      return ia - ib;
    });
    for (const doc of docs) {
      if (!doc || !doc.body) continue;
      const { text, map } = anchorTextMap(doc);
      if (!text) continue;
      let idx = -1;
      for (const len of [needle.length, Math.min(needle.length, 26), Math.min(needle.length, 16), Math.min(needle.length, 10)]) {
        if (len < 4) continue;
        const probe = needle.slice(0, len).trim();
        idx = text.indexOf(probe);
        if (idx >= 0) break;
      }
      if (idx < 0) continue;
      const start = map[idx];
      if (!start || !start.node || !start.node.isConnected) continue;
      try {
        const range = doc.createRange();
        range.setStart(start.node, start.offset);
        range.setEnd(start.node, Math.min(start.node.nodeValue.length, start.offset + 1));
        const rect = range.getBoundingClientRect();
        if (!rect || (!rect.width && !rect.height)) continue;
        const frame = doc.defaultView?.frameElement;
        if (!frame || !frame.isConnected) continue;
        return { doc, range, rect, frame, view: findViewOfDoc(doc) };
      } catch (_) { /* ignore */ }
    }
    return null;
  }

  function applyPendingAnchor() {
    if (!pendingAnchor) return;
    const anchor = pendingAnchor;
    const hit = locateAnchorRange(anchor);
    if (!hit) {
      anchorTries += 1;
      if (anchorTries <= 6) setTimeout(applyPendingAnchor, 350);
      else { pendingAnchor = null; anchorTries = 0; }
      return;
    }
    pendingAnchor = null;
    anchorTries = 0;
    const c = getContainer();
    if (!c) return;
    const cr = c.getBoundingClientRect();
    const fr = hit.frame.getBoundingClientRect();
    if (isPaginated()) {
      const delta = Number(state.rendition?.manager?.layout?.delta) || cr.width || 1;
      const contentX = fr.left - cr.left + c.scrollLeft + hit.rect.left;
      const max = Math.max(0, c.scrollWidth - c.clientWidth);
      const target = Math.floor(contentX / delta) * delta;
      c.scrollLeft = Math.max(0, Math.min(max, target));
    } else {
      const contentY = fr.top - cr.top + c.scrollTop + hit.rect.top;
      const offY = Number.isFinite(anchor.yOffset) ? anchor.yOffset : 40;
      const max = Math.max(0, c.scrollHeight - c.clientHeight);
      c.scrollTop = Math.max(0, Math.min(max, contentY - offY));
    }
    scheduleLocationUpdate();
    scheduleParaLayout();
  }

  // 侧栏折叠/展开后阅读区宽度变化：先记录当前可见段落，重排后按锚点回到原位置
  function relayoutAfterPanelToggle(anchor) {
    pendingAnchor = anchor || null;
    anchorTries = 0;
    const r = state.rendition;
    if (!r) return;
    clearTimeout(relayoutAfterPanelToggle._t1);
    clearTimeout(relayoutAfterPanelToggle._t2);
    clearTimeout(relayoutAfterPanelToggle._t3);
    relayoutAfterPanelToggle._t1 = setTimeout(() => {
      try { r.resize?.(); } catch (_) { /* ignore */ }
      // 连续滚动模式再触发一次章节高度重算
      try {
        const m = r.manager;
        const views = m?.views?.all?.() || [];
        views.forEach((v) => { try { v.expand?.(true); } catch (_) { /* ignore */ } });
        m?.check?.();
      } catch (_) { /* ignore */ }
      scheduleParaLayout();
    }, 60);
    relayoutAfterPanelToggle._t2 = setTimeout(() => { applyPendingAnchor(); scheduleParaLayout(); }, 520);
    relayoutAfterPanelToggle._t3 = setTimeout(() => { applyPendingAnchor(); scheduleParaLayout(); }, 1100);
  }

  // 拖动原文与右侧栏之间的分隔线调整两边分区宽度
  function bindRightResizer() {
    const resizer = $('#right-resizer');
    if (!resizer) return;
    let drag = null;

    resizer.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 || state.settings.rightCollapsed) return;
      const ws = document.querySelector('.workspace');
      const panel = $('#right-panel');
      if (!ws || !panel) return;
      e.preventDefault();
      const startW = panel.getBoundingClientRect().width || 330;
      drag = {
        ws,
        pointerId: e.pointerId,
        startX: e.clientX,
        startW,
        width: startW,
        moved: false,
        anchor: state.currentBookId ? captureReadingAnchor() : null,
      };
      resizer.classList.add('dragging');
      document.body.classList.add('resizing-pane');
      try { resizer.setPointerCapture(e.pointerId); } catch (_) { /* ignore */ }
    });

    resizer.addEventListener('pointermove', (e) => {
      if (!drag) return;
      const dx = drag.startX - e.clientX;
      const next = clampRightWidth(drag.startW + dx);
      if (next === drag.width) return;
      drag.width = next;
      drag.moved = true;
      drag.ws.style.setProperty('--right-w', `${next}px`);
      if (state.shelfOpen) syncShelfSidebarSpace();
      scheduleParaLayout();
    });

    const finish = (e) => {
      if (!drag) return;
      const d = drag;
      drag = null;
      resizer.classList.remove('dragging');
      document.body.classList.remove('resizing-pane');
      try { resizer.releasePointerCapture?.((e && e.pointerId) || d.pointerId); } catch (_) { /* ignore */ }
      if (!d.moved) return;
      state.settings.rightWidth = d.width;
      saveState();
      if (state.currentBookId) {
        relayoutAfterPanelToggle(d.anchor);
      } else {
        scheduleParaLayout();
      }
    };
    resizer.addEventListener('pointerup', finish);
    resizer.addEventListener('pointercancel', finish);

    // 双击分隔线：恢复默认栏宽
    resizer.addEventListener('dblclick', () => {
      if (!Number(state.settings.rightWidth)) return;
      const anchor = state.currentBookId ? captureReadingAnchor() : null;
      state.settings.rightWidth = 0;
      applyRightWidth();
      saveState();
      if (state.currentBookId) relayoutAfterPanelToggle(anchor);
      else scheduleParaLayout();
    });
  }

  function setPanelCollapsed(side, collapsed) {
    const key = side === 'left' ? 'leftCollapsed' : 'rightCollapsed';
    if (!!state.settings[key] === !!collapsed) return;
    const anchor = state.currentBookId ? captureReadingAnchor() : null;
    state.settings[key] = !!collapsed;
    applyPanelLayout();
    saveState();
    if (state.currentBookId) relayoutAfterPanelToggle(anchor);
  }

  function changeSetting(key, value) {
    // 切换单页/双页前先记录当前位置与可见段落，渲染完成后按文本锚点精确定位
    const switchAnchor = key === 'twoPage' ? captureReadingAnchor() : null;
    const switchCfi = key === 'twoPage'
      ? (safeCurrentLocation()?.start?.cfi || state.currentCfi || '')
      : '';
    if (key === 'voiceRate') value = normalizeVoiceRate(value);
    const prevRate = key === 'voiceRate' ? normalizeVoiceRate(state.settings.voiceRate) : 0;
    state.settings[key] = value;
    if (key === 'transFontSize') {
      applyTransFontSize();
      saveState();
      scheduleParaLayout();
      return;
    }
    if (key === 'onlineDict') wordCache.clear();
    applySettings();
    saveState();
    if (key === 'voiceRate' && value !== prevRate) scheduleReadRateRestart();
    if (key === 'readAutoPage' && value && readAloud.active) {
      const item = readAloud.items[readAloud.idx];
      if (item) markReadItemActive(item);
    }
    if (key === 'showGloss') {
      allDocs().forEach((doc) => {
        doc.documentElement?.classList.toggle('epub-hide-gloss', !state.settings.showGloss);
      });
    }
    if (key === 'fontSize' || key === 'lineHeight' || key === 'theme' || key === 'showGloss') {
      setTimeout(() => applyBookTheme(), 30);
    }
    if (key === 'pageWidth') {
      if (state.settings.twoPage) {
        // 双页分页模式下宽度变化需要 epub.js 重新布局并回到当前位置
        setTimeout(() => {
          try { state.rendition?.resize?.(); } catch (_) { /* ignore */ }
        }, 30);
      } else {
        setTimeout(() => applyBookTheme(), 30);
      }
    }
    if (key === 'twoPage') {
      // 单页连续滚动 <-> 双页分页：保留当前位置重新渲染
      const id = state.currentBookId;
      pendingAnchor = switchAnchor;
      anchorTries = 0;
      if (id) {
        // 先用锚点所在章节的 href 打开到该章，随后由锚点精确定位到具体段落
        setTimeout(() => openBook(id, switchAnchor?.href || switchCfi), 40);
      }
    }
  }

  // ---------------------------------------------------------------- boot
  async function boot() {
    bindUI();
    try {
      const [s, b] = await Promise.all([api('/api/state'), api('/api/books')]);
      state.vocab = s.vocabulary || {};
      // 为旧生词补齐记忆曲线字段
      Object.values(state.vocab).forEach((v) => {
        if (v.dueAt == null) {
          v.stage = Number(v.stage) || 0;
          v.reps = Number(v.reps) || 0;
          v.lapses = Number(v.lapses) || 0;
          v.dueAt = (Number(v.addedAt) || Date.now()) + REVIEW_INTERVALS[0];
          v.mastered = !!v.mastered;
          saveState();
        }
      });
      state.translations = s.translations || {};
      state.paraEntriesByBook = (s.paraEntriesByBook && typeof s.paraEntriesByBook === 'object')
        ? s.paraEntriesByBook : {};
      state.bookmarks = Array.isArray(s.bookmarks) ? s.bookmarks.filter((x) => x && x.bookId) : [];
      state.settings = { ...DEFAULT_SETTINGS, ...(s.settings || {}) };
      state.books = b.books || [];
      state.dictCount = b.dictCount || 0;
      applySettings();
      renderShelf();
      renderVocab();
      renderBookmarks();
      updateReviewBadge();
      $('#dict-meta').textContent = `离线词库 ${state.dictCount.toLocaleString()} 条 · 在线释义与翻译可用`;
      $('#status-dict').textContent = `离线词库 ${state.dictCount.toLocaleString()} 条`;
      $('#online-dot').className = `online-dot ${navigator.onLine ? 'on' : 'off'}`;
      const last = state.books.find((x) => x.id === s.lastBookId);
      if (last) await openBook(last.id);
      else if (state.books.length) openShelf();
      ensureBookCovers();
    } catch (err) {
      $('#dict-meta').textContent = `初始化失败：${err.message}（请确认已启动本地服务）`;
      toast(`初始化失败：${err.message}`);
    }
  }

  boot();
})();
