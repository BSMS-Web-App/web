/*
 * BSMS Web
 * Copyright © 2026 Jellyfish Jelly
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { db } from './db.js';
import { handleApiCors } from '../lib/api-cors.js';

function validId(value, maxLen = 128) {
    return typeof value === 'string' && value.length >= 8 && value.length <= maxLen && /^[a-zA-Z0-9_-]+$/.test(value);
}

async function getUserBySession(sessionId) {
    if (!validId(sessionId, 256)) return null;
    const snap = await db.ref('/accounts').once('value');
    const accounts = snap.val() || {};

    for (const [uid, acc] of Object.entries(accounts)) {
        if (acc && acc.account_status !== 'deleted' && acc.sessions && Object.prototype.hasOwnProperty.call(acc.sessions, sessionId)) {
            return { uid, account: acc };
        }
    }
    return null;
}

export default async function handler(req, res) {
    if (!handleApiCors(req, res)) return;
    if (req.method !== 'GET') {
        return res.status(405).json({ error: 'Method not allowed' });
    }

    const sessionId = String(req.headers['x-session-id'] || '').trim();

    try {
        const userLookup = await getUserBySession(sessionId);
        if (!userLookup) {
            return res.status(401).json({ error: 'Unauthorized session.' });
        }

        const { uid, account } = userLookup;

        if (account.account_status === 'banned') {
            return res.status(403).json({ error: 'Account banned.', account_status: 'banned' });
        }

        // Export strictly the data under /accounts/[uid]/
        const accountExport = { ...account };

        // Scrub sensitive identity/session data before handing it over
        delete accountExport.password;
        delete accountExport.sessions;
        delete accountExport.creator_session_id;
        delete accountExport.creator_device_id;

        console.log(`[BSMS Web :: API] Successfully exported data for ${uid}.`);

        return res.status(200).json({
            uid: uid,
            profile: accountExport,
            account_data: accountExport
        });

    } catch (err) {
        console.error(`[BSMS Web :: API] Data export failed:`, err);
        return res.status(500).json({ error: 'Internal server error.' });
    }
}
