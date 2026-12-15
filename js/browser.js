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
  const USAGE_URL = proxy + '/v1/browser/usage';
  const STREAM_TICKET_URL = proxy + '/v1/browser/stream-ticket';
  // The data limit, in bytes. 0 means the server did not say.
  let dailyLimitBytes = 0;
  // How often the Usage button asks the server for the latest count.
  const USAGE_REFRESH_MS = 60 * 1000;

  const MAX_TABS = 12;
  const MAX_HISTORY = 200;
  const MAX_BOOKMARKS = 40;
  // Pages that start on the new tab page and the bookmark bar. The user can
  // remove them like any saved page. The icons are loaded directly, so they
  // must be working image URLs (chatgpt.com/favicon.ico is a 404).
  const DEFAULT_BOOKMARKS = [
    { url: 'https://www.apple.com/', title: 'Apple', icon: 'https://www.apple.com/favicon.ico' },
    { url: 'https://chatgpt.com/', title: 'ChatGPT', icon: 'https://chatgpt.com/cdn/assets/startup-v2/optimized/assets/favicon-48x48.7d42b2e65f.png' },
    { url: 'https://www.youtube.com/', title: 'YouTube', icon: 'https://www.youtube.com/s/desktop/b7a00249/img/favicon_32x32.png' }
  ];
  const LOADING_SAFETY_MS = 30000;

  // The Browser's own pages. The address bar shows them as bsmsweb://<name>.
  const INTERNAL_PREFIX = 'bsmsweb://';
  const INTERNAL_PAGES = {
    newtab: { title: 'New tab', template: 'homeTemplate' },
    settings: { title: 'Settings', template: 'settingsTemplate' },
    usage: { title: 'Usage', template: 'usageTemplate' },
    history: { title: 'History', template: 'historyTemplate' },
    info: { title: 'About', template: 'infoTemplate' }
  };

  // The search engines the user can pick in Settings. The typed words take the
  // place of %s.
  const SEARCH_ENGINES = [
    { id: 'google', name: 'Google', search: 'https://www.google.com/search?q=%s', icon: 'https://www.google.com/favicon.ico', color: '#4285f4' },
    { id: 'bing', name: 'Bing', search: 'https://www.bing.com/search?q=%s', icon: 'https://www.bing.com/favicon.ico', color: '#00809d' },
    { id: 'duckduckgo', name: 'DuckDuckGo', search: 'https://duckduckgo.com/?q=%s', icon: 'https://duckduckgo.com/favicon.ico', color: '#de5833' },
    { id: 'brave', name: 'Brave Search', search: 'https://search.brave.com/search?q=%s', icon: 'https://brave.com/favicon.ico', color: '#fb542b' },
    { id: 'ecosia', name: 'Ecosia', search: 'https://www.ecosia.org/search?q=%s', icon: 'https://www.ecosia.org/favicon.ico', color: '#2f9e44' },
    { id: 'startpage', name: 'Startpage', search: 'https://www.startpage.com/sp/search?query=%s', icon: 'https://www.startpage.com/favicon.ico', color: '#6573ff' },
    { id: 'yahoo', name: 'Yahoo', search: 'https://search.yahoo.com/search?p=%s', icon: 'https://www.yahoo.com/favicon.ico', color: '#6001d2' }
  ];

  const shell = $('browserShell');
  const tabList = $('tabList');
  const tabViews = $('tabViews');
  const contentFrame = $('contentFrame');
  const form = $('addressForm');
  const input = $('addressInput');
  const bookmarksBar = $('bookmarksBar');
  const toast = $('toast');
  const frameTemplate = $('frameTemplate');
  // One loading bar for the whole window, above the page frame. Each tab keeps
  // its own progress, and the bar shows the tab the user is looking at.
  const pageLoader = $('pageLoader');
  const pageLoaderBar = pageLoader ? pageLoader.querySelector('.page-loader-bar') : null;
  const homeTemplate = $('homeTemplate');
  const blockedTemplate = $('blockedTemplate');

  const owner = identifyOwner();
  const KEYS = {
    state: 'bsms_browser_state:' + owner,
    bookmarks: 'bsms_browser_bookmarks:' + owner,
    seeded: 'bsms_browser_bookmarks_seeded:' + owner,
    history: 'bsms_browser_history:' + owner,
    settings: 'bsms_browser_settings:' + owner
  };

  let sessionToken = null;
  let sessionPromise = null;
  let streamTicket = '';
  let tabs = [];
  let activeId = null;
  let tabSeq = 0;
  let bookmarks = loadBookmarks();
  let history = readJson(KEYS.history, []);
  // DuckDuckGo is the first pick: it has no robot check, so a typed search
  // opens on the first try. The user can pick Google in Settings.
  let settings = Object.assign({ bookmarksBar: true, searchEngine: 'duckduckgo' }, readJson(KEYS.settings, {}));
  let saveTimer = null;
  let toastTimer = null;
  let storageTimer = null;
  let cssFullscreen = false;
  let usage = null;
  let usageTimer = null;
  let usageBusy = false;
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

  // A user who has never saved a page gets the default list once. A flag marks
  // that the list was given, so a user who later removes every page keeps an
  // empty list. A user who already saved a page keeps only their own pages.
  function loadBookmarks() {
    let saved = [];
    let seeded = false;
    try {
      const raw = localStorage.getItem(KEYS.bookmarks);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) saved = parsed;
      }
      seeded = localStorage.getItem(KEYS.seeded) === '1';
    } catch {}
    if (seeded || saved.length > 0) return saved;
    const defaults = DEFAULT_BOOKMARKS.map(item => Object.assign({ at: 0 }, item));
    writeJson(KEYS.bookmarks, defaults);
    try { localStorage.setItem(KEYS.seeded, '1'); } catch {}
    return defaults;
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

  function isInternal(address) {
    return String(address || '').toLowerCase().startsWith(INTERNAL_PREFIX);
  }

  function internalKey(address) {
    if (!isInternal(address)) return '';
    const name = String(address).slice(INTERNAL_PREFIX.length).replace(/\/+$/, '').toLowerCase();
    return Object.prototype.hasOwnProperty.call(INTERNAL_PAGES, name) ? name : '';
  }

  function engineById(id) {
    return SEARCH_ENGINES.find(engine => engine.id === id) || SEARCH_ENGINES[0];
  }

  function currentEngine() {
    return engineById(settings.searchEngine);
  }

  function searchUrl(words) {
    return currentEngine().search.replace('%s', encodeURIComponent(words));
  }

  // Typed words are a website address only when they look like one. Anything
  // else, such as a question, becomes a search.
  function looksLikeAddress(text) {
    const value = String(text || '').trim();
    if (!value || /\s/.test(value)) return false;
    if (/^https?:\/\//i.test(value)) return true;
    if (/^localhost(:\d+)?(\/|$)/i.test(value)) return true;
    if (/^\d{1,3}(\.\d{1,3}){3}(:\d+)?(\/|$)/.test(value)) return true;
    const host = value.split(/[/?#]/)[0];
    if (!/^[a-z0-9-]+(\.[a-z0-9-]+)+(:\d+)?$/i.test(host)) return false;
    const last = host.split(':')[0].split('.').pop().toLowerCase();
    return /^[a-z]{2,24}$/.test(last);
  }

  // Turns what the user typed into a Browser page, a website or a search.
  function parseInput(value) {
    const text = String(value || '').trim();
    if (!text) throw new Error('Type a website address or a search.');
    const page = internalKey(text);
    if (page) return { kind: 'internal', url: INTERNAL_PREFIX + page };
    if (looksLikeAddress(text)) return { kind: 'url', url: normalizeAddress(text) };
    return { kind: 'search', url: searchUrl(text) };
  }

  function titleFor(address) {
    const page = internalKey(address);
    if (page) return INTERNAL_PAGES[page].title;
    try {
      const url = new URL(address);
      const host = url.hostname.replace(/^www\./, '');
      if (!host) return 'New tab';
      const path = url.pathname && url.pathname !== '/' ? url.pathname : '';
      return (host + path).slice(0, 70);
    } catch { return 'New tab'; }
  }

  // An icon comes back through the API, so a website never hears from this page
  // directly. The bytes count towards the daily data, like any page file.
  function iconUrlFor(address) {
    if (!proxy || !address) return '';
    let href = proxy + '/v1/browser/page?url=' + encodeURIComponent(address);
    if (sessionToken) href += '&token=' + encodeURIComponent(sessionToken);
    return href;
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
    // A lost connection is common on a slow link, so try one more time.
    sessionPromise = createSession()
      .catch(error => {
        if (/sign in/i.test(error.message)) throw error;
        return new Promise(resolve => setTimeout(resolve, 800)).then(createSession);
      })
      .then(token => { sessionToken = token; sessionPromise = null; return token; })
      .catch(error => { sessionPromise = null; throw error; });
    return sessionPromise;
  }

  // The API can forget a session, for example after it restarts. One new
  // session then loads the page, instead of a 401 for every request.
  function dropSession() {
    sessionToken = '';
    sessionPromise = null;
    streamTicket = '';
    tickets.clear();
  }

  async function getTicket(tab, address) {
    try {
      const origin = new URL(address).origin;
      const key = tab.id + '|' + origin;
      const cached = tickets.get(key);
      if (cached && cached.expires > Date.now() + 5000) return cached.ticket;
      const token = await ensureSession();
      let answer = await postJson(TICKET_URL, { token, url: address });
      if (answer.status === 401) {
        dropSession();
        answer = await postJson(TICKET_URL, { token: await ensureSession(), url: address });
      }
      if (!answer.ok || !answer.result || !answer.result.ticket) return '';
      const raw = Number(answer.result.expiresIn);
      const lifetime = Number.isFinite(raw) && raw > 0 ? (raw > 100000 ? raw : raw * 1000) : 600000;
      tickets.set(key, { ticket: answer.result.ticket, expires: Date.now() + lifetime });
      return answer.result.ticket;
    } catch { return ''; }
  }

  // The frame address for the connection server carries a ticket that names the
  // account. The server counts the bytes it sends over that connection.
  async function getStreamTicket() {
    if (streamTicket) return streamTicket;
    try {
      const token = await ensureSession();
      const answer = await postJson(STREAM_TICKET_URL, { token });
      if (answer.ok && answer.result && answer.result.ticket) {
        streamTicket = answer.result.ticket;
        if (answer.result.usage) { usage = answer.result.usage; paintUsage(); }
      }
    } catch {}
    return streamTicket;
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
      icon: '',
      history: [],
      index: -1,
      frame: null,
      pages: {},
      loaded: false,
      blocked: false
    };

    const view = document.createElement('div');
    view.className = 'tab-view';
    view.dataset.tab = tab.id;

    const home = homeTemplate.content.firstElementChild.cloneNode(true);
    const blocked = blockedTemplate.content.firstElementChild.cloneNode(true);
    blocked.hidden = true;
    view.append(home, blocked);
    tabViews.append(view);
    tab.view = view;
    tab.home = home;
    tab.blockedView = blocked;
    wirePage(tab, 'newtab', home);
    tab.loader = pageLoader;
    tab.loaderBar = pageLoaderBar;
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
  /* Browser pages (bsmsweb://)                                        */
  /* ---------------------------------------------------------------- */

  // A Browser page is built the first time a tab shows it, so a tab that never
  // opens Settings does not carry its markup.
  function pageView(tab, key) {
    if (key === 'newtab') return tab.home;
    if (tab.pages[key]) return tab.pages[key];
    const template = $(INTERNAL_PAGES[key].template);
    if (!template) return null;
    const view = template.content.firstElementChild.cloneNode(true);
    view.hidden = true;
    tab.view.append(view);
    tab.pages[key] = view;
    wirePage(tab, key, view);
    return view;
  }

  function hideTabViews(tab) {
    if (tab.home) tab.home.hidden = true;
    if (tab.blockedView) tab.blockedView.hidden = true;
    if (tab.limitView) tab.limitView.hidden = true;
    for (const key of Object.keys(tab.pages)) tab.pages[key].hidden = true;
  }

  function showInternal(tab, address, record = true) {
    const key = internalKey(address);
    if (!key) return;
    const view = pageView(tab, key);
    if (!view) return;

    finishLoading(tab);
    if (tab.frame) { tab.frame.removeAttribute('src'); tab.frame.hidden = true; }
    hideTabViews(tab);
    view.hidden = false;

    tab.url = INTERNAL_PREFIX + key;
    tab.title = INTERNAL_PAGES[key].title;
    tab.icon = '';
    tab.blocked = false;
    tab.loaded = true;

    if (key === 'newtab') { fillHome(tab); paintHomeEngines(); }
    else if (key === 'history') renderHistory();
    else if (key === 'usage') { paintUsage(); watchUsage(); refreshUsage(); }
    else if (key === 'settings') { renderEngines(); applySettings(); }

    if (record) {
      tab.history = tab.history.slice(0, tab.index + 1);
      if (tab.history[tab.history.length - 1] !== tab.url) tab.history.push(tab.url);
      tab.index = tab.history.length - 1;
    } else if (tab.index === -1) {
      tab.history = [tab.url];
      tab.index = 0;
    }

    updateTabLabel(tab);
    if (tab.id === activeId) {
      renderAddress(tab.url);
      updateChrome();
    }
    scheduleSave();
  }

  // The header buttons open a Browser page. A website stays open in its tab, so
  // the page does not have to load again.
  function openInternal(key) {
    const tab = activeTab();
    if (tab && (isInternal(tab.url) || !tab.url)) {
      showInternal(tab, INTERNAL_PREFIX + key, true);
      return;
    }
    const fresh = createTab();
    activateTab(fresh.id);
    showInternal(fresh, INTERNAL_PREFIX + key, true);
  }

  function runSearch(tab, words) {
    const text = String(words || '').trim();
    if (!text) return;
    const target = tab || activeTab() || createTab();
    navigate(target, text).catch(error => notify(error.message));
  }

  function setSearchEngine(id) {
    const engine = engineById(id);
    settings.searchEngine = engine.id;
    writeJson(KEYS.settings, settings);
    renderEngines();
    paintHomeEngines();
    notify('Search engine set to ' + engine.name + '.');
  }

  // Every Settings page lists the engines with their name and icon.
  function renderEngines() {
    const chosen = currentEngine();
    for (const list of document.querySelectorAll('[data-setting="engines"]')) {
      list.replaceChildren();
      for (const item of SEARCH_ENGINES) {
        const option = document.createElement('button');
        option.type = 'button';
        option.className = 'engine-option';
        option.dataset.engine = item.id;
        option.setAttribute('role', 'radio');
        option.setAttribute('aria-checked', item.id === chosen.id ? 'true' : 'false');
        option.classList.toggle('is-on', item.id === chosen.id);

        const mark = document.createElement('span');
        mark.className = 'engine-mark';
        mark.style.setProperty('--engine-color', item.color);
        mark.textContent = item.name.charAt(0);
        const img = document.createElement('img');
        img.alt = '';
        img.src = iconUrlFor(item.icon);
        img.addEventListener('error', () => img.remove(), { once: true });
        mark.append(img);

        const name = document.createElement('span');
        name.className = 'engine-name';
        name.textContent = item.name;

        const check = document.createElement('span');
        check.className = 'engine-check';
        check.setAttribute('aria-hidden', 'true');
        check.innerHTML = '<svg viewBox="0 0 24 24"><path d="m5 13 4 4 10-10"/></svg>';

        option.append(mark, name, check);
        list.append(option);
      }
    }
  }

  // The new tab search bar shows the chosen engine's icon.
  function paintHomeEngines() {
    const engine = currentEngine();
    for (const box of document.querySelectorAll('[data-home-engine]')) {
      box.replaceChildren();
      box.title = engine.name;
      box.style.setProperty('--engine-color', engine.color);
      const img = document.createElement('img');
      img.alt = '';
      img.src = iconUrlFor(engine.icon);
      img.addEventListener('error', () => {
        img.remove();
        box.textContent = engine.name.charAt(0);
      }, { once: true });
      box.append(img);
    }
  }

  // Some websites, Google among them, stop a page from a shared proxy address
  // with a robot check. The site then draws nothing, and the tab would stay
  // white. After a few seconds of an empty frame, say why instead.
  const BLANK_WAIT_MS = 7000;

  function frameIsBlank(tab) {
    const element = tab.frame;
    if (!element || element.hidden) return false;
    // A page from another address cannot be read here, and trying logs a
    // cross-origin error. Only read a frame from this same address.
    let src = '';
    try { src = new URL(element.src || '', location.href).origin; } catch { return false; }
    if (src !== location.origin) return false;
    let inner = element;
    try {
      if (!inner.contentDocument) inner = element.querySelector('iframe');
      if (!inner) return false;
      const doc = inner.contentDocument;
      if (!doc || doc.readyState === 'loading') return false;
      if (!doc.body || !doc.body.children.length) return true;
      const text = String(doc.body.innerText || '').replace(/\s+/g, '');
      const media = doc.querySelector('img, svg, video, canvas');
      return text.length < 2 && !media;
    } catch {
      // Another address is not readable here, which means there is content.
      return false;
    }
  }

  function watchBlankFrame(tab) {
    clearTimeout(tab.blankTimer);
    tab.blankTimer = setTimeout(() => {
      tab.blankTimer = null;
      // Only the page the user is looking at, and only while it is empty.
      if (tab.id !== activeId || !tab.url || tab.blocked || isInternal(tab.url)) return;
      if (tab.loading) { watchBlankFrame(tab); return; }
      if (!frameIsBlank(tab)) return;
      let host = tab.url;
      try { host = new URL(tab.url).hostname.replace(/^www\./, ''); } catch {}
      showBlocked(tab, tab.url, false,
        'The site did not draw a page. ' + host + ' may ask for a robot check, and that check cannot run here. Try the same search with the address bar, or open another website.');
    }, BLANK_WAIT_MS);
  }

  function wirePage(tab, key, view) {
    if (key === 'newtab') {
      const form = view.querySelector('.home-search');
      const field = view.querySelector('.home-search-input');
      if (form && field) {
        form.addEventListener('submit', event => {
          event.preventDefault();
          runSearch(tab, field.value);
        });
      }
      return;
    }
    if (key === 'settings') {
      const toggle = view.querySelector('[data-setting="bookmarksBar"]');
      if (toggle) {
        toggle.addEventListener('change', event => {
          settings.bookmarksBar = Boolean(event.target.checked);
          writeJson(KEYS.settings, settings);
          applySettings();
        });
      }
      const list = view.querySelector('[data-setting="engines"]');
      if (list) {
        list.addEventListener('click', event => {
          const option = event.target.closest('[data-engine]');
          if (option) setSearchEngine(option.dataset.engine);
        });
      }
      return;
    }
    if (key === 'history') {
      const clear = view.querySelector('[data-history="clear"]');
      if (clear) clear.addEventListener('click', clearHistory);
      const rows = view.querySelector('[data-history="rows"]');
      if (rows) {
        rows.addEventListener('click', event => {
          const row = event.target.closest('.history-item');
          if (!row || !row.dataset.url) return;
          const target = tabById(activeId) || tab;
          navigate(target, row.dataset.url).catch(error => notify(error.message));
        });
      }
    }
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
    if (!pageLoader) return;
    if (tab && tab.id !== activeId) return;
    const progress = tab ? tab.progress : 0;
    if (pageLoaderBar) pageLoaderBar.style.width = progress.toFixed(1) + '%';
    pageLoader.setAttribute('aria-valuenow', String(Math.round(progress)));
  }

  // The bar follows the active tab, so switching tabs cannot leave it running
  // for a page the user is not looking at.
  function syncLoader() {
    if (!pageLoader) return;
    const tab = tabById(activeId);
    pageLoader.classList.toggle('is-loading', Boolean(tab && tab.loading));
    pageLoader.classList.toggle('is-done', Boolean(tab && !tab.loading && tab.progress >= 100));
    paintLoader(tab);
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
    if (tab.id === activeId) syncLoader();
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
    if (tab.id === activeId) syncLoader();
    tab.fadeTimer = setTimeout(() => {
      tab.progress = 0;
      if (tab.id === activeId) syncLoader();
      tab.fadeTimer = null;
    }, 420);
  }

  function updateTabLabel(tab) {
    if (!tab.tabItem) return;
    const title = tab.tabItem.querySelector('.tab-title');
    if (title) title.textContent = tab.title;
    paintTabIcon(tab);
  }

  // The tab shows the site's own icon. The icon comes back through the API, so
  // the website never sees the visitor directly. With no icon, a dot shows.
  function paintTabIcon(tab) {
    const box = tab.tabItem && tab.tabItem.querySelector('.tab-favicon');
    if (!box) return;
    const dot = () => {
      const mark = document.createElement('span');
      mark.className = 'tab-mark';
      return mark;
    };
    box.replaceChildren();
    if (!tab.icon) { box.append(dot()); return; }
    const img = document.createElement('img');
    img.alt = '';
    img.src = tab.icon;
    img.addEventListener('error', () => {
      if (img.parentNode !== box) return;
      tab.icon = '';
      box.replaceChildren(dot());
    }, { once: true });
    box.append(img);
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
      mark.className = 'tab-favicon';
      mark.setAttribute('aria-hidden', 'true');
      if (tab.icon) {
        const img = document.createElement('img');
        img.alt = '';
        img.src = tab.icon;
        mark.append(img);
      } else {
        const dot = document.createElement('span');
        dot.className = 'tab-mark';
        mark.append(dot);
      }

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
    // A narrow window scrolls the tab row, so the chosen tab is brought into
    // view. Without this, a new tab can open out of sight.
    if (tab.tabItem && tab.tabItem.scrollIntoView) {
      try { tab.tabItem.scrollIntoView({ block: 'nearest', inline: 'nearest' }); } catch {}
    }
    syncLoader();
    renderAddress(tab.url || '');
    updateChrome();

    if (!tab.url) {
      showInternal(tab, INTERNAL_PREFIX + 'newtab', false);
    } else if (isInternal(tab.url)) {
      showInternal(tab, tab.url, false);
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
    const target = parseInput(address);

    if (target.kind === 'internal') {
      showInternal(tab, target.url, record !== 'none');
      return;
    }

    const normalized = target.url;

    if (isBsmsWebAddress(normalized)) {
      showBlocked(tab, normalized, record !== 'none');
      return;
    }

    // The data limit stops a new page the same way on both engines.
    if (usage && usage.over) {
      showLimit(tab, normalized, record !== 'none');
      return;
    }

    const frame = frameFor(tab);
    let pageUrl;
    if (USE_SCRAMJET) {
      // The Scramjet engine loads the site on its own address inside the tab,
      // so sites that talk to its own servers work.
      pageUrl = new URL(SCRAMJET_URL, window.location.href);
      pageUrl.searchParams.set('url', normalized);
      // The frame must echo this value back, so only the host page can change
      // the address bar and the loading bar.
      pageUrl.searchParams.set('nonce', tab.nonce);
      // The account rides on this address and on every page ticket, so every
      // byte the frame receives counts for it.
      await ensureSession();
      const pageTicket = await getTicket(tab, normalized);
      if (pageTicket) pageUrl.searchParams.set('t', pageTicket);
      const stream = await getStreamTicket();
      if (stream) pageUrl.searchParams.set('acct', stream);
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
    tab.icon = '';
    tab.blocked = false;
    tab.loaded = true;
    hideTabViews(tab);
    frame.hidden = false;
    startLoading(tab);
    frame.src = pageUrl.href;
    watchBlankFrame(tab);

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
    recordVisit(normalized, tab.title);
    scheduleSave();
  }

  function showBlocked(tab, address, addToHistory = true, reason = '') {
    finishLoading(tab);
    clearTimeout(tab.blankTimer);
    tab.blankTimer = null;
    tab.url = address;
    tab.title = titleFor(address);
    tab.icon = '';
    tab.blocked = true;
    tab.loaded = false;
    if (tab.frame) {
      tab.frame.removeAttribute('src');
      tab.frame.hidden = true;
    }
    hideTabViews(tab);
    tab.blockedView.hidden = false;
    const line = tab.blockedView.querySelector('.blocked-url');
    if (line) line.textContent = address;
    // A host that refused the page says why, instead of a white frame.
    const why = tab.blockedView.querySelector('.blocked-reason');
    if (why) { why.textContent = reason; why.hidden = !reason; }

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
    tab.icon = '';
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
      watchBlankFrame(tab);
    }
    recordVisit(normalized, tab.title);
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
    if (!tab || !tab.url) return;
    if (isInternal(tab.url)) { showInternal(tab, tab.url, false); return; }
    if (tab.blocked) return;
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

  // The site's own title is used when the frame knows it, so the history list
  // reads like the pages themselves.
  function recordVisit(url, title) {
    if (!url || isInternal(url) || isBsmsWebAddress(url)) return;
    const name = typeof title === 'string' && title.trim() ? title.trim().slice(0, 90) : '';
    const newest = history[0];
    if (newest && newest.url === url) {
      if (name && newest.title !== name) {
        newest.title = name;
        writeJson(KEYS.history, history);
      }
      return;
    }
    history = history.filter(item => item && item.url !== url);
    history.unshift({ url, title: name || titleFor(url), at: Date.now() });
    if (history.length > MAX_HISTORY) history = history.slice(0, MAX_HISTORY);
    writeJson(KEYS.history, history);
  }

  // The new tab page shows the pages the user saved with the star.
  function fillHome(tab) {
    if (!tab || !tab.home) return;
    const grid = tab.home.querySelector('.favorite-grid');
    const empty = tab.home.querySelector('.favorite-empty');
    if (!grid) return;
    grid.replaceChildren();
    if (empty) empty.hidden = bookmarks.length > 0;
    for (const bookmark of bookmarks) grid.append(favoriteTile(bookmark));
  }

  function favoriteTile(bookmark) {
    const tile = document.createElement('div');
    tile.className = 'favorite-tile';

    const open = document.createElement('button');
    open.type = 'button';
    open.className = 'favorite-open';
    open.dataset.url = bookmark.url;
    open.title = bookmark.url;

    const icon = document.createElement('span');
    icon.className = 'favorite-icon';
    if (bookmark.icon) {
      const img = document.createElement('img');
      img.alt = '';
      img.src = bookmark.icon;
      img.addEventListener('error', () => img.remove(), { once: true });
      icon.append(img);
    }

    const name = document.createElement('span');
    name.className = 'favorite-name';
    name.textContent = bookmark.title || titleFor(bookmark.url);
    open.append(icon, name);

    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'favorite-remove';
    remove.dataset.removeBookmark = bookmark.url;
    remove.setAttribute('aria-label', 'Remove saved page');
    remove.title = 'Remove';
    remove.innerHTML = '&times;';

    tile.append(open, remove);
    return tile;
  }

  function refreshHomes() {
    for (const tab of tabs) fillHome(tab);
  }

  /* ---------------------------------------------------------------- */
  /* History window                                                    */
  /* ---------------------------------------------------------------- */

  function whenText(at) {
    const date = new Date(Number(at) || 0);
    if (!at || Number.isNaN(date.getTime())) return '';
    try {
      if (date.toDateString() === new Date().toDateString()) {
        return date.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
      }
      return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
    } catch { return ''; }
  }

  function renderHistory() {
    const label = history.length
      ? history.length + (history.length === 1 ? ' page visited.' : ' pages visited.')
      : 'No pages yet. Pages you open show up here.';
    for (const summary of document.querySelectorAll('[data-history="summary"]')) summary.textContent = label;
    for (const clear of document.querySelectorAll('[data-history="clear"]')) clear.disabled = history.length === 0;

    for (const rows of document.querySelectorAll('[data-history="rows"]')) {
      rows.replaceChildren();
      for (const entry of history) {
        const row = document.createElement('li');
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'history-item';
        button.dataset.url = entry.url;
        button.title = entry.url;
        const name = document.createElement('span');
        name.className = 'history-title';
        name.textContent = entry.title || titleFor(entry.url);
        const where = document.createElement('span');
        where.className = 'history-url';
        where.textContent = shortUrl(entry.url);
        const when = document.createElement('span');
        when.className = 'history-time';
        when.textContent = whenText(entry.at);
        button.append(name, where, when);
        row.append(button);
        rows.append(row);
      }
    }
  }

  function clearHistory() {
    history = [];
    writeJson(KEYS.history, history);
    renderHistory();
    notify('History cleared.');
  }

  function updateBookmarkButton() {
    const button = $('bookmarkButton');
    if (!button) return;
    const tab = activeTab();
    const saved = Boolean(tab && tab.url && !isInternal(tab.url) && bookmarks.some(item => item.url === tab.url));
    button.classList.toggle('is-on', saved);
    button.setAttribute('aria-pressed', saved ? 'true' : 'false');
    button.setAttribute('aria-label', saved ? 'Remove bookmark' : 'Bookmark this page');
    button.title = saved ? 'Remove bookmark' : 'Bookmark this page';
  }

  // The user picks in Settings whether the bookmark bar shows at all.
  function applySettings() {
    bookmarksBar.hidden = !settings.bookmarksBar || bookmarks.length === 0;
    for (const toggle of document.querySelectorAll('[data-setting="bookmarksBar"]')) {
      toggle.checked = Boolean(settings.bookmarksBar);
    }
  }

  function renderBookmarks() {
    bookmarksBar.replaceChildren();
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
    applySettings();
    refreshHomes();
  }

  // The star saves the page to the new tab page. The user sets the name there,
  // so a saved page reads as the user wants it to.
  const bookmarkModal = $('bookmarkModal');
  let bookmarkTarget = null;

  function openBookmarkModal(tab) {
    bookmarkTarget = tab;
    const field = $('bookmarkName');
    const fallback = titleFor(tab.url);
    if (field) field.value = tab.title && tab.title !== 'New tab' ? tab.title.slice(0, 40) : fallback;
    const where = $('bookmarkAddress');
    if (where) where.textContent = shortUrl(tab.url);
    bookmarkModal.hidden = false;
    if (field) { field.focus(); field.select(); }
  }

  function closeBookmarkModal() {
    bookmarkModal.hidden = true;
    bookmarkTarget = null;
  }

  function saveBookmark() {
    const tab = bookmarkTarget;
    if (!tab || !tab.url) { closeBookmarkModal(); return; }
    const field = $('bookmarkName');
    const typed = field ? field.value.trim().slice(0, 40) : '';
    bookmarks = bookmarks.filter(item => item.url !== tab.url);
    bookmarks.unshift({
      url: tab.url,
      title: typed || titleFor(tab.url),
      icon: tab.icon || '',
      at: Date.now()
    });
    if (bookmarks.length > MAX_BOOKMARKS) bookmarks = bookmarks.slice(0, MAX_BOOKMARKS);
    writeJson(KEYS.bookmarks, bookmarks);
    renderBookmarks();
    updateBookmarkButton();
    closeBookmarkModal();
    notify('Saved to your new tab page.');
  }

  function toggleBookmark() {
    const tab = activeTab();
    if (!tab || !tab.url || isInternal(tab.url)) {
      notify('Open a website before saving a page.');
      return;
    }
    const existing = bookmarks.findIndex(item => item.url === tab.url);
    if (existing >= 0) {
      bookmarks.splice(existing, 1);
      writeJson(KEYS.bookmarks, bookmarks);
      renderBookmarks();
      updateBookmarkButton();
      notify('Removed from your new tab page.');
      return;
    }
    openBookmarkModal(tab);
  }

  /* ---------------------------------------------------------------- */
  /* Saved tabs                                                        */
  /* ---------------------------------------------------------------- */

  function scheduleSave() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(saveState, 400);
  }

  function saveState() {
    const open = tabs.filter(tab => tab.url && !isInternal(tab.url));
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
    let target;
    try { target = parseInput(input.textContent); }
    catch (error) { notify(error.message); return; }

    const tab = activeTab() || createTab();
    navigate(tab, target.url).catch(error => {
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
    const remove = event.target.closest('[data-remove-bookmark]');
    if (remove) {
      bookmarks = bookmarks.filter(item => item.url !== remove.dataset.removeBookmark);
      writeJson(KEYS.bookmarks, bookmarks);
      renderBookmarks();
      updateBookmarkButton();
      return;
    }
    const shortcut = event.target.closest('[data-url]');
    if (shortcut) {
      const tab = activeTab();
      if (!tab) return;
      navigate(tab, shortcut.dataset.url).catch(error => {
        notify(error.message);
        if (/sign in/i.test(error.message)) showSignin();
      });
    }
  });

  tabViews.addEventListener('keydown', event => {
    if (event.key !== 'Enter') return;
    const shortcut = event.target.closest('[data-url]');
    if (!shortcut) return;
    event.preventDefault();
    const tab = activeTab();
    if (tab) navigate(tab, shortcut.dataset.url).catch(error => notify(error.message));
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

  /* ---------------------------------------------------------------- */
  /* Console panel                                                     */
  /* ---------------------------------------------------------------- */

  // Every error and warning from this page and from the website frame goes in
  // one list. The frame is on another address, so it sends its lines here.
  const consolePanel = $('consolePanel');
  const consoleList = $('consoleList');
  const consoleCount = $('consoleCount');
  const consoleButton = $('consoleButton');
  const CONSOLE_MAX = 200;
  let consoleLines = 0;
  let consoleNew = 0;

  function paintConsoleCount() {
    if (!consoleCount) return;
    consoleCount.hidden = consoleNew === 0;
    consoleCount.textContent = consoleNew > 99 ? '99+' : String(consoleNew);
  }

  function addConsoleLine(kind, text, where) {
    if (!consoleList) return;
    const message = String(text === undefined || text === null ? '' : text).trim();
    if (!message) return;
    const item = document.createElement('li');
    item.className = 'console-item' + (kind === 'warn' ? ' is-warn' : kind === 'info' ? ' is-info' : '');
    const label = document.createElement('span');
    label.className = 'console-kind';
    label.textContent = kind.toUpperCase();
    item.append(label, document.createTextNode(message.slice(0, 600)));
    if (where) {
      const place = document.createElement('span');
      place.className = 'console-where';
      place.textContent = '  ' + String(where).slice(0, 160);
      item.append(place);
    }
    consoleList.append(item);
    consoleLines += 1;
    if (consoleLines > CONSOLE_MAX) {
      consoleList.firstElementChild.remove();
      consoleLines -= 1;
    }
    consoleList.scrollTop = consoleList.scrollHeight;
    if (consolePanel && consolePanel.hidden) { consoleNew += 1; paintConsoleCount(); }
  }

  function setConsoleOpen(open) {
    if (!consolePanel) return;
    consolePanel.hidden = !open;
    consoleButton.setAttribute('aria-pressed', String(open));
    if (open) { consoleNew = 0; paintConsoleCount(); consoleList.scrollTop = consoleList.scrollHeight; }
  }

  // Wide text such as an error object is turned into a short line.
  function textOf(value) {
    if (value instanceof Error) return value.message || String(value);
    if (typeof value === 'string') return value;
    try { return JSON.stringify(value); } catch { return String(value); }
  }

  if (consolePanel) {
    consoleButton.addEventListener('click', () => setConsoleOpen(consolePanel.hidden));
    $('consoleClose').addEventListener('click', () => setConsoleOpen(false));
    $('consoleClear').addEventListener('click', () => {
      consoleList.replaceChildren();
      consoleLines = 0;
      consoleNew = 0;
      paintConsoleCount();
    });

    window.addEventListener('error', event => {
      const target = event.target;
      if (target && target !== window && target.tagName) {
        addConsoleLine('error', 'Could not load ' + (target.src || target.href || target.tagName),
          target.tagName.toLowerCase());
        return;
      }
      addConsoleLine('error', event.message || 'Script error',
        (event.filename || '') + (event.lineno ? ':' + event.lineno : ''));
    }, true);

    window.addEventListener('unhandledrejection', event => {
      const reason = event.reason;
      addConsoleLine('error', 'Unhandled promise: ' + textOf(reason), '');
    });

    // A request that comes back with an error code is an error too.
    const originalFetch = window.fetch.bind(window);
    window.fetch = async (...args) => {
      const target = typeof args[0] === 'string' ? args[0] : (args[0] && args[0].url) || '';
      try {
        const response = await originalFetch(...args);
        if (!response.ok) addConsoleLine('error', 'Request failed with ' + response.status + ': ' + target, '');
        return response;
      } catch (error) {
        addConsoleLine('error', 'Request failed: ' + target + ' (' + (error && error.message) + ')', '');
        throw error;
      }
    };

    // The page's own console calls are shown too.
    for (const kind of ['error', 'warn']) {
      const original = console[kind].bind(console);
      console[kind] = (...args) => {
        addConsoleLine(kind === 'warn' ? 'warn' : 'error', args.map(textOf).join(' '), '');
        original(...args);
      };
    }
  }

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
    // An error or warning line from the framed website.
    if (data.type === 'bsms-browser-console' && typeof data.text === 'string') {
      addConsoleLine(data.level === 'warn' ? 'warn' : data.level === 'info' ? 'info' : 'error',
        data.text, data.where || '');
      return;
    }
    if (data.type === 'bsms-browser-blocked' && typeof data.url === 'string') {
      try { showBlocked(tab, normalizeAddress(data.url), true); } catch {}
      return;
    }
    // The connection server ended the data because the daily limit is used up.
    if (data.type === 'bsms-browser-limit' && tab.url) {
      refreshUsage();
      showLimit(tab, tab.url, false);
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
    // The site's own title and icon, sent by the frame once it knows them.
    if (data.type === 'bsms-browser-meta') {
      const name = typeof data.title === 'string' ? data.title.trim().slice(0, 90) : '';
      tab.title = name || titleFor(tab.url || (typeof data.url === 'string' ? data.url : ''));
      if (typeof data.icon === 'string' && /^https?:\/\//i.test(data.icon)) tab.icon = iconUrlFor(data.icon);
      updateTabLabel(tab);
      if (tab.id === activeId) updateBookmarkButton();
      if (tab.url) recordVisit(tab.url, tab.title);
      if (tab.home && !tab.home.hidden) fillHome(tab);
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

  // The screen a tab shows when its daily data is used up. It replaces the
  // website in that tab, so no further bytes are requested for it.
  function showLimit(tab, address, record) {
    clearLoadingTimers(tab);
    if (tab.loading) finishLoading(tab);
    if (tab.frame) tab.frame.hidden = true;
    hideTabViews(tab);
    if (!tab.limitView) {
      const view = document.createElement('div');
      view.className = 'tab-limit empty-state';
      view.hidden = true;
      view.innerHTML = '<div class="limit-mark" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M4 17a8 8 0 1 1 16 0"/><path d="M12 17l4-5"/></svg></div>' +
        '<h1>Your data for today is used up.</h1>' +
        '<p class="empty-description">BSMS Web Browser gives you a set amount of data each day. It starts again at midnight Eastern time, which is <strong class="limit-reset"></strong>.</p>' +
        '<p class="limit-note">The data you already loaded stays in your other tabs.</p>' +
        '<button class="limit-usage-button" type="button">See your usage</button>';
      tab.view.insertBefore(view, tab.view.firstChild);
      tab.limitView = view;
      view.querySelector('.limit-usage-button').addEventListener('click', () => openInternal('usage'));
    }
    const reset = tab.limitView.querySelector('.limit-reset');
    if (reset) reset.textContent = usage ? formatResetOnly(usage.resetsAt) : 'midnight';
    tab.limitView.hidden = false;
    tab.title = 'Data limit reached';
    tab.icon = '';
    tab.url = address;
    tab.blocked = true;
    tab.loaded = true;
    tab.home.hidden = true;
    updateTabLabel(tab);
    if (tab.id === activeId) renderAddress(address);
    if (record) {
      tab.history = tab.history.slice(0, tab.index + 1);
      if (tab.history[tab.history.length - 1] !== address) tab.history.push(address);
      tab.index = tab.history.length - 1;
    }
    scheduleSave();
    refreshUsage();
  }

  /* ---------------------------------------------------------------- */
  /* Daily data usage                                                  */
  /* ---------------------------------------------------------------- */

  function formatBytes(bytes) {
    const value = Number(bytes) || 0;
    if (value >= 1024 * 1024 * 1024) return (value / (1024 * 1024 * 1024)).toFixed(2).replace(/\.?0+$/, '') + ' GB';
    if (value >= 1024 * 1024) return (value / (1024 * 1024)).toFixed(1).replace(/\.0$/, '') + ' MB';
    if (value >= 1024) return Math.round(value / 1024) + ' KB';
    return Math.round(value) + ' B';
  }

  function formatResetOnly(iso) {
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return 'midnight';
    try {
      return date.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit', timeZoneName: 'short' });
    } catch { return 'midnight Eastern time'; }
  }

  // "5:00 AM your time", so the user does not have to work out Eastern time.
  function formatReset(iso) {
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return 'midnight Eastern time';
    try {
      return date.toLocaleString(undefined, {
        weekday: 'short', hour: 'numeric', minute: '2-digit', timeZoneName: 'short'
      });
    } catch { return formatResetOnly(iso); }
  }

  function paintUsage() {
    const value = $('usageButtonValue');
    if (!usage) {
      if (value) value.textContent = '–';
      return;
    }
    if (value) value.textContent = formatBytes(usage.used);
    const percent = Math.max(0, Math.min(100, Number(usage.percent) || 0));
    for (const used of document.querySelectorAll('[data-usage="used"]')) used.textContent = formatBytes(usage.used);
    for (const limit of document.querySelectorAll('[data-usage="limit"]')) {
      limit.textContent = usage.limit > 0 ? formatBytes(usage.limit) : 'no limit';
    }
    for (const bar of document.querySelectorAll('[data-usage="bar"]')) bar.style.width = percent.toFixed(1) + '%';
    for (const meter of document.querySelectorAll('[data-usage="meter"]')) {
      meter.setAttribute('aria-valuenow', String(Math.round(percent)));
      meter.setAttribute('aria-valuetext', formatBytes(usage.used) + ' of ' + formatBytes(usage.limit));
      meter.classList.toggle('is-warn', percent >= 80 && !usage.over);
      meter.classList.toggle('is-over', Boolean(usage.over));
    }
    const button = $('usageButton');
    if (button) {
      button.classList.toggle('is-warn', percent >= 80 && !usage.over);
      button.classList.toggle('is-over', Boolean(usage.over));
    }
    for (const detail of document.querySelectorAll('[data-usage="detail"]')) {
      if (!usage.enabled) detail.textContent = 'There is no daily limit on your account.';
      else if (usage.over) detail.textContent = 'Limit reached. New pages wait until your data starts again.';
      else detail.textContent = formatBytes(usage.remaining) + ' left today (' + Math.round(percent) + '% used).';
    }
    for (const resets of document.querySelectorAll('[data-usage="resets"]')) resets.textContent = formatReset(usage.resetsAt);
  }

  async function refreshUsage() {
    if (!proxy || usageBusy) return;
    usageBusy = true;
    try {
      const token = await ensureSession();
      const answer = await postJson(USAGE_URL, { token });
      if (answer.ok && answer.result && answer.result.usage) {
        const fresh = answer.result.usage;
        // A refused connection (HTTP 429) means the limit is used up.
        if (answer.status === 429) fresh.over = true;
        // A new day or a new connection ticket may be needed after the reset.
        if (usage && usage.day !== fresh.day) {
          streamTicket = '';
          tickets.clear();
        }
        usage = fresh;
        paintUsage();
      }
    } catch {} finally {
      usageBusy = false;
    }
  }

  function watchUsage() {
    if (usageTimer) return;
    usageTimer = setInterval(refreshUsage, USAGE_REFRESH_MS);
  }

  /* ---------------------------------------------------------------- */
  /* Header buttons                                                    */
  /* ---------------------------------------------------------------- */

  $('usageButton').addEventListener('click', () => openInternal('usage'));
  $('historyButton').addEventListener('click', () => openInternal('history'));
  $('settingsButton').addEventListener('click', () => openInternal('settings'));
  $('infoButton').addEventListener('click', () => openInternal('info'));

  // The beta notice shows once per tab until the user answers it.
  const BETA_KEY = KEYS.settings + ':beta';
  const betaNotice = $('betaNotice');
  function hideBetaNotice() {
    betaNotice.hidden = true;
    betaNotice.classList.add('is-closed');
    try { writeJson(BETA_KEY, true); } catch {}
  }
  if (betaNotice) {
    let answered = false;
    try { answered = Boolean(readJson(BETA_KEY, false)); } catch {}
    if (answered) hideBetaNotice();
    $('betaGotItButton').addEventListener('click', hideBetaNotice);
  }

  // Save page window
  $('closeBookmarkButton').addEventListener('click', closeBookmarkModal);
  $('bookmarkSaveButton').addEventListener('click', saveBookmark);
  $('bookmarkName').addEventListener('keydown', event => {
    if (event.key !== 'Enter') return;
    event.preventDefault();
    saveBookmark();
  });
  bookmarkModal.addEventListener('click', event => {
    if (event.target === bookmarkModal) closeBookmarkModal();
  });

  window.addEventListener('pagehide', () => {
    clearTimeout(saveTimer);
    saveState();
    flushStorage();
  });

  /* ---------------------------------------------------------------- */
  /* Start                                                             */
  /* ---------------------------------------------------------------- */

  renderEngines();
  paintHomeEngines();
  renderBookmarks();
  restoreState();
  focusAddress();

  ensureSession()
    .then(() => { refreshUsage(); watchUsage(); paintHomeEngines(); renderEngines(); })
    .catch(error => {
      notify(error.message);
      if (/sign in/i.test(error.message)) showSignin();
    });
})();
