/*
 * BSMS Web
 * Copyright © 2026 Jellyfish Jelly
 * SPDX-License-Identifier: AGPL-3.0-only
 *
 * Session cookies and GitHub helpers for the developer portal.
 * The GitHub access token stays inside an encrypted, HttpOnly cookie.
 */

import crypto from 'node:crypto';

export const PORTAL_COOKIE = 'bsms_portal';
export const STATE_COOKIE = 'bsms_portal_state';
export const SESSION_MAX_AGE = 60 * 60 * 8;

export const REPO_OWNER = 'BSMS-Web-App';
export const REPO_NAME = 'web';
export const REPO_FULL = REPO_OWNER + '/' + REPO_NAME;

const IS_PRODUCTION = process.env.VERCEL === '1' || process.env.NODE_ENV === 'production';

export function sessionSecret() {
    return process.env.PORTAL_SESSION_SECRET || '';
}

export function portalConfigured() {
    return Boolean(process.env.GITHUB_CLIENT_ID && process.env.GITHUB_CLIENT_SECRET && sessionSecret());
}

export function vercelConfigured() {
    return Boolean(process.env.VERCEL_API_TOKEN && process.env.VERCEL_PROJECT_ID);
}

export function requestBaseUrl(req) {
    const fixed = process.env.PORTAL_BASE_URL;
    if (fixed) return String(fixed).replace(/\/+$/, '');
    const host = req.headers['x-forwarded-host'] || req.headers.host || 'localhost:3000';
    const proto = req.headers['x-forwarded-proto'] || (String(host).startsWith('localhost') ? 'http' : 'https');
    return proto + '://' + host;
}

export function callbackUrl(req) {
    return process.env.GITHUB_OAUTH_REDIRECT_URL || requestBaseUrl(req) + '/api/portal/auth-callback';
}

function cookieKey() {
    return crypto.createHash('sha256').update(sessionSecret()).digest();
}

export function sealSession(data) {
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', cookieKey(), iv);
    const body = Buffer.concat([cipher.update(JSON.stringify(data), 'utf8'), cipher.final()]);
    return [iv.toString('base64url'), cipher.getAuthTag().toString('base64url'), body.toString('base64url')].join('.');
}

export function openSession(token) {
    if (!sessionSecret() || typeof token !== 'string') return null;
    const parts = token.split('.');
    if (parts.length !== 3) return null;
    try {
        const decipher = crypto.createDecipheriv('aes-256-gcm', cookieKey(), Buffer.from(parts[0], 'base64url'));
        decipher.setAuthTag(Buffer.from(parts[1], 'base64url'));
        const json = Buffer.concat([decipher.update(Buffer.from(parts[2], 'base64url')), decipher.final()]).toString('utf8');
        const data = JSON.parse(json);
        if (!data || typeof data.exp !== 'number' || data.exp < Date.now()) return null;
        return data;
    } catch {
        return null;
    }
}

export function parseCookies(req) {
    const raw = (req.headers && req.headers.cookie) || '';
    const out = {};
    for (const part of raw.split(';')) {
        const at = part.indexOf('=');
        if (at < 0) continue;
        const name = part.slice(0, at).trim();
        if (!name) continue;
        try {
            out[name] = decodeURIComponent(part.slice(at + 1).trim());
        } catch {
            out[name] = part.slice(at + 1).trim();
        }
    }
    return out;
}

export function appendCookie(res, cookie) {
    const current = typeof res.getHeader === 'function' ? res.getHeader('Set-Cookie') : null;
    const list = current ? (Array.isArray(current) ? current.slice() : [current]) : [];
    list.push(cookie);
    res.setHeader('Set-Cookie', list);
}

export function setCookie(res, name, value, maxAge) {
    const parts = [name + '=' + encodeURIComponent(value), 'Path=/', 'HttpOnly', 'SameSite=Lax', 'Max-Age=' + Math.floor(maxAge)];
    if (IS_PRODUCTION) parts.push('Secure');
    appendCookie(res, parts.join('; '));
}

export function clearCookie(res, name) {
    const parts = [name + '=', 'Path=/', 'HttpOnly', 'SameSite=Lax', 'Max-Age=0'];
    if (IS_PRODUCTION) parts.push('Secure');
    appendCookie(res, parts.join('; '));
}

export function readSession(req) {
    return openSession(parseCookies(req)[PORTAL_COOKIE]);
}

export function redirect(res, location) {
    res.statusCode = 302;
    res.setHeader('Location', location);
    res.end();
}

export function noStore(res) {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
}

export async function githubFetch(path, token, init) {
    const options = init || {};
    return fetch('https://api.github.com' + path, {
        ...options,
        headers: {
            Accept: 'application/vnd.github+json',
            'User-Agent': 'bsms-web-portal',
            Authorization: 'Bearer ' + token,
            ...(options.headers || {})
        }
    });
}

export function canWriteToRepo(repo) {
    const permissions = repo && repo.permissions;
    if (!permissions) return false;
    return Boolean(permissions.admin || permissions.maintain || permissions.push);
}
