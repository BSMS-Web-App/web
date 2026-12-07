/*
 * BSMS Web — Chess Arena: 6 Creative Gamemodes, Custom Piece Builder & Workshop
 * Copyright © 2026 Jellyfish Jelly
 * SPDX-License-Identifier: MIT
 */

// 1. Definition of the 6 New Gamemodes
export const EXTRA_MODES = {
    knightmare: {
        title: 'Knightmare Cavalry',
        subtitle: 'Cavalry Warfare: 8 jumping Knights frontline + Knights flank back row! Instant leaping combat.',
        badge: 'NEW CAVALRY',
        isStandard: false,
        defaultMinutes: 5,
        accent: 'from-amber-600 via-indigo-600 to-purple-800'
    },
    atomic: {
        title: 'Atomic Explosion',
        subtitle: 'Captures trigger a 3x3 blast vaporizing both pieces & adjacent non-pawns! Kings cannot capture.',
        badge: 'EXPLOSIVE',
        isStandard: false,
        defaultMinutes: 5,
        accent: 'from-rose-600 via-red-600 to-amber-700'
    },
    king_of_the_hill: {
        title: 'King of the Hill',
        subtitle: 'Direct confrontation: Navigate your King safely to any of the 4 center squares (d4, e4, d5, e5) to win!',
        badge: 'TACTICAL',
        isStandard: false,
        defaultMinutes: 5,
        accent: 'from-emerald-600 via-teal-600 to-cyan-800'
    },
    three_check: {
        title: 'Three-Check Duel',
        subtitle: 'High stakes pressure: Deliver 3 checks to the enemy King to score an instant victory!',
        badge: '3 CHECKS WIN',
        isStandard: false,
        defaultMinutes: 3,
        accent: 'from-cyan-600 via-blue-600 to-indigo-800'
    },
    fog_of_war: {
        title: 'Fog of War',
        subtitle: 'Tactical Recon: You can only see squares your own pieces can reach or occupy. Stealth scouting!',
        badge: 'RECON RADAR',
        isStandard: false,
        defaultMinutes: 5,
        accent: 'from-zinc-700 via-slate-800 to-slate-950'
    },
    vampire_chess: {
        title: 'Vampiric Mutation',
        subtitle: 'Any non-king piece that captures an enemy unit immediately mutates into that piece type!',
        badge: 'MUTATION',
        isStandard: false,
        defaultMinutes: 5,
        accent: 'from-purple-700 via-fuchsia-700 to-rose-900'
    }
};

// 2. Custom Piece Local Storage Persistence & Registry
export const CUSTOM_PIECES_STORAGE_KEY = 'bsms_chess_custom_pieces_v1';
export const SAVED_CUSTOM_MATCHES_STORAGE_KEY = 'bsms_chess_saved_custom_modes_v1';

export function getCustomPieceDefs() {
    try {
        const raw = localStorage.getItem(CUSTOM_PIECES_STORAGE_KEY);
        if (!raw) return [];
        const parsed = JSON.parse(raw);
        return Array.isArray(parsed) ? parsed : [];
    } catch {
        return [];
    }
}

export function saveCustomPieceDef(piece) {
    if (!piece || !piece.id || !piece.name) return false;
    try {
        const normalized = {
            ...piece,
            image: piece.image || piece.imageWhite || piece.imageBlack || '',
            imageWhite: piece.imageWhite || piece.image || '',
            imageBlack: piece.imageBlack || piece.image || ''
        };
        const current = getCustomPieceDefs().filter(p => p.id !== normalized.id);
        current.unshift(normalized);
        localStorage.setItem(CUSTOM_PIECES_STORAGE_KEY, JSON.stringify(current));
        syncGlobalPieceDefs();
        return true;
    } catch {
        return false;
    }
}

export function deleteCustomPieceDef(id) {
    try {
        const current = getCustomPieceDefs().filter(p => p.id !== id);
        localStorage.setItem(CUSTOM_PIECES_STORAGE_KEY, JSON.stringify(current));
        if (typeof window !== 'undefined' && window.__BSMS_CUSTOM_PIECE_DEFS) {
            window.__BSMS_CUSTOM_PIECE_DEFS.delete(id);
            window.__BSMS_CUSTOM_PIECE_DEFS.delete(`cp_${id}`);
        }
        syncGlobalPieceDefs();
        return true;
    } catch {
        return false;
    }
}

