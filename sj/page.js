// Page-side wiring for the Scramjet frames.
// Controller and frame code come from 55GMS (github.com/55gms/55GMS, AGPL-3.0).
(() => {
  'use strict';

  const status = document.getElementById('status');
  const form = document.getElementById('addressForm');
  const input = document.getElementById('address');
  const container = document.getElementById('frameContainer');

  // Inside the Browser's tab frame this page is only a host for the frame.
  // Hide its own address bar and status line, so the Browser's controls are the
  // only ones on screen.
  const embedded = (() => {
    try { return window.top !== window.self; } catch { return true; }
  })();
  if (embedded) {
    form.hidden = true;
    status.hidden = true;
    document.body.style.background = '#fff';
  }

  // The connection server. A page can name its own with ?wisp= or by setting
  // window.BSMS_WISP before this script runs.
  // The connection ticket names the account. The server counts the bytes it
  // sends over the connection for that account.
  const account = new URLSearchParams(location.search).get('acct') || '';

  function endpoint() {
    const given = new URLSearchParams(location.search).get('wisp') ||
      window.BSMS_WISP || window.localStorage.getItem('bsms_browser_wisp') || '';
    // This page is served by the API, so the connection server is on the same
    // host and port. A fixed port would point at another machine or a stale one.
    const base = given || ((location.protocol === 'https:' ? 'wss://' : 'ws://') +
      location.host + '/wisp/');
    if (!account) return base;
    // The ticket goes in the path: the library takes anything after ? as a
    // connection target of its own.
    return base.replace(/\/?$/, '/') + encodeURIComponent(account);
  }

  function say(text, isError) {
    status.textContent = text;
    status.className = isError ? 'error' : '';
  }

  // A per-load value from the Browser page. Messages without it are ignored
  // there, so a framed website cannot change the address bar.
  const nonce = new URLSearchParams(location.search).get('nonce') || '';

  // The page has its own address for its worker files. Load the worker bundle
  // from there, so anything it needs is served under the same address.
  const runtimeScript = document.currentScript;

  function tellParent(message) {
    const body = { ...message, nonce };
    const top = window.top;
    if (top && top !== window.parent) {
      try { top.postMessage(body, '*'); } catch {}
    }
    try { window.parent.postMessage(body, '*'); } catch {}
  }

  // Errors and warnings from the site are sent to the Browser page, which
  // lists them in its console panel. Without this they stay in this frame.
  function sendConsole(level, text, where) {
    const line = String(text === undefined || text === null ? '' : text).trim();
    if (!line) return;
    tellParent({ type: 'bsms-browser-console', level, text: line.slice(0, 600), where: String(where || '').slice(0, 160) });
  }

  (function watchConsole() {
    for (const kind of ['error', 'warn']) {
      const original = console[kind].bind(console);
      console[kind] = (...args) => {
        sendConsole(kind === 'warn' ? 'warn' : 'error',
          args.map(value => {
            if (value instanceof Error) return value.message || String(value);
            if (typeof value === 'string') return value;
            try { return JSON.stringify(value); } catch { return String(value); }
          }).join(' '), '');
        original(...args);
      };
    }
    window.addEventListener('error', event => {
      sendConsole('error', event.message || 'Script error',
        (event.filename || '') + (event.lineno ? ':' + event.lineno : ''));
    });
    window.addEventListener('unhandledrejection', event => {
      const reason = event.reason;
      sendConsole('error', 'Unhandled promise: ' +
        (reason instanceof Error ? reason.message : String(reason)), '');
    });
    // A request that comes back with an error code is an error too, such as a
    // missing stream ticket.
    const originalFetch = window.fetch.bind(window);
    window.fetch = async (...args) => {
      const target = typeof args[0] === 'string' ? args[0] : (args[0] && args[0].url) || '';
      try {
        const response = await originalFetch(...args);
        if (!response.ok) sendConsole('error', 'Request failed with ' + response.status + ': ' + target, '');
        return response;
      } catch (error) {
        sendConsole('error', 'Request failed: ' + target + ' (' + (error && error.message) + ')', '');
        throw error;
      }
    };
    // Failed files, such as a missing stream ticket, are errors too.
    window.addEventListener('error', event => {
      const target = event.target;
      if (!target || target === window || !target.tagName) return;
      sendConsole('error', 'Could not load ' + (target.src || target.href || target.tagName),
        target.tagName.toLowerCase());
    }, true);
  })();

  function normalize(value) {
    const text = String(value || '').trim();
    if (!text) return '';
    if (/^https?:\/\//i.test(text)) return text;
    if (/^[\w-]+(\.[\w-]+)+(\/.*)?$/.test(text)) return 'https://' + text;
    return 'https://www.google.com/search?q=' + encodeURIComponent(text);
  }

  let controller = null;
  let frame = null;
  let visited = false;
  let lastUrl = '';

  // The site's own title and icon. The Browser page shows them on the tab, so a
  // tab reads as the page it holds and not as its address.
  let sentMeta = '';

  function siteDocument() {
    const element = frame && frame.element;
    if (!element) return null;
    let inner = element;
    if (!inner.contentDocument && element.querySelector) inner = element.querySelector('iframe');
    if (!inner) return null;
    try { return inner.contentDocument || null; } catch { return null; }
  }

  function siteMeta() {
    const doc = siteDocument();
    if (!doc || !doc.documentElement) return;
    let title = '';
    try { title = String(doc.title || '').trim(); } catch {}
    let icon = '';
    try {
      const link = doc.querySelector('link[rel~="icon" i][href], link[rel="apple-touch-icon" i][href], link[rel="shortcut icon" i][href]');
      const href = link ? String(link.getAttribute('href') || '').trim() : '';
      if (href) icon = new URL(href, doc.baseURI || lastUrl || location.href).href;
    } catch {}
    const url = lastUrl || '';
    if (!icon && url) { try { icon = new URL('/favicon.ico', url).href; } catch {} }
    if (!title && !icon) return;
    const key = url + '|' + title + '|' + icon;
    if (key === sentMeta) return;
    sentMeta = key;
    tellParent({ type: 'bsms-browser-meta', url, title, icon });
  }

  function installBundle() {
    // The bundle relays the browser network to this page. Its worker lives under
    // /sj/, which has its own address when the site is on another host.
    const source = runtimeScript && runtimeScript.src ? new URL(runtimeScript.src).origin : location.origin;
    if (!/^https?:$/.test(location.protocol) || source === location.origin) return Promise.resolve(null);
    return new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = source + '/sj/vendor/vendor-net.js';
      script.onload = () => resolve(script);
      script.onerror = () => reject(new Error('The connection bundle did not load.'));
      document.head.appendChild(script);
    });
  }

  function noteNavigation(url) {
    // The first address comes with the first load. Later addresses mean the
    // site moved inside itself, for example youtube.com to /shorts, so the
    // Browser page shows its loading bar again. The Browser page decides when
    // to end it: this frame has no load event to wait for.
    if (!visited) { visited = true; return; }
    tellParent({ type: 'bsms-browser-progress', state: 'navigate' });
  }

  function mount(url) {
    if (!controller) return;
    if (!frame) {
      // Tell the Browser page where the frame went, so its address bar and
      // tab title follow the site.
      const plugins = [];
      if (frameRuntime.UrlWatcherPlugin) {
        plugins.push(new frameRuntime.UrlWatcherPlugin(url => {
          if (!url) return;
          // The watcher can report the same address more than once. Only a real
          // move counts.
          if (url === lastUrl) return;
          lastUrl = url;
          noteNavigation(url);
          input.value = url;
          // The new page has its own title and icon.
          setTimeout(siteMeta, 700);
          // The Browser page can be one or two frames up, so tell the top of
          // this window as well as the parent.
          tellParent({ type: 'bsms-browser-location', url, mode: 'replace' });
        }));
      }
      // Keep files the site already sent, so a second visit costs almost
      // nothing over the connection.
      if (frameRuntime.AssetCachePlugin) plugins.push(new frameRuntime.AssetCachePlugin());
      frame = controller.createFrame(undefined, { plugins });
      frame.element.addEventListener('load', () => {
        tellParent({ type: 'bsms-browser-progress', state: 'done' });
        // Some sites set the title a moment after the load.
        setTimeout(siteMeta, 250);
        setTimeout(siteMeta, 1500);
      });
      frame.element.setAttribute('allowfullscreen', '');
      frame.element.setAttribute(
        'allow',
        'fullscreen; autoplay; clipboard-read; clipboard-write; encrypted-media; picture-in-picture'
      );
      container.appendChild(frame.element);
      // A site that changes its title as the user moves inside it keeps the tab
      // name current.
      setInterval(siteMeta, 3000);
    }
    if (!embedded) say('Loading ' + url + '…');
    tellParent({ type: 'bsms-browser-progress', state: 'start' });
    frame.go(url);
  }

  form.addEventListener('submit', event => {
    event.preventDefault();
    const target = normalize(input.value);
    if (target) mount(target);
  });

  const start = normalize(new URLSearchParams(location.search).get('url') || '');
  if (start) input.value = start;

  // The frame cannot read the answer to its own WebSocket, so the server writes
  // a cookie when it refuses or ends a connection for the daily limit. This
  // page has the cookie too and checks it when the frame stops working.
  function limitReached() {
    try { return document.cookie.includes('bsms_browser_limit=1'); } catch { return false; }
  }
  function watchLimit() {
    if (!account) return;
    setInterval(() => {
      if (limitReached()) {
        tellParent({ type: 'bsms-browser-limit' });
        return;
      }
      fetch('/sj/limit-check?account=' + encodeURIComponent(account), { cache: 'no-store' })
        .then(response => response.json())
        .then(result => { if (result && result.over) tellParent({ type: 'bsms-browser-limit' }); })
        .catch(() => {});
    }, 30 * 1000);
  }

  say('Connecting…');
  installBundle()
    .catch(error => console.warn(error.message))
    .then(() => frameRuntime.createController(endpoint()))
    .then(result => {
      controller = result;
      say('Ready.');
      if (start) mount(start);
    })
    .catch(error => {
      console.error(error);
      // A refused connection is the daily limit; the Browser page shows why.
      if (/429|daily limit/i.test(String(error && error.message || '')) || limitReached()) {
        tellParent({ type: 'bsms-browser-limit' });
        return;
      }
      say('Could not start: ' + (error && error.message ? error.message : String(error)), true);
    });
    watchLimit();
})();
