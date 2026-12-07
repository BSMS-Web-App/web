/*
 * BSMS Web
 * Copyright © 2026 Jellyfish Jelly
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import { mediaUrl } from '../lib/media-url.js';

const BSMS_WEB_API_URL = (process.env.BSMS_WEB_API_URL || '').replace(/\/+$/, '');
const BSMS_WEB_API_KEY = process.env.BSMS_WEB_API_KEY || '';
const HAS_REMOTE_MAC_API = Boolean(BSMS_WEB_API_URL && BSMS_WEB_API_KEY.length >= 32);
const LOCAL_DB_FILE = '/tmp/bsms-web-local-db.json';

let localDb = null;

function defaultLocalDb() {
    return {
        accounts: {},
        announcements: {},
        banned_devices: {},
        chat: { users: {}, conversations: { dms: {}, gcs: {} } },
        config: { versions: {} },
        last_harvest: {},
        last_harvest_tower: {},
        reports: {},
        session_index: {},
        support_conversations: {}
    };
}

function getLocalDb() {
    if (localDb) return localDb;
    try {
        if (fs.existsSync(LOCAL_DB_FILE)) {
            const raw = fs.readFileSync(LOCAL_DB_FILE, 'utf8');
            if (raw) {
                localDb = JSON.parse(raw);
                return localDb;
            }
        }
    } catch {}
    localDb = defaultLocalDb();
    return localDb;
}

function saveLocalDb() {
    try {
        fs.writeFileSync(LOCAL_DB_FILE, JSON.stringify(localDb), 'utf8');
    } catch {}
}

function resolveServerMarkers(val) {
    if (val === null || val === undefined) return val;
    if (typeof val === 'object') {
        if (!Array.isArray(val) && val['.sv'] === 'timestamp') {
            return Date.now();
        }
        if (Array.isArray(val)) return val.map(resolveServerMarkers);
        const out = {};
        for (const [k, v] of Object.entries(val)) {
            if (v !== undefined) out[k] = resolveServerMarkers(v);
        }
        return out;
    }
    return val;
}

function splitPath(cleanPath) {
    const parts = String(cleanPath || '').split('/').filter(Boolean);
    if (parts.some((p) => p === '.' || p === '..' || p.includes('\0') || p === '__proto__' || p === 'prototype' || p === 'constructor')) {
        throw new Error('Invalid database path.');
    }
    return parts;
}

function getAtPath(root, cleanPath) {
    const parts = splitPath(cleanPath);
    let cur = root;
    for (const part of parts) {
        if (cur === null || cur === undefined || typeof cur !== 'object') return null;
        if (!Object.prototype.hasOwnProperty.call(cur, part)) return null;
        cur = cur[part];
    }
    return cur === undefined ? null : cur;
}

function setAtPath(root, cleanPath, value) {
    const resolved = resolveServerMarkers(value);
    const parts = splitPath(cleanPath);
    if (parts.length === 0) {
        localDb = resolved && typeof resolved === 'object' ? resolved : defaultLocalDb();
        saveLocalDb();
        return;
    }
    let cur = root;
    for (let i = 0; i < parts.length - 1; i++) {
        const key = parts[i];
        if (!cur[key] || typeof cur[key] !== 'object') cur[key] = {};
        cur = cur[key];
    }
    const last = parts[parts.length - 1];
    if (resolved === null || resolved === undefined) {
        delete cur[last];
    } else {
        cur[last] = resolved;
    }
    saveLocalDb();
}

function updateAtPath(root, cleanPath, updates) {
    if (!updates || typeof updates !== 'object' || Array.isArray(updates)) {
        throw new Error('Updates must be a JSON object.');
    }
    for (const [relKey, relVal] of Object.entries(updates)) {
        const subParts = splitPath(relKey);
        if (subParts.length === 0) throw new Error('Update paths cannot be empty.');
        const targetPath = cleanPath === '/' ? '/' + subParts.join('/') : cleanPath + '/' + subParts.join('/');
        setAtPath(root, targetPath, relVal);
    }
}

function numericKeySort(a, b) {
    const na = Number(a), nb = Number(b);
    if (Number.isFinite(na) && Number.isFinite(nb)) return na - nb;
    return String(a).localeCompare(String(b));
}

function publicAccount(uid, account) {
    const isBanned = account?.account_status === 'banned';
    const rawAvatar = isBanned ? null : account?.avatar;
    const resolvedAvatar = rawAvatar ? mediaUrl(rawAvatar) : '';
    return {
        username: isBanned ? 'Unavailable user' : (account?.username || uid),
        displayName: isBanned ? 'Unavailable user' : (account?.displayName || account?.username || uid),
        avatar: typeof resolvedAvatar === 'string' ? resolvedAvatar : '',
        account_status: account?.account_status || 'active',
        ban_expires: account?.ban_expires || null,
        role: isBanned ? null : (account?.role || null),
        verified: !isBanned && Boolean(account?.verified),
        isDeveloper: !isBanned && Boolean(account?.isDeveloper),
        nameColor: isBanned ? null : (account?.nameColor || account?.chatColor || null),
        chatColor: isBanned ? null : (account?.nameColor || account?.chatColor || null)
    };
}

function handleLocalRequest(method, route, body) {
    const root = getLocalDb();
    const urlObj = new URL('http://local' + route);
    const pathname = urlObj.pathname;

    if (pathname === '/v1/db') {
        if (method === 'GET') {
            const p = urlObj.searchParams.get('path') || '/';
            return { value: getAtPath(root, p) };
        }
        if (method === 'PUT') {
            setAtPath(root, body?.path || '/', body?.value);
            return { ok: true };
        }
        if (method === 'PATCH') {
            updateAtPath(root, body?.path || '/', body?.updates);
            return { ok: true };
        }
        if (method === 'DELETE') {
            const p = urlObj.searchParams.get('path') || '/';
            setAtPath(root, p, null);
            return { ok: true };
        }
    }

    if (pathname === '/v1/db/compare-and-set' && method === 'POST') {
        const p = body?.path || '/';
        const current = getAtPath(root, p);
        const curJson = JSON.stringify(current === undefined ? null : current);
        const expJson = JSON.stringify(body?.expected === undefined ? null : body?.expected);
        if (curJson !== expJson) {
            return { committed: false, value: current };
        }
        setAtPath(root, p, body?.value);
        return { committed: true, value: getAtPath(root, p) };
    }

    if (pathname === '/v1/db/query' && method === 'GET') {
        const p = urlObj.searchParams.get('path') || '/';
        const child = urlObj.searchParams.get('child') || '';
        const equalToRaw = urlObj.searchParams.get('equalTo');
        let expected;
        try { expected = JSON.parse(equalToRaw); } catch { expected = equalToRaw; }
        const parentObj = getAtPath(root, p);
        if (!parentObj || typeof parentObj !== 'object') return { value: null };
        const matched = {};
        const expJson = JSON.stringify(expected === undefined ? null : expected);
        for (const [k, item] of Object.entries(parentObj)) {
            if (item && typeof item === 'object') {
                const actual = getAtPath(item, child);
                if (JSON.stringify(actual === undefined ? null : actual) === expJson) {
                    matched[k] = item;
                }
            }
        }
        return { value: Object.keys(matched).length ? matched : null };
    }

    if (pathname === '/v1/auth/session' && method === 'GET') {
        const sessionId = urlObj.searchParams.get('sessionId') || '';
        if (!sessionId || sessionId.length > 300) return { authenticated: false, uid: null, account: null };
        const accounts = root.accounts || {};
        for (const [uid, acc] of Object.entries(accounts)) {
            if (
                acc &&
                acc.account_status !== 'banned' &&
                acc.account_status !== 'deleted' &&
                acc.sessions &&
                Object.prototype.hasOwnProperty.call(acc.sessions, sessionId)
            ) {
                return { uid, account: acc };
            }
        }
        return { authenticated: false, uid: null, account: null };
    }

    if (pathname === '/v1/chat/sync' && method === 'GET') {
        const uid = urlObj.searchParams.get('uid') || '';
        const now = Date.now();
        const allAccounts = root.accounts || {};
        const rawUsers = root.chat?.users || {};
        const users = {};
        for (const [userId, user] of Object.entries(rawUsers)) {
            users[userId] = {
                ...user,
                status: user?.status === 'online' && user.lastSeen && now - user.lastSeen < 25000 ? 'online' : 'offline'
            };
        }
        const accounts = {};
        for (const [accountId, acc] of Object.entries(allAccounts)) {
            if (acc?.account_status === 'deleted') continue;
            accounts[accountId] = publicAccount(accountId, acc);
        }
        const channels = {};
        const allConvos = root.chat?.conversations || {};
        for (const type of ['dms', 'gcs']) {
            for (const [cid, channel] of Object.entries(allConvos[type] || {})) {
                if (!channel?.members || !channel.members[uid]) continue;
                const members = {};
                for (const [memberUid, memberData] of Object.entries(channel.members)) {
                    const isBannedMember = allAccounts[memberUid]?.account_status === 'banned';
                    if (!isBannedMember) {
                        members[memberUid] = memberData;
                    } else if (type === 'dms' && memberUid !== uid) {
                        members[memberUid] = { role: 'member', banned: true };
                    }
                }
                const messageMap = channel.messages || {};
                const sortedKeys = Object.keys(messageMap).filter((id) => messageMap[id] != null).sort(numericKeySort);
                const lastId = sortedKeys.length ? sortedKeys[sortedKeys.length - 1] : null;
                const last = lastId ? messageMap[lastId] : null;
                const lastMessage = last ? {
                    id: lastId,
                    senderUid: last.senderUid || null,
                    timestamp: last.timestamp || 0,
                    contentType: last.contentType || 'text',
                    content: (last.contentType || 'text') === 'text' ? String(last.content || '').slice(0, 180) : null,
                    status: {
                        unsent: Boolean(last.status?.unsent),
                        deletedByMod: Boolean(last.status?.deletedByMod)
                    },
                    readReceipts: last.readReceipts || {}
                } : null;

                const config = { ...(channel.config || {}) };
                if (config.icon) {
                    config.icon = mediaUrl(config.icon) || null;
                }
                if (config.theme && typeof config.theme === 'object') {
                    config.theme = { ...config.theme };
                    if (config.theme.background && typeof config.theme.background === 'object') {
                        config.theme.backgroundMedia = config.theme.background;
                        config.theme.background = mediaUrl(config.theme.background) || null;
                    }
                }

                const channelData = {
                    name: channel.name || '',
                    _type: type,
                    _id: cid,
                    config,
                    members,
                    messageCount: sortedKeys.length,
                    lastMessage: lastMessage && ['file', 'image', 'audio', 'video'].includes(lastMessage.contentType)
                        ? {
                            ...lastMessage,
                            content: null,
                            hasContent: true,
                            attachmentMimeType: last?.content && typeof last.content === 'object' ? (last.content.mimeType || null) : (last?.attachmentMimeType || null),
                            attachmentName: last?.attachmentName || (lastMessage.contentType === 'audio' ? 'Voice message' : 'Attachment')
                        }
                        : lastMessage,
                    lastMessageId: lastId
                };
                if (channel.members[uid]?.role === 'owner' && channel.joinRequests) {
                    channelData.joinRequests = channel.joinRequests;
                }
                channels[cid] = channelData;
            }
        }
        return { users, accounts, channels };
    }

    if (pathname === '/v1/chat/messages' && method === 'GET') {
        const uid = urlObj.searchParams.get('uid') || '';
        const cid = urlObj.searchParams.get('cid') || '';
        const type = urlObj.searchParams.get('type') || '';
        const parsedLimit = Number.parseInt(urlObj.searchParams.get('limit') || '20', 10);
        const limit = Math.max(1, Math.min(50, Number.isFinite(parsedLimit) ? parsedLimit : 20));
        const beforeId = urlObj.searchParams.get('beforeId') || '';

        const channel = root.chat?.conversations?.[type]?.[cid];
        if (!channel?.members?.[uid]) {
            return { error: 'Not a member of this channel.', unauthorized: true };
        }

        const allAccounts = root.accounts || {};
        const activeMembers = {};
        for (const [memberUid, memberData] of Object.entries(channel.members || {})) {
            if (allAccounts[memberUid]?.account_status !== 'banned') activeMembers[memberUid] = memberData;
        }

        const allMsgs = channel.messages || {};
        const allKeys = Object.keys(allMsgs).filter((id) => allMsgs[id] != null).sort(numericKeySort);
        let selectedKeys;
        let hasMore = false;
        if (beforeId) {
            const beforeIndex = allKeys.indexOf(beforeId);
            if (beforeIndex > 0) {
                const start = Math.max(0, beforeIndex - limit);
                selectedKeys = allKeys.slice(start, beforeIndex);
                hasMore = start > 0;
            } else {
                selectedKeys = [];
            }
        } else {
            const start = Math.max(0, allKeys.length - limit);
            selectedKeys = allKeys.slice(start);
            hasMore = start > 0;
        }

        const messages = {};
        const neededUids = new Set(Object.keys(channel.members || {}));
        for (const id of selectedKeys) {
            let message = allMsgs[id];
            if (!message) continue;
            if (message.senderUid) neededUids.add(message.senderUid);

            if (message.contentType === 'invite' && message.content && typeof message.content === 'object') {
                message = {
                    ...message,
                    content: {
                        ...message.content,
                        groupIcon: message.content.groupIcon ? (mediaUrl(message.content.groupIcon) || null) : null
                    }
                };
            }

            const isMediaObj = message.content && typeof message.content === 'object' &&
                message.content.type === 'media' && /^[a-f0-9]{64}$/.test(message.content.mediaId || '');
            if (isMediaObj) {
                const fileName = message.attachmentName || (message.contentType === 'audio' ? 'Voice message' : 'Attachment');
                messages[id] = {
                    ...message,
                    content: mediaUrl(message.content, fileName),
                    attachmentMimeType: message.content.mimeType || message.attachmentMimeType || null,
                    attachmentName: fileName,
                    senderBanned: allAccounts[message.senderUid]?.account_status === 'banned'
                };
            } else {
                messages[id] = {
                    ...message,
                    attachmentMimeType: message.attachmentMimeType || null,
                    senderBanned: allAccounts[message.senderUid]?.account_status === 'banned'
                };
            }
        }

        const accounts = {};
        for (const memberUid of neededUids) {
            if (allAccounts[memberUid]) accounts[memberUid] = publicAccount(memberUid, allAccounts[memberUid]);
        }

        return {
            messages,
            members: activeMembers,
            accounts,
            hasMore,
            oldestId: selectedKeys.length ? selectedKeys[0] : null
        };
    }

    return {};
}

async function macRequest(method, route, body) {
    if (!HAS_REMOTE_MAC_API) {
        return handleLocalRequest(method, route, body);
    }

    let response;
    try {
        response = await fetch(BSMS_WEB_API_URL + route, {
            method,
            headers: {
                'Authorization': 'Bearer ' + BSMS_WEB_API_KEY,
                ...(body === undefined ? {} : { 'Content-Type': 'application/json' })
            },
            ...(body === undefined ? {} : { body: JSON.stringify(body) }),
            signal: AbortSignal.timeout(15000)
        });
    } catch (error) {
        throw new Error('[BSMS Web :: DB] Mac database API is unavailable: ' + error.message);
    }

    const text = await response.text();
    let data = {};
    try { data = text ? JSON.parse(text) : {}; } catch {}
    if (!response.ok) {
        throw new Error('[BSMS Web :: DB] Mac API returned HTTP ' + response.status + ': ' + (data.error || 'Request failed.'));
    }
    return data;
}

function makeSnapshot(value) {
    const copy = value === undefined ? null : JSON.parse(JSON.stringify(value));
    return {
        val: () => copy,
        exists: () => copy !== null && copy !== undefined
    };
}

function makeRemoteRef(pathStr) {
    const parts = splitPath(pathStr);
    const cleanPath = '/' + parts.join('/');
    return {
        once: async (eventType = 'value') => {
            if (eventType !== 'value') throw new Error('Mac DB adapter only supports once("value").');
            const result = await macRequest('GET', '/v1/db?path=' + encodeURIComponent(cleanPath));
            return makeSnapshot(result.value);
        },
        set: async (value) => {
            await macRequest('PUT', '/v1/db', { path: cleanPath, value });
        },
        update: async (updates) => {
            await macRequest('PATCH', '/v1/db', { path: cleanPath, updates });
        },
        remove: async () => {
            await macRequest('DELETE', '/v1/db?path=' + encodeURIComponent(cleanPath));
        },
        push: () => {
            const key = '-N' + Date.now().toString(36) + crypto.randomBytes(6).toString('hex');
            return {
                key,
                set: async (value) => {
                    await macRequest('PUT', '/v1/db', { path: cleanPath + '/' + key, value });
                }
            };
        },
        transaction: async (updateFn) => {
            for (let attempt = 0; attempt < 50; attempt += 1) {
                const currentSnapshot = await makeRemoteRef(cleanPath).once('value');
                const current = currentSnapshot.val();

                const expected = current === undefined ? null : JSON.parse(JSON.stringify(current));
                const workingCopy = current === undefined ? null : JSON.parse(JSON.stringify(current));
                const next = updateFn(workingCopy);

                const result = await macRequest('POST', '/v1/db/compare-and-set', {
                    path: cleanPath,
                    expected,
                    value: next
                });
                if (result.committed) {
                    return { committed: true, snapshot: makeSnapshot(result.value) };
                }
            }
            throw new Error('Mac DB transaction could not commit after repeated concurrent updates.');
        },
        orderByChild: (childPath) => ({
            equalTo: (expectedValue) => ({
                once: async (eventType = 'value') => {
                    if (eventType !== 'value') throw new Error('Mac DB adapter only supports once("value").');
                    const query = new URLSearchParams({
                        path: cleanPath,
                        child: String(childPath),
                        equalTo: JSON.stringify(expectedValue)
                    });
                    const result = await macRequest('GET', '/v1/db/query?' + query.toString());
                    return makeSnapshot(result.value);
                }
            })
        })
    };
}

export const requestMacApi = (method, route, body) => macRequest(method, route, body);

export const db = { ref: (pathStr) => makeRemoteRef(pathStr) };

export const admin = {
    database: {
        ServerValue: { TIMESTAMP: { '.sv': 'timestamp' } }
    }
};

if (HAS_REMOTE_MAC_API) {
    console.log('[BSMS Web :: DB] Using the required Mac-hosted JSON database API.');
} else {
    console.log('[BSMS Web :: DB] BSMS_WEB_API_URL/KEY not configured; using local JSON preview database.');
}
