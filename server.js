/*
 * BSMS Web
 * Copyright © 2026 Jellyfish Jelly
 * SPDX-License-Identifier: MIT
 */

import express from 'express';
import { rateLimit, ipKeyGenerator } from 'express-rate-limit';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import { createReadStream, existsSync } from 'node:fs';
import { createServer } from 'http';
import { WebSocketServer, WebSocket } from 'ws';
import path from 'path';
import { fileURLToPath } from 'url';

import { db } from './api/db.js';
import { legalAcceptanceRequired } from './api/legal-policy.js';
import { hasRemoteMediaConfig, getMediaSigningKey, safeMediaFilename, signedPublicMediaUrl } from './lib/media-url.js';
import accountHandler from './api/account.js';
import authHandler from './api/auth.js';
import adminHandler from './api/admin.js';
import chatHandler from './api/chat.js';
import gamesHandler from './api/games.js';
import gameStatsHandler from './api/games/stats.js';
import exportDataHandler from './api/export-data.js';
import profanityFilterHandler from './api/profanity-filter.js';
import linkPreviewHandler from './api/link-preview.js';
import announcementsHandler from './api/announcements.js';
import versionHandler from './api/version.js';
import lastHarvestHandler from './api/last-harvest.js';
import reportsHandler from './api/reports.js';
import supportConversationsHandler from './api/support-conversations.js';
import legalHandler from './api/legal.js';
import mediaHandler from './api/media.js';
import voiceHandler from './api/voice.js';
import chessHandler, { chessOnlineState, cleanRoomCode, drainClientEvents, markRoomEnded, pruneStaleOnlineState, pushClientEvent, registerPresenceBroadcaster, registerWsSender, resolveMatchColors, sanitizeChessAvatar } from './api/chess.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 1);

const httpServer = createServer(app);
const wss = new WebSocketServer({ server: httpServer, path: '/ws' });

app.get('/health', (_req, res) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    res.status(200).json({ ok: true, service: 'bsms-web-api' });
});

const allowedOrigins = new Set([
    'https://bsms-web.com',
    'https://www.bsms-web.com',
    'https://dev1.bsms-web.com',
    'https://bsms-web.vercel.app',
    'https://bsms-web-dev2.vercel.app',
    'https://dev2.bsms-web.com',
    'https://bsms-web-beta.vercel.app',
    'https://bsms-web-development.vercel.app',
    'https://bsms-web-dev3.vercel.app',
    'https://dev7.bsms-web.com',
    'https://bsms-web-dev7.vercel.app',
    'http://localhost:3000',
    ...String(process.env.APP_ALLOWED_ORIGINS || '').split(',').map((origin) => origin.trim()).filter(Boolean)
]);

function isAllowedBrowserOrigin(origin, req) {
    if (allowedOrigins.has(origin)) return true;
    const host = req.get('Host');
    if (host && (origin === `https://${host}` || origin === `http://${host}`)) return true;
    const forwardedHost = String(req.get('X-Forwarded-Host') || '').split(',')[0].trim();
    if (forwardedHost && (origin === `https://${forwardedHost}` || origin === `http://${forwardedHost}`)) return true;
    try {
        const parsed = new URL(origin);
        if (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1') return true;
        if (parsed.protocol === 'https:' && (parsed.hostname.endsWith('.run.app') || parsed.hostname.endsWith('.aistudio.google.com'))) {
            return true;
        }
    } catch {}
    return false;
}

function apiCors(req, res, next) {
    const origin = req.get('Origin');
    if (origin && !isAllowedBrowserOrigin(origin, req)) {
        return res.status(403).json({ error: 'Origin is not allowed.' });
    }
    if (origin) {
        res.setHeader('Access-Control-Allow-Origin', origin);
        res.setHeader('Vary', 'Origin');
    }
    res.setHeader('Access-Control-Allow-Methods', 'GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-Session-ID, X-Device-ID, X-UID, Authorization');
    res.setHeader('Access-Control-Max-Age', '600');
    if (req.method === 'OPTIONS') {
        return res.status(204).end();
    }
    return next();
}

const apiLimiter = rateLimit({
    windowMs: 60 * 1000,
    limit: 120,
    keyGenerator: (req) => {
        const sessionId = String(req.get('X-Session-ID') || '').trim();
        if (sessionId) return 'session:' + crypto.createHash('sha256').update(sessionId).digest('hex');
        return ipKeyGenerator(req.ip);
    },
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    message: { error: 'Too many requests. Please try again shortly.' },
    skip: (req) => req.path.startsWith('/chess') || req.path === '/health'
});

const authLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 10,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    message: { error: 'Too many authentication attempts. Please try again later.' },
    skip: (req) => !['login', 'register'].includes(String(req.query.action || req.body?.action || '').toLowerCase())
});

const rawFileLimiter = rateLimit({
    windowMs: 60 * 1000,
    limit: 30,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    message: { error: 'Too many file requests. Please try again shortly.' }
});

const pageFileLimiter = rateLimit({
    windowMs: 60 * 1000,
    limit: 300,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    message: { error: 'Too many page requests. Please try again shortly.' },
    skip: (req) => req.path.startsWith('/game-assets/')
});

const gameAssetLimiter = rateLimit({
    windowMs: 60 * 1000,
    limit: 1800,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    message: { error: 'Too many game asset requests. Please try again shortly.' }
});

app.use('/api', apiCors);
app.use('/games/saves', apiCors);
app.get('/api/health', (_req, res) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    res.status(200).json({ ok: true, status: 'ok', service: 'bsms-web-api', serverTime: Date.now() });
});
app.use('/raw', apiCors);

// Body parsers
app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true, limit: '10mb' }));

// Vercel redirects specified in vercel.json
app.get('/account', (req, res) => res.redirect(301, '/accounts'));
app.get('/c', (req, res) => res.redirect(301, '/chat'));
app.get('/games', (req, res) => res.redirect(301, '/g'));
app.get('/rooms', (req, res) => res.redirect(301, '/chat'));
app.get('/event/halloween-haunt', (req, res) => res.redirect(301, '/events'));
app.all('/api/halloween-haunt', (req, res) => res.status(410).json({ error: 'This event has ended.' }));

// API Routes
app.use('/api', apiLimiter);
app.use('/api/auth', authLimiter);
app.use('/games/saves', apiLimiter);
app.use('/raw', rawFileLimiter);

app.use('/api/account', (req, res) => accountHandler(req, res));
app.use('/api/auth', (req, res) => authHandler(req, res));
app.use('/api/admin', (req, res) => adminHandler(req, res));
app.use('/api/chat', (req, res) => chatHandler(req, res));
app.use('/api/games/saves', (req, res) => gamesHandler(req, res));
app.use('/api/games/stats', (req, res) => gameStatsHandler(req, res));
app.use('/games/saves', (req, res) => gamesHandler(req, res));
app.use('/api/games', (req, res) => gamesHandler(req, res));
app.use('/api/link-preview', (req, res) => linkPreviewHandler(req, res));
app.use('/api/export-data', (req, res) => exportDataHandler(req, res));
app.use('/api/profanity-filter', (req, res) => profanityFilterHandler(req, res));
app.use('/api/announcements', (req, res) => announcementsHandler(req, res));
app.use('/api/version', (req, res) => versionHandler(req, res));
app.use('/api/last-harvest', (req, res) => lastHarvestHandler(req, res));
app.use('/api/reports', (req, res) => reportsHandler(req, res));
app.use('/api/support-conversations', (req, res) => supportConversationsHandler(req, res));
app.use('/api/legal', (req, res) => legalHandler(req, res));
app.use('/api/media', (req, res) => mediaHandler(req, res));
app.use('/api/voice', (req, res) => voiceHandler(req, res));

