/*
 * BSMS Web
 * Copyright © 2026 Jellyfish Jelly
 * SPDX-License-Identifier: AGPL-3.0-only
 *
 * Tells the portal who is signed in, and whether the API keys are in place.
 */

import { noStore, portalConfigured, readSession, vercelConfigured } from '../../lib/portal-auth.js';

export default function handler(req, res) {
    noStore(res);

    if (req.method !== 'GET') {
        res.setHeader('Allow', 'GET');
        return res.status(405).json({ error: 'Method not allowed.' });
    }

    const session = readSession(req);
    const configured = portalConfigured();
    const deploymentsReady = vercelConfigured();

    if (!session) {
        return res.status(200).json({ signedIn: false, configured, deploymentsReady });
    }

    return res.status(200).json({
        signedIn: true,
        configured,
        deploymentsReady,
        canWrite: true,
        user: {
            login: session.login,
            name: session.name,
            avatar: session.avatar
        }
    });
}
