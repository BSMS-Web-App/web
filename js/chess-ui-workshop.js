/*
 * BSMS Web — Chess Arena: Custom Piece Builder & Community Workshop UI Components
 * Copyright © 2026 Jellyfish Jelly
 * SPDX-License-Identifier: MIT
 */

import {
    CUSTOM_PIECES_STORAGE_KEY,
    getCustomPieceDefs,
    saveCustomPieceDef,
    deleteCustomPieceDef,
    syncGlobalPieceDefs,
    STARTER_PIECE_TEMPLATES
} from './chess-modes-workshop.js';

// Helper to safely normalize piece offsets (handles Array or Firebase RTDB object map)
function normalizeOffsets(raw) {
    const arr = Array.isArray(raw) ? raw : (raw && typeof raw === 'object' ? Object.values(raw) : []);
    const out = [];
    for (const entry of arr) {
        if (Array.isArray(entry) && entry.length >= 2) {
            const r = Number(entry[0]);
            const c = Number(entry[1]);
            if (Number.isFinite(r) && Number.isFinite(c)) out.push([r, c]);
        }
    }
    return out;
}

// Helper to calculate estimated piece point value
export function calculatePieceValue(offsets, canJump) {
    const count = Array.isArray(offsets) ? offsets.length : 0;
    return Math.round(count * 40 + (canJump ? 85 : 15));
}

