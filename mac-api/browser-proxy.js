/*
 * BSMS Web
 * Copyright © 2026 Jellyfish Jelly
 * SPDX-License-Identifier: AGPL-3.0-only
 *
 * BSMS Web Browser: a server-side web proxy for the Browser page.
 *
 * How it works:
 *  - The site signs a BSMS session in with POST /v1/browser/session.
 *  - The Browser loads every page and asset through GET /v1/browser/page.
 *  - Pages are fetched by this server, never by the visitor's browser, so the
 *    destination website sees this server's address.
 *  - Cookies live in this server process, one jar per Browser session. They are
 *    never sent to the page, so `HttpOnly` is real and a website cannot read the
 *    cookies of another website.
 *  - Private, loopback and non-public addresses are refused before connecting.
 */
import crypto from 'node:crypto';
import dns from 'node:dns/promises';
import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import https from 'node:https';
import net from 'node:net';
import * as cheerio from 'cheerio';
import { rateLimit } from 'express-rate-limit';
import zlib from 'node:zlib';

const SESSION_TTL_MS = 30 * 60 * 1000;
const SESSION_MAX = 2000;
const COOKIE_MAX = 300;
const COOKIE_MAX_BYTES = 4096;
// Page and form limits are configurable. Assets, images, media and other files
// stream through with no size limit.
const MAX_HTML_BYTES = Number.parseFloat(process.env.BSMS_WEB_BROWSER_MAX_PAGE_MB || '8') * 1024 * 1024;
const MAX_FORM_BYTES = Number.parseFloat(process.env.BSMS_WEB_BROWSER_MAX_FORM_MB || '1024') * 1024 * 1024;
const FETCH_TIMEOUT_MS = 20000;
const MAX_REDIRECTS = 6;
const PAGE_PATH = '/v1/browser/page';
// A page ticket is bound to one website host. It lets a page load its own
// pictures, styles and scripts without putting the whole session token in a
// URL that the website's own scripts can read.
const TICKET_TTL_MS = 4 * 60 * 60 * 1000;
const TICKET_MAX = 5000;

// Cookies and website storage that must survive a restart, one entry per BSMS
// account. The file sits next to the database snapshot.
const STATE_FILE = path.resolve(process.env.BSMS_WEB_BROWSER_STATE_FILE ||
  path.join(path.dirname(path.resolve(process.env.BSMS_WEB_DATA_FILE ||
    path.join(process.cwd(), '..', 'data', 'db.json'))), 'browser-state.json'));
const STATE_MAX_ACCOUNTS = 500;
const STORAGE_MAX_ORIGINS = 2000;
const ACCOUNT_STORAGE_MAX_BYTES = 50 * 1024 * 1024;
const STORAGE_MAX_KEYS = 400;
const STORAGE_MAX_VALUE_BYTES = 64 * 1024;
const STORAGE_MAX_ORIGIN_BYTES = 1024 * 1024;
const STORAGE_MAX_OPS = 200;

/* ------------------------------------------------------------------ */
/* Address safety                                                      */
/* ------------------------------------------------------------------ */

function ipv4ToBigInt(host) {
  const parts = String(host).split('.');
  if (parts.length !== 4) return null;
  let value = 0n;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const number = Number(part);
    if (number > 255) return null;
    value = (value << 8n) | BigInt(number);
  }
  return value;
}

const BLOCKED_V4 = [
  [0x00000000n, 8], [0x0a000000n, 8], [0x64400000n, 10], [0x7f000000n, 8],
  [0xa9fe0000n, 16], [0xac100000n, 12], [0xc0000000n, 24], [0xc0000200n, 24],
  [0xc01fc400n, 24], [0xc034c100n, 24], [0xc0586300n, 24], [0xc0af3000n, 24],
  [0xc0a80000n, 16], [0xc6120000n, 15], [0xc6336400n, 24], [0xcb007100n, 24],
  [0xe0000000n, 4], [0xf0000000n, 4]
];

function inV4Range(value, network, prefix) {
  const shift = BigInt(32 - prefix);
  const mask = ((1n << 32n) - 1n) ^ ((1n << shift) - 1n);
  return (value & mask) === (network & mask);
}

function isPublicIPv4(host) {
  const value = ipv4ToBigInt(host);
  if (value === null) return false;
  return !BLOCKED_V4.some(([network, prefix]) => inV4Range(value, network, prefix));
}

function parseIPv6(host) {
  let text = String(host).replace(/^\[|\]$/g, '').toLowerCase();
  if (!text.includes(':')) return null;
  if (text.includes('.')) {
    const cut = text.lastIndexOf(':');
    const v4 = ipv4ToBigInt(text.slice(cut + 1));
    if (cut < 0 || v4 === null) return null;
    text = text.slice(0, cut + 1) + ((v4 >> 16n) & 0xffffn).toString(16) + ':' + (v4 & 0xffffn).toString(16);
  }
  const halves = text.split('::');
  if (halves.length > 2) return null;
  const left = halves[0] ? halves[0].split(':') : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  if (halves.length === 1 && left.length !== 8) return null;
  if (halves.length === 2 && left.length + right.length >= 8) return null;
  const parts = halves.length === 2
    ? [...left, ...Array(8 - left.length - right.length).fill('0'), ...right]
    : left;
  if (parts.some(part => !/^[0-9a-f]{1,4}$/.test(part))) return null;
  return parts.reduce((result, part) => (result << 16n) | BigInt(parseInt(part, 16)), 0n);
}

function inV6Range(value, network, prefix) {
  const shift = BigInt(128 - prefix);
  const mask = ((1n << 128n) - 1n) ^ ((1n << shift) - 1n);
  return (value & mask) === (network & mask);
}

function isPublicIPv6(host) {
  const value = parseIPv6(host);
  if (value === null) return false;
  if (!inV6Range(value, 0x20000000000000000000000000000000n, 3)) return false;
  return !(
    inV6Range(value, 0x20010db8000000000000000000000000n, 32) ||
    inV6Range(value, 0x20010000000000000000000000000000n, 23) ||
    inV6Range(value, 0x20020000000000000000000000000000n, 16)
  );
}

function isPublicAddress(address) {
  const family = net.isIP(address);
  if (family === 4) return isPublicIPv4(address);
  if (family === 6) return isPublicIPv6(address);
  return false;
}

const BLOCKED_HOSTS = [
  'localhost', 'localhost.localdomain', 'local', 'internal', 'test',
  'invalid', 'example', 'home.arpa'
];
const DNS_CACHE_MS = 60 * 1000;
const dnsCache = new Map();

const BLOCKED_SUFFIXES = [
  '.localhost', '.local', '.internal', '.home.arpa', '.test',
  '.invalid', '.example', '.lan', '.intranet', '.onion'
];

