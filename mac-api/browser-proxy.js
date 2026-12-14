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

// Daily data limit for the Browser, per account. The count covers the bytes the
// API sends to the browser. It resets at midnight Eastern time, which is 5:00
// UTC in summer and 5:00 UTC in winter only if the offset is not applied, so the
// reset hour is worked out from the New York offset on the day itself.
const DAILY_LIMIT_BYTES = Math.max(0, Math.round(
  Number.parseFloat(process.env.BSMS_WEB_BROWSER_DAILY_LIMIT_GB || '5') * 1024 * 1024 * 1024));
const USAGE_TZ = 'America/New_York';

function newYorkOffsetMs(ts) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: USAGE_TZ, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit'
  }).formatToParts(new Date(ts));
  const get = type => Number(parts.find(part => part.type === type)?.value || 0);
  const asUtc = Date.UTC(get('year'), get('month') - 1, get('day'), get('hour'), get('minute'), get('second'));
  return asUtc - ts;
}

// The key for one day. Every moment between midnight and midnight in New York
// gives the same key, so a saved count belongs to exactly one day.
function usageDay(ts) {
  const shifted = new Date(ts + newYorkOffsetMs(ts));
  return shifted.toISOString().slice(0, 10);
}

// The next midnight in New York, as a timestamp. The offset is measured on that
// day, so a daylight saving change cannot move the reset.
function nextUsageReset(ts) {
  const now = new Date(ts + newYorkOffsetMs(ts));
  const midnightAsUtc = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1);
  const firstTry = midnightAsUtc - newYorkOffsetMs(midnightAsUtc);
  return midnightAsUtc - newYorkOffsetMs(firstTry);
}

function usageFor(uid) {
  // Add what was counted in the last second, so the number a user sees is the
  // number the limit is checked against.
  const pending = usagePending.get(uid) || 0;
  if (pending) {
    usagePending.delete(uid);
    addUsage(uid, pending);
  }
  const today = usageDay(Date.now());
  const account = accountState(uid);
  let used = 0;
  if (account.usage && account.usage.day === today) used = Number(account.usage.bytes) || 0;
  const limit = DAILY_LIMIT_BYTES;
  return {
    day: today,
    used,
    limit,
    remaining: Math.max(0, limit - used),
    percent: limit > 0 ? Math.min(100, (used / limit) * 100) : 0,
    over: limit > 0 && used >= limit,
    resetsAt: new Date(nextUsageReset(Date.now())).toISOString(),
    timezone: USAGE_TZ,
    enabled: limit > 0
  };
}

function addUsage(uid, bytes) {
  if (!(bytes > 0)) return;
  const today = usageDay(Date.now());
  const account = accountState(uid);
  if (!account.usage || account.usage.day !== today || typeof account.usage.bytes !== 'number') {
    account.usage = { day: today, bytes: 0 };
  }
  account.usage.bytes += bytes;
  account.usage.saved = Date.now();
  scheduleStateSave();
}

// The bytes the browser receives. A compressed body is sent as it arrived, so
// its Buffer length is what crosses the network.
function wireBytes(data) {
  if (data === null || data === undefined) return 0;
  if (typeof data === 'string') return Buffer.byteLength(data);
  if (Buffer.isBuffer(data)) return data.length;
  if (ArrayBuffer.isView(data)) return data.byteLength;
  return 0;
}

// Accumulate for at most one second, so a page with many small files does not
// write the usage file for every file.
const usagePending = new Map();
let usageFlushTimer = null;
function trackBytes(uid, bytes) {
  if (!uid || !(bytes > 0)) return;
  usagePending.set(uid, (usagePending.get(uid) || 0) + bytes);
  if (usageFlushTimer) return;
  usageFlushTimer = setTimeout(() => {
    usageFlushTimer = null;
    for (const [key, value] of usagePending) addUsage(key, value);
    usagePending.clear();
  }, 1000);
  usageFlushTimer.unref?.();
}

