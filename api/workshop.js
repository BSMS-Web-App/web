/*
 * BSMS Web — Chess Arena Workshop API
 * Community Custom Pieces & Custom Match Sharing
 * Copyright © 2026 Jellyfish Jelly
 * SPDX-License-Identifier: MIT
 */

import { db } from './db.js';
import { handleApiCors } from '../lib/api-cors.js';

// Default starter community pieces with safe embedded raster icons
const CURATED_PIECES = [
    {
        id: 'curated_pegasus',
        kind: 'piece',
        name: 'Pegasus Knight',
        description: 'Winged cavalry: leaps in all 8 Knight L-shapes PLUS leaps 1 step straight forward.',
        authorName: 'Grandmaster Pegasus',
        authorUid: 'curated_gm_pegasus',
        authorElo: 2150,
        createdAt: 1733212800000,
        canJump: true,
        value: 420,
        offsets: [
            [-2, -1], [-2, 1], [-1, -2], [-1, 2],
            [1, -2], [1, 2], [2, -1], [2, 1],
            [-1, 0] // forward leap
        ],
        image: 'data:image/svg+xml;utf8,<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 45 45"><path d="M22 10c10.5 1 16.5 8 16 29H15c0-9 10-6.5 8-21" fill="%23f8fafc" stroke="%2338bdf8" stroke-width="2"/><path d="M12 20c-5-2-9 4-6 9 3 5 9 3 12 1" fill="none" stroke="%2338bdf8" stroke-width="2.2" stroke-linecap="round"/><path d="M8 22l-4-4m5 8l-6-1" stroke="%2300f0ff" stroke-width="1.8" stroke-linecap="round"/><circle cx="21" cy="18" r="1.5" fill="%230284c7"/></svg>'
    },
    {
        id: 'curated_assassin',
        kind: 'piece',
        name: 'Shadow Assassin',
        description: 'Lethal ambusher: steps 1 or 2 squares in any diagonal, or 1 square orthogonally. Cannot jump.',
        authorName: 'ShinobiTactics',
        authorUid: 'curated_shinobi',
        authorElo: 1980,
        createdAt: 1733212900000,
        canJump: false,
        value: 390,
        offsets: [
            [-1, -1], [-1, 1], [1, -1], [1, 1],
            [-2, -2], [-2, 2], [2, -2], [2, 2],
            [-1, 0], [1, 0], [0, -1], [0, 1]
        ],
        image: 'data:image/svg+xml;utf8,<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 45 45"><path d="M14 36l8.5-24 8.5 24z" fill="%231e1e24" stroke="%23ef4444" stroke-width="2"/><circle cx="22.5" cy="18" r="4" fill="%23ef4444"/><circle cx="22.5" cy="18" r="1.8" fill="%23fef2f2"/><path d="M10 28l25-11M10 17l25 11" stroke="%23f87171" stroke-width="1.6" stroke-linecap="round"/></svg>'
    },
    {
        id: 'curated_archbishop',
        kind: 'piece',
        name: 'Archbishop',
        description: 'Classical fairy piece: moves as a Bishop OR leaps as a Knight.',
        authorName: 'VariantMaster',
        authorUid: 'curated_vm',
        authorElo: 2400,
        createdAt: 1733213000000,
        canJump: true,
        value: 820,
        offsets: [
            [-1, -1], [-1, 1], [1, -1], [1, 1],
            [-2, -2], [-2, 2], [2, -2], [2, 2],
            [-3, -3], [-3, 3], [3, -3], [3, 3],
            [-4, -4], [-4, 4], [4, -4], [4, 4],
            [-2, -1], [-2, 1], [-1, -2], [-1, 2],
            [1, -2], [1, 2], [2, -1], [2, 1]
        ],
        image: 'data:image/svg+xml;utf8,<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 45 45"><path d="M15 32c2.5 2.5 12.5 2.5 15 0 .5-1.5 0-2 0-2 0-2.5-2.5-4-2.5-4 5.5-1.5 6-11.5-5-15.5-11 4-10.5 14-5 15.5 0 0-2.5 1.5-2.5 4 0 0-.5.5 0 2z" fill="%23f8fafc" stroke="%238b5cf6" stroke-width="2"/><path d="M22.5 6v6m-3-3h6" stroke="%23a855f7" stroke-width="2" stroke-linecap="round"/><circle cx="22.5" cy="20" r="2.5" fill="%238b5cf6"/></svg>'
    },
    {
        id: 'curated_fortress',
        kind: 'piece',
        name: 'Centurion Fortress',
        description: 'Heavy vanguard: slides 1-3 squares orthogonally or 1 square diagonally. Armored blocker.',
        authorName: 'CastlingKing',
        authorUid: 'curated_ck',
        authorElo: 1850,
        createdAt: 1733213100000,
        canJump: false,
        value: 550,
        offsets: [
            [-1, 0], [1, 0], [0, -1], [0, 1],
            [-2, 0], [2, 0], [0, -2], [0, 2],
            [-3, 0], [3, 0], [0, -3], [0, 3],
            [-1, -1], [-1, 1], [1, -1], [1, 1]
        ],
        image: 'data:image/svg+xml;utf8,<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 45 45"><path d="M9 39h27v-6H9v6zM12 33v-8h21v8H12zM11 17V11h4v4h5v-4h5v4h5v-4h4v6M30 19v6H15v-6" fill="%23f8fafc" stroke="%23f59e0b" stroke-width="2"/><rect x="18" y="24" width="9" height="5" rx="1.5" fill="%23f59e0b"/></svg>'
    }
];

