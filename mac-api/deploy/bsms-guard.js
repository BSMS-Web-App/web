#!/usr/bin/env node
/*
 * Watch the BSMS Web API on a server and bring the Browser back when it breaks.
 *
 * Install once, after the API is set up:
 *     sudo node /opt/bsms-web/mac-api/deploy/bsms-guard.js install
 * Try one check by hand:
 *     sudo node /opt/bsms-web/mac-api/deploy/bsms-guard.js run
 *
 * A systemd timer runs `run` every minute. Each run asks the live addresses for
 * the two answers the Browser needs: a session from POST /v1/browser/session,
 * and a page from GET /v1/browser/page. If the service is stopped, it starts.
 * If it is up but a check fails, it pulls the branch, installs packages and
 * restarts. A machine with no network is left alone, so the guard cannot flip
 * through an outage it cannot fix. It stops after three restarts in ten
 * minutes, so a broken server does not restart in a loop.
 */
'use strict';

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const DOMAIN = process.env.DOMAIN || 'api.bsms-web.com';
const WEBSITE = process.env.WEBSITE || 'https://dev1.bsms-web.com';
const APP_DIR = process.env.APP_DIR || '/opt/bsms-web';
const BRANCH = process.env.BRANCH || 'dev1';
// A small page that always answers.
const TEST_URL = process.env.TEST_URL || 'https://example.com/';
const GUARD_DIR = '/var/lib/bsms-guard';
const SESSION_FILE = path.join(GUARD_DIR, 'session');
const MAX_RESTARTS = 3;
const WINDOW_SECONDS = 600;

function say(text) {
  console.log('[bsms-guard] ' + text);
}

function fail(text) {
  console.error('[bsms-guard] ' + text);
  process.exit(1);
}

function isRoot() {
  return typeof process.getuid === 'function' && process.getuid() === 0;
}

function run(command, args, options = {}) {
  return execFileSync(command, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], ...options });
}

function systemctl(...args) {
  try { return run('systemctl', args).trim(); } catch { return ''; }
}

function serviceActive() {
  return systemctl('is-active', 'bsms-api') === 'active';
}

// The status code only. A dead address answers 000.
async function statusCode(url, init) {
  try {
    const response = await fetch(url, { ...init, redirect: 'manual' });
    return String(response.status);
  } catch {
    return '000';
  }
}

async function sessionToken() {
  try {
    const response = await fetch('https://' + DOMAIN + '/v1/browser/session', {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain', Origin: WEBSITE },
      body: '{}'
    });
    const body = await response.json();
    return body && typeof body.token === 'string' ? body.token : '';
  } catch {
    return '';
  }
}

async function pageCode() {
  let token = '';
  try { token = fs.readFileSync(SESSION_FILE, 'utf8').trim(); } catch {}
  if (!token) return '000';
  const target = 'https://' + DOMAIN + '/v1/browser/page?url=' + encodeURIComponent(TEST_URL) + '&token=' + encodeURIComponent(token);
  return statusCode(target);
}

// The two answers the Browser needs.
async function checkBrowser() {
  const session = await statusCode('https://' + DOMAIN + '/v1/browser/session', {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain', Origin: WEBSITE },
    body: '{}'
  });
  if (session !== '200') return { session, page: session };
  const token = await sessionToken();
  if (token) {
    try { fs.mkdirSync(GUARD_DIR, { recursive: true }); fs.writeFileSync(SESSION_FILE, token, { mode: 0o600 }); } catch {}
  }
  return { session, page: await pageCode() };
}

function countRestart() {
  const now = Math.floor(Date.now() / 1000);
  const read = name => {
    try { return Number(fs.readFileSync(path.join(GUARD_DIR, name), 'utf8').trim()) || 0; } catch { return 0; }
  };
  let count = read('count');
  if (now - read('last') > WINDOW_SECONDS) count = 0;
  count += 1;
  try {
    fs.mkdirSync(GUARD_DIR, { recursive: true });
    fs.writeFileSync(path.join(GUARD_DIR, 'last'), String(now));
    fs.writeFileSync(path.join(GUARD_DIR, 'count'), String(count));
  } catch {}
  return count;
}

