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
  function endpoint() {
    const given = new URLSearchParams(location.search).get('wisp') ||
      window.BSMS_WISP || window.localStorage.getItem('bsms_browser_wisp') || '';
    if (given) return given;
    if (location.hostname === '127.0.0.1' || location.hostname === 'localhost') {
      return 'ws://' + location.hostname + ':4901/wisp/';
    }
    // The connection server lives in the BSMS Web API, not on the website.
    return 'wss://api.bsms-web.com/wisp/';
  }

  function say(text, isError) {
    status.textContent = text;
    status.className = isError ? 'error' : '';
  }

  // A per-load value from the Browser page. Messages without it are ignored
  // there, so a framed website cannot change the address bar.
  const nonce = new URLSearchParams(location.search).get('nonce') || '';

  function tellParent(message) {
    const body = { ...message, nonce };
    const top = window.top;
    if (top && top !== window.parent) {
      try { top.postMessage(body, '*'); } catch {}
    }
    try { window.parent.postMessage(body, '*'); } catch {}
  }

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
      });
      frame.element.setAttribute('allowfullscreen', '');
      frame.element.setAttribute(
        'allow',
        'fullscreen; autoplay; clipboard-read; clipboard-write; encrypted-media; picture-in-picture'
      );
      container.appendChild(frame.element);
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

  say('Connecting…');
  frameRuntime
    .createController(endpoint())
    .then(result => {
      controller = result;
      say('Ready.');
      if (start) mount(start);
    })
    .catch(error => {
      console.error(error);
      say('Could not start: ' + (error && error.message ? error.message : String(error)), true);
    });
})();
