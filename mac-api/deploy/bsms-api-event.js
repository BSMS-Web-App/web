#!/usr/bin/env node
/*
 * Run by systemd when the BSMS Web API process ends.
 * It starts the guard timer again, so the checks keep working after a crash,
 * a restart or an update.
 */
'use strict';

const { execFileSync } = require('child_process');

try {
  execFileSync('systemctl', ['start', 'bsms-api-guard.timer'], { stdio: 'ignore' });
} catch {}
process.exit(0);