// Local preview media routes when Mac media API is not configured
if (!hasRemoteMediaConfig()) {
    const LOCAL_MEDIA_DIR = '/tmp/bsms-web-local-media';
    const MAX_LOCAL_MEDIA_BYTES = 25 * 1024 * 1024;
    const LOCAL_MEDIA_TYPES = {
        'image/jpeg': '.jpg', 'image/png': '.png', 'image/gif': '.gif',
        'image/webp': '.webp', 'image/avif': '.avif', 'image/heic': '.heic',
        'audio/webm': '.webm', 'audio/mpeg': '.mp3', 'audio/mp4': '.m4a',
        'audio/ogg': '.ogg', 'audio/wav': '.wav', 'audio/aac': '.aac', 'audio/flac': '.flac',
        'video/mp4': '.mp4', 'video/quicktime': '.mov', 'video/webm': '.vwebm', 'video/x-matroska': '.mkv',
        'application/pdf': '.pdf', 'text/plain': '.txt', 'text/csv': '.csv',
        'application/rtf': '.rtf', 'application/json': '.json',
        'application/msword': '.doc',
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document': '.docx',
        'application/vnd.ms-excel': '.xls',
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': '.xlsx',
        'application/vnd.ms-powerpoint': '.ppt',
        'application/vnd.openxmlformats-officedocument.presentationml.presentation': '.pptx',
        'application/zip': '.zip', 'application/x-7z-compressed': '.7z',
        'application/x-rar-compressed': '.rar', 'application/gzip': '.gz',
        'application/x-tar': '.tar', 'application/octet-stream': '.bin'
    };

    const resolveSessionForMedia = async (sessionId) => {
        if (typeof sessionId !== 'string' || !/^[a-zA-Z0-9_-]{8,128}$/.test(sessionId)) return null;
        const indexSnap = await db.ref('/session_index/' + sessionId).once('value');
        const indexed = indexSnap.val();
        const indexedUid = typeof indexed === 'string' ? indexed : indexed?.uid;
        if (indexedUid && /^[a-zA-Z0-9_-]{1,128}$/.test(indexedUid)) {
            const acc = (await db.ref('/accounts/' + indexedUid).once('value')).val();
            if (acc && acc.account_status !== 'deleted' && acc.account_status !== 'banned' && acc.sessions?.[sessionId]) {
                return { uid: indexedUid, account: acc };
            }
        }
        const accountsSnap = await db.ref('/accounts').once('value');
        for (const [uid, acc] of Object.entries(accountsSnap.val() || {})) {
            if (acc && acc.account_status !== 'deleted' && acc.account_status !== 'banned' && acc.sessions?.[sessionId]) {
                return { uid, account: acc };
            }
        }
        return null;
    };

    app.use('/v1/media-upload-ticket', apiCors);
    app.use('/v1/media-upload', apiCors);
    app.use('/v1/media-public', apiCors);

    app.post('/v1/media-upload-ticket', apiLimiter, async (req, res) => {
        try {
            const sessionId = String(req.get('X-Session-ID') || '').trim();
            const user = await resolveSessionForMedia(sessionId);
            if (!user) return res.status(401).json({ error: 'Your session is invalid. Please sign in again.' });
            if (legalAcceptanceRequired(user.account)) {
                return res.status(428).json({
                    error: 'Please review and accept the current Terms of Service and Privacy Policy before uploading media.',
                    code: 'LEGAL_ACCEPTANCE_REQUIRED'
                });
            }

            const body = req.body || {};
            const channelType = String(body.type || '');
            const cid = String(body.cid || '');
            const mimeType = String(body.mimeType || '').toLowerCase();
            const size = Number(body.size);
            const isProfile = channelType === 'profile';

            if (isProfile) {
                const avatarTypes = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/avif']);
                if (cid !== 'profile' || !avatarTypes.has(mimeType) || !Number.isSafeInteger(size) || size < 1 || size > 5 * 1024 * 1024) {
                    return res.status(400).json({ error: 'Choose a supported profile image no larger than 5 MB.' });
                }
            } else {
                if (!cid || cid.length > 256 || !['dms', 'gcs'].includes(channelType) || !/^[a-zA-Z0-9_-]{1,256}$/.test(cid)) {
                    return res.status(400).json({ error: 'Missing or invalid channel data.' });
                }
                if (!Object.prototype.hasOwnProperty.call(LOCAL_MEDIA_TYPES, mimeType) || !Number.isSafeInteger(size) || size < 1 || size > MAX_LOCAL_MEDIA_BYTES) {
                    return res.status(400).json({ error: 'This file type or size is not supported.' });
                }
                const memberSnap = await db.ref(`/chat/conversations/${channelType}/${cid}/members/${user.uid}`).once('value');
                if (!memberSnap.val()) return res.status(403).json({ error: 'Not a member of this conversation.' });
            }

            const mediaId = crypto.randomBytes(32).toString('hex');
            const expires = String(Math.floor(Date.now() / 1000) + 600);
            const signedPayload = [mediaId, expires, user.uid, channelType, cid, mimeType, String(size)].join('.');
            const signature = crypto.createHmac('sha256', getMediaSigningKey()).update(signedPayload).digest('hex');
            const query = new URLSearchParams({
                expires, uid: user.uid, cid, channelType, mime: mimeType, size: String(size), signature
            });

            res.setHeader('Cache-Control', 'no-store');
            return res.status(200).json({
                mediaId,
                mimeType,
                uploadUrl: '/v1/media-upload/' + mediaId + '?' + query.toString()
            });
        } catch (error) {
            console.error('[BSMS Web :: Local Media Ticket]', error);
            return res.status(500).json({ error: 'Could not authorize upload.' });
        }
    });

    app.put('/v1/media-upload/:mediaId', express.raw({ type: () => true, limit: '25mb' }), async (req, res) => {
        const mediaId = String(req.params.mediaId || '');
        const expires = String(req.query.expires || '');
        const uid = String(req.query.uid || '');
        const cid = String(req.query.cid || '');
        const channelType = String(req.query.channelType || '');
        const mimeType = String(req.query.mime || '').toLowerCase();
        const size = Number(req.query.size);
        const signature = String(req.query.signature || '');

        if (!/^[a-f0-9]{64}$/.test(mediaId) || !/^\d{10}$/.test(expires) ||
            !uid || uid.length > 256 || !cid || cid.length > 256 ||
            !['dms', 'gcs', 'profile'].includes(channelType) ||
            (channelType === 'profile' && cid !== 'profile') ||
            (channelType !== 'profile' && cid === 'profile') ||
            !Object.prototype.hasOwnProperty.call(LOCAL_MEDIA_TYPES, mimeType) ||
            !Number.isSafeInteger(size) || size < 1 || size > MAX_LOCAL_MEDIA_BYTES ||
            !/^[a-f0-9]{64}$/.test(signature)) {
            return res.status(400).json({ error: 'Invalid upload authorization.' });
        }

        const now = Math.floor(Date.now() / 1000);
        const expiry = Number(expires);
        if (!Number.isSafeInteger(expiry) || expiry <= now || expiry > now + 660) {
            return res.status(403).json({ error: 'Upload authorization expired.' });
        }

        const signedPayload = [mediaId, expires, uid, channelType, cid, mimeType, String(size)].join('.');
        const expected = Buffer.from(crypto.createHmac('sha256', getMediaSigningKey()).update(signedPayload).digest('hex'), 'hex');
        const supplied = Buffer.from(signature, 'hex');
        if (expected.length !== supplied.length || !crypto.timingSafeEqual(expected, supplied)) {
            return res.status(403).json({ error: 'Invalid upload signature.' });
        }

        const requestMime = String(req.get('Content-Type') || '').split(';')[0].trim().toLowerCase();
        if (requestMime !== mimeType || !Buffer.isBuffer(req.body) || req.body.length !== size) {
            return res.status(400).json({ error: 'Upload content does not match its authorization.' });
        }

        const filePath = path.join(LOCAL_MEDIA_DIR, mediaId + LOCAL_MEDIA_TYPES[mimeType]);
        try {
            await fs.mkdir(LOCAL_MEDIA_DIR, { recursive: true });
            await fs.writeFile(filePath, req.body, { flag: 'wx', mode: 0o600 });
            const url = signedPublicMediaUrl(mediaId);
            return res.status(201).json({ success: true, mediaId, url });
        } catch (error) {
            if (error.code === 'EEXIST') return res.status(409).json({ error: 'This upload has already been used.' });
            console.error('[BSMS Web :: Local Media Upload]', error.message);
            return res.status(500).json({ error: 'Media upload failed.' });
        }
    });

    const handleLocalMediaPublic = async (req, res) => {
        const mediaId = String(req.params.mediaId || '');
        const expires = String(req.query.expires || '');
        const signature = String(req.query.signature || '');
        const requestedName = String(req.query.name || '');
        const safeName = safeMediaFilename(requestedName);
        if (!/^[a-f0-9]{64}$/.test(mediaId) || !/^\d{10}$/.test(expires) ||
            !/^[a-f0-9]{64}$/.test(signature) || requestedName.length > 180 || safeName !== requestedName) {
            return res.status(400).json({ error: 'Invalid signed media URL.' });
        }

        const now = Math.floor(Date.now() / 1000);
        const expiry = Number(expires);
        if (!Number.isSafeInteger(expiry) || expiry <= now || expiry > now + 21660) {
            return res.status(403).json({ error: 'Media URL expired or has an invalid expiration.' });
        }

        const signedPayload = safeName ? mediaId + '.' + expires + '.' + safeName : mediaId + '.' + expires;
        const expected = Buffer.from(crypto.createHmac('sha256', getMediaSigningKey()).update(signedPayload).digest('hex'), 'hex');
        const supplied = Buffer.from(signature, 'hex');
        if (expected.length !== supplied.length || !crypto.timingSafeEqual(expected, supplied)) {
            return res.status(403).json({ error: 'Invalid media signature.' });
        }

        for (const [mimeType, extension] of Object.entries(LOCAL_MEDIA_TYPES)) {
            const candidatePath = path.join(LOCAL_MEDIA_DIR, mediaId + extension);
            if (!existsSync(candidatePath)) continue;
            const stats = await fs.stat(candidatePath);
            const inlineMedia = ['image/jpeg', 'image/png', 'image/gif', 'image/webp', 'image/avif'].includes(mimeType) ||
                ['audio/webm', 'audio/mpeg', 'audio/mp4', 'audio/ogg', 'audio/wav', 'audio/aac', 'audio/flac',
                    'video/mp4', 'video/quicktime', 'video/webm'].includes(mimeType);
            res.setHeader('Content-Type', mimeType);
            res.setHeader('Content-Length', String(stats.size));
            res.setHeader('X-Content-Type-Options', 'nosniff');
            res.setHeader('Cache-Control', 'private, max-age=' + Math.max(0, expiry - now - 60) + ', immutable');
            if (!inlineMedia) {
                const fname = safeName || ('attachment' + extension);
                const asciiName = Array.from(fname).map(c => c.charCodeAt(0) >= 32 && c.charCodeAt(0) <= 126 ? c : '_').join('');
                res.setHeader('Content-Disposition', `attachment; filename="${asciiName}"`);
            } else {
                res.setHeader('Content-Disposition', 'inline');
            }
            if (req.method === 'HEAD' || stats.size === 0) return res.status(200).end();
            const stream = createReadStream(candidatePath);
            stream.on('error', () => { if (!res.headersSent) res.status(500).end(); else res.destroy(); });
            return stream.pipe(res);
        }
        return res.status(404).json({ error: 'Media file not found.' });
    };

    app.get('/v1/media-public/:mediaId', handleLocalMediaPublic);
    app.head('/v1/media-public/:mediaId', handleLocalMediaPublic);
}
app.post('/api/chess/beacon', express.text({ type: '*/*', limit: '1mb' }), (req, res) => {
    try {
        let body = req.body;
        if (typeof body === 'string') {
            try { body = JSON.parse(body); } catch { body = {}; }
        } else if (Buffer.isBuffer(body)) {
            try { body = JSON.parse(body.toString('utf8')); } catch { body = {}; }
        }
        return chessHandler({ method: 'POST', headers: req.headers, body: body || {}, query: req.query }, res);
    } catch {
        return res.status(200).json({ ok: true });
    }
});
app.use('/api/chess', (req, res, next) => (req.path === '/stream' && req.method === 'GET') ? next() : chessHandler(req, res));

