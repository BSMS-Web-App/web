/*
 * BSMS Web
 * Copyright © 2026 Jellyfish Jelly
 * SPDX-License-Identifier: AGPL-3.0-only
 *
 * One deployment, used by the portal to follow a build until it is ready.
 */

import { noStore, readSession, vercelConfigured } from '../../lib/portal-auth.js';
import { getDeployment } from '../../lib/portal-vercel.js';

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

    const id = String((req.query && req.query.id) || '').trim();
    if (!/^[A-Za-z0-9_-]{6,64}$/.test(id)) return res.status(400).json({ error: 'A deployment id is required.' });

    try {
        const deployment = await getDeployment(id);
        if (!deployment) return res.status(404).json({ error: 'Deployment not found.' });
        return res.status(200).json({ deployment });
    } catch (error) {
        return res.status(502).json({
            error: 'Vercel did not answer.',
            code: 'VERCEL_ERROR',
            detail: error?.message || null
        });
    }
}