function isBsmsHost(hostname) {
  const host = String(hostname || '').toLowerCase().replace(/\.$/, '');
  return host === 'bsms-web.com' || host.endsWith('.bsms-web.com');
}

/** Checks a URL and returns the verified public address, or throws. */
async function verifyDestination(rawUrl) {
  let url;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new BrowserError(400, 'That website address is not valid.');
  }
  if (url.protocol !== 'https:') {
    throw new BrowserError(400, 'The Browser only opens HTTPS websites.');
  }
  if (url.username || url.password) {
    throw new BrowserError(400, 'Website addresses with a user name or password are blocked.');
  }
  if (url.port && url.port !== '443') {
    throw new BrowserError(400, 'Only the standard HTTPS port is allowed.');
  }
  if (url.hostname.includes('%')) {
    throw new BrowserError(400, 'That website address is not supported.');
  }
  const host = url.hostname.toLowerCase().replace(/\.$/, '');
  if (!host) throw new BrowserError(400, 'Enter a valid website address.');
  if (isBsmsHost(host)) {
    throw new BrowserError(403, 'BSMS Web pages cannot be opened inside the Browser.');
  }
  if (BLOCKED_HOSTS.includes(host) || BLOCKED_SUFFIXES.some(suffix => host.endsWith(suffix))) {
    throw new BrowserError(403, 'Private and local website addresses are blocked.');
  }

  if (host.startsWith('[') || net.isIP(host) === 6) {
    if (!isPublicIPv6(host)) throw new BrowserError(403, 'Private and local web addresses are blocked.');
    return { url, address: host.replace(/^\[|\]$/g, ''), family: 6 };
  }
  if (/^[0-9.]+$/.test(host)) {
    if (!isPublicIPv4(host)) throw new BrowserError(403, 'Private and local website addresses are blocked.');
    return { url, address: host, family: 4 };
  }
  if (!host.includes('.')) {
    throw new BrowserError(400, 'Enter a complete website address, such as example.com.');
  }

  const cached = dnsCache.get(host);
  let answers;
  if (cached && Date.now() - cached.at < DNS_CACHE_MS) {
    answers = cached.answers;
  } else {
    try {
      answers = await dns.lookup(host, { all: true, verbatim: true });
    } catch {
      throw new BrowserError(502, 'That website address could not be found.');
    }
    if (dnsCache.size >= 500) dnsCache.delete(dnsCache.keys().next().value);
    dnsCache.set(host, { answers, at: Date.now() });
  }
  if (!answers.length) throw new BrowserError(502, 'That website address could not be found.');
  // Every answer must be public. One private answer blocks the request, so a
  // hostname cannot point at the local network.
  for (const answer of answers) {
    if (!isPublicAddress(answer.address)) {
      throw new BrowserError(403, 'Private and local website addresses are blocked.');
    }
  }
  const chosen = answers.find(answer => answer.family === 4) || answers[0];
  return { url, address: chosen.address, family: chosen.family };
}

class BrowserError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

/* ------------------------------------------------------------------ */
/* Cookie jar                                                          */
/* ------------------------------------------------------------------ */

function parseSetCookie(raw) {
  const text = String(raw || '');
  const separator = text.indexOf(';');
  const pair = separator === -1 ? text : text.slice(0, separator);
  const equals = pair.indexOf('=');
  if (equals < 1) return null;
  const name = pair.slice(0, equals).trim();
  const value = pair.slice(equals + 1).trim();
  if (!name || name.length > 256) return null;

  const cookie = { name, value, domain: null, hostOnly: true, path: '/', expires: null, secure: false, httpOnly: false, sameSite: 'lax' };
  if (separator !== -1) {
    for (const attribute of text.slice(separator + 1).split(';')) {
      const index = attribute.indexOf('=');
      const key = (index === -1 ? attribute : attribute.slice(0, index)).trim().toLowerCase();
      const attrValue = index === -1 ? '' : attribute.slice(index + 1).trim();
      if (key === 'domain' && attrValue) {
        cookie.domain = attrValue.replace(/^\./, '').toLowerCase();
        cookie.hostOnly = false;
      } else if (key === 'path' && attrValue.startsWith('/')) {
        cookie.path = attrValue;
      } else if (key === 'expires') {
        const time = Date.parse(attrValue);
        if (Number.isFinite(time)) cookie.expires = time;
      } else if (key === 'max-age') {
        const seconds = Number(attrValue);
        if (Number.isFinite(seconds)) cookie.expires = Date.now() + seconds * 1000;
      } else if (key === 'secure') {
        cookie.secure = true;
      } else if (key === 'httponly') {
        cookie.httpOnly = true;
      } else if (key === 'samesite') {
        const mode = attrValue.toLowerCase();
        if (mode === 'strict' || mode === 'lax' || mode === 'none') cookie.sameSite = mode;
      }
    }
  }
  if (Buffer.byteLength(name + value) > COOKIE_MAX_BYTES) return null;
  return cookie;
}

function domainMatches(host, cookie) {
  if (cookie.hostOnly) return host === cookie.domain;
  return host === cookie.domain || host.endsWith('.' + cookie.domain);
}

function pathMatches(path, cookie) {
  if (cookie.path === '/') return true;
  if (path === cookie.path) return true;
  return path.startsWith(cookie.path) && (cookie.path.endsWith('/') || path[cookie.path.length] === '/');
}

class CookieJar {
  constructor() {
    this.cookies = [];
  }

  set(url, setCookieHeaders) {
    const requestHost = url.hostname.toLowerCase().replace(/\.$/, '');
    for (const raw of setCookieHeaders || []) {
      const cookie = parseSetCookie(raw);
      if (!cookie) continue;
      if (!cookie.domain) {
        cookie.domain = requestHost;
        cookie.hostOnly = true;
      }
      // A response may not set a cookie for an unrelated domain.
      if (!domainMatches(requestHost, cookie)) continue;
      const expired = cookie.expires !== null && cookie.expires <= Date.now();
      this.cookies = this.cookies.filter(existing => !(
        existing.name === cookie.name &&
        existing.domain === cookie.domain &&
        existing.path === cookie.path
      ));
      if (expired || !cookie.value) continue;
      this.cookies.push(cookie);
    }
    // Keep the jar small and drop the oldest entries first.
    if (this.cookies.length > COOKIE_MAX) {
      this.cookies = this.cookies.slice(this.cookies.length - COOKIE_MAX);
    }
    if (setCookieHeaders && setCookieHeaders.length && typeof this.onChange === 'function') this.onChange();
  }

  header(url) {
    const host = url.hostname.toLowerCase().replace(/\.$/, '');
    const path = url.pathname || '/';
    const now = Date.now();
    this.cookies = this.cookies.filter(cookie => cookie.expires === null || cookie.expires > now);
    const parts = [];
    for (const cookie of this.cookies) {
      if (!domainMatches(host, cookie)) continue;
      if (!pathMatches(path, cookie)) continue;
      parts.push(cookie.name + '=' + cookie.value);
      if (parts.length >= 60) break;
    }
    return parts.join('; ');
  }
}