// BSMS Chess Arena Member Directory & Account Sync REST Endpoints
function loadStoredMembers() {
    return new Map();
}

function saveStoredMembers(_members) {
    // Keep member registry in-memory to avoid creating untracked local files
}

const clients = new Map();
const sseClients = new Map(); // clientId -> Set<res>
const membersRegistry = loadStoredMembers();
const rooms = chessOnlineState.rooms;

function upsertMemberFromUser(user, stats) {
    const key = user.memberId || user.clientId;
    const existing = membersRegistry.get(key);
    const updated = {
        memberId: key,
        username: user.username || existing?.username || 'BSMS_Member',
        avatar: user.avatar || existing?.avatar || '/img/pfp.png',
        elo: typeof user.elo === 'number' ? Math.max(0, user.elo) : (existing?.elo ?? 0),
        wins: typeof stats?.wins === 'number' ? stats.wins : (existing?.wins ?? 0),
        draws: typeof stats?.draws === 'number' ? stats.draws : (existing?.draws ?? 0),
        losses: typeof stats?.losses === 'number' ? stats.losses : (existing?.losses ?? 0),
        streak: typeof stats?.streak === 'number' ? stats.streak : (existing?.streak ?? 0),
        badges: (user.badges && typeof user.badges === 'object') ? { ...(existing?.badges || {}), ...user.badges } : (existing?.badges || {}),
        online: true,
        status: user.status,
        lastSeen: Date.now()
    };
    membersRegistry.set(key, updated);
    chessOnlineState.clients.set(user.clientId, {
        ...user,
        wins: updated.wins,
        draws: updated.draws,
        losses: updated.losses,
        streak: updated.streak,
        badges: updated.badges,
        lastSeen: Date.now()
    });
    saveStoredMembers(membersRegistry);
}

function getAllActiveUsers() {
    const map = new Map();
    const now = Date.now();
    for (const [cid, c] of chessOnlineState.clients.entries()) {
        if (now - (c.lastSeen || 0) <= 30000) {
            map.set(cid, c);
        }
    }
    for (const [cid, { ws, user }] of clients.entries()) {
        if (ws.readyState === WebSocket.OPEN) {
            map.set(cid, user);
        }
    }
    return Array.from(map.values());
}

function getSortedMembersList() {
    const activeByMemberId = new Map();
    for (const user of getAllActiveUsers()) {
        activeByMemberId.set(user.memberId || user.clientId, user);
    }
    const list = [];
    for (const [memberId, record] of membersRegistry.entries()) {
        const liveUser = activeByMemberId.get(memberId);
        if (liveUser) {
            list.push({
                ...record,
                username: liveUser.username,
                avatar: liveUser.avatar,
                elo: liveUser.elo,
                online: true,
                status: liveUser.status,
                lastSeen: Date.now()
            });
        } else {
            list.push({ ...record, online: false, status: 'offline' });
        }
    }
    list.sort((a, b) => (b.elo - a.elo) || (b.wins - a.wins) || (b.lastSeen - a.lastSeen));
    return list;
}

function ensureSpectatorSet(room) {
    if (!room) return new Set();
    if (room.spectators instanceof Set) return room.spectators;
    if (Array.isArray(room.spectators)) {
        room.spectators = new Set(room.spectators.filter(Boolean));
    } else if (room.spectators && typeof room.spectators === 'object') {
        room.spectators = new Set(Object.values(room.spectators).filter(Boolean));
    } else {
        room.spectators = new Set();
    }
    return room.spectators;
}

function buildPresenceSnapshot() {
    pruneStaleOnlineState();
    const users = getAllActiveUsers();
    const members = getSortedMembersList();
    const activeRooms = Array.from(rooms.values())
        .filter((r) => r.status === 'playing' && (r.blackPlayer || r.isBotMatch))
        .map((r) => {
            const specCount = ensureSpectatorSet(r).size;
            return {
                roomId: r.roomId,
                mode: r.mode,
                isBotMatch: Boolean(r.isBotMatch),
                botId: r.botInfo?.id || null,
                timeControlLabel: r.isBotMatch
                    ? 'Untimed • Bot'
                    : `${r.baseMinutes} | ${r.incrementSeconds}`,
                whitePlayer: r.whitePlayer?.username || 'Member',
                whiteElo: r.whitePlayer?.elo || 0,
                whiteAvatar: r.whitePlayer?.avatar || '/img/pfp.png',
                blackPlayer: r.blackPlayer?.username || r.botInfo?.name || 'Bot',
                blackElo: r.blackPlayer?.elo ?? (r.botInfo?.elo || 0),
                blackAvatar: r.blackPlayer?.avatar || r.botInfo?.avatar || '/img/pfp.png',
                moveCount: Array.isArray(r.moves) ? r.moves.length : 0,
                spectators: specCount
            };
        });

    return {
        type: 'presence:update',
        users,
        members,
        liveMatches: activeRooms
    };
}

function broadcastPresence() {
    const snapObj = buildPresenceSnapshot();
    const payload = JSON.stringify(snapObj);
    const sseFrame = `data: ${payload}\n\n`;

    for (const [cid, { ws }] of clients.entries()) {
        if (ws.readyState === WebSocket.OPEN) {
            try { ws.send(payload); } catch {}
        }
    }
    for (const [cid, resSet] of sseClients.entries()) {
        const wsEntry = clients.get(cid);
        if (wsEntry && wsEntry.ws && wsEntry.ws.readyState === WebSocket.OPEN) continue;
        for (const sseRes of resSet) {
            try { sseRes.write(sseFrame); } catch {}
        }
    }
}

registerPresenceBroadcaster(broadcastPresence);

app.get('/api/chess/stream', (req, res) => {
    const clientId = String(req.query?.clientId || '').trim();
    if (!clientId) return res.status(400).end();

    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    if (typeof res.flushHeaders === 'function') res.flushHeaders();

    if (!sseClients.has(clientId)) sseClients.set(clientId, new Set());
    sseClients.get(clientId).add(res);

    const clientRec = chessOnlineState.clients.get(clientId);
    if (clientRec) clientRec.lastSeen = Date.now();

    try {
        const queued = drainClientEvents(clientId);
        for (const ev of queued) {
            res.write(`data: ${JSON.stringify(ev)}\n\n`);
        }
        res.write(`data: ${JSON.stringify(buildPresenceSnapshot())}\n\n`);
    } catch {}

    const keepalive = setInterval(() => {
        try {
            const cRec = chessOnlineState.clients.get(clientId);
            if (cRec) cRec.lastSeen = Date.now();
            res.write(': ping\n\n');
        } catch {}
    }, 15000);

    req.on('close', () => {
        clearInterval(keepalive);
        const set = sseClients.get(clientId);
        if (set) {
            set.delete(res);
            if (set.size === 0) sseClients.delete(clientId);
        }
    });
});

app.get('/api/members', (req, res) => {
    const localList = getSortedMembersList();
    return res.json({ members: localList, onlineCount: getAllActiveUsers().length });
});

app.post('/api/members/sync', express.text({ type: 'text/plain', limit: '1mb' }), (req, res) => {
    let parsedBody = req.body;
    if (typeof parsedBody === 'string') {
        try { parsedBody = JSON.parse(parsedBody); } catch { parsedBody = {}; }
    }
    const { memberId, username, avatar, pfp, elo, wins, draws, losses, streak, badges } = parsedBody || {};
    if (!username || typeof username !== 'string') {
        return res.status(400).json({ error: 'username is required' });
    }
    const id = memberId || `member_${username.toLowerCase().replace(/[^a-z0-9_]/g, '')}`;
    const existing = membersRegistry.get(id);
    const record = {
        memberId: id,
        username: username.trim(),
        avatar: sanitizeChessAvatar(avatar || pfp || existing?.avatar || '/img/pfp.png'),
        elo: typeof elo === 'number' ? Math.max(0, elo) : (existing?.elo ?? 0),
        wins: typeof wins === 'number' ? wins : (existing?.wins ?? 0),
        draws: typeof draws === 'number' ? draws : (existing?.draws ?? 0),
        losses: typeof losses === 'number' ? losses : (existing?.losses ?? 0),
        streak: typeof streak === 'number' ? streak : (existing?.streak ?? 0),
        badges: (badges && typeof badges === 'object') ? { ...(existing?.badges || {}), ...badges } : (existing?.badges || {}),
        online: existing?.online ?? false,
        status: existing?.status ?? 'offline',
        lastSeen: Date.now()
    };
    membersRegistry.set(id, record);
    saveStoredMembers(membersRegistry);
    broadcastPresence();
    return res.json({ ok: true, member: record, members: getSortedMembersList() });
});

registerWsSender((clientId, data) => {
    let delivered = false;
    const entry = clients.get(clientId);
    if (entry && entry.ws && entry.ws.readyState === WebSocket.OPEN) {
        try {
            entry.ws.send(JSON.stringify(data));
            delivered = true;
        } catch {}
    }
    if (!delivered) {
        const sseSet = sseClients.get(clientId);
        if (sseSet && sseSet.size > 0) {
            const frame = `data: ${JSON.stringify(data)}\n\n`;
            for (const sseRes of sseSet) {
                try {
                    sseRes.write(frame);
                    delivered = true;
                } catch {}
            }
        }
    }
    return delivered;
});

