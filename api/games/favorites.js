/*
 * BSMS Web
 * Copyright © 2026 Jellyfish Jelly
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { db } from '../db.js';
import { handleApiCors } from '../../lib/api-cors.js';
import { legalAcceptanceRequired } from '../legal-policy.js';
import { getUserBySession } from '../games.js';

const MAX_FAVORITES = 500;
const GAME_ID = /^[a-zA-Z0-9_-]{1,120}$/;
const FAVORITES_PATH = uid => '/accounts/' + uid + '/favorite_games';

/**
 * Validates the full favorites list sent by a signed-in browser. The list is
 * absolute, so the client can send add and remove changes in one request.
 */
function cleanList(input) {
    if (!Array.isArray(input)) return null;
    const seen = new Set();
    const list = [];
    for (const value of input) {
        if (typeof value !== 'string' || !GAME_ID.test(value)) return null;
        if (seen.has(value)) continue;
        seen.add(value);
        list.push(value);
        if (list.length > MAX_FAVORITES) return null;
    }
    return list;
}

async function readFavorites(uid) {
    const snap = await db.ref(FAVORITES_PATH(uid)).once('value');
    const value = snap.val();
    const entries = value && typeof value === 'object' && !Array.isArray(value) ? Object.entries(value) : [];
    return entries
        .filter(([id, addedAt]) => GAME_ID.test(id) && Number(addedAt) > 0)
        .sort((a, b) => Number(a[1]) - Number(b[1]) || a[0].localeCompare(b[0]))
        .map(([id]) => id);
}

export default async function handler(req, res) {
    if (!handleApiCors(req, res)) return;
    if (!db) return res.status(503).json({ error: 'Database unavailable.' });

    const sessionId = String(req.headers['x-session-id'] || '').trim();
    const uidHint = String(req.headers['x-uid'] || '').trim();
    if (!sessionId) return res.status(401).json({ error: 'Sign in to save favorite games.' });

    const user = await getUserBySession(sessionId, uidHint);
    if (!user) return res.status(401).json({ error: 'Unauthorized session.' });

    const { uid, account } = user;
    if (account.account_status === 'banned') {
        return res.status(403).json({ error: 'Account banned.', account_status: 'banned' });
    }
    if (await legalAcceptanceRequired(account)) {
        return res.status(428).json({ error: 'Legal policy acceptance is required.', code: 'LEGAL_ACCEPTANCE_REQUIRED' });
    }

    if (req.method === 'GET') {
        try {
            return res.status(200).json({ success: true, favorites: await readFavorites(uid) });
        } catch (error) {
            console.error('[BSMS Web :: Game Favorites] Failed to load favorites:', error);
            return res.status(500).json({ error: 'Failed to load favorite games.' });
        }
    }

    if (req.method === 'PUT' || req.method === 'POST') {
        let payload = req.body;
        if (typeof payload === 'string') {
            try { payload = JSON.parse(payload); } catch { payload = null; }
        }
        const list = cleanList(payload && payload.favorites);
        if (!list) return res.status(400).json({ error: 'Invalid favorites list.' });

        try {
            await db.ref(FAVORITES_PATH(uid)).transaction(current => {
                const existing = current && typeof current === 'object' && !Array.isArray(current) ? current : {};
                const now = Date.now();
                const next = {};
                // Keep the original added time so the saved order stays stable.
                for (const id of list) next[id] = Number(existing[id]) || now;
                return next;
            });

            return res.status(200).json({ success: true, favorites: list });
        } catch (error) {
            console.error('[BSMS Web :: Game Favorites] Failed to save favorites:', error);
            return res.status(500).json({ error: 'Favorites could not be saved. Please try again.' });
        }
    }

    return res.status(405).json({ error: 'Method not allowed.' });
}