// Helper to sanitize strings (strip tags, trim, bounds)
function sanitizeText(raw, maxLen = 60) {
    if (typeof raw !== 'string') return '';
    return raw
        .replace(/<[^>]*>/g, '')
        .replace(/[\r\n\t]/g, ' ')
        .trim()
        .slice(0, maxLen);
}

// Validate image data URL strictly
function isValidImageDataUrl(url) {
    if (typeof url !== 'string') return false;
    const trimmed = url.trim();
    if (trimmed.length > 280000) return false;
    // Allow data:image/(png|jpeg|webp|gif);base64,... OR safe SVG without script/event attributes
    if (/^data:image\/(png|jpeg|webp|gif);base64,[A-Za-z0-9+/=]+$/i.test(trimmed)) {
        return true;
    }
    // Safe SVG data URL whitelist
    if (trimmed.startsWith('data:image/svg+xml;') && !/script|onload|onerror|onclick|href|xlink/i.test(trimmed)) {
        return true;
    }
    return false;
}

// Validate movement offsets
function validateOffsets(offsets) {
    if (!Array.isArray(offsets)) return [];
    const valid = [];
    const seen = new Set();
    for (const item of offsets) {
        if (!Array.isArray(item) || item.length < 2) continue;
        const dr = parseInt(item[0], 10);
        const dc = parseInt(item[1], 10);
        if (Number.isNaN(dr) || Number.isNaN(dc)) continue;
        if (dr < -7 || dr > 7 || dc < -7 || dc > 7) continue;
        if (dr === 0 && dc === 0) continue;
        const key = `${dr},${dc}`;
        if (!seen.has(key)) {
            seen.add(key);
            valid.push([dr, dc]);
        }
        if (valid.length >= 64) break;
    }
    return valid;
}

export async function getWorkshopItems() {
    let pieces = [];
    let matches = [];

    try {
        const snap = await db.ref('/chess/workshop').once('value');
        const val = snap.val();
        if (val && typeof val === 'object') {
            if (val.pieces && typeof val.pieces === 'object') {
                pieces = Object.values(val.pieces).filter(p => p && p.id && p.name);
            }
            if (val.matches && typeof val.matches === 'object') {
                matches = Object.values(val.matches).filter(m => m && m.id && m.name);
            }
        }
    } catch (e) {
        console.warn('[BSMS Workshop] DB read warning:', e.message);
    }

    // Merge with curated pieces ensuring no duplicates and normalized offsets
    const pieceMap = new Map();
    for (const cp of CURATED_PIECES) {
        pieceMap.set(cp.id, cp);
    }
    for (const p of pieces) {
        const rawOffsets = Array.isArray(p.offsets)
            ? p.offsets
            : (p.offsets && typeof p.offsets === 'object' ? Object.values(p.offsets) : []);
        const normalizedOffsets = validateOffsets(
            rawOffsets.map(o => (Array.isArray(o) ? o : (o && typeof o === 'object' ? [o[0], o[1]] : [])))
        );
        pieceMap.set(String(p.id), {
            ...p,
            id: String(p.id),
            name: String(p.name),
            imageWhite: p.imageWhite || p.image,
            imageBlack: p.imageBlack || p.image,
            offsets: normalizedOffsets
        });
    }

    // Build curated default matches if none exist
    const defaultMatches = [
        {
            id: 'match_curated_pegasus_cavalry',
            kind: 'match',
            name: 'Pegasus Cavalry Frontline',
            description: 'Both armies advance with flying Pegasus Knights on the front row instead of regular pawns!',
            authorName: 'Grandmaster Pegasus',
            authorUid: 'curated_gm_pegasus',
            authorElo: 2150,
            createdAt: 1733213200000,
            baseMinutes: 5,
            incrementSeconds: 2,
            alienMoveRule: 'everywhere',
            allowRoyalCleave: false,
            acceleratingBlitz: false,
            embeddedPieceId: 'curated_pegasus',
            boardPresetName: 'pegasus_frontline'
        },
        {
            id: 'match_curated_assassins_arena',
            kind: 'match',
            name: 'Shadow Assassin Citadel',
            description: 'Kings guarded by lethal Shadow Assassins on the bishop and knight outposts.',
            authorName: 'ShinobiTactics',
            authorUid: 'curated_shinobi',
            authorElo: 1980,
            createdAt: 1733213300000,
            baseMinutes: 5,
            incrementSeconds: 0,
            alienMoveRule: 'unguarded_only',
            allowRoyalCleave: true,
            acceleratingBlitz: false,
            embeddedPieceId: 'curated_assassin',
            boardPresetName: 'assassin_citadel'
        }
    ];

    const matchMap = new Map();
    for (const dm of defaultMatches) {
        matchMap.set(dm.id, dm);
    }
    for (const m of matches) {
        matchMap.set(m.id, m);
    }

    const allPieces = Array.from(pieceMap.values()).sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
    const allMatches = Array.from(matchMap.values()).sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));

    return {
        ok: true,
        pieces: allPieces,
        matches: allMatches
    };
}

