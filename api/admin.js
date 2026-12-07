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
import { mediaUrl, safeMediaStringUrl } from '../lib/media-url.js';

function validId(value, maxLen = 128) {
    return typeof value === 'string' && value.length >= 1 && value.length <= maxLen && /^[a-zA-Z0-9_-]+$/.test(value);
}

function validDbPath(p) {
    if (typeof p !== 'string' || !p.trim() || p === '/') return false;
    const parts = p.split('/').filter(Boolean);
    if (parts.length === 0) return false;
    return !parts.some((part) => part === '.' || part === '..' || part.includes('\0') || part === '__proto__' || part === 'prototype' || part === 'constructor');
}

function sanitizeAccountForAdmin(account) {
    const copy = { ...account };
    const hasPassword = Boolean(copy.password);
    delete copy.password;
    delete copy.creator_session_id;
    copy.hasPassword = hasPassword;
    if (copy.avatar && typeof copy.avatar === 'object' && copy.avatar.type === 'media' && /^[a-f0-9]{64}$/.test(copy.avatar.mediaId || '')) {
        copy.avatar = mediaUrl(copy.avatar);
    } else if (typeof copy.avatar === 'string') {
        copy.avatar = mediaUrl(copy.avatar) || '';
    }
    return copy;
}

async function revokeAllSessionsForUser(uid, account) {
    const sids = Object.keys(account?.sessions || {});
    await db.ref(`/accounts/${uid}/sessions`).remove().catch(() => {});
    await Promise.all(sids.map((sid) => db.ref(`/session_index/${sid}`).remove().catch(() => {})));
}