function install() {
  if (!isRoot()) fail('Run this with sudo.');
  fs.mkdirSync(GUARD_DIR, { recursive: true });
  const env = [
    'DOMAIN=' + DOMAIN,
    'WEBSITE=' + WEBSITE,
    'APP_DIR=' + APP_DIR,
    'BRANCH=' + BRANCH
  ].join('\n') + '\n';
  fs.writeFileSync(path.join(GUARD_DIR, 'env'), env, { mode: 0o600 });
  const self = path.resolve(__filename);
  fs.writeFileSync('/etc/systemd/system/bsms-api-guard.service', [
    '[Unit]',
    'Description=BSMS Web API guard',
    'After=network-online.target bsms-api.service',
    'Wants=network-online.target',
    '',
    '[Service]',
    'Type=oneshot',
    'EnvironmentFile=' + path.join(GUARD_DIR, 'env'),
    'ExecStart=/usr/bin/node ' + self + ' run',
    ''
  ].join('\n'));
  fs.writeFileSync('/etc/systemd/system/bsms-api-guard.timer', [
    '[Unit]',
    'Description=Check the BSMS Web API every minute',
    '',
    '[Timer]',
    'OnBootSec=2min',
    'OnUnitActiveSec=60s',
    'AccuracySec=10s',
    '',
    '[Install]',
    'WantedBy=timers.target',
    ''
  ].join('\n'));
  systemctl('daemon-reload');
  systemctl('enable', '--now', 'bsms-api-guard.timer');
  say('Installed. The API is checked every minute. The log is in journalctl -u bsms-api-guard.');
}

async function repair(code) {
  try {
    if (fs.existsSync(path.join(APP_DIR, '.git'))) {
      run('git', ['-C', APP_DIR, 'fetch', 'origin', BRANCH]);
      run('git', ['-C', APP_DIR, 'checkout', BRANCH]);
      run('git', ['-C', APP_DIR, 'pull', '--ff-only']);
    }
  } catch {}
  const apiDir = path.join(APP_DIR, 'mac-api');
  try { run('npm', ['ci', '--omit=dev', '--silent'], { cwd: apiDir }); }
  catch { try { run('npm', ['install', '--omit=dev', '--silent'], { cwd: apiDir }); } catch {} }
  try {
    fs.copyFileSync(path.join(apiDir, 'deploy', 'bsms-api.service'), '/etc/systemd/system/bsms-api.service');
  } catch {}
  systemctl('daemon-reload');
  systemctl('reset-failed', 'bsms-api');
  systemctl('restart', 'bsms-api');
  await new Promise(resolve => setTimeout(resolve, 8000));
  const after = await checkBrowser();
  say('After the repair: session ' + after.session + ', page ' + after.page + '.');
  systemctl('start', 'bsms-api-guard.timer');
}

async function main() {
  if ((process.argv[2] || 'run') === 'install') return install();
  if (!isRoot()) fail('Run this with sudo.');
  fs.mkdirSync(GUARD_DIR, { recursive: true });

  let restarts = 0;
  try { restarts = Number(fs.readFileSync(path.join(GUARD_DIR, 'count'), 'utf8').trim()) || 0; } catch {}
  let last = 0;
  try { last = Number(fs.readFileSync(path.join(GUARD_DIR, 'last'), 'utf8').trim()) || 0; } catch {}
  if (Math.floor(Date.now() / 1000) - last > WINDOW_SECONDS) restarts = 0;
  if (restarts >= MAX_RESTARTS) {
    say('Stopped after ' + restarts + ' restarts in ' + (WINDOW_SECONDS / 60) + ' minutes. Fix the service by hand.');
    return;
  }

  if (await statusCode(WEBSITE) === '000') {
    say('No network to ' + WEBSITE + '. Waiting.');
    return;
  }

  if (!serviceActive()) {
    const tryNumber = countRestart();
    say('The API service is not running. Start it (try ' + tryNumber + ').');
    systemctl('reset-failed', 'bsms-api');
    systemctl('start', 'bsms-api');
    systemctl('start', 'bsms-api-guard.timer');
    return;
  }

  const before = await checkBrowser();
  if (before.session === '200' && before.page === '200') return;

  // An address that does not answer at all is a DNS or proxy problem, not code.
  if (before.session === '000' && before.page === '000') {
    say('https://' + DOMAIN + ' does not answer. Check the DNS record and the proxy.');
    return;
  }

  const tryNumber = countRestart();
  say('The Browser is broken (session ' + before.session + ', page ' + before.page + '). Repair it (try ' + tryNumber + ').');
  await repair(before);
}

main().catch(error => {
  say('Guard failed: ' + (error && error.message ? error.message : error));
  process.exit(1);
});