function sendToClient(clientId, data) {
    pushClientEvent(clientId, data);
}

const wsPingInterval = setInterval(() => {
    wss.clients.forEach((ws) => {
        if (ws.isAlive === false) return ws.terminate();
        ws.isAlive = false;
        try { ws.ping(); } catch {}
    });
}, 12000);
wss.on('close', () => clearInterval(wsPingInterval));

wss.on('connection', (ws) => {
    let currentClientId = '';
    ws.isAlive = true;
    ws.on('pong', () => { ws.isAlive = true; });

    ws.on('message', (raw) => {
        ws.isAlive = true;
        try {
            const msg = JSON.parse(raw.toString());
            if (msg.type === 'user:register') {
                currentClientId = msg.clientId;
                const memberId = msg.memberId || msg.clientId;
                let activeRoomId = null;
                for (const [rid, r] of rooms.entries()) {
                    if (r.status === 'playing' && (r.whitePlayer?.clientId === currentClientId || r.blackPlayer?.clientId === currentClientId || r.humanClientId === currentClientId)) {
                        activeRoomId = rid;
                        break;
                    }
                }
                const userObj = {
                    clientId: msg.clientId,
                    memberId,
                    username: msg.username || 'BSMS_Member',
                    elo: typeof msg.elo === 'number' ? Math.max(0, msg.elo) : 0,
                    avatar: sanitizeChessAvatar(msg.avatar || '/img/pfp.png'),
                    badges: (msg.badges && typeof msg.badges === 'object') ? msg.badges : {},
                    status: activeRoomId ? 'in_game' : 'online',
                    roomId: activeRoomId
                };
                clients.set(currentClientId, { ws, user: userObj });
                chessOnlineState.clients.set(currentClientId, {
                    ...userObj,
                    wins: typeof msg.wins === 'number' ? msg.wins : 0,
                    draws: typeof msg.draws === 'number' ? msg.draws : 0,
                    losses: typeof msg.losses === 'number' ? msg.losses : 0,
                    streak: typeof msg.streak === 'number' ? msg.streak : 0,
                    roomId: activeRoomId,
                    lastSeen: Date.now()
                });
                upsertMemberFromUser(userObj, {
                    wins: msg.wins,
                    draws: msg.draws,
                    losses: msg.losses,
                    streak: msg.streak
                });
                const queued = drainClientEvents(currentClientId);
                for (const ev of queued) {
                    try { ws.send(JSON.stringify(ev)); } catch {}
                }
                broadcastPresence();
            } else if (msg.type === 'user:heartbeat') {
                if (!currentClientId) return;
                const cRec = chessOnlineState.clients.get(currentClientId);
                if (cRec) cRec.lastSeen = Date.now();
                const entry = clients.get(currentClientId);
                if (entry) {
                    const rec = membersRegistry.get(entry.user.memberId || currentClientId);
                    if (rec) {
                        rec.lastSeen = Date.now();
                        rec.online = true;
                    }
                }
            } else if (msg.type === 'user:update') {
                const entry = clients.get(currentClientId);
                if (entry) {
                    if (msg.username) entry.user.username = msg.username;
                    if (typeof msg.elo === 'number') entry.user.elo = Math.max(0, msg.elo);
                    if (msg.avatar) entry.user.avatar = sanitizeChessAvatar(msg.avatar);
                    if (msg.memberId) entry.user.memberId = msg.memberId;
                    if (msg.badges && typeof msg.badges === 'object') entry.user.badges = { ...(entry.user.badges || {}), ...msg.badges };

                    upsertMemberFromUser(entry.user, {
                        wins: msg.wins,
                        draws: msg.draws,
                        losses: msg.losses,
                        streak: msg.streak
                    });

                    if (entry.user.roomId) {
                        const room = rooms.get(entry.user.roomId);
                        if (room) {
                            if (room.whitePlayer.clientId === currentClientId) {
                                room.whitePlayer = { ...entry.user };
                                if (room.blackPlayer) {
                                    sendToClient(room.blackPlayer.clientId, {
                                        type: 'opponent:profile_updated',
                                        opponent: entry.user
                                    });
                                }
                            } else if (room.blackPlayer?.clientId === currentClientId) {
                                room.blackPlayer = { ...entry.user };
                                sendToClient(room.whitePlayer.clientId, {
                                    type: 'opponent:profile_updated',
                                    opponent: entry.user
                                });
                            }
                        }
                    }
                    broadcastPresence();
                }
            } else if (msg.type === 'queue:join') {
                const entry = clients.get(currentClientId);
                if (!entry) return;
                const preferredColor = msg.preferredColor === 'w' || msg.preferredColor === 'b' ? msg.preferredColor : 'any';
                chessOnlineState.queue = chessOnlineState.queue.filter((q) => q.clientId !== currentClientId);
                let matchIdx = chessOnlineState.queue.findIndex(
                    (q) => q.mode === msg.mode && q.clientId !== currentClientId && (clients.has(q.clientId) || chessOnlineState.clients.has(q.clientId)) && (preferredColor === 'any' || q.preferredColor !== preferredColor)
                );
                if (matchIdx === -1) {
                    matchIdx = chessOnlineState.queue.findIndex(
                        (q) => q.mode === msg.mode && q.clientId !== currentClientId && (clients.has(q.clientId) || chessOnlineState.clients.has(q.clientId))
                    );
                }
                if (matchIdx !== -1) {
                    const opponentQueue = chessOnlineState.queue.splice(matchIdx, 1)[0];
                    const opponentUser = clients.get(opponentQueue.clientId)?.user || chessOnlineState.clients.get(opponentQueue.clientId);
                    if (opponentUser) {
                        const roomId = cleanRoomCode(Math.random().toString(36).substring(2, 7));
                        const colors = resolveMatchColors(opponentQueue.preferredColor, preferredColor);
                        const whitePlayer = colors.first === 'w' ? opponentUser : entry.user;
                        const blackPlayer = colors.first === 'w' ? entry.user : opponentUser;
                        const room = {
                            roomId,
                            mode: msg.mode,
                            baseMinutes: opponentQueue.mins,
                            incrementSeconds: opponentQueue.inc,
                            whitePlayer,
                            blackPlayer,
                            status: 'playing',
                            moves: [],
                            updatedAt: Date.now(),
                            spectators: new Set()
                        };
                        rooms.set(roomId, room);
                        opponentUser.status = 'in_game';
                        opponentUser.roomId = roomId;
                        entry.user.status = 'in_game';
                        entry.user.roomId = roomId;

                        upsertMemberFromUser(opponentUser);
                        upsertMemberFromUser(entry.user);

                        sendToClient(whitePlayer.clientId, {
                            type: 'match:started',
                            roomId,
                            color: 'w',
                            mode: room.mode,
                            mins: room.baseMinutes,
                            inc: room.incrementSeconds,
                            opponent: blackPlayer
                        });
                        sendToClient(blackPlayer.clientId, {
                            type: 'match:started',
                            roomId,
                            color: 'b',
                            mode: room.mode,
                            mins: room.baseMinutes,
                            inc: room.incrementSeconds,
                            opponent: whitePlayer
                        });
                        broadcastPresence();
                        return;
                    }
                }
                entry.user.status = 'in_queue';
                upsertMemberFromUser(entry.user);
                chessOnlineState.queue.push({
                    clientId: currentClientId,
                    mode: msg.mode || 'classic',
                    mins: msg.mins || 10,
                    inc: msg.inc || 0,
                    preferredColor,
                    joinedAt: Date.now()
                });
                sendToClient(currentClientId, { type: 'queue:waiting' });
                broadcastPresence();
            } else if (msg.type === 'queue:leave') {
                chessOnlineState.queue = chessOnlineState.queue.filter((q) => q.clientId !== currentClientId);
                const entry = clients.get(currentClientId);
                if (entry && entry.user.status === 'in_queue') {
                    entry.user.status = 'online';
                    upsertMemberFromUser(entry.user);
                }
                broadcastPresence();
            } else if (msg.type === 'room:create') {
                const entry = clients.get(currentClientId);
                if (!entry) return;
                const roomId = cleanRoomCode(msg.roomId || Math.random().toString(36).substring(2, 7));
                const creatorColorPref = msg.preferredColor === 'w' || msg.preferredColor === 'b' ? msg.preferredColor : 'any';
                const room = {
                    roomId,
                    mode: msg.mode || 'classic',
                    baseMinutes: msg.mins || 10,
                    incrementSeconds: msg.inc || 0,
                    creatorClientId: currentClientId,
                    creatorColorPref,
                    whitePlayer: entry.user,
                    blackPlayer: null,
                    status: 'waiting',
                    moves: [],
                    updatedAt: Date.now(),
                    spectators: new Set()
                };
                rooms.set(roomId, room);
                entry.user.roomId = roomId;
                upsertMemberFromUser(entry.user);
                sendToClient(currentClientId, { type: 'room:created', roomId });
                broadcastPresence();
            } else if (msg.type === 'room:join') {
                const entry = clients.get(currentClientId);
                const cleanCode = cleanRoomCode(msg.roomId);
                const room = rooms.get(cleanCode);
                if (!entry || !room || room.status === 'finished') {
                    sendToClient(currentClientId, {
                        type: 'room:error',
                        message: `Room code "${cleanCode || msg.roomId}" not found or expired.`
                    });
                    return;
                }
                if ((room.creatorClientId || room.whitePlayer?.clientId) === currentClientId) {
                    sendToClient(currentClientId, {
                        type: 'room:error',
                        message: 'You created this room! Share the code with another player or open a new tab to join.'
                    });
                    return;
                }
                const creator = room.whitePlayer;
                const joinerPref = msg.preferredColor === 'w' || msg.preferredColor === 'b' ? msg.preferredColor : 'any';
                const colors = resolveMatchColors(room.creatorColorPref, joinerPref);
                room.whitePlayer = colors.first === 'w' ? creator : entry.user;
                room.blackPlayer = colors.first === 'w' ? entry.user : creator;
                room.status = 'playing';
                room.updatedAt = Date.now();
                entry.user.status = 'in_game';
                entry.user.roomId = room.roomId;

                const creatorEntry = clients.get(creator.clientId);
                if (creatorEntry) {
                    creatorEntry.user.status = 'in_game';
                    creatorEntry.user.roomId = room.roomId;
                    upsertMemberFromUser(creatorEntry.user);
                }
                upsertMemberFromUser(entry.user);

                sendToClient(room.whitePlayer.clientId, {
                    type: 'match:started',
                    roomId: room.roomId,
                    color: 'w',
                    mode: room.mode,
                    mins: room.baseMinutes,
                    inc: room.incrementSeconds,
                    opponent: room.blackPlayer
                });
                sendToClient(room.blackPlayer.clientId, {
                    type: 'match:started',
                    roomId: room.roomId,
                    color: 'b',
                    mode: room.mode,
                    mins: room.baseMinutes,
                    inc: room.incrementSeconds,
                    opponent: room.whitePlayer
                });
                broadcastPresence();
            } else if (msg.type === 'challenge:send') {
                const fromEntry = clients.get(currentClientId);
                if (!fromEntry) return;
                sendToClient(msg.targetClientId, {
                    type: 'challenge:received',
                    fromUser: fromEntry.user,
                    mode: msg.mode || 'classic',
                    mins: msg.mins || 10,
                    inc: msg.inc || 0,
                    preferredColor: msg.preferredColor === 'w' || msg.preferredColor === 'b' ? msg.preferredColor : 'any'
                });
            } else if (msg.type === 'challenge:accept') {
                const acceptorEntry = clients.get(currentClientId);
                const challengerUser = clients.get(msg.challengerClientId)?.user || chessOnlineState.clients.get(msg.challengerClientId);
                if (!acceptorEntry || !challengerUser) return;

                const roomId = cleanRoomCode(Math.random().toString(36).substring(2, 7));
                const colors = resolveMatchColors(msg.challengerPreferredColor, msg.preferredColor);
                const whitePlayer = colors.first === 'w' ? challengerUser : acceptorEntry.user;
                const blackPlayer = colors.first === 'w' ? acceptorEntry.user : challengerUser;
                const room = {
                    roomId,
                    mode: msg.mode || 'classic',
                    baseMinutes: msg.mins || 10,
                    incrementSeconds: msg.inc || 0,
                    whitePlayer,
                    blackPlayer,
                    status: 'playing',
                    moves: [],
                    updatedAt: Date.now(),
                    spectators: new Set()
                };
                rooms.set(roomId, room);
                challengerUser.status = 'in_game';
                challengerUser.roomId = roomId;
                acceptorEntry.user.status = 'in_game';
                acceptorEntry.user.roomId = roomId;

                upsertMemberFromUser(challengerUser);
                upsertMemberFromUser(acceptorEntry.user);

                sendToClient(whitePlayer.clientId, {
                    type: 'match:started',
                    roomId,
                    color: 'w',
                    mode: room.mode,
                    mins: room.baseMinutes,
                    inc: room.incrementSeconds,
                    opponent: blackPlayer
                });
                sendToClient(blackPlayer.clientId, {
                    type: 'match:started',
                    roomId,
                    color: 'b',
                    mode: room.mode,
                    mins: room.baseMinutes,
                    inc: room.incrementSeconds,
                    opponent: whitePlayer
                });
                broadcastPresence();
            } else if (msg.type === 'game:move') {
                const roomId = cleanRoomCode(msg.roomId);
                const room = rooms.get(roomId);
                if (!room || room.status !== 'playing') return;
                if (!Array.isArray(room.moves)) room.moves = [];

                const isWhite = room.whitePlayer?.clientId === currentClientId;
                const isBlack = room.blackPlayer?.clientId === currentClientId;
                if (!isWhite && !isBlack) return;

                const expectedTurnColor = room.moves.length % 2 === 0 ? 'w' : 'b';
                const playerColor = isWhite ? 'w' : 'b';

                // Prevent moving twice or out of turn
                if (playerColor !== expectedTurnColor) {
                    sendToClient(currentClientId, {
                        type: 'game:sync_state',
                        roomId: room.roomId,
                        moves: room.moves,
                        turn: expectedTurnColor,
                        board: room.lastBoard || null
                    });
                    return;
                }

                const moveIndex = room.moves.length;
                const moveEntry = {
                    ...msg.move,
                    moveIndex,
                    byClientId: currentClientId,
                    timestamp: Date.now()
                };
                room.moves.push(moveEntry);
                if (msg.board) {
                    room.lastBoard = msg.board;
                }
                if (typeof msg.whiteTime === 'number') room.whiteTime = msg.whiteTime;
                if (typeof msg.blackTime === 'number') room.blackTime = msg.blackTime;
                room.updatedAt = Date.now();
                const targetId = isWhite ? room.blackPlayer?.clientId : room.whitePlayer.clientId;
                const nextTurn = room.moves.length % 2 === 0 ? 'w' : 'b';
                if (targetId) {
                    sendToClient(targetId, {
                        type: 'game:opponent_move',
                        roomId: room.roomId,
                        move: moveEntry,
                        board: msg.board || null,
                        turn: nextTurn,
                        whiteTime: room.whiteTime,
                        blackTime: room.blackTime
                    });
                }
                ensureSpectatorSet(room).forEach((specId) => {
                    sendToClient(specId, {
                        type: 'game:opponent_move',
                        roomId: room.roomId,
                        move: moveEntry,
                        board: msg.board || null,
                        turn: nextTurn,
                        whiteTime: room.whiteTime,
                        blackTime: room.blackTime
                    });
                });
            } else if (msg.type === 'game:end') {
                const roomId = cleanRoomCode(msg.roomId);
                const room = rooms.get(roomId);
                if (!room) return;
                const isParticipant = room.whitePlayer?.clientId === currentClientId ||
                    room.blackPlayer?.clientId === currentClientId ||
                    (room.isBotMatch && (room.humanClientId || room.whitePlayer?.clientId) === currentClientId);
                if (!isParticipant) return;
                room.status = 'finished';
                room.reason = msg.reason;
                room.winner = msg.winner;
                room.updatedAt = Date.now();
                const targetId =
                    room.whitePlayer.clientId === currentClientId
                        ? room.blackPlayer?.clientId
                        : room.whitePlayer.clientId;
                if (targetId) {
                    sendToClient(targetId, {
                        type: 'game:ended',
                        roomId: room.roomId,
                        reason: msg.reason,
                        winner: msg.winner
                    });
                }
                const specs = ensureSpectatorSet(room);
                specs.forEach((specId) => {
                    sendToClient(specId, {
                        type: 'game:ended',
                        roomId: room.roomId,
                        reason: msg.reason,
                        winner: msg.winner
                    });
                });
                specs.clear();
                const wEntry = clients.get(room.whitePlayer.clientId);
                if (wEntry) {
                    wEntry.user.status = 'online';
                    wEntry.user.roomId = null;
                    upsertMemberFromUser(wEntry.user);
                }
                if (room.blackPlayer) {
                    const bEntry = clients.get(room.blackPlayer.clientId);
                    if (bEntry) {
                        bEntry.user.status = 'online';
                        bEntry.user.roomId = null;
                        upsertMemberFromUser(bEntry.user);
                    }
                }
                markRoomEnded(roomId);
                rooms.delete(roomId);
                broadcastPresence();
            } else if (msg.type === 'draw:offer') {
                const roomId = cleanRoomCode(msg.roomId);
                const room = rooms.get(roomId);
                if (!room || room.status !== 'playing' || room.isBotMatch) return;
                const isWhite = room.whitePlayer?.clientId === currentClientId;
                const isBlack = room.blackPlayer?.clientId === currentClientId;
                if (!isWhite && !isBlack) return;
                const targetId = isWhite ? room.blackPlayer?.clientId : room.whitePlayer?.clientId;
                const fromUsername = (isWhite ? room.whitePlayer?.username : room.blackPlayer?.username) || 'Opponent';
                if (targetId) {
                    sendToClient(targetId, {
                        type: 'draw:offered',
                        roomId: room.roomId,
                        fromClientId: currentClientId,
                        fromUsername
                    });
                }
            } else if (msg.type === 'draw:response') {
                const roomId = cleanRoomCode(msg.roomId);
                const room = rooms.get(roomId);
                if (!room || room.status !== 'playing' || room.isBotMatch) return;
                const isWhite = room.whitePlayer?.clientId === currentClientId;
                const isBlack = room.blackPlayer?.clientId === currentClientId;
                if (!isWhite && !isBlack) return;
                const targetId = isWhite ? room.blackPlayer?.clientId : room.whitePlayer?.clientId;
                const byUsername = (isWhite ? room.whitePlayer?.username : room.blackPlayer?.username) || 'Opponent';
                if (msg.accepted) {
                    room.status = 'finished';
                    room.reason = 'agreement';
                    room.winner = 'draw';
                    room.updatedAt = Date.now();
                    const endPayload = {
                        type: 'game:ended',
                        roomId: room.roomId,
                        reason: 'agreement',
                        winner: 'draw'
                    };
                    if (room.whitePlayer?.clientId) sendToClient(room.whitePlayer.clientId, endPayload);
                    if (room.blackPlayer?.clientId) sendToClient(room.blackPlayer.clientId, endPayload);
                    const specs = ensureSpectatorSet(room);
                    specs.forEach((specId) => sendToClient(specId, endPayload));
                    specs.clear();
                    const wEntry = clients.get(room.whitePlayer?.clientId);
                    if (wEntry) {
                        wEntry.user.status = 'online';
                        wEntry.user.roomId = null;
                        upsertMemberFromUser(wEntry.user);
                    }
                    if (room.blackPlayer) {
                        const bEntry = clients.get(room.blackPlayer.clientId);
                        if (bEntry) {
                            bEntry.user.status = 'online';
                            bEntry.user.roomId = null;
                            upsertMemberFromUser(bEntry.user);
                        }
                    }
                    markRoomEnded(roomId);
                    rooms.delete(roomId);
                    broadcastPresence();
                } else if (targetId) {
                    sendToClient(targetId, {
                        type: 'draw:declined',
                        roomId: room.roomId,
                        byUsername
                    });
                }
            } else if (msg.type === 'bot_match:start') {
                const entry = clients.get(currentClientId);
                if (!entry) return;
                for (const [rid, r] of rooms.entries()) {
                    const ownerId = r.humanClientId || r.whitePlayer?.clientId;
                    if (r.isBotMatch && ownerId === currentClientId) {
                        ensureSpectatorSet(r).forEach((specId) => {
                            sendToClient(specId, {
                                type: 'game:ended',
                                roomId: r.roomId,
                                reason: 'ended',
                                winner: 'draw'
                            });
                        });
                        rooms.delete(rid);
                    }
                }
                const roomId = cleanRoomCode(msg.roomId || `BOT${Math.random().toString(36).substring(2, 6)}`);
                const botInfo = msg.bot && typeof msg.bot === 'object' ? { ...msg.bot, avatar: sanitizeChessAvatar(msg.bot.avatar || '/img/pfp.png') } : {};
                const humanColor = msg.playerColor === 'b' ? 'b' : 'w';
                const botSeat = {
                    clientId: `bot_${botInfo.id || 'ai'}`,
                    username: botInfo.name || 'Chess Bot',
                    elo: Number(botInfo.elo) || 0,
                    avatar: botInfo.avatar || '/img/pfp.png',
                    title: botInfo.title || 'BOT'
                };
                const room = {
                    roomId,
                    isBotMatch: true,
                    humanClientId: currentClientId,
                    humanColor,
                    botInfo,
                    mode: msg.mode || 'classic',
                    baseMinutes: Number(msg.mins) || 10,
                    incrementSeconds: Number(msg.inc) || 0,
                    whitePlayer: humanColor === 'w' ? { ...entry.user } : botSeat,
                    blackPlayer: humanColor === 'w' ? botSeat : { ...entry.user },
                    status: 'playing',
                    moves: [],
                    lastBoard: msg.board || null,
                    lastMissile: null,
                    lastSandevistan: null,
                    lastGolden: null,
                    lastPirate: null,
                    lastNutella: null,
                    lastTimeSkip: null,
                    updatedAt: Date.now(),
                    spectators: new Set()
                };
                chessOnlineState.recentlyEndedRooms.delete(roomId);
                rooms.set(roomId, room);
                entry.user.status = 'in_game';
                entry.user.roomId = roomId;
                upsertMemberFromUser(entry.user);
                sendToClient(currentClientId, { type: 'bot_match:started', roomId });
                broadcastPresence();
            } else if (msg.type === 'bot_match:move') {
                const entry = clients.get(currentClientId);
                const roomId = cleanRoomCode(msg.roomId || entry?.user?.roomId);
                const room = rooms.get(roomId);
                if (!room || !room.isBotMatch || room.status !== 'playing' || !msg.move || (room.humanClientId || room.whitePlayer?.clientId) !== currentClientId) return;
                if (!Array.isArray(room.moves)) room.moves = [];
                const moveIndex = typeof msg.move.moveIndex === 'number' ? msg.move.moveIndex : room.moves.length;
                if (moveIndex >= room.moves.length) {
                    room.moves.push(msg.move);
                }
                if (msg.board) room.lastBoard = msg.board;
                if (typeof msg.whiteTime === 'number') room.whiteTime = msg.whiteTime;
                if (typeof msg.blackTime === 'number') room.blackTime = msg.blackTime;
                room.updatedAt = Date.now();
                const nextTurn = msg.turn || (room.moves.length % 2 === 0 ? 'w' : 'b');
                room.turn = nextTurn;
                ensureSpectatorSet(room).forEach((specId) => {
                    sendToClient(specId, {
                        type: 'game:opponent_move',
                        roomId: room.roomId,
                        move: msg.move,
                        board: msg.board || null,
                        turn: nextTurn,
                        whiteTime: room.whiteTime,
                        blackTime: room.blackTime
                    });
                });
            } else if (msg.type === 'bot_match:missile') {
                const entry = clients.get(currentClientId);
                const roomId = cleanRoomCode(msg.roomId || entry?.user?.roomId);
                const room = rooms.get(roomId);
                if (!room || !room.isBotMatch || room.status !== 'playing' || (room.humanClientId || room.whitePlayer?.clientId) !== currentClientId) return;
                room.lastMissile = msg.missileStrike || null;
                if (msg.board) room.lastBoard = msg.board;
                room.updatedAt = Date.now();
                ensureSpectatorSet(room).forEach((specId) => {
                    sendToClient(specId, {
                        type: 'spectate:missile',
                        roomId: room.roomId,
                        missileStrike: msg.missileStrike || null,
                        missileDetonation: msg.missileDetonation || null,
                        board: msg.board || null
                    });
                });
            } else if (msg.type === 'bot_match:sandevistan') {
                const entry = clients.get(currentClientId);
                const roomId = cleanRoomCode(msg.roomId || entry?.user?.roomId);
                const room = rooms.get(roomId);
                if (!room || !room.isBotMatch || room.status !== 'playing' || (room.humanClientId || room.whitePlayer?.clientId) !== currentClientId) return;
                room.lastSandevistan = msg.sandevistanState || null;
                if (msg.turn) room.turn = msg.turn;
                room.updatedAt = Date.now();
                ensureSpectatorSet(room).forEach((specId) => {
                    sendToClient(specId, {
                        type: 'spectate:sandevistan',
                        roomId: room.roomId,
                        sandevistanState: msg.sandevistanState || null,
                        trail: msg.trail || null,
                        turn: msg.turn || null
                    });
                });
            } else if (msg.type === 'bot_match:golden') {
                const entry = clients.get(currentClientId);
                const roomId = cleanRoomCode(msg.roomId || entry?.user?.roomId);
                const room = rooms.get(roomId);
                if (!room || !room.isBotMatch || room.status !== 'playing' || (room.humanClientId || room.whitePlayer?.clientId) !== currentClientId) return;
                room.lastGolden = msg.goldenState || null;
                if (msg.board) room.lastBoard = msg.board;
                room.updatedAt = Date.now();
                ensureSpectatorSet(room).forEach((specId) => {
                    sendToClient(specId, {
                        type: 'spectate:golden',
                        roomId: room.roomId,
                        goldenState: msg.goldenState || null,
                        board: msg.board || null
                    });
                });
            } else if (msg.type === 'bot_match:pirate') {
                const entry = clients.get(currentClientId);
                const roomId = cleanRoomCode(msg.roomId || entry?.user?.roomId);
                const room = rooms.get(roomId);
                if (!room || !room.isBotMatch || room.status !== 'playing' || (room.humanClientId || room.whitePlayer?.clientId) !== currentClientId) return;
                room.lastPirate = msg.pirateState || null;
                if (msg.board) room.lastBoard = msg.board;
                if (msg.turn) room.turn = msg.turn;
                room.updatedAt = Date.now();
                ensureSpectatorSet(room).forEach((specId) => {
                    sendToClient(specId, {
                        type: 'spectate:pirate',
                        roomId: room.roomId,
                        pirateState: msg.pirateState || null,
                        board: msg.board || null,
                        turn: msg.turn || null
                    });
                });
            } else if (msg.type === 'bot_match:nutella') {
                const entry = clients.get(currentClientId);
                const roomId = cleanRoomCode(msg.roomId || entry?.user?.roomId);
                const room = rooms.get(roomId);
                if (!room || !room.isBotMatch || room.status !== 'playing' || (room.humanClientId || room.whitePlayer?.clientId) !== currentClientId) return;
                room.lastNutella = msg.nutellaState || null;
                if (msg.board) room.lastBoard = msg.board;
                if (msg.turn) room.turn = msg.turn;
                room.updatedAt = Date.now();
                    ensureSpectatorSet(room).forEach((specId) => {
                        sendToClient(specId, {
                            type: 'spectate:nutella',
                            roomId: room.roomId,
                            nutellaState: msg.nutellaState || null,
                            board: msg.board || null,
                            turn: msg.turn || null
                        });
                    });
            } else if (msg.type === 'bot_match:timeskip') {
                const entry = clients.get(currentClientId);
                const roomId = cleanRoomCode(msg.roomId || entry?.user?.roomId);
                const room = rooms.get(roomId);
                if (!room || !room.isBotMatch || room.status !== 'playing' || (room.humanClientId || room.whitePlayer?.clientId) !== currentClientId) return;
                room.lastTimeSkip = msg.timeSkipState || null;
                if (msg.board) room.lastBoard = msg.board;
                if (msg.turn) room.turn = msg.turn;
                if (msg.lastMove) {
                    room.lastMove = msg.lastMove;
                }
                room.updatedAt = Date.now();
                ensureSpectatorSet(room).forEach((specId) => {
                    sendToClient(specId, {
                        type: 'spectate:timeskip',
                        roomId: room.roomId,
                        timeSkipState: msg.timeSkipState || null,
                        board: msg.board || null,
                        turn: msg.turn || null,
                        lastMove: msg.lastMove || null,
                        capturedWhite: msg.capturedWhite || null,
                        capturedBlack: msg.capturedBlack || null
                    });
                });
            } else if (msg.type === 'bot_match:end') {
                const entry = clients.get(currentClientId);
                const roomId = cleanRoomCode(msg.roomId || entry?.user?.roomId);
                const room = rooms.get(roomId);
                if (room && room.isBotMatch && (room.humanClientId || room.whitePlayer?.clientId) === currentClientId) {
                    room.status = 'finished';
                    room.reason = msg.reason || 'ended';
                    room.winner = msg.winner || 'draw';
                    room.updatedAt = Date.now();
                    ensureSpectatorSet(room).forEach((specId) => {
                        sendToClient(specId, {
                            type: 'game:ended',
                            roomId: room.roomId,
                            reason: room.reason,
                            winner: room.winner
                        });
                    });
                    markRoomEnded(roomId);
                    rooms.delete(roomId);
                }
                if (entry) {
                    entry.user.status = 'online';
                    entry.user.roomId = null;
                    upsertMemberFromUser(entry.user);
                }
                broadcastPresence();
            } else if (msg.type === 'spectate:join') {
                const roomId = cleanRoomCode(msg.roomId);
                const room = rooms.get(roomId);
                if (!room || room.status === 'finished') {
                    sendToClient(currentClientId, {
                        type: 'room:error',
                        message: 'That match has already finished or is unavailable to spectate.'
                    });
                    return;
                }
                if ((room.isBotMatch && (room.humanClientId || room.whitePlayer?.clientId) === currentClientId) || (!room.isBotMatch && (room.whitePlayer?.clientId === currentClientId || room.blackPlayer?.clientId === currentClientId))) {
                    sendToClient(currentClientId, {
                        type: 'room:error',
                        message: 'You are already playing in this match.'
                    });
                    return;
                }
                for (const r of rooms.values()) {
                    ensureSpectatorSet(r).delete(currentClientId);
                }
                const specs = ensureSpectatorSet(room);
                specs.add(currentClientId);
                const specCount = specs.size;
                const activeSandySide = (room.lastSandevistan?.active && Date.now() < room.lastSandevistan.endsAt)
                    ? (room.lastSandevistan.botSide || (room.humanColor === 'b' ? 'w' : 'b'))
                    : null;
                sendToClient(currentClientId, {
                    type: 'spectate:state',
                    roomId: room.roomId,
                    isBotMatch: Boolean(room.isBotMatch),
                    humanColor: room.humanColor || 'w',
                    mode: room.mode,
                    mins: room.baseMinutes,
                    inc: room.incrementSeconds,
                    whitePlayer: room.whitePlayer,
                    blackPlayer: room.blackPlayer,
                    botInfo: room.botInfo || null,
                    board: room.lastBoard || null,
                    moves: room.moves || [],
                    turn: activeSandySide || room.turn || ((room.moves?.length || 0) % 2 === 0 ? 'w' : 'b'),
                    missileStrike: room.lastMissile || null,
                    sandevistanState: room.lastSandevistan || null,
                    goldenState: room.lastGolden || null,
                    pirateState: room.lastPirate || null,
                    nutellaState: room.lastNutella || null,
                    timeSkipState: room.lastTimeSkip || null,
                    whiteTime: typeof room.whiteTime === 'number' ? room.whiteTime : (Number(room.baseMinutes) || 10) * 60,
                    blackTime: typeof room.blackTime === 'number' ? room.blackTime : (Number(room.baseMinutes) || 10) * 60,
                    spectatorCount: specCount
                });
                const notifyIds = room.isBotMatch
                    ? [room.humanClientId || room.whitePlayer?.clientId]
                    : [room.whitePlayer?.clientId, room.blackPlayer?.clientId];
                notifyIds.filter(Boolean).forEach((pid) => {
                    sendToClient(pid, { type: 'spectate:count', roomId: room.roomId, spectatorCount: specCount });
                });
                broadcastPresence();
            } else if (msg.type === 'spectate:leave') {
                const roomId = msg.roomId ? cleanRoomCode(msg.roomId) : null;
                for (const r of rooms.values()) {
                    const specs = ensureSpectatorSet(r);
                    if ((!roomId || r.roomId === roomId) && specs.delete(currentClientId)) {
                        const specCount = specs.size;
                        if (r.whitePlayer?.clientId) {
                            sendToClient(r.whitePlayer.clientId, { type: 'spectate:count', roomId: r.roomId, spectatorCount: specCount });
                        }
                        if (!r.isBotMatch && r.blackPlayer?.clientId) {
                            sendToClient(r.blackPlayer.clientId, { type: 'spectate:count', roomId: r.roomId, spectatorCount: specCount });
                        }
                    }
                }
                broadcastPresence();
            }
        } catch {
            // ignore malformed message
        }
    });

    ws.on('close', () => {
        if (currentClientId) {
            const currentEntry = clients.get(currentClientId);
            if (currentEntry && currentEntry.ws !== ws) {
                return;
            }
            const leaving = currentEntry;
            if (leaving) {
                const rec = membersRegistry.get(leaving.user.memberId || leaving.user.clientId);
                if (rec) {
                    rec.online = false;
                    rec.status = 'offline';
                    rec.lastSeen = Date.now();
                    membersRegistry.set(rec.memberId, rec);
                    saveStoredMembers(membersRegistry);
                }
            }
            for (const [rid, r] of rooms.entries()) {
                ensureSpectatorSet(r).delete(currentClientId);
                if (r.isBotMatch && (r.humanClientId || r.whitePlayer?.clientId) === currentClientId) {
                    ensureSpectatorSet(r).forEach((specId) => {
                        sendToClient(specId, {
                            type: 'game:ended',
                            roomId: r.roomId,
                            reason: 'disconnected',
                            winner: 'draw'
                        });
                    });
                    markRoomEnded(rid);
                    rooms.delete(rid);
                } else if (!r.isBotMatch && (r.whitePlayer?.clientId === currentClientId || r.blackPlayer?.clientId === currentClientId)) {
                    const isW = r.whitePlayer?.clientId === currentClientId;
                    const opponentId = isW ? r.blackPlayer?.clientId : r.whitePlayer?.clientId;
                    const winner = r.status === 'playing' ? (isW ? 'b' : 'w') : 'draw';
                    if (opponentId) {
                        sendToClient(opponentId, {
                            type: 'game:ended',
                            roomId: r.roomId,
                            reason: 'disconnected',
                            winner
                        });
                        const opEntry = clients.get(opponentId);
                        if (opEntry) {
                            opEntry.user.status = 'online';
                            opEntry.user.roomId = null;
                            upsertMemberFromUser(opEntry.user);
                        }
                    }
                    ensureSpectatorSet(r).forEach((specId) => {
                        sendToClient(specId, {
                            type: 'game:ended',
                            roomId: r.roomId,
                            reason: 'disconnected',
                            winner
                        });
                    });
                    markRoomEnded(rid);
                    rooms.delete(rid);
                }
            }
            chessOnlineState.queue = chessOnlineState.queue.filter((q) => q.clientId !== currentClientId);
            chessOnlineState.clients.delete(currentClientId);
            clients.delete(currentClientId);
            broadcastPresence();
        }
    });
});