// Verify session belongs to an owner, admin or moderator
async function verifyStaff(sessionId) {
    if (!validId(sessionId, 256) || !db) return null;
    const snap = await db.ref('/accounts').once('value');
    const accounts = snap.val() || {};

    for (const [uid, acc] of Object.entries(accounts)) {
        if (acc && acc.account_status !== 'deleted' && acc.sessions && acc.sessions[sessionId]) {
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

    const sessionId = String(req.headers['x-session-id'] || '').trim();
    const staffUser = await verifyStaff(sessionId);

    if (!staffUser) {
        return res.status(403).json({ error: 'Unauthorized: Staff privileges required.' });
    }
    if (legalAcceptanceRequired(staffUser.account)) {
        return res.status(428).json({ error: 'Legal policy acceptance is required.', code: 'LEGAL_ACCEPTANCE_REQUIRED' });
    }

    const callerRole = staffUser.account.role;
    const isOwner = callerRole === 'owner';
    const isMod = callerRole === 'mod';
    const payload = typeof req.body === 'string' ? (() => {
        try { return JSON.parse(req.body || '{}'); } catch { return {}; }
    })() : (req.body || {});
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
        return res.status(400).json({ error: 'Invalid request payload.' });
    }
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
                const rawAccounts = accountsSnap.val() || {};
                const accounts = {};
                for (const [uid, account] of Object.entries(rawAccounts)) {
                    if (!account || typeof account !== 'object') continue;
                    accounts[uid] = sanitizeAccountForAdmin(account);
                }
                return res.status(200).json({
                    accounts,
                    banned_devices: devicesSnap.val() || {},
                    callerRole: callerRole,
                    callerUid: staffUser.uid
                });
            }

            case 'bulkBan': {
                if (!isOwner) {
                    return res.status(403).json({ error: 'Forbidden: Only the server owner can perform bulk bans.' });
                }
                const { targetUids = [], reason = 'Bulk banned by administration.', ban_expires = null } = payload;
                if (!Array.isArray(targetUids) || targetUids.length > 500) {
                    return res.status(400).json({ error: 'Invalid target user list.' });
                }
                const cleanReason = typeof reason === 'string' && reason.trim() ? reason.trim().slice(0, 500) : 'Bulk banned by administration.';
                const cleanExpires = (typeof ban_expires === 'number' && Number.isFinite(ban_expires) && ban_expires > 0) ? ban_expires : null;
                let bannedCount = 0;
                for (const tUid of targetUids) {
                    if (!validId(tUid) || tUid === staffUser.uid) continue;
                    const tSnap = await db.ref(`/accounts/${tUid}`).once('value');
                    const tAcc = tSnap.val();
                    if (!tAcc || tAcc.role === 'owner' || tAcc.account_status === 'deleted') continue;

                    await db.ref(`/accounts/${tUid}`).update({
                        account_status: 'banned',
                        ban_reason: cleanReason,
                        ban_expires: cleanExpires
                    });
                    await revokeAllSessionsForUser(tUid, tAcc);
                    bannedCount++;
                }
                return res.status(200).json({ success: true, bannedCount });
            }

            case 'updateUser': {
                const { targetUid, updates, newPassword } = payload;
                if (!validId(targetUid) || !updates || typeof updates !== 'object' || Array.isArray(updates)) {
                    return res.status(400).json({ error: 'Missing or invalid targetUid or updates.' });
                }

                const targetSnap = await db.ref(`/accounts/${targetUid}`).once('value');
                const targetAcc = targetSnap.val();
                if (!targetAcc) return res.status(404).json({ error: 'Target user not found.' });

                if (targetAcc.role === 'owner' && !isOwner) {
                    return res.status(403).json({ error: 'Admins cannot modify the server owner.' });
                }

                if (!isOwner) {
                    if (updates.role === 'owner') {
                        return res.status(403).json({ error: 'Only the server owner can transfer ownership.' });
                    }
                    if (updates.role === 'admin' && targetAcc.role !== 'admin') {
                        return res.status(403).json({ error: 'Forbidden: Only the server owner can promote users to Administrator.' });
                    }
                    if (targetAcc.role === 'admin' && targetUid !== staffUser.uid) {
                        if (updates.account_status === 'banned' || updates.account_status === 'deleted') {
                            return res.status(403).json({ error: 'Admins cannot ban or delete other administrators.' });
                        }
                        if (updates.role !== undefined && updates.role !== 'admin') {
                            return res.status(403).json({ error: 'Admins cannot demote other administrators.' });
                        }
                    }
                }

                const finalUpdates = {};
                if (updates.username !== undefined) {
                    if (typeof updates.username !== 'string' || !/^[a-zA-Z0-9_.-]{3,20}$/.test(updates.username.trim())) {
                        return res.status(400).json({ error: 'Invalid username format.' });
                    }
                    finalUpdates.username = updates.username.trim();
                }
                if (updates.displayName !== undefined) {
                    if (typeof updates.displayName !== 'string' || updates.displayName.length > 40) {
                        return res.status(400).json({ error: 'Invalid display name.' });
                    }
                    finalUpdates.displayName = updates.displayName.trim();
                }
                if (updates.email !== undefined) {
                    if (typeof updates.email !== 'string' || updates.email.length > 254) {
                        return res.status(400).json({ error: 'Invalid email.' });
                    }
                    finalUpdates.email = updates.email.trim();
                }
                if (updates.bio !== undefined) {
                    if (typeof updates.bio !== 'string' || updates.bio.length > 500) {
                        return res.status(400).json({ error: 'Invalid bio.' });
                    }
                    finalUpdates.bio = updates.bio;
                }
                if (updates.avatar !== undefined) {
                    if (!updates.avatar) {
                        finalUpdates.avatar = '';
                    } else if (typeof updates.avatar === 'string') {
                        const safe = safeMediaStringUrl(updates.avatar);
                        if (!safe || safe.length > 512) return res.status(400).json({ error: 'Invalid avatar URL.' });
                        finalUpdates.avatar = safe;
                    } else if (typeof updates.avatar === 'object' && updates.avatar.type === 'media' && /^[a-f0-9]{64}$/.test(updates.avatar.mediaId || '')) {
                        finalUpdates.avatar = {
                            type: 'media',
                            mediaId: updates.avatar.mediaId,
                            mimeType: String(updates.avatar.mimeType || 'image/png')
                        };
                    } else {
                        return res.status(400).json({ error: 'Invalid avatar format.' });
                    }
                }
                if (updates.role !== undefined) {
                    const allowedRoles = new Set(['user', 'mod', 'admin', 'owner', '', null]);
                    if (!allowedRoles.has(updates.role)) return res.status(400).json({ error: 'Invalid role.' });
                    finalUpdates.role = updates.role || 'user';
                }
                if (updates.verified !== undefined) finalUpdates.verified = Boolean(updates.verified);
                if (updates.isDeveloper !== undefined) finalUpdates.isDeveloper = Boolean(updates.isDeveloper);
                if (updates.account_status !== undefined) {
                    if (!['active', 'banned', 'deleted'].includes(updates.account_status)) {
                        return res.status(400).json({ error: 'Invalid account status.' });
                    }
                    finalUpdates.account_status = updates.account_status;
                }
                if (updates.ban_reason !== undefined) {
                    finalUpdates.ban_reason = typeof updates.ban_reason === 'string' ? updates.ban_reason.slice(0, 500) : null;
                }
                if (updates.ban_expires !== undefined) {
                    finalUpdates.ban_expires = (typeof updates.ban_expires === 'number' && Number.isFinite(updates.ban_expires)) ? updates.ban_expires : null;
                }

                if (finalUpdates.role === 'owner' && targetAcc.role !== 'owner') {
                    const allSnap = await db.ref('/accounts').once('value');
                    const allAccounts = allSnap.val() || {};
                    for (const [accId, acc] of Object.entries(allAccounts)) {
                        if (acc && acc.role === 'owner' && accId !== targetUid) {
                            await db.ref(`/accounts/${accId}/role`).set('admin');
                        }
                    }
                }

                if (newPassword !== undefined && newPassword !== null && String(newPassword).trim() !== '') {
                    if (typeof newPassword !== 'string' || newPassword.trim().length < 6 || newPassword.trim().length > 256) {
                        return res.status(400).json({ error: 'New password must be between 6 and 256 characters.' });
                    }
                    finalUpdates.password = await hashPassword(newPassword.trim());
                }

                await db.ref(`/accounts/${targetUid}`).update(finalUpdates);

                if (finalUpdates.account_status === 'banned' || finalUpdates.account_status === 'deleted' || finalUpdates.password) {
                    await revokeAllSessionsForUser(targetUid, targetAcc);
                }

                return res.status(200).json({ success: true });
            }

            case 'revokeSession': {
                const { targetUid, targetSessionId } = payload;
                if (!validId(targetUid) || !validId(targetSessionId, 256)) {
                    return res.status(400).json({ error: 'Invalid session parameters.' });
                }
                const targetSnap = await db.ref(`/accounts/${targetUid}`).once('value');
                const targetAcc = targetSnap.val();
                if (!targetAcc) return res.status(404).json({ error: 'Target user not found.' });
                if (targetAcc.role === 'owner' && !isOwner) {
                    return res.status(403).json({ error: 'Admins cannot revoke server owner sessions.' });
                }
                await db.ref(`/accounts/${targetUid}/sessions/${targetSessionId}`).remove();
                await db.ref(`/session_index/${targetSessionId}`).remove();
                return res.status(200).json({ success: true });
            }

            case 'banDevice': {
                const { deviceId, reason, ban_expires } = payload;
                if (!validId(deviceId, 256)) return res.status(400).json({ error: 'Missing or invalid deviceId.' });

                await db.ref(`/banned_devices/${deviceId}`).set({
                    reason: typeof reason === 'string' && reason.trim() ? reason.trim().slice(0, 500) : 'This device has been permanently banned from the ecosystem.',
                    ban_expires: (typeof ban_expires === 'number' && Number.isFinite(ban_expires)) ? ban_expires : null
                });
                return res.status(200).json({ success: true });
            }

            case 'unbanDevice': {
                const { deviceId } = payload;
                if (!validId(deviceId, 256)) return res.status(400).json({ error: 'Missing or invalid deviceId.' });
                await db.ref(`/banned_devices/${deviceId}`).remove();
                return res.status(200).json({ success: true });
            }

            case 'getDB': {
                if (!isOwner) {
                    return res.status(403).json({ error: 'Forbidden: Only the Owner can access the raw database inspector.' });
                }
                const snap = await db.ref('/').once('value');
                const rawDb = snap.val() || {};
                if (rawDb.accounts && typeof rawDb.accounts === 'object') {
                    const sanitizedAccounts = {};
                    for (const [uid, acc] of Object.entries(rawDb.accounts)) {
                        sanitizedAccounts[uid] = acc && typeof acc === 'object' ? sanitizeAccountForAdmin(acc) : acc;
                    }
                    rawDb.accounts = sanitizedAccounts;
                }
                return res.status(200).json(rawDb);
            }

            case 'updateDBNode': {
                if (!isOwner) {
                    return res.status(403).json({ error: 'Forbidden: Only the Owner can modify the raw database.' });
                }
                const { path, value } = payload;
                if (!validDbPath(path)) return res.status(400).json({ error: "Invalid database path." });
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
