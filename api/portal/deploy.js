/*
 * BSMS Web
 * Copyright © 2026 Jellyfish Jelly
 * SPDX-License-Identifier: AGPL-3.0-only
 *
 * Creates a preview deployment for one branch.
 */

import { noStore, readSession, vercelConfigured } from '../../lib/portal-auth.js';
import { createDeployment, listDeployments } from '../../lib/portal-vercel.js';
import { startOfWeek, WEEKLY_LIMIT } from './deployments.js';

const REF_PATTERN = /^[A-Za-z0-9._/-]{1,200}$/;
const SHA_PATTERN = /^[0-9a-f]{7,40}$/i;

export default async function handler(req, res) {
    noStore(res);

    if (req.method !== 'POST') {
        res.setHeader('Allow', 'POST');
        return res.status(405).json({ error: 'Method not allowed.' });
    }

    const session = readSession(req);
    if (!session) return res.status(401).json({ error: 'Sign in with GitHub first.', code: 'NOT_SIGNED_IN' });

    if (!vercelConfigured()) {
        return res.status(503).json({ error: 'Vercel is not connected yet.', code: 'VERCEL_NOT_CONFIGURED' });
    }

    const body = req.body || {};
    const ref = String(body.ref || '').trim();
    const sha = body.sha ? String(body.sha).trim() : '';

    if (!REF_PATTERN.test(ref)) return res.status(400).json({ error: 'Pick a valid branch.' });
    if (sha && !SHA_PATTERN.test(sha)) return res.status(400).json({ error: 'The commit is not a valid SHA.' });

    try {
        const recent = await listDeployments(50);
        const weekStart = startOfWeek(Date.now());
        const mineThisWeek = recent.filter((item) =>
            item.author &&
            item.author.toLowerCase() === String(session.login).toLowerCase() &&
            (item.createdAt || 0) >= weekStart
        );

        if (mineThisWeek.length >= WEEKLY_LIMIT) {
            return res.status(429).json({
                error: 'You used all ' + WEEKLY_LIMIT + ' deployments this week.',
                code: 'WEEKLY_LIMIT'
            });
        }

        const deployment = await createDeployment({ ref, sha });
        return res.status(200).json({ deployment, remaining: WEEKLY_LIMIT - mineThisWeek.length - 1 });
    } catch (error) {
        return res.status(502).json({
            error: 'Vercel did not accept the deployment.',
            code: 'VERCEL_ERROR',
            detail: error?.message || null
        });
    }
}
