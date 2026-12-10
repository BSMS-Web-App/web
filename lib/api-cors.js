/*
 * BSMS Web
 * Copyright © 2026 Jellyfish Jelly
 * SPDX-License-Identifier: AGPL-3.0-only
 *
 * Shared CORS handling for Vercel serverless API routes.
 * Keep browser origins explicit; never use wildcard CORS.
 */

const ALLOWED_ORIGINS = new Set([
    'https://bsms-web.com',
    'https://www.bsms-web.com',
    'https://bsms-web.vercel.app',
    'https://bsmsweb.vercel.app',
    'https://bsms-web-beta.vercel.app',
    'https://bsms-web-development.vercel.app',
    'https://dev1.bsms-web.com',
    'https://dev2.bsms-web.com',
    'https://dev7.bsms-web.com',
    'https://bsms-web-dev1.vercel.app',
    'https://bsms-web-dev2.vercel.app',
    'https://bsms-web-dev3.vercel.app',
    'https://bsms-web-dev4.vercel.app',
    'https://bsms-web-dev7.vercel.app',
    'http://localhost:3000',
    ...String(process.env.APP_ALLOWED_ORIGINS || '')
        .split(',')
        .map((origin) => origin.trim())
        .filter(Boolean)
]);

function extractHostname(hostHeader) {
    const raw = String(hostHeader || '').split(',')[0].trim().toLowerCase();
    if (!raw) return '';
    try {
        return new URL(`http://${raw}`).hostname.toLowerCase();
    } catch {
        return '';
    }
}

export function isAllowedOrigin(origin, req) {
    if (typeof origin !== 'string' || !origin || origin === 'null') return false;
    const trimmedOrigin = origin.trim();

    let parsed;
    try {
        parsed = new URL(trimmedOrigin);
    } catch {
        return false;
    }

    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return false;

    const normalizedOrigin = parsed.origin;
    if (ALLOWED_ORIGINS.has(trimmedOrigin) || ALLOWED_ORIGINS.has(normalizedOrigin)) return true;

    const originHostname = parsed.hostname.toLowerCase();
    const originHost = parsed.host.toLowerCase();

    if (originHostname === 'localhost' || originHostname === '127.0.0.1') return true;

    const headerHost = String(req?.headers?.host || req?.get?.('Host') || '').split(',')[0].trim().toLowerCase();
    const forwardedHost = String(req?.headers?.['x-forwarded-host'] || req?.get?.('X-Forwarded-Host') || '').split(',')[0].trim().toLowerCase();
    for (const candidateHost of [headerHost, forwardedHost]) {
        if (!candidateHost) continue;
        if (originHost === candidateHost) return true;
        const candidateHostname = extractHostname(candidateHost);
        if (candidateHostname && originHostname === candidateHostname && parsed.protocol === 'https:') {
            return true;
        }
    }

    if (parsed.protocol === 'https:') {
        if (originHostname === 'bsms-web.com' || originHostname.endsWith('.bsms-web.com')) {
            return true;
        }
        if (/^bsms-?web(?:-[a-z0-9-]+)?\.vercel\.app$/i.test(originHostname)) {
            return true;
        }
        if (
            originHostname.endsWith('.run.app') ||
            originHostname.endsWith('.aistudio.google.com') ||
            originHostname.endsWith('.scf.usercontent.goog')
        ) {
            return true;
        }
    }

    return false;
}

/**
 * Applies CORS headers and ends valid preflight requests.
 * Returns false when the response has already been completed.
 */
export function handleApiCors(req, res) {
    const origin = req.headers?.origin || req.get?.('Origin');

    if (!origin) return true;

    res.setHeader('Vary', 'Origin');

    if (!isAllowedOrigin(origin, req)) {
        res.status(403).json({ error: 'Origin is not allowed.' });
        return false;
    }

    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Access-Control-Allow-Methods', 'GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-Session-ID, X-Device-ID, X-UID, Authorization');
    res.setHeader('Access-Control-Max-Age', '600');

    if (req.method === 'OPTIONS') {
        res.status(204).end();
        return false;
    }

    return true;
}
