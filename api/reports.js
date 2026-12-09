/*
 * BSMS Web
 * Copyright © 2026 Jellyfish Jelly
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import crypto from 'node:crypto';
import { handleApiCors } from '../lib/api-cors.js';
import { db } from './db.js';
import { moderateContent } from './moderation.js';

const REPORTS_PATH = '/reports';
const MAX_TITLE = 120;
const MAX_DESCRIPTION = 5000;
const MAX_STEPS = 2500;
const MAX_MESSAGE_TEXT = 1000;
const MAX_MESSAGE_DETAILS = 1000;
const MAX_MESSAGE = 2000;
const SUBMISSION_COOLDOWN_MS = 60 * 1000;
const REPLY_COOLDOWN_MS = 5 * 1000;
const ID_PATTERN = /^[A-Za-z0-9_%.:=-]{1,200}$/;

const MESSAGE_REASONS = new Map([
    ['harassment', 'Harassment or bullying'],
    ['spam', 'Spam or flooding'],
    ['hate', 'Hateful content'],
    ['sexual', 'Sexual content'],
    ['violence', 'Violence or threats'],
    ['personal_info', 'Shares private information'],
    ['impersonation', 'Impersonation'],
    ['other', 'Other']
]);

async function getUserBySession(sessionId) {
    if (!sessionId || !db) return null;
    const snapshot = await db.ref('/accounts').once('value');
    const accounts = snapshot.val() || {};
    for (const [uid, account] of Object.entries(accounts)) {
        if (account?.sessions?.[sessionId] && account.account_status !== 'banned') {
            return { uid, account };
        }
    }
    return null;
}

function cleanText(value, maxLength) {
    return typeof value === 'string' ? value.trim().slice(0, maxLength) : '';
}

function sortMessages(messages) {
    return Object.values(messages || {})
        .filter(message => message && typeof message === 'object')
        .sort((a, b) => Number(a.createdAt || 0) - Number(b.createdAt || 0))
        .map(message => ({
            id: message.id || '',
            sender: message.sender === 'staff' ? 'staff' : 'reporter',
            senderName: String(message.senderName || '').slice(0, 80),
            body: String(message.body || ''),
            createdAt: Number(message.createdAt || 0)
        }));
}

// The submitter never sees staff notes, the reporter UID or internal fields.
function publicReport(report) {
    return {
        id: report.id || '',
        type: report.type === 'feature' ? 'feature' : report.type === 'message' ? 'message' : 'bug',
        title: report.title || '',
        category: report.category || 'other',
        description: report.description || '',
        page: report.page || '',
        steps: report.steps || '',
        status: report.status || 'open',
        createdAt: Number(report.createdAt || 0),
        updatedAt: Number(report.updatedAt || report.createdAt || 0),
        lastMessageAt: Number(report.lastMessageAt || 0),
        messages: sortMessages(report.messages)
    };
}

async function listOwnReports(res, user) {
    try {
        const snapshot = await db.ref(REPORTS_PATH).once('value');
        const reports = Object.values(snapshot.val() || {})
            .filter(report => report && typeof report === 'object' && report.reporterUid === user.uid)
            .sort((a, b) => Number(b.createdAt || 0) - Number(a.createdAt || 0))
            .map(publicReport);
        return res.status(200).json({ reports });
    } catch (error) {
        console.error('[BSMS Web :: Reports] Listing failed:', error?.message || error);
        return res.status(500).json({ error: 'Your reports could not be loaded right now.' });
    }
}

async function replyToReport(res, user, payload) {
    const reportId = payload.reportId;
    if (typeof reportId !== 'string' || !/^[a-zA-Z0-9_-]{1,100}$/.test(reportId)) {
        return res.status(400).json({ error: 'Invalid report reference.' });
    }
    const body = typeof payload.message === 'string' ? payload.message.trim() : '';
    if (!body) return res.status(400).json({ error: 'Write a message before sending.' });
    if (body.length > MAX_MESSAGE) return res.status(400).json({ error: 'Messages must be 2,000 characters or fewer.' });

    try {
        const ref = db.ref(REPORTS_PATH + '/' + reportId);
        const snapshot = await ref.once('value');
        const report = snapshot.val();
        if (!report || report.reporterUid !== user.uid) {
            return res.status(404).json({ error: 'We could not find that submission.' });
        }
        if (report.status === 'declined' || report.status === 'duplicate') {
            return res.status(409).json({ error: 'This submission is closed for new messages.' });
        }
        const now = Date.now();
        if (now - Number(report.lastReporterMessageAt || 0) < REPLY_COOLDOWN_MS) {
            return res.status(429).json({ error: 'Please wait a moment before sending another message.' });
        }
        const moderation = await moderateContent(body);
        if (moderation.flagged) {
            return res.status(400).json({ error: moderation.reason || 'This message could not be accepted by the content filter.' });
        }

        const messageId = 'm_' + crypto.randomBytes(10).toString('hex');
        await db.ref(REPORTS_PATH + '/' + reportId + '/messages/' + messageId).set({
            id: messageId,
            sender: 'reporter',
            body,
            createdAt: now
        });
        await ref.update({
            updatedAt: now,
            lastMessageAt: now,
            lastMessageBy: 'reporter',
            lastReporterMessageAt: now
        });
        const refreshed = await ref.once('value');
        return res.status(201).json({ success: true, report: publicReport(refreshed.val() || {}) });
    } catch (error) {
        console.error('[BSMS Web :: Reports] Reply failed:', error?.message || error);
        return res.status(500).json({ error: 'Your message could not be sent right now.' });
    }
}

async function moderateSubmission(values) {
    const combined = [values.title, values.description, values.steps].filter(Boolean).join('\n\n');
    const result = await moderateContent(combined);
    if (result.flagged) {
        return {
            flagged: true,
            reason: result.reason || 'This submission could not be accepted by the content filter.'
        };
    }
    return { flagged: false };
}

/**
 * Reads the message reference that a message report points at. The client sends
 * a snapshot of the message, so the report still has context if the message is
 * later removed.
 */
