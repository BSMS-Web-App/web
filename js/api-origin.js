/*
 * BSMS Web
 * Copyright © 2026 Jellyfish Jelly
 * SPDX-License-Identifier: AGPL-3.0-only
 *
 * Routes application API requests directly to the Mac-hosted Express API.
 * The website remains hosted on Vercel, but application API traffic bypasses
 * Vercel and reaches the Mac through the dedicated Cloudflare Tunnel hostname.
 */
(() => {
    'use strict';

    const API_ORIGIN = 'https://dev-api.bsms-web.com';
    const MEDIA_ORIGIN = 'https://media.bsms-web.com';
    const API_PATH = /^\/(?:api(?:\/|$)|games\/saves(?:\/|$)|raw(?:\/|$))/;
    // Favorites, game stats, reports, updates, legal policies, admin actions and
    // support submissions must come from the deployment that serves the page.
    // The shared API host is not redeployed with every branch, so routing these
    // endpoints there leaves them talking to older code that does not have the
    // new routes and actions.
    const DEPLOYMENT_API_PATH = /^\/api\/(?:updates|policies|reports|admin|games\/favorites|games\/stats)(?:\/|$)/;
    // The user directory includes profile game stats, a field the shared API host
    // does not return yet, so this one auth action also stays on the deployment.
    const DEPLOYMENT_AUTH_ACTIONS = new Set(['getPublicUsers']);
    const originalFetch = window.fetch.bind(window);

    window.BSMS_API_ORIGIN = API_ORIGIN;
    window.BSMS_MEDIA_ORIGIN = MEDIA_ORIGIN;

    window.fetch = function(input, init) {
        // Application requests use URL strings. Leave Request objects and
        // unrelated external requests untouched.
        if (typeof input !== 'string' && !(input instanceof URL)) {
            return originalFetch(input, init);
        }

        const requestUrl = new URL(String(input), window.location.href);
        if (requestUrl.origin !== window.location.origin || !API_PATH.test(requestUrl.pathname)) {
            return originalFetch(input, init);
        }

        if (DEPLOYMENT_API_PATH.test(requestUrl.pathname) ||
            (requestUrl.pathname === '/api/auth' && DEPLOYMENT_AUTH_ACTIONS.has(requestUrl.searchParams.get('action') || ''))) {
            return originalFetch(input, init);
        }

        const destination = new URL(
            requestUrl.pathname + requestUrl.search + requestUrl.hash,
            API_ORIGIN
        );

        return originalFetch(destination.href, init);
    };

    // Load the shared connection monitor on every page using the API bootstrap.
    const monitorScript = document.createElement('script');
    monitorScript.src = '/js/connection-monitor.js';
    monitorScript.defer = true;
    document.head.appendChild(monitorScript);
})();
