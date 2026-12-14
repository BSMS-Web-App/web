#!/usr/bin/env bash
# Run by systemd when the BSMS Web API process ends.
# It starts the VM Supervision timer again, so the guards that watch the API
# for a missing session route and a missing Wisp socket keep working after a
# crash, a restart or an update.
set -u
systemctl start bsms-api-guard.timer >/dev/null 2>&1 || true
exit 0