/* ------------------------------------------------------------------ */
/* Sessions                                                            */
/* ------------------------------------------------------------------ */

const sessions = new Map();
const tickets = new Map();

/* Saved browser state: cookies and website storage, per account. */

let browserState = null;
let stateSaveTimer = null;

function loadBrowserState() {
  if (browserState) return browserState;
  browserState = { version: 1, accounts: {} };
  try {
    const parsed = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
    if (parsed && typeof parsed === 'object' && parsed.accounts && typeof parsed.accounts === 'object') {
      browserState = { version: 1, accounts: parsed.accounts };
    }
  } catch (error) {
    if (error.code !== 'ENOENT') {
      console.error('[BSMS Web Browser] Could not read the saved browser state:', error.message);
    }
  }
  return browserState;
}

function accountState(uid) {
  const key = String(uid || 'guest').slice(0, 200);
  const state = loadBrowserState();
  let account = state.accounts[key];
  if (!account || typeof account !== 'object') {
    account = { cookies: [], storage: {} };
    state.accounts[key] = account;
  }
  if (!Array.isArray(account.cookies)) account.cookies = [];
  if (!account.storage || typeof account.storage !== 'object') account.storage = {};
  return account;
}

function flushBrowserState() {
  try {
    const state = loadBrowserState();
    const uids = Object.keys(state.accounts);
    while (uids.length > STATE_MAX_ACCOUNTS) delete state.accounts[uids.shift()];
    fs.mkdirSync(path.dirname(STATE_FILE), { recursive: true });
    const temp = STATE_FILE + '.tmp';
    fs.writeFileSync(temp, JSON.stringify(state), { mode: 0o600 });
    fs.renameSync(temp, STATE_FILE);
  } catch (error) {
    console.error('[BSMS Web Browser] Could not save the browser state:', error.message);
  }
}

function scheduleStateSave() {
  if (stateSaveTimer) return;
  stateSaveTimer = setTimeout(() => {
    stateSaveTimer = null;
    flushBrowserState();
  }, 1500);
  stateSaveTimer.unref?.();
}

function persistCookies(session) {
  if (!session || !session.jar) return;
  const now = Date.now();
  accountState(session.uid).cookies = session.jar.cookies
    .filter(cookie => cookie.expires === null || cookie.expires > now)
    .slice(-COOKIE_MAX);
  scheduleStateSave();
}

function storedStorage(uid, origin) {
  const entry = accountState(uid).storage[origin];
  if (!entry || typeof entry !== 'object') return { local: {}, session: {} };
  return {
    local: entry.local && typeof entry.local === 'object' ? entry.local : {},
    session: entry.session && typeof entry.session === 'object' ? entry.session : {}
  };
}

function bucketBytes(bucket) {
  return Object.values(bucket).reduce((total, value) => total + Buffer.byteLength(String(value)), 0);
}

function applyStorageOps(uid, origin, area, ops) {
  const account = accountState(uid);
  if (!account.storage[origin] && Object.keys(account.storage).length >= STORAGE_MAX_ORIGINS) {
    throw new BrowserError(429, 'This account has saved too many websites.');
  }
  const entry = account.storage[origin] || (account.storage[origin] = { local: {}, session: {} });
  const bucket = entry[area] && typeof entry[area] === 'object' ? entry[area] : (entry[area] = {});
  for (const op of ops) {
    if (!op || typeof op !== 'object') continue;
    if (op.kind === 'clear') {
      for (const key of Object.keys(bucket)) delete bucket[key];
      continue;
    }
    const key = String(op.key ?? '').slice(0, 512);
    if (!key) continue;
    if (op.kind === 'remove') {
      delete bucket[key];
      continue;
    }
    if (op.kind !== 'set') continue;
    const value = String(op.value ?? '');
    if (Buffer.byteLength(value) > STORAGE_MAX_VALUE_BYTES) continue;
    if (!(key in bucket) && Object.keys(bucket).length >= STORAGE_MAX_KEYS) continue;
    bucket[key] = value;
  }
  // Never let one website fill the file.
  while (bucketBytes(bucket) > STORAGE_MAX_ORIGIN_BYTES) {
    const oldest = Object.keys(bucket)[0];
    if (!oldest) break;
    delete bucket[oldest];
  }
  // And never let one account fill it either: drop the oldest website first.
  let total = 0;
  for (const entryValue of Object.values(account.storage)) {
    total += bucketBytes(entryValue.local || {}) + bucketBytes(entryValue.session || {});
  }
  while (total > ACCOUNT_STORAGE_MAX_BYTES) {
    const origins = Object.keys(account.storage);
    const oldest = origins.find(value => value !== origin) || origins[0];
    if (!oldest || origins.length < 2) break;
    const removed = account.storage[oldest];
    total -= bucketBytes(removed.local || {}) + bucketBytes(removed.session || {});
    delete account.storage[oldest];
  }
  scheduleStateSave();
}

function issueTicket(sessionToken, host) {
  const ticket = crypto.randomBytes(24).toString('base64url');
  if (tickets.size >= TICKET_MAX) tickets.delete(tickets.keys().next().value);
  tickets.set(ticket, {
    token: sessionToken,
    host: String(host || '').toLowerCase(),
    exp: Date.now() + TICKET_TTL_MS
  });
  return ticket;
}

function resolveTicket(value) {
  if (typeof value !== 'string' || !value || value.length > 200) return null;
  const ticket = tickets.get(value);
  if (!ticket) return null;
  if (Date.now() > ticket.exp) {
    tickets.delete(value);
    return null;
  }
  return ticket;
}

function createSessionToken(resolved) {
  const token = crypto.randomBytes(32).toString('base64url');
  const jar = new CookieJar();
  const now = Date.now();
  // Bring back the cookies this account had last time, so website sign-ins
  // survive a restart.
  jar.cookies = accountState(resolved.uid).cookies
    .filter(cookie => cookie && cookie.expires === null || cookie?.expires > now)
    .filter(cookie => cookie && cookie.name && cookie.domain)
    .map(cookie => ({ ...cookie }));
  const session = {
    uid: resolved.uid,
    sessionId: resolved.sessionId,
    jar,
    created: Date.now(),
    seen: Date.now()
  };
  jar.onChange = () => persistCookies(session);
  sessions.set(token, session);
  return token;
}

function getSession(token) {
  if (typeof token !== 'string' || !token || token.length > 200) return null;
  const session = sessions.get(token);
  if (!session) return null;
  if (Date.now() - session.seen > SESSION_TTL_MS) {
    sessions.delete(token);
    return null;
  }
  session.seen = Date.now();
  return session;
}

