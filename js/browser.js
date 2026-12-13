(() => {
  'use strict';

  const $ = id => document.getElementById(id);

  const proxy = String(window.BSMS_BROWSER_ORIGIN || '').replace(/\/+$/, '');
  const SESSION_URL = proxy + '/v1/browser/session';
  const TICKET_URL = proxy + '/v1/browser/ticket';
  const PAGE_URL = proxy + '/v1/browser/page';
  // New engine: the Scramjet frames under /sj/. Add ?engine=classic to the
  // Browser address to use the older page-by-page engine instead.
  const USE_SCRAMJET = new URLSearchParams(window.location.search).get('engine') !== 'classic';
  // Served by the API, so a framed website shares no origin with this page and
  // cannot read the account data kept here.
  const SCRAMJET_URL = proxy + '/sj/';
  const STORAGE_URL = proxy + '/v1/browser/storage';

  const MAX_TABS = 12;
  const MAX_HISTORY = 200;
  const MAX_BOOKMARKS = 40;
  const LOADING_SAFETY_MS = 30000;

  const shell = $('browserShell');
  const tabList = $('tabList');
  const tabViews = $('tabViews');
  const contentFrame = $('contentFrame');
  const form = $('addressForm');
  const input = $('addressInput');
  const bookmarksBar = $('bookmarksBar');
  const toast = $('toast');
  const frameTemplate = $('frameTemplate');
  const loaderTemplate = $('loaderTemplate');
  const homeTemplate = $('homeTemplate');
  const blockedTemplate = $('blockedTemplate');

  const owner = identifyOwner();
  const KEYS = {
    state: 'bsms_browser_state:' + owner,
    bookmarks: 'bsms_browser_bookmarks:' + owner,
    history: 'bsms_browser_history:' + owner
  };

  let sessionToken = null;
  let sessionPromise = null;
  let tabs = [];
  let activeId = null;
  let tabSeq = 0;
  let bookmarks = readJson(KEYS.bookmarks, []);
  let history = readJson(KEYS.history, []);
  let saveTimer = null;
  let toastTimer = null;
  let storageTimer = null;
  let cssFullscreen = false;
  const tickets = new Map();
  const pendingStorage = new Map();

  /* ---------------------------------------------------------------- */
  /* Account key and storage helpers                                   */
  /* ---------------------------------------------------------------- */

  function identifyOwner() {
    let uid = '';
    try {
      const account = JSON.parse(localStorage.getItem('bsms_auth_session') || 'null');
      if (account && (account.uid || account.userId)) uid = String(account.uid || account.userId);
    } catch {}
    if (!uid) {
      try { uid = String(localStorage.getItem('session_id') || ''); } catch {}
    }
    if (!uid) return 'guest';
    return uid.slice(0, 64);
  }

  function readJson(key, fallback) {
    try {
      const raw = localStorage.getItem(key);
      if (!raw) return fallback;
      const parsed = JSON.parse(raw);
      return parsed === null || parsed === undefined ? fallback : parsed;
    } catch { return fallback; }
  }

  function writeJson(key, value) {
    try { localStorage.setItem(key, JSON.stringify(value)); } catch {}
  }

  /* ---------------------------------------------------------------- */
  /* Small helpers                                                     */
  /* ---------------------------------------------------------------- */

  function notify(message) {
    toast.textContent = message;
    toast.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toast.classList.remove('show'), 3200);
  }

  function showSignin() {
    document.querySelectorAll('.signin-link').forEach(link => { link.hidden = false; });
  }

  function normalizeAddress(value) {
    let address = String(value || '').trim();
    if (!address) throw new Error('Enter a website address.');
    if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(address)) address = 'https://' + address;
    let url;
    try { url = new URL(address); }
    catch { throw new Error('That website address does not look valid.'); }
    if (url.protocol !== 'https:') throw new Error('For security, the Browser only opens HTTPS websites.');
    if (!url.hostname) throw new Error('Enter a valid website address.');
    return url.href;
  }

  function isBsmsWebAddress(address) {
    try {
      const host = new URL(address).hostname.toLowerCase().replace(/\.$/, '');
      return host === 'bsms-web.com' || host.endsWith('.bsms-web.com');
    } catch { return false; }
  }

  function titleFor(address) {
    try {
      const url = new URL(address);
      const host = url.hostname.replace(/^www\./, '');
      if (!host) return 'New tab';
      const path = url.pathname && url.pathname !== '/' ? url.pathname : '';
      return (host + path).slice(0, 70);
    } catch { return 'New tab'; }
  }

  function shortUrl(address) {
    try {
      const url = new URL(address);
      const text = (url.hostname.replace(/^www\./, '') + url.pathname + url.search).replace(/\/$/, '');
      return text.slice(0, 80);
    } catch { return String(address).slice(0, 80); }
  }

  function postJson(url, payload, options = {}) {
    return fetch(url, {
      method: 'POST',
      mode: 'cors',
      keepalive: Boolean(options.keepalive),
      headers: { 'Content-Type': 'text/plain;charset=UTF-8' },
      body: JSON.stringify(payload)
    }).then(response => response.json().catch(() => ({})).then(result => ({ ok: response.ok, status: response.status, result })));
  }

  /* ---------------------------------------------------------------- */
  /* Session and page tickets                                          */
  /* ---------------------------------------------------------------- */

  async function createSession() {
    if (!proxy) throw new Error('The BSMS Web Browser service is not configured.');
    let sessionId = '';
    try { sessionId = localStorage.getItem('session_id') || ''; } catch {}
    let account = null;
    try { account = JSON.parse(localStorage.getItem('bsms_auth_session') || 'null'); } catch {}
    const hasAccount = Boolean(sessionId || (account && account.loggedIn && account.uid));

    // Testing mode: the Browser service can start without a BSMS Web sign-in.
    if (!hasAccount) {
      const probe = await postJson(SESSION_URL, { sessionId: '' }).catch(() => null);
      if (probe && probe.ok && probe.result && probe.result.token && probe.result.open) return probe.result.token;
      throw new Error('Sign in to your BSMS Web account first.');
    }

    // A plain-text body keeps this a simple CORS request, so the browser does
    // not have to send a preflight before the first page can load.
    const answer = await postJson(SESSION_URL, { sessionId });
    if (answer.ok && answer.result && answer.result.token) return answer.result.token;
    throw new Error((answer.result && answer.result.error) || 'Could not start your Browser session.');
  }

  function ensureSession() {
    if (sessionToken) return Promise.resolve(sessionToken);
    if (sessionPromise) return sessionPromise;
    sessionPromise = createSession()
      .then(token => { sessionToken = token; sessionPromise = null; return token; })
      .catch(error => { sessionPromise = null; throw error; });
    return sessionPromise;
  }

  async function getTicket(tab, address) {
    try {
      const origin = new URL(address).origin;
      const key = tab.id + '|' + origin;
      const cached = tickets.get(key);
      if (cached && cached.expires > Date.now() + 5000) return cached.ticket;
      const token = await ensureSession();
      const answer = await postJson(TICKET_URL, { token, url: address });
      if (!answer.ok || !answer.result || !answer.result.ticket) return '';
      const raw = Number(answer.result.expiresIn);
      const lifetime = Number.isFinite(raw) && raw > 0 ? (raw > 100000 ? raw : raw * 1000) : 600000;
      tickets.set(key, { ticket: answer.result.ticket, expires: Date.now() + lifetime });
      return answer.result.ticket;
    } catch { return ''; }
  }

  /* ---------------------------------------------------------------- */
  /* Tabs                                                              */
  /* ---------------------------------------------------------------- */

  function tabById(id) { return tabs.find(tab => tab.id === id) || null; }
  function activeTab() { return tabById(activeId); }

  function createTab(url = '') {
    const tab = {
      id: 't' + (++tabSeq),
      nonce: (window.crypto && crypto.randomUUID) ? crypto.randomUUID() : String(Math.random()).slice(2),
      url: '',
      title: 'New tab',
      history: [],
      index: -1,
      frame: null,
      loaded: false,
      blocked: false
    };

    const view = document.createElement('div');
    view.className = 'tab-view';
    view.dataset.tab = tab.id;

    const home = homeTemplate.content.firstElementChild.cloneNode(true);
    const blocked = blockedTemplate.content.firstElementChild.cloneNode(true);
    blocked.hidden = true;
    const loader = loaderTemplate.content.firstElementChild.cloneNode(true);
    view.append(home, blocked, loader);
    tabViews.append(view);
    tab.view = view;
    tab.home = home;
    tab.blockedView = blocked;
    tab.loader = loader;
    tab.loaderBar = loader.querySelector('.page-loader-bar');
    tab.loading = false;
    tab.progress = 0;

    if (url) {
      tab.url = url;
      tab.title = titleFor(url);
      home.hidden = true;
    }

    tabs.push(tab);
    renderTabBar();
    return tab;
  }

  function frameFor(tab) {
    if (tab.frame) return tab.frame;
    const frame = frameTemplate.content.firstElementChild.cloneNode(true);
    // Every tab has its own frame, so every frame finishes its own loading bar.
    // With the Scramjet engine the frame is a host page that finishes long
    // before the site does, so it reports its own progress instead.
    frame.addEventListener('load', () => {
      if (!USE_SCRAMJET) finishLoading(tab);
    });
    tab.view.append(frame);
    tab.frame = frame;
    return frame;
  }

  /* ---------------------------------------------------------------- */
  /* Page loading indicator                                            */
  /* ---------------------------------------------------------------- */

  // If the site sends nothing more for a moment, the page is as ready as it
  // will get, so the bar finishes. This keeps the bar honest when a site never
  // reports a clean end, for example one that keeps loading ads.
  function armIdle(tab, waitMs) {
    clearTimeout(tab.idleTimer);
    tab.idleTimer = setTimeout(() => { tab.idleTimer = null; finishLoading(tab); }, waitMs || 4000);
  }

  function paintLoader(tab) {
    // The width is a hint, not a byte count. A site does not tell us how much
    // of it is left, so no number is shown next to the bar.
    if (tab.loaderBar) tab.loaderBar.style.width = tab.progress.toFixed(1) + '%';
  }

  function clearLoadingTimers(tab) {
    clearInterval(tab.creepTimer);
    clearTimeout(tab.safetyTimer);
    clearTimeout(tab.fadeTimer);
    tab.creepTimer = null;
    clearTimeout(tab.idleTimer);
    tab.idleTimer = null;
    tab.safetyTimer = null;
    tab.fadeTimer = null;
  }

  function startLoading(tab, soft) {
    if (!tab.loader) return;
    if (tab.loading) { if (soft) armIdle(tab); return; }
    clearLoadingTimers(tab);
    tab.loading = true;
    tab.progress = 8;
    tab.loader.hidden = false;
    tab.loader.classList.remove('is-done');
    tab.loader.classList.add('is-loading');
    paintLoader(tab);
    // A page can take a long time, so the bar walks towards 90% and waits there.
    tab.creepTimer = setInterval(() => {
      tab.progress = Math.min(90, tab.progress + Math.max(0.6, (90 - tab.progress) * 0.06));
      paintLoader(tab);
    }, 220);
    tab.safetyTimer = setTimeout(() => finishLoading(tab), LOADING_SAFETY_MS);
    // Even a site that never reports a clean end stops the bar: the bar is a
    // hint, so it must not hang. A move the site made by itself finishes sooner.
    armIdle(tab, soft ? 1500 : 4000);
  }

  function finishLoading(tab) {
    if (!tab.loader || !tab.loading) return;
    tab.loading = false;
    clearLoadingTimers(tab);
    tab.progress = 100;
    paintLoader(tab);
    tab.loader.classList.add('is-done');
    tab.fadeTimer = setTimeout(() => {
      tab.loader.hidden = true;
      tab.loader.classList.remove('is-loading', 'is-done');
      tab.progress = 0;
      paintLoader(tab);
      tab.fadeTimer = null;
    }, 420);
  }

  function updateTabLabel(tab) {
    if (tab.tabItem) {
      const title = tab.tabItem.querySelector('.tab-title');
      if (title) title.textContent = tab.title;
    }
  }

  function renderTabBar() {
    tabList.replaceChildren();
    for (const tab of tabs) {
      const item = document.createElement('div');
      item.className = 'tab-item';
      item.dataset.tab = tab.id;
      item.setAttribute('role', 'tab');
      item.tabIndex = 0;

      const mark = document.createElement('span');
      mark.className = 'tab-mark';
      mark.setAttribute('aria-hidden', 'true');

      const title = document.createElement('span');
      title.className = 'tab-title';
      title.textContent = tab.title;

      const close = document.createElement('button');
      close.className = 'tab-close';
      close.type = 'button';
      close.setAttribute('aria-label', 'Close tab');
      close.title = 'Close tab';
      close.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18"/></svg>';

      item.append(mark, title, close);
      tab.tabItem = item;
      tabList.append(item);
    }
    syncTabBarState();
  }

  function syncTabBarState() {
    for (const tab of tabs) {
      if (!tab.tabItem) continue;
      const isActive = tab.id === activeId;
      tab.tabItem.classList.toggle('is-active', isActive);
      tab.tabItem.setAttribute('aria-selected', isActive ? 'true' : 'false');
    }
  }

  function activateTab(id) {
    const tab = tabById(id);
    if (!tab) return;
    activeId = id;
    for (const item of tabs) {
      if (item.view) item.view.classList.toggle('is-active', item.id === id);
    }
    syncTabBarState();
    renderAddress(tab.url || '');
    updateChrome();

    if (!tab.url) {
      fillHome(tab);
    } else if (!tab.loaded && !tab.blocked) {
      navigate(tab, tab.url, { record: 'none' }).catch(error => {
        notify(error.message);
        if (/sign in/i.test(error.message)) showSignin();
      });
    }
    scheduleSave();
  }

  function closeTab(tab) {
    const index = tabs.indexOf(tab);
    if (index === -1) return;
    for (const key of Array.from(tickets.keys())) {
      if (key.startsWith(tab.id + '|')) tickets.delete(key);
    }
    clearLoadingTimers(tab);
    if (tab.view) tab.view.remove();
    if (tab.tabItem) tab.tabItem.remove();
    tabs.splice(index, 1);

    if (!tabs.length) {
      const fresh = createTab();
      activateTab(fresh.id);
      return;
    }
    if (activeId === tab.id) {
      activateTab(tabs[Math.min(index, tabs.length - 1)].id);
    }
    syncTabBarState();
    scheduleSave();
  }

  /* ---------------------------------------------------------------- */
  /* Navigation                                                        */
  /* ---------------------------------------------------------------- */

  async function navigate(tab, address, options = {}) {
    const record = options.record || 'push';
    const normalized = normalizeAddress(address);

    if (isBsmsWebAddress(normalized)) {
      showBlocked(tab, normalized, record !== 'none');
      return;
    }

    const frame = frameFor(tab);
    let pageUrl;
    if (USE_SCRAMJET) {
      // The Scramjet engine loads the site on its own address inside the tab,
      // so sites that talk to their own servers work.
      pageUrl = new URL(SCRAMJET_URL, window.location.href);
      pageUrl.searchParams.set('url', normalized);
      // The frame must echo this value back, so only the host page can change
      // the address bar and the loading bar.
      pageUrl.searchParams.set('nonce', tab.nonce);
    } else {
      await ensureSession();
      const ticket = await getTicket(tab, normalized);
      pageUrl = new URL(PAGE_URL);
      pageUrl.searchParams.set('url', normalized);
      if (ticket) pageUrl.searchParams.set('t', ticket);
      else pageUrl.searchParams.set('token', sessionToken || '');
    }
    if (options.bust) pageUrl.searchParams.set('r', String(Date.now()));

    tab.url = normalized;
    tab.title = titleFor(normalized);
    tab.blocked = false;
    tab.loaded = true;
    tab.home.hidden = true;
    tab.blockedView.hidden = true;
    frame.hidden = false;
    startLoading(tab);
    frame.src = pageUrl.href;

    if (record === 'push') {
      tab.history = tab.history.slice(0, tab.index + 1);
      if (tab.history[tab.history.length - 1] !== normalized) tab.history.push(normalized);
      tab.index = tab.history.length - 1;
    } else if (record === 'replace' && tab.index >= 0) {
      tab.history[tab.index] = normalized;
    } else if (tab.index === -1) {
      tab.history = [normalized];
      tab.index = 0;
    }

    updateTabLabel(tab);
    if (tab.id === activeId) {
      renderAddress(normalized);
      updateChrome();
    }
    recordVisit(normalized);
    scheduleSave();
  }

  function showBlocked(tab, address, addToHistory = true) {
    finishLoading(tab);
    tab.url = address;
    tab.title = titleFor(address);
    tab.blocked = true;
    tab.loaded = false;
    if (tab.frame) {
      tab.frame.removeAttribute('src');
      tab.frame.hidden = true;
    }
    tab.home.hidden = true;
    tab.blockedView.hidden = false;
    const line = tab.blockedView.querySelector('.blocked-url');
    if (line) line.textContent = address;

    if (addToHistory) {
      tab.history = tab.history.slice(0, tab.index + 1);
      tab.history.push(address);
      tab.index = tab.history.length - 1;
    } else if (tab.index >= 0) {
      tab.history[tab.index] = address;
    } else {
      tab.history = [address];
      tab.index = 0;
    }

    updateTabLabel(tab);
    if (tab.id === activeId) {
      renderAddress(address);
      updateChrome();
    }
    scheduleSave();
  }

  function updateTabLocation(tab, address, mode) {
    let normalized;
    try { normalized = normalizeAddress(address); } catch { return; }
    if (isBsmsWebAddress(normalized)) {
      showBlocked(tab, normalized, true);
      return;
    }
    if (normalized === tab.url) return;

    tab.url = normalized;
    tab.title = titleFor(normalized);
    tab.loaded = true;
    tab.blocked = false;

    if (mode === 'replace' && tab.index >= 0) {
      tab.history[tab.index] = normalized;
    } else {
      tab.history = tab.history.slice(0, tab.index + 1);
      tab.history.push(normalized);
      tab.index = tab.history.length - 1;
    }

    updateTabLabel(tab);
    if (tab.id === activeId) {
      renderAddress(normalized);
      updateChrome();
    }
    recordVisit(normalized);
    scheduleSave();
  }

  function goBack() {
    const tab = activeTab();
    if (!tab || tab.index <= 0) return;
    tab.index -= 1;
    navigate(tab, tab.history[tab.index], { record: 'none' }).catch(error => notify(error.message));
  }

  function goForward() {
    const tab = activeTab();
    if (!tab || tab.index >= tab.history.length - 1) return;
    tab.index += 1;
    navigate(tab, tab.history[tab.index], { record: 'none' }).catch(error => notify(error.message));
  }

  function reloadTab() {
    const tab = activeTab();
    if (!tab || !tab.url || tab.blocked) return;
    navigate(tab, tab.url, { record: 'none', bust: true }).catch(error => notify(error.message));
  }

  /* ---------------------------------------------------------------- */
  /* Address bar                                                       */
  /* ---------------------------------------------------------------- */

  function caretOffset(element) {
    const selection = window.getSelection();
    if (!selection || !selection.rangeCount || !element.contains(selection.anchorNode)) return element.textContent.length;
    const range = selection.getRangeAt(0).cloneRange();
    range.selectNodeContents(element);
    range.setEnd(selection.anchorNode, selection.anchorOffset);
    return range.toString().length;
  }

  function setCaretOffset(element, offset) {
    const selection = window.getSelection();
    if (!selection) return;
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    let node;
    let remaining = offset;
    while ((node = walker.nextNode())) {
      if (remaining <= node.textContent.length) {
        const range = document.createRange();
        range.setStart(node, remaining);
        range.collapse(true);
        selection.removeAllRanges();
        selection.addRange(range);
        return;
      }
      remaining -= node.textContent.length;
    }
    const range = document.createRange();
    range.selectNodeContents(element);
    range.collapse(false);
    selection.removeAllRanges();
    selection.addRange(range);
  }

  function addressParts(value) {
    const text = String(value || '').replace(/[\r\n]/g, '');
    const match = text.match(/^((?:https?:\/\/)?[^/?#]+)(\/)?(.*)$/i);
    if (!match) return { origin: text, path: '' };
    return { origin: match[1] + (match[2] || ''), path: match[3] || '' };
  }

  function renderAddress(value, keepCaret = false) {
    const oldCaret = keepCaret ? caretOffset(input) : null;
    const text = String(value || '').replace(/[\r\n]/g, '');
    const parts = addressParts(text);
    input.replaceChildren();
    if (parts.origin) {
      const origin = document.createElement('span');
      origin.className = 'address-origin';
      origin.textContent = parts.origin;
      input.append(origin);
    }
    if (parts.path) {
      const path = document.createElement('span');
      path.className = 'address-path';
      path.textContent = parts.path;
      input.append(path);
    }
    if (keepCaret) setCaretOffset(input, Math.min(oldCaret, input.textContent.length));
    else input.scrollLeft = 0;
    input.scrollTop = 0;
  }

  function focusAddress() {
    input.focus();
    const range = document.createRange();
    range.selectNodeContents(input);
    const selection = window.getSelection();
    if (selection) {
      selection.removeAllRanges();
      selection.addRange(range);
    }
  }

  function updateChrome() {
    const tab = activeTab();
    const canBack = Boolean(tab && tab.index > 0);
    const canForward = Boolean(tab && tab.index < tab.history.length - 1);
    $('backButton').disabled = !canBack;
    $('forwardButton').disabled = !canForward;
    $('reloadButton').disabled = Boolean(tab && tab.blocked);
    updateBookmarkButton();
  }

  /* ---------------------------------------------------------------- */
  /* History and bookmarks                                             */
  /* ---------------------------------------------------------------- */

  function recordVisit(url) {
    if (!url || isBsmsWebAddress(url)) return;
    history = history.filter(item => item && item.url !== url);
    history.unshift({ url, title: titleFor(url), at: Date.now() });
    if (history.length > MAX_HISTORY) history = history.slice(0, MAX_HISTORY);
    writeJson(KEYS.history, history);
    const tab = activeTab();
    if (tab && !tab.url) fillHome(tab);
  }

  function fillHome(tab) {
    if (!tab || !tab.home) return;
    const list = tab.home.querySelector('.history-list');
    const empty = tab.home.querySelector('.history-empty');
    if (!list || !empty) return;
    list.replaceChildren();
    const items = history.slice(0, 12);
    empty.hidden = items.length > 0;
    for (const entry of items) {
      const row = document.createElement('li');
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'history-item';
      button.dataset.url = entry.url;
      const name = document.createElement('span');
      name.className = 'history-title';
      name.textContent = entry.title || titleFor(entry.url);
      const where = document.createElement('span');
      where.className = 'history-url';
      where.textContent = shortUrl(entry.url);
      button.append(name, where);
      row.append(button);
      list.append(row);
    }
  }

  function clearHistory() {
    history = [];
    writeJson(KEYS.history, history);
    for (const tab of tabs) fillHome(tab);
    notify('History cleared.');
  }

  function updateBookmarkButton() {
    const button = $('bookmarkButton');
    if (!button) return;
    const tab = activeTab();
    const saved = Boolean(tab && tab.url && bookmarks.some(item => item.url === tab.url));
    button.classList.toggle('is-on', saved);
    button.setAttribute('aria-pressed', saved ? 'true' : 'false');
    button.setAttribute('aria-label', saved ? 'Remove bookmark' : 'Bookmark this page');
    button.title = saved ? 'Remove bookmark' : 'Bookmark this page';
  }

  function renderBookmarks() {
    bookmarksBar.replaceChildren();
    bookmarksBar.hidden = bookmarks.length === 0;
    for (const bookmark of bookmarks) {
      const chip = document.createElement('div');
      chip.className = 'bookmark';
      const open = document.createElement('button');
      open.type = 'button';
      open.className = 'bookmark-open';
      open.dataset.url = bookmark.url;
      open.title = bookmark.url;
      open.textContent = bookmark.title || titleFor(bookmark.url);
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'bookmark-remove';
      remove.dataset.removeBookmark = bookmark.url;
      remove.setAttribute('aria-label', 'Remove bookmark');
      remove.title = 'Remove bookmark';
      remove.innerHTML = '&times;';
      chip.append(open, remove);
      bookmarksBar.append(chip);
    }
  }

  function toggleBookmark() {
    const tab = activeTab();
    if (!tab || !tab.url) {
      notify('Open a website before saving a bookmark.');
      return;
    }
    const existing = bookmarks.findIndex(item => item.url === tab.url);
    if (existing >= 0) {
      bookmarks.splice(existing, 1);
    } else {
      bookmarks.unshift({ url: tab.url, title: titleFor(tab.url) });
      if (bookmarks.length > MAX_BOOKMARKS) bookmarks = bookmarks.slice(0, MAX_BOOKMARKS);
    }
    writeJson(KEYS.bookmarks, bookmarks);
    renderBookmarks();
    updateBookmarkButton();
    notify(existing >= 0 ? 'Bookmark removed.' : 'Bookmark saved.');
  }

  /* ---------------------------------------------------------------- */
  /* Saved tabs                                                        */
  /* ---------------------------------------------------------------- */

  function scheduleSave() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(saveState, 400);
  }

  function saveState() {
    const open = tabs.filter(tab => tab.url);
    const tidy = open.slice(0, MAX_TABS);
    const active = tidy.findIndex(tab => tab.id === activeId);
    writeJson(KEYS.state, {
      tabs: tidy.map(tab => ({ url: tab.url })),
      active: active < 0 ? 0 : active,
      savedAt: Date.now()
    });
  }

  function restoreState() {
    const saved = readJson(KEYS.state, null);
    const urls = saved && Array.isArray(saved.tabs)
      ? saved.tabs.map(item => item && item.url).filter(url => typeof url === 'string' && url)
      : [];

    if (!urls.length) {
      activateTab(createTab().id);
      return;
    }

    const created = urls.slice(0, MAX_TABS).map(url => createTab(url));
    const wanted = Math.min(Math.max(Number(saved.active) || 0, 0), created.length - 1);
    activateTab(created[wanted].id);
  }

  /* ---------------------------------------------------------------- */
  /* Site storage relay                                                */
  /* ---------------------------------------------------------------- */

  function queueStorage(data) {
    const origin = String(data.origin || '');
    const area = data.area === 'sessionStorage' ? 'sessionStorage' : 'localStorage';
    if (!origin || !/^https:\/\//i.test(origin) || !Array.isArray(data.ops)) return;

    const key = origin + '|' + area;
    const entry = pendingStorage.get(key) || { origin, area, ops: [] };
    for (const op of data.ops.slice(0, 200)) {
      if (!op || typeof op.kind !== 'string') continue;
      if (op.kind === 'set' && typeof op.key === 'string') entry.ops.push({ kind: 'set', key: op.key.slice(0, 256), value: String(op.value ?? '').slice(0, 100000) });
      else if (op.kind === 'remove' && typeof op.key === 'string') entry.ops.push({ kind: 'remove', key: op.key.slice(0, 256) });
      else if (op.kind === 'clear') entry.ops.push({ kind: 'clear' });
    }
    if (entry.ops.length > 800) entry.ops = entry.ops.slice(-800);
    pendingStorage.set(key, entry);

    if (!storageTimer) storageTimer = setTimeout(flushStorage, 250);
  }

  function compactOps(ops) {
    const map = new Map();
    let cleared = false;
    for (const op of ops) {
      if (op.kind === 'clear') { map.clear(); cleared = true; }
      else if (op.kind === 'set') map.set(op.key, op);
      else if (op.kind === 'remove') map.set(op.key, op);
    }
    return cleared ? [{ kind: 'clear' }, ...map.values()] : Array.from(map.values());
  }

  function flushStorage() {
    storageTimer = null;
    const batch = Array.from(pendingStorage.values());
    pendingStorage.clear();
    if (!batch.length) return;

    if (!sessionToken) {
      for (const entry of batch) {
        const key = entry.origin + '|' + entry.area;
        const existing = pendingStorage.get(key);
        if (existing) existing.ops = entry.ops.concat(existing.ops);
        else pendingStorage.set(key, entry);
      }
      storageTimer = setTimeout(flushStorage, 800);
      return;
    }

    for (const entry of batch) {
      const ops = compactOps(entry.ops);
      if (!ops.length) continue;
      postJson(STORAGE_URL, { token: sessionToken, origin: entry.origin, area: entry.area, ops }, { keepalive: true })
        .catch(() => {});
    }
  }

  /* ---------------------------------------------------------------- */
  /* Events                                                            */
  /* ---------------------------------------------------------------- */

  input.addEventListener('input', () => {
    const value = input.textContent.replace(/[\r\n]/g, '');
    renderAddress(value, true);
  });

  input.addEventListener('keydown', event => {
    if (event.key === 'Enter') {
      event.preventDefault();
      form.requestSubmit();
    }
  });

  form.addEventListener('submit', event => {
    event.preventDefault();
    let address;
    try { address = normalizeAddress(input.textContent); }
    catch (error) { notify(error.message); return; }

    const tab = activeTab() || createTab();
    navigate(tab, address).catch(error => {
      notify(error.message);
      if (/sign in/i.test(error.message)) showSignin();
    });
  });

  $('bookmarkButton').addEventListener('click', toggleBookmark);

  $('backButton').addEventListener('click', goBack);
  $('forwardButton').addEventListener('click', goForward);
  $('reloadButton').addEventListener('click', reloadTab);
  $('newTabButton').addEventListener('click', () => {
    activateTab(createTab().id);
    focusAddress();
  });

  tabList.addEventListener('click', event => {
    const item = event.target.closest('.tab-item');
    if (!item) return;
    const tab = tabById(item.dataset.tab);
    if (!tab) return;
    if (event.target.closest('.tab-close')) {
      event.stopPropagation();
      closeTab(tab);
      return;
    }
    if (tab.id !== activeId) activateTab(tab.id);
  });

  tabList.addEventListener('keydown', event => {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    const item = event.target.closest('.tab-item');
    if (!item) return;
    event.preventDefault();
    if (item.dataset.tab !== activeId) activateTab(item.dataset.tab);
  });

  tabViews.addEventListener('click', event => {
    const shortcut = event.target.closest('[data-url]');
    if (shortcut) {
      const tab = activeTab();
      if (!tab) return;
      navigate(tab, shortcut.dataset.url).catch(error => {
        notify(error.message);
        if (/sign in/i.test(error.message)) showSignin();
      });
      return;
    }
    if (event.target.closest('[data-clear-history]')) clearHistory();
  });

  bookmarksBar.addEventListener('click', event => {
    const remove = event.target.closest('[data-remove-bookmark]');
    if (remove) {
      const url = remove.dataset.removeBookmark;
      bookmarks = bookmarks.filter(item => item.url !== url);
      writeJson(KEYS.bookmarks, bookmarks);
      renderBookmarks();
      updateBookmarkButton();
      return;
    }
    const open = event.target.closest('[data-url]');
    if (!open) return;
    const tab = activeTab() || createTab();
    navigate(tab, open.dataset.url).catch(error => {
      notify(error.message);
      if (/sign in/i.test(error.message)) showSignin();
    });
  });

  const appOrigin = (() => { try { return new URL(proxy).origin; } catch { return ''; } })();
  window.addEventListener('message', event => {
    // Messages come from a tab frame. With the Scramjet engine the frame is a
    // page from this site, so both origins are allowed.
    const ownOrigin = window.location.origin;
    if (appOrigin && event.origin !== appOrigin && event.origin !== ownOrigin) return;
    // Both the Browser page and every proxied page come from the proxy origin,
    // so a message origin cannot tell them apart. Check the sending frame instead.
    // The page frame is sandboxed with allow-same-origin, so its scripts fail
    // instead of reaching the Browser page document.
    const tab = tabs.find(item => item.frame && item.frame.contentWindow === event.source);
    if (!tab || !event.data || typeof event.data !== 'object') return;
    const data = event.data;

    if (data.type === 'bsms-browser-storage') {
      queueStorage(data);
      return;
    }
    if (data.type === 'bsms-browser-blocked' && typeof data.url === 'string') {
      try { showBlocked(tab, normalizeAddress(data.url), true); } catch {}
      return;
    }
    if (data.nonce && data.nonce !== tab.nonce) return;
    if (data.type === 'bsms-browser-progress') {
      if (data.state === 'start') startLoading(tab);
      // A move the site made by itself only matters when nothing is loading
      // yet: a real load owns the bar until it ends.
      else if (data.state === 'navigate' && !tab.loading) startLoading(tab, true);
      else if (data.state === 'done') finishLoading(tab);
      return;
    }
    if (data.type !== 'bsms-browser-location' || typeof data.url !== 'string') return;
    // A site that moves to another page inside itself, such as YouTube opening
    // /shorts, starts the loading bar again.
    updateTabLocation(tab, data.url, data.mode);
  });

  /* ---------------------------------------------------------------- */
  /* Full screen                                                       */
  /* ---------------------------------------------------------------- */

  function leaveCssFullscreen() {
    if (!cssFullscreen) return;
    cssFullscreen = false;
    shell.classList.remove('reader-fullscreen');
    $('exitFullscreenButton').hidden = true;
    $('fullscreenButton').setAttribute('aria-label', 'Full screen website');
    $('fullscreenButton').title = 'Full screen';
  }

  async function enterFullscreen() {
    const tab = activeTab();
    if (!tab || !tab.url || tab.blocked) {
      notify('Open a website before using full screen.');
      return;
    }
    try {
      if (contentFrame.requestFullscreen) {
        await contentFrame.requestFullscreen();
        return;
      }
    } catch {}
    cssFullscreen = true;
    shell.classList.add('reader-fullscreen');
    $('exitFullscreenButton').hidden = false;
    $('fullscreenButton').setAttribute('aria-label', 'Exit full screen');
    $('fullscreenButton').title = 'Exit full screen';
  }

  $('fullscreenButton').addEventListener('click', () => {
    if (cssFullscreen) { leaveCssFullscreen(); return; }
    if (document.fullscreenElement) { document.exitFullscreen?.(); return; }
    enterFullscreen();
  });
  $('exitFullscreenButton').addEventListener('click', leaveCssFullscreen);
  document.addEventListener('fullscreenchange', () => {
    if (!document.fullscreenElement) {
      leaveCssFullscreen();
      $('fullscreenButton').setAttribute('aria-label', 'Full screen website');
      $('fullscreenButton').title = 'Full screen';
    }
  });

  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && cssFullscreen) leaveCssFullscreen();
    if (!(event.metaKey || event.ctrlKey) || event.altKey) return;
    const key = event.key.toLowerCase();
    if (key === 't') { event.preventDefault(); activateTab(createTab().id); focusAddress(); }
    else if (key === 'w') {
      const tab = activeTab();
      if (tab) { event.preventDefault(); closeTab(tab); }
    } else if (key === 'l') { event.preventDefault(); focusAddress(); }
    else if (key === 'r') { event.preventDefault(); reloadTab(); }
  });

  /* ---------------------------------------------------------------- */
  /* Modals                                                            */
  /* ---------------------------------------------------------------- */

  const betaGotItButton = $('betaGotItButton');
  betaGotItButton.addEventListener('click', () => {
    if (betaGotItButton.disabled) return;
    $('betaNotice').hidden = true;
  });
  window.setTimeout(() => { betaGotItButton.disabled = false; }, 5000);

  const infoModal = $('infoModal');
  function closeInfoModal() { infoModal.hidden = true; }
  $('infoButton').addEventListener('click', () => { infoModal.hidden = false; });
  $('closeInfoButton').addEventListener('click', closeInfoModal);
  $('closeInfoDoneButton').addEventListener('click', closeInfoModal);
  infoModal.addEventListener('click', event => {
    if (event.target === infoModal) closeInfoModal();
  });

  window.addEventListener('pagehide', () => {
    clearTimeout(saveTimer);
    saveState();
    flushStorage();
  });

  /* ---------------------------------------------------------------- */
  /* Start                                                             */
  /* ---------------------------------------------------------------- */

  renderBookmarks();
  restoreState();
  focusAddress();

  ensureSession()
    .then(() => {})
    .catch(error => {
      notify(error.message);
      if (/sign in/i.test(error.message)) showSignin();
    });
})();