export function getSavedCustomMatches() {
    try {
        const raw = localStorage.getItem(SAVED_CUSTOM_MATCHES_STORAGE_KEY);
        if (!raw) return [];
        const parsed = JSON.parse(raw);
        return Array.isArray(parsed) ? parsed : [];
    } catch {
        return [];
    }
}

export function saveCustomMatchDef(match) {
    if (!match || !match.id || !match.name) return getSavedCustomMatches();
    try {
        const current = getSavedCustomMatches().filter(m => m.id !== match.id);
        current.unshift(match);
        localStorage.setItem(SAVED_CUSTOM_MATCHES_STORAGE_KEY, JSON.stringify(current));
        return current;
    } catch {
        return getSavedCustomMatches();
    }
}

export function deleteCustomMatchDef(id) {
    try {
        const current = getSavedCustomMatches().filter(m => m.id !== id);
        localStorage.setItem(SAVED_CUSTOM_MATCHES_STORAGE_KEY, JSON.stringify(current));
        return current;
    } catch {
        return getSavedCustomMatches();
    }
}

export function syncGlobalPieceDefs() {
    if (typeof window === 'undefined') return;
    if (!window.__BSMS_CUSTOM_PIECE_DEFS) {
        window.__BSMS_CUSTOM_PIECE_DEFS = new Map();
    }
    const pieces = getCustomPieceDefs();
    for (const p of pieces) {
        window.__BSMS_CUSTOM_PIECE_DEFS.set(p.id, p);
        window.__BSMS_CUSTOM_PIECE_DEFS.set(`cp_${p.id}`, p);
    }
}

// Ensure global registry is initialized
syncGlobalPieceDefs();

// 3. Board Initializer for New Modes
export function getExtraStartingBoard(mode, botSide, P) {
    const t = Array(8).fill(null).map(() => Array(8).fill(null));
    const bs = botSide === 'w' ? 'w' : 'b';
    const hs = bs === 'w' ? 'b' : 'w';
    const bBack = bs === 'w' ? 7 : 0;
    const bPawn = bs === 'w' ? 6 : 1;
    const hBack = bs === 'w' ? 0 : 7;
    const hPawn = bs === 'w' ? 1 : 6;

    if (mode === 'knightmare') {
        // Back row: Rooks, Knights, Queen, King, Knights, Rook
        const backRow = ['r', 'n', 'n', 'q', 'k', 'n', 'n', 'r'];
        for (let col = 0; col < 8; col++) {
            t[bBack][col] = P(backRow[col], bs);
            // Front row has 8 jumping Knights!
            t[bPawn][col] = P('n', bs);
            t[hPawn][col] = P('n', hs);
            t[hBack][col] = P(backRow[col], hs);
        }
        return t;
    }

    // Standard starting lineup for atomic, king_of_the_hill, three_check, fog_of_war, vampire_chess
    const stdBack = ['r', 'n', 'b', 'q', 'k', 'b', 'n', 'r'];
    for (let col = 0; col < 8; col++) {
        t[bBack][col] = P(stdBack[col], bs);
        t[bPawn][col] = P('p', bs);
        t[hPawn][col] = P('p', hs);
        t[hBack][col] = P(stdBack[col], hs);
    }
    return t;
}

// 4. Movement Generator for Custom Pieces
function gcd(a, b) {
    return b === 0 ? a : gcd(b, a % b);
}

