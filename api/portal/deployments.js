/*
 * BSMS Web
 * Copyright © 2026 Jellyfish Jelly
 * SPDX-License-Identifier: AGPL-3.0-only
 *
 * Deployment list and weekly allowance for the portal.
 */

import { noStore, readSession, vercelConfigured } from '../../lib/portal-auth.js';
import { listDeployments } from '../../lib/portal-vercel.js';
import { assignedBranches } from '../../lib/portal-access.js';

export const HOURLY_LIMIT = Number(process.env.PORTAL_HOURLY_LIMIT || 10);
export const DAILY_LIMIT = Number(process.env.PORTAL_DAILY_LIMIT || 20);
export const WEEKLY_LIMIT = Number(process.env.PORTAL_WEEKLY_LIMIT || 50);

export function mineSince(deployments, login, sinceMs) {
    const name = String(login || '').toLowerCase();
    return deployments.filter((item) =>
        item.author &&
        item.author.toLowerCase() === name &&
        (item.createdAt || 0) >= sinceMs
    ).length;
}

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
        const now = Date.now();
        const deployments = await listDeployments(24);
        const weekStart = startOfWeek(now);
        const thisWeek = deployments.filter((item) => (item.createdAt || 0) >= weekStart);
        const weeklyUsed = mineSince(deployments, session.login, weekStart);

        const allowed = assignedBranches(session.login);
        const visible = allowed === null
            ? deployments
            : deployments.filter((item) => allowed.includes(String(item.branch).toLowerCase()));

        return res.status(200).json({
            deployments: visible,
            allowance: {
                limit: WEEKLY_LIMIT,
                used: weeklyUsed,
                total: thisWeek.length,
                weekStart,
                windows: {
                    hourly: { used: mineSince(deployments, session.login, now - 60 * 60 * 1000), limit: HOURLY_LIMIT },
                    daily: { used: mineSince(deployments, session.login, now - 24 * 60 * 60 * 1000), limit: DAILY_LIMIT },
                    weekly: { used: weeklyUsed, limit: WEEKLY_LIMIT }
                }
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
