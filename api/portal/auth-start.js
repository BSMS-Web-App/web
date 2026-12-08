/*
 * BSMS Web
 * Copyright © 2026 Jellyfish Jelly
 * SPDX-License-Identifier: AGPL-3.0-only
 *
 * Starts the GitHub sign-in. The portal never sees the client secret.
 */

import crypto from 'node:crypto';
import {
    callbackUrl,
    noStore,
    portalConfigured,
    redirect,
    setCookie,
    STATE_COOKIE
} from '../../lib/portal-auth.js';

export default function handler(req, res) {
    noStore(res);

    if (req.method !== 'GET') {
        res.setHeader('Allow', 'GET');
        return res.status(405).json({ error: 'Method not allowed.' });
    }

    if (!portalConfigured()) {
        return res.status(503).json({
            error: 'GitHub sign-in is not set up yet.',
            code: 'PORTAL_NOT_CONFIGURED'
        });
    }

    const state = crypto.randomBytes(16).toString('hex');
    setCookie(res, STATE_COOKIE, state, 600);

    const url = new URL('https://github.com/login/oauth/authorize');
    url.searchParams.set('client_id', process.env.GITHUB_CLIENT_ID);
    url.searchParams.set('redirect_uri', callbackUrl(req));
    url.searchParams.set('scope', 'read:user');
    url.searchParams.set('state', state);
    url.searchParams.set('allow_signup', 'false');

    return redirect(res, url.toString());
}