export function generateCustomPieceMoves(board, square, customDef) {
    if (!customDef || !Array.isArray(customDef.offsets)) return [];
    const moves = [];
    const originPiece = board[square.row][square.col];
    if (!originPiece) return [];

    for (const [dr, dc] of customDef.offsets) {
        const targetRow = square.row + dr;
        const targetCol = square.col + dc;
        if (targetRow < 0 || targetRow >= 8 || targetCol < 0 || targetCol >= 8) continue;

        const targetPiece = board[targetRow][targetCol];
        if (targetPiece && targetPiece.color === originPiece.color) continue;
        if (targetPiece && targetPiece.golden) continue;

        if (customDef.canJump) {
            moves.push({ row: targetRow, col: targetCol });
        } else {
            // Unobstructed straight or diagonal path verification
            const absR = Math.abs(dr);
            const absC = Math.abs(dc);
            const g = gcd(absR, absC);
            const stepR = dr / g;
            const stepC = dc / g;
            let blocked = false;
            let checkR = square.row + stepR;
            let checkC = square.col + stepC;

            while (checkR !== targetRow || checkC !== targetCol) {
                if (checkR >= 0 && checkR < 8 && checkC >= 0 && checkC < 8 && board[checkR][checkC] !== null) {
                    blocked = true;
                    break;
                }
                checkR += stepR;
                checkC += stepC;
            }

            if (!blocked) {
                moves.push({ row: targetRow, col: targetCol });
            }
        }
    }
    return moves;
}

// 5. Check if square is attacked by an enemy custom piece
export function isSquareAttackedByCustomPiece(board, targetSquare, attackingColor) {
    for (let r = 0; r < 8; r++) {
        for (let c = 0; c < 8; c++) {
            const piece = board[r][c];
            if (!piece || piece.color !== attackingColor || piece.golden) continue;
            const cDef = piece.customDef || (typeof window !== 'undefined' && window.__BSMS_CUSTOM_PIECE_DEFS?.get(piece.type));
            if (!cDef || !Array.isArray(cDef.offsets)) continue;

            const dr = targetSquare.row - r;
            const dc = targetSquare.col - c;
            const hasOffset = cDef.offsets.some(([odr, odc]) => odr === dr && odc === dc);
            if (!hasOffset) continue;

            if (cDef.canJump) return true;

            const absR = Math.abs(dr);
            const absC = Math.abs(dc);
            const g = gcd(absR, absC);
            const stepR = dr / g;
            const stepC = dc / g;
            let blocked = false;
            let cr = r + stepR;
            let cc = c + stepC;

            while (cr !== targetSquare.row || cc !== targetSquare.col) {
                if (cr >= 0 && cr < 8 && cc >= 0 && cc < 8 && board[cr][cc] !== null) {
                    blocked = true;
                    break;
                }
                cr += stepR;
                cc += stepC;
            }

            if (!blocked) return true;
        }
    }
    return false;
}

// 6. Fog of War Visibility Engine
export function computeFogOfWarVisibility(board, humanColor, pseudoLegalGenerator) {
    const visibleSquares = new Set();
    if (!Array.isArray(board)) return visibleSquares;

    for (let r = 0; r < 8; r++) {
        for (let c = 0; c < 8; c++) {
            const piece = board[r]?.[c];
            if (!piece || piece.color !== humanColor) continue;

            // Friendly square is always visible
            visibleSquares.add(`${r},${c}`);

            // Squares this piece can attack/reach are visible
            if (typeof pseudoLegalGenerator === 'function') {
                try {
                    const moves = pseudoLegalGenerator(board, { row: r, col: c }, null, 'fog_of_war');
                    for (const m of moves) {
                        visibleSquares.add(`${m.row},${m.col}`);
                    }
                } catch {
                    // Fallback: reveal immediate neighbors
                    for (let dr = -1; dr <= 1; dr++) {
                        for (let dc = -1; dc <= 1; dc++) {
                            const nr = r + dr;
                            const nc = c + dc;
                            if (nr >= 0 && nr < 8 && nc >= 0 && nc < 8) {
                                visibleSquares.add(`${nr},${nc}`);
                            }
                        }
                    }
                }
            }
        }
    }
    return visibleSquares;
}

// 7. Atomic Blast Physics
export function applyAtomicExplosion(simBoard, targetRow, targetCol) {
    // Both capturing and captured piece vaporize
    simBoard[targetRow][targetCol] = null;

    // 3x3 blast radius: pawns survive unless direct target; all other units destroyed
    for (let dr = -1; dr <= 1; dr++) {
        for (let dc = -1; dc <= 1; dc++) {
            const er = targetRow + dr;
            const ec = targetCol + dc;
            if (er >= 0 && er < 8 && ec >= 0 && ec < 8 && simBoard[er][ec]) {
                if (simBoard[er][ec].type !== 'p' || (er === targetRow && ec === targetCol)) {
                    simBoard[er][ec] = null;
                }
            }
        }
    }
}

