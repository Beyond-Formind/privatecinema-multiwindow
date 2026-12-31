// ==UserScript==
// @name         Amane 海报播放
// @namespace    privatecinema
// @version      0.4.1
// @description  在 Amane 片库/详情页添加播放按钮，通过 Jellyfin 播放源在页内或系统置顶多窗中播放；可在设置页开启默认多窗。
// @match        http://192.168.112.43:18000/*
// @match        http://private-cinema-amane:18000/*
// @run-at       document-start
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_registerMenuCommand
// @grant        GM_xmlhttpRequest
// @connect      127.0.0.1
// ==/UserScript==

(function () {
  'use strict';

  const TOKEN_KEY = 'amane_poster_play_token';
  const SOURCE_ID = 'privatecinema.jellyfin';
  const BUTTON_ID = 'amane-poster-play-button';
  const OVERLAY_CLASS = 'amane-poster-play-overlay';
  const DEFAULT_MULTI_KEY = 'amane_default_multi';
  const HELPER_TOKEN_KEY = 'amane_helper_token';
  const HELPER_BASE = 'http://127.0.0.1:8766';
  const AMANE_ORIGIN = 'http://192.168.112.43:18000';
  const SETTINGS_PANEL_ID = 'amane-play-settings';
  const CARD_BUTTON_CLASS = 'amane-card-play-button';

  function log(...args) {
    try { console.log('[Amane poster play]', ...args); } catch (_) {}
  }

  // 捕获 Amane 前端自己在 fetch 里带的 Bearer token。
  const nativeFetch = window.fetch;
  if (typeof nativeFetch === 'function') {
    window.fetch = function (input, init) {
      try {
        const headers = init && init.headers;
        let auth = '';
        if (headers instanceof Headers) {
          auth = headers.get('authorization') || '';
        } else if (Array.isArray(headers)) {
          for (const pair of headers) {
            if (pair && String(pair[0]).toLowerCase() === 'authorization') auth = pair[1] || '';
          }
        } else if (headers && typeof headers === 'object') {
          auth = headers.Authorization || headers.authorization || '';
        }
        const m = String(auth).match(/^Bearer\s+(.+)$/i);
        if (m) GM_setValue(TOKEN_KEY, m[1].trim());
      } catch (_) {}
      return nativeFetch.apply(this, arguments);
    };
  }

  function getToken() {
    return String(GM_getValue(TOKEN_KEY, '') || '');
  }

  function getDefaultMulti() {
    return GM_getValue(DEFAULT_MULTI_KEY, false) === true;
  }

  function getHelperToken() {
    return String(GM_getValue(HELPER_TOKEN_KEY, '') || '');
  }

  function showToast(message, timeout = 4000) {
    try {
      const old = document.getElementById('amane-poster-play-toast');
      if (old) old.remove();
      const toast = document.createElement('div');
      toast.id = 'amane-poster-play-toast';
      toast.textContent = message;
      toast.style.cssText = [
        'position:fixed',
        'left:50%',
        'bottom:26px',
        'transform:translateX(-50%)',
        'z-index:2147483646',
        'max-width:min(680px,calc(100vw - 32px))',
        'padding:10px 16px',
        'border-radius:8px',
        'background:rgba(24,24,24,.95)',
        'color:#fff',
        'font:13px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif',
        'box-shadow:0 8px 28px rgba(0,0,0,.45)',
        'pointer-events:none',
        'white-space:pre-wrap',
      ].join(';');
      document.body.appendChild(toast);
      setTimeout(() => toast.remove(), timeout);
    } catch (_) {}
  }

  function helperRequest(path, payload) {
    return new Promise((resolve, reject) => {
      const token = getHelperToken();
      if (!token) {
        reject(new Error('未配置本地多窗助手令牌'));
        return;
      }
      GM_xmlhttpRequest({
        method: payload === undefined ? 'GET' : 'POST',
        url: HELPER_BASE + path,
        headers: {
          'Content-Type': 'application/json',
          'X-Amane-Helper-Token': token,
        },
        data: payload === undefined ? undefined : JSON.stringify(payload),
        timeout: 6000,
        onload(response) {
          let data = {};
          try { data = JSON.parse(response.responseText || '{}'); } catch (_) {}
          if (response.status >= 200 && response.status < 300) {
            resolve(data);
          } else {
            reject(new Error(data.error || ('多窗助手 HTTP ' + response.status)));
          }
        },
        onerror() {
          reject(new Error('无法连接本地多窗助手'));
        },
        ontimeout() {
          reject(new Error('本地多窗助手响应超时'));
        },
      });
    });
  }

  async function openSystemWindow(stream, startTime) {
    const token = getToken();
    if (!token) throw new Error('没有 Amane 登录令牌');
    const url = new URL(stream.href, AMANE_ORIGIN).href;
    const result = await helperRequest('/play', {
      url,
      headers: { Authorization: 'Bearer ' + token },
      title: stream.name || 'Amane 多窗',
      start: Number.isFinite(startTime) ? Math.max(0, startTime) : 0,
      key: stream.href,
    });
    if (!result || result.ok !== true) {
      throw new Error((result && result.error) || '多窗助手未返回成功');
    }
    return result;
  }

  function metadataIdFromPath() {
    const m = /\/meta\/(\d+)/.exec(location.pathname);
    return m ? Number(m[1]) : null;
  }

  async function api(path) {
    const headers = { Accept: 'application/json' };
    const token = getToken();
    if (token) headers.Authorization = 'Bearer ' + token;
    const response = await fetch(path, { headers, credentials: 'same-origin' });
    if (!response.ok) throw new Error('Amane API ' + response.status + ': ' + path);
    return response.json();
  }

  function sameImage(a, b) {
    try {
      return new URL(a, location.origin).pathname === new URL(b, location.origin).pathname;
    } catch (_) {
      return false;
    }
  }

  async function findPosterImage(metadataId) {
    let posterUrl = '';
    try {
      const data = await api('/api/metadata/' + metadataId);
      const meta = data && (data.metadata || data);
      posterUrl = (meta && meta.poster_urls && meta.poster_urls[0]) || (meta && meta.poster_url) || '';
    } catch (error) {
      log('metadata request failed', error);
    }
    const images = [...document.querySelectorAll('img')].filter((img) => {
      const rect = img.getBoundingClientRect();
      return rect.width >= 80 && rect.height >= 80;
    });
    if (posterUrl) {
      const exact = images.find((img) => sameImage(img.currentSrc || img.src, posterUrl));
      if (exact) return exact;
    }
    images.sort((a, b) => {
      const ar = a.getBoundingClientRect();
      const br = b.getBoundingClientRect();
      return br.width * br.height - ar.width * ar.height;
    });
    return images[0] || null;
  }

  function closeOverlay() {
    document.querySelectorAll('.' + OVERLAY_CLASS).forEach((node) => node.remove());
    document.querySelectorAll('[data-amane-poster-play-hidden]').forEach((img) => {
      img.style.visibility = '';
      img.removeAttribute('data-amane-poster-play-hidden');
    });
  }

  function closeOverlayContext(context) {
    document.querySelectorAll('.' + OVERLAY_CLASS + '[data-amane-overlay-context="' + context + '"]').forEach((node) => node.remove());
  }

  function createPlayIcon(size = 30) {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('width', String(size));
    svg.setAttribute('height', String(size));
    svg.setAttribute('aria-hidden', 'true');
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute('d', 'M8 5v14l11-7z');
    path.setAttribute('fill', 'currentColor');
    svg.appendChild(path);
    return svg;
  }

  function createOverlay(container, poster, stream, sourceName, context = 'detail') {
    closeOverlay();
    const overlay = document.createElement('div');
    overlay.className = OVERLAY_CLASS;
    overlay.dataset.amaneOverlayContext = context;
    overlay.style.cssText = [
      'position:absolute',
      'inset:0',
      'z-index:30',
      'background:#000',
      'display:flex',
      'align-items:center',
      'justify-content:center',
      'overflow:hidden',
    ].join(';');

    const video = document.createElement('video');
    video.src = stream.href;
    video.poster = poster.currentSrc || poster.src;
    video.controls = true;
    video.autoplay = true;
    video.playsInline = true;
    video.disablePictureInPicture = true;
    video.style.cssText = 'width:100%;height:100%;object-fit:contain;background:#000;';
    overlay.appendChild(video);
    overlay.addEventListener('click', (event) => event.stopPropagation());

    const close = document.createElement('button');
    close.type = 'button';
    close.textContent = '×';
    close.title = '关闭';
    close.style.cssText = [
      'position:absolute',
      'top:8px',
      'right:8px',
      'z-index:2',
      'width:32px',
      'height:32px',
      'border-radius:50%',
      'border:0',
      'background:rgba(0,0,0,.55)',
      'color:#fff',
      'font-size:22px',
      'line-height:30px',
      'cursor:pointer',
    ].join(';');
    close.addEventListener('click', (event) => {
      // stopPropagation alone does not cancel the href of the enclosing card link.
      event.preventDefault();
      event.stopPropagation();
      closeOverlay();
    });
    overlay.appendChild(close);

    const multi = document.createElement('button');
    multi.type = 'button';
    multi.textContent = '多窗';
    multi.title = '系统置顶多窗（可同时播放多个）';
    multi.style.cssText = [
      'position:absolute',
      'right:8px',
      'bottom:56px',
      'z-index:2',
      'padding:4px 9px',
      'border-radius:6px',
      'border:1px solid rgba(255,255,255,.35)',
      'background:rgba(0,0,0,.55)',
      'color:#fff',
      'font-size:12px',
      'cursor:pointer',
    ].join(';');
    multi.addEventListener('click', async (event) => {
      // The card overlay is inside the detail-page link; cancel its default action.
      event.preventDefault();
      event.stopPropagation();
      try {
        await openSystemWindow(stream, video.currentTime || 0);
        closeOverlay();
      } catch (error) {
        log('system multi failed', error);
        showToast('无法启动系统多窗：' + String(error.message || error));
      }
    });
    overlay.appendChild(multi);

    video.addEventListener('ended', () => {
      if (overlay.isConnected) closeOverlay();
    });
    container.appendChild(overlay);
    video.play().catch(() => {});
    log('playing', sourceName, stream.name);
  }

  async function resolveStream(metadataId) {
    if (!getToken()) {
      throw new Error('没有拿到 Amane 登录令牌，请先登录 Amane 并刷新页面');
    }
    const sourceData = await api('/api/playback/sources');
    const sources = (sourceData && sourceData.items) || [];
    const source = sources.find((item) => item.source_id === SOURCE_ID) || sources[0];
    if (!source) throw new Error('Amane 中还没有可用的播放源');

    const streamData = await api(
      '/api/playback/' + encodeURIComponent(source.source_id) + '/' + metadataId + '/streams'
    );
    const streams = (streamData && streamData.items) || [];
    const stream = streams.find((item) => item.available && item.href) || streams.find((item) => item.href);
    if (!stream) {
      const detail = streams.find((item) => item.detail)?.detail || 'Jellyfin 中没有可用流';
      throw new Error(detail);
    }
    return { source, stream };
  }

  function setButtonBusy(button, busy) {
    if (!button) return;
    button.disabled = busy;
    button.style.opacity = busy ? '0.45' : '';
  }

  async function playFromPoster(poster, button) {
    const metadataId = metadataIdFromPath();
    if (!metadataId) return;
    setButtonBusy(button, true);
    try {
      const { source, stream } = await resolveStream(metadataId);
      if (getDefaultMulti()) {
        try {
          await openSystemWindow(stream, 0);
          closeOverlay();
          return;
        } catch (error) {
          log('system default multi failed, falling back', error);
          showToast('本地多窗助手不可用，已回退为海报播放');
        }
      }
      const container = poster.parentElement;
      if (!container) throw new Error('找不到海报容器');
      if (getComputedStyle(container).position === 'static') container.style.position = 'relative';
      createOverlay(container, poster, stream, source.name || 'Jellyfin', 'detail');
    } catch (error) {
      log(error);
      button.title = String(error.message || error);
      window.alert(String(error.message || error));
    } finally {
      setButtonBusy(button, false);
    }
  }

  function metadataIdFromHref(href) {
    const m = /\/meta\/(\d+)(?:[\/?#]|$)/.exec(href || '');
    return m ? Number(m[1]) : null;
  }

  async function playCard(metadataId, img, button) {
    setButtonBusy(button, true);
    try {
      const { source, stream } = await resolveStream(metadataId);
      if (getDefaultMulti()) {
        try {
          await openSystemWindow(stream, 0);
          closeOverlay();
          return;
        } catch (error) {
          log('system default multi failed, falling back', error);
          showToast('本地多窗助手不可用，已回退为卡片海报播放');
        }
      }
      const container = img.parentElement;
      if (!container) throw new Error('找不到卡片海报容器');
      if (getComputedStyle(container).position === 'static') container.style.position = 'relative';
      createOverlay(container, img, stream, source.name || 'Jellyfin', 'card');
    } catch (error) {
      log(error);
      window.alert(String(error.message || error));
    } finally {
      setButtonBusy(button, false);
    }
  }

  function ensureCardButtons() {
    if (!/^\/meta\/?$/.test(location.pathname)) return;
    for (const button of document.querySelectorAll('.' + CARD_BUTTON_CLASS)) {
      button.title = getDefaultMulti() ? '播放（直接系统置顶多窗）' : '播放';
    }
    for (const anchor of document.querySelectorAll('a[href]')) {
      const metadataId = metadataIdFromHref(anchor.getAttribute('href'));
      if (!metadataId) continue;
      const img = anchor.querySelector('img');
      if (!img) continue;
      const container = img.parentElement;
      if (!container || container.querySelector('.' + CARD_BUTTON_CLASS)) continue;
      if (getComputedStyle(container).position === 'static') container.style.position = 'relative';
      const button = document.createElement('button');
      button.className = CARD_BUTTON_CLASS;
      button.type = 'button';
      button.title = getDefaultMulti() ? '播放（直接系统置顶多窗）' : '播放';
      button.setAttribute('aria-label', '播放');
      button.style.cssText = [
        'position:absolute',
        'left:50%',
        'top:50%',
        'transform:translate(-50%,-50%)',
        'z-index:4',
        'width:48px',
        'height:48px',
        'border-radius:50%',
        'border:0',
        'background:rgba(0,0,0,.56)',
        'color:#fff',
        'display:flex',
        'align-items:center',
        'justify-content:center',
        'cursor:pointer',
        'opacity:.86',
        'backdrop-filter:blur(2px)',
        'box-shadow:0 2px 10px rgba(0,0,0,.35)',
      ].join(';');
      button.appendChild(createPlayIcon(22));
      button.addEventListener('click', (event) => {
        event.preventDefault();
        event.stopPropagation();
        playCard(metadataId, img, button);
      });
      container.appendChild(button);
    }
  }

  function ensureSettingsPanel() {
    if (!/^\/settings(?:\/|$)/.test(location.pathname)) return;
    if (document.getElementById(SETTINGS_PANEL_ID)) return;
    const main = document.querySelector('main');
    if (!main) return;
    const headings = [...main.querySelectorAll('h2')];
    const heading = headings.find((node) => (node.textContent || '').trim() === '设置') || headings[0];
    if (!heading) return;

    const panel = document.createElement('section');
    panel.id = SETTINGS_PANEL_ID;
    panel.style.cssText = [
      'display:flex',
      'flex-direction:column',
      'gap:6px',
      'padding:16px',
      'border:1px solid var(--mantine-color-default-border)',
      'border-radius:var(--mantine-radius-md)',
      'background:var(--mantine-color-body)',
    ].join(';');

    const title = document.createElement('div');
    title.textContent = '播放设置';
    title.style.cssText = 'font-size:14px;font-weight:600;';

    const row = document.createElement('div');
    row.style.cssText = 'display:flex;align-items:flex-start;justify-content:space-between;gap:20px;';

    const textWrap = document.createElement('div');
    textWrap.style.cssText = 'min-width:0;display:flex;flex-direction:column;gap:4px;';
    const label = document.createElement('div');
    label.textContent = '默认多窗播放';
    label.style.cssText = 'font-size:14px;font-weight:500;';
    const description = document.createElement('div');
    description.textContent = '开启后，片库卡片和详情页海报的播放按钮会直接启动系统置顶多窗（mpv）；关闭时使用页面内播放。多窗可同时多个，且不会因 Edge 刷新或关闭页面而消失。';
    description.style.cssText = 'font-size:12px;line-height:1.55;color:var(--mantine-color-dimmed);';
    textWrap.append(label, description);

    const switchLabel = document.createElement('label');
    switchLabel.title = '默认多窗播放';
    switchLabel.style.cssText = 'position:relative;display:inline-flex;width:44px;height:24px;flex:0 0 auto;cursor:pointer;';
    const input = document.createElement('input');
    input.type = 'checkbox';
    input.setAttribute('role', 'switch');
    input.setAttribute('aria-label', '默认多窗播放');
    input.style.cssText = 'position:absolute;inset:0;margin:0;opacity:0;cursor:pointer;z-index:1;';
    const track = document.createElement('span');
    track.style.cssText = 'position:absolute;inset:0;border-radius:999px;background:var(--mantine-color-gray-6);transition:background .15s;';
    const knob = document.createElement('span');
    knob.style.cssText = 'position:absolute;top:2px;left:2px;width:20px;height:20px;border-radius:50%;background:#fff;box-shadow:0 1px 3px rgba(0,0,0,.35);transition:transform .15s;';
    track.appendChild(knob);
    const applySwitch = () => {
      const on = input.checked;
      track.style.background = on ? 'var(--mantine-color-blue-6)' : 'var(--mantine-color-gray-6)';
      knob.style.transform = on ? 'translateX(20px)' : 'translateX(0)';
      input.setAttribute('aria-checked', on ? 'true' : 'false');
    };
    input.checked = getDefaultMulti();
    input.addEventListener('change', () => {
      GM_setValue(DEFAULT_MULTI_KEY, input.checked);
      applySwitch();
    });
    applySwitch();
    switchLabel.append(input, track);
    row.append(textWrap, switchLabel);

    const status = document.createElement('div');
    status.textContent = '多窗助手：检测中…';
    status.style.cssText = 'font-size:12px;color:var(--mantine-color-dimmed);';
    const helperToken = getHelperToken();
    if (!helperToken) {
      status.textContent = '多窗助手：未配置助手令牌';
      status.style.color = 'var(--mantine-color-red-5)';
    } else {
      helperRequest('/health').then((data) => {
        if (!panel.isConnected) return;
        status.textContent = '多窗助手：运行中' + (data && data.windows ? '（' + data.windows + ' 个窗口）' : '');
        status.style.color = 'var(--mantine-color-teal-5)';
      }).catch(() => {
        if (!panel.isConnected) return;
        status.textContent = '多窗助手：未运行';
        status.style.color = 'var(--mantine-color-red-5)';
      });
    }

    panel.append(title, row, status);
    heading.insertAdjacentElement('afterend', panel);
  }

  function ensureButton(poster) {
    if (!poster) return;
    const parent = poster.parentElement;
    if (!parent) return;
    if (parent.querySelector('#' + BUTTON_ID)) return;
    if (getComputedStyle(parent).position === 'static') parent.style.position = 'relative';

    const button = document.createElement('button');
    button.id = BUTTON_ID;
    button.type = 'button';
    button.title = '播放 Jellyfin';
    button.setAttribute('aria-label', '播放 Jellyfin');
    button.style.cssText = [
      'position:absolute',
      'left:50%',
      'top:50%',
      'transform:translate(-50%,-50%)',
      'z-index:20',
      'width:64px',
      'height:64px',
      'border-radius:50%',
      'border:0',
      'background:rgba(0,0,0,.48)',
      'color:#fff',
      'display:flex',
      'align-items:center',
      'justify-content:center',
      'cursor:pointer',
      'opacity:.88',
      'backdrop-filter:blur(2px)',
      'box-shadow:0 2px 10px rgba(0,0,0,.35)',
    ].join(';');
    button.appendChild(createPlayIcon());
    button.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      playFromPoster(poster, button);
    });
    parent.appendChild(button);
    log('button added');
  }

  function autoLogin() {
    const token = getToken();
    if (!token) return;
    const input = [...document.querySelectorAll('input')].find((field) => {
      const placeholder = field.placeholder || '';
      return field.type === 'password' || /token|令牌/i.test(placeholder);
    });
    if (!input || input.dataset.amaneAutoLogin === token) return;
    input.dataset.amaneAutoLogin = token;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
    if (setter) setter.call(input, token);
    else input.value = token;
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
    const form = input.closest('form');
    const submit = form && form.querySelector('button[type="submit"]');
    if (submit && !submit.disabled) setTimeout(() => submit.click(), 150);
  }

  let scanning = false;
  async function scan() {
    if (scanning) return;
    scanning = true;
    try {
      autoLogin();
      ensureSettingsPanel();
      ensureCardButtons();
      const metadataId = metadataIdFromPath();
      if (!metadataId) {
        closeOverlayContext('detail');
        if (!/^\/meta\/?$/.test(location.pathname)) closeOverlayContext('card');
        document.querySelectorAll('#' + BUTTON_ID).forEach((node) => node.remove());
        return;
      }
      closeOverlayContext('card');
      const poster = await findPosterImage(metadataId);
      ensureButton(poster);
    } catch (error) {
      log('scan failed', error);
    } finally {
      scanning = false;
    }
  }

  let timer = null;
  function schedule() {
    if (timer) return;
    timer = setTimeout(() => {
      timer = null;
      scan();
    }, 250);
  }

  // document-start 时 documentElement 可能还没创建，观察 Document 本身可以避免脚本在此处提前中止。
  new MutationObserver(schedule).observe(document, { childList: true, subtree: true });
  window.addEventListener('popstate', schedule);
  setInterval(schedule, 2000);

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', schedule, { once: true });
  } else {
    schedule();
  }

  GM_registerMenuCommand('关闭全部系统多窗', () => {
    helperRequest('/close_all', {}).then((data) => {
      showToast('已关闭 ' + (data.closed || 0) + ' 个系统多窗');
    }).catch((error) => {
      showToast('关闭系统多窗失败：' + String(error.message || error));
    });
  });
  GM_registerMenuCommand('设置多窗助手令牌', () => {
    const value = window.prompt('粘贴本地多窗助手令牌');
    if (value) {
      GM_setValue(HELPER_TOKEN_KEY, value.trim());
      location.reload();
    }
  });
  GM_registerMenuCommand('设置 Amane 令牌', () => {
    const value = window.prompt('粘贴 Amane API token');
    if (value) {
      GM_setValue(TOKEN_KEY, value.trim());
      location.reload();
    }
  });
  GM_registerMenuCommand('清除 Amane 播放令牌', () => {
    GM_setValue(TOKEN_KEY, '');
    log('token cleared');
  });
})();
