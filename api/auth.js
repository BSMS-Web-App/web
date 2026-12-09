/*
 * BSMS Web
 * Copyright © 2026 Jellyfish Jelly
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { db, admin } from './db.js';
import crypto from 'crypto';
import { hashPassword, verifyPassword, needsPasswordRehash } from './passwords.js';
import { moderateContent } from './moderation.js';
import { LEGAL_POLICY_VERSIONS, legalAcceptanceRequired } from './legal-policy.js';
import { mediaUrl, safeMediaStringUrl } from '../lib/media-url.js';
import { handleApiCors } from '../lib/api-cors.js';

const AVATAR_IMAGE_TYPES = new Set([
    'image/jpeg', 'image/png', 'image/gif', 'image/webp', 'image/avif'
]);

function validId(value, maxLen = 128) {
    return typeof value === 'string' && value.length >= 1 && value.length <= maxLen && /^[a-zA-Z0-9_-]+$/.test(value);
}

function validateAvatarInput(avatar) {
    if (!avatar) return { ok: true, remove: true };
    if (typeof avatar === 'string') {
        const trimmed = avatar.trim();
        if (!trimmed) return { ok: true, remove: true };
        if (trimmed.length > 512) return { ok: false, error: 'Avatar URL is too long.' };
        const safe = safeMediaStringUrl(trimmed);
        if (!safe) return { ok: false, error: 'Invalid avatar URL.' };
        return { ok: true, value: safe };
    }
    if (typeof avatar === 'object' && !Array.isArray(avatar) &&
        avatar.type === 'media' &&
        /^[a-f0-9]{64}$/.test(avatar.mediaId || '') &&
        AVATAR_IMAGE_TYPES.has(String(avatar.mimeType || '').toLowerCase())) {
        return {
            ok: true,
            value: {
                type: 'media',
                mediaId: avatar.mediaId,
                mimeType: String(avatar.mimeType).toLowerCase()
            }
        };
    }
    return { ok: false, error: 'Invalid avatar format.' };
}

function normalizeChessStatsBase100(rawStats) {
    const st = (rawStats && typeof rawStats === 'object') ? rawStats : null;
    if (!st) {
        return {
            stats: {
                elo: 100,
                wins: 0,
                draws: 0,
                losses: 0,
                streak: 0,
                bestElo: 100,
                base100Migrated: true,
                updatedAt: Date.now()
            },
            changed: true
        };
    }
    const alreadyMigrated = Boolean(st.base100Migrated);
    const baseEloNum = (typeof st.elo === 'number' && Number.isFinite(st.elo)) ? Math.round(st.elo) : 0;
    const baseBestNum = (typeof st.bestElo === 'number' && Number.isFinite(st.bestElo)) ? Math.round(st.bestElo) : baseEloNum;
    const nextElo = Math.min(50000, Math.max(100, alreadyMigrated ? baseEloNum : (baseEloNum + 100)));
    const nextBest = Math.min(50000, Math.max(100, alreadyMigrated ? baseBestNum : (baseBestNum + 100), nextElo));
    const wins = (typeof st.wins === 'number' && Number.isFinite(st.wins)) ? Math.max(0, Math.round(st.wins)) : 0;
    const draws = (typeof st.draws === 'number' && Number.isFinite(st.draws)) ? Math.max(0, Math.round(st.draws)) : 0;
    const losses = (typeof st.losses === 'number' && Number.isFinite(st.losses)) ? Math.max(0, Math.round(st.losses)) : 0;
    const streak = (typeof st.streak === 'number' && Number.isFinite(st.streak)) ? Math.max(0, Math.round(st.streak)) : 0;
    const updatedAt = (typeof st.updatedAt === 'number' && Number.isFinite(st.updatedAt)) ? st.updatedAt : Date.now();
    const changed = !alreadyMigrated || nextElo !== st.elo || nextBest !== st.bestElo;
    return {
        stats: {
            elo: nextElo,
            wins,
            draws,
            losses,
            streak,
            bestElo: nextBest,
            base100Migrated: true,
            updatedAt
        },
        changed
    };
}

function sanitizeProfileForClient(account, uid = null) {
    const { password: _, sessions: _sessions, creator_session_id: _csid, creator_device_id: _cdid, ...safeProfile } = account || {};
    if (uid && !safeProfile.uid) safeProfile.uid = uid;
    const resolvedAv = mediaUrl(safeProfile.avatar);
    safeProfile.avatar = typeof resolvedAv === 'string' ? resolvedAv : '';
    return safeProfile;
}

async function rejectFlaggedContent(res, value, label) {
    const result = await moderateContent(value);
    if (!result.flagged) return null;
    return res.status(400).json({
        error: `${label} was blocked by moderation: ${result.reason}`,
        moderation: { flagged: true, reasons: result.reasons, categories: result.categories || [], sources: result.sources || [] }
    });
}

// Session validator: resolve indexed sessions directly, with a one-time legacy migration.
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

// Comprehensive Backend Evaluation (Device & Account Bans + Expiration Sync)
async function evaluateAndClearBans(uid, deviceId, accountObj) {
    const now = Date.now();

    // 1. Evaluate Device Ban first (highest priority)
    if (validId(deviceId, 256)) {
        const deviceSnap = await db.ref(`/banned_devices/${deviceId}`).once('value');
        const deviceBan = deviceSnap.val();
        if (deviceBan) {
            if (deviceBan.ban_expires && now > deviceBan.ban_expires) {
                await db.ref(`/banned_devices/${deviceId}`).remove();
            } else {
                return {
                    isBanned: true,
                    banType: 'device',
                    banReason: deviceBan.reason || 'This device has been permanently banned from the ecosystem.',
                    banExpires: deviceBan.ban_expires || null
                };
            }
        }
    }

    // 2. Evaluate Account Ban next
    if (accountObj && accountObj.account_status === 'banned') {
        if (accountObj.ban_expires && now > accountObj.ban_expires) {
            if (validId(uid)) {
                await db.ref(`/accounts/${uid}`).update({
                    account_status: 'active',
                    ban_expires: null,
                    ban_reason: null
                });
            }
            accountObj.account_status = 'active';
        } else {
            return {
                isBanned: true,
                banType: 'account',
                banReason: accountObj.ban_reason || 'This account has been banned.',
                banExpires: accountObj.ban_expires || null
            };
        }
    }

    return { isBanned: false };
}

export default async function handler(req, res) {
    if (!handleApiCors(req, res)) return;

    if (req.method !== 'POST') {
        return res.status(405).json({ error: 'Method not allowed' });
    }

    if (!db) {
        return res.status(500).json({ error: "Database failed to initialize. Check environment variables." });
    }

    const payload = typeof req.body === 'string' ? (() => {
        try { return JSON.parse(req.body || '{}'); } catch { return {}; }
    })() : (req.body || {});
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
        return res.status(400).json({ error: 'Invalid request payload.' });
    }
    const action = req.query.action || payload.action;

    const rawSessionId = req.headers['x-session-id'] || (typeof payload.sessionId === 'string' ? payload.sessionId : '');
    const sessionId = validId(String(rawSessionId || '').trim(), 256) ? String(rawSessionId).trim() : '';
    const rawDeviceId = req.headers['x-device-id'] || sessionId;
    const clientDeviceId = validId(String(rawDeviceId || '').trim(), 256) ? String(rawDeviceId).trim() : '';

    const publicActions = new Set([
        'register', 'login', 'logout', 'removeExpiredBan', 'checkBan',
        'getProfile', 'deleteAccount', 'getPublicUsers'
    ]);
    let legalUser = null;
    if (!publicActions.has(action)) {
        legalUser = await getUserBySession(sessionId);
        if (!legalUser) return res.status(401).json({ error: 'Unauthorized.' });
        if (legalAcceptanceRequired(legalUser.account)) {
            return res.status(428).json({
                error: 'Please review and accept the current Terms of Service and Privacy Policy before continuing.',
                code: 'LEGAL_ACCEPTANCE_REQUIRED'
            });
        }
    }

    try {
        switch (action) {
            case 'register': {
                const { email = "", username, password } = payload;
                if (typeof username !== 'string' || typeof password !== 'string' || !username || !password) {
                    return res.status(400).json({ error: 'Missing required fields.' });
                }
                if (typeof email !== 'string' || email.length > 254) {
                    return res.status(400).json({ error: 'Invalid email address.' });
                }
                if (password.length < 6 || password.length > 256) {
                    return res.status(400).json({ error: 'Password must be between 6 and 256 characters.' });
                }
                if (payload.termsAccepted !== true || payload.privacyAcknowledged !== true) {
                    return res.status(400).json({ error: 'You must agree to the Terms of Service and acknowledge the Privacy Policy before creating an account.' });
                }

                // STRICT: Block registration entirely if device is in /banned_devices
                const banCheck = await evaluateAndClearBans(null, clientDeviceId, null);
                if (banCheck.isBanned) {
                    return res.status(403).json({ error: 'Banned.', account_status: 'banned', banType: banCheck.banType, reason: banCheck.banReason, ban_expires: banCheck.banExpires });
                }

                const cleanUsername = username.trim();
                const cleanEmail = email.trim();
                if (cleanEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
                    return res.status(400).json({ error: 'Invalid email format.' });
                }

                const validUserRegex = /^[a-zA-Z0-9_.-]{3,20}$/;
                if (!validUserRegex.test(cleanUsername) || cleanUsername.includes('..') || cleanUsername.startsWith('.') || cleanUsername.endsWith('.')) {
                    return res.status(400).json({ error: 'Username must be 3-20 characters and contain only letters, numbers, underscores, hyphens, or single dots.' });
                }

                const usernameModerationResponse = await rejectFlaggedContent(res, cleanUsername, 'Username');
                if (usernameModerationResponse) return usernameModerationResponse;

                const accountsSnap = await db.ref('/accounts').once('value');
                const accounts = accountsSnap.val() || {};

                const inputEmail = cleanEmail ? cleanEmail.toLowerCase() : "";
                const inputUser = cleanUsername.toLowerCase();

                for (const [, acc] of Object.entries(accounts)) {
                    if (!acc || acc.account_status === 'deleted') continue;
                    if (acc.username && acc.username.toLowerCase() === inputUser) {
                        return res.status(400).json({ error: 'Username is already taken' });
                    }
                    if (inputEmail && acc.email && acc.email.toLowerCase() === inputEmail) {
                        return res.status(400).json({ error: 'Email is already taken' });
                    }
                }

                const uid = db.ref('/accounts').push().key;
                // Always mint a fresh unpredictable session token (never reuse client-supplied IDs).
                const newSessionId = crypto.randomUUID();
                const currentTimestamp = Date.now();

                const newAccount = {
                    email: cleanEmail,
                    username: cleanUsername,
                    displayName: cleanUsername,
                    password: await hashPassword(password),
                    account_status: 'active',
                    role: 'user',
                    verified: false,
                    isDeveloper: false,
                    creator_device_id: clientDeviceId || "",
                    followers: {},
                    following: {},
                    createdAt: currentTimestamp,
                    avatar: '',
                    chessStats: {
                        elo: 100,
                        wins: 0,
                        draws: 0,
                        losses: 0,
                        streak: 0,
                        bestElo: 100,
                        base100Migrated: true,
                        updatedAt: currentTimestamp
                    },
                    legalAcceptance: {
                        terms: { version: LEGAL_POLICY_VERSIONS.terms, acceptedAt: currentTimestamp },
                        privacy: { version: LEGAL_POLICY_VERSIONS.privacy, acceptedAt: currentTimestamp }
                    },
                    sessions: {
                        [newSessionId]: {
                            createdAt: currentTimestamp,
                            lastActive: currentTimestamp,
                            deviceId: clientDeviceId || ""
                        }
                    }
                };

                await db.ref(`/accounts/${uid}`).set(newAccount);
                await db.ref(`/session_index/${newSessionId}`).set({ uid, createdAt: currentTimestamp });
                await db.ref(`/chat/users/${uid}`).set({
                    status: 'online',
                    lastSeen: currentTimestamp,
                    lastMessageTimestamp: 0
                });
                await db.ref(`/chat/conversations/gcs/gc-general/members/${uid}`).set({
                    role: 'member',
                    joinedAt: currentTimestamp
                });

                return res.status(200).json({ success: true, sessionId: newSessionId, uid, profile: sanitizeProfileForClient(newAccount, uid) });
            }

            case 'login': {
                const { username, password } = payload;
                if (typeof username !== 'string' || typeof password !== 'string' || !username.trim() || !password) {
                    return res.status(400).json({ error: 'Missing credentials.' });
                }

                const accountsSnap = await db.ref('/accounts').once('value');
                const accounts = accountsSnap.val() || {};

                let targetUid = null;
                let targetAcc = null;

                const inputLower = username.trim().toLowerCase();
                for (const [id, acc] of Object.entries(accounts)) {
                    if (!acc || acc.account_status === 'deleted' || !acc.password) continue;
                    const accUserLower = acc.username ? acc.username.toLowerCase() : '';
                    const accEmailLower = acc.email ? acc.email.toLowerCase() : '';
                    if (accUserLower === inputLower || (inputLower && accEmailLower === inputLower)) {
                        if (await verifyPassword(password, acc.password)) {
                            targetUid = id;
                            targetAcc = acc;
                            break;
                        }
                    }
                }

                if (!targetUid) return res.status(401).json({ error: 'Invalid username/email or password.' });

                const banCheck = await evaluateAndClearBans(targetUid, clientDeviceId, targetAcc);
                if (banCheck.isBanned) {
                    return res.status(403).json({ error: 'Banned.', account_status: 'banned', banType: banCheck.banType, reason: banCheck.banReason, ban_expires: banCheck.banExpires });
                }

                if (needsPasswordRehash(targetAcc.password)) {
                    const upgradedHash = await hashPassword(password);
                    await db.ref(`/accounts/${targetUid}/password`).set(upgradedHash);
                    targetAcc.password = upgradedHash;
                }

                // Always issue a fresh unpredictable session token on login.
                const newSessionId = crypto.randomUUID();
                await db.ref(`/accounts/${targetUid}/sessions/${newSessionId}`).set({
                    createdAt: admin.database.ServerValue.TIMESTAMP,
                    lastActive: admin.database.ServerValue.TIMESTAMP,
                    deviceId: clientDeviceId || ""
                });
                await db.ref(`/session_index/${newSessionId}`).set({ uid: targetUid, createdAt: admin.database.ServerValue.TIMESTAMP });

                const loginStatsNorm = normalizeChessStatsBase100(targetAcc.chessStats);
                if (loginStatsNorm.changed) {
                    await db.ref(`/accounts/${targetUid}/chessStats`).set(loginStatsNorm.stats);
                    targetAcc.chessStats = loginStatsNorm.stats;
                }

                return res.status(200).json({ success: true, sessionId: newSessionId, uid: targetUid, profile: sanitizeProfileForClient(targetAcc, targetUid) });
            }

            case 'logout': {
                const user = legalUser || await getUserBySession(sessionId);
                if (!user) return res.status(401).json({ error: 'Unauthorized.' });

                await db.ref(`/accounts/${user.uid}/sessions/${sessionId}`).remove();
                await db.ref(`/session_index/${sessionId}`).remove();
                return res.status(200).json({ success: true });
            }

            case 'removeExpiredBan':
            case 'checkBan': {
                let uid = null; let account = null;
                const user = legalUser || await getUserBySession(sessionId);

                if (user) {
                    uid = user.uid; account = user.account;
                } else if (!clientDeviceId) {
                    return res.status(401).json({ error: 'Unauthorized.' });
                }

                const banCheck = await evaluateAndClearBans(uid, clientDeviceId, account);
                if (banCheck.isBanned) {
                    return res.status(403).json({ error: 'Banned.', account_status: 'banned', banType: banCheck.banType, reason: banCheck.banReason, ban_expires: banCheck.banExpires });
                }

                return res.status(200).json({ success: true, account_status: 'active' });
            }

            case 'getProfile': {
                const user = legalUser || await getUserBySession(sessionId);
                if (!user) return res.status(401).json({ error: 'Unauthorized.' });

                const banCheck = await evaluateAndClearBans(user.uid, clientDeviceId, user.account);
                if (banCheck.isBanned) return res.status(403).json({ error: 'Banned.', account_status: 'banned', banType: banCheck.banType, reason: banCheck.banReason, ban_expires: banCheck.banExpires });

                const profileStatsNorm = normalizeChessStatsBase100(user.account.chessStats);
                if (profileStatsNorm.changed) {
                    await db.ref(`/accounts/${user.uid}/chessStats`).set(profileStatsNorm.stats);
                    user.account.chessStats = profileStatsNorm.stats;
                }

                const safeProfile = sanitizeProfileForClient(user.account, user.uid);
                safeProfile.sessions = user.account.sessions || {};
                return res.status(200).json({ profile: safeProfile });
            }

            case 'updateProfile': {
                const user = legalUser || await getUserBySession(sessionId);
                if (!user) return res.status(401).json({ error: 'Unauthorized.' });

                const banCheck = await evaluateAndClearBans(user.uid, clientDeviceId, user.account);
                if (banCheck.isBanned) return res.status(403).json({ error: 'Banned.', account_status: 'banned', banType: banCheck.banType, reason: banCheck.banReason, ban_expires: banCheck.banExpires });

                const { displayName, bio, email, phone, avatar, showInUsersList, chatColor, nameColor } = payload;
                const updates = {};

                if (displayName !== undefined) {
                    if (typeof displayName !== 'string' || displayName.trim().length > 30) {
                        return res.status(400).json({ error: 'Display name must be 30 characters or fewer.' });
                    }
                    const cleanDisplay = displayName.trim() || user.account.username;
                    const displayNameModerationResponse = await rejectFlaggedContent(res, cleanDisplay, 'Display name');
                    if (displayNameModerationResponse) return displayNameModerationResponse;
                    updates['displayName'] = cleanDisplay;
                }
                if (bio !== undefined) {
                    if (typeof bio !== 'string' || bio.length > 500) {
                        return res.status(400).json({ error: 'Bio must be 500 characters or fewer.' });
                    }
                    const bioModerationResponse = await rejectFlaggedContent(res, bio, 'Bio');
                    if (bioModerationResponse) return bioModerationResponse;
                    updates['bio'] = bio;
                }
                if (email !== undefined) {
                    if (typeof email !== 'string' || email.length > 254) {
                        return res.status(400).json({ error: 'Invalid email address.' });
                    }
                    const cleanEmail = email.trim();
                    if (cleanEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
                        return res.status(400).json({ error: 'Invalid email format.' });
                    }
                    if (cleanEmail) {
                        const accountsSnap = await db.ref('/accounts').once('value');
                        const allAccounts = accountsSnap.val() || {};
                        const lower = cleanEmail.toLowerCase();
                        for (const [id, acc] of Object.entries(allAccounts)) {
                            if (id !== user.uid && acc && acc.account_status !== 'deleted' && acc.email && acc.email.toLowerCase() === lower) {
                                return res.status(400).json({ error: 'Email is already in use by another account.' });
                            }
                        }
                    }
                    updates['email'] = cleanEmail;
                }
                if (phone !== undefined) {
                    if (typeof phone !== 'string' || phone.length > 40) {
                        return res.status(400).json({ error: 'Invalid phone number.' });
                    }
                    updates['phone'] = phone.trim();
                }
                if (showInUsersList !== undefined) updates['showInUsersList'] = Boolean(showInUsersList);
                let removedAvatar = false;
                if (avatar !== undefined) {
                    const avatarCheck = validateAvatarInput(avatar);
                    if (!avatarCheck.ok) {
                        return res.status(400).json({ error: avatarCheck.error });
                    }
                    if (avatarCheck.remove) {
                        await db.ref(`/accounts/${user.uid}/avatar`).remove();
                        removedAvatar = true;
                    } else {
                        updates['avatar'] = avatarCheck.value;
                    }
                }
                const colorVal = (nameColor !== undefined ? nameColor : chatColor);
                if (colorVal !== undefined) {
                    if (!colorVal || colorVal === "" || colorVal === "default") {
                        await db.ref(`/accounts/${user.uid}/nameColor`).remove();
                        await db.ref(`/accounts/${user.uid}/chatColor`).remove();
                        updates['nameColor'] = "";
                        updates['chatColor'] = "";
                    } else {
                        const trimmedColor = String(colorVal).trim();
                        if (/^#[0-9a-fA-F]{3,8}$/.test(trimmedColor) || /^[a-zA-Z]{1,20}$/.test(trimmedColor)) {
                            updates['nameColor'] = trimmedColor;
                            updates['chatColor'] = trimmedColor;
                        } else {
                            return res.status(400).json({ error: 'Invalid color format. Please use a valid hex color code (e.g. #ef4444 or #BB001E).' });
                        }
                    }
                }

                if (Object.keys(updates).length > 0) {
                    await db.ref(`/accounts/${user.uid}`).update(updates);
                }
                const mergedAccount = { ...user.account, ...updates };
                if (removedAvatar) mergedAccount.avatar = '';
                const finalNameColor = updates['nameColor'] !== undefined ? updates['nameColor'] : (user.account.nameColor || user.account.chatColor || "");
                return res.status(200).json({
                    success: true,
                    nameColor: finalNameColor,
                    chatColor: finalNameColor,
                    profile: sanitizeProfileForClient(mergedAccount, user.uid)
                });
            }

            case 'removeAvatar': {
                const user = legalUser || await getUserBySession(sessionId);
                if (!user) return res.status(401).json({ error: 'Unauthorized.' });
                const banCheck = await evaluateAndClearBans(user.uid, clientDeviceId, user.account);
                if (banCheck.isBanned) return res.status(403).json({ error: 'Banned.', account_status: 'banned', banType: banCheck.banType, reason: banCheck.banReason, ban_expires: banCheck.banExpires });

                await db.ref(`/accounts/${user.uid}/avatar`).remove();
                return res.status(200).json({ success: true });
            }

            case 'changeUsername': {
                const user = legalUser || await getUserBySession(sessionId);
                if (!user) return res.status(401).json({ error: 'Unauthorized.' });

                const banCheck = await evaluateAndClearBans(user.uid, clientDeviceId, user.account);
                if (banCheck.isBanned) return res.status(403).json({ error: 'Banned.', account_status: 'banned', banType: banCheck.banType, reason: banCheck.banReason, ban_expires: banCheck.banExpires });

                const { newUsername } = payload;
                if (typeof newUsername !== 'string') return res.status(400).json({ error: 'Invalid username format.' });
                const lastChange = user.account.lastUsernameChange || 0;

                if (Date.now() - lastChange < 7 * 24 * 60 * 60 * 1000) {
                    return res.status(400).json({ error: 'Username change is on cooldown (7 days).' });
                }

                const cleanNew = newUsername.trim();
                if (!/^[a-zA-Z0-9_.-]{3,20}$/.test(cleanNew) || cleanNew.includes('..') || cleanNew.startsWith('.') || cleanNew.endsWith('.')) return res.status(400).json({ error: 'Invalid username format.' });
                const newUsernameModerationResponse = await rejectFlaggedContent(res, cleanNew, 'Username');
                if (newUsernameModerationResponse) return newUsernameModerationResponse;

                const snap = await db.ref('/accounts').once('value');
                const allAccs = snap.val() || {};
                for (const [id, acc] of Object.entries(allAccs)) {
                    if (id !== user.uid && acc && acc.account_status !== 'deleted' && acc.username && acc.username.toLowerCase() === cleanNew.toLowerCase()) {
                        return res.status(400).json({ error: 'Username is already taken' });
                    }
                }

                await db.ref(`/accounts/${user.uid}`).update({
                    username: cleanNew,
                    lastUsernameChange: admin.database.ServerValue.TIMESTAMP
                });

                return res.status(200).json({ success: true, username: cleanNew });
            }

            case 'changePassword': {
                const user = legalUser || await getUserBySession(sessionId);
                if (!user) return res.status(401).json({ error: 'Unauthorized.' });

                const banCheck = await evaluateAndClearBans(user.uid, clientDeviceId, user.account);
                if (banCheck.isBanned) return res.status(403).json({ error: 'Banned.', account_status: 'banned', banType: banCheck.banType, reason: banCheck.banReason, ban_expires: banCheck.banExpires });

                const { currentPassword, newPassword } = payload;
                if (typeof currentPassword !== 'string' || typeof newPassword !== 'string' || !currentPassword || !newPassword) {
                    return res.status(400).json({ error: 'Missing password fields.' });
                }
                if (newPassword.length < 6 || newPassword.length > 256) {
                    return res.status(400).json({ error: 'New password must be between 6 and 256 characters.' });
                }

                if (!await verifyPassword(currentPassword, user.account.password)) {
                    return res.status(401).json({ error: 'Incorrect current password.' });
                }

                await db.ref(`/accounts/${user.uid}/password`).set(await hashPassword(newPassword));
                // Revoke all other active sessions on password change
                const otherSessions = Object.keys(user.account.sessions || {}).filter(sid => sid !== sessionId);
                await Promise.all(otherSessions.map(async (sid) => {
                    await db.ref(`/accounts/${user.uid}/sessions/${sid}`).remove().catch(() => {});
                    await db.ref(`/session_index/${sid}`).remove().catch(() => {});
                }));
                return res.status(200).json({ success: true });
            }

            case 'getSessions': {
                const user = legalUser || await getUserBySession(sessionId);
                if (!user) return res.status(401).json({ error: 'Unauthorized.' });

                const banCheck = await evaluateAndClearBans(user.uid, clientDeviceId, user.account);
                if (banCheck.isBanned) return res.status(403).json({ error: 'Banned.', account_status: 'banned', banType: banCheck.banType, reason: banCheck.banReason, ban_expires: banCheck.banExpires });

                return res.status(200).json({ sessions: user.account.sessions || {} });
            }

            case 'revokeSession': {
                const user = legalUser || await getUserBySession(sessionId);
                if (!user) return res.status(401).json({ error: 'Unauthorized.' });

                const banCheck = await evaluateAndClearBans(user.uid, clientDeviceId, user.account);
                if (banCheck.isBanned) return res.status(403).json({ error: 'Banned.', account_status: 'banned', banType: banCheck.banType, reason: banCheck.banReason, ban_expires: banCheck.banExpires });

                const targetSessionId = typeof payload.sessionId === 'string' ? payload.sessionId.trim() : '';
                if (!validId(targetSessionId, 256)) {
                    return res.status(400).json({ error: 'Invalid session ID.' });
                }
                if (user.account.sessions && Object.prototype.hasOwnProperty.call(user.account.sessions, targetSessionId)) {
                    await db.ref(`/accounts/${user.uid}/sessions/${targetSessionId}`).remove();
                    await db.ref(`/session_index/${targetSessionId}`).remove();
                }
                return res.status(200).json({ success: true });
            }

            case 'deleteAccount': {
                const user = legalUser || await getUserBySession(sessionId);
                if (!user) return res.status(401).json({ error: 'Unauthorized.' });

                const banCheck = await evaluateAndClearBans(user.uid, clientDeviceId, user.account);
                if (banCheck.isBanned) return res.status(403).json({ error: 'Banned.', account_status: 'banned', banType: banCheck.banType, reason: banCheck.banReason, ban_expires: banCheck.banExpires });

                if (typeof payload.password !== 'string' || !await verifyPassword(payload.password, user.account.password)) {
                    return res.status(401).json({ error: 'Incorrect password.' });
                }

                const sessionKeys = Object.keys(user.account.sessions || {});
                await db.ref(`/accounts/${user.uid}/account_status`).set('deleted');
                await db.ref(`/accounts/${user.uid}/sessions`).remove();
                await Promise.all(sessionKeys.map((sid) => db.ref(`/session_index/${sid}`).remove().catch(() => {})));
                return res.status(200).json({ success: true });
            }

            case 'getPublicUsers': {
                const accountsSnap = await db.ref('/accounts').once('value');
                const accounts = accountsSnap.val() || {};

                let myUid = null;
                if (sessionId) {
                    const currentUser = await getUserBySession(sessionId);
                    if (currentUser) myUid = currentUser.uid;
                }

                const bannedOrDeletedUids = new Set();
                for (const [id, acc] of Object.entries(accounts)) {
                    if (acc?.account_status === 'banned' || acc?.account_status === 'deleted') {
                        bannedOrDeletedUids.add(id);
                    }
                }

                for (const bannedId of bannedOrDeletedUids) {
                    const bAcc = accounts[bannedId];
                    if (bAcc) {
                        if (bAcc.following) {
                            for (const fTarget of Object.keys(bAcc.following)) {
                                db.ref(`/accounts/${fTarget}/followers/${bannedId}`).remove().catch(() => {});
                            }
                            db.ref(`/accounts/${bannedId}/following`).remove().catch(() => {});
                        }
                        if (bAcc.followers) {
                            for (const fOrigin of Object.keys(bAcc.followers)) {
                                db.ref(`/accounts/${fOrigin}/following/${bannedId}`).remove().catch(() => {});
                            }
                            db.ref(`/accounts/${bannedId}/followers`).remove().catch(() => {});
                        }
                    }
                }

                const list = [];
                for (const [id, acc] of Object.entries(accounts)) {
                    if (bannedOrDeletedUids.has(id) || !acc || !acc.username) continue;
                    if (acc.account_status === 'active' || !acc.account_status) {
                        const rawFollowers = acc.followers ? Object.keys(acc.followers) : [];
                        const rawFollowing = acc.following ? Object.keys(acc.following) : [];

                        const followers = rawFollowers.filter(u => !bannedOrDeletedUids.has(u));
                        const following = rawFollowing.filter(u => !bannedOrDeletedUids.has(u));
                        const isFollowing = myUid ? followers.includes(myUid) : false;
                        const resolvedAvatar = mediaUrl(acc.avatar || '');
                        const pubStatsNorm = normalizeChessStatsBase100(acc.chessStats);
                        if (pubStatsNorm.changed) {
                            db.ref(`/accounts/${id}/chessStats`).set(pubStatsNorm.stats).catch(() => {});
                        }

                        list.push({
                            uid: id,
                            username: String(acc.username),
                            displayName: String(acc.displayName || acc.username),
                            avatar: (typeof resolvedAvatar === 'string' && resolvedAvatar) ? resolvedAvatar : '',
                            bio: typeof acc.bio === 'string' ? acc.bio : '',
                            role: acc.role || 'user',
                            verified: Boolean(acc.verified),
                            isDeveloper: Boolean(acc.isDeveloper),
                            nameColor: acc.nameColor || acc.chatColor || '',
                            chatColor: acc.nameColor || acc.chatColor || '',
                            followersCount: followers.length,
                            followingCount: following.length,
                            followersList: followers,
                            followingList: following,
                            isFollowing,
                            chessBadges: (acc.chessBadges && typeof acc.chessBadges === 'object') ? acc.chessBadges : {},
                            chessStats: pubStatsNorm.stats,
                            hiddenFromDirectory: acc.showInUsersList === false,
                            createdAt: acc.createdAt || null
                        });
                    }
                }

                return res.status(200).json({ users: list, myUid });
            }

            case 'recordChessBadge': {
                const user = legalUser || await getUserBySession(sessionId);
                if (!user) return res.status(401).json({ error: 'Unauthorized.' });
                const banCheck = await evaluateAndClearBans(user.uid, clientDeviceId, user.account);
                if (banCheck.isBanned) return res.status(403).json({ error: 'Banned.', account_status: 'banned', banType: banCheck.banType, reason: banCheck.banReason, ban_expires: banCheck.banExpires });

                const ALLOWED_BADGES = new Set(['netanyahu', 'david_martinez', 'super_gothamchess', 'pirate_token', 'tom_pearl', 'diavolo', 'michael_reznichenko', 'jason_borgen']);
                const incoming = [];
                if (typeof payload.badge === 'string') incoming.push(payload.badge.trim());
                if (Array.isArray(payload.badges)) {
                    for (const b of payload.badges) {
                        if (typeof b === 'string') incoming.push(b.trim());
                    }
                }
                const valid = incoming.filter(b => ALLOWED_BADGES.has(b));
                if (valid.length === 0) {
                    return res.status(400).json({ error: 'Invalid badge identifier.' });
                }

                const existing = { ...(user.account.chessBadges || {}) };
                const now = Date.now();
                const updates = {};
                for (const b of valid) {
                    if (!existing[b]) {
                        existing[b] = now;
                        updates[`chessBadges/${b}`] = now;
                    }
                }
                if (Object.keys(updates).length > 0) {
                    await db.ref(`/accounts/${user.uid}`).update(updates);
                }
                return res.status(200).json({ success: true, chessBadges: existing });
            }

            case 'saveChessProgress': {
                const user = legalUser || await getUserBySession(sessionId);
                if (!user) return res.status(401).json({ error: 'Unauthorized.' });
                const banCheck = await evaluateAndClearBans(user.uid, clientDeviceId, user.account);
                if (banCheck.isBanned) return res.status(403).json({ error: 'Banned.', account_status: 'banned', banType: banCheck.banType, reason: banCheck.banReason, ban_expires: banCheck.banExpires });

                const ALLOWED_BADGES = new Set(['netanyahu', 'david_martinez', 'super_gothamchess', 'pirate_token', 'tom_pearl', 'diavolo', 'michael_reznichenko', 'jason_borgen']);
                const updates = {};
                const curAcc = user.account || {};

                if (payload.chessStats && typeof payload.chessStats === 'object') {
                    const st = payload.chessStats;
                    const basePrev = normalizeChessStatsBase100(curAcc.chessStats).stats;
                    const clientMigrated = Boolean(st.base100Migrated);
                    const rawIncomingElo = (typeof st.elo === 'number' && Number.isFinite(st.elo)) ? Math.round(st.elo) : null;
                    const elo = rawIncomingElo !== null
                        ? Math.min(50000, Math.max(100, clientMigrated ? rawIncomingElo : (rawIncomingElo + 100)))
                        : basePrev.elo;
                    const wins = typeof st.wins === 'number' && Number.isFinite(st.wins) ? Math.min(1000000, Math.max(0, Math.round(st.wins))) : (basePrev.wins || 0);
                    const draws = typeof st.draws === 'number' && Number.isFinite(st.draws) ? Math.min(1000000, Math.max(0, Math.round(st.draws))) : (basePrev.draws || 0);
                    const losses = typeof st.losses === 'number' && Number.isFinite(st.losses) ? Math.min(1000000, Math.max(0, Math.round(st.losses))) : (basePrev.losses || 0);
                    const streak = typeof st.streak === 'number' && Number.isFinite(st.streak) ? Math.min(1000000, Math.max(0, Math.round(st.streak))) : (basePrev.streak || 0);
                    const rawIncomingBest = (typeof st.bestElo === 'number' && Number.isFinite(st.bestElo)) ? Math.round(st.bestElo) : null;
                    const normalizedIncomingBest = rawIncomingBest !== null
                        ? (clientMigrated ? rawIncomingBest : (rawIncomingBest + 100))
                        : 100;
                    const bestElo = Math.min(50000, Math.max(
                        100,
                        normalizedIncomingBest,
                        basePrev.bestElo || 100,
                        elo
                    ));
                    updates.chessStats = {
                        elo,
                        wins,
                        draws,
                        losses,
                        streak,
                        bestElo,
                        base100Migrated: true,
                        updatedAt: typeof st.updatedAt === 'number' && Number.isFinite(st.updatedAt) ? st.updatedAt : Date.now()
                    };
                }

                if (Array.isArray(payload.chessHistory)) {
                    const slicedHistory = payload.chessHistory.slice(0, 25);
                    if (Buffer.byteLength(JSON.stringify(slicedHistory), 'utf8') <= 64 * 1024) {
                        updates.chessHistory = slicedHistory;
                    }
                }

                if (Array.isArray(payload.chessFriends)) {
                    updates.chessFriends = payload.chessFriends
                        .filter(x => typeof x === 'string' && x.trim())
                        .map(x => x.trim().slice(0, 128))
                        .slice(0, 100);
                }

                if (payload.chessBadges && typeof payload.chessBadges === 'object') {
                    const mergedBadges = { ...(curAcc.chessBadges || {}) };
                    for (const [k, v] of Object.entries(payload.chessBadges)) {
                        if (ALLOWED_BADGES.has(k) && v && !mergedBadges[k]) {
                            mergedBadges[k] = typeof v === 'number' ? v : Date.now();
                        }
                    }
                    updates.chessBadges = mergedBadges;
                }

                if (payload.chessActiveGame !== undefined) {
                    if (payload.chessActiveGame === null) {
                        updates.chessActiveGame = null;
                    } else if (typeof payload.chessActiveGame === 'object' && !Array.isArray(payload.chessActiveGame)) {
                        if (Buffer.byteLength(JSON.stringify(payload.chessActiveGame), 'utf8') <= 64 * 1024) {
                            updates.chessActiveGame = payload.chessActiveGame;
                        }
                    }
                }

                if (Object.keys(updates).length > 0) {
                    await db.ref(`/accounts/${user.uid}`).update(updates);
                }
                return res.status(200).json({
                    success: true,
                    chessStats: updates.chessStats || curAcc.chessStats || null,
                    chessBadges: updates.chessBadges || curAcc.chessBadges || {}
                });
            }

            case 'follow': {
                const user = legalUser || await getUserBySession(sessionId);
                if (!user) return res.status(401).json({ error: 'Unauthorized.' });
                const banCheck = await evaluateAndClearBans(user.uid, clientDeviceId, user.account);
                if (banCheck.isBanned) return res.status(403).json({ error: 'Banned.', account_status: 'banned', banType: banCheck.banType, reason: banCheck.banReason, ban_expires: banCheck.banExpires });

                const { targetUid } = payload;
                if (!validId(targetUid) || targetUid === user.uid) return res.status(400).json({ error: 'Invalid target user.' });

                const targetSnap = await db.ref(`/accounts/${targetUid}`).once('value');
                const targetAcc = targetSnap.val();
                if (!targetAcc || targetAcc.account_status === 'banned' || targetAcc.account_status === 'deleted') {
                    return res.status(404).json({ error: 'User not found.' });
                }

                await db.ref(`/accounts/${targetUid}/followers/${user.uid}`).set(Date.now());
                await db.ref(`/accounts/${user.uid}/following/${targetUid}`).set(Date.now());

                return res.status(200).json({ success: true });
            }

            case 'unfollow': {
                const user = legalUser || await getUserBySession(sessionId);
                if (!user) return res.status(401).json({ error: 'Unauthorized.' });
                const banCheck = await evaluateAndClearBans(user.uid, clientDeviceId, user.account);
                if (banCheck.isBanned) return res.status(403).json({ error: 'Banned.', account_status: 'banned', banType: banCheck.banType, reason: banCheck.banReason, ban_expires: banCheck.banExpires });

                const { targetUid } = payload;
                if (!validId(targetUid) || targetUid === user.uid) return res.status(400).json({ error: 'Invalid target user.' });

                await db.ref(`/accounts/${targetUid}/followers/${user.uid}`).remove();
                await db.ref(`/accounts/${user.uid}/following/${targetUid}`).remove();

                return res.status(200).json({ success: true });
            }

            default:
                return res.status(400).json({ error: 'Unknown action.' });
        }
    } catch (err) {
        console.error('[BSMS Web :: Auth] Error:', err);
        return res.status(500).json({ error: 'Internal server error.' });
    }
}