// 8. Custom Piece Starter Templates (Icons & Movement)
export const STARTER_PIECE_TEMPLATES = [
    {
        name: 'Pegasus Knight',
        description: 'Winged cavalry: leaps in all 8 Knight L-shapes + 1 step straight forward.',
        canJump: true,
        offsets: [
            [-2, -1], [-2, 1], [-1, -2], [-1, 2],
            [1, -2], [1, 2], [2, -1], [2, 1],
            [-1, 0]
        ],
        image: 'data:image/svg+xml;utf8,<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 45 45"><path d="M22 10c10.5 1 16.5 8 16 29H15c0-9 10-6.5 8-21" fill="%23f8fafc" stroke="%2338bdf8" stroke-width="2"/><path d="M12 20c-5-2-9 4-6 9 3 5 9 3 12 1" fill="none" stroke="%2338bdf8" stroke-width="2.2" stroke-linecap="round"/><circle cx="21" cy="18" r="1.5" fill="%230284c7"/></svg>'
    },
    {
        name: 'Shadow Assassin',
        description: 'Lethal ambusher: steps 1 or 2 squares diagonally, or 1 square orthogonally. Cannot jump.',
        canJump: false,
        offsets: [
            [-1, -1], [-1, 1], [1, -1], [1, 1],
            [-2, -2], [-2, 2], [2, -2], [2, 2],
            [-1, 0], [1, 0], [0, -1], [0, 1]
        ],
        image: 'data:image/svg+xml;utf8,<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 45 45"><path d="M14 36l8.5-24 8.5 24z" fill="%231e1e24" stroke="%23ef4444" stroke-width="2"/><circle cx="22.5" cy="18" r="4" fill="%23ef4444"/><circle cx="22.5" cy="18" r="1.8" fill="%23fef2f2"/></svg>'
    },
    {
        name: 'Archbishop',
        description: 'Classical fairy piece: moves as a Bishop OR leaps as a Knight.',
        canJump: true,
        offsets: [
            [-1, -1], [-1, 1], [1, -1], [1, 1],
            [-2, -2], [-2, 2], [2, -2], [2, 2],
            [-3, -3], [-3, 3], [3, -3], [3, 3],
            [-4, -4], [-4, 4], [4, -4], [4, 4],
            [-2, -1], [-2, 1], [-1, -2], [-1, 2],
            [1, -2], [1, 2], [2, -1], [2, 1]
        ],
        image: 'data:image/svg+xml;utf8,<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 45 45"><path d="M15 32c2.5 2.5 12.5 2.5 15 0 .5-1.5 0-2 0-2 0-2.5-2.5-4-2.5-4 5.5-1.5 6-11.5-5-15.5-11 4-10.5 14-5 15.5 0 0-2.5 1.5-2.5 4 0 0-.5.5 0 2z" fill="%23f8fafc" stroke="%238b5cf6" stroke-width="2"/><path d="M22.5 6v6m-3-3h6" stroke="%23a855f7" stroke-width="2" stroke-linecap="round"/></svg>'
    },
    {
        name: 'Centurion Fortress',
        description: 'Armored vanguard: slides 1-3 squares orthogonally or 1 square diagonally. Blocked by units.',
        canJump: false,
        offsets: [
            [-1, 0], [1, 0], [0, -1], [0, 1],
            [-2, 0], [2, 0], [0, -2], [0, 2],
            [-3, 0], [3, 0], [0, -3], [0, 3],
            [-1, -1], [-1, 1], [1, -1], [1, 1]
        ],
        image: 'data:image/svg+xml;utf8,<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 45 45"><path d="M9 39h27v-6H9v6zM12 33v-8h21v8H12zM11 17V11h4v4h5v-4h5v4h5v-4h4v6M30 19v6H15v-6" fill="%23f8fafc" stroke="%23f59e0b" stroke-width="2"/><rect x="18" y="24" width="9" height="5" rx="1.5" fill="%23f59e0b"/></svg>'
    }
];
