// ==UserScript==
// @name         Jellyfin 多窗播放
// @namespace    privatecinema
// @version      0.1.0
// @description  在 Jellyfin 网页的影片卡片上添加多窗播放按钮，点击后用系统置顶 mpv 多窗播放。
// @match        http://192.168.112.43:18097/*
// @match        http://private-cinema-jellyfin:8096/*
// @run-at       document-start
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_registerMenuCommand
// @grant        GM_xmlhttpRequest
// @connect      127.0.0.1
// ==/UserScript==

(function () {
  'use strict';

  const HELPER_BASE = 'http://127.0.0.1:8766';
  const HELPER_TOKEN_KEY = 'amane_helper_token';
  const API_KEY_FALLBACK = 'jellyfin_api_key';
  const DEFAULT_ORIGIN = 'http://192.168.112.43:18097';
  const BUTTON_CLASS = 'jellyfin-multiwindow-btn';
  const PLAYABLE_TYPES = new Set(['Movie', 'Episode', 'Video', 'MusicVideo', 'Trailer', 'Recording']);

  function log(...args) {
    console.log('[Jellyfin 多窗]', ...args);
  }

  function helperToken() {
    return String(GM_getValue(HELPER_TOKEN_KEY, '') || '');
  }

  function decodeCredentials() {
    try {
      const raw = localStorage.getItem('jellyfin_credentials');
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      return parsed && Array.isArray(parsed.Servers) ? parsed : null;
    } catch (error) {
      log('credentials parse failed', error);
      return null;
    }
  }

  function currentApiClientToken() {
    try {
      if (window.ApiClient && typeof window.ApiClient.accessToken === 'function') {
        return String(window.ApiClient.accessToken() || '');
      }
    } catch (_) {}
    return '';
  }

  function jellyfinAuth() {
    const credentials = decodeCredentials();
    const servers = credentials ? credentials.Servers : [];
    const pageOrigin = String(location.origin || '').replace(/\/+$/, '');
    const server = servers.find((item) => String(item.ManualAddress || '').replace(/\/+$/, '') === pageOrigin)
      || servers.find((item) => String(item.ManualAddress || '').replace(/\/+$/, '') === DEFAULT_ORIGIN)
      || servers[0];
    const accessToken = (server && server.AccessToken) || currentApiClientToken() || String(GM_getValue(API_KEY_FALLBACK, '') || '');
    let origin = (server && server.ManualAddress) || pageOrigin || DEFAULT_ORIGIN;
    origin = String(origin).replace(/\/+$/, '');
    return { token: String(accessToken || ''), origin };
  }

  function showToast(message, timeout = 4000) {
    try {
      const old = document.getElementById('jellyfin-multiwindow-toast');
      if (old) old.remove();
      const toast = document.createElement('div');
      toast.id = 'jellyfin-multiwindow-toast';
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

  function requestHelper(payload) {
    return new Promise((resolve, reject) => {
      const token = helperToken();
      if (!token) {
        reject(new Error('未配置本地多窗助手令牌'));
        return;
      }
      GM_xmlhttpRequest({
        method: 'POST',
        url: HELPER_BASE + '/play',
        headers: {
          'Content-Type': 'application/json',
          'X-Amane-Helper-Token': token,
        },
        data: JSON.stringify(payload),
        timeout: 6000,
        onload(response) {
          let data = {};
          try { data = JSON.parse(response.responseText || '{}'); } catch (_) {}
          if (response.status >= 200 && response.status < 300 && data.ok) {
            resolve(data);
          } else {
            reject(new Error(data.error || ('多窗助手 HTTP ' + response.status)));
          }
        },
        onerror() { reject(new Error('无法连接本地多窗助手')); },
        ontimeout() { reject(new Error('本地多窗助手响应超时')); },
      });
    });
  }

  async function playCard(card, button) {
    const itemId = card.getAttribute('data-id');
    if (!itemId) return;
    const type = card.getAttribute('data-type') || '';
    if (!PLAYABLE_TYPES.has(type)) return;
    const titleEl = card.querySelector('.cardText');
    const title = titleEl ? (titleEl.innerText || '').trim() : '';
    const { token, origin } = jellyfinAuth();
    if (!token) {
      showToast('未获取到 Jellyfin 登录令牌，请先登录 Jellyfin');
      return;
    }
    if (!helperToken()) {
      showToast('未配置本地多窗助手令牌');
      return;
    }
    const streamUrl = origin + '/Videos/' + encodeURIComponent(itemId)
      + '/stream?static=true&MediaSourceId=' + encodeURIComponent(itemId);
    const payload = {
      url: streamUrl,
      headers: { Authorization: 'MediaBrowser Token="' + token + '"' },
      title: 'Jellyfin · ' + title,
      start: 0,
      key: 'jellyfin:' + itemId,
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
    try {
      const result = await requestHelper(payload);
      reset();
      if (result && result.duplicate) showToast('该影片已在多窗中播放');
    } catch (error) {
      reset();
      log('play failed', error);
      showToast('多窗播放失败：' + String(error.message || error));
    }
  }

  function addButton(card) {
    const type = card.getAttribute('data-type') || '';
    const itemId = card.getAttribute('data-id');
    if (!itemId || !PLAYABLE_TYPES.has(type)) return;
    if (card.querySelector('.' + BUTTON_CLASS)) return;
    const cardTexts = card.querySelectorAll('.cardText');
    const target = cardTexts[cardTexts.length - 1] || card.querySelector('.cardText');
    if (!target) return;
    const button = document.createElement('button');
    button.type = 'button';
    button.className = BUTTON_CLASS;
    button.textContent = '▶ 多窗';
    button.title = 'Jellyfin 多窗播放';
    button.setAttribute('aria-label', 'Jellyfin 多窗播放');
    button.style.cssText = [
      'display:inline-block',
      'margin-left:6px',
      'padding:2px 7px',
      'border:0',
      'border-radius:3px',
      'background-color:#2196F3',
      'color:#fff',
      'font-size:11px',
      'font-weight:bold',
      'line-height:1.5',
      'vertical-align:middle',
      'white-space:nowrap',
      'cursor:pointer',
    ].join(';');
    button.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      playCard(card, button);
    });
    target.appendChild(button);
  }

  function scan() {
    if (!document.body) return;
    document.querySelectorAll('.card').forEach((card) => {
      if (card.getAttribute('data-isfolder') === 'true') return;
      addButton(card);
    });
  }

  let scheduled = null;
  function schedule() {
    if (scheduled) return;
    scheduled = setTimeout(() => {
      scheduled = null;
      scan();
    }, 250);
  }

  new MutationObserver(schedule).observe(document, { childList: true, subtree: true });
  window.addEventListener('popstate', schedule);
  window.addEventListener('hashchange', schedule);
  setInterval(schedule, 2000);

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', schedule, { once: true });
  } else {
    schedule();
  }

  GM_registerMenuCommand('设置多窗助手令牌', () => {
    const value = window.prompt('粘贴本地多窗助手令牌');
    if (value) {
      GM_setValue(HELPER_TOKEN_KEY, value.trim());
      location.reload();
    }
  });
})();