// Raw text endpoints for 1-click copy into GitHub
app.get('/raw/chat.html', (req, res) => res.type('text/plain').sendFile(path.join(__dirname, 'chat.html')));
app.get('/raw/users.html', (req, res) => res.type('text/plain').sendFile(path.join(__dirname, 'users.html')));
app.get('/raw/accounts.html', (req, res) => res.type('text/plain').sendFile(path.join(__dirname, 'accounts.html')));
app.get('/raw/chess.html', (req, res) => res.type('text/plain').sendFile(path.join(__dirname, 'chess.html')));
app.get('/raw/api/auth.js', (req, res) => res.type('text/plain').sendFile(path.join(__dirname, 'api/auth.js')));
app.get('/raw/api/chat.js', (req, res) => res.type('text/plain').sendFile(path.join(__dirname, 'api/chat.js')));
app.get('/raw/api/profanity-filter.js', (req, res) => res.type('text/plain').sendFile(path.join(__dirname, 'api/profanity-filter.js')));
app.get('/raw/api/db.js', (req, res) => res.type('text/plain').sendFile(path.join(__dirname, 'api/db.js')));
app.get('/raw/package.json', (req, res) => res.type('text/plain').sendFile(path.join(__dirname, 'package.json')));
app.get('/raw/vercel.json', (req, res) => res.type('text/plain').sendFile(path.join(__dirname, 'vercel.json')));
app.get('/raw/server.js', (req, res) => res.type('text/plain').sendFile(path.join(__dirname, 'server.js')));