// Testing switch: allow the Browser to start without a BSMS Web account.
const OPEN_ACCESS = String(process.env.BSMS_WEB_BROWSER_OPEN || '').toLowerCase() === 'true';

const sessionSweeper = setInterval(() => {
  const now = Date.now();
  for (const [token, session] of sessions) {
    if (now - session.seen > SESSION_TTL_MS) sessions.delete(token);
  }
  for (const [ticket, entry] of tickets) {
    if (now > entry.exp || !sessions.has(entry.token)) tickets.delete(ticket);
  }
}, 60 * 1000);
sessionSweeper.unref?.();

/* ------------------------------------------------------------------ */
/* Upstream requests                                                   */
/* ------------------------------------------------------------------ */

function httpRequest(destination, options) {
  return new Promise((resolve, reject) => {
    const request = https.request(destination.url, {
      method: options.method,
      headers: options.headers,
      timeout: FETCH_TIMEOUT_MS,
      // Pin the verified address so a second DNS answer cannot send us to the
      // local network between the check and the connection.
      lookup: (_hostname, lookupOptions, callback) => {
        if (lookupOptions && lookupOptions.all) {
          return callback(null, [{ address: destination.address, family: destination.family }]);
        }
        return callback(null, destination.address, destination.family);
      }
    }, response => resolve({ request, response }));

    request.on('timeout', () => {
      request.destroy(new BrowserError(504, 'That website took too long to answer.'));
    });
    request.on('error', error => {
      reject(error instanceof BrowserError
        ? error
        : new BrowserError(502, 'That website could not be reached.'));
    });
    if (options.body) request.write(options.body);
    request.end();
  });
}

async function fetchPage(destination, method, requestHeaders, body) {
  let current = destination;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    const headers = {
      // Send the browser's own name for itself. A made-up name that does not
      // match the browser made sites treat the user as a robot.
      'user-agent': String(requestHeaders['user-agent'] || DEFAULT_USER_AGENT).replace(/HeadlessChrome/g, 'Chrome'),
      'accept': requestHeaders.accept || 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8',
      'accept-language': requestHeaders['accept-language'] || 'en-US,en;q=0.9',
      // Compression is kept on. Files that are not rewritten go to the browser
      // still compressed, so text arrives a lot smaller over a slow link. Only
      // ask for what this server can read: a page must be decoded to be
      // rewritten, and an unknown coding would arrive as garbage.
      'accept-encoding': writableEncodings(requestHeaders['accept-encoding']),
      'referer': destination.url.href,
      'origin': destination.url.origin
    };
    const cookie = destination.jar ? destination.jar.header(current.url) : '';
    if (cookie) headers.cookie = cookie;
    if (body && requestHeaders['content-type']) {
      headers['content-type'] = requestHeaders['content-type'];
      headers['content-length'] = String(body.length);
    }
    // Browser hints that some sites, Google among them, check before they
    // answer. Without them the page looks automated.
    for (const name of CLIENT_HINT_HEADERS) {
      const value = requestHeaders[name];
      if (value) headers[name] = value;
    }
    if (requestHeaders['cookie']) {
      // Keep the cookie the browser sent for this page as well as the saved jar.
    }
    if (requestHeaders.range) headers.range = requestHeaders.range;
    if (requestHeaders['if-none-match']) headers['if-none-match'] = requestHeaders['if-none-match'];
    if (requestHeaders['if-modified-since']) headers['if-modified-since'] = requestHeaders['if-modified-since'];

    const { response } = await httpRequest(current, { method, headers, body });
    if (response.headers['set-cookie'] && destination.jar) {
      destination.jar.set(current.url, response.headers['set-cookie']);
    }

    const status = response.statusCode || 502;
    if ([301, 302, 303, 307, 308].includes(status)) {
      const location = response.headers.location;
      response.resume();
      if (!location) {
        throw new BrowserError(502, 'That website sent an invalid redirect.');
      }
      const next = new URL(location, current.url);
      const verified = await verifyDestination(next.href);
      // 303, and 301/302 for a POST, become a GET on the next hop.
      if (status === 303 || ((status === 301 || status === 302) && method === 'POST')) {
        method = 'GET';
        body = null;
      }
      current = { ...verified, url: verified.url, jar: destination.jar };
      continue;
    }
    return { response, finalUrl: current.url, status };
  }
  throw new BrowserError(508, 'That website redirected too many times.');
}

function readBody(response, limit) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    response.on('data', chunk => {
      total += chunk.length;
      if (total > limit) {
        response.destroy();
        resolve(null);
        return;
      }
      chunks.push(chunk);
    });
    response.on('end', () => resolve(Buffer.concat(chunks)));
    response.on('error', reject);
  });
}

const READABLE_ENCODINGS = ['gzip', 'deflate', 'br'].concat(
  typeof zlib.zstdDecompressSync === 'function' ? ['zstd'] : []
);

// Ask upstream only for codings this server can decode.
function writableEncodings(requested) {
  const wanted = String(requested || '')
    .split(',')
    .map(part => part.trim().split(';')[0].toLowerCase())
    .filter(token => READABLE_ENCODINGS.includes(token));
  return wanted.length ? wanted.join(', ') : 'gzip, deflate, br';
}

function decodeBody(buffer, encoding) {
  const type = String(encoding || '').toLowerCase();
  try {
    if (type === 'gzip' || type === 'x-gzip') return zlib.gunzipSync(buffer);
    if (type === 'deflate') return zlib.inflateSync(buffer);
    if (type === 'br') return zlib.brotliDecompressSync(buffer);
    if (type === 'zstd' && typeof zlib.zstdDecompressSync === 'function') {
      return zlib.zstdDecompressSync(buffer);
    }
    if (type && !READABLE_ENCODINGS.includes(type)) return null;
  } catch {
    return null;
  }
  return buffer;
}

/* ------------------------------------------------------------------ */
/* Rewriting                                                           */
/* ------------------------------------------------------------------ */

function proxyUrlFor(absoluteUrl, token) {
  return PAGE_PATH + '?url=' + encodeURIComponent(absoluteUrl) + '&token=' + encodeURIComponent(token);
}

