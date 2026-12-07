/*
 * BSMS Web
 * Copyright © 2026 Jellyfish Jelly
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { db, admin, requestMacApi } from './db.js';
import { handleApiCors } from '../lib/api-cors.js';
import crypto from 'crypto';
import { moderateContent } from './moderation.js';
import { legalAcceptanceRequired } from './legal-policy.js';

const MEDIA_UPLOAD_TYPES = new Set([
    'image/jpeg', 'image/png', 'image/gif', 'image/webp', 'image/avif', 'image/heic',
    'audio/webm', 'audio/mpeg', 'audio/mp4', 'audio/ogg',
    'video/mp4', 'video/quicktime', 'video/webm', 'video/x-matroska',
    'application/pdf', 'text/plain', 'text/csv', 'application/rtf', 'application/json',
    'application/msword', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'application/vnd.ms-excel', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'application/vnd.ms-powerpoint', 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    'application/zip', 'application/x-7z-compressed', 'application/x-rar-compressed',
    'application/gzip', 'application/x-tar', 'audio/wav', 'audio/aac', 'audio/flac',
    'application/octet-stream'
]);

const IMAGE_MEDIA_TYPES = new Set([
    'image/jpeg', 'image/png', 'image/gif', 'image/webp', 'image/avif', 'image/heic'
]);

function validId(value, maxLen = 128) {
    return typeof value === 'string' && value.length >= 1 && value.length <= maxLen && /^[a-zA-Z0-9_-]+$/.test(value);
}

function validCid(value) {
    if (typeof value !== 'string' || value.length < 1 || value.length > 180) return false;
    if (!/^[A-Za-z0-9._~%-]+$/.test(value)) return false;
    if (value === '.' || value === '..' || value.includes('/') || value.includes('\\')) return false;
    try {
        const decoded = decodeURIComponent(value);
        if (decoded === '.' || decoded === '..' || decoded.includes('/') || decoded.includes('\\') || decoded.includes('\0')) return false;
        if (decoded === '__proto__' || decoded === 'prototype' || decoded === 'constructor') return false;
    } catch {
        return false;
    }
    return value !== '__proto__' && value !== 'prototype' && value !== 'constructor';
}

function hasUnsafeControlChars(text) {
    return /[\x00-\x08\x0B\x0C\x0E-\x1F\x7F\u202A-\u202E\u2066-\u2069]/.test(text);
}

function isValidImageMedia(obj) {
    return Boolean(
        obj &&
        typeof obj === 'object' &&
        !Array.isArray(obj) &&
        obj.type === 'media' &&
        /^[a-f0-9]{64}$/.test(obj.mediaId || '') &&
        IMAGE_MEDIA_TYPES.has(String(obj.mimeType || '').toLowerCase())
    );
}

function isValidColor(val) {
    return typeof val === 'string' && (/^#[0-9a-fA-F]{3,8}$/.test(val.trim()) || /^[a-zA-Z]{1,24}$/.test(val.trim()));
}

async function rejectFlaggedContent(res, value, label = 'Content') {
    const result = await moderateContent(value);
    if (!result.flagged) return null;
    return res.status(400).json({
        error: `${label} was blocked by moderation: ${result.reason}`,
        moderation: { flagged: true, reasons: result.reasons, categories: result.categories || [], sources: result.sources || [] }
    });
}

async function getUserBySession(sessionId) {
    if (!validId(sessionId, 256) || !db) return null;
    try {
        const result = await requestMacApi('GET', '/v1/auth/session?sessionId=' + encodeURIComponent(sessionId));
        if (!result?.uid || !validId(result.uid)) return null;

        const accountSnapshot = await db.ref('/accounts/' + result.uid).once('value');
        const account = accountSnapshot.val();
        if (!account || account.account_status === 'deleted') return null;

        return { uid: result.uid, account };
    } catch {
        return null;
    }
}

export default async function handler(req, res) {
    if (!handleApiCors(req, res)) return;
    if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });
    if (!db) return res.status(500).json({ error: "Database failed to initialize. Check environment variables." });

    const payload = typeof req.body === 'string' ? (() => {
        try { return JSON.parse(req.body || '{}'); } catch { return {}; }
    })() : (req.body || {});
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
        return res.status(400).json({ error: 'Invalid request payload.' });
    }
    const action = req.query.action || payload.action;
    const sessionId = String(req.headers['x-session-id'] || '').trim();

    try {
        const userLookup = await getUserBySession(sessionId);
        if (!userLookup) return res.status(401).json({ error: 'Unauthorized session.' });

        const { uid, account } = userLookup;

        if (account.account_status === 'banned') {
            return res.status(403).json({
                error: 'Account banned.',
                account_status: 'banned',
                banType: 'account',
                reason: account.ban_reason || null,
                ban_expires: account.ban_expires || null
            });
        }
        if (legalAcceptanceRequired(account)) {
            return res.status(428).json({ error: 'Legal policy acceptance is required.', code: 'LEGAL_ACCEPTANCE_REQUIRED' });
        }

        await db.ref(`/accounts/${uid}/sessions/${sessionId}/lastActive`).set(Date.now());

        switch (action) {
            case 'sync': {
                const chatData = await requestMacApi('GET', '/v1/chat/sync?uid=' + encodeURIComponent(uid));
                const hiddenDms = account.hidden_dms ? Object.keys(account.hidden_dms) : [];
                return res.status(200).json({
                    myUid: uid,
                    users: chatData.users || {},
                    accounts: chatData.accounts || {},
                    channels: chatData.channels || {},
                    hiddenDms
                });
            }

            case 'messages': {
                const { cid, type, limit = 20, beforeId } = payload;
                if (!validCid(cid) || !['dms', 'gcs'].includes(type)) {
                    return res.status(400).json({ error: 'Missing or invalid channel data.' });
                }

                if (type === 'gcs' && cid === 'gc-general') {
                    const generalSnap = await db.ref('/chat/conversations/gcs/gc-general').once('value');
                    const general = generalSnap.val();
                    if (!general) {
                        await db.ref('/chat/conversations/gcs/gc-general').set({
                            name: 'BSMS General',
                            _type: 'gcs',
                            _id: 'gc-general',
                            config: { joinCode: 'GENERAL', allowCustomNicknames: true, lastMessageId: 100000 },
                            members: { [uid]: { role: 'member', joinedAt: Date.now() } },
                            messages: {}
                        });
                    } else if (!general.members || !general.members[uid]) {
                        await db.ref(`/chat/conversations/gcs/gc-general/members/${uid}`).set({ role: 'member', joinedAt: Date.now() });
                    }
                }

                const query = new URLSearchParams({
                    uid,
                    cid: String(cid),
                    type: String(type),
                    limit: String(Math.max(1, Math.min(50, Number.parseInt(limit, 10) || 20)))
                });
                if (beforeId && validId(String(beforeId), 64)) query.set('beforeId', String(beforeId));
                const result = await requestMacApi('GET', '/v1/chat/messages?' + query.toString());
                return res.status(200).json(result);
            }

            case 'sendMessage': {
                const { cid, type, content, contentType = 'text', attachmentName, repliedTo } = payload;
                if (!validCid(cid) || !['dms', 'gcs'].includes(type) || !content) {
                    return res.status(400).json({ error: "Missing or invalid message payload." });
                }

                const chSnap = await db.ref(`/chat/conversations/${type}/${cid}`).once('value');
                const channel = chSnap.val();
                if (!channel || !channel.members || !channel.members[uid]) return res.status(403).json({ error: "Not a member." });

                let safeContent = content;
                const mediaContent = content && typeof content === 'object' && !Array.isArray(content) &&
                    content.type === 'media' && /^[a-f0-9]{64}$/.test(content.mediaId || '') &&
                    MEDIA_UPLOAD_TYPES.has(String(content.mimeType || '').toLowerCase());
                if (['file', 'image', 'audio', 'video'].includes(contentType)) {
                    if (!mediaContent) return res.status(400).json({ error: 'A valid uploaded media file is required.' });
                    const mimeType = String(content.mimeType).toLowerCase();
                    if (contentType === 'image' && !mimeType.startsWith('image/')) return res.status(400).json({ error: 'Image message has an invalid media type.' });
                    if (contentType === 'audio' && !mimeType.startsWith('audio/')) return res.status(400).json({ error: 'Audio message has an invalid media type.' });
                    if (contentType === 'video' && !mimeType.startsWith('video/')) return res.status(400).json({ error: 'Video message has an invalid media type.' });
                    safeContent = { type: 'media', mediaId: content.mediaId, mimeType };
                } else if (contentType !== 'text' && contentType !== 'poll' && contentType !== 'invite') {
                    return res.status(400).json({ error: 'Unsupported message type.' });
                }

                if (contentType === 'text') {
                    if (typeof content !== 'string' || !content.trim() || content.length > 100 || hasUnsafeControlChars(content)) {
                        return res.status(400).json({ error: 'Message must be 1-100 valid characters.' });
                    }
                    const messageModerationResponse = await rejectFlaggedContent(res, content, 'Message');
                    if (messageModerationResponse) return messageModerationResponse;
                } else if (contentType === 'poll') {
                    if (!content || typeof content !== 'object' || Array.isArray(content) ||
                        typeof content.pollQuestion !== 'string' || !content.pollQuestion.trim() || content.pollQuestion.length > 200 ||
                        !content.pollOptions || typeof content.pollOptions !== 'object' || Array.isArray(content.pollOptions)) {
                        return res.status(400).json({ error: 'Invalid poll format.' });
                    }
                    const optionEntries = Object.entries(content.pollOptions);
                    if (optionEntries.length < 2 || optionEntries.length > 10) {
                        return res.status(400).json({ error: 'Polls must have between 2 and 10 options.' });
                    }
                    const pollQuestionModerationResponse = await rejectFlaggedContent(res, content.pollQuestion, 'Poll question');
                    if (pollQuestionModerationResponse) return pollQuestionModerationResponse;
                    const sanitizedOptions = {};
                    for (const [k, option] of optionEntries) {
                        if (!validId(k, 32) || typeof option !== 'string' || !option.trim() || option.length > 120 || hasUnsafeControlChars(option)) {
                            return res.status(400).json({ error: 'Invalid poll option.' });
                        }
                        const pollOptionModerationResponse = await rejectFlaggedContent(res, option, 'Poll option');
                        if (pollOptionModerationResponse) return pollOptionModerationResponse;
                        sanitizedOptions[k] = option.trim();
                    }
                    safeContent = {
                        pollQuestion: content.pollQuestion.trim(),
                        pollOptions: sanitizedOptions,
                        pollVotes: {}
                    };
                } else if (contentType === 'invite') {
                    if (!content || typeof content !== 'object' || Array.isArray(content) || !validCid(content.groupId)) {
                        return res.status(400).json({ error: 'Invalid group invite.' });
                    }
                    const gSnap = await db.ref(`/chat/conversations/gcs/${content.groupId}`).once('value');
                    const targetGroup = gSnap.val();
                    if (!targetGroup || !targetGroup.members?.[uid]) {
                        return res.status(403).json({ error: 'You can only send invites for groups you belong to.' });
                    }
                    safeContent = {
                        groupId: content.groupId,
                        groupName: String(targetGroup.name || content.groupId).slice(0, 60),
                        groupIcon: isValidImageMedia(targetGroup.config?.icon) ? targetGroup.config.icon : null
                    };
                }

                const lastMsgSnap = await db.ref(`/chat/users/${uid}/lastMessageTimestamp`).once('value');
                const now = Date.now();
                if (type === 'dms' && (now - (lastMsgSnap.val() || 0) < 5000)) {
                    return res.status(429).json({ error: "Please wait 5 seconds before sending another message." });
                }

                const msgIdRef = db.ref(`/chat/conversations/${type}/${cid}/config/lastMessageId`);
                const transactionResult = await msgIdRef.transaction((current) => (current || 99999) + 1);
                const newId = transactionResult.snapshot.val();

                const rr = {};
                for (let mUid in channel.members) rr[mUid] = (mUid === uid);

                const userAcc = userLookup.account || {};
                const senderColor = userAcc.nameColor || userAcc.chatColor || null;
                const safeRepliedTo = repliedTo && typeof repliedTo === 'object' && !Array.isArray(repliedTo) && validId(String(repliedTo.id || ''), 64)
                    ? {
                        id: String(repliedTo.id),
                        senderName: String(repliedTo.senderName || 'Member').slice(0, 40),
                        text: String(repliedTo.text || '').slice(0, 120)
                    }
                    : false;

                const msgObj = {
                    senderUid: uid,
                    timestamp: admin.database.ServerValue.TIMESTAMP,
                    content: safeContent,
                    contentType: contentType,
                    readReceipts: rr,
                    status: { unsent: false, deletedByMod: false, pinned: false, repliedTo: safeRepliedTo }
                };
                if (senderColor) msgObj.senderColor = senderColor;
                if (typeof attachmentName === 'string' && attachmentName.trim()) {
                    const safeName = Array.from(attachmentName.trim()).filter(character => {
                        const code = character.charCodeAt(0);
                        return code >= 32 && code !== 127 && character !== '/' && character !== String.fromCharCode(92);
                    }).join('').slice(0, 180);
                    if (safeName) msgObj.attachmentName = safeName;
                }

                await db.ref(`/chat/conversations/${type}/${cid}/messages/${newId}`).set(msgObj);
                await db.ref(`/chat/users/${uid}/lastMessageTimestamp`).set(now);

                if (process.env.NTFY_CHAT_TOPIC) {
                    try {
                        fetch(`https://ntfy.sh/${process.env.NTFY_CHAT_TOPIC}`, {
                            method: 'POST', body: `New message delivered in ${type}`, headers: { 'Title': 'BSMS Chat System Notification' }
                        });
                    } catch {}
                }

                return res.status(200).json({ success: true, messageId: newId });
            }

            case 'action': {
                const { action: msgAction, cid, type, msgId, emoji, optKey, content } = payload;
                if (!validCid(cid) || !['dms', 'gcs'].includes(type) || !validId(String(msgId || ''), 64)) {
                    return res.status(400).json({ error: "Missing or invalid data." });
                }

                const memberSnap = await db.ref(`/chat/conversations/${type}/${cid}/members/${uid}`).once('value');
                const member = memberSnap.val();
                if (!member) {
                    return res.status(403).json({ error: "Not a member of this channel." });
                }

                const msgRef = db.ref(`/chat/conversations/${type}/${cid}/messages/${msgId}`);
                const msgSnap = await msgRef.once('value');
                const msg = msgSnap.val();

                if (!msg) return res.status(404).json({ error: "Message not found" });

                const role = member.role || 'member';
                const isMod = type === 'gcs' && (role === 'owner' || role === 'moderator');
                const isMine = msg.senderUid === uid;
                const isTombstoned = Boolean(msg.status?.unsent || msg.status?.deletedByMod);

                if (msgAction === 'unsend' && isMine) {
                    await msgRef.update({ 'status/unsent': true, content: null });
                } else if (msgAction === 'moderate' && isMod && !isMine) {
                    await msgRef.update({ 'status/deletedByMod': true, content: null });
                } else if (msgAction === 'pin' && isMod && !isTombstoned) {
                    await msgRef.update({ 'status/pinned': !(msg.status?.pinned || false) });
                } else if (msgAction === 'edit' && isMine && msg.contentType === 'text' && !isTombstoned) {
                    if (typeof content !== 'string' || !content.trim() || content.length > 100 || hasUnsafeControlChars(content)) {
                        return res.status(400).json({ error: 'Edited message must be 1-100 valid characters.' });
                    }
                    const editedMessageModerationResponse = await rejectFlaggedContent(res, content, 'Edited message');
                    if (editedMessageModerationResponse) return editedMessageModerationResponse;
                    await msgRef.update({ content: content, 'status/edited': true });
                } else if (msgAction === 'react' && !isTombstoned && typeof emoji === 'string' && emoji.trim().length >= 1 && emoji.length <= 16) {
                    const cleanEmoji = emoji.trim();
                    const rxRef = db.ref(`/chat/conversations/${type}/${cid}/messages/${msgId}/reactions/${uid}`);
                    const rx = (await rxRef.once('value')).val();
                    if (rx === cleanEmoji) await rxRef.remove(); else await rxRef.set(cleanEmoji);
                } else if (msgAction === 'votePoll' && !isTombstoned && msg.contentType === 'poll' && typeof optKey === 'string' &&
                    msg.content?.pollOptions && Object.prototype.hasOwnProperty.call(msg.content.pollOptions, optKey)) {
                    const voteRef = db.ref(`/chat/conversations/${type}/${cid}/messages/${msgId}/content/pollVotes/${uid}`);
                    const vote = (await voteRef.once('value')).val();
                    if (vote === optKey) await voteRef.remove(); else await voteRef.set(optKey);
                } else {
                    return res.status(403).json({ error: "Unauthorized message action." });
                }

                return res.status(200).json({ success: true });
            }

            case 'typing': {
                const { cid, type, isTyping } = payload;
                if (!validCid(cid) || !['dms', 'gcs'].includes(type)) {
                    return res.status(400).json({ error: "Invalid conversation." });
                }
                const memberSnap = await db.ref(`/chat/conversations/${type}/${cid}/members/${uid}`).once('value');
                if (!memberSnap.exists()) return res.status(403).json({ error: "Not a member." });
                await db.ref(`/chat/conversations/${type}/${cid}/members/${uid}/isTyping`).set(Boolean(isTyping));
                return res.status(200).json({ success: true });
            }

            case 'status': {
                const { status } = payload;
                if (status === 'online' || status === 'offline') {
                    await db.ref(`/chat/users/${uid}/status`).set(status);
                    await db.ref(`/chat/users/${uid}/lastSeen`).set(admin.database.ServerValue.TIMESTAMP);
                }
                return res.status(200).json({ success: true });
            }

            case 'startDM': {
                const { targetUid } = payload;
                if (!validId(targetUid) || targetUid === uid) return res.status(400).json({ error: "Invalid target." });

                const targetSnap = await db.ref(`/accounts/${targetUid}`).once('value');
                const targetAcc = targetSnap.val();
                if (!targetAcc || targetAcc.account_status === 'banned' || targetAcc.account_status === 'deleted') {
                    return res.status(404).json({ error: "User not found." });
                }

                const convosSnap = await db.ref(`/chat/conversations/dms`).once('value');
                const dms = convosSnap.val() || {};

                for (const [id, c] of Object.entries(dms)) {
                    if (c.members && c.members[uid] && c.members[targetUid]) return res.status(200).json({ cid: id });
                }

                let newCid;
                while (true) {
                    newCid = Math.floor(100000 + Math.random() * 900000).toString();
                    const check = await db.ref(`/chat/conversations/dms/${newCid}`).once('value');
                    if (!check.exists()) break;
                }

                await db.ref(`/chat/conversations/dms/${newCid}`).set({
                    config: { createdAt: Date.now(), lastMessageId: 99999 },
                    members: { [uid]: { role: 'member', isTyping: false }, [targetUid]: { role: 'member', isTyping: false } }
                });

                return res.status(200).json({ cid: newCid });
            }

            case 'createGroup': {
                const { name, joinCode, requireApproval, icon } = payload;
                if (typeof name !== 'string') return res.status(400).json({ error: "Group name must be 3-30 characters." });
                const cleanName = name.trim();
                if (cleanName.length < 3 || cleanName.length > 30 || hasUnsafeControlChars(cleanName)) {
                    return res.status(400).json({ error: "Group name must be 3-30 characters." });
                }
                const groupNameModerationResponse = await rejectFlaggedContent(res, cleanName, 'Group name');
                if (groupNameModerationResponse) return groupNameModerationResponse;

                let finalCode = crypto.randomBytes(3).toString('hex').toUpperCase();
                if (joinCode !== undefined && joinCode !== null && String(joinCode).trim() !== '') {
                    const cleanCode = String(joinCode).trim().toUpperCase();
                    if (!/^[A-Z0-9_-]{3,20}$/.test(cleanCode)) {
                        return res.status(400).json({ error: "Invite code must be 3-20 alphanumeric characters." });
                    }
                    const codeCheck = await db.ref('/chat/conversations/gcs').orderByChild('config/joinCode').equalTo(cleanCode).once('value');
                    if (codeCheck.exists()) return res.status(400).json({ error: "Invite code is already in use." });
                    finalCode = cleanCode;
                }

                const newCid = encodeURIComponent(cleanName);
                if (!validCid(newCid)) {
                    return res.status(400).json({ error: "Invalid group name." });
                }
                const check = await db.ref(`/chat/conversations/gcs/${newCid}`).once('value');
                if (check.exists()) return res.status(400).json({ error: "A group with this name already exists." });

                const safeIcon = icon ? (isValidImageMedia(icon) ? { type: 'media', mediaId: icon.mediaId, mimeType: String(icon.mimeType).toLowerCase() } : null) : null;
                if (icon && !safeIcon) {
                    return res.status(400).json({ error: "Invalid group icon format." });
                }

                await db.ref(`/chat/conversations/gcs/${newCid}`).set({
                    name: cleanName,
                    config: {
                        createdAt: Date.now(),
                        lastMessageId: 99999,
                        joinCode: finalCode,
                        ownerUid: uid,
                        requireJoinApproval: !!requireApproval,
                        allowCustomNicknames: true,
                        icon: safeIcon
                    },
                    members: { [uid]: { role: 'owner', isTyping: false } }
                });
                return res.status(200).json({ success: true, cid: newCid, joinCode: finalCode });
            }

            case 'joinGroup': {
                const { code } = payload;
                if (typeof code !== 'string' || !code.trim()) return res.status(400).json({ error: "Missing invite code." });
                const cleanCode = code.trim().toUpperCase();
                if (!/^[A-Z0-9_-]{3,20}$/.test(cleanCode)) return res.status(400).json({ error: "Invalid invite code." });

                const gcsSnap = await db.ref('/chat/conversations/gcs').orderByChild('config/joinCode').equalTo(cleanCode).once('value');
                const gcs = gcsSnap.val() || {};

                const targetCid = Object.keys(gcs)[0];
                if (!targetCid) return res.status(404).json({ error: "Invalid invite code." });

                const group = gcs[targetCid];
                if (group.members?.[uid]) {
                    return res.status(200).json({ success: true, cid: targetCid });
                }
                if (group.config?.requireJoinApproval) {
                    await db.ref(`/chat/conversations/gcs/${targetCid}/joinRequests/${uid}`).set({ username: account.username, displayName: account.displayName, timestamp: Date.now() });
                    return res.status(200).json({ success: true, requested: true });
                } else {
                    await db.ref(`/chat/conversations/gcs/${targetCid}/members/${uid}`).set({ role: 'member', isTyping: false });
                    return res.status(200).json({ success: true, cid: targetCid });
                }
            }

            case 'leaveGroup': {
                const { cid } = payload;
                if (!validCid(cid)) return res.status(400).json({ error: "Invalid group ID." });
                const gcsSnap = await db.ref(`/chat/conversations/gcs/${cid}`).once('value');
                const group = gcsSnap.val();

                if (!group || !group.members || !group.members[uid]) return res.status(404).json({ error: "Group not found or you are not a member." });

                await db.ref(`/chat/conversations/gcs/${cid}/members/${uid}`).remove();

                const updatedMembers = { ...group.members };
                delete updatedMembers[uid];
                if (Object.keys(updatedMembers).length === 0) await db.ref(`/chat/conversations/gcs/${cid}`).remove();

                return res.status(200).json({ success: true });
            }

            case 'getGroupInfo': {
                const { cid } = payload;
                if (!validCid(cid)) return res.status(400).json({ error: "Missing or invalid group CID" });
                const snap = await db.ref(`/chat/conversations/gcs/${cid}`).once('value');
                const group = snap.val();
                if (!group) return res.status(404).json({ error: "Group not found" });

                return res.status(200).json({
                    name: group.name,
                    icon: group.config?.icon,
                    requireApproval: group.config?.requireJoinApproval,
                    isMember: !!(group.members && group.members[uid])
                });
            }

            case 'groupAction': {
                const { cid, gAction, targetUid, value, configKey } = payload;
                if (!validCid(cid)) return res.status(400).json({ error: "Missing or invalid CID" });

                const chSnap = await db.ref(`/chat/conversations/gcs/${cid}`).once('value');
                const group = chSnap.val();
                if (!group) return res.status(404).json({ error: "Group not found" });

                const myRole = group.members?.[uid]?.role || 'none';
                if (myRole === 'none' && gAction !== 'requestJoin' && gAction !== 'directJoin') return res.status(403).json({ error: "Not a member" });
                const isOwner = myRole === 'owner';
                const isMod = isOwner || myRole === 'moderator';

                switch (gAction) {
                    case 'rename': {
                        if (!isOwner) return res.status(403).json({ error: "Unauthorized" });
                        if (typeof value !== 'string') return res.status(400).json({ error: "Group name must be 3-30 characters." });
                        const cleanVal = value.trim();
                        if (cleanVal.length < 3 || cleanVal.length > 30 || hasUnsafeControlChars(cleanVal)) {
                            return res.status(400).json({ error: "Group name must be 3-30 characters." });
                        }
                        const groupTextModerationResponse = await rejectFlaggedContent(res, cleanVal, 'Group text');
                        if (groupTextModerationResponse) return groupTextModerationResponse;
                        await db.ref(`/chat/conversations/gcs/${cid}/name`).set(cleanVal);
                        break;
                    }
                    case 'updateConfig':
                        if (!isOwner) return res.status(403).json({ error: "Unauthorized" });
                        if (!['requireJoinApproval', 'allowCustomNicknames'].includes(configKey)) {
                            return res.status(400).json({ error: "Invalid configuration key." });
                        }
                        await db.ref(`/chat/conversations/gcs/${cid}/config/${configKey}`).set(Boolean(value));
                        break;
                    case 'updateIcon': {
                        if (!isOwner) return res.status(403).json({ error: "Unauthorized" });
                        if (value !== null && value !== undefined && !isValidImageMedia(value)) {
                            return res.status(400).json({ error: "Invalid group icon format." });
                        }
                        const safeIcon = value ? { type: 'media', mediaId: value.mediaId, mimeType: String(value.mimeType).toLowerCase() } : null;
                        await db.ref(`/chat/conversations/gcs/${cid}/config/icon`).set(safeIcon);
                        break;
                    }
                    case 'updateCode': {
                        if (!isOwner) return res.status(403).json({ error: "Unauthorized" });
                        let newCode = crypto.randomBytes(3).toString('hex').toUpperCase();
                        if (value !== undefined && value !== null && String(value).trim() !== '') {
                            newCode = String(value).trim().toUpperCase();
                            if (!/^[A-Z0-9_-]{3,20}$/.test(newCode)) {
                                return res.status(400).json({ error: "Invite code must be 3-20 alphanumeric characters." });
                            }
                        }
                        const check = await db.ref(`/chat/conversations/gcs`).orderByChild('config/joinCode').equalTo(newCode).once('value');
                        const matches = check.val() || {};
                        const otherMatch = Object.keys(matches).some(id => id !== cid);
                        if (otherMatch) return res.status(400).json({ error: "Code already in use" });
                        await db.ref(`/chat/conversations/gcs/${cid}/config/joinCode`).set(newCode);
                        return res.status(200).json({ success: true, newCode: newCode });
                    }
                    case 'saveTheme': {
                        if (!isOwner) return res.status(403).json({ error: "Unauthorized" });
                        if (value === null) {
                            await db.ref(`/chat/conversations/gcs/${cid}/config/theme`).remove();
                            break;
                        }
                        if (!value || typeof value !== 'object' || Array.isArray(value)) {
                            return res.status(400).json({ error: "Invalid theme format." });
                        }
                        const sanitizedTheme = {};
                        if (value.accent !== undefined) {
                            if (!isValidColor(value.accent)) return res.status(400).json({ error: "Invalid accent color." });
                            sanitizedTheme.accent = String(value.accent).trim();
                        }
                        if (value.text !== undefined) {
                            if (!isValidColor(value.text)) return res.status(400).json({ error: "Invalid text color." });
                            sanitizedTheme.text = String(value.text).trim();
                        }
                        if (value.background !== undefined && value.background !== null && value.background !== '') {
                            if (isValidImageMedia(value.background)) {
                                sanitizedTheme.background = {
                                    type: 'media',
                                    mediaId: value.background.mediaId,
                                    mimeType: String(value.background.mimeType).toLowerCase()
                                };
                            } else if (isValidColor(value.background)) {
                                sanitizedTheme.background = String(value.background).trim();
                            } else {
                                return res.status(400).json({ error: "Invalid wallpaper background." });
                            }
                        } else {
                            sanitizedTheme.background = null;
                        }
                        await db.ref(`/chat/conversations/gcs/${cid}/config/theme`).set(sanitizedTheme);
                        break;
                    }
                    case 'kick':
                        if (!isMod) return res.status(403).json({ error: "Unauthorized" });
                        if (!validId(targetUid) || targetUid === uid || !group.members?.[targetUid]) {
                            return res.status(400).json({ error: "Invalid target member." });
                        }
                        if (group.members[targetUid]?.role === 'owner') return res.status(403).json({ error: "Cannot kick owner" });
                        if (!isOwner && group.members[targetUid]?.role !== 'member') {
                            return res.status(403).json({ error: "Moderators cannot kick other moderators." });
                        }
                        await db.ref(`/chat/conversations/gcs/${cid}/members/${targetUid}`).remove();
                        break;
                    case 'setRole':
                        if (!isOwner) return res.status(403).json({ error: "Unauthorized" });
                        if (!validId(targetUid) || targetUid === uid || !group.members?.[targetUid]) {
                            return res.status(400).json({ error: "Invalid target member." });
                        }
                        if (!['member', 'moderator', 'transfer'].includes(value)) {
                            return res.status(400).json({ error: "Invalid role." });
                        }
                        if (value === 'transfer') {
                            await db.ref(`/chat/conversations/gcs/${cid}/members/${targetUid}/role`).set('owner');
                            await db.ref(`/chat/conversations/gcs/${cid}/members/${uid}/role`).set('moderator');
                            await db.ref(`/chat/conversations/gcs/${cid}/config/ownerUid`).set(targetUid);
                        } else {
                            await db.ref(`/chat/conversations/gcs/${cid}/members/${targetUid}/role`).set(value);
                        }
                        break;
                    case 'saveNickname': {
                        if (group.config?.allowCustomNicknames === false) return res.status(400).json({ error: "Nicknames disabled" });
                        if (value !== null && value !== undefined && typeof value !== 'string') {
                            return res.status(400).json({ error: "Invalid nickname." });
                        }
                        const cleanNick = typeof value === 'string' ? value.trim() : '';
                        if (cleanNick.length > 30 || hasUnsafeControlChars(cleanNick)) {
                            return res.status(400).json({ error: "Nickname must be 30 characters or fewer." });
                        }
                        if (cleanNick) {
                            const groupConfigModerationResponse = await rejectFlaggedContent(res, cleanNick, 'Group setting');
                            if (groupConfigModerationResponse) return groupConfigModerationResponse;
                        }
                        await db.ref(`/chat/conversations/gcs/${cid}/members/${uid}/nickname`).set(cleanNick || null);
                        break;
                    }
                    case 'requestJoin':
                        if (group.members?.[uid]) return res.status(400).json({ error: "Already a member." });
                        await db.ref(`/chat/conversations/gcs/${cid}/joinRequests/${uid}`).set({ username: account.username, displayName: account.displayName, timestamp: Date.now() });
                        break;
                    case 'directJoin':
                        if (group.config?.requireJoinApproval) {
                            return res.status(403).json({ error: "This group requires approval to join." });
                        }
                        if (!group.members?.[uid]) {
                            await db.ref(`/chat/conversations/gcs/${cid}/members/${uid}`).set({ role: 'member', isTyping: false });
                        }
                        break;
                    case 'approveJoin':
                        if (!isOwner) return res.status(403).json({ error: "Unauthorized" });
                        if (!validId(targetUid)) return res.status(400).json({ error: "Invalid user ID." });
                        if (value) {
                            await db.ref(`/chat/conversations/gcs/${cid}/members/${targetUid}`).set({ role: 'member', isTyping: false });
                        }
                        await db.ref(`/chat/conversations/gcs/${cid}/joinRequests/${targetUid}`).remove();
                        break;
                    default:
                        return res.status(400).json({ error: "Invalid group action" });
                }
                return res.status(200).json({ success: true });
            }

            case 'readReceipt': {
                const { cid, type, msgId } = payload;
                if (!validCid(cid) || !['dms', 'gcs'].includes(type) || !validId(String(msgId || ''), 64)) {
                    return res.status(400).json({ error: "Invalid read receipt data." });
                }
                const memberSnap = await db.ref(`/chat/conversations/${type}/${cid}/members/${uid}`).once('value');
                if (!memberSnap.exists()) return res.status(403).json({ error: "Not a member." });
                const msgSnap = await db.ref(`/chat/conversations/${type}/${cid}/messages/${msgId}`).once('value');
                if (!msgSnap.exists()) return res.status(404).json({ error: "Message not found." });
                await db.ref(`/chat/conversations/${type}/${cid}/messages/${msgId}/readReceipts/${uid}`).set(true);
                return res.status(200).json({ success: true });
            }

            case 'getAttachment': {
                return res.status(410).json({ error: 'Legacy attachment loading is no longer supported. Reload the conversation to load media directly.' });
            }

            case 'hideDM': {
                const { cid } = payload;
                if (!validCid(cid)) return res.status(400).json({ error: "Missing or invalid CID." });
                await db.ref(`/accounts/${uid}/hidden_dms/${cid}`).set(true);
                return res.status(200).json({ success: true });
            }

            case 'unhideDM': {
                const { cid } = payload;
                if (!validCid(cid)) return res.status(400).json({ error: "Missing or invalid CID." });
                await db.ref(`/accounts/${uid}/hidden_dms/${cid}`).remove();
                return res.status(200).json({ success: true });
            }

            default:
                return res.status(400).json({ error: "Unknown action." });
        }
    } catch (err) {
        console.error(`[BSMS Web :: Chat] Internal Error:`, err);
        return res.status(500).json({ error: 'Internal server error.' });
    }
}