// Apply a dedicated limit to game assets before the general page-file limit.
app.use('/game-assets', gameAssetLimiter);

// Rate-limit routes that read and serve individual page files.
app.use(pageFileLimiter);

// Same-origin proxy for the approved 55GMS game repositories.
app.options(/^\/game-assets\/(.+)$/, (req, res) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, HEAD, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Range, Content-Type');
    res.setHeader('Access-Control-Max-Age', '86400');
    res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
    return res.status(204).end();
});

app.all(/^\/game-assets\/(.+)$/, async (req, res) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, HEAD, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Range, Content-Type');
    res.setHeader('Access-Control-Expose-Headers', 'Accept-Ranges, Content-Length, Content-Range, ETag, Last-Modified');
    res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
    if (!['GET', 'HEAD'].includes(req.method)) {
        return res.status(405).setHeader('Allow', 'GET, HEAD, OPTIONS').send('Method not allowed.');
    }
    try {
        const parts = String(req.params[0] || '').split('/');
        const [owner, repository, ref, ...fileParts] = parts;
        const filePath = fileParts.join('/');
        if (
            owner !== '55gms' ||
            !['55GMS', 'assets'].includes(repository) ||
            !ref || !/^[A-Za-z0-9._-]+$/.test(ref) ||
            !filePath || fileParts.some((part) => !part || part === '.' || part === '..' || part.includes('\\'))
        ) {
            return res.status(400).send('Invalid game asset path.');
        }
        const upstreamUrl = 'https://raw.githubusercontent.com/' + [owner, repository, ref, filePath].join('/');
        const upstreamHeaders = { 'User-Agent': 'BSMS-Web-Game-Asset-Proxy' };
        const range = req.get('Range');
        if (range) upstreamHeaders.Range = range;
        const upstream = await fetch(upstreamUrl, {
            method: req.method,
            redirect: 'follow',
            signal: AbortSignal.timeout(20000),
            headers: upstreamHeaders
        });
        if (!upstream.ok) {
            return res.status(upstream.status).send('Game asset unavailable.');
        }
        const declaredLength = Number(upstream.headers.get('content-length') || 0);
        if (declaredLength > 50 * 1024 * 1024) {
            return res.status(413).send('Game asset is too large.');
        }
        let bytes = req.method === 'HEAD' ? Buffer.alloc(0) : Buffer.from(await upstream.arrayBuffer());
        if (bytes.length > 50 * 1024 * 1024) {
            return res.status(413).send('Game asset is too large.');
        }
        const extension = filePath.split('.').pop().toLowerCase();
        const mimeTypes = {
            html: 'text/html; charset=utf-8',
            htm: 'text/html; charset=utf-8',
            js: 'text/javascript; charset=utf-8',
            mjs: 'text/javascript; charset=utf-8',
            cjs: 'text/javascript; charset=utf-8',
            css: 'text/css; charset=utf-8',
            json: 'application/json; charset=utf-8',
            svg: 'image/svg+xml',
            png: 'image/png',
            jpg: 'image/jpeg',
            jpeg: 'image/jpeg',
            gif: 'image/gif',
            webp: 'image/webp',
            avif: 'image/avif',
            ico: 'image/x-icon',
            mp3: 'audio/mpeg',
            mp4: 'video/mp4',
            webm: 'video/webm',
            wasm: 'application/wasm',
            woff: 'font/woff',
            woff2: 'font/woff2',
            ttf: 'font/ttf',
            otf: 'font/otf',
            xml: 'application/xml',
            txt: 'text/plain; charset=utf-8'
        };
        const contentType = mimeTypes[extension] || upstream.headers.get('content-type') || 'application/octet-stream';
        if (/^(text\/|application\/(?:javascript|json|xml)|image\/svg\+xml)/i.test(contentType)) {
            let source = bytes.toString('utf8');
            source = source
                .replace(/https?:\/\/raw\.githubusercontent\.com\/(55gms)\/(55GMS|assets)\/([^/"'\s)]+)\/([^"'\s)]+)/gi, '/game-assets/$1/$2/$3/$4')
                .replace(/https?:\/\/cdn\.jsdelivr\.net\/gh\/55gms\/(55GMS|assets)@([^/"'\s)]+)\/([^"'\s)]+)/gi, '/game-assets/55gms/$1/$2/$3')
                .replace(/https?:\/\/(?:www\.)?55gms\.com\/assets\//gi, '/game-assets/55gms/55GMS/main/static/assets/')
                .replace(/https?:\/\/(?:www\.)?55gms\.com\/img\//gi, '/game-assets/55gms/55GMS/main/static/img/')
                .replace(/https?:\/\/(?:www\.)?55gms\.com\/misc\//gi, '/game-assets/55gms/55GMS/main/static/misc/')
                .replace(/(["'(=])\/assets\//g, '$1/game-assets/55gms/55GMS/main/static/assets/')
                .replace(/(["'(=])\/img\//g, '$1/game-assets/55gms/55GMS/main/static/img/')
                .replace(/(["'(=])\/misc\//g, '$1/game-assets/55gms/55GMS/main/static/misc/');
            bytes = Buffer.from(source);
        }
        res.setHeader('Content-Type', contentType);
        res.setHeader('Cache-Control', 'public, max-age=3600, s-maxage=86400, stale-while-revalidate=604800');
        res.setHeader('X-Content-Type-Options', 'nosniff');
        for (const header of ['accept-ranges', 'content-range', 'etag', 'last-modified']) {
            const value = upstream.headers.get(header);
            if (value) res.setHeader(header, value);
        }
        const upstreamLength = upstream.headers.get('content-length');
        if (req.method === 'HEAD' && upstreamLength) res.setHeader('Content-Length', upstreamLength);
        else res.setHeader('Content-Length', String(bytes.length));
        return res.status(upstream.status).send(bytes);
    } catch (error) {
        console.error('[BSMS Web :: Game Asset Proxy]', error);
        return res.status(502).send('Unable to retrieve game asset.');
    }
});

// Clean URLs
app.get('/', (req, res) => res.sendFile(path.join(__dirname, 'index.html')));
app.get('/chess', (req, res) => res.sendFile(path.join(__dirname, 'chess.html')));
app.get('/chess.html', (req, res) => res.sendFile(path.join(__dirname, 'chess.html')));
app.get('/accounts', (req, res) => res.sendFile(path.join(__dirname, 'accounts.html')));
app.get('/chat', (req, res) => res.sendFile(path.join(__dirname, 'chat.html')));
app.get('/countdown', (req, res) => res.sendFile(path.join(__dirname, 'countdown.html')));
app.get('/g', (req, res) => res.sendFile(path.join(__dirname, 'g.html')));
app.get('/g/:gameSlug', (req, res) => res.sendFile(path.join(__dirname, 'game-player.html')));
app.get('/game-player', (req, res) => res.sendFile(path.join(__dirname, 'game-player.html')));
app.get('/game-player.html', (req, res) => res.sendFile(path.join(__dirname, 'game-player.html')));
app.get('/support', (req, res) => res.sendFile(path.join(__dirname, 'support.html')));
app.get('/contact', (req, res) => res.redirect(301, '/support'));
app.get('/bug-report', (req, res) => res.redirect(302, '/support?type=bug'));
app.get('/feature-request', (req, res) => res.redirect(302, '/support?type=feature'));
app.get('/privacy', (req, res) => res.sendFile(path.join(__dirname, 'privacy.html')));
app.get('/401', (req, res) => res.status(401).sendFile(path.join(__dirname, '401.html')));
app.get('/admin', (req, res) => res.sendFile(path.join(__dirname, 'admin/index.html')));
app.get('/users', (req, res) => res.sendFile(path.join(__dirname, 'users.html')));
app.get('/events', (req, res) => res.sendFile(path.join(__dirname, 'events.html')));
app.get('/last-harvest', (req, res) => res.sendFile(path.join(__dirname, 'last-harvest.html')));
app.get('/last-harvest.html', (req, res) => res.sendFile(path.join(__dirname, 'last-harvest.html')));
app.get('/offline', (req, res) => res.sendFile(path.join(__dirname, 'offline.html')));
app.get('/offline.html', (req, res) => res.sendFile(path.join(__dirname, 'offline.html')));
app.get('/service-worker.js', (req, res) => res.sendFile(path.join(__dirname, 'service-worker.js')));
app.get('/terms', (req, res) => res.sendFile(path.join(__dirname, 'terms.html')));
app.get('/verity', (req, res) => res.sendFile(path.join(__dirname, 'verity.html')));
app.get('/metadata.json', (req, res) => res.sendFile(path.join(__dirname, 'metadata.json')));
app.get('/index.html', (req, res) => res.sendFile(path.join(__dirname, 'index.html')));
app.get('/accounts.html', (req, res) => res.sendFile(path.join(__dirname, 'accounts.html')));
app.get('/chat.html', (req, res) => res.sendFile(path.join(__dirname, 'chat.html')));
app.get('/countdown.html', (req, res) => res.sendFile(path.join(__dirname, 'countdown.html')));
app.get('/g.html', (req, res) => res.sendFile(path.join(__dirname, 'g.html')));
app.get('/support.html', (req, res) => res.sendFile(path.join(__dirname, 'support.html')));
app.get('/privacy.html', (req, res) => res.sendFile(path.join(__dirname, 'privacy.html')));
app.get('/401.html', (req, res) => res.status(401).sendFile(path.join(__dirname, '401.html')));
app.get('/users.html', (req, res) => res.sendFile(path.join(__dirname, 'users.html')));
app.get('/events.html', (req, res) => res.sendFile(path.join(__dirname, 'events.html')));
app.get('/terms.html', (req, res) => res.sendFile(path.join(__dirname, 'terms.html')));
app.get('/verity.html', (req, res) => res.sendFile(path.join(__dirname, 'verity.html')));

// Serve only intentionally public asset directories.
app.use('/admin', express.static(path.join(__dirname, 'admin'), { dotfiles: 'deny', index: false }));
app.use('/assets', express.static(path.join(__dirname, 'public', 'assets'), { dotfiles: 'deny', index: false }));
app.use('/audio', express.static(path.join(__dirname, 'audio'), { dotfiles: 'deny', index: false }));
app.use('/css', express.static(path.join(__dirname, 'css'), { dotfiles: 'deny', index: false }));
app.use('/data', express.static(path.join(__dirname, 'data'), { dotfiles: 'deny', index: false }));
app.use('/img', express.static(path.join(__dirname, 'img'), { dotfiles: 'deny', index: false }));
app.use('/js', express.static(path.join(__dirname, 'js'), { dotfiles: 'deny', index: false }));

// 404 handler
app.use((req, res) => {
    res.status(404).sendFile(path.join(__dirname, '404.html'));
});

const PORT = parseInt(process.env.APP_PORT || process.env.PORT || '3000', 10);
const HOST = '0.0.0.0';

httpServer.listen(PORT, HOST, () => {
    console.log(`[BSMS Web + Chess Arena] Server listening on http://${HOST}:${PORT}`);
});