function absoluteUrl(raw, base) {
  const value = String(raw || '').trim();
  if (!value) return null;
  if (/^(#|data:|blob:|mailto:|tel:|javascript:|about:|sms:)/i.test(value)) return null;
  try {
    const url = new URL(value, base);
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
    return url;
  } catch {
    return null;
  }
}

function rewriteCss(css, base, token) {
  const rewrite = raw => {
    const value = String(raw || '').trim();
    if (!value || value.startsWith('#') || /^(data:|blob:)/i.test(value)) return value;
    const url = absoluteUrl(value, base);
    if (!url) return value;
    return proxyUrlFor(url.href, token);
  };
  let output = css.replace(
    /url\(\s*(?:"([^"]*)"|'([^']*)'|([^)]*?))\s*\)/gi,
    (_match, doubleQuoted, singleQuoted, bare) => 'url("' + rewrite(doubleQuoted ?? singleQuoted ?? bare) + '")'
  );
  output = output.replace(
    /@import\s+(?:"([^"]+)"|'([^']+)')/gi,
    (_match, doubleQuoted, singleQuoted) => '@import url("' + rewrite(doubleQuoted ?? singleQuoted) + '")'
  );
  return output;
}

function rewriteSrcset(value, base, token) {
  return String(value).split(/,(?=\s*(?:https?:|\/\/|\/|\.\/|\.\.\/|data:))/i).map(part => {
    const match = part.trim().match(/^(\S+)(\s+.*)?$/);
    if (!match) return part;
    if (/^data:/i.test(match[1])) return part.trim();
    const url = absoluteUrl(match[1], base);
    return (url ? proxyUrlFor(url.href, token) : match[1]) + (match[2] || '');
  }).join(', ');
}

const DEFAULT_USER_AGENT = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const CLIENT_HINT_HEADERS = [
  'sec-ch-ua', 'sec-ch-ua-mobile', 'sec-ch-ua-platform', 'sec-fetch-dest',
  'sec-fetch-mode', 'sec-fetch-site', 'sec-fetch-user', 'dpr', 'device-memory'
];

const REWRITE_ATTRIBUTES = ['href', 'src', 'action', 'formaction', 'poster', 'data', 'data-src', 'data-original', 'data-lazy-src'];
const REMOVE_ATTRIBUTES = ['integrity', 'crossorigin', 'nonce', 'srcdoc', 'autofocus', 'ping'];

function clientScript(baseUrl, token, storage) {
  const base = JSON.stringify(baseUrl);
  const tokenJson = JSON.stringify(token);
  const pagePath = JSON.stringify(PAGE_PATH);
  const seed = JSON.stringify(storage || { local: {}, session: {} }).replace(/</g, '\\u003c');
  const originJson = JSON.stringify(new URL(baseUrl).origin);
  return `(function(){
"use strict";
var BASE=${base},TOKEN=${tokenJson},PAGE=${pagePath},ORIGIN=${originJson},SEED=${seed};
var PROXY=window.location.origin+PAGE;
/* Website storage. A sandboxed page has no origin of its own, so the browser's
   own localStorage throws. Keep the data in memory and send every change to the
   Browser page, which saves it on the server per website. */
(function(){
  function seedFor(areaName){
    var area=SEED[areaName];
    return area&&typeof area==="object"?area:{};
  }
  function makeArea(areaName){
    var store=Object.create(null);
    var initial=seedFor(areaName);
    for(var key in initial){
      if(Object.prototype.hasOwnProperty.call(initial,key))store[key]=String(initial[key]);
    }
    function sync(ops){
      try{window.parent.postMessage({type:"bsms-browser-storage",origin:ORIGIN,area:areaName==="local"?"localStorage":"sessionStorage",ops:ops},"*");}catch(e){}
    }
    var api={
      getItem:function(key){key=String(key);return Object.prototype.hasOwnProperty.call(store,key)?store[key]:null;},
      setItem:function(key,value){key=String(key);store[key]=String(value);sync([{kind:"set",key:key,value:store[key]}]);},
      removeItem:function(key){key=String(key);if(Object.prototype.hasOwnProperty.call(store,key)){delete store[key];sync([{kind:"remove",key:key}]);}},
      clear:function(){store=Object.create(null);sync([{kind:"clear"}]);},
      key:function(index){var keys=Object.keys(store);return index>=0&&index<keys.length?keys[index]:null;}
    };
    Object.defineProperty(api,"length",{configurable:true,get:function(){return Object.keys(store).length;}});
    return new Proxy(api,{
      get:function(target,property){
        if(property in target){var value=target[property];return typeof value==="function"?value.bind(target):value;}
        if(typeof property!=="string")return undefined;
        return Object.prototype.hasOwnProperty.call(store,property)?store[property]:undefined;
      },
      set:function(target,property,value){if(typeof property==="string")return target.setItem(property,value),true;return true;},
      deleteProperty:function(target,property){if(typeof property==="string")target.removeItem(property);return true;},
      has:function(target,property){return (property in target)||Object.prototype.hasOwnProperty.call(store,String(property));},
      ownKeys:function(){return Object.keys(store);},
      getOwnPropertyDescriptor:function(target,property){
        if(Object.prototype.hasOwnProperty.call(store,String(property))){
          return {value:store[String(property)],enumerable:true,configurable:true,writable:true};
        }
        return undefined;
      }
    });
  }
  var local=makeArea("local"),session=makeArea("session");
  try{Object.defineProperty(window,"localStorage",{configurable:true,get:function(){return local;}});}catch(e){}
  try{Object.defineProperty(window,"sessionStorage",{configurable:true,get:function(){return session;}});}catch(e){}
})();
function toProxy(raw){
  var value=String(raw==null?"":raw);
  if(/^(#|data:|blob:|mailto:|tel:|javascript:|about:)/i.test(value))return value;
  if(value.indexOf(PROXY+"?")===0)return value;
  var target;
  try{target=new URL(value,BASE).href;}catch(e){return value;}
  if(!/^https?:/i.test(target))return value;
  return PROXY+"?url="+encodeURIComponent(target)+"&token="+encodeURIComponent(TOKEN);
}
function realUrl(){
  try{
    var here=new URL(window.location.href);
    var inner=here.searchParams.get("url");
    if(here.origin+PAGE===here.origin+here.pathname&&inner)return inner;
  }catch(e){}
  return window.location.href;
}
function report(mode){
  try{window.parent.postMessage({type:"bsms-browser-location",url:realUrl(),mode:mode||"push"},"*");}catch(e){}
}
var nativeFetch=window.fetch?window.fetch.bind(window):null;
if(nativeFetch){
  var NativeRequest=window.Request;
  window.fetch=function(input,init){
    try{
      if(input instanceof NativeRequest){
        return nativeFetch(new NativeRequest(toProxy(input.url),input),init);
      }
      return nativeFetch(toProxy(input),init);
    }catch(e){return nativeFetch(input,init);}
  };
  window.Request=(function(Native){
    function Wrapped(input,init){return new Native(toProxy(input instanceof Native?input.url:input),init);}
    Wrapped.prototype=Native.prototype;
    Object.setPrototypeOf(Wrapped,Native);
    return Wrapped;
  })(NativeRequest);
}
if(window.XMLHttpRequest){
  var nativeOpen=window.XMLHttpRequest.prototype.open;
  window.XMLHttpRequest.prototype.open=function(method,url){
    var args=Array.prototype.slice.call(arguments);
    args[1]=toProxy(url);
    return nativeOpen.apply(this,args);
  };
}
if(window.EventSource){
  var NativeEventSource=window.EventSource;
  window.EventSource=(function(Native){
    function Wrapped(url,config){return new Native(toProxy(url),config);}
    Wrapped.prototype=Native.prototype;
    Object.setPrototypeOf(Wrapped,Native);
    return Wrapped;
  })(NativeEventSource);
}
if(window.history){
  var nativePush=window.history.pushState.bind(window.history);
  var nativeReplace=window.history.replaceState.bind(window.history);
  window.history.pushState=function(state,title,url){
    var result=url==null?nativePush(state,title):nativePush(state,title,toProxy(url));
    report("push");
    return result;
  };
  window.history.replaceState=function(state,title,url){
    var result=url==null?nativeReplace(state,title):nativeReplace(state,title,toProxy(url));
    report("replace");
    return result;
  };
  window.addEventListener("popstate",function(){report("replace");});
  window.addEventListener("hashchange",function(){report("replace");});
}
window.addEventListener("DOMContentLoaded",function(){report("replace");});
report("replace");
})();`;
}

function rewriteHtml(html, pageUrl, token, storage) {
  const $ = cheerio.load(html);
  $('base, object, embed, portal').remove();
  $('meta').each((_index, element) => {
    const equiv = String($(element).attr('http-equiv') || '').toLowerCase();
    if (equiv === 'refresh' || equiv === 'content-security-policy') $(element).remove();
  });

  $('*').each((_index, element) => {
    const node = $(element);
    for (const attribute of REMOVE_ATTRIBUTES) node.removeAttr(attribute);
    for (const attribute of REWRITE_ATTRIBUTES) {
      const raw = node.attr(attribute);
      if (raw === undefined) continue;
      if (raw.startsWith('#')) continue;
      const url = absoluteUrl(raw, pageUrl);
      if (!url) {
        if (/^\s*(javascript:|mailto:|tel:|data:|blob:)/i.test(raw)) continue;
        node.removeAttr(attribute);
        continue;
      }
      node.attr(attribute, proxyUrlFor(url.href, token));
    }
    for (const attribute of ['srcset', 'data-srcset']) {
      const raw = node.attr(attribute);
      if (raw) node.attr(attribute, rewriteSrcset(raw, pageUrl, token));
    }
    const style = node.attr('style');
    if (style) node.attr('style', rewriteCss(style, pageUrl, token));
    if (element.tagName === 'a') node.attr('rel', 'noreferrer noopener');
  });

  $('style').each((_index, element) => {
    const node = $(element);
    const css = node.html();
    if (css) node.text(rewriteCss(css, pageUrl, token));
  });

  const injection = '<script>' + clientScript(pageUrl, token, storage) + '</script>';
  if ($('head').length) {
    $('head').prepend(injection);
  } else {
    $.root().prepend(injection);
  }
  return '<!DOCTYPE html>' + $.html();
}

/* ------------------------------------------------------------------ */
/* Responses                                                           */
/* ------------------------------------------------------------------ */

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, character => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  })[character]);
}

