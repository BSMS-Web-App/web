/*
 * BSMS Web
 * Copyright © 2026 Jellyfish Jelly
 * SPDX-License-Identifier: AGPL-3.0-only
 *
 * Creates a preview deployment for one branch.
 */

import { noStore, readSession, vercelConfigured } from '../../lib/portal-auth.js';
import { createDeployment, listDeployments } from '../../lib/portal-vercel.js';
import { canUseBranch } from '../../lib/portal-access.js';
import { DAILY_LIMIT, HOURLY_LIMIT, mineSince, startOfWeek, WEEKLY_LIMIT } from './deployments.js';

const REF_PATTERN = /^[A-Za-z0-9._/-]{1,200}$/;
const SHA_PATTERN = /^[0-9a-f]{7,40}$/i;

// Deployments start only from the production site. A preview build of the
// portal cannot start one, so a developer cannot use it as an unlimited runner.
function deployAllowed() {
    return process.env.VERCEL_ENV === 'production' || process.env.PORTAL_ALLOW_PREVIEW === '1';
}

export default async function handler(req, res) {
    noStore(res);


    if (req.method !== 'POST') {
        res.setHeader('Allow', 'POST');
        return res.status(405).json({ error: 'Method not allowed.' });
    }

    const session = readSession(req);
    if (!session) return res.status(401).json({ error: 'Sign in with GitHub first.', code: 'NOT_SIGNED_IN' });

    if (!deployAllowed()) {
        return res.status(403).json({
            error: 'Deployments start from the production site only.',
            code: 'PRODUCTION_ONLY'
        });
    }

    if (!vercelConfigured()) {
        return res.status(503).json({ error: 'Vercel is not connected yet.', code: 'VERCEL_NOT_CONFIGURED' });
    }

    const body = req.body || {};
    const ref = String(body.ref || '').trim();
    const sha = body.sha ? String(body.sha).trim() : '';

    if (!REF_PATTERN.test(ref)) return res.status(400).json({ error: 'Pick a valid branch.' });
    if (sha && !SHA_PATTERN.test(sha)) return res.status(400).json({ error: 'The commit is not a valid SHA.' });

    if (!canUseBranch(session.login, ref)) {
        return res.status(403).json({
            error: 'That branch is not assigned to your account.',
            code: 'BRANCH_NOT_ASSIGNED'
        });
    }

    try {
        const now = Date.now();
        const recent = await listDeployments(50);
        const weekStart = startOfWeek(now);
        const usedWeekly = mineSince(recent, session.login, weekStart);
        const usedDaily = mineSince(recent, session.login, now - 24 * 60 * 60 * 1000);
        const usedHourly = mineSince(recent, session.login, now - 60 * 60 * 1000);

        if (usedHourly >= HOURLY_LIMIT) {
            return res.status(429).json({
                error: 'You used all ' + HOURLY_LIMIT + ' deployments in the last hour.',
                code: 'HOURLY_LIMIT'
            });
        }

        if (usedDaily >= DAILY_LIMIT) {
            return res.status(429).json({
                error: 'You used all ' + DAILY_LIMIT + ' deployments in the last 24 hours.',
                code: 'DAILY_LIMIT'
            });
        }

        if (usedWeekly >= WEEKLY_LIMIT) {
            return res.status(429).json({
                error: 'You used all ' + WEEKLY_LIMIT + ' deployments this week.',
                code: 'WEEKLY_LIMIT'
            });
        }

        const deployment = await createDeployment({ ref, sha });
        return res.status(200).json({ deployment, remaining: WEEKLY_LIMIT - usedWeekly - 1 });
    } catch (error) {
        return res.status(502).json({
            error: 'Vercel did not accept the deployment.',
            code: 'VERCEL_ERROR',
            detail: error?.message || null
        });
    }
}
