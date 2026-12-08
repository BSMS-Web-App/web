/*
 * BSMS Web
 * Copyright © 2026 Jellyfish Jelly
 * SPDX-License-Identifier: AGPL-3.0-only
 *
 * Deployment list and weekly allowance for the portal.
 */

import { noStore, readSession, vercelConfigured } from '../../lib/portal-auth.js';
import { listDeployments } from '../../lib/portal-vercel.js';

export const WEEKLY_LIMIT = Number(process.env.PORTAL_WEEKLY_LIMIT || 25);

export function startOfWeek(now) {
    const date = new Date(now);
    const day = (date.getUTCDay() + 6) % 7; // Monday first
    date.setUTCDate(date.getUTCDate() - day);
    date.setUTCHours(0, 0, 0, 0);
    return date.getTime();
}

export default async function handler(req, res) {
    noStore(res);

    if (req.method !== 'GET') {
        res.setHeader('Allow', 'GET');
        return res.status(405).json({ error: 'Method not allowed.' });
    }

    const session = readSession(req);
    if (!session) return res.status(401).json({ error: 'Sign in with GitHub first.', code: 'NOT_SIGNED_IN' });

    if (!vercelConfigured()) {
        return res.status(503).json({ error: 'Vercel is not connected yet.', code: 'VERCEL_NOT_CONFIGURED' });
    }

    try {
        const deployments = await listDeployments(24);
        const weekStart = startOfWeek(Date.now());
        const thisWeek = deployments.filter((item) => (item.createdAt || 0) >= weekStart);
        const mine = thisWeek.filter((item) => item.author && item.author.toLowerCase() === String(session.login).toLowerCase());

        return res.status(200).json({
            deployments,
            allowance: {
                limit: WEEKLY_LIMIT,
                used: mine.length,
                total: thisWeek.length,
                weekStart
            }
        });
    } catch (error) {
        return res.status(502).json({
            error: 'Vercel did not answer.',
            code: 'VERCEL_ERROR',
            detail: error?.message || null
        });
    }
}