export default async function workshopHandler(req, res) {
    if (!handleApiCors(req, res)) return;

    if (req.method === 'GET') {
        try {
            const data = await getWorkshopItems();
            return res.status(200).json(data);
        } catch (err) {
            console.error('[BSMS Workshop GET Error]', err);
            return res.status(500).json({ error: 'Failed to retrieve workshop items.' });
        }
    }

    if (req.method === 'POST') {
        try {
            const body = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : (req.body || {});
            const kind = body.kind === 'match' ? 'match' : 'piece';
            const name = sanitizeText(body.name, 50);
            const description = sanitizeText(body.description, 200);

            if (!name || name.length < 2) {
                return res.status(400).json({ error: 'Name must be at least 2 characters.' });
            }

            const authorName = sanitizeText(body.authorName || 'BSMS Member', 32);
            const authorUid = sanitizeText(body.authorUid || req.get('X-Session-ID') || 'anonymous', 64);
            const authorElo = typeof body.authorElo === 'number' ? Math.max(0, Math.min(4000, body.authorElo)) : 1000;
            const now = Date.now();

            if (kind === 'piece') {
                const offsets = validateOffsets(body.offsets);
                if (offsets.length === 0) {
                    return res.status(400).json({ error: 'Please place at least one move dot on the chessboard.' });
                }
                const canJump = Boolean(body.canJump);
                let image = typeof body.image === 'string' ? body.image.trim() : '';
                let imageWhite = typeof body.imageWhite === 'string' && isValidImageDataUrl(body.imageWhite.trim()) ? body.imageWhite.trim() : '';
                let imageBlack = typeof body.imageBlack === 'string' && isValidImageDataUrl(body.imageBlack.trim()) ? body.imageBlack.trim() : '';

                if (!isValidImageDataUrl(image)) {
                    image = imageWhite || imageBlack || `data:image/svg+xml;utf8,<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 45 45"><circle cx="22.5" cy="22.5" r="18" fill="%23BB001E" stroke="%23ffffff" stroke-width="2"/><text x="22.5" y="28" font-size="16" font-family="sans-serif" font-weight="900" fill="%23ffffff" text-anchor="middle">${encodeURIComponent(name.charAt(0).toUpperCase())}</text></svg>`;
                }
                if (!imageWhite) imageWhite = image;
                if (!imageBlack) imageBlack = image;

                const value = typeof body.value === 'number' ? Math.max(50, Math.min(3000, Math.round(body.value))) : (offsets.length * 40 + (canJump ? 75 : 0));
                const pieceId = `cp_${Date.now().toString(36)}_${Math.random().toString(36).substring(2, 7)}`;

                const newPiece = {
                    id: pieceId,
                    kind: 'piece',
                    name,
                    description,
                    authorName,
                    authorUid,
                    authorElo,
                    createdAt: now,
                    canJump,
                    value,
                    offsets,
                    image,
                    imageWhite,
                    imageBlack
                };

                await db.ref(`/chess/workshop/pieces/${pieceId}`).set(newPiece);
                return res.status(200).json({ ok: true, item: newPiece });
            }

            if (kind === 'match') {
                const baseMinutes = typeof body.baseMinutes === 'number' ? Math.max(1, Math.min(60, body.baseMinutes)) : 5;
                const incrementSeconds = typeof body.incrementSeconds === 'number' ? Math.max(0, Math.min(30, body.incrementSeconds)) : 0;
                const alienMoveRule = ['everywhere', 'unguarded_only', 'queen_knight'].includes(body.alienMoveRule) ? body.alienMoveRule : 'everywhere';
                const allowRoyalCleave = Boolean(body.allowRoyalCleave);
                const acceleratingBlitz = Boolean(body.acceleratingBlitz);
                const customDefs = (body.customDefs && typeof body.customDefs === 'object') ? body.customDefs : {};

                // Validate 8x8 board if supplied
                let cleanBoard = null;
                if (Array.isArray(body.board) && body.board.length === 8) {
                    cleanBoard = body.board.map(row => {
                        if (!Array.isArray(row) || row.length !== 8) return Array(8).fill(null);
                        return row.map(cell => {
                            if (!cell || typeof cell !== 'object') return null;
                            const type = String(cell.type || '').slice(0, 32);
                            const color = cell.color === 'b' ? 'b' : 'w';
                            const customDef = cell.customDef || null;
                            return {
                                id: String(cell.id || `sq_${Math.random()}`),
                                type,
                                color,
                                hasMoved: Boolean(cell.hasMoved),
                                ...(customDef ? { customDef } : {})
                            };
                        });
                    });
                }

                const customPieces = Array.isArray(body.customPieces)
                    ? body.customPieces.filter(cp => cp && typeof cp === 'object' && cp.id && cp.name).slice(0, 24).map(cp => {
                        const cpImg = typeof cp.image === 'string' && isValidImageDataUrl(cp.image.trim()) ? cp.image.trim() : '';
                        const cpW = typeof cp.imageWhite === 'string' && isValidImageDataUrl(cp.imageWhite.trim()) ? cp.imageWhite.trim() : cpImg;
                        const cpB = typeof cp.imageBlack === 'string' && isValidImageDataUrl(cp.imageBlack.trim()) ? cp.imageBlack.trim() : cpImg;
                        return {
                            id: sanitizeText(String(cp.id), 48),
                            name: sanitizeText(String(cp.name), 50),
                            description: sanitizeText(String(cp.description || ''), 160),
                            canJump: Boolean(cp.canJump),
                            offsets: validateOffsets(cp.offsets),
                            value: typeof cp.value === 'number' ? cp.value : 400,
                            image: cpImg || cpW || cpB,
                            imageWhite: cpW || cpImg || cpB,
                            imageBlack: cpB || cpImg || cpW
                        };
                    })
                    : [];

                const matchId = `cm_${Date.now().toString(36)}_${Math.random().toString(36).substring(2, 7)}`;
                const newMatch = {
                    id: matchId,
                    kind: 'match',
                    name,
                    description,
                    authorName,
                    authorUid,
                    authorElo,
                    createdAt: now,
                    baseMinutes,
                    incrementSeconds,
                    alienMoveRule,
                    allowRoyalCleave,
                    acceleratingBlitz,
                    board: cleanBoard,
                    customPieces,
                    customDefs
                };

                await db.ref(`/chess/workshop/matches/${matchId}`).set(newMatch);
                return res.status(200).json({ ok: true, item: newMatch });
            }
        } catch (err) {
            console.error('[BSMS Workshop POST Error]', err);
            return res.status(500).json({ error: 'Failed to publish to Workshop: ' + err.message });
        }
    }

    if (req.method === 'DELETE') {
        try {
            const cleanPath = (req.originalUrl || req.path || '').split('?')[0];
            const urlParts = cleanPath.split('/').filter(Boolean);
            const itemId = urlParts[urlParts.length - 1];
            if (!itemId || itemId === 'workshop') {
                return res.status(400).json({ error: 'Missing item ID to delete.' });
            }
            if (itemId.startsWith('curated_') || itemId.startsWith('match_curated_')) {
                return res.status(403).json({ error: 'Curated starter items cannot be deleted.' });
            }
            const pathKey = itemId.startsWith('cp_') ? `/chess/workshop/pieces/${itemId}` : `/chess/workshop/matches/${itemId}`;
            await db.ref(pathKey).remove();
            return res.status(200).json({ ok: true, deleted: itemId });
        } catch (err) {
            console.error('[BSMS Workshop DELETE Error]', err);
            return res.status(500).json({ error: 'Failed to delete workshop item.' });
        }
    }

    return res.status(405).json({ error: 'Method not allowed' });
}