function flushUsage() {
  clearTimeout(usageFlushTimer);
  usageFlushTimer = null;
  for (const [key, value] of usagePending) addUsage(key, value);
  usagePending.clear();
}

// Add the counted bytes before answering. The limit is checked against a
// number that already includes this response, so the user stops at the limit
// and does not pass it by one file.
function settleUsage(session) {
  const pending = usagePending.get(session.uid) || 0;
  if (!pending) return;
  usagePending.delete(session.uid);
  addUsage(session.uid, pending);
}

function countDownload(session, res) {
  const write = res.write.bind(res);
  const end = res.end.bind(res);
  res.write = (chunk, ...rest) => {
    trackBytes(session.uid, wireBytes(chunk));
    return write(chunk, ...rest);
  };
  res.end = (chunk, ...rest) => {
    trackBytes(session.uid, wireBytes(chunk));
    return end(chunk, ...rest);
  };
}

function usageExceededPage(res, usage) {
  return sendMessagePage(res, 429, 'Your daily data limit is used up',
    'You used ' + formatBytes(usage.used) + ' of your ' + formatBytes(usage.limit) +
    ' limit today. Your data allowance starts again at midnight Eastern time. You can check it in the Usage button in the Browser toolbar.');
}

function formatBytes(bytes) {
  const value = Number(bytes) || 0;
  if (value >= 1024 * 1024 * 1024) return (value / (1024 * 1024 * 1024)).toFixed(2).replace(/\.?0+$/, '') + ' GB';
  if (value >= 1024 * 1024) return (value / (1024 * 1024)).toFixed(1).replace(/\.0$/, '') + ' MB';
  if (value >= 1024) return Math.round(value / 1024) + ' KB';
  return Math.round(value) + ' B';
}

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
// The Browser looks sites up with Cloudflare's 1.1.1.3 resolver. It also
// refuses known malware and phishing names. The Mac keeps its own DNS.
const DNS_SERVERS = ['1.1.1.3', '1.0.0.3'];
const dnsResolver = new dns.Resolver();
dnsResolver.setServers(DNS_SERVERS);

// A name with no record is simply not found. A resolver that cannot be reached
// falls back to the Mac's own resolver, so a local network problem does not
// stop the Browser.
function resolveFamily(host, method, family) {
  return dnsResolver[method](host)
    .then(list => ({ answers: list.map(address => ({ address, family })), error: null }))
    .catch(error => {
      const code = String((error && error.code) || '');
      const missing = code === 'ENOTFOUND' || code === 'ENODATA';
      return { answers: [], error: missing ? null : error };
    });
}

async function resolveAnswers(host) {
  const [v4, v6] = await Promise.all([
    resolveFamily(host, 'resolve4', 4),
    resolveFamily(host, 'resolve6', 6)
  ]);
  const answers = [...v4.answers, ...v6.answers];
  if (answers.length) return answers;
  if (v4.error || v6.error) return dns.lookup(host, { all: true, verbatim: true });
  return [];
}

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
      answers = await resolveAnswers(host);
    } catch {
      throw new BrowserError(502,
        'The DNS server did not find this website. Check the address for a spelling mistake.',
        'This page could not be reached');
    }
    if (dnsCache.size >= 500) dnsCache.delete(dnsCache.keys().next().value);
    dnsCache.set(host, { answers, at: Date.now() });
  }
  if (!answers.length) {
    throw new BrowserError(502,
      'The DNS server did not find this website. Check the address for a spelling mistake.',
      'This page could not be reached');
  }
  // The Browser's resolver answers a blocked name with an empty address.
  if (answers.some(answer => answer.address === '0.0.0.0' || answer.address === '::')) {
    throw new BrowserError(403,
      'The DNS server did not resolve its IP address. The site may be blocked because of malware or phishing.',
      'This page could not be reached');
  }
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