// Pages and stylesheets are rewritten here, so they are plain text on the way
// out. Compress them again: a rewritten page is often a few hundred KB.
function sendText(res, text) {
  const body = Buffer.from(text, 'utf8');
  const accept = String((res.req && res.req.headers && res.req.headers['accept-encoding']) || '');
  if (body.length > 1024 && /\bgzip\b/i.test(accept)) {
    const zipped = zlib.gzipSync(body);
    res.setHeader('Content-Encoding', 'gzip');
    res.setHeader('Vary', 'Accept-Encoding');
    res.setHeader('Content-Length', String(zipped.length));
    return res.send(zipped);
  }
  res.setHeader('Content-Length', String(body.length));
  return res.send(body);
}

function sendMessagePage(res, status, title, detail) {
  res.status(status).type('html').send(`<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title>
<style>
:root{color-scheme:dark}
html,body{margin:0;min-height:100%;background:#08080b;color:#fff;
font:16px/1.6 -apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif}
main{max-width:36rem;margin:0 auto;padding:14vh 1.5rem;text-align:center}
.mark{font-size:2.6rem;color:#ff7183;line-height:1}
h1{font-size:1.5rem;margin:1rem 0 .5rem}
p{color:#a0a0aa;margin:.4rem 0}
a{color:#ff7183}
</style></head><body><main>
<div class="mark">⊘</div>
<h1>${escapeHtml(title)}</h1>
<p>${escapeHtml(detail)}</p>
</main></body></html>`);
}

const PASS_HEADERS = [
  'content-type', 'content-length', 'content-range', 'accept-ranges',
  'content-disposition', 'etag', 'last-modified', 'expires',
  'content-encoding', 'vary'
];

/* ------------------------------------------------------------------ */
/* Routes                                                              */
/* ------------------------------------------------------------------ */

// Extra website origins for the Browser, for example preview deployments or a
// new custom domain. Comma-separated, full origins only.
const EXTRA_ORIGINS = new Set(
  String(process.env.BSMS_WEB_BROWSER_ORIGINS || '')
    .split(',')
    .map(value => value.trim().replace(/\/+$/, ''))
    .filter(Boolean)
);

function isAllowedOrigin(origin) {
  if (!origin) return true;
  if (EXTRA_ORIGINS.has(origin)) return true;
  try {
    const url = new URL(origin);
    const host = url.hostname.toLowerCase();
    return host === 'bsms-web.com' ||
      host.endsWith('.bsms-web.com') ||
      host.endsWith('.vercel.app') ||
      host === 'localhost' || host === '127.0.0.1';
  } catch {
    return false;
  }
}

