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

    const SPLIT_HOSTNAMES = new Set([
        'bsms-web.com',
        'www.bsms-web.com',
        'bsms-web.vercel.app',
        'bsmsweb.vercel.app',
        'bsms-web-dev1.vercel.app',
        'bsms-web-dev2.vercel.app',
        'dev1.bsms-web.com',
        'dev2.bsms-web.com',
        'bsms-web-beta.vercel.app',
        'bsms-web-development.vercel.app',
        'bsms-web-dev3.vercel.app',
        'bsms-web-dev4.vercel.app',
        'dev7.bsms-web.com',
        'bsms-web-dev7.vercel.app'
    ]);
    const BACKEND_BSMS_HOSTS = new Set([
        'api.bsms-web.com',
        'dev-api.bsms-web.com',
        'media.bsms-web.com',
        'voice.bsms-web.com'
    ]);
    const currentHost = window.location.hostname.toLowerCase();
    const isSplitHost =
        SPLIT_HOSTNAMES.has(currentHost) ||
        (currentHost.endsWith('.bsms-web.com') && !BACKEND_BSMS_HOSTS.has(currentHost)) ||
        /^bsms-?web(?:-[a-z0-9-]+)?\.vercel\.app$/i.test(currentHost);
    const API_ORIGIN = isSplitHost ? 'https://dev-api.bsms-web.com' : window.location.origin;
    const MEDIA_ORIGIN = isSplitHost ? 'https://media.bsms-web.com' : window.location.origin;
    const API_PATH = /^\/(?:api(?:\/|$)|games\/saves(?:\/|$)|raw(?:\/|$))/;
    const originalFetch = window.fetch.bind(window);

    window.BSMS_API_ORIGIN = API_ORIGIN;
    window.BSMS_MEDIA_ORIGIN = MEDIA_ORIGIN;

    window.fetch = function(input, init) {
        // Application requests use URL strings. Leave Request objects and
        // unrelated external requests untouched.
        if (!isSplitHost || (typeof input !== 'string' && !(input instanceof URL))) {
            return originalFetch(input, init);
        }

        const requestUrl = new URL(String(input), window.location.href);
        if (requestUrl.origin !== window.location.origin || !API_PATH.test(requestUrl.pathname)) {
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