/**
 * The reason a framed page may not load, or null when it may.
 * A site the Browser's DNS filter refuses would otherwise open a blank frame.
 */
export async function frameBlockReason(rawUrl) {
  if (!rawUrl) return null;
  try {
    await verifyDestination(String(rawUrl));
    return null;
  } catch (error) {
    if (!(error instanceof BrowserError)) return null;
    return { message: error.message, status: error.status };
  }
}

class BrowserError extends Error {
  constructor(status, message, title) {
    super(message);
    this.status = status;
    this.title = title || '';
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
  // The daily data count. It is kept here so it survives a restart.
  if (!account.usage || typeof account.usage !== 'object') account.usage = { day: '', bytes: 0 };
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

function issueTicket(sessionToken, host, uid) {
  const ticket = crypto.randomBytes(24).toString('base64url');
  if (tickets.size >= TICKET_MAX) tickets.delete(tickets.keys().next().value);
  tickets.set(ticket, {
    token: sessionToken,
    uid: String(uid || ''),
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

/* A ticket for the connection server. The Browser frame that loads a website
 * carries one in its address. It names the account, so the bytes that the
 * connection server sends to that frame are counted for the account. It must
 * live as long as an open tab, which can be much longer than a page ticket, so
 * it is renewed while the Browser page is open. */
const STREAM_TICKET_TTL_MS = 12 * 60 * 60 * 1000;
const STREAM_TICKET_MAX = 3000;
const streamTickets = new Map();

function issueStreamTicket(uid) {
  const ticket = crypto.randomBytes(18).toString('base64url');
  if (streamTickets.size >= STREAM_TICKET_MAX) streamTickets.delete(streamTickets.keys().next().value);
  streamTickets.set(ticket, { uid: String(uid || ''), exp: Date.now() + STREAM_TICKET_TTL_MS });
  return ticket;
}

// The account for one connection ticket, or '' when it is not valid.
// `renew` gives the ticket a new end time, so a tab that stays open keeps it.
function streamTicketUid(value, renew) {
  const ticket = streamTickets.get(String(value || ''));
  if (!ticket) return '';
  if (Date.now() > ticket.exp) {
    streamTickets.delete(String(value));
    return '';
  }
  if (renew) ticket.exp = Date.now() + STREAM_TICKET_TTL_MS;
  return ticket.uid;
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
  for (const [ticket, entry] of streamTickets) {
    if (now > entry.exp) streamTickets.delete(ticket);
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
  // A script cannot hold a literal "</script>", so every "<" is escaped.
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

  // A site can put "</script>" in its own text, and that would end this script
  // early and break the page. Escape only the "<" that starts a closing tag.
  const script = clientScript(pageUrl, token, storage).replace(/<\/(script)/gi, String.raw`\u003c/$1`);
  const injection = '<script>' + script + '</script>';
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
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Patrick+Hand&display=swap">
<style>
:root{color-scheme:dark}
html,body{margin:0;min-height:100%;background:#030303;color:#fff;
font-family:'Patrick Hand',cursive;font-size:18px;line-height:1.55}
body{display:grid;place-items:center;padding:2rem;
background:radial-gradient(680px 340px at 50% 0%,rgba(187,0,30,.2),transparent 62%),#030303}
main{max-width:32rem;width:100%;padding:2rem 1.6rem;text-align:center;
border:2px solid #BB001E;border-radius:24px;background:#030303;
box-shadow:0 20px 60px rgba(0,0,0,.7),0 0 50px rgba(187,0,30,.15)}
.mark{width:64px;height:64px;margin:0 auto;display:grid;place-items:center;
border:2px solid rgba(187,0,30,.5);border-radius:18px;
background:rgba(187,0,30,.15);color:#ff5369;font-size:2rem;line-height:1}
h1{font-size:2rem;font-weight:400;letter-spacing:1px;margin:1.1rem 0 .4rem}
p{color:rgba(255,255,255,.72);margin:.4rem 0}
a{color:#ff5369}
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

/* The connection server (Wisp). The Browser frame that loads a website opens a
 * WebSocket to /wisp/. The page's own files and API answers come down that
 * socket, so the bytes on it are the bytes this account used. `account` on the
 * address is a connection ticket, so the counts belong to one account. */

// The account ticket comes in the path, as /wisp/<ticket>. A query string is
// not used because Wisp reads it as a connection target of its own.
function wispConnectionUid(request) {
  let path = '';
  try {
    path = new URL(String(request.url || ''), 'http://wisp.invalid').pathname;
  } catch {
    return '';
  }
  const parts = path.split('/').filter(Boolean);
  if (parts[0] !== 'wisp' || parts.length !== 2) return '';
  return streamTicketUid(parts[1], true);
}

// A WebSocket upgrade has no body, so the answer must refuse the connection
// here. Called before Wisp accepts the socket. The header tells the Browser
// page whether the data limit is the reason.
export function wispRefusal(request) {
  const uid = wispConnectionUid(request);
  if (!uid || DAILY_LIMIT_BYTES <= 0) return null;
  const usage = usageFor(uid);
  if (!usage.over) return null;
  // The cookie reaches the frame page on the same address. The Browser page
  // reads it to tell the user why the website stopped loading.
  return 'HTTP/1.1 429 Too Many Requests\r\nConnection: close\r\nContent-Length: 0\r\n' +
    'Set-Cookie: bsms_browser_limit=1; Path=/; HttpOnly; SameSite=Lax; Max-Age=86400\r\n' +
    'x-bsms-usage: over\r\n\r\n';
}

// The frame page asks whether its account has used its data for today.
export function limitCheck(req, res) {
  const uid = streamTicketUid(req.query.account, false);
  if (!uid) return res.json({ over: false });
  const usage = usageFor(uid);
  return res.json({ over: usage.over, remaining: usage.remaining });
}

// Count the bytes Wisp sends to the browser. Every packet starts with a type
// byte: only a DATA packet (0x02) carries website bytes. The raw body is used
// when it came compressed, which is what crosses the network.
// For the API server: count bytes for an account, or for the account of the
// page ticket a /sj file was loaded with.
// The bytes the connection server sends to the browser. Wisp owns its socket
// and does not hand it out, so the one place every byte passes is the TCP
// socket that the upgrade request arrived on. Each WebSocket frame adds a few
// bytes of its own, so this count is slightly above the page bytes.
export function trackConnectionBytes(socket, uid) {
  if (!uid || !socket || typeof socket.write !== 'function') return;
  const write = socket.write.bind(socket);
  let sinceCheck = 0;
  let stopped = false;
  socket.write = (chunk, ...rest) => {
    if (!stopped) {
      const bytes = wireBytes(chunk);
      if (bytes > 0) {
        trackBytes(uid, bytes);
        sinceCheck += bytes;
        // Check every 256 KB, so one large chunk cannot pass the limit.
        if (sinceCheck >= 256 * 1024 && DAILY_LIMIT_BYTES > 0) {
          sinceCheck = 0;
          if (usageFor(uid).over) {
            stopped = true;
            try { socket.end(); } catch {}
          }
        }
      }
    }
    return write(chunk, ...rest);
  };
}

export const wispBrowser = {
  addUsage(uid, bytes) { trackBytes(uid, bytes); },
  addUsageForTicket(ticket, bytes) {
    if (bytes > 0) trackBytes(resolveTicket(ticket)?.uid, bytes);
  },
    accountFromRequest(request) { return wispConnectionUid(request); },
  // A frame page loads its own files from /sj/ too. They count for the same
  // account, named by the page ticket in its address.
  addUsageForPage(req, bytes) {
    if (bytes > 0) trackBytes(resolveTicket(req.query.t)?.uid, bytes);
  },
  // The frame page's first address carries no page ticket, only the account
  // ticket, so the account is looked up directly.
  accountForStreamTicket(value) { return streamTicketUid(value, false); },
  // Whether an account used its daily data. Index -1 means no limit.
  overLimit(uid) {
    if (!uid || DAILY_LIMIT_BYTES <= 0) return false;
    return usageFor(uid).over;
  }
};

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

  // The token answer is a plain JSON body. The cookie it also sets keeps the
  // account for the frame page on the same address, after a reload.
  function sendSession(res, token, extra) {
    res.setHeader('Set-Cookie', 'bsms_browser_session=' + token +
      '; Path=/sj/; HttpOnly; SameSite=Lax; Max-Age=' + Math.floor(SESSION_TTL_MS / 1000));
    return res.json({ success: true, token, expiresIn: SESSION_TTL_MS, ...extra });
  }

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
      return sendSession(res, token, { open: true });
    }
    if (!sessionId || sessionId.length > 300) {
      return res.status(401).json({ success: false, error: 'Sign in to your BSMS Web account first.' });
    }
    const resolved = typeof resolveSession === 'function' ? resolveSession(sessionId) : null;
    if (!resolved) {
      return res.status(401).json({ success: false, error: 'Sign in to your BSMS Web account first.' });
    }
    const token = createSessionToken({ uid: resolved.uid, sessionId });
    return sendSession(res, token, {});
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

    // The daily limit stops the page before anything is fetched, so a user
    // over the limit costs the server nothing.
    if (DAILY_LIMIT_BYTES > 0) {
      settleUsage(session);
      const usage = usageFor(session.uid);
      if (usage.over) return usageExceededPage(res, usage);
    }
    // Every byte that leaves this server for the user counts, pages and files.
    countDownload(session, res);

    const raw = String(req.query.url || '');
    let destination;
    try {
      destination = await verifyDestination(raw);
    } catch (error) {
      if (error instanceof BrowserError) {
        return sendMessagePage(res, error.status, error.title || 'This page cannot be opened', error.message);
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
      const title = error instanceof BrowserError && error.title ? error.title : 'This page cannot be opened';
      if (!res.headersSent) return sendMessagePage(res, status, title, message);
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
    const ticket = issueTicket(sessionToken, host, getSession(sessionToken).uid);
    return res.json({ success: true, ticket, host, expiresIn: TICKET_TTL_MS });
  });

  // What the signed-in account has used today. The Browser's Usage button calls
  // this to draw its bar.
  const usageBody = express.text({ type: () => true, limit: '2kb' });
  router.post('/usage', sessionLimiter, usageBody, (req, res) => {
    let body = null;
    try { body = JSON.parse(typeof req.body === 'string' ? req.body : ''); } catch { body = null; }
    const session = getSession(String((body && body.token) || ''));
    if (!session) {
      return res.status(401).json({ success: false, error: 'Your Browser session ended. Reload the page.' });
    }
    settleUsage(session);
    return res.json({ success: true, usage: usageFor(session.uid) });
  });

  // A ticket for the connection server, renewed by the Browser page while it is
  // open. A new page ticket carries it, so a tab keeps stating its account.
  router.post('/stream-ticket', sessionLimiter, usageBody, (req, res) => {
    let body = null;
    try { body = JSON.parse(typeof req.body === 'string' ? req.body : ''); } catch { body = null; }
    const session = getSession(String((body && body.token) || ''));
    if (!session) {
      return res.status(401).json({ success: false, error: 'Your Browser session ended. Reload the page.' });
    }
    settleUsage(session);
    const usage = usageFor(session.uid);
    if (usage.over) {
      return res.status(429).json({ success: false, error: 'Your daily data limit is used up.', usage });
    }
    return res.json({ success: true, ticket: issueStreamTicket(session.uid), usage });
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
