/*
 * BSMS Web
 * Copyright © 2026 Jellyfish Jelly
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { db } from './db.js';
import { handleApiCors } from '../lib/api-cors.js';
import crypto from 'crypto';
import { hashPassword } from './passwords.js';
import { legalAcceptanceRequired } from './legal-policy.js';
import { mediaUrl } from '../lib/media-url.js';
import { moderateContent } from './moderation.js';

// Verify session belongs to an owner, admin or moderator
async function verifyStaff(sessionId) {
    if (!sessionId || !db) return null;
    const snap = await db.ref('/accounts').once('value');
    const accounts = snap.val() || {};
    
    for (const [uid, acc] of Object.entries(accounts)) {
        if (acc.sessions && acc.sessions[sessionId]) {
            if ((acc.role === 'owner' || acc.role === 'admin' || acc.role === 'mod') && acc.account_status !== 'banned') {
                return { uid, account: acc };
            }
            return null;
        }
    }
    return null;
}

export default async function handler(req, res) {
    if (!handleApiCors(req, res)) return;
    if (req.method !== 'POST') {
        return res.status(405).json({ error: 'Method not allowed' });
    }
    if (!db) {
        return res.status(500).json({ error: "Database failed to initialize." });
    }

    const sessionId = req.headers['x-session-id'];
    const staffUser = await verifyStaff(sessionId);
    
    if (!staffUser) {
        return res.status(403).json({ error: 'Unauthorized: Staff privileges required.' });
    }
    if (await legalAcceptanceRequired(staffUser.account)) {
        return res.status(428).json({ error: 'Legal policy acceptance is required.', code: 'LEGAL_ACCEPTANCE_REQUIRED' });
    }

    const callerRole = staffUser.account.role;
    const isOwner = callerRole === 'owner';
    const isMod = callerRole === 'mod';
    const payload = req.body || {};
    const action = req.query.action || payload.action;

    // Enforce Moderator read-only restriction
    if (isMod && !['getUsers', 'getReports', 'getSupportConversations', 'getSupportConversation'].includes(action)) {
        return res.status(403).json({ error: 'Moderator Read-Only: Moderation edits and bans are reserved for administrators.' });
    }

    try {
        switch (action) {
            case 'getReports': {
                const reportsSnap = await db.ref('/reports').once('value');
                const reports = reportsSnap.val() || {};
                const list = Object.values(reports).filter(report => report && typeof report === 'object').sort((a, b) => Number(b.createdAt || 0) - Number(a.createdAt || 0));
                return res.status(200).json({ reports: list, callerRole });
            }

            case 'updateReport': {
                if (isMod) return res.status(403).json({ error: 'Moderators have read-only access to reports.' });
                const { reportId, status, adminNotes = '' } = payload;
                const allowedStatuses = new Set(['open', 'under_review', 'planned', 'in_progress', 'resolved', 'declined', 'duplicate']);
                if (typeof reportId !== 'string' || !/^[a-zA-Z0-9_-]{1,100}$/.test(reportId)) return res.status(400).json({ error: 'Invalid report reference.' });
                if (!allowedStatuses.has(status)) return res.status(400).json({ error: 'Choose a valid report status.' });
                if (typeof adminNotes !== 'string' || adminNotes.length > 2000) return res.status(400).json({ error: 'Admin notes must be 2,000 characters or fewer.' });
                const reportRef = db.ref('/reports/' + reportId);
                const reportSnap = await reportRef.once('value');
                if (!reportSnap.exists()) return res.status(404).json({ error: 'Report not found.' });
                await reportRef.update({ status, adminNotes: adminNotes.trim(), updatedAt: Date.now(), updatedByUid: staffUser.uid });
                return res.status(200).json({ success: true });
            }

            case 'replyReport': {
                if (isMod) return res.status(403).json({ error: 'Moderators have read-only access to reports.' });
                const { reportId } = payload;
                const body = typeof payload.message === 'string' ? payload.message.trim() : '';
                if (typeof reportId !== 'string' || !/^[a-zA-Z0-9_-]{1,100}$/.test(reportId)) return res.status(400).json({ error: 'Invalid report reference.' });
                if (!body || body.length > 2000) return res.status(400).json({ error: 'Replies must contain 1 to 2,000 characters.' });
                const ref = db.ref('/reports/' + reportId);
                const snap = await ref.once('value');
                const report = snap.val();
                if (!report) return res.status(404).json({ error: 'Report not found.' });
                const moderation = await moderateContent(body);
                if (moderation.flagged) return res.status(400).json({ error: moderation.reason || 'This reply could not be accepted by the content filter.' });
                const messageId = 'm_' + crypto.randomBytes(10).toString('hex');
                const now = Date.now();
                await db.ref('/reports/' + reportId + '/messages/' + messageId).set({
                    id: messageId,
                    sender: 'staff',
                    senderName: String(staffUser.account.displayName || staffUser.account.username || 'BSMS Web team').slice(0, 80),
                    body,
                    createdAt: now
                });
                await ref.update({ updatedAt: now, lastMessageAt: now, lastMessageBy: 'staff', lastStaffMessageAt: now });
                return res.status(200).json({ success: true });
            }

            case 'deleteReport': {
                if (isMod) return res.status(403).json({ error: 'Moderators have read-only access to reports.' });
                const { reportId } = payload;
                if (typeof reportId !== 'string' || !/^[a-zA-Z0-9_-]{1,100}$/.test(reportId)) return res.status(400).json({ error: 'Invalid report reference.' });
                const reportRef = db.ref('/reports/' + reportId);
                const reportSnap = await reportRef.once('value');
                if (!reportSnap.exists()) return res.status(404).json({ error: 'Report not found.' });
                await reportRef.remove();
                return res.status(200).json({ success: true });
            }


            case 'getSupportConversations': {
                const supportSnap = await db.ref('/support_conversations').once('value');
                const conversations = supportSnap.val() || {};
                const list = Object.values(conversations).filter(item => item && typeof item === 'object').map(item => ({
                    id: item.id,
                    subject: item.subject || 'General support',
                    status: item.status || 'open',
                    createdAt: item.createdAt || null,
                    updatedAt: item.updatedAt || null,
                    lastMessageAt: item.lastMessageAt || item.updatedAt || null,
                    lastMessageBy: item.lastMessageBy || 'visitor',
                    messageCount: Object.keys(item.messages || {}).length
                })).sort((a, b) => Number(b.lastMessageAt || 0) - Number(a.lastMessageAt || 0));
                return res.status(200).json({ conversations: list, callerRole });
            }

            case 'getSupportConversation': {
                const { conversationId } = payload;
                if (typeof conversationId !== 'string' || !/^[a-zA-Z0-9_-]{8,100}$/.test(conversationId)) return res.status(400).json({ error: 'Invalid conversation reference.' });
                const snap = await db.ref('/support_conversations/' + conversationId).once('value');
                const conversation = snap.val();
                if (!conversation) return res.status(404).json({ error: 'Conversation not found.' });
                const { accessKeyHash, ...safeConversation } = conversation;
                safeConversation.messages = Object.values(conversation.messages || {}).sort((a, b) => Number(a.createdAt || 0) - Number(b.createdAt || 0));
                return res.status(200).json({ conversation: safeConversation, callerRole });
            }

            case 'replySupportConversation': {
                if (isMod) return res.status(403).json({ error: 'Moderators have read-only access to support conversations.' });
                const { conversationId } = payload;
                const body = typeof payload.message === 'string' ? payload.message.trim() : '';
                if (typeof conversationId !== 'string' || !/^[a-zA-Z0-9_-]{8,100}$/.test(conversationId)) return res.status(400).json({ error: 'Invalid conversation reference.' });
                if (!body || body.length > 3000) return res.status(400).json({ error: 'Replies must contain 1 to 3,000 characters.' });
                const ref = db.ref('/support_conversations/' + conversationId);
                const snap = await ref.once('value');
                const conversation = snap.val();
                if (!conversation) return res.status(404).json({ error: 'Conversation not found.' });
                if (conversation.status === 'closed') return res.status(409).json({ error: 'This conversation is closed.' });
                const messageId = 'm_' + crypto.randomBytes(10).toString('hex');
                const now = Date.now();
                await db.ref('/support_conversations/' + conversationId + '/messages/' + messageId).set({
                    id: messageId,
                    sender: 'admin',
                    senderName: String(staffUser.account.displayName || staffUser.account.username || 'BSMS Web Admin').slice(0, 80),
                    body,
                    createdAt: now
                });
                await ref.update({ updatedAt: now, lastMessageAt: now, lastMessageBy: 'admin' });
                return res.status(200).json({ success: true });
            }

            case 'setSupportConversationStatus': {
                if (isMod) return res.status(403).json({ error: 'Moderators have read-only access to support conversations.' });
                const { conversationId, status } = payload;
                if (typeof conversationId !== 'string' || !/^[a-zA-Z0-9_-]{8,100}$/.test(conversationId) || !['open', 'closed'].includes(status)) return res.status(400).json({ error: 'Invalid conversation or status.' });
                const ref = db.ref('/support_conversations/' + conversationId);
                const snap = await ref.once('value');
                if (!snap.exists()) return res.status(404).json({ error: 'Conversation not found.' });
                await ref.update({ status, updatedAt: Date.now() });
                return res.status(200).json({ success: true });
            }

            case 'getUsers': {
                const [accountsSnap, devicesSnap] = await Promise.all([
                    db.ref('/accounts').once('value'),
                    db.ref('/banned_devices').once('value')
                ]);
                const accounts = accountsSnap.val() || {};
                for (const account of Object.values(accounts)) {
                    if (account.avatar && typeof account.avatar === 'object' && account.avatar.type === 'media' && /^[a-f0-9]{64}$/.test(account.avatar.mediaId || '')) {
                        account.avatar = mediaUrl(account.avatar);
                    }
                }
                return res.status(200).json({
                    accounts,
                    banned_devices: devicesSnap.val() || {},
                    callerRole: callerRole,
                    callerUid: staffUser.uid
                });
            }

            case 'bulkBan': {
                // Strictly owner only: only owners can bulk ban people
                if (!isOwner) {
                    return res.status(403).json({ error: 'Forbidden: Only the server owner can perform bulk bans.' });
                }
                const { targetUids = [], reason = 'Bulk banned by administration.', ban_expires = null } = payload;
                let bannedCount = 0;
                for (const tUid of targetUids) {
                    const tSnap = await db.ref(`/accounts/${tUid}`).once('value');
                    const tAcc = tSnap.val() || {};
                    if (tUid === staffUser.uid) continue;

                    await db.ref(`/accounts/${tUid}`).update({
                        account_status: 'banned',
                        ban_reason: reason,
                        ban_expires: ban_expires
                    });
                    bannedCount++;
                }
                return res.status(200).json({ success: true, bannedCount });
            }

            case 'updateUser': {
                const { targetUid, updates, newPassword } = payload;
                if (!targetUid || !updates) return res.status(400).json({ error: 'Missing targetUid or updates.' });

                const targetSnap = await db.ref(`/accounts/${targetUid}`).once('value');
                const targetAcc = targetSnap.val() || {};

                // Target is owner - only the owner can modify themselves, admins cannot touch the owner
                if (targetAcc.role === 'owner' && !isOwner) {
                    return res.status(403).json({ error: 'Admins cannot modify the server owner.' });
                }

                // If caller is admin (not owner):
                if (!isOwner) {
                    // Cannot promote anyone to owner
                    if (updates.role === 'owner') {
                        return res.status(403).json({ error: 'Only the server owner can transfer ownership.' });
                    }
                    // Only owners can make other people admin! Admins cannot make other people admin
                    if (updates.role === 'admin' && targetAcc.role !== 'admin') {
                        return res.status(403).json({ error: 'Forbidden: Only the server owner can promote users to Administrator.' });
                    }
                    // Admins cannot ban other admins
                    if (targetAcc.role === 'admin' && targetUid !== staffUser.uid) {
                        if (updates.account_status === 'banned') {
                            return res.status(403).json({ error: 'Admins cannot ban other administrators.' });
                        }
                        if (updates.role && updates.role !== 'admin') {
                            return res.status(403).json({ error: 'Admins cannot demote other administrators.' });
                        }
                    }
                }

                // Strict single-owner enforcement: if someone is set to owner, demote existing owner to admin
                if (updates.role === 'owner' && targetAcc.role !== 'owner') {
                    const allSnap = await db.ref('/accounts').once('value');
                    const allAccounts = allSnap.val() || {};
                    for (const [accId, acc] of Object.entries(allAccounts)) {
                        if (acc.role === 'owner' && accId !== targetUid) {
                            await db.ref(`/accounts/${accId}/role`).set('admin');
                        }
                    }
                }

                const finalUpdates = { ...updates };
                
                // If admin typed a new password, store a modern scrypt hash.
                if (newPassword && newPassword.trim() !== '') {
                    finalUpdates.password = await hashPassword(newPassword.trim());
                }

                await db.ref(`/accounts/${targetUid}`).update(finalUpdates);
                return res.status(200).json({ success: true });
            }

            case 'revokeSession': {
                const { targetUid, targetSessionId } = payload;
                if (!targetUid || !targetSessionId) return res.status(400).json({ error: 'Missing session parameters.' });
                await db.ref(`/accounts/${targetUid}/sessions/${targetSessionId}`).remove();
                return res.status(200).json({ success: true });
            }

            case 'banDevice': {
                const { deviceId, reason, ban_expires } = payload;
                if (!deviceId) return res.status(400).json({ error: 'Missing deviceId.' });
                
                // Matches evaluateAndClearBans in auth.js
                await db.ref(`/banned_devices/${deviceId}`).set({
                    reason: reason || 'This device has been permanently banned from the ecosystem.',
                    ban_expires: ban_expires || null
                });
                return res.status(200).json({ success: true });
            }

            case 'unbanDevice': {
                const { deviceId } = payload;
                if (!deviceId) return res.status(400).json({ error: 'Missing deviceId.' });
                await db.ref(`/banned_devices/${deviceId}`).remove();
                return res.status(200).json({ success: true });
            }

            case 'getDB': {
                // Strictly owner only! Admins cannot access raw db inspector
                if (!isOwner) {
                    return res.status(403).json({ error: 'Forbidden: Only the Owner can access the raw database inspector.' });
                }
                const snap = await db.ref('/').once('value');
                return res.status(200).json(snap.val() || {});
            }

            case 'updateDBNode': {
                // Strictly owner only! Admins cannot modify raw db
                if (!isOwner) {
                    return res.status(403).json({ error: 'Forbidden: Only the Owner can modify the raw database.' });
                }
                const { path, value } = payload;
                if (!path || path === '/') return res.status(400).json({ error: "Invalid database path." });
                await db.ref(path).set(value);
                return res.status(200).json({ success: true });
            }

            default:
                return res.status(400).json({ error: 'Unknown admin action.' });
        }
    } catch (err) {
        console.error('[BSMS Web :: Admin] Error:', err);
        return res.status(500).json({ error: err.message || 'Internal server error.' });
    }
}
