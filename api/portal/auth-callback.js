/*
 * BSMS Web
 * Copyright © 2026 Jellyfish Jelly
 * SPDX-License-Identifier: AGPL-3.0-only
 *
 * GitHub returns here after sign-in. The portal stores a session only when
 * the signed-in account can push to the repository.
 */

import {
    callbackUrl,
    canWriteToRepo,
    clearCookie,
    githubFetch,
    noStore,
    parseCookies,
    portalConfigured,
    redirect,
    REPO_FULL,
    SESSION_MAX_AGE,
    sealSession,
    setCookie,
    PORTAL_COOKIE,
    STATE_COOKIE
} from '../../lib/portal-auth.js';

const PORTAL_PATH = '/dev-portal/';

export default async function handler(req, res) {
    noStore(res);

    if (req.method !== 'GET') {
        res.setHeader('Allow', 'GET');
        return res.status(405).json({ error: 'Method not allowed.' });
    }

    if (!portalConfigured()) {
        return res.status(503).json({ error: 'GitHub sign-in is not set up yet.' });
    }

    const query = req.query || {};
    const cookies = parseCookies(req);
    const expectedState = cookies[STATE_COOKIE];
    clearCookie(res, STATE_COOKIE);

    if (query.error) {
        return redirect(res, PORTAL_PATH + '?signin=cancelled');
    }

    if (!query.code || !expectedState || query.state !== expectedState) {
        return redirect(res, PORTAL_PATH + '?signin=expired');
    }

    let tokenResponse;
    try {
        tokenResponse = await fetch('https://github.com/login/oauth/access_token', {
            method: 'POST',
            headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
            body: JSON.stringify({
                client_id: process.env.GITHUB_CLIENT_ID,
                client_secret: process.env.GITHUB_CLIENT_SECRET,
                code: query.code,
                redirect_uri: callbackUrl(req)
            })
        });
    } catch {
        return redirect(res, PORTAL_PATH + '?signin=failed');
    }

    const tokenBody = await tokenResponse.json().catch(() => null);
    const accessToken = tokenBody && tokenBody.access_token;
    if (!accessToken) {
        return redirect(res, PORTAL_PATH + '?signin=failed');
    }

    try {
        const userResponse = await githubFetch('/user', accessToken);
        if (!userResponse.ok) return redirect(res, PORTAL_PATH + '?signin=failed');
        const user = await userResponse.json();

        const repoResponse = await githubFetch('/repos/' + REPO_FULL, accessToken);
        const repo = repoResponse.ok ? await repoResponse.json() : null;

        if (!canWriteToRepo(repo)) {
            clearCookie(res, PORTAL_COOKIE);
            const login = encodeURIComponent(user && user.login ? user.login : '');
            return redirect(res, PORTAL_PATH + '?signin=denied&login=' + login);
        }

        setCookie(res, PORTAL_COOKIE, sealSession({
            login: user.login,
            name: user.name || user.login,
            avatar: user.avatar_url || '',
            token: accessToken,
            exp: Date.now() + SESSION_MAX_AGE * 1000
        }), SESSION_MAX_AGE);

        return redirect(res, PORTAL_PATH + '?signin=ok');
    } catch {
        return redirect(res, PORTAL_PATH + '?signin=failed');
    }
}