// -------------------------------------------------------------
// Interactive Custom Piece Builder Modal
// -------------------------------------------------------------
export function createCustomPieceBuilderModal({ React, jsx, jsxs, Icons, onClose, onPieceSaved }) {
    const { useState, useRef, useEffect } = React;

    return function CustomPieceBuilderModal(props) {
        const initialOffsets = props.initialPiece ? normalizeOffsets(props.initialPiece.offsets) : [
            [-2, -1], [-2, 1], [-1, -2], [-1, 2],
            [1, -2], [1, 2], [2, -1], [2, 1],
            [-1, 0]
        ];
        const [name, setName] = useState(props.initialPiece?.name || 'Pegasus Knight');
        const [description, setDescription] = useState(props.initialPiece?.description || 'Winged cavalry: leaps in all 8 Knight L-shapes + 1 step forward.');
        const [canJump, setCanJump] = useState(props.initialPiece ? Boolean(props.initialPiece.canJump) : true);
        const [offsets, setOffsets] = useState(initialOffsets);

        const [drawColor, setDrawColor] = useState('#ffffff');
        const [brushSize, setBrushSize] = useState(4);
        const [isEraser, setIsEraser] = useState(false);
        const [activeVisualTab, setActiveVisualTab] = useState('draw'); // 'draw' | 'upload'
        const [activeColorTab, setActiveColorTab] = useState('w'); // 'w' | 'b'
        const [toast, setToast] = useState(null);
        const [isPublishing, setIsPublishing] = useState(false);

        const canvasRef = useRef(null);
        const isDrawingRef = useRef(false);
        const activeColorRef = useRef('w');
        const artImagesRef = useRef({
            w: props.initialPiece?.imageWhite || props.initialPiece?.image || STARTER_PIECE_TEMPLATES[0].image,
            b: props.initialPiece?.imageBlack || props.initialPiece?.image || STARTER_PIECE_TEMPLATES[0].image
        });

        const loadSrcOntoCanvas = (src) => {
            const canvas = canvasRef.current;
            if (!canvas) return;
            const ctx = canvas.getContext('2d');
            ctx.clearRect(0, 0, canvas.width, canvas.height);
            if (!src) return;
            const img = new Image();
            img.onload = () => {
                ctx.clearRect(0, 0, canvas.width, canvas.height);
                ctx.globalCompositeOperation = 'source-over';
                const aspect = (img.width || 1) / (img.height || 1);
                let drawW = canvas.width - 20;
                let drawH = canvas.height - 20;
                if (aspect > 1) drawH = drawW / aspect;
                else drawW = drawH * aspect;
                const drawX = (canvas.width - drawW) / 2;
                const drawY = (canvas.height - drawH) / 2;
                ctx.drawImage(img, drawX, drawY, drawW, drawH);
            };
            img.src = src;
        };

        const captureCurrentCanvas = () => {
            const canvas = canvasRef.current;
            if (!canvas) return artImagesRef.current[activeColorRef.current] || '';
            const url = canvas.toDataURL('image/png');
            artImagesRef.current[activeColorRef.current] = url;
            return url;
        };

        // Initialize canvas
        useEffect(() => {
            const canvas = canvasRef.current;
            if (!canvas) return;
            const ctx = canvas.getContext('2d');
            ctx.lineCap = 'round';
            ctx.lineJoin = 'round';
            loadSrcOntoCanvas(artImagesRef.current.w);
        }, []);

        const showToast = (msg) => {
            setToast(msg);
            setTimeout(() => setToast(null), 3000);
        };

        const switchPieceColorTab = (nextColor) => {
            if (nextColor === activeColorRef.current) return;
            captureCurrentCanvas();
            activeColorRef.current = nextColor;
            setActiveColorTab(nextColor);
            if (!isEraser && nextColor === 'b' && drawColor === '#ffffff') {
                setDrawColor('#18181b');
            } else if (!isEraser && nextColor === 'w' && drawColor === '#18181b') {
                setDrawColor('#ffffff');
            }
            loadSrcOntoCanvas(artImagesRef.current[nextColor]);
        };

        const copyArtToOtherColor = () => {
            const curUrl = captureCurrentCanvas();
            const other = activeColorRef.current === 'w' ? 'b' : 'w';
            artImagesRef.current[other] = curUrl;
            showToast(`Copied ${activeColorRef.current === 'w' ? 'White' : 'Black'} design to ${other === 'w' ? 'White' : 'Black'}!`);
        };

        // Canvas Drawing Handlers
        const getCanvasCoords = (e) => {
            const canvas = canvasRef.current;
            if (!canvas) return { x: 0, y: 0 };
            const rect = canvas.getBoundingClientRect();
            const clientX = e.touches?.[0]?.clientX ?? e.clientX;
            const clientY = e.touches?.[0]?.clientY ?? e.clientY;
            const scaleX = canvas.width / (rect.width || canvas.width || 1);
            const scaleY = canvas.height / (rect.height || canvas.height || 1);
            return {
                x: (clientX - rect.left) * scaleX,
                y: (clientY - rect.top) * scaleY
            };
        };

        const startDrawing = (e) => {
            e.preventDefault();
            const canvas = canvasRef.current;
            if (!canvas) return;
            isDrawingRef.current = true;
            const ctx = canvas.getContext('2d');
            const { x, y } = getCanvasCoords(e);
            ctx.beginPath();
            ctx.moveTo(x, y);
            if (isEraser) {
                ctx.globalCompositeOperation = 'destination-out';
                ctx.lineWidth = brushSize * 2.5;
            } else {
                ctx.globalCompositeOperation = 'source-over';
                ctx.strokeStyle = drawColor;
                ctx.lineWidth = brushSize;
            }
        };

        const drawMove = (e) => {
            if (!isDrawingRef.current) return;
            e.preventDefault();
            const canvas = canvasRef.current;
            if (!canvas) return;
            const ctx = canvas.getContext('2d');
            const { x, y } = getCanvasCoords(e);
            ctx.lineTo(x, y);
            ctx.stroke();
        };

        const stopDrawing = () => {
            if (isDrawingRef.current) {
                isDrawingRef.current = false;
                captureCurrentCanvas();
            }
        };

        const clearCanvas = () => {
            const canvas = canvasRef.current;
            if (!canvas) return;
            const ctx = canvas.getContext('2d');
            ctx.clearRect(0, 0, canvas.width, canvas.height);
            artImagesRef.current[activeColorRef.current] = canvas.toDataURL('image/png');
            showToast(`${activeColorRef.current === 'w' ? 'White' : 'Black'} canvas cleared`);
        };

        // Image file upload
        const handleFileUpload = (e) => {
            const file = e.target.files?.[0];
            if (!file) return;
            if (!file.type.startsWith('image/')) {
                showToast('Please upload a valid image file');
                return;
            }
            const reader = new FileReader();
            reader.onload = (event) => {
                const img = new Image();
                img.onload = () => {
                    const canvas = canvasRef.current;
                    if (!canvas) return;
                    const ctx = canvas.getContext('2d');
                    ctx.clearRect(0, 0, canvas.width, canvas.height);
                    ctx.globalCompositeOperation = 'source-over';
                    const aspect = img.width / img.height;
                    let drawW = canvas.width - 24;
                    let drawH = canvas.height - 24;
                    if (aspect > 1) {
                        drawH = drawW / aspect;
                    } else {
                        drawW = drawH * aspect;
                    }
                    const drawX = (canvas.width - drawW) / 2;
                    const drawY = (canvas.height - drawH) / 2;
                    ctx.drawImage(img, drawX, drawY, drawW, drawH);
                    artImagesRef.current[activeColorRef.current] = canvas.toDataURL('image/png');
                    showToast(`${activeColorRef.current === 'w' ? 'White' : 'Black'} image loaded!`);
                };
                img.src = event.target?.result;
            };
            reader.readAsDataURL(file);
        };

        const applyStarterTemplate = (tpl) => {
            setName(tpl.name);
            setDescription(tpl.description);
            setCanJump(tpl.canJump);
            setOffsets(tpl.offsets);
            artImagesRef.current = {
                w: tpl.imageWhite || tpl.image || '',
                b: tpl.imageBlack || tpl.image || ''
            };
            loadSrcOntoCanvas(artImagesRef.current[activeColorRef.current]);
            showToast(`Loaded ${tpl.name} preset!`);
        };

        // Move dot toggle on 9x9 chessboard
        const toggleOffset = (dr, dc) => {
            if (dr === 0 && dc === 0) return; // Origin square
            setOffsets(prev => {
                const exists = prev.some(([r, c]) => r === dr && c === dc);
                if (exists) {
                    return prev.filter(([r, c]) => !(r === dr && c === dc));
                } else {
                    return [...prev, [dr, dc]];
                }
            });
        };

        // Quick Movement Pattern Presets
        const setPresetMovement = (type) => {
            if (type === 'knight') {
                setOffsets([
                    [-2, -1], [-2, 1], [-1, -2], [-1, 2],
                    [1, -2], [1, 2], [2, -1], [2, 1]
                ]);
                setCanJump(true);
            } else if (type === 'rook') {
                setOffsets([
                    [-1, 0], [-2, 0], [-3, 0], [-4, 0],
                    [1, 0], [2, 0], [3, 0], [4, 0],
                    [0, -1], [0, -2], [0, -3], [0, -4],
                    [0, 1], [0, 2], [0, 3], [0, 4]
                ]);
                setCanJump(false);
            } else if (type === 'bishop') {
                setOffsets([
                    [-1, -1], [-2, -2], [-3, -3], [-4, -4],
                    [-1, 1], [-2, 2], [-3, 3], [-4, 4],
                    [1, -1], [2, -2], [3, -3], [4, -4],
                    [1, 1], [2, 2], [3, 3], [4, 4]
                ]);
                setCanJump(false);
            } else if (type === 'queen') {
                setOffsets([
                    [-1, 0], [-2, 0], [-3, 0], [1, 0], [2, 0], [3, 0],
                    [0, -1], [0, -2], [0, -3], [0, 1], [0, 2], [0, 3],
                    [-1, -1], [-2, -2], [-1, 1], [-2, 2],
                    [1, -1], [2, -2], [1, 1], [2, 2]
                ]);
                setCanJump(false);
            } else if (type === 'clear') {
                setOffsets([]);
            }
        };

        // Save Piece to Local Studio
        const handleSaveLocal = () => {
            if (!name.trim()) {
                showToast('Please enter a piece name');
                return;
            }
            if (offsets.length === 0) {
                showToast('Please place at least 1 move dot on the grid');
                return;
            }
            captureCurrentCanvas();
            const imageWhite = artImagesRef.current.w || artImagesRef.current.b || '';
            const imageBlack = artImagesRef.current.b || artImagesRef.current.w || '';
            const pieceId = props.initialPiece?.id || `cp_${Date.now().toString(36)}_${Math.random().toString(36).substring(2, 6)}`;

            const customPiece = {
                id: pieceId,
                name: name.trim(),
                description: description.trim() || 'Custom piece created in BSMS Studio.',
                canJump: Boolean(canJump),
                offsets,
                value: calculatePieceValue(offsets, canJump),
                image: imageWhite || imageBlack,
                imageWhite,
                imageBlack,
                createdAt: Date.now()
            };

            saveCustomPieceDef(customPiece);
            showToast('Piece saved permanently to Studio brush palette!');
            if (onPieceSaved) onPieceSaved(customPiece);
            setTimeout(() => {
                if (onClose) onClose();
            }, 600);
        };

        // Publish to Workshop API
        const handlePublishToWorkshop = async () => {
            if (!name.trim() || offsets.length === 0) {
                showToast('Please provide a name and at least 1 move dot');
                return;
            }
            setIsPublishing(true);
            try {
                captureCurrentCanvas();
                const imageWhite = artImagesRef.current.w || artImagesRef.current.b || '';
                const imageBlack = artImagesRef.current.b || artImagesRef.current.w || '';
                const authorName = localStorage.getItem('bsms_chess_username_v2') || localStorage.getItem('bsms_username') || 'BSMS Member';
                const authorElo = Number(localStorage.getItem('bsms_chess_elo_zero_v1') || 1000);

                const payload = {
                    kind: 'piece',
                    name: name.trim(),
                    description: description.trim(),
                    canJump: Boolean(canJump),
                    offsets,
                    value: calculatePieceValue(offsets, canJump),
                    image: imageWhite || imageBlack,
                    imageWhite,
                    imageBlack,
                    authorName,
                    authorElo
                };

                const res = await fetch('/api/chess/workshop', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify(payload)
                });
                const data = await res.json();
                if (data.ok && data.item) {
                    saveCustomPieceDef(data.item);
                    showToast('🎉 Published to Community Workshop!');
                    if (onPieceSaved) onPieceSaved(data.item);
                    setTimeout(() => {
                        if (onClose) onClose();
                    }, 800);
                } else {
                    showToast(data.error || 'Failed to publish to Workshop');
                }
            } catch (err) {
                showToast('Upload error: ' + err.message);
            } finally {
                setIsPublishing(false);
            }
        };

        return jsxs('div', {
            className: 'fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 bg-black/80 backdrop-blur-md animate-in fade-in duration-200 overflow-y-auto',
            children: [
                jsxs('div', {
                    className: 'relative w-full max-w-4xl bg-[#121217] border border-[#BB001E]/40 rounded-2xl p-4 sm:p-6 shadow-2xl space-y-4 my-auto max-h-[92vh] overflow-y-auto custom-scrollbar',
                    children: [
                        // Header
                        jsxs('div', {
                            className: 'flex items-center justify-between pb-3 border-b border-white/10',
                            children: [
                                jsxs('div', {
                                    className: 'flex items-center gap-2.5',
                                    children: [
                                        jsx('div', {
                                            className: 'w-9 h-9 rounded-xl bg-gradient-to-br from-[#BB001E] to-rose-700 flex items-center justify-center text-white shadow-lg',
                                            children: '✨'
                                        }),
                                        jsxs('div', {
                                            children: [
                                                jsx('h2', {
                                                    className: 'text-base sm:text-lg font-black text-white leading-tight',
                                                    children: 'Custom Piece Studio'
                                                }),
                                                jsx('p', {
                                                    className: 'text-xs text-zinc-400',
                                                    children: 'Draw or upload piece art, program move dots & choose jumping physics'
                                                })
                                            ]
                                        })
                                    ]
                                }),
                                jsx('button', {
                                    onClick: onClose,
                                    className: 'p-1.5 rounded-lg bg-white/5 hover:bg-white/15 text-zinc-400 hover:text-white transition-colors cursor-pointer',
                                    children: '✕'
                                })
                            ]
                        }),

                        // Toast Notification
                        toast && jsx('div', {
                            className: 'p-2 rounded-xl bg-[#BB001E]/20 border border-[#BB001E] text-rose-200 text-xs font-bold text-center animate-in fade-in',
                            children: toast
                        }),

                        // Main Builder Grid: Left (Visual Artwork) | Right (Move Matrix & Physics)
                        jsxs('div', {
                            className: 'grid grid-cols-1 md:grid-cols-2 gap-4',
                            children: [
                                // Left Column: Visual Appearance
                                jsxs('div', {
                                    className: 'space-y-3.5 bg-[#17171f] p-3.5 rounded-xl border border-white/5',
                                    children: [
                                        // Name & Description
                                        jsxs('div', {
                                            className: 'space-y-2',
                                            children: [
                                                jsx('label', {
                                                    className: 'text-[11px] font-bold uppercase tracking-wider text-zinc-400 block',
                                                    children: 'Piece Identity'
                                                }),
                                                jsx('input', {
                                                    type: 'text',
                                                    value: name,
                                                    onChange: e => setName(e.target.value),
                                                    placeholder: 'Piece Name (e.g. Pegasus Knight)',
                                                    maxLength: 35,
                                                    className: 'w-full px-3 py-2 rounded-lg bg-[#0e0e12] border border-white/10 text-xs text-white focus:outline-none focus:border-[#BB001E]'
                                                }),
                                                jsx('input', {
                                                    type: 'text',
                                                    value: description,
                                                    onChange: e => setDescription(e.target.value),
                                                    placeholder: 'Describe how this piece plays...',
                                                    maxLength: 120,
                                                    className: 'w-full px-3 py-1.5 rounded-lg bg-[#0e0e12] border border-white/10 text-xs text-zinc-300 focus:outline-none focus:border-[#BB001E]'
                                                })
                                            ]
                                        }),

                                        // Artwork Color Design Toggle (White vs Black Piece)
                                        jsxs('div', {
                                            className: 'flex items-center justify-between gap-2 bg-[#0e0e12] p-1.5 rounded-lg border border-white/10',
                                            children: [
                                                jsxs('div', {
                                                    className: 'flex items-center gap-1',
                                                    children: [
                                                        jsx('button', {
                                                            onClick: () => switchPieceColorTab('w'),
                                                            className: `px-2.5 py-1 rounded-md text-[11px] font-bold transition-colors cursor-pointer ${activeColorTab === 'w' ? 'bg-zinc-100 text-zinc-950 shadow' : 'text-zinc-400 hover:text-white'}`,
                                                            children: '♔ White Design'
                                                        }),
                                                        jsx('button', {
                                                            onClick: () => switchPieceColorTab('b'),
                                                            className: `px-2.5 py-1 rounded-md text-[11px] font-bold transition-colors cursor-pointer ${activeColorTab === 'b' ? 'bg-zinc-900 text-white border border-white/30 shadow' : 'text-zinc-400 hover:text-white'}`,
                                                            children: '♚ Black Design'
                                                        })
                                                    ]
                                                }),
                                                jsx('button', {
                                                    onClick: copyArtToOtherColor,
                                                    title: 'Copy current design to the other team color',
                                                    className: 'px-2 py-1 rounded-md bg-white/5 hover:bg-white/15 text-[10px] font-bold text-zinc-300 cursor-pointer transition-colors whitespace-nowrap',
                                                    children: `Copy → ${activeColorTab === 'w' ? 'Black' : 'White'}`
                                                })
                                            ]
                                        }),

                                        // Artwork Selector Tabs
                                        jsxs('div', {
                                            className: 'flex items-center justify-between border-b border-white/10 pb-2',
                                            children: [
                                                jsx('span', {
                                                    className: 'text-[11px] font-bold uppercase tracking-wider text-zinc-400',
                                                    children: `${activeColorTab === 'w' ? 'White' : 'Black'} Artwork`
                                                }),
                                                jsxs('div', {
                                                    className: 'flex items-center gap-1',
                                                    children: [
                                                        jsx('button', {
                                                            onClick: () => setActiveVisualTab('draw'),
                                                            className: `px-2.5 py-1 rounded-md text-[11px] font-bold transition-colors cursor-pointer ${activeVisualTab === 'draw' ? 'bg-[#BB001E] text-white' : 'bg-white/5 text-zinc-400 hover:text-white'}`,
                                                            children: '✏️ Draw Freehand'
                                                        }),
                                                        jsx('button', {
                                                            onClick: () => setActiveVisualTab('upload'),
                                                            className: `px-2.5 py-1 rounded-md text-[11px] font-bold transition-colors cursor-pointer ${activeVisualTab === 'upload' ? 'bg-[#BB001E] text-white' : 'bg-white/5 text-zinc-400 hover:text-white'}`,
                                                            children: '📁 Upload Image'
                                                        })
                                                    ]
                                                })
                                            ]
                                        }),

                                        // Canvas Box
                                        jsxs('div', {
                                            className: 'flex flex-col items-center justify-center p-3 rounded-xl bg-[#0a0a0e] border border-white/10 relative',
                                            children: [
                                                jsx('canvas', {
                                                    ref: canvasRef,
                                                    width: 160,
                                                    height: 160,
                                                    onMouseDown: startDrawing,
                                                    onMouseMove: drawMove,
                                                    onMouseUp: stopDrawing,
                                                    onMouseLeave: stopDrawing,
                                                    onTouchStart: startDrawing,
                                                    onTouchMove: drawMove,
                                                    onTouchEnd: stopDrawing,
                                                    className: 'w-40 h-40 rounded-xl bg-[#16161e] border-2 border-dashed border-white/20 touch-none cursor-crosshair shadow-inner'
                                                }),
                                                jsx('span', {
                                                    className: 'text-[10px] text-zinc-500 mt-1',
                                                    children: `Editing ${activeColorTab === 'w' ? 'White' : 'Black'} side • 160x160 Transparent Canvas`
                                                })
                                            ]
                                        }),

                                        // Drawing Toolbar (Expanded Palette + Custom Color Picker + Brush Sizes + Clear)
                                        activeVisualTab === 'draw' ? jsxs('div', {
                                            className: 'space-y-2',
                                            children: [
                                                jsxs('div', {
                                                    className: 'space-y-1.5',
                                                    children: [
                                                        jsxs('div', {
                                                            className: 'flex items-center justify-between',
                                                            children: [
                                                                jsx('span', {
                                                                    className: 'text-[10px] text-zinc-400 font-bold',
                                                                    children: 'Colors:'
                                                                }),
                                                                jsxs('div', {
                                                                    className: 'flex items-center gap-1.5',
                                                                    children: [
                                                                        jsxs('label', {
                                                                            className: 'flex items-center gap-1 px-2 py-0.5 rounded bg-white/5 hover:bg-white/10 border border-white/10 text-[10px] font-bold text-zinc-300 cursor-pointer',
                                                                            title: 'Pick any custom color',
                                                                            children: [
                                                                                jsx('span', { children: 'Custom:' }),
                                                                                jsx('input', {
                                                                                    type: 'color',
                                                                                    value: drawColor,
                                                                                    onChange: e => { setDrawColor(e.target.value); setIsEraser(false); },
                                                                                    className: 'w-4 h-4 p-0 border-0 bg-transparent cursor-pointer'
                                                                                })
                                                                            ]
                                                                        }),
                                                                        jsx('button', {
                                                                            onClick: () => setIsEraser(!isEraser),
                                                                            className: `px-2 py-0.5 rounded text-[10px] font-bold border cursor-pointer ${isEraser ? 'bg-rose-600 text-white border-white' : 'bg-white/5 text-zinc-400 border-white/10'}`,
                                                                            children: 'Eraser'
                                                                        })
                                                                    ]
                                                                })
                                                            ]
                                                        }),
                                                        jsx('div', {
                                                            className: 'flex flex-wrap items-center gap-1.5 pt-0.5',
                                                            children: ['#ffffff', '#e4e4e7', '#a1a1aa', '#3f3f46', '#18181b', '#ef4444', '#f97316', '#f59e0b', '#facc15', '#84cc16', '#10b981', '#14b8a6', '#06b6d4', '#00f0ff', '#3b82f6', '#6366f1', '#a855f7', '#d946ef', '#ec4899', '#92400e'].map(c => jsx('button', {
                                                                onClick: () => { setDrawColor(c); setIsEraser(false); },
                                                                style: { backgroundColor: c },
                                                                title: c,
                                                                className: `w-5 h-5 rounded-md border-2 transition-transform cursor-pointer ${drawColor.toLowerCase() === c.toLowerCase() && !isEraser ? 'scale-125 border-white shadow-md ring-1 ring-white/50' : 'border-black/50 hover:scale-110'}`
                                                            }, c))
                                                        })
                                                    ]
                                                }),
                                                jsxs('div', {
                                                    className: 'flex items-center justify-between pt-1',
                                                    children: [
                                                        jsxs('div', {
                                                            className: 'flex items-center gap-1',
                                                            children: [
                                                                jsx('span', { className: 'text-[10px] text-zinc-400 font-bold mr-1', children: 'Size:' }),
                                                                [{ label: 'Fine', px: 2 }, { label: 'Med', px: 4 }, { label: 'Bold', px: 8 }].map(s => jsx('button', {
                                                                    onClick: () => setBrushSize(s.px),
                                                                    className: `px-2 py-0.5 rounded text-[10px] font-bold cursor-pointer ${brushSize === s.px ? 'bg-[#BB001E] text-white' : 'bg-white/5 text-zinc-400'}`,
                                                                    children: s.label
                                                                }, s.label))
                                                            ]
                                                        }),
                                                        jsx('button', {
                                                            onClick: clearCanvas,
                                                            className: 'px-2 py-0.5 rounded bg-zinc-800 hover:bg-rose-900 text-zinc-300 text-[10px] font-bold cursor-pointer transition-colors',
                                                            children: 'Clear Canvas'
                                                        })
                                                    ]
                                                })
                                            ]
                                        }) : jsxs('div', {
                                            className: 'space-y-2 p-2 rounded-lg bg-[#0e0e12] border border-white/5 text-center',
                                            children: [
                                                jsx('input', {
                                                    type: 'file',
                                                    accept: 'image/png,image/jpeg,image/webp,image/svg+xml',
                                                    onChange: handleFileUpload,
                                                    className: 'text-xs text-zinc-400 file:mr-2 file:py-1 file:px-2.5 file:rounded-md file:border-0 file:text-[11px] file:font-bold file:bg-[#BB001E] file:text-white cursor-pointer'
                                                }),
                                                jsx('p', {
                                                    className: 'text-[10px] text-zinc-500',
                                                    children: 'Supports PNG, SVG, WEBP & JPG (auto-scaled with crisp alpha)'
                                                })
                                            ]
                                        }),

                                        // Quick Presets
                                        jsxs('div', {
                                            className: 'pt-2 border-t border-white/5 space-y-1.5',
                                            children: [
                                                jsx('span', {
                                                    className: 'text-[10px] uppercase font-bold tracking-wider text-zinc-500 block',
                                                    children: 'Load Starter Archetypes:'
                                                }),
                                                jsx('div', {
                                                    className: 'grid grid-cols-2 gap-1.5',
                                                    children: STARTER_PIECE_TEMPLATES.map(tpl => jsx('button', {
                                                        onClick: () => applyStarterTemplate(tpl),
                                                        className: 'px-2 py-1 rounded bg-[#0e0e12] hover:bg-[#1a1a24] border border-white/5 text-[10px] font-bold text-zinc-300 text-left truncate cursor-pointer transition-colors',
                                                        children: tpl.name
                                                    }, tpl.name))
                                                })
                                            ]
                                        })
                                    ]
                                }),

                                // Right Column: Interactive Chessboard Move Selector & Physics
                                jsxs('div', {
                                    className: 'space-y-3.5 bg-[#17171f] p-3.5 rounded-xl border border-white/5 flex flex-col justify-between',
                                    children: [
                                        jsxs('div', {
                                            className: 'space-y-2',
                                            children: [
                                                jsxs('div', {
                                                    className: 'flex items-center justify-between',
                                                    children: [
                                                        jsx('span', {
                                                            className: 'text-[11px] font-bold uppercase tracking-wider text-zinc-400',
                                                            children: 'Move Selector (Click Dots)'
                                                        }),
                                                        jsxs('span', {
                                                            className: 'text-[10px] font-mono px-2 py-0.5 rounded bg-cyan-500/20 text-cyan-300 font-bold border border-cyan-500/30',
                                                            children: [offsets.length, ' squares enabled']
                                                        })
                                                    ]
                                                }),
                                                jsx('p', {
                                                    className: 'text-[11px] text-zinc-400',
                                                    children: 'Place dots on the 9x9 chessboard grid to program relative dx/dy moves:'
                                                })
                                            ]
                                        }),

                                        // 9x9 Chessboard Grid
                                        jsx('div', {
                                            className: 'flex items-center justify-center p-2 rounded-xl bg-[#0a0a0e] border border-white/10',
                                            children: jsx('div', {
                                                className: 'grid grid-cols-9 gap-1 select-none',
                                                children: Array.from({ length: 9 }).flatMap((_, rIdx) => {
                                                    const dr = rIdx - 4; // -4 to +4
                                                    return Array.from({ length: 9 }).map((_, cIdx) => {
                                                        const dc = cIdx - 4; // -4 to +4
                                                        const isCenter = dr === 0 && dc === 0;
                                                        const isMoveActive = offsets.some(([r, c]) => r === dr && c === dc);
                                                        const isDarkSq = (rIdx + cIdx) % 2 === 1;

                                                        if (isCenter) {
                                                            return jsx('div', {
                                                                className: 'w-7 h-7 sm:w-8 sm:h-8 rounded flex items-center justify-center bg-gradient-to-tr from-amber-500 to-yellow-400 text-black font-black text-xs shadow-md ring-2 ring-yellow-200',
                                                                title: 'Current Piece (Origin)',
                                                                children: '♟'
                                                            }, 'center');
                                                        }

                                                        return jsx('button', {
                                                            onClick: () => toggleOffset(dr, dc),
                                                            title: `Move offset: ${dr > 0 ? '+' : ''}${dr}, ${dc > 0 ? '+' : ''}${dc}`,
                                                            className: `w-7 h-7 sm:w-8 sm:h-8 rounded flex items-center justify-center text-[10px] font-mono font-bold transition-all cursor-pointer ${
                                                                isMoveActive
                                                                    ? 'bg-cyan-500 text-zinc-950 ring-2 ring-cyan-300 shadow-[0_0_12px_rgba(6,182,212,0.85)] scale-105'
                                                                    : isDarkSq
                                                                        ? 'bg-[#1e1e28] hover:bg-[#2b2b3b] text-zinc-600 border border-white/5'
                                                                        : 'bg-[#272734] hover:bg-[#343446] text-zinc-500 border border-white/5'
                                                            }`,
                                                            children: isMoveActive ? '●' : '·'
                                                        }, `${dr}_${dc}`);
                                                    });
                                                })
                                            })
                                        }),

                                        // Move Pattern Quick Presets
                                        jsxs('div', {
                                            className: 'flex flex-wrap items-center gap-1.5',
                                            children: [
                                                jsx('span', { className: 'text-[10px] text-zinc-500 font-bold uppercase tracking-wider mr-1', children: 'Patterns:' }),
                                                [{ id: 'knight', label: 'Knight Leaps' }, { id: 'rook', label: 'Rook Cross' }, { id: 'bishop', label: 'Bishop X' }, { id: 'queen', label: 'Queen Star' }, { id: 'clear', label: 'Clear' }].map(p => jsx('button', {
                                                    onClick: () => setPresetMovement(p.id),
                                                    className: 'px-2 py-1 rounded bg-[#0e0e12] hover:bg-[#1a1a24] border border-white/10 text-[10px] font-bold text-zinc-300 transition-colors cursor-pointer',
                                                    children: p.label
                                                }, p.id))
                                            ]
                                        }),

                                        // Jumping Physics Selector Toggle
                                        jsxs('div', {
                                            className: 'p-3 rounded-xl bg-[#0e0e12] border border-white/10 space-y-2',
                                            children: [
                                                jsxs('div', {
                                                    className: 'flex items-center justify-between',
                                                    children: [
                                                        jsx('span', {
                                                            className: 'text-xs font-bold text-white',
                                                            children: 'Can Jump Over Intervening Pieces?'
                                                        }),
                                                        jsx('button', {
                                                            onClick: () => setCanJump(!canJump),
                                                            className: `px-3 py-1 rounded-full text-xs font-black tracking-wide transition-all cursor-pointer ${
                                                                canJump
                                                                    ? 'bg-emerald-500 text-zinc-950 shadow-[0_0_12px_rgba(16,185,129,0.5)]'
                                                                    : 'bg-zinc-800 text-zinc-400'
                                                            }`,
                                                            children: canJump ? 'YES (Leaper)' : 'NO (Slider)'
                                                        })
                                                    ]
                                                }),
                                                jsx('p', {
                                                    className: 'text-[10px] text-zinc-400 leading-snug',
                                                    children: canJump
                                                        ? 'Leaper: Leaps directly to destination squares regardless of intermediate obstacles (like a Knight).'
                                                        : 'Slider: Line of sight must remain completely unobstructed by other pieces along its ray (like a Rook/Bishop).'
                                                })
                                            ]
                                        }),

                                        // Action Buttons
                                        jsxs('div', {
                                            className: 'grid grid-cols-2 gap-2 pt-1',
                                            children: [
                                                jsx('button', {
                                                    onClick: handleSaveLocal,
                                                    className: 'py-2.5 rounded-xl bg-gradient-to-r from-emerald-600 to-teal-600 hover:brightness-110 text-white font-black text-xs uppercase tracking-wider shadow-lg flex items-center justify-center gap-1.5 cursor-pointer transition-all',
                                                    children: '💾 Save to Studio'
                                                }),
                                                jsx('button', {
                                                    disabled: isPublishing,
                                                    onClick: handlePublishToWorkshop,
                                                    className: 'py-2.5 rounded-xl bg-gradient-to-r from-[#BB001E] via-rose-600 to-fuchsia-600 hover:brightness-110 text-white font-black text-xs uppercase tracking-wider shadow-lg flex items-center justify-center gap-1.5 cursor-pointer transition-all disabled:opacity-50',
                                                    children: isPublishing ? 'Uploading...' : '🌐 Publish to Workshop'
                                                })
                                            ]
                                        })
                                    ]
                                })
                            ]
                        })
                    ]
                })
            ]
        });
    };
}