export function mountBrowserProxy(app, { resolveSession, allowedOrigins } = {}) {
  if (OPEN_ACCESS) {
    console.warn('[BSMS Web Browser] TESTING: account sign-in is OFF (BSMS_WEB_BROWSER_OPEN=true).');
  }
  const sessionLimiter = rateLimit({
    windowMs: 60 * 1000,
    limit: 20,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    message: { success: false, error: 'Too many Browser sign-ins. Please wait a moment.' }
  });
  // A single page can ask for a few hundred files, so this limit is high on
  // purpose. It only stops abuse, not normal browsing.
  const pageLimiter = rateLimit({
    windowMs: 60 * 1000,
    limit: 6000,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    message: { success: false, error: 'Too many Browser requests. Please wait a moment.' }
  });

  const router = express.Router();

  router.use((req, res, next) => {
    const origin = req.get('origin') || '';
    const isPageRequest = req.path === '/page' || req.path.startsWith('/page/');
    // A page inside the sandboxed iframe has an opaque origin, so its scripts
    // send `Origin: null`. Those requests are page and asset requests, already
    // authorized by the Browser token in the URL.
    if (origin === 'null') {
      if (!isPageRequest) {
        return res.status(403).json({ success: false, error: 'Origin is not allowed.' });
      }
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader('Vary', 'Origin');
    } else if (origin) {
      const allowed = isAllowedOrigin(origin) || (allowedOrigins && allowedOrigins.has(origin));
      if (!allowed) return res.status(403).json({ success: false, error: 'Origin is not allowed.' });
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
    }
    if (req.method === 'OPTIONS') {
      res.setHeader('Access-Control-Allow-Methods', 'GET, HEAD, POST, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-Session-ID');
      res.setHeader('Access-Control-Max-Age', '86400');
      return res.status(204).end();
    }
    // No X-Content-Type-Options here: it would also hit images, fonts and media,
    // and the browser would then refuse a file whose type is a little wrong.
    // Same-origin keeps the referer for the page's own requests, which is how a
    // stray relative file finds its website again. Requests to other websites
    // send no referer.
    res.setHeader('Referrer-Policy', 'same-origin');
    return next();
  });

  // The session id comes in the body or in X-Session-ID. A body-only request
  // needs no CORS preflight, which keeps the first request fast.
  const sessionBody = express.text({ type: () => true, limit: '2kb' });
  router.post('/session', sessionLimiter, sessionBody, (req, res) => {
    let bodySessionId = '';
    if (typeof req.body === 'string' && req.body) {
      try { bodySessionId = String(JSON.parse(req.body)?.sessionId || ''); } catch { bodySessionId = ''; }
    }
    let sessionId = (req.get('x-session-id') || bodySessionId || '').trim();
    // TESTING ONLY: with BSMS_WEB_BROWSER_OPEN=true the Browser starts without a
    // BSMS Web sign-in. Leave this unset in production.
    if (OPEN_ACCESS) {
      const token = createSessionToken({ uid: 'browser-test', sessionId: sessionId || 'browser-test' });
      return res.json({ success: true, token, expiresIn: SESSION_TTL_MS, open: true });
    }
    if (!sessionId || sessionId.length > 300) {
      return res.status(401).json({ success: false, error: 'Sign in to your BSMS Web account first.' });
    }
    const resolved = typeof resolveSession === 'function' ? resolveSession(sessionId) : null;
    if (!resolved) {
      return res.status(401).json({ success: false, error: 'Sign in to your BSMS Web account first.' });
    }
    const token = createSessionToken({ uid: resolved.uid, sessionId });
    return res.json({ success: true, token, expiresIn: SESSION_TTL_MS });
  });

  async function handlePage(req, res) {
    // `t` is a page ticket bound to one website host. Subresources use `token`
    // and carry the same ticket, so both names are accepted for it. `token`
    // still works as a session token for older Browser pages.
    const ticketValue = String(req.query.t || '') || String(req.query.token || '');
    const ticket = resolveTicket(ticketValue);
    const token = ticket ? ticket.token : String(req.query.token || '');
    const session = getSession(token);
    const key = ticket ? ticketValue : token;
    if (!session) {
      return sendMessagePage(res, 401, 'Your Browser session ended',
        'Reload the page or sign in again to continue browsing.');
    }

    const raw = String(req.query.url || '');
    let destination;
    try {
      destination = await verifyDestination(raw);
    } catch (error) {
      if (error instanceof BrowserError) {
        return sendMessagePage(res, error.status, 'This page cannot be opened', error.message);
      }
      return sendMessagePage(res, 502, 'This page cannot be opened', 'The website did not answer.');
    }
    destination.jar = session.jar;

    const method = String(req.method || 'GET').toUpperCase();
    let body = null;
    if (method === 'POST') {
      body = Buffer.isBuffer(req.body) ? req.body : null;
      if (!body) body = Buffer.alloc(0);
      if (body.length > MAX_FORM_BYTES) {
        return sendMessagePage(res, 413, 'That form is too large',
          'The Browser limits form submissions to ' + Math.round(MAX_FORM_BYTES / (1024 * 1024)) + ' MB.');
      }
    }

    res.setHeader('Cache-Control', 'no-store');

    try {
      const { response, finalUrl, status } = await fetchPage(destination, method, req.headers, body);
      const type = String(response.headers['content-type'] || 'application/octet-stream').toLowerCase();
      const isHtml = type.includes('text/html') || type.includes('application/xhtml+xml');
      const isCss = type.includes('text/css');
      const isText = type.startsWith('text/plain');

      if (!isHtml && !isCss && !isText) {
        for (const name of PASS_HEADERS) {
          const value = response.headers[name];
          if (value) res.setHeader(name, value);
        }
        res.setHeader('Cache-Control', 'private, max-age=300');
        if (/image\/svg/i.test(type)) {
          res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; sandbox");
        }
        res.status(status);
        if (method === 'HEAD') {
          response.resume();
          return res.end();
        }
        // Stream straight through. No size cap on assets, images, media or files.
        return response.pipe(res);
      }

      const limit = MAX_HTML_BYTES;
      const rawBody = method === 'HEAD' ? Buffer.alloc(0) : await readBody(response, limit);
      if (rawBody === null) {
        return sendMessagePage(res, 413, 'That page is too large',
          'The Browser limits pages to ' + Math.round(limit / (1024 * 1024)) + ' MB.');
      }
      const decoded = decodeBody(rawBody, response.headers['content-encoding']);
      if (decoded === null) {
        return sendMessagePage(res, 502, 'This page cannot be opened',
          'The website sent a response the Browser could not read.');
      }

      const charsetMatch = type.match(/charset=([^;]+)/);
      const charset = charsetMatch ? charsetMatch[1].trim().toLowerCase() : 'utf-8';
      let text;
      try {
        text = new TextDecoder(charset === 'iso-8859-1' ? 'windows-1252' : charset).decode(decoded);
      } catch {
        text = decoded.toString('utf8');
      }

      if (isHtml) {
        const html = rewriteHtml(text, finalUrl.href, key, storedStorage(session.uid, finalUrl.origin));
        res.setHeader('Content-Type', 'text/html; charset=utf-8');
        // The iframe is sandboxed, so 'self' matches nothing. Name the sources
        // instead. The page's own files come back from this API, which can be
        // https in production and http on a local machine, so add that address
        // exactly as the browser sees it.
        const apiHost = String(req.get('host') || '').replace(/[^a-zA-Z0-9.:\-\[\]]/g, '');
        const apiScheme = String(req.protocol || 'http').replace(/[^a-z]/gi, '') || 'http';
        const apiOrigin = apiHost ? `${apiScheme}://${apiHost}` : 'https:';
        // Plain http is listed too. A local API serves pages over http, and
        // scripts add image addresses at run time that cannot be rewritten.
        // Over https the browser blocks those as mixed content anyway.
        res.setHeader('Content-Security-Policy', [
          `default-src ${apiOrigin} https: http: data: blob:`,
          `script-src ${apiOrigin} https: http: 'unsafe-inline' 'unsafe-eval' data: blob:`,
          `style-src ${apiOrigin} https: http: 'unsafe-inline'`,
          `img-src ${apiOrigin} https: http: data: blob:`,
          `font-src ${apiOrigin} https: http: data:`,
          `media-src ${apiOrigin} https: http: data: blob:`,
          `connect-src ${apiOrigin} * data: blob:`,
          `form-action ${apiOrigin} https: http:`,
          `frame-src ${apiOrigin} https: http:`,
          "object-src 'none'",
          "base-uri 'none'",
          // Only BSMS Web pages may frame a Browser page.
          ["frame-ancestors 'self' https://bsms-web.com https://*.bsms-web.com https://*.vercel.app http://127.0.0.1:* http://localhost:*",
            ...EXTRA_ORIGINS].join(' ')
        ].join('; '));
        res.setHeader('Cache-Control', 'no-store');
        res.status(status);
        return method === 'HEAD' ? res.end() : sendText(res, html);
      }

      if (isCss) {
        res.setHeader('Content-Type', 'text/css; charset=utf-8');
        res.setHeader('Cache-Control', 'private, max-age=300');
        res.status(status);
        return method === 'HEAD' ? res.end() : sendText(res, rewriteCss(text, finalUrl.href, key));
      }

      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; sandbox");
      res.status(status);
      return method === 'HEAD' ? res.end() : res.send(
        '<!DOCTYPE html><meta charset="utf-8"><pre style="white-space:pre-wrap;font:14px/1.6 ui-monospace,monospace;padding:1.5rem">' +
        escapeHtml(text) + '</pre>'
      );
    } catch (error) {
      const status = error instanceof BrowserError ? error.status : 502;
      const message = error instanceof BrowserError
        ? error.message
        : 'The website did not answer. Try again in a moment.';
      if (!res.headersSent) return sendMessagePage(res, status, 'This page cannot be opened', message);
      return res.end();
    }
  }

  router.get('/page', pageLimiter, handlePage);
  router.head('/page', pageLimiter, handlePage);
  router.post('/page', pageLimiter, express.raw({ type: () => true, limit: MAX_FORM_BYTES }), handlePage);

  // A ticket is a short key for one website host. The Browser asks for one
  // before it loads a page, so the session token never reaches the website.
  const ticketBody = express.text({ type: () => true, limit: '4kb' });
  router.post('/ticket', pageLimiter, ticketBody, async (req, res) => {
    let body = null;
    try { body = JSON.parse(typeof req.body === 'string' ? req.body : ''); } catch { body = null; }
    if (!body || typeof body !== 'object') {
      return res.status(400).json({ success: false, error: 'That request is not valid.' });
    }
    const sessionToken = String(body.token || '');
    if (!getSession(sessionToken)) {
      return res.status(401).json({ success: false, error: 'Your Browser session ended. Reload the page.' });
    }
    let host;
    try {
      const destination = await verifyDestination(String(body.url || ''));
      host = destination.url.hostname.toLowerCase();
    } catch (error) {
      const status = error instanceof BrowserError ? error.status : 400;
      return res.status(status).json({
        success: false,
        error: error instanceof BrowserError ? error.message : 'That website address is not valid.'
      });
    }
    const ticket = issueTicket(sessionToken, host);
    return res.json({ success: true, ticket, host, expiresIn: TICKET_TTL_MS });
  });

  // Website localStorage and sessionStorage changes for the signed-in account.
  const storageBody = express.text({ type: () => true, limit: '3mb' });
  router.post('/storage', pageLimiter, storageBody, (req, res) => {
    let body = null;
    try { body = JSON.parse(typeof req.body === 'string' ? req.body : ''); } catch { body = null; }
    if (!body || typeof body !== 'object') {
      return res.status(400).json({ success: false, error: 'That request is not valid.' });
    }
    const session = getSession(String(body.token || ''));
    if (!session) {
      return res.status(401).json({ success: false, error: 'Your Browser session ended. Reload the page.' });
    }
    let origin = '';
    try {
      const parsed = new URL(String(body.origin || ''));
      if (parsed.protocol === 'https:' && parsed.origin === String(body.origin)) origin = parsed.origin;
    } catch {
      origin = '';
    }
    if (!origin) {
      return res.status(400).json({ success: false, error: 'That website origin is not valid.' });
    }
    const area = body.area === 'localStorage' ? 'local' : body.area === 'sessionStorage' ? 'session' : '';
    if (!area) {
      return res.status(400).json({ success: false, error: 'That storage type is not valid.' });
    }
    const ops = Array.isArray(body.ops) ? body.ops.slice(0, STORAGE_MAX_OPS) : [];
    try {
      applyStorageOps(session.uid, origin, area, ops);
    } catch (error) {
      return res.status(error instanceof BrowserError ? error.status : 400)
        .json({ success: false, error: error instanceof BrowserError ? error.message : 'The website storage could not be saved.' });
    }
    return res.json({ success: true });
  });

  router.use((_req, res) => res.status(404).json({ success: false, error: 'Not found.' }));

  app.use('/v1/browser', router);
  return router;
}

