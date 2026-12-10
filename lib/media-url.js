/*
 * BSMS Web
 * Copyright © 2026 Jellyfish Jelly
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const PUBLIC_MEDIA_ORIGIN = (process.env.BSMS_WEB_PUBLIC_MEDIA_URL || 'https://media.bsms-web.com').replace(/\/+$/, '');
const LOCAL_MEDIA_DIR = '/tmp/bsms-web-local-media';
const LOCAL_SIGNING_KEY_FILE = path.join(LOCAL_MEDIA_DIR, '.signing-key');

let cachedLocalSigningKey = null;

export function hasRemoteMediaConfig() {
    const apiUrl = (process.env.BSMS_WEB_API_URL || '').trim();
    const apiKey = process.env.BSMS_WEB_API_KEY || '';
    return Boolean(apiUrl && apiKey.length >= 32);
}

export function getMediaSigningKey() {
    const envKey = process.env.BSMS_WEB_API_KEY || '';
    if (envKey.length >= 32) return envKey;
    if (cachedLocalSigningKey) return cachedLocalSigningKey;
    try {
        if (fs.existsSync(LOCAL_SIGNING_KEY_FILE)) {
            const existing = fs.readFileSync(LOCAL_SIGNING_KEY_FILE, 'utf8').trim();
            if (existing.length >= 32) {
                cachedLocalSigningKey = existing;
                return cachedLocalSigningKey;
            }
        }
        fs.mkdirSync(LOCAL_MEDIA_DIR, { recursive: true });
        const generated = crypto.randomBytes(32).toString('hex');
        fs.writeFileSync(LOCAL_SIGNING_KEY_FILE, generated, { mode: 0o600 });
        cachedLocalSigningKey = generated;
        return cachedLocalSigningKey;
    } catch {
        cachedLocalSigningKey = crypto.randomBytes(32).toString('hex');
        return cachedLocalSigningKey;
    }
}

export function safeMediaFilename(value) {
    return Array.from(String(value || '')).filter((character) => {
        const code = character.charCodeAt(0);
        return code >= 32 && code !== 127 && character !== '/' &&
            character !== String.fromCharCode(92) && character !== '"';
    }).join('').slice(0, 180);
}

export function safeMediaStringUrl(value) {
    if (typeof value !== 'string') return null;
    const trimmed = value.trim();
    if (!trimmed) return null;
    if (/^\/(?!\/)/.test(trimmed)) return trimmed;
    try {
        const parsed = new URL(trimmed);
        if (parsed.protocol === 'https:' || parsed.protocol === 'http:') return trimmed;
    } catch {}
    return null;
}

export function signedPublicMediaUrl(mediaId, filename = '') {
    if (!/^[a-f0-9]{64}$/.test(mediaId || '')) return null;
    const key = getMediaSigningKey();
    const now = Math.floor(Date.now() / 1000);
    const expires = Math.floor(now / 3600) * 3600 + 21600;
    const safeName = safeMediaFilename(filename);
    const payload = safeName ? mediaId + '.' + expires + '.' + safeName : mediaId + '.' + expires;
    const signature = crypto.createHmac('sha256', key)
        .update(payload)
        .digest('hex');

    const query = new URLSearchParams({ expires: String(expires), signature });
    if (safeName) query.set('name', safeName);
    const prefix = hasRemoteMediaConfig() ? PUBLIC_MEDIA_ORIGIN : '';
    return prefix + '/v1/media-public/' + mediaId + '?' + query.toString();
}

export function mediaUrl(value, filename = '') {
    if (typeof value === 'string') {
        if (value.startsWith('data:')) return null;
        const legacyMatch = /(?:^|\/)api\/media\?id=([a-f0-9]{64})(?:&|$)/i.exec(value);
        if (legacyMatch) return signedPublicMediaUrl(legacyMatch[1].toLowerCase(), filename);
        return safeMediaStringUrl(value);
    }

    if (!value || typeof value !== 'object' || value.type !== 'media' ||
        !/^[a-f0-9]{64}$/.test(value.mediaId || '')) {
        return null;
    }

    return signedPublicMediaUrl(value.mediaId, filename);
}