function readMessageReference(input) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) return null;

    const id = cleanText(input.id, 120);
    const conversationId = cleanText(input.conversationId, 200);
    const conversationType = input.conversationType === 'gcs' ? 'gcs' : input.conversationType === 'dms' ? 'dms' : '';
    const senderUid = cleanText(input.senderUid, 128);

    if (!id || !ID_PATTERN.test(id)) return null;
    if (!conversationId || !ID_PATTERN.test(conversationId)) return null;
    if (!conversationType || !senderUid) return null;

    const timestamp = Number(input.timestamp);

    return {
        id,
        conversationId,
        conversationType,
        conversationName: cleanText(input.conversationName, 120),
        senderUid,
        senderName: cleanText(input.senderName, 80) || 'Unknown user',
        text: cleanText(input.text, MAX_MESSAGE_TEXT),
        timestamp: Number.isFinite(timestamp) && timestamp > 0 ? Math.round(timestamp) : null
    };
}

export default async function handler(req, res) {
    if (!handleApiCors(req, res)) return;
    if (!db) return res.status(500).json({ error: 'The database is unavailable.' });

    const user = await getUserBySession(req.headers['x-session-id']);
    if (!user) return res.status(401).json({ error: 'Please sign in to view or submit reports and feature requests.' });

    if (req.method === 'GET') return listOwnReports(res, user);
    if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed.' });

    const payload = req.body || {};
    if (payload.action === 'reply') return replyToReport(res, user, payload);

    const type = payload.type === 'feature' ? 'feature' : payload.type === 'bug' ? 'bug' : payload.type === 'message' ? 'message' : '';
    if (!type) return res.status(400).json({ error: 'Choose a bug report, a feature request, or a message report.' });

    let title;
    let category;
    let description;
    let page = '';
    let steps = '';
    let message = null;
    let reason = '';

    if (type === 'message') {
        reason = cleanText(payload.reason, 40);
        if (!MESSAGE_REASONS.has(reason)) return res.status(400).json({ error: 'Choose a reason for the message report.' });
        if (typeof payload.description === 'string' && payload.description.length > MAX_MESSAGE_DETAILS) {
            return res.status(400).json({ error: 'The details are too long.' });
        }

        message = readMessageReference(payload.message);
        if (!message) return res.status(400).json({ error: 'The reported message could not be identified. Reload the chat and try again.' });

        title = 'Message report: ' + MESSAGE_REASONS.get(reason);
        category = 'chat';
        description = cleanText(payload.description, MAX_MESSAGE_DETAILS);
        page = '/chat';
    } else {
        title = cleanText(payload.title, MAX_TITLE);
        category = cleanText(payload.category, 40);
        description = cleanText(payload.description, MAX_DESCRIPTION);
        page = cleanText(payload.page, 200);
        steps = cleanText(payload.steps, MAX_STEPS);

        const allowedCategories = new Set(['accounts', 'chat', 'games', 'events', 'ui', 'performance', 'security', 'other']);
        if (title.length < 4) return res.status(400).json({ error: 'The title must contain at least 4 characters.' });
        if (!allowedCategories.has(category)) return res.status(400).json({ error: 'Choose a valid category.' });
        if (description.length < 10) return res.status(400).json({ error: 'The description must contain at least 10 characters.' });
        if (payload.title?.length > MAX_TITLE || payload.description?.length > MAX_DESCRIPTION || payload.steps?.length > MAX_STEPS) {
            return res.status(400).json({ error: 'One or more fields exceed the allowed length.' });
        }
        if (page && !/^\/?[a-zA-Z0-9/_-]{1,180}$/.test(page)) {
            return res.status(400).json({ error: 'Enter a valid BSMS Web page path.' });
        }
    }

    try {
        const existingSnapshot = await db.ref(REPORTS_PATH).once('value');
        const existingReports = existingSnapshot.val() || {};
        const now = Date.now();
        const recent = Object.values(existingReports).some(report =>
            report && report.reporterUid === user.uid && Number(report.createdAt || 0) > now - SUBMISSION_COOLDOWN_MS
        );
        if (recent) return res.status(429).json({ error: 'Please wait a minute before submitting another report.' });

        const moderation = await moderateSubmission({ title, description, steps });
        if (moderation.flagged) return res.status(400).json({ error: moderation.reason });

        const reportRef = db.ref(REPORTS_PATH).push();
        const reportId = reportRef.key;
        const record = {
            id: reportId,
            type,
            title,
            category,
            description,
            page,
            steps,
            status: 'open',
            adminNotes: '',
            reporterUid: user.uid,
            reporterUsername: String(user.account.username || 'unknown').slice(0, 40),
            reporterDisplayName: String(user.account.displayName || user.account.username || 'Unknown user').slice(0, 80),
            createdAt: now,
            updatedAt: now
        };
        if (type === 'message') {
            record.reason = reason;
            record.message = message;
        }
        await reportRef.set(record);

        return res.status(201).json({ success: true, reportId });
    } catch (error) {
        console.error('[BSMS Web :: Reports] Submission failed:', error?.message || error);
        return res.status(500).json({ error: 'The report could not be saved right now. Please try again later.' });
    }
}