// A page often asks for its own files with a relative address, such as
// /static/app.js, or with an address built from the page location. Such a
// request reaches this server as a plain path, not as a Browser page call.
// When the referer names a Browser page, this resolves the address against that
// page's website and hands it to the normal page route.
export function mountBrowserFallback(app) {
  app.use((req, res, next) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') return next();
    if (req.path.startsWith('/v1/')) return next();
    const referer = req.get('referer');
    if (!referer) return next();
    let ref;
    try {
      ref = new URL(referer);
    } catch {
      return next();
    }
    if (ref.host !== req.get('host')) return next();
    if (ref.pathname !== PAGE_PATH) return next();
    const siteUrl = ref.searchParams.get('url');
    const ticketValue = ref.searchParams.get('t') || ref.searchParams.get('token');
    if (!siteUrl || !ticketValue) return next();
    let target;
    try {
      target = new URL(req.originalUrl, siteUrl);
    } catch {
      return next();
    }
    if (!/^https?:$/i.test(target.protocol)) return next();
    req.url = PAGE_PATH + '?url=' + encodeURIComponent(target.href) +
      '&token=' + encodeURIComponent(ticketValue);
    return app.handle(req, res, next);
  });
}

export const browserProxyInternals = {
  parseSetCookie,
  CookieJar,
  isPublicAddress,
  rewriteCss,
  rewriteSrcset,
  rewriteHtml,
  verifyDestination,
  BrowserError
};
