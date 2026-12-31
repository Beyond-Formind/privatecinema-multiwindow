// ==UserScript==
// @name         theporndb刮削
// @name:en      ThePornDB Jellyfin
// @namespace    theporndb-jellyfin
// @version      0.4.1
// @description  在 ThePornDB 页面显示 Jellyfin 入库状态，并支持 Jellyfin 已入库影片的系统置顶多窗播放。
// @author       DSH
// @match        https://theporndb.net/*
// @match        https://www.theporndb.net/*
// @grant        GM_xmlhttpRequest
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_registerMenuCommand
// @grant        GM_addStyle
// @connect      *
// @run-at       document-start
// @license      MIT
// ==/UserScript==

(function () {
  'use strict';

  const NAME = 'ThePornDB-Jellyfin';
  const STORE = {
    url: 'tpd_jf_url',
    apiKey: 'tpd_jf_api_key',
    library: 'tpd_jf_library',
    lastSync: 'tpd_jf_last_sync',
    lastError: 'tpd_jf_last_error',
    lastScan: 'tpd_jf_last_scan',
    showFab: 'tpd_jf_show_fab',
    helperToken: 'amane_helper_token'
  };

  // 默认配置：当前局域网 Jellyfin。API Key 可在脚本设置里修改。
  const DEFAULT_URL = 'http://192.168.112.43:18097';
  const DEFAULT_API_KEY = '';

  const LIBRARY_TTL_MS = 5 * 60 * 1000;
  const FETCH_TIMEOUT_MS = 15000;
  const SCAN_DEBOUNCE_MS = 350;
  const SCAN_INTERVAL_MS = 2000;
  const POLL_INTERVAL_MS = 15000;

  const STOPWORDS = new Set([
    'the', 'a', 'an', 'of', 'and', 'or', 'to', 'in', 'on', 'for', 'with', 'by', 'from', 'at',
    'is', 'it', 'this', 'that', 'as', 'be', 'are', 'was', 'were', 'but', 'not', 'no', 'so',
    'if', 'then', 'else', 'when', 'where', 'why', 'how', 'into', 'over', 'under', 'after',
    'before', 'about', 'via', 'per', 'vs'
  ]);

  const BADGE_TEXT = {
    exists: 'Jellyfin已入库',
    notExists: 'Jellyfin未入库',
    loading: 'Jellyfin同步中',
    error: 'Jellyfin未连接'
  };

  const STATE = {
    library: emptyLibrary(),
    libraryReady: false,
    libraryError: '',
    lastSync: 0,
    libraryFingerprint: '',
    lastPollAt: 0,
    syncMs: 0,
    scanMs: 0,
    syncPromise: null,
    pollPromise: null,
    matchCache: new Map(),
    initialScenes: new Map(),
    initialDataUrl: '',
    initialDataValid: false,
    initialComponent: '',
    initialDebug: { scenes: 0 },
    lastScanAt: 0,
    lastUrl: location.href,
    lastDebug: '',
    scanTimer: null,
    observer: null,
    modal: null
  };

  // ---------------------------------------------------------------------------
  // 基础工具
  // ---------------------------------------------------------------------------

  function log(...args) {
    try { console.log('[' + NAME + ']', ...args); } catch (_) {}
  }

  function warn(...args) {
    try { console.warn('[' + NAME + ']', ...args); } catch (_) {}
  }

  function emptyLibrary() {
    return { items: [], byDate: new Map(), byCode: new Map(), byTitle: new Map() };
  }

  function normalizeText(text) {
    return String(text || '')
      .normalize('NFKD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase();
  }

  function tokenize(text) {
    const norm = normalizeText(text).replace(/['’]/g, '');
    const matches = norm.match(/[\p{L}\p{N}]+/gu);
    return matches || [];
  }

  function significantTokens(text) {
    const out = new Set();
    for (const t of tokenize(text)) {
      if (!STOPWORDS.has(t) && (t.length > 1 || /^\d+$/.test(t))) out.add(t);
    }
    return out;
  }

  function normalizedTitle(text) {
    return [...significantTokens(text)].sort().join(' ');
  }

  function intersectionCount(a, b) {
    let n = 0;
    for (const v of a) if (b.has(v)) n++;
    return n;
  }

  function isSubset(a, b) {
    if (!a.size || !b.size) return false;
    for (const v of a) if (!b.has(v)) return false;
    return true;
  }

  function escapeRegExp(text) {
    return String(text).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }

  function extractCode(text) {
    if (!text) return null;
    const m = String(text).match(/\b(?=[A-Z0-9_-]*[A-Z])(?=[A-Z0-9_-]*\d)[A-Z0-9]{2,12}[-_][A-Z0-9]{2,10}\b|\b[A-Z]{2,10}\d{3,6}\b/i);
    return m ? m[0].toUpperCase() : null;
  }

  function normalizeDate(value) {
    if (!value) return '';
    const m = String(value).match(/(\d{4})-(\d{2})-(\d{2})/);
    return m ? `${m[1]}-${m[2]}-${m[3]}` : '';
  }

  function getPathname(href) {
    try {
      return new URL(href, location.origin).pathname;
    } catch (_) {
      return '';
    }
  }

  function getPathnameAndSearch(value) {
    try {
      const u = new URL(value, location.origin);
      const p = u.pathname === '/' ? '/' : u.pathname.replace(/\/+$/, '');
      return p + u.search;
    } catch (_) {
      return String(value || '').replace(/\/+$/, '');
    }
  }

  function currentPathAndSearch() {
    return location.pathname === '/' ? '/' : location.pathname.replace(/\/+$/, '') + location.search;
  }

  function isScenePath(path) {
    return /^\/(scenes|movies|jav)\/[^/]+\/?$/.test(path || '');
  }

  function typeFromPath(path) {
    const m = /^\/(scenes|movies|jav)\//.exec(path || '');
    return m ? m[1] : '';
  }

  function slugFromPath(path) {
    const m = /^\/(?:scenes|movies|jav)\/([^/?#]+)/.exec(path || '');
    return m ? decodeURIComponent(m[1]) : '';
  }

  function cleanTitleWithDate(title, date) {
    if (!title || !date) return title || '';
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
    if (!m) return title;
    const y = m[1], mo = m[2], d = m[3], yy = y.slice(-2);
    const variants = [
      `${yy}[._\\-\\/ ]${mo}[._\\-\\/ ]${d}`,
      `${y}[._\\-\\/ ]${mo}[._\\-\\/ ]${d}`,
      `${d}[._\\-\\/ ]${mo}[._\\-\\/ ]${yy}`,
      `${d}[._\\-\\/ ]${mo}[._\\-\\/ ]${y}`
    ];
    const re = new RegExp(`(?:${variants.join('|')})[,._\\-\\/\\s]*`, 'i');
    const found = title.match(re);
    if (found && found.index !== undefined) {
      const after = title.slice(found.index + found[0].length).trim();
      if (after) return after;
    }
    return title;
  }

  function cleanTitleGeneric(title) {
    const out = String(title || '');
    const m = out.match(/^[A-Za-z0-9][A-Za-z0-9._ -]*?[._ -](?:\d{2}|\d{4})[._ -]\d{2}[._ -]\d{2}[,._ -]*/);
    if (m) {
      const after = out.slice(m[0].length).trim();
      if (after) return after;
    }
    return out;
  }

  function stripLeadingSite(title, siteNames) {
    let out = String(title || '');
    for (const name of siteNames) {
      if (!name) continue;
      const re = new RegExp(`^\\s*${escapeRegExp(name)}[\\s._\\-\\/,]*`, 'i');
      if (re.test(out)) {
        const after = out.replace(re, '').trim();
        if (after) return after;
      }
    }
    return out;
  }

  function formatTime(ts) {
    if (!ts) return '尚未同步';
    try { return new Date(ts).toLocaleString(); } catch (_) { return String(ts); }
  }

  function normalizeUrl(url) {
    return String(url || '').trim().replace(/\/+$/, '');
  }

  function joinUrl(base, path) {
    const b = normalizeUrl(base);
    if (!b) return '';
    return b + (String(path || '').startsWith('/') ? path : '/' + path);
  }

  // ---------------------------------------------------------------------------
  // Jellyfin 访问
  // ---------------------------------------------------------------------------

  function getConfig() {
    const url = GM_getValue(STORE.url, DEFAULT_URL);
    const apiKey = GM_getValue(STORE.apiKey, DEFAULT_API_KEY);
    const helperToken = GM_getValue(STORE.helperToken, '');
    return {
      url: normalizeUrl(url),
      apiKey: String(apiKey || '').trim(),
      helperToken: String(helperToken || '').trim()
    };
  }

  function jfGet(config, path) {
    return new Promise((resolve, reject) => {
      if (!config || !config.url) {
        reject(new Error('Jellyfin 地址为空'));
        return;
      }
      if (!config.apiKey) {
        reject(new Error('Jellyfin API Key 为空'));
        return;
      }
      GM_xmlhttpRequest({
        method: 'GET',
        url: joinUrl(config.url, path),
        headers: {
          'Authorization': `MediaBrowser Token="${config.apiKey}"`,
          'Accept': 'application/json'
        },
        timeout: FETCH_TIMEOUT_MS,
        onload: function (response) {
          if (response.status === 200) {
            try {
              resolve(JSON.parse(response.responseText));
            } catch (_) {
              reject(new Error('Jellyfin 返回数据解析失败'));
            }
          } else if (response.status === 401) {
            reject(new Error('Jellyfin API Key 错误'));
          } else {
            reject(new Error(`Jellyfin 连接失败 (${response.status})`));
          }
        },
        onerror: function () {
          reject(new Error('无法连接 Jellyfin，请检查地址和网络'));
        },
        ontimeout: function () {
          reject(new Error('Jellyfin 连接超时'));
        }
      });
    });
  }

  async function testJellyfin(url, apiKey) {
    const config = { url: normalizeUrl(url), apiKey: String(apiKey || '').trim() };
    const info = await jfGet(config, '/System/Info');
    return info || {};
  }

  function mapJellyfinItem(x, fallbackServerId) {
    const people = Array.isArray(x.People) ? x.People : [];
    const studios = Array.isArray(x.Studios) ? x.Studios : [];
    return {
      id: x.Id || '',
      serverId: x.ServerId || fallbackServerId || '',
      name: x.Name || '',
      originalTitle: x.OriginalTitle || '',
      path: x.Path || '',
      date: normalizeDate(x.PremiereDate),
      performers: people.filter(p => p && p.Type === 'Actor').map(p => p.Name).filter(Boolean),
      studios: studios.map(s => s && s.Name).filter(Boolean),
      code: extractCode(x.Name) || extractCode(x.OriginalTitle) || extractCode(x.Path) || '',
      runtimeSeconds: x.RunTimeTicks ? Math.round(Number(x.RunTimeTicks) / 10000000) : 0,
      productionYear: Number(x.ProductionYear) || 0,
      tags: Array.isArray(x.Tags) ? x.Tags.filter(Boolean) : [],
      genres: Array.isArray(x.Genres) ? x.Genres.filter(Boolean) : [],
      overview: x.Overview || '',
      sortName: x.SortName || ''
    };
  }

  async function fetchJellyfinLibrary(config) {
    const fields = 'Path,ProviderIds,OriginalTitle,PremiereDate,ProductionYear,Studios,People,Genres,Tags,Overview,SortName,RunTimeTicks,DateCreated';
    const limit = 500;
    const all = [];
    let start = 0;
    let total = 0;
    let page = 0;

    while (true) {
      page++;
      const query = `/Items?Recursive=true&IncludeItemTypes=Movie&Fields=${encodeURIComponent(fields)}&StartIndex=${start}&Limit=${limit}`;
      const data = await jfGet(config, query);
      const batch = Array.isArray(data.Items) ? data.Items : [];
      total = Number(data.TotalRecordCount) || 0;
      for (const x of batch) all.push(mapJellyfinItem(x, data.ServerId));
      start += batch.length;
      if (!batch.length) break;
      if (start >= total) break;
      if (page >= 50) break;
    }

    return all;
  }

  function buildLibrary(items) {
    const lib = emptyLibrary();
    for (const item of items) {
      if (!item || !item.id) continue;
      lib.items.push(item);
      const addTitleKey = (text) => {
        const key = normalizedTitle(text);
        if (!key) return;
        if (!lib.byTitle.has(key)) lib.byTitle.set(key, []);
        const arr = lib.byTitle.get(key);
        if (!arr.includes(item)) arr.push(item);
      };
      addTitleKey(item.name);
      addTitleKey(item.originalTitle);
      addTitleKey(item.sortName);
      addTitleKey(cleanTitleGeneric(item.name));
      addTitleKey(cleanTitleGeneric(item.originalTitle));
      if (item.path) {
        const base = String(item.path).split(/[\\/]/).pop().replace(/\.[^.]+$/, '');
        addTitleKey(base);
        addTitleKey(cleanTitleGeneric(base));
      }
      if (item.date) {
        if (!lib.byDate.has(item.date)) lib.byDate.set(item.date, []);
        lib.byDate.get(item.date).push(item);
      }
      if (item.code) {
        if (!lib.byCode.has(item.code)) lib.byCode.set(item.code, []);
        lib.byCode.get(item.code).push(item);
      }
    }
    return lib;
  }

  function loadCachedLibrary() {
    try {
      const raw = GM_getValue(STORE.library, '');
      let compatible = true;
      if (raw) {
        const items = JSON.parse(raw);
        if (Array.isArray(items)) {
          compatible = items.every(x => x && 'runtimeSeconds' in x && 'tags' in x && 'genres' in x && 'overview' in x && 'sortName' in x);
          if (compatible && items.length) {
            STATE.library = buildLibrary(items);
            STATE.libraryReady = true;
            STATE.libraryFingerprint = JSON.stringify(items);
          } else {
            STATE.library = emptyLibrary();
            STATE.libraryReady = false;
          }
        }
      }
      STATE.lastSync = compatible ? (Number(GM_getValue(STORE.lastSync, 0)) || 0) : 0;
      STATE.libraryError = String(GM_getValue(STORE.lastError, '') || '');
      log('缓存媒体库已加载', STATE.library.items.length, '部');
    } catch (e) {
      warn('缓存媒体库读取失败', e);
    }
  }

  function saveLibrary(items) {
    try {
      GM_setValue(STORE.library, JSON.stringify(items));
      GM_setValue(STORE.lastSync, Date.now());
    } catch (e) {
      warn('媒体库缓存写入失败', e);
    }
  }

  function clearMatchCache() {
    STATE.matchCache.clear();
  }

  function setLibraryError(message) {
    STATE.libraryError = message || '';
    try { GM_setValue(STORE.lastError, STATE.libraryError); } catch (_) {}
  }

  function syncLibrary(force) {
    if (STATE.syncPromise) return STATE.syncPromise;
    const config = getConfig();
    STATE.syncPromise = (async () => {
      const syncStarted = performance.now();
      try {
        if (!config.url || !config.apiKey) {
          setLibraryError('Jellyfin 地址或 API Key 未配置');
          updateUi();
          return false;
        }
        log('开始同步 Jellyfin 媒体库', config.url);
        const items = await fetchJellyfinLibrary(config);
        STATE.syncMs = Math.round(performance.now() - syncStarted);
        STATE.library = buildLibrary(items);
        STATE.libraryReady = true;
        STATE.libraryFingerprint = JSON.stringify(items);
        STATE.lastSync = Date.now();
        setLibraryError('');
        saveLibrary(items);
        clearMatchCache();
        updateUi();
        scheduleScan(0);
        log('媒体库同步完成', items.length, '部');
        return true;
      } catch (e) {
        STATE.syncMs = Math.round(performance.now() - syncStarted);
        const msg = (e && e.message) ? e.message : String(e);
        setLibraryError(msg);
        log('媒体库同步失败', msg);
        updateUi();
        scheduleScan(0);
        return false;
      }
    })().finally(() => {
      STATE.syncPromise = null;
    });
    return STATE.syncPromise;
  }

  async function pollLibrary() {
    if (!STATE.libraryReady) return;
    if (STATE.syncPromise || STATE.pollPromise) return;
    if (document.visibilityState === 'hidden') return;
    const config = getConfig();
    if (!config.url || !config.apiKey) return;
    const started = performance.now();
    STATE.pollPromise = (async () => {
      try {
        const items = await fetchJellyfinLibrary(config);
        STATE.lastPollAt = Date.now();
        STATE.syncMs = Math.round(performance.now() - started);
        const fp = JSON.stringify(items);
        if (fp !== STATE.libraryFingerprint) {
          STATE.library = buildLibrary(items);
          STATE.libraryReady = true;
          STATE.libraryFingerprint = fp;
          STATE.lastSync = Date.now();
          setLibraryError('');
          saveLibrary(items);
          clearMatchCache();
          updateUi();
          scheduleScan(0);
          log('检测到媒体库变更', items.length, '部');
        } else if (STATE.libraryError) {
          setLibraryError('');
          updateUi();
        }
      } catch (e) {
        log('媒体库轮询失败', (e && e.message) ? e.message : String(e));
      } finally {
        STATE.pollPromise = null;
      }
    })();
    return STATE.pollPromise;
  }

  // ---------------------------------------------------------------------------
  // 匹配：Jellyfin 条目 <-> ThePornDB scene
  // ---------------------------------------------------------------------------

  // ---------------------------------------------------------------------------
  // 多信号启发式匹配
  // 标题多轮清洗（站点/日期/演员/slug）、JAV 番号、站点、演员、日期、
  // 时长、标签、简介、external_id 各自独立打分后加权汇总。
  // ---------------------------------------------------------------------------

  function compactText(text) {
    return tokenize(text).join('');
  }

  function stripPhrases(text, phrases) {
    let out = String(text || '');
    const list = Array.isArray(phrases) ? phrases : [phrases];
    for (const phrase of list) {
      if (!phrase) continue;
      const words = String(phrase).match(/[\p{L}\p{N}]+/gu);
      if (!words || !words.length) continue;
      const re = new RegExp(words.map(escapeRegExp).join("[\\s._'’\\-\\/,]+"), 'gi');
      out = out.replace(re, ' ');
    }
    return out.replace(/\s+/g, ' ').trim();
  }

  function levenshtein(a, b) {
    const s = String(a || '');
    const t = String(b || '');
    if (s === t) return 0;
    if (!s.length) return t.length;
    if (!t.length) return s.length;
    let prev = Array.from({ length: t.length + 1 }, (_, i) => i);
    for (let i = 1; i <= s.length; i++) {
      const cur = [i];
      for (let j = 1; j <= t.length; j++) {
        const cost = s[i - 1] === t[j - 1] ? 0 : 1;
        cur[j] = Math.min(cur[j - 1] + 1, prev[j] + 1, prev[j - 1] + cost);
      }
      prev = cur;
    }
    return prev[t.length];
  }

  function normalizeTags(tags) {
    const set = new Set();
    const add = (value) => {
      if (!value) return;
      if (typeof value === 'string') {
        const n = normalizeText(value).trim();
        if (n) set.add(n);
      } else if (typeof value === 'object') {
        const n = normalizeText(value.name || value.title || value.tag || '').trim();
        if (n) set.add(n);
      }
    };
    if (tags instanceof Set) {
      for (const v of tags) add(v);
    } else if (Array.isArray(tags)) {
      for (const v of tags) add(v);
    } else if (tags && typeof tags === 'object') {
      for (const v of Object.values(tags)) add(v);
    }
    return set;
  }

  function parseDuration(text) {
    const m = String(text || '').match(/\b(\d{1,2}):(\d{2}):(\d{2})\b/);
    if (!m) return 0;
    return Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]);
  }

  function getTags(root) {
    if (!root) return [];
    const out = [];
    for (const a of root.querySelectorAll('a[href^="/tags/"]')) {
      if (a.closest('.w-scene-card')) continue;
      const name = (a.textContent || '').trim();
      if (name) out.push(name);
    }
    return [...new Set(out)];
  }

  function getSceneDescription() {
    const el = document.querySelector('div[class~="whitespace-break-spaces"]');
    return el ? (el.textContent || '').trim() : '';
  }

  function getExternalIdFromDom() {
    for (const el of document.querySelectorAll('span, div, dt, dd, p, li')) {
      if (el.children.length) continue;
      if ((el.textContent || '').trim() !== 'Studio Code') continue;
      const parent = el.parentElement;
      if (!parent) continue;
      const raw = (parent.textContent || '').replace('Studio Code', '').trim();
      if (raw) return raw;
    }
    return '';
  }

  function titleVariantsForScene(scene) {
    const raw = String(scene.title || '');
    const siteNames = [scene.siteName, scene.siteShortName].filter(Boolean);
    const performers = Array.isArray(scene.performers) ? scene.performers : [];
    const out = new Set();
    const add = (v) => { if (v && String(v).trim()) out.add(String(v).trim()); };
    add(raw);
    add(cleanTitleGeneric(raw));
    const noSite = stripPhrases(raw, siteNames);
    add(noSite);
    const noPerf = stripPhrases(raw, performers);
    add(noPerf);
    add(stripPhrases(noSite, performers));
    add(stripPhrases(cleanTitleGeneric(raw), performers));
    if (scene.slug) {
      const slugText = scene.slug.replace(/[-_]+/g, ' ');
      add(slugText);
      add(stripPhrases(slugText, siteNames));
      add(stripPhrases(slugText, performers));
      add(stripPhrases(stripPhrases(slugText, siteNames), performers));
    }
    return [...out];
  }

  function titleVariantsForItem(item, scene) {
    const raws = [];
    const push = (v) => { if (v && String(v).trim()) raws.push(String(v).trim()); };
    push(item.name);
    push(item.originalTitle);
    push(item.sortName);
    if (item.path) push(String(item.path).split(/[\\/]/).pop().replace(/\.[^.]+$/, ''));
    const siteNames = [scene.siteName, scene.siteShortName].filter(Boolean);
    const performers = Array.isArray(scene.performers) ? scene.performers : [];
    const date = scene.date || '';
    const out = new Set();
    const add = (v) => { if (v && String(v).trim()) out.add(String(v).trim()); };
    for (const raw of raws) {
      add(raw);
      const generic = cleanTitleGeneric(raw);
      add(generic);
      const dateCleaned = cleanTitleWithDate(raw, date);
      add(dateCleaned);
      const noSite = stripPhrases(raw, siteNames);
      add(noSite);
      const noPerf = stripPhrases(raw, performers);
      add(noPerf);
      const noSitePerf = stripPhrases(noSite, performers);
      add(noSitePerf);
      add(stripPhrases(generic, performers));
      add(stripPhrases(dateCleaned, performers));
    }
    return [...out];
  }

  function bestTitleMatch(scene, item) {
    const sceneVariants = titleVariantsForScene(scene);
    const itemVariants = titleVariantsForItem(item, scene);
    let best = {
      score: 0, exact: false, subset: false, sceneVariant: '', itemVariant: '',
      overlap: 0, jaccard: 0, dice: 0, fuzzy: 0
    };
    for (const sv of sceneVariants) {
      const sSig = significantTokens(sv);
      if (!sSig.size) continue;
      const sStr = [...sSig].sort().join(' ');
      for (const iv of itemVariants) {
        const iSig = significantTokens(iv);
        if (!iSig.size) continue;
        const overlap = intersectionCount(sSig, iSig);
        if (!overlap) continue;
        const union = sSig.size + iSig.size - overlap;
        const jaccard = union ? overlap / union : 0;
        const dice = (sSig.size + iSig.size) ? (2 * overlap) / (sSig.size + iSig.size) : 0;
        const exact = overlap === sSig.size && overlap === iSig.size;
        const subset = isSubset(sSig, iSig) || isSubset(iSig, sSig);
        let score = 0;
        if (exact) score = 1.0;
        else if (subset) score = 0.92;
        else score = Math.max(dice * 0.88, jaccard * 0.82);
        let fuzzy = 0;
        if (score < 0.9) {
          const iStr = [...iSig].sort().join(' ');
          const maxLen = Math.max(sStr.length, iStr.length) || 1;
          fuzzy = 1 - levenshtein(sStr, iStr) / maxLen;
          score = Math.max(score, fuzzy * 0.88);
        }
        if (score > best.score) {
          best = { score, exact, subset, sceneVariant: sv, itemVariant: iv, overlap, jaccard, dice, fuzzy };
        }
      }
    }
    return best;
  }

  function siteScoreFor(scene, item) {
    const names = [scene.siteName, scene.siteShortName].filter(Boolean);
    if (!names.length) return { score: 0, matched: '' };
    const blob = [item.name, item.originalTitle, item.sortName, item.path, ...(item.studios || [])].join(' ');
    const compactBlob = compactText(blob);
    const studioTokens = new Set();
    for (const st of (item.studios || [])) for (const t of significantTokens(st)) studioTokens.add(t);
    let best = 0;
    let matched = '';
    for (const name of names) {
      const compact = compactText(name);
      if (compact.length >= 3 && compactBlob.includes(compact)) { best = 1; matched = name; }
      const sTokens = significantTokens(name);
      if (sTokens.size && studioTokens.size) {
        const overlap = intersectionCount(sTokens, studioTokens);
        const score = overlap / Math.min(sTokens.size, studioTokens.size);
        if (score > best) { best = score; matched = name; }
      }
    }
    return { score: Math.min(1, best), matched };
  }

  function performerScoreFor(scene, item) {
    const scenePerf = Array.isArray(scene.performers) ? scene.performers : [];
    const itemPerf = Array.isArray(item.performers) ? item.performers : [];
    if (!scenePerf.length || !itemPerf.length) return { score: 0, count: 0, matched: [] };
    const itemNames = itemPerf.map(normalizeText).filter(Boolean);
    const seen = new Set();
    const matched = [];
    for (const name of scenePerf) {
      const n = normalizeText(name);
      if (!n || seen.has(n)) continue;
      seen.add(n);
      if (itemNames.some(x => x === n || x.includes(n) || n.includes(x))) matched.push(name);
    }
    return {
      score: Math.min(1, matched.length / Math.min(scenePerf.length, 2)),
      count: matched.length,
      matched
    };
  }

  function dateScoreFor(scene, item) {
    const sd = normalizeDate(scene.date);
    const id = normalizeDate(item.date);
    if (!sd || !id) return 0;
    return sd === id ? 1 : 0;
  }

  function durationScoreFor(scene, item) {
    const a = Number(scene.duration) || 0;
    const b = Number(item.runtimeSeconds) || 0;
    if (!a || !b) return 0;
    const max = Math.max(a, b);
    const diff = Math.abs(a - b);
    if (diff <= Math.max(120, max * 0.05)) return 1;
    if (diff <= Math.max(300, max * 0.15)) return 0.5;
    return 0;
  }

  function tagScoreFor(scene, item) {
    const s = normalizeTags(scene.tags);
    const i = normalizeTags([...(item.tags || []), ...(item.genres || [])]);
    if (!s.size || !i.size) return { score: 0, count: 0 };
    const overlap = intersectionCount(s, i);
    return { score: Math.min(1, overlap / Math.min(s.size, 8)), count: overlap };
  }

  function descriptionScoreFor(scene, item) {
    const a = significantTokens(scene.description || '');
    const b = significantTokens(item.overview || '');
    if (!a.size || !b.size) return 0;
    return Math.min(1, intersectionCount(a, b) / Math.min(a.size, b.size));
  }

  function externalIdScoreFor(scene, item) {
    const ext = compactText(scene.externalId || '');
    if (ext.length < 3) return 0;
    const blob = compactText([item.name, item.originalTitle, item.sortName, item.path].join(' '));
    if (!blob) return 0;
    return (blob.includes(ext) || ext.includes(blob)) ? 1 : 0;
  }

  function codeMatchFor(scene, item) {
    const sceneCode = extractCode(scene.title) || extractCode(scene.slug) || extractCode(scene.externalId);
    if (!sceneCode) return { match: false, code: '' };
    if (item.code && item.code === sceneCode) return { match: true, code: sceneCode };
    return { match: false, code: sceneCode };
  }

  function scoreCandidate(scene, item, titlePrecomputed) {
    const title = titlePrecomputed || bestTitleMatch(scene, item);
    const site = siteScoreFor(scene, item);
    const performer = performerScoreFor(scene, item);
    const date = dateScoreFor(scene, item);
    const duration = durationScoreFor(scene, item);
    const tags = tagScoreFor(scene, item);
    const description = descriptionScoreFor(scene, item);
    const externalId = externalIdScoreFor(scene, item);
    const code = codeMatchFor(scene, item);

    let score = 0;
    if (code.match) score += 120;
    score += title.score * 70;
    score += site.score * 15;
    score += performer.score * 25;
    score += date * 10;
    score += duration * 10;
    score += tags.score * 10;
    score += description * 10;
    score += externalId * 10;

    let accepted = false;
    if (code.match) {
      accepted = true;
    } else if (score >= 50 && title.score >= 0.55) {
      accepted = true;
    } else if (score >= 55 && title.score >= 0.3 && site.score >= 0.8 && performer.score >= 0.5 &&
      (date >= 0.9 || duration >= 0.7 || description >= 0.5 || externalId >= 0.8)) {
      accepted = true;
    } else if (score >= 60 && description >= 0.75 && site.score >= 0.8 && performer.score >= 0.5) {
      accepted = true;
    }

    return {
      item,
      score,
      accepted,
      titleScore: title.score,
      titleExact: title.exact,
      titleSubset: title.subset,
      titleVariant: title.sceneVariant,
      itemVariant: title.itemVariant,
      titleOverlap: title.overlap,
      titleJaccard: title.jaccard,
      titleDice: title.dice,
      titleFuzzy: title.fuzzy,
      siteScore: site.score,
      siteMatched: site.matched,
      performerScore: performer.score,
      performerMatched: performer.matched,
      dateScore: date,
      durationScore: duration,
      tagScore: tags.score,
      tagOverlap: tags.count,
      descriptionScore: description,
      externalIdScore: externalId,
      codeMatch: code.match,
      code: code.code
    };
  }

  function fastTitleMatch(scene) {
    if (!STATE.library.byTitle || !STATE.library.byTitle.size) return null;
    for (const variant of titleVariantsForScene(scene)) {
      const key = normalizedTitle(variant);
      if (!key) continue;
      const arr = STATE.library.byTitle.get(key);
      if (!arr || !arr.length) continue;
      let item = arr[0];
      if (arr.length > 1) {
        let best = -1;
        for (const candidate of arr) {
          const score = siteScoreFor(scene, candidate).score * 15 + performerScoreFor(scene, candidate).score * 25;
          if (score > best) { best = score; item = candidate; }
        }
      }
      return {
        item,
        titleResult: {
          score: 1, exact: true, subset: true,
          sceneVariant: variant, itemVariant: item.name,
          overlap: 0, jaccard: 1, dice: 1, fuzzy: 0
        }
      };
    }
    return null;
  }

  function matchScene(scene) {
    if (!STATE.libraryReady || !STATE.library.items.length) return null;
    const key = [scene.path || '', scene.title || '', scene.date || ''].join('|');
    if (STATE.matchCache.has(key)) return STATE.matchCache.get(key);

    const sceneCode = extractCode(scene.title) || extractCode(scene.slug) || extractCode(scene.externalId);
    if (sceneCode && STATE.library.byCode.has(sceneCode)) {
      const arr = STATE.library.byCode.get(sceneCode);
      if (arr.length === 1) {
        const result = scoreCandidate(scene, arr[0]);
        if (result.accepted) {
          STATE.matchCache.set(key, result);
          return result;
        }
      }
    }

    const fast = fastTitleMatch(scene);
    if (fast) {
      const result = scoreCandidate(scene, fast.item, fast.titleResult);
      if (result.accepted) {
        STATE.matchCache.set(key, result);
        return result;
      }
    }

    const candidates = [];
    for (const item of STATE.library.items) {
      const result = scoreCandidate(scene, item);
      if (result.accepted) candidates.push(result);
    }
    candidates.sort((a, b) => b.score - a.score);
    let hit = null;
    if (candidates.length === 1) {
      hit = candidates[0];
    } else if (candidates.length > 1) {
      const top = candidates[0];
      const second = candidates[1];
      if (top.score - second.score >= 12) hit = top;
      else if (top.codeMatch && !second.codeMatch) hit = top;
      else if (top.titleExact && !second.titleExact && top.score - second.score >= 5) hit = top;
    }
    STATE.matchCache.set(key, hit);
    return hit;
  }


  // ---------------------------------------------------------------------------
  // ThePornDB 页面数据
  // ---------------------------------------------------------------------------

  function sceneFromInertia(o) {
    const path = getPathname(o.link || '');
    const site = o.site || {};
    const performers = Array.isArray(o.performers) ? o.performers : [];
    return {
      title: o.title || '',
      link: o.link || '',
      path: path,
      slug: o.slug || slugFromPath(path),
      type: o.type || typeFromPath(path) || '',
      date: normalizeDate(o.date),
      performers: performers.map(p => (p && (p.full_name || p.name)) || '').filter(Boolean),
      siteName: site.name || '',
      siteShortName: site.short_name || '',
      externalId: o.external_id || '',
      duration: Number(o.duration) || 0,
      tags: normalizeTags(o.tags),
      description: typeof o.description === 'string' ? o.description : '',
      id: o.id || ''
    };
  }

  function isSceneLike(obj) {
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return false;
    if (typeof obj.title !== 'string' || !obj.title.trim()) return false;
    const path = getPathname(obj.link || '');
    if (!isScenePath(path)) return false;
    if (typeof obj.date === 'string' && obj.date) return true;
    if (Array.isArray(obj.performers)) return true;
    if (obj.site && typeof obj.site === 'object') return true;
    if (typeof obj.external_id === 'string' && obj.external_id) return true;
    return false;
  }

  function collectScenes(obj, map, seen) {
    if (!obj || typeof obj !== 'object') return;
    if (seen.has(obj)) return;
    seen.add(obj);
    if (Array.isArray(obj)) {
      for (const v of obj) collectScenes(v, map, seen);
      return;
    }
    if (isSceneLike(obj)) {
      const path = getPathname(obj.link);
      if (path && !map.has(path)) map.set(path, sceneFromInertia(obj));
    }
    for (const key of Object.keys(obj)) {
      const value = obj[key];
      if (value && typeof value === 'object') collectScenes(value, map, seen);
    }
  }

  function parseInitialPageData() {
    const script = document.querySelector('script[data-page="app"][type="application/json"]');
    if (!script) return;
    let data;
    try {
      data = JSON.parse(script.textContent || '');
    } catch (e) {
      warn('页面 Inertia 数据解析失败', e);
      return;
    }
    if (!data || typeof data !== 'object') return;
    const props = data.props || {};
    const initialUrl = props.url || currentPathAndSearch();
    STATE.initialDataUrl = getPathnameAndSearch(initialUrl);
    STATE.initialDataValid = STATE.initialDataUrl === currentPathAndSearch();
    STATE.initialComponent = data.component || '';
    const map = new Map();
    collectScenes(props, map, new WeakSet());
    STATE.initialScenes = map;
    STATE.initialDebug = { scenes: map.size, component: STATE.initialComponent };
    log('初始页面数据', STATE.initialComponent, 'scenes:', map.size);
  }

  function getInitialScene(path) {
    if (!STATE.initialDataValid) return null;
    const p = String(path || '').replace(/\/+$/, '');
    return STATE.initialScenes.get(p) || STATE.initialScenes.get(p + '/') || null;
  }

  function getLinkTitle(link) {
    if (!link) return '';
    if (link.dataset.tpdJfTitle) return link.dataset.tpdJfTitle;
    const clone = link.cloneNode(true);
    clone.querySelectorAll('.tpd-jf-badge, .tpd-jf-play').forEach(n => n.remove());
    let title = (clone.textContent || '').trim();
    if (!title) title = (link.getAttribute('title') || '').trim();
    if (title) link.dataset.tpdJfTitle = title;
    return title;
  }

  function getHeadingTitle(h2) {
    if (!h2) return '';
    if (h2.dataset.tpdJfTitle) return h2.dataset.tpdJfTitle;
    const clone = h2.cloneNode(true);
    clone.querySelectorAll('.tpd-jf-badge, .tpd-jf-play').forEach(n => n.remove());
    const title = (clone.textContent || '').trim();
    if (title) h2.dataset.tpdJfTitle = title;
    return title;
  }

  function findDateInElement(el) {
    if (!el) return '';
    const m = (el.textContent || '').match(/\b(19|20)\d{2}-\d{2}-\d{2}\b/);
    return m ? m[0] : '';
  }

  function getPerformers(root, excludeCards) {
    if (!root) return [];
    const names = [];
    for (const a of root.querySelectorAll('a[href^="/performers/"]')) {
      if (excludeCards && a.closest('.w-scene-card')) continue;
      const name = (a.textContent || '').trim();
      if (name) names.push(name);
    }
    return [...new Set(names)];
  }

  function getSiteInfo(root, excludeCards) {
    if (!root) return { name: '', shortName: '' };
    let a = null;
    for (const el of root.querySelectorAll('a[href^="/sites/"]')) {
      if (excludeCards && el.closest('.w-scene-card')) continue;
      a = el;
      break;
    }
    if (!a) return { name: '', shortName: '' };
    const href = a.getAttribute('href') || '';
    return {
      name: (a.textContent || '').trim(),
      shortName: href.split('/').filter(Boolean).pop() || ''
    };
  }

  function getCardScene(card) {
    const titleLink = card.querySelector('h2 a');
    if (!titleLink) return null;
    const href = titleLink.getAttribute('href') || titleLink.href;
    const path = getPathname(href);
    if (!isScenePath(path)) return null;

    const initial = getInitialScene(path);
    if (initial) return { scene: initial, titleLink };

    const overlay = card.querySelector('div[class~="bg-gray-800/60"]');
    const site = getSiteInfo(card, false);
    return {
      titleLink,
      scene: {
        title: getLinkTitle(titleLink),
        link: href,
        path,
        slug: slugFromPath(path),
        type: typeFromPath(path),
        date: findDateInElement(overlay || card),
        performers: getPerformers(card, false),
        siteName: site.name,
        siteShortName: site.shortName,
        externalId: '',
        duration: parseDuration(overlay ? overlay.textContent : (card.textContent || '')),
        tags: new Set(),
        description: '',
        id: ''
      }
    };
  }

  function getTableScene(link) {
    const href = link.getAttribute('href') || link.href;
    const path = getPathname(href);
    if (!isScenePath(path)) return null;

    const initial = getInitialScene(path);
    if (initial) return { scene: initial, titleLink: link };

    const row = link.closest('tr') || link.closest('[role="row"]') || link.parentElement;
    const site = getSiteInfo(row, false);
    return {
      titleLink: link,
      scene: {
        title: getLinkTitle(link),
        link: href,
        path,
        slug: slugFromPath(path),
        type: typeFromPath(path),
        date: findDateInElement(row),
        performers: getPerformers(row, false),
        siteName: site.name,
        siteShortName: site.shortName,
        externalId: '',
        duration: parseDuration(row ? row.textContent : ''),
        tags: new Set(),
        description: '',
        id: ''
      }
    };
  }

  function getDetailScene() {
    const path = location.pathname.replace(/\/+$/, '');
    if (!isScenePath(path)) return null;
    const h2 = document.querySelector('h2.text-3xl');
    if (!h2) return null;

    const initial = getInitialScene(location.pathname);
    if (initial) return { scene: initial, titleElement: h2 };

    const overlay = document.querySelector('div[class~="bg-black"][class~="text-white"][class~="justify-between"]');
    const site = getSiteInfo(document, true);
    return {
      titleElement: h2,
      scene: {
        title: getHeadingTitle(h2),
        link: location.pathname,
        path: location.pathname,
        slug: slugFromPath(location.pathname),
        type: typeFromPath(location.pathname),
        date: findDateInElement(overlay),
        performers: getPerformers(document, true),
        siteName: site.name,
        siteShortName: site.shortName,
        externalId: getExternalIdFromDom(),
        duration: parseDuration(overlay ? overlay.textContent : ''),
        tags: normalizeTags(getTags(document)),
        description: getSceneDescription(),
        id: ''
      }
    };
  }

  // ---------------------------------------------------------------------------
  // 徽章
  // ---------------------------------------------------------------------------

  function badgeStateFor(scene, placement) {
    if (STATE.libraryReady) {
      const result = matchScene(scene);
      const item = result && result.item ? result.item : null;
      return { state: item ? 'exists' : 'not-exists', match: item, error: '', result };
    }
    if (!STATE.libraryReady && STATE.libraryError) {
      return { state: 'error', match: null, error: STATE.libraryError };
    }
    if (placement !== 'detail') return null;
    return { state: 'loading', match: null, error: '' };
  }

  function badgeText(state) {
    if (state.state === 'exists') return BADGE_TEXT.exists;
    if (state.state === 'not-exists') return BADGE_TEXT.notExists;
    if (state.state === 'error') return BADGE_TEXT.error;
    return BADGE_TEXT.loading;
  }

  function badgeTitle(state) {
    if (state.state === 'exists' && state.match) return `点击打开 Jellyfin：${state.match.name}`;
    if (state.state === 'not-exists') return 'Jellyfin 中未找到；点击打开设置';
    if (state.state === 'error') return `${state.error || 'Jellyfin 未连接'}；点击打开设置`;
    return '正在读取 Jellyfin 媒体库…';
  }

  function ensureBadge(target, placement) {
    let badge = target._tpdJfBadge;
    if (!badge || !badge.isConnected) {
      badge = target.querySelector('.tpd-jf-badge');
      if (!badge) {
        badge = document.createElement('span');
        badge.className = 'tpd-jf-badge';
        badge.setAttribute('role', 'button');
        badge.tabIndex = 0;
        badge.addEventListener('click', onBadgeClick);
        badge.addEventListener('keydown', onBadgeKeydown);
        if (placement === 'detail') target.appendChild(badge);
        else target.insertBefore(badge, target.firstChild);
      }
      target._tpdJfBadge = badge;
    }
    badge.dataset.tpdJfPlacement = placement;
    return badge;
  }

  function applyBadge(target, placement) {
    if (!target) return;
    const detail = placement === 'detail';
    const source = detail
      ? getDetailScene()
      : (placement === 'card' ? getCardScene(target.closest('.w-scene-card') || target) : getTableScene(target));
    if (!source || !source.scene) return;

    const state = badgeStateFor(source.scene, placement);
    if (!state) return;

    const badge = ensureBadge(target, placement);
    const cls = ['tpd-jf-badge', 'tpd-jf-' + state.state, placement === 'detail' ? 'tpd-jf-badge-detail' : 'tpd-jf-badge-inline'];
    badge.className = cls.join(' ');
    badge.textContent = badgeText(state);
    badge.title = badgeTitle(state);
    badge.setAttribute('aria-label', badgeText(state));
    badge._tpdJfState = state;
    applyPlayButton(target, placement, state, badge);
  }

  function onBadgeClick(e) {
    e.preventDefault();
    e.stopPropagation();
    const state = this._tpdJfState || {};
    if (state.state === 'exists' && state.match) {
      openJellyfinItem(state.match);
    } else if (state.state === 'not-exists' || state.state === 'error' || state.state === 'loading') {
      openSettings();
    }
  }

  function onBadgeKeydown(e) {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      this.click();
    }
  }

  function openJellyfinItem(item) {
    const config = getConfig();
    if (!config.url || !item || !item.id) return;
    let url = `${config.url}/web/#/details?id=${encodeURIComponent(item.id)}`;
    if (item.serverId) url += `&serverId=${encodeURIComponent(item.serverId)}`;
    window.open(url, '_blank', 'noopener,noreferrer');
  }

  function showPlayToast(message, timeout = 4000) {
    try {
      const old = document.getElementById('tpd-jf-play-toast');
      if (old) old.remove();
      const toast = document.createElement('div');
      toast.id = 'tpd-jf-play-toast';
      toast.textContent = message;
      toast.style.cssText = 'position:fixed;left:50%;bottom:26px;transform:translateX(-50%);z-index:2147483646;max-width:min(680px,calc(100vw - 32px));padding:10px 16px;border-radius:8px;background:rgba(24,24,24,.95);color:#fff;font:13px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;box-shadow:0 8px 28px rgba(0,0,0,.45);pointer-events:none;white-space:pre-wrap;';
      document.body.appendChild(toast);
      setTimeout(() => toast.remove(), timeout);
    } catch (_) {}
  }

  async function playJellyfinItem(item, button) {
    if (!item || !item.id) return;
    const config = getConfig();
    if (!config.url || !config.apiKey) {
      showPlayToast('Jellyfin 地址或 API Key 未配置');
      openSettings();
      return;
    }
    if (!config.helperToken) {
      showPlayToast('未配置本地多窗助手令牌');
      openSettings();
      return;
    }
    const streamUrl = config.url
      + '/Videos/' + encodeURIComponent(item.id)
      + '/stream?static=true&MediaSourceId=' + encodeURIComponent(item.id);
    const payload = {
      url: streamUrl,
      headers: { Authorization: 'MediaBrowser Token="' + config.apiKey + '"' },
      title: 'ThePornDB · ' + (item.name || ''),
      start: 0,
      key: 'theporndb:' + item.id,
    };
    if (button) {
      button.disabled = true;
      button.style.opacity = '0.45';
    }
    const reset = () => {
      if (button) {
        button.disabled = false;
        button.style.opacity = '';
      }
    };
    GM_xmlhttpRequest({
      method: 'POST',
      url: 'http://127.0.0.1:8766/play',
      headers: {
        'Content-Type': 'application/json',
        'X-Amane-Helper-Token': config.helperToken,
      },
      data: JSON.stringify(payload),
      timeout: 6000,
      onload: function (response) {
        reset();
        let data = {};
        try { data = JSON.parse(response.responseText || '{}'); } catch (_) {}
        if (response.status >= 200 && response.status < 300 && data.ok) {
          if (data.duplicate) showPlayToast('该影片已在多窗中播放');
          return;
        }
        showPlayToast('多窗播放失败：' + (data.error || ('HTTP ' + response.status)));
      },
      onerror: function () {
        reset();
        showPlayToast('无法连接本地多窗助手');
      },
      ontimeout: function () {
        reset();
        showPlayToast('本地多窗助手响应超时');
      },
    });
  }

  function ensurePlayButton(target, badge) {
    let button = target._tpdJfPlay;
    if (!button || !button.isConnected) {
      button = target.querySelector('.tpd-jf-play');
      if (!button) {
        button = document.createElement('button');
        button.type = 'button';
        button.className = 'tpd-jf-play';
        button.textContent = '▶ 多窗';
        button.title = 'Jellyfin 多窗播放';
        button.setAttribute('aria-label', 'Jellyfin 多窗播放');
        button.addEventListener('click', onPlayClick);
      }
      target._tpdJfPlay = button;
    }
    if (badge && badge.parentElement === target) {
      if (button.previousElementSibling !== badge) target.insertBefore(button, badge.nextSibling);
    } else if (button.parentElement !== target) {
      target.appendChild(button);
    }
    return button;
  }

  function applyPlayButton(target, placement, state, badge) {
    const matched = state && state.state === 'exists' && state.match;
    if (!matched) {
      // ThePornDB CSS uses display:inline-block !important, so inline
      // display:none is not enough; remove the button entirely for
      // non-library / loading / error states.
      const existing = target._tpdJfPlay || target.querySelector('.tpd-jf-play');
      if (existing) existing.remove();
      target._tpdJfPlay = null;
      return;
    }
    const button = ensurePlayButton(target, badge);
    const detail = placement === 'detail';
    button.className = 'tpd-jf-play' + (detail ? ' tpd-jf-play-detail' : '');
    button.style.removeProperty('display');
    button._tpdJfMatch = state.match;
    button.title = 'Jellyfin 多窗播放：' + (state.match.name || '');
    button.setAttribute('aria-label', 'Jellyfin 多窗播放：' + (state.match.name || ''));
  }

  function onPlayClick(e) {
    e.preventDefault();
    e.stopPropagation();
    const item = this._tpdJfMatch;
    if (item) playJellyfinItem(item, this);
  }

  // ---------------------------------------------------------------------------
  // 页面扫描
  // ---------------------------------------------------------------------------

  function scanPage() {
    const scanStart = performance.now();
    const now = Date.now();
    STATE.lastScanAt = now;
    STATE.lastUrl = location.href;
    if (STATE.observer) STATE.observer.disconnect();
    try {
      if (STATE.initialDataUrl) STATE.initialDataValid = STATE.initialDataUrl === currentPathAndSearch();

      const matched = [];
      const detail = getDetailScene();
      if (detail) {
        applyBadge(detail.titleElement, 'detail');
        if (STATE.libraryReady) {
          const detailMatch = matchScene(detail.scene);
          if (detailMatch && detailMatch.item) matched.push({ title: detail.scene.title, path: detail.scene.path, item: detailMatch.item.name, score: Math.round(detailMatch.score), signals: { title: +detailMatch.titleScore.toFixed(2), site: +detailMatch.siteScore.toFixed(2), performer: +detailMatch.performerScore.toFixed(2), date: detailMatch.dateScore, duration: detailMatch.durationScore, tags: +detailMatch.tagScore.toFixed(2), description: +detailMatch.descriptionScore.toFixed(2), externalId: detailMatch.externalIdScore, code: detailMatch.codeMatch }, detail: true });
        }
      }

      let cardCount = 0;
      for (const card of document.querySelectorAll('.w-scene-card')) {
        const titleLink = card.querySelector('h2 a');
        if (!titleLink) continue;
        cardCount++;
        const source = getCardScene(card);
        if (!source) continue;
        if (!STATE.libraryReady && !STATE.libraryError) continue;
        applyBadgeCard(card, titleLink, source.scene);
        const m = STATE.libraryReady ? matchScene(source.scene) : null;
        if (m && m.item) matched.push({ title: source.scene.title, path: source.scene.path, item: m.item.name, score: Math.round(m.score), signals: { title: +m.titleScore.toFixed(2), site: +m.siteScore.toFixed(2), performer: +m.performerScore.toFixed(2), date: m.dateScore, duration: m.durationScore, tags: +m.tagScore.toFixed(2), description: +m.descriptionScore.toFixed(2), externalId: m.externalIdScore, code: m.codeMatch } });
      }

      let tableCount = 0;
      for (const link of document.querySelectorAll('td a.flex.group')) {
        const source = getTableScene(link);
        if (!source) continue;
        tableCount++;
        if (!STATE.libraryReady && !STATE.libraryError) continue;
        applyBadgeLink(link, source.scene);
        const m = STATE.libraryReady ? matchScene(source.scene) : null;
        if (m && m.item) matched.push({ title: source.scene.title, path: source.scene.path, item: m.item.name, score: Math.round(m.score), signals: { title: +m.titleScore.toFixed(2), site: +m.siteScore.toFixed(2), performer: +m.performerScore.toFixed(2), date: m.dateScore, duration: m.durationScore, tags: +m.tagScore.toFixed(2), description: +m.descriptionScore.toFixed(2), externalId: m.externalIdScore, code: m.codeMatch } });
      }

      writeDebug({
        ts: now,
        scanMs: Math.round(performance.now() - scanStart),
        syncMs: STATE.syncMs,
        lastPollAt: STATE.lastPollAt,
        url: location.href,
        component: STATE.initialComponent,
        initialDataValid: STATE.initialDataValid,
        initialScenes: STATE.initialScenes.size,
        detail: detail ? detail.scene.title : '',
        detailDate: detail ? detail.scene.date : '',
        detailPerformers: detail ? detail.scene.performers : [],
        detailSite: detail ? detail.scene.siteName : '',
        detailDuration: detail ? detail.scene.duration : 0,
        detailExternalId: detail ? detail.scene.externalId : '',
        detailTags: detail ? [...normalizeTags(detail.scene.tags)] : [],
        detailDescriptionLength: detail ? String(detail.scene.description || '').length : 0,
        cards: cardCount,
        tableLinks: tableCount,
        matched: matched.slice(0, 30),
        library: STATE.library.items.length,
        ready: STATE.libraryReady,
        error: STATE.libraryError
      });
    } catch (e) {
      warn('页面扫描失败', e);
    } finally {
      if (STATE.observer) {
        const root = document.getElementById('app') || document.body;
        if (root) STATE.observer.observe(root, { childList: true, subtree: true });
      }
    }
  }

  function applyBadgeCard(card, titleLink, scene) {
    const state = badgeStateFor(scene, 'card');
    if (!state) return;
    const badge = ensureBadge(titleLink, 'card');
    const cls = ['tpd-jf-badge', 'tpd-jf-' + state.state, 'tpd-jf-badge-inline'];
    badge.className = cls.join(' ');
    badge.textContent = badgeText(state);
    badge.title = badgeTitle(state);
    badge.setAttribute('aria-label', badgeText(state));
    badge._tpdJfState = state;
    applyPlayButton(titleLink, 'card', state, badge);
  }

  function applyBadgeLink(link, scene) {
    const state = badgeStateFor(scene, 'table');
    if (!state) return;
    const badge = ensureBadge(link, 'table');
    const cls = ['tpd-jf-badge', 'tpd-jf-' + state.state, 'tpd-jf-badge-inline'];
    badge.className = cls.join(' ');
    badge.textContent = badgeText(state);
    badge.title = badgeTitle(state);
    badge.setAttribute('aria-label', badgeText(state));
    badge._tpdJfState = state;
    applyPlayButton(link, 'table', state, badge);
  }

  function writeDebug(info) {
    try {
      const sigSource = { ...info };
      delete sigSource.ts;
      const sig = JSON.stringify(sigSource);
      if (sig === STATE.lastDebug) return;
      STATE.lastDebug = sig;
      GM_setValue(STORE.lastScan, JSON.stringify(info));
    } catch (_) {}
  }

  function scheduleScan(delay) {
    if (STATE.scanTimer) return;
    const wait = delay === undefined ? SCAN_DEBOUNCE_MS : delay;
    STATE.scanTimer = setTimeout(() => {
      STATE.scanTimer = null;
      scanPage();
    }, wait);
  }

  function startObserver() {
    if (STATE.observer) return;
    STATE.observer = new MutationObserver(() => scheduleScan());
    const root = document.getElementById('app') || document.body;
    if (root) STATE.observer.observe(root, { childList: true, subtree: true });
  }

  // ---------------------------------------------------------------------------
  // 设置界面
  // ---------------------------------------------------------------------------

  function updateUi() {
    updateFab();
    if (STATE.modal && STATE.modal.isConnected) updateModalStatus();
  }

  function ensureFab() {
    let fab = document.getElementById('tpd-jf-fab');
    if (!fab) {
      fab = document.createElement('button');
      fab.id = 'tpd-jf-fab';
      fab.type = 'button';
      fab.className = 'tpd-jf-fab';
      fab.innerHTML = '<span class="tpd-jf-dot"></span><span>Jellyfin</span>';
      fab.addEventListener('click', openSettings);
      document.body.appendChild(fab);
    }
    fab.style.display = GM_getValue(STORE.showFab, true) === false ? 'none' : '';
    return fab;
  }

  function updateFab() {
    const fab = ensureFab();
    if (!fab) return;
    fab.classList.remove('is-connected', 'is-error', 'is-loading');
    if (STATE.libraryError) {
      fab.classList.add('is-error');
      fab.title = `Jellyfin 未连接：${STATE.libraryError}`;
    } else if (!STATE.libraryReady) {
      fab.classList.add('is-loading');
      fab.title = '正在同步 Jellyfin 媒体库…';
    } else {
      fab.classList.add('is-connected');
      fab.title = `Jellyfin 已连接 · ${STATE.library.items.length} 部影片 · 上次同步：${formatTime(STATE.lastSync)}`;
    }
  }

  function openSettings() {
    closeModal();
    const config = getConfig();
    const overlay = document.createElement('div');
    overlay.id = 'tpd-jf-modal';
    overlay.className = 'tpd-jf-modal';
    overlay.innerHTML = `
      <div class="tpd-jf-panel" role="dialog" aria-modal="true" aria-label="Jellyfin 设置">
        <div class="tpd-jf-panel-head">
          <strong>Jellyfin 设置</strong>
          <button type="button" class="tpd-jf-close" aria-label="关闭">×</button>
        </div>
        <div class="tpd-jf-field">
          <label for="tpd-jf-url">Jellyfin 地址</label>
          <input id="tpd-jf-url" type="text" autocomplete="off" placeholder="例如：http://192.168.1.100:8096" />
        </div>
        <div class="tpd-jf-field">
          <label for="tpd-jf-key">API Key</label>
          <input id="tpd-jf-key" type="password" autocomplete="off" placeholder="32 位 API 密钥" />
          <label class="tpd-jf-check"><input id="tpd-jf-show-key" type="checkbox" /> 显示 API Key</label>
        </div>
        <div class="tpd-jf-field">
          <label for="tpd-jf-helper-token">多窗助手令牌</label>
          <input id="tpd-jf-helper-token" type="password" autocomplete="off" placeholder="本地多窗助手 config.json 中的 token" />
          <label class="tpd-jf-check"><input id="tpd-jf-show-helper-token" type="checkbox" /> 显示多窗助手令牌</label>
        </div>
        <label class="tpd-jf-check"><input id="tpd-jf-show-fab" type="checkbox" /> 显示左下角悬浮按钮</label>
        <div id="tpd-jf-status" class="tpd-jf-status"></div>
        <div class="tpd-jf-actions">
          <button type="button" id="tpd-jf-test" class="tpd-jf-btn">测试连接</button>
          <button type="button" id="tpd-jf-refresh" class="tpd-jf-btn">刷新媒体库</button>
          <button type="button" id="tpd-jf-save" class="tpd-jf-btn tpd-jf-btn-primary">保存并同步</button>
          <button type="button" id="tpd-jf-close" class="tpd-jf-btn">关闭</button>
        </div>
        <div class="tpd-jf-help">脚本只读取 Jellyfin 媒体库用于匹配，不会写入或刮削 ThePornDB；Jellyfin 地址使用局域网地址即可。</div>
      </div>`;
    document.body.appendChild(overlay);
    STATE.modal = overlay;

    const urlInput = overlay.querySelector('#tpd-jf-url');
    const keyInput = overlay.querySelector('#tpd-jf-key');
    const showKey = overlay.querySelector('#tpd-jf-show-key');
    const helperTokenInput = overlay.querySelector('#tpd-jf-helper-token');
    const showHelperToken = overlay.querySelector('#tpd-jf-show-helper-token');
    const showFab = overlay.querySelector('#tpd-jf-show-fab');
    urlInput.value = config.url;
    keyInput.value = config.apiKey;
    helperTokenInput.value = config.helperToken;
    showFab.checked = GM_getValue(STORE.showFab, true) !== false;

    overlay.querySelector('.tpd-jf-close').addEventListener('click', closeModal);
    overlay.querySelector('#tpd-jf-close').addEventListener('click', closeModal);
    overlay.addEventListener('click', (e) => { if (e.target === overlay) closeModal(); });
    showKey.addEventListener('change', () => {
      keyInput.type = showKey.checked ? 'text' : 'password';
    });
    showHelperToken.addEventListener('change', () => {
      helperTokenInput.type = showHelperToken.checked ? 'text' : 'password';
    });

    overlay.querySelector('#tpd-jf-test').addEventListener('click', async () => {
      const status = overlay.querySelector('#tpd-jf-status');
      const btn = overlay.querySelector('#tpd-jf-test');
      btn.disabled = true;
      status.className = 'tpd-jf-status';
      status.textContent = '正在测试连接…';
      try {
        const info = await testJellyfin(urlInput.value, keyInput.value);
        status.className = 'tpd-jf-status tpd-jf-ok';
        status.textContent = `连接成功：${info.ServerName || 'Jellyfin'} ${info.Version ? '(' + info.Version + ')' : ''}`;
      } catch (e) {
        status.className = 'tpd-jf-status tpd-jf-err';
        status.textContent = e.message || String(e);
      } finally {
        btn.disabled = false;
      }
    });

    overlay.querySelector('#tpd-jf-refresh').addEventListener('click', async () => {
      const status = overlay.querySelector('#tpd-jf-status');
      status.className = 'tpd-jf-status';
      status.textContent = '正在刷新媒体库…';
      const ok = await syncLibrary(true);
      if (ok) {
        status.className = 'tpd-jf-status tpd-jf-ok';
        status.textContent = `媒体库已刷新：${STATE.library.items.length} 部影片`;
      } else {
        status.className = 'tpd-jf-status tpd-jf-err';
        status.textContent = STATE.libraryError || '刷新失败';
      }
    });

    overlay.querySelector('#tpd-jf-save').addEventListener('click', () => {
      const status = overlay.querySelector('#tpd-jf-status');
      const url = normalizeUrl(urlInput.value);
      const key = String(keyInput.value || '').trim();
      const helperToken = String(helperTokenInput.value || '').trim();
      if (!url || !key) {
        status.className = 'tpd-jf-status tpd-jf-err';
        status.textContent = '请填写 Jellyfin 地址和 API Key';
        return;
      }
      GM_setValue(STORE.url, url);
      GM_setValue(STORE.apiKey, key);
      GM_setValue(STORE.helperToken, helperToken);
      GM_setValue(STORE.showFab, showFab.checked);
      overlay.remove();
      STATE.modal = null;
      updateUi();
      syncLibrary(true);
    });

    updateModalStatus();
    setTimeout(() => { try { urlInput.focus(); } catch (_) {} }, 50);
  }

  function updateModalStatus() {
    if (!STATE.modal) return;
    const status = STATE.modal.querySelector('#tpd-jf-status');
    if (!status) return;
    status.className = 'tpd-jf-status';
    if (STATE.libraryError) {
      status.classList.add('tpd-jf-err');
      status.textContent = `连接失败：${STATE.libraryError}`;
    } else if (!STATE.libraryReady) {
      status.textContent = '正在同步 Jellyfin 媒体库…';
    } else {
      status.classList.add('tpd-jf-ok');
      status.textContent = `已连接：${STATE.library.items.length} 部影片 · 上次同步：${formatTime(STATE.lastSync)}`;
    }
  }

  function closeModal() {
    if (STATE.modal) {
      try { STATE.modal.remove(); } catch (_) {}
      STATE.modal = null;
    }
    const old = document.getElementById('tpd-jf-modal');
    if (old) old.remove();
  }

  // ---------------------------------------------------------------------------
  // 样式
  // ---------------------------------------------------------------------------

  function injectStyles() {
    const css = `
      .tpd-jf-badge {
        display: inline-block !important;
        padding: 3px 9px !important;
        border-radius: 4px !important;
        font-size: 12px !important;
        font-weight: 700 !important;
        line-height: 1.5 !important;
        vertical-align: middle !important;
        white-space: nowrap !important;
        color: #fff !important;
        cursor: pointer !important;
        user-select: none !important;
        font-family: inherit !important;
        text-decoration: none !important;
      }
      .tpd-jf-badge.tpd-jf-badge-inline {
        margin-right: 8px !important;
        flex-shrink: 0 !important;
        font-size: 12px !important;
      }
      .tpd-jf-badge.tpd-jf-badge-detail {
        margin-left: 12px !important;
        font-size: 15px !important;
        padding: 4px 12px !important;
      }
      .tpd-jf-badge.tpd-jf-exists { background-color: #4CAF50 !important; color: #fff !important; }
      .tpd-jf-badge.tpd-jf-not-exists { background-color: #9e9e9e !important; color: #fff !important; }
      .tpd-jf-badge.tpd-jf-loading { background-color: #607d8b !important; color: #fff !important; }
      .tpd-jf-badge.tpd-jf-error { background-color: #ff9800 !important; color: #fff !important; }

      .tpd-jf-play {
        display: inline-block !important;
        padding: 3px 8px !important;
        margin-left: 2px !important;
        margin-right: 8px !important;
        border: 0 !important;
        border-radius: 4px !important;
        background-color: #2196F3 !important;
        color: #fff !important;
        font-family: inherit !important;
        font-size: 12px !important;
        font-weight: 700 !important;
        line-height: 1.5 !important;
        vertical-align: middle !important;
        white-space: nowrap !important;
        cursor: pointer !important;
        flex-shrink: 0 !important;
      }
      .tpd-jf-play.tpd-jf-play-detail {
        margin-left: 8px !important;
        font-size: 15px !important;
        padding: 4px 12px !important;
      }

      .tpd-jf-fab {
        position: fixed !important;
        left: 14px !important;
        bottom: 14px !important;
        z-index: 2147483000 !important;
        display: inline-flex !important;
        align-items: center !important;
        gap: 6px !important;
        padding: 6px 10px !important;
        border-radius: 999px !important;
        border: 1px solid rgba(0,0,0,.18) !important;
        background: rgba(17,24,39,.86) !important;
        color: #fff !important;
        font-size: 12px !important;
        font-weight: 700 !important;
        line-height: 1 !important;
        cursor: pointer !important;
        box-shadow: 0 2px 8px rgba(0,0,0,.25) !important;
        opacity: .8 !important;
        transition: opacity .15s ease !important;
        font-family: inherit !important;
      }
      .tpd-jf-fab:hover { opacity: 1 !important; }
      .tpd-jf-dot {
        width: 8px !important; height: 8px !important;
        border-radius: 50% !important; background: #9e9e9e !important;
        display: inline-block !important;
      }
      .tpd-jf-fab.is-connected .tpd-jf-dot { background: #4CAF50 !important; }
      .tpd-jf-fab.is-error .tpd-jf-dot { background: #ff9800 !important; }
      .tpd-jf-fab.is-loading .tpd-jf-dot { background: #90a4ae !important; }

      .tpd-jf-modal {
        position: fixed !important;
        inset: 0 !important;
        z-index: 2147483600 !important;
        background: rgba(0,0,0,.55) !important;
        display: flex !important;
        align-items: center !important;
        justify-content: center !important;
        padding: 20px !important;
        box-sizing: border-box !important;
        font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif !important;
      }
      .tpd-jf-panel {
        width: min(560px, 100%) !important;
        background: #fff !important;
        color: #111827 !important;
        border-radius: 10px !important;
        padding: 20px !important;
        box-shadow: 0 20px 60px rgba(0,0,0,.35) !important;
        box-sizing: border-box !important;
      }
      .tpd-jf-panel-head {
        display: flex !important; align-items: center !important; justify-content: space-between !important;
        margin-bottom: 16px !important; font-size: 16px !important;
      }
      .tpd-jf-close {
        border: 0 !important; background: transparent !important; color: #6b7280 !important;
        font-size: 22px !important; line-height: 1 !important; cursor: pointer !important;
        padding: 0 4px !important;
      }
      .tpd-jf-field { margin-bottom: 14px !important; }
      .tpd-jf-field label { display: block !important; font-size: 13px !important; font-weight: 600 !important; margin-bottom: 5px !important; }
      .tpd-jf-field input[type="text"],
      .tpd-jf-field input[type="password"] {
        display: block !important; width: 100% !important; box-sizing: border-box !important;
        padding: 8px 10px !important; border: 1px solid #d1d5db !important; border-radius: 6px !important;
        background: #fff !important; color: #111827 !important; font-size: 13px !important;
        outline: none !important;
      }
      .tpd-jf-field input:focus { border-color: #4CAF50 !important; }
      .tpd-jf-check {
        display: inline-flex !important; align-items: center !important; gap: 6px !important;
        margin-top: 8px !important; font-size: 12px !important; font-weight: 400 !important; cursor: pointer !important;
      }
      .tpd-jf-status {
        min-height: 20px !important; margin: 12px 0 !important; font-size: 12px !important; line-height: 1.5 !important;
        color: #4b5563 !important; word-break: break-word !important;
      }
      .tpd-jf-status.tpd-jf-ok { color: #2e7d32 !important; }
      .tpd-jf-status.tpd-jf-err { color: #c62828 !important; }
      .tpd-jf-actions { display: flex !important; flex-wrap: wrap !important; gap: 8px !important; margin-top: 6px !important; }
      .tpd-jf-btn {
        border: 1px solid #d1d5db !important; background: #f9fafb !important; color: #111827 !important;
        border-radius: 6px !important; padding: 7px 12px !important; font-size: 12px !important;
        font-weight: 600 !important; cursor: pointer !important; line-height: 1.3 !important;
      }
      .tpd-jf-btn:hover { background: #f3f4f6 !important; }
      .tpd-jf-btn:disabled { opacity: .55 !important; cursor: default !important; }
      .tpd-jf-btn-primary { background: #4CAF50 !important; border-color: #4CAF50 !important; color: #fff !important; }
      .tpd-jf-btn-primary:hover { background: #43a047 !important; }
      .tpd-jf-help { margin-top: 14px !important; font-size: 11px !important; line-height: 1.5 !important; color: #6b7280 !important; }
      @media (prefers-color-scheme: dark) {
        .tpd-jf-panel { background: #1f2937 !important; color: #f3f4f6 !important; }
        .tpd-jf-panel-head { color: #f3f4f6 !important; }
        .tpd-jf-field label, .tpd-jf-check { color: #d1d5db !important; }
        .tpd-jf-field input[type="text"], .tpd-jf-field input[type="password"] {
          background: #111827 !important; color: #f3f4f6 !important; border-color: #374151 !important;
        }
        .tpd-jf-btn { background: #374151 !important; color: #f3f4f6 !important; border-color: #4b5563 !important; }
        .tpd-jf-btn:hover { background: #4b5563 !important; }
        .tpd-jf-help, .tpd-jf-status { color: #9ca3af !important; }
      }
    `;
    if (typeof GM_addStyle === 'function') {
      GM_addStyle(css);
    } else {
      const style = document.createElement('style');
      style.textContent = css;
      (document.head || document.documentElement).appendChild(style);
    }
  }

  // ---------------------------------------------------------------------------
  // 启动
  // ---------------------------------------------------------------------------

  function registerMenu() {
    try {
      if (typeof GM_registerMenuCommand === 'function') {
        GM_registerMenuCommand('⚙️ Jellyfin 设置', openSettings);
        GM_registerMenuCommand('▶ 设置多窗助手令牌', () => {
          const value = window.prompt('粘贴本地多窗助手令牌');
          if (value) GM_setValue(STORE.helperToken, value.trim());
        });
        GM_registerMenuCommand('🔄 刷新 Jellyfin 媒体库', () => { syncLibrary(true); });
      }
    } catch (e) {
      warn('注册菜单失败', e);
    }
  }

  function init() {
    injectStyles();
    ensureFab();
    registerMenu();
    loadCachedLibrary();
    parseInitialPageData();
    updateUi();

    const stale = !STATE.lastSync || (Date.now() - STATE.lastSync > LIBRARY_TTL_MS);
    if (!STATE.libraryReady || stale) {
      syncLibrary(false);
    }

    startObserver();
    scheduleScan(0);
    setInterval(() => {
      if (location.href !== STATE.lastUrl) {
        STATE.lastUrl = location.href;
        scheduleScan(0);
      } else {
        scheduleScan(0);
      }
    }, SCAN_INTERVAL_MS);

    setInterval(() => { pollLibrary(); }, POLL_INTERVAL_MS);
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') pollLibrary();
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init, { once: true });
  } else {
    init();
  }
})();