// -------------------------------------------------------------
// Community Chess Workshop Gallery View
// -------------------------------------------------------------
export function createWorkshopGalleryComponent({ React, jsx, jsxs, Icons, onPlayCustomMatch, onImportPieceToStudio, onImportMatchToStudio, onOpenStudioWithMatch, onOpenPieceBuilder }) {
    const { useState, useEffect, useRef } = React;

    return function WorkshopGallery(props) {
        const [items, setItems] = useState({ pieces: [], matches: [] });
        const [loading, setLoading] = useState(true);
        const [loadError, setLoadError] = useState(null);
        const [activeTab, setActiveTab] = useState('all'); // 'all' | 'pieces' | 'matches'
        const [searchQuery, setSearchQuery] = useState('');
        const [actionToast, setActionToast] = useState(null);
        const [confirmDeleteId, setConfirmDeleteId] = useState(null);
        const mountedRef = useRef(true);
        const toastTimerRef = useRef(null);

        const showToast = (msg) => {
            if (!mountedRef.current) return;
            setActionToast(msg);
            if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
            toastTimerRef.current = setTimeout(() => {
                if (mountedRef.current) setActionToast(null);
            }, 3000);
        };

        const fetchWorkshop = async () => {
            if (!mountedRef.current) return;
            setLoading(true);
            setLoadError(null);
            try {
                const res = await fetch('/api/chess/workshop');
                if (!res.ok) throw new Error(`HTTP ${res.status}`);
                const data = await res.json();
                if (!mountedRef.current) return;
                if (data && data.ok) {
                    const safePieces = (Array.isArray(data.pieces) ? data.pieces : [])
                        .filter(p => p && typeof p === 'object' && p.id && p.name)
                        .map(p => ({ ...p, id: String(p.id), name: String(p.name), offsets: normalizeOffsets(p.offsets) }));
                    const safeMatches = (Array.isArray(data.matches) ? data.matches : [])
                        .filter(m => m && typeof m === 'object' && m.id && m.name)
                        .map(m => ({ ...m, id: String(m.id), name: String(m.name) }));
                    setItems({ pieces: safePieces, matches: safeMatches });
                } else {
                    setLoadError(data?.error || 'Could not load Workshop items.');
                }
            } catch (err) {
                console.warn('[Workshop] Fetch warning:', err?.message || err);
                if (mountedRef.current) {
                    setLoadError('Unable to reach the Workshop service right now.');
                }
            } finally {
                if (mountedRef.current) setLoading(false);
            }
        };

        useEffect(() => {
            mountedRef.current = true;
            fetchWorkshop();
            return () => {
                mountedRef.current = false;
                if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
            };
        }, []);

        const handleDeleteItem = async (item) => {
            try {
                const res = await fetch(`/api/chess/workshop/${encodeURIComponent(item.id)}`, { method: 'DELETE' });
                const data = await res.json();
                if (data && data.ok) {
                    setConfirmDeleteId(null);
                    showToast('Item deleted successfully');
                    fetchWorkshop();
                } else {
                    showToast(data?.error || 'Failed to delete');
                }
            } catch (err) {
                showToast('Delete error: ' + (err?.message || 'Unknown error'));
            }
        };

        const q = searchQuery.toLowerCase().trim();
        const filteredPieces = (Array.isArray(items.pieces) ? items.pieces : []).filter(p => !q || String(p.name || '').toLowerCase().includes(q) || String(p.description || '').toLowerCase().includes(q) || String(p.authorName || '').toLowerCase().includes(q));
        const filteredMatches = (Array.isArray(items.matches) ? items.matches : []).filter(m => !q || String(m.name || '').toLowerCase().includes(q) || String(m.description || '').toLowerCase().includes(q) || String(m.authorName || '').toLowerCase().includes(q));

        return jsxs('div', {
            className: 'space-y-4 p-4 max-w-5xl mx-auto',
            children: [
                // Banner & Creator CTA
                jsxs('div', {
                    className: 'p-4 sm:p-5 rounded-2xl bg-gradient-to-r from-[#1b1424] via-[#121217] to-[#1f0e13] border border-[#BB001E]/40 flex flex-col sm:flex-row sm:items-center justify-between gap-3 shadow-xl',
                    children: [
                        jsxs('div', {
                            className: 'space-y-1',
                            children: [
                                jsxs('div', {
                                    className: 'flex items-center gap-2',
                                    children: [
                                        jsx('span', { className: 'text-lg', children: '🏛️' }),
                                        jsx('h2', { className: 'text-base sm:text-lg font-black text-white', children: 'BSMS Community Chess Workshop' }),
                                        jsx('span', { className: 'px-2 py-0.5 rounded-full bg-[#BB001E]/20 text-[#BB001E] font-mono text-[10px] font-black border border-[#BB001E]/40', children: 'COMMUNITY' })
                                    ]
                                }),
                                jsx('p', { className: 'text-xs text-zinc-400', children: 'Browse, import, and test user-created custom pieces, customized board setups, and wild variant matches.' })
                            ]
                        }),
                        jsxs('div', {
                            className: 'flex items-center gap-2 shrink-0',
                            children: [
                                jsx('button', {
                                    onClick: onOpenPieceBuilder,
                                    className: 'px-3.5 py-2 rounded-xl bg-gradient-to-r from-[#BB001E] to-rose-600 hover:brightness-110 text-white font-black text-xs shadow-md transition-all cursor-pointer flex items-center gap-1.5',
                                    children: '✨ Craft New Piece'
                                }),
                                jsx('button', {
                                    onClick: () => fetchWorkshop(),
                                    className: 'p-2 rounded-xl bg-white/5 hover:bg-white/15 text-zinc-300 hover:text-white transition-colors cursor-pointer',
                                    title: 'Refresh Workshop',
                                    children: '🔄'
                                })
                            ]
                        })
                    ]
                }),

                // Toast Feedback
                actionToast && jsx('div', {
                    className: 'p-2.5 rounded-xl bg-emerald-600/20 border border-emerald-500/50 text-emerald-200 text-xs font-bold text-center animate-in fade-in',
                    children: actionToast
                }),

                // Filter & Search Bar
                jsxs('div', {
                    className: 'flex flex-col sm:flex-row sm:items-center justify-between gap-3 bg-[#121217] p-3 rounded-xl border border-white/10',
                    children: [
                        // Tabs
                        jsx('div', {
                            className: 'flex items-center gap-1',
                            children: [
                                { id: 'all', label: `All (${filteredPieces.length + filteredMatches.length})` },
                                { id: 'pieces', label: `Custom Pieces (${filteredPieces.length})` },
                                { id: 'matches', label: `Custom Matches (${filteredMatches.length})` }
                            ].map(t => jsx('button', {
                                onClick: () => setActiveTab(t.id),
                                className: `px-3 py-1.5 rounded-lg text-xs font-bold transition-all cursor-pointer ${activeTab === t.id ? 'bg-[#BB001E] text-white shadow-md' : 'text-zinc-400 hover:text-white hover:bg-white/5'}`,
                                children: t.label
                            }, t.id))
                        }),
                        // Search
                        jsx('div', {
                            className: 'relative min-w-[240px]',
                            children: jsx('input', {
                                type: 'text',
                                value: searchQuery,
                                onChange: e => setSearchQuery(e.target.value),
                                placeholder: 'Search pieces or matches...',
                                className: 'w-full px-3 py-1.5 rounded-lg bg-[#0a0a0d] border border-white/10 text-xs text-white focus:outline-none focus:border-[#BB001E]'
                            })
                        })
                    ]
                }),

                // Error Banner
                !loading && loadError && jsxs('div', {
                    className: 'p-4 rounded-xl bg-rose-950/40 border border-rose-500/40 text-rose-200 text-xs flex items-center justify-between gap-3',
                    children: [
                        jsx('span', { children: loadError }),
                        jsx('button', {
                            onClick: () => fetchWorkshop(),
                            className: 'px-3 py-1 rounded-lg bg-rose-600 hover:bg-rose-500 text-white font-bold cursor-pointer shrink-0',
                            children: 'Retry'
                        })
                    ]
                }),

                // Loading State
                loading && jsx('div', {
                    className: 'p-12 text-center text-xs text-zinc-400',
                    children: 'Loading Community Workshop gallery...'
                }),

                // Content Grid
                !loading && jsxs('div', {
                    className: 'space-y-6',
                    children: [
                        // 1. Custom Pieces Section
                        (activeTab === 'all' || activeTab === 'pieces') && jsxs('div', {
                            className: 'space-y-3',
                            children: [
                                jsxs('div', {
                                    className: 'flex items-center justify-between',
                                    children: [
                                        jsxs('span', {
                                            className: 'text-xs font-bold uppercase tracking-wider text-zinc-400 flex items-center gap-1.5',
                                            children: ['♟️ Custom Pieces (', filteredPieces.length, ')']
                                        }),
                                        jsx('span', { className: 'text-[10px] text-zinc-500', children: 'Click "Add to Studio" to paint onto your custom boards' })
                                    ]
                                }),
                                filteredPieces.length === 0 ? jsx('div', {
                                    className: 'p-6 rounded-xl bg-[#0e0e12] border border-white/5 text-center text-xs text-zinc-500',
                                    children: 'No custom pieces match your search.'
                                }) : jsx('div', {
                                    className: 'grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3.5',
                                    children: filteredPieces.map(piece => {
                                        const pieceIdStr = String(piece.id || '');
                                        const pieceOffsets = normalizeOffsets(piece.offsets);
                                        return jsxs('div', {
                                            className: 'p-3.5 rounded-2xl bg-[#14141a] border border-white/10 hover:border-[#BB001E]/60 transition-all shadow-lg flex flex-col justify-between space-y-3 group',
                                            children: [
                                                // Top info
                                                jsxs('div', {
                                                    className: 'space-y-2',
                                                    children: [
                                                        jsxs('div', {
                                                            className: 'flex items-center gap-3',
                                                            children: [
                                                                jsxs('div', {
                                                                    className: 'flex items-center gap-1.5 shrink-0',
                                                                    children: [
                                                                        jsx('div', {
                                                                            className: 'w-12 h-12 rounded-xl bg-[#0a0a0e] border border-white/15 p-1 flex items-center justify-center shrink-0 shadow-md group-hover:border-[#BB001E]/80 transition-colors',
                                                                            title: 'White Piece Artwork',
                                                                            children: (piece.imageWhite || piece.image) ? jsx('img', {
                                                                                src: piece.imageWhite || piece.image,
                                                                                alt: piece.name || 'Custom Piece',
                                                                                referrerPolicy: 'no-referrer',
                                                                                onError: e => { e.currentTarget.style.display = 'none'; },
                                                                                className: 'w-full h-full object-contain filter drop-shadow-[0_2px_4px_rgba(0,0,0,0.6)]'
                                                                            }) : jsx('span', { className: 'text-lg', children: '♟️' })
                                                                        }),
                                                                        piece.imageBlack && piece.imageBlack !== (piece.imageWhite || piece.image) && jsx('div', {
                                                                            className: 'w-10 h-10 rounded-xl bg-[#0a0a0e] border border-white/15 p-1 flex items-center justify-center shrink-0 shadow-md',
                                                                            title: 'Black Piece Artwork',
                                                                            children: jsx('img', {
                                                                                src: piece.imageBlack,
                                                                                alt: `${piece.name || 'Custom Piece'} (Black)`,
                                                                                referrerPolicy: 'no-referrer',
                                                                                onError: e => { e.currentTarget.style.display = 'none'; },
                                                                                className: 'w-full h-full object-contain filter drop-shadow-[0_2px_4px_rgba(0,0,0,0.6)]'
                                                                            })
                                                                        })
                                                                    ]
                                                                }),
                                                                jsxs('div', {
                                                                    className: 'min-w-0 flex-1',
                                                                    children: [
                                                                        jsx('h3', { className: 'text-sm font-black text-white truncate', children: piece.name || 'Custom Piece' }),
                                                                        jsxs('div', {
                                                                            className: 'text-[10px] text-zinc-400 font-mono mt-0.5 truncate',
                                                                            children: ['by ', piece.authorName || 'Member', ' • ', piece.authorElo || 1000, ' ELO']
                                                                        })
                                                                    ]
                                                                })
                                                            ]
                                                        }),
                                                        jsx('p', {
                                                            className: 'text-[11px] text-zinc-300 line-clamp-2 leading-relaxed',
                                                            children: piece.description || 'Custom crafted piece.'
                                                        })
                                                    ]
                                                }),

                                                // Mini 5x5 Move Dot Diagram + Badges
                                                jsxs('div', {
                                                    className: 'flex items-center justify-between p-2 rounded-xl bg-[#0c0c10] border border-white/5',
                                                    children: [
                                                        // Mini 5x5 dot diagram
                                                        jsx('div', {
                                                            className: 'grid grid-cols-5 gap-0.5 select-none shrink-0',
                                                            title: 'Move Dot Diagram (Center = Piece Origin)',
                                                            children: [-2, -1, 0, 1, 2].flatMap(dr => [-2, -1, 0, 1, 2].map(dc => {
                                                                const isOrigin = dr === 0 && dc === 0;
                                                                const isDot = pieceOffsets.some(([r, c]) => r === dr && c === dc);
                                                                return jsx('div', {
                                                                    className: `w-2.5 h-2.5 rounded-xs flex items-center justify-center ${
                                                                        isOrigin
                                                                            ? 'bg-amber-400 text-[6px] font-black'
                                                                            : isDot
                                                                                ? 'bg-cyan-400 shadow-[0_0_6px_#22d3ee]'
                                                                                : (dr + dc) % 2 === 0 ? 'bg-zinc-800' : 'bg-zinc-900'
                                                                    }`
                                                                }, `${dr}_${dc}`);
                                                            }))
                                                        }),
                                                        // Metadata badge
                                                        jsx('div', {
                                                            className: 'text-right font-mono',
                                                            children: jsx('span', {
                                                                className: `px-2 py-0.5 rounded text-[9px] font-black uppercase tracking-wider inline-block ${piece.canJump ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/40' : 'bg-zinc-800 text-zinc-400'}`,
                                                                children: piece.canJump ? 'Leaper' : 'Slider'
                                                            })
                                                        })
                                                    ]
                                                }),

                                                // Action Buttons
                                                jsxs('div', {
                                                    className: 'flex items-center gap-1.5 pt-1 border-t border-white/5',
                                                    children: [
                                                        jsx('button', {
                                                            onClick: () => {
                                                                saveCustomPieceDef({ ...piece, offsets: pieceOffsets });
                                                                showToast(`Added ${piece.name} to Custom Studio brush palette!`);
                                                                if (onImportPieceToStudio) onImportPieceToStudio({ ...piece, offsets: pieceOffsets });
                                                            },
                                                            className: 'flex-1 py-1.5 px-2 rounded-lg bg-[#BB001E] hover:bg-[#d10022] text-white font-bold text-xs flex items-center justify-center gap-1 transition-colors cursor-pointer whitespace-nowrap',
                                                            children: '➕ Add to Studio'
                                                        }),
                                                        !pieceIdStr.startsWith('curated_') && (confirmDeleteId === pieceIdStr ? jsxs('div', {
                                                            className: 'flex items-center gap-1 shrink-0',
                                                            children: [
                                                                jsx('button', {
                                                                    onClick: () => handleDeleteItem(piece),
                                                                    className: 'px-2 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-500 text-white text-[10px] font-black cursor-pointer whitespace-nowrap',
                                                                    children: 'Confirm'
                                                                }),
                                                                jsx('button', {
                                                                    onClick: () => setConfirmDeleteId(null),
                                                                    className: 'px-2 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-300 text-[10px] font-bold cursor-pointer whitespace-nowrap',
                                                                    children: 'Cancel'
                                                                })
                                                            ]
                                                        }) : jsx('button', {
                                                            onClick: () => setConfirmDeleteId(pieceIdStr),
                                                            className: 'p-1.5 rounded-lg bg-zinc-800 hover:bg-rose-900 text-zinc-400 hover:text-white transition-colors cursor-pointer',
                                                            title: 'Delete from Workshop',
                                                            children: '🗑'
                                                        }))
                                                    ]
                                                })
                                            ]
                                        }, pieceIdStr || piece.name);
                                    })
                                })
                            ]
                        }),

                        // 2. Custom Matches Section
                        (activeTab === 'all' || activeTab === 'matches') && jsxs('div', {
                            className: 'space-y-3 pt-2',
                            children: [
                                jsxs('div', {
                                    className: 'flex items-center justify-between',
                                    children: [
                                        jsxs('span', {
                                            className: 'text-xs font-bold uppercase tracking-wider text-zinc-400 flex items-center gap-1.5',
                                            children: ['⚔️ Custom Matches & Armies (', filteredMatches.length, ')']
                                        }),
                                        jsx('span', { className: 'text-[10px] text-zinc-500', children: 'Instant Play vs Bots or Online' })
                                    ]
                                }),
                                filteredMatches.length === 0 ? jsx('div', {
                                    className: 'p-6 rounded-xl bg-[#0e0e12] border border-white/5 text-center text-xs text-zinc-500',
                                    children: 'No custom matches match your search.'
                                }) : jsx('div', {
                                    className: 'grid grid-cols-1 sm:grid-cols-2 gap-3.5',
                                    children: filteredMatches.map(match => {
                                        const matchIdStr = String(match.id || '');
                                        return jsxs('div', {
                                            className: 'p-4 rounded-2xl bg-[#14141a] border border-white/10 hover:border-emerald-500/50 transition-all shadow-lg flex flex-col justify-between space-y-3 group',
                                            children: [
                                                jsxs('div', {
                                                    className: 'space-y-2',
                                                    children: [
                                                        jsxs('div', {
                                                            className: 'flex items-center justify-between gap-2',
                                                            children: [
                                                                jsx('h3', { className: 'text-sm font-black text-white truncate', children: match.name || 'Custom Match' }),
                                                                jsx('span', {
                                                                    className: 'px-2 py-0.5 rounded bg-emerald-500/20 text-emerald-300 font-mono text-[10px] font-black shrink-0 border border-emerald-500/30',
                                                                    children: `${match.baseMinutes || 5}m + ${match.incrementSeconds || 0}s`
                                                                })
                                                            ]
                                                        }),
                                                        jsx('p', {
                                                            className: 'text-xs text-zinc-300 line-clamp-2 leading-relaxed',
                                                            children: match.description || 'Custom board preset created in BSMS Studio.'
                                                        }),
                                                        // Rule chips
                                                        jsxs('div', {
                                                            className: 'flex flex-wrap gap-1 pt-1',
                                                            children: [
                                                                match.allowRoyalCleave && jsx('span', { className: 'px-1.5 py-0.2 rounded bg-amber-500/20 text-amber-300 text-[9px] font-bold', children: 'Royal Cleave King' }),
                                                                match.acceleratingBlitz && jsx('span', { className: 'px-1.5 py-0.2 rounded bg-rose-500/20 text-rose-300 text-[9px] font-bold', children: 'Overdrive Drain' }),
                                                                match.alienMoveRule && jsx('span', { className: 'px-1.5 py-0.2 rounded bg-fuchsia-500/20 text-fuchsia-300 text-[9px] font-bold', children: `Alien: ${match.alienMoveRule}` })
                                                            ]
                                                        })
                                                    ]
                                                }),

                                                // Author & Actions
                                                jsxs('div', {
                                                    className: 'flex items-center justify-between pt-2 border-t border-white/5',
                                                    children: [
                                                        jsxs('div', {
                                                            className: 'text-[10px] font-mono text-zinc-400',
                                                            children: ['by ', match.authorName || 'Member']
                                                        }),
                                                        jsxs('div', {
                                                            className: 'flex items-center gap-1.5 flex-wrap justify-end',
                                                            children: [
                                                                jsx('button', {
                                                                    onClick: () => {
                                                                        if (onImportMatchToStudio) onImportMatchToStudio(match);
                                                                        showToast(`Saved "${match.name}" permanently to Custom Studio!`);
                                                                    },
                                                                    className: 'px-2.5 py-1.5 rounded-lg bg-[#BB001E] hover:bg-[#d10022] text-white font-bold text-xs transition-colors cursor-pointer whitespace-nowrap',
                                                                    children: '➕ Add to Studio'
                                                                }),
                                                                jsx('button', {
                                                                    onClick: () => {
                                                                        if (onPlayCustomMatch) onPlayCustomMatch(match);
                                                                    },
                                                                    className: 'px-2.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white font-black text-xs transition-colors cursor-pointer whitespace-nowrap',
                                                                    children: '⚔️ Play Match'
                                                                }),
                                                                jsx('button', {
                                                                    onClick: () => {
                                                                        if (onOpenStudioWithMatch) onOpenStudioWithMatch(match);
                                                                    },
                                                                    className: 'px-2.5 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-300 text-xs font-bold transition-colors cursor-pointer whitespace-nowrap',
                                                                    children: 'Edit'
                                                                }),
                                                                !matchIdStr.startsWith('match_curated_') && (confirmDeleteId === matchIdStr ? jsxs('div', {
                                                                    className: 'flex items-center gap-1 shrink-0',
                                                                    children: [
                                                                        jsx('button', {
                                                                            onClick: () => handleDeleteItem(match),
                                                                            className: 'px-2 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-500 text-white text-[10px] font-black cursor-pointer whitespace-nowrap',
                                                                            children: 'Confirm'
                                                                        }),
                                                                        jsx('button', {
                                                                            onClick: () => setConfirmDeleteId(null),
                                                                            className: 'px-2 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-300 text-[10px] font-bold cursor-pointer whitespace-nowrap',
                                                                            children: 'Cancel'
                                                                        })
                                                                    ]
                                                                }) : jsx('button', {
                                                                    onClick: () => setConfirmDeleteId(matchIdStr),
                                                                    className: 'p-1.5 rounded-lg bg-zinc-800 hover:bg-rose-900 text-zinc-400 hover:text-white transition-colors cursor-pointer',
                                                                    title: 'Delete from Workshop',
                                                                    children: '🗑'
                                                                }))
                                                            ]
                                                        })
                                                    ]
                                                })
                                            ]
                                        }, matchIdStr || match.name);
                                    })
                                })
                            ]
                        })
                    ]
                })
            ]
        });
    };
}
