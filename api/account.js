/*
 * BSMS Web
 * Copyright © 2026 Jellyfish Jelly
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { db } from './db.js';
import { handleApiCors } from '../lib/api-cors.js';
import { legalAcceptanceRequired } from './legal-policy.js';
import { mediaUrl } from '../lib/media-url.js';

function validId(value, maxLen = 128) {
    return typeof value === 'string' && value.length >= 1 && value.length <= maxLen && /^[a-zA-Z0-9_-]+$/.test(value);
}

async function getUserBySession(sessionId) {
    if (!validId(sessionId, 256) || !db) return null;
    const indexRef = db.ref('/session_index/' + sessionId);
    const indexSnap = await indexRef.once('value');
    const indexed = indexSnap.val();
    if (indexed?.checked === true && !indexed?.uid) return null;
    const indexedUid = typeof indexed === 'string' ? indexed : indexed?.uid;
    if (validId(indexedUid)) {
        const accountSnap = await db.ref('/accounts/' + indexedUid).once('value');
        const account = accountSnap.val();
        if (account && account.account_status !== 'deleted' && account.sessions?.[sessionId]) {
            return { uid: indexedUid, account };
        }
        await indexRef.remove();
    }
    const accountsSnap = await db.ref('/accounts').once('value');
    for (const [uid, account] of Object.entries(accountsSnap.val() || {})) {
        if (account?.account_status !== 'deleted' && account?.sessions?.[sessionId]) {
            await indexRef.set({ uid, createdAt: account.sessions[sessionId].createdAt || Date.now() });
            return { uid, account };
        }
    }
    await indexRef.set({ checked: true, checkedAt: Date.now() });
    return null;
}

function sanitizeAccountProfile(uid, account) {
    const resolvedAv = mediaUrl(account.avatar || '');
    return {
        uid,
        username: account.username || uid,
        displayName: account.displayName || account.username || uid,
        bio: typeof account.bio === 'string' ? account.bio : '',
        avatar: typeof resolvedAv === 'string' ? resolvedAv : '',
        role: account.role || 'user',
        verified: Boolean(account.verified),
        isDeveloper: Boolean(account.isDeveloper),
        account_status: account.account_status || 'active',
        nameColor: account.nameColor || account.chatColor || '',
        chatColor: account.nameColor || account.chatColor || '',
        countdown_preferences: account.countdown_preferences && typeof account.countdown_preferences === 'object'
            ? account.countdown_preferences
            : null
    };
}

export default async function handler(req, res) {
    if (!handleApiCors(req, res)) return;
    if (!db) return res.status(503).json({ error: 'Database unavailable.' });

    const sessionId = String(req.headers['x-session-id'] || '').trim();
    const user = await getUserBySession(sessionId);
    if (!user) return res.status(401).json({ error: 'Unauthorized.' });

    const { uid, account } = user;
    if (account.account_status === 'banned') {
        if (!account.ban_expires || Date.now() <= account.ban_expires) {
            return res.status(403).json({
                error: 'Banned.',
                account_status: 'banned',
                banType: 'account',
                reason: account.ban_reason || 'This account has been banned.',
                ban_expires: account.ban_expires || null
            });
        }
    }

    if (req.method === 'GET') {
        return res.status(200).json({ profile: sanitizeAccountProfile(uid, account) });
    }

    if (req.method === 'PUT' || req.method === 'PATCH') {
        if (legalAcceptanceRequired(account)) {
            return res.status(428).json({
                error: 'Please review and accept the current Terms of Service and Privacy Policy before continuing.',
                code: 'LEGAL_ACCEPTANCE_REQUIRED'
            });
        }

        let payload = req.body;
        if (typeof payload === 'string') {
            try { payload = JSON.parse(payload || '{}'); } catch {
                return res.status(400).json({ error: 'Invalid JSON payload.' });
            }
        }
        if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
            return res.status(400).json({ error: 'Invalid payload.' });
        }

        if (!Object.prototype.hasOwnProperty.call(payload, 'countdown_preferences')) {
            return res.status(400).json({ error: 'No supported account preferences provided.' });
        }

        const prefs = payload.countdown_preferences;
        if (prefs !== null && (typeof prefs !== 'object' || Array.isArray(prefs))) {
            return res.status(400).json({ error: 'Invalid countdown preferences format.' });
        }
        if (prefs !== null && Buffer.byteLength(JSON.stringify(prefs), 'utf8') > 32 * 1024) {
            return res.status(400).json({ error: 'Countdown preferences payload is too large.' });
        }

        await db.ref(`/accounts/${uid}/countdown_preferences`).set(prefs);
        const updatedAccount = { ...account, countdown_preferences: prefs };
        return res.status(200).json({ success: true, profile: sanitizeAccountProfile(uid, updatedAccount) });
    }

    res.setHeader('Allow', 'GET, PUT, PATCH, OPTIONS');
    return res.status(405).json({ error: 'Method not allowed.' });
}
