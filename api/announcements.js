/*
 * BSMS Web
 * Copyright © 2026 Jellyfish Jelly
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { db } from './db.js';
import { handleApiCors } from '../lib/api-cors.js';
import { moderateContent } from './moderation.js';
import { legalAcceptanceRequired } from './legal-policy.js';
import { mediaUrl } from '../lib/media-url.js';

function validId(value, maxLen = 128) {
    return typeof value === 'string' && value.length >= 1 && value.length <= maxLen && /^[a-zA-Z0-9_-]+$/.test(value);
}

// Verify session belongs to an owner or admin
async function verifyStaff(sessionId) {
    if (!validId(sessionId, 256) || !db) return null;
    const snap = await db.ref('/accounts').once('value');
    const accounts = snap.val() || {};

    for (const [uid, acc] of Object.entries(accounts)) {
        if (acc && acc.account_status !== 'deleted' && acc.sessions && acc.sessions[sessionId]) {
            if ((acc.role === 'owner' || acc.role === 'admin') && acc.account_status !== 'banned') {
                return { uid, account: acc };
            }
            return null;
        }
    }
    return null;
}

export default async function handler(req, res) {
    if (!handleApiCors(req, res)) return;
    if (!db) {
        return res.status(503).json({ error: "Database unavailable." });
    }

    // Public GET endpoint: fetch announcements
    if (req.method === 'GET') {
        try {
            const snap = await db.ref('/announcements').once('value');
            const data = snap.val() || {};

            const announcements = Object.entries(data).map(([id, item]) => ({
                id,
                ...item,
                authorAvatar: mediaUrl(item.authorAvatar) || ''
            })).sort((a, b) => (b.createdAt || b.timestamp || 0) - (a.createdAt || a.timestamp || 0));

            const recent = announcements.length > 0 ? announcements[0] : null;

            return res.status(200).json({
                success: true,
                announcements,
                recent
            });
        } catch (err) {
            console.error("[BSMS Web :: Announcements] Error fetching announcements:", err);
            return res.status(500).json({ error: "Failed to retrieve announcements." });
        }
    }

    // Authenticated actions (Create, Delete)
    if (req.method === 'POST') {
        const sessionId = String(req.headers['x-session-id'] || req.query.sessionId || '').trim();
        const staff = await verifyStaff(sessionId);
        if (!staff) {
            return res.status(403).json({ error: "Unauthorized: Administrator or Owner privileges required." });
        }
        if (legalAcceptanceRequired(staff.account)) {
            return res.status(428).json({ error: 'Legal policy acceptance is required.', code: 'LEGAL_ACCEPTANCE_REQUIRED' });
        }

        const payload = typeof req.body === 'string' ? (() => {
            try { return JSON.parse(req.body || '{}'); } catch { return {}; }
        })() : (req.body || {});
        const action = req.query.action || payload.action;

        if (action === 'create' || !action) {
            const title = typeof payload.title === 'string' ? payload.title.trim() : '';
            const content = typeof payload.content === 'string' ? payload.content.trim() : '';

            if (!title || title.length > 200) {
                return res.status(400).json({ error: "Announcement title must be 1 to 200 characters." });
            }
            if (!content || content.length > 5000) {
                return res.status(400).json({ error: "Announcement content must be 1 to 5,000 characters." });
            }

            const titleModeration = await moderateContent(title);
            if (titleModeration.flagged) {
                return res.status(400).json({
                    error: `Announcement title was blocked by moderation: ${titleModeration.reason}`,
                    moderation: { flagged: true, reasons: titleModeration.reasons, categories: titleModeration.categories || [], sources: titleModeration.sources || [] }
                });
            }

            const contentModeration = await moderateContent(content);
            if (contentModeration.flagged) {
                return res.status(400).json({
                    error: `Announcement content was blocked by moderation: ${contentModeration.reason}`,
                    moderation: { flagged: true, reasons: contentModeration.reasons, categories: contentModeration.categories || [], sources: contentModeration.sources || [] }
                });
            }

            const newRef = db.ref('/announcements').push();
            const id = newRef.key;
            const now = Date.now();

            const announcement = {
                id,
                title,
                content,
                authorUid: staff.uid,
                authorUsername: staff.account.username || staff.uid,
                authorDisplayName: staff.account.displayName || staff.account.username || staff.uid,
                authorAvatar: staff.account.avatar || '',
                authorRole: staff.account.role || 'admin',
                createdAt: now,
                timestamp: now
            };

            await newRef.set(announcement);
            const responseAnnouncement = {
                ...announcement,
                authorAvatar: mediaUrl(announcement.authorAvatar) || ''
            };
            return res.status(200).json({ success: true, announcement: responseAnnouncement });
        }

        if (action === 'delete') {
            const id = payload.id || payload.announcementId;
            if (!validId(id)) {
                return res.status(400).json({ error: "Missing or invalid announcement id to delete." });
            }

            await db.ref(`/announcements/${id}`).remove();
            return res.status(200).json({ success: true, deletedId: id });
        }

        return res.status(400).json({ error: "Unknown action." });
    }

    return res.status(405).json({ error: "Method not allowed." });
}
