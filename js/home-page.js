/*
 * BSMS Web
 * Copyright © 2026 Jellyfish Jelly
 * SPDX-License-Identifier: AGPL-3.0-only
 */

// Offline Handling
const offlineBanner = document.getElementById('offlineBanner');
window.addEventListener('offline', () => offlineBanner?.classList.add('show'));
window.addEventListener('online', () => offlineBanner?.classList.remove('show'));
if (!navigator.onLine) offlineBanner?.classList.add('show');

// Session Creation / Auth sync preserving active auth sessionId
const SESSION_KEY = 'bsms_auth_session';
let authSession = null;
let isGuest = true;

try {
    const authRaw = JSON.parse(localStorage.getItem(SESSION_KEY) || localStorage.getItem('bsms_session') || 'null');
    if (authRaw && authRaw.loggedIn && authRaw.sessionId) {
        if (localStorage.getItem('session_id') !== authRaw.sessionId) {
            localStorage.setItem('session_id', authRaw.sessionId);
        }
    }
} catch (e) {}

if (!localStorage.getItem('session_id')) {
    const id = (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function')
        ? crypto.randomUUID()
        : 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, function(c) {
            const r = Math.random() * 16 | 0, v = c === 'x' ? r : (r & 0x3 | 0x8);
            return v.toString(16);
        });
    localStorage.setItem('session_id', id);
}

function syncAuthSession() {
    const raw = localStorage.getItem(SESSION_KEY) || localStorage.getItem('bsms_session');
    if (raw) {
        try {
            const parsed = JSON.parse(raw);
            if (parsed && typeof parsed === 'object') {
                authSession = parsed;
                isGuest = !authSession.loggedIn;
                if (parsed.loggedIn && parsed.sessionId && localStorage.getItem('session_id') !== parsed.sessionId) {
                    localStorage.setItem('session_id', parsed.sessionId);
                }
            } else {
                localStorage.removeItem(SESSION_KEY);
                authSession = null;
                isGuest = true;
            }
        } catch (e) {
            localStorage.removeItem(SESSION_KEY);
            authSession = null;
            isGuest = true;
        }
    } else {
        authSession = null;
        isGuest = true;
    }
    renderUserIcon();
}

window.addEventListener('storage', (e) => {
    if (e.key === SESSION_KEY || e.key === 'bsms_session' || e.key === 'session_id') syncAuthSession();
});
window.addEventListener('bsms:auth-changed', syncAuthSession);

function safeHomeAvatarUrl(raw) {
    if (typeof raw !== 'string') return '';
    const trimmed = raw.trim();
    if (!trimmed) return '';
    if (/^\/(?!\/)/.test(trimmed)) return trimmed;
    try {
        const parsed = new URL(trimmed);
        if (parsed.protocol === 'https:' || parsed.protocol === 'http:') return trimmed;
    } catch {}
    return '';
}

function renderUserIcon() {
    const btn = document.getElementById('globalUserBtn');
    if (!btn) return;
    if (isGuest || !authSession) {
        btn.innerHTML = `
          <svg viewBox="0 0 24 24">
            <path d="M12 12c2.21 0 4-1.79 4-4s-1.79-4-4-4-4 1.79-4 4 1.79 4 4 4zm0 2c-2.67 0-8 1.34-8 4v2h16v-2c0-2.66-5.33-4-8-4z"/>
          </svg>
        `;
    } else {
        btn.replaceChildren();
        const fallbackLetter = (authSession.displayName || authSession.username || "?").charAt(0).toUpperCase();
        const pfpUrl = safeHomeAvatarUrl(authSession.pfp || authSession.avatar || '');
        if (pfpUrl) {
            const img = document.createElement('img');
            img.src = pfpUrl;
            img.alt = 'Avatar';
            img.referrerPolicy = 'no-referrer';
            img.onerror = function() {
                this.onerror = null;
                this.remove();
                btn.textContent = fallbackLetter;
            };
            btn.appendChild(img);
        } else {
            btn.textContent = fallbackLetter;
        }
    }
}

function handleUserIconClick() {
    if (isGuest) {
        window.location.href = '/accounts#login';
    } else {
        document.getElementById('accPopupName').textContent = authSession.displayName || authSession.username;
        document.getElementById('accPopupUser').textContent = authSession.username;
        const ava = document.getElementById('accPopupAvatar');
        ava.replaceChildren();
        const fallbackLetter = (authSession.displayName || authSession.username || '?').charAt(0).toUpperCase();
        const pfpUrl = safeHomeAvatarUrl(authSession.pfp || authSession.avatar || '');
        if (pfpUrl) {
            const img = document.createElement('img');
            img.src = pfpUrl;
            img.alt = 'Avatar';
            img.referrerPolicy = 'no-referrer';
            img.style.cssText = 'width:100%;height:100%;object-fit:cover;';
            img.onerror = function() {
                this.onerror = null;
                this.remove();
                ava.textContent = fallbackLetter;
            };
            ava.appendChild(img);
        } else {
            ava.textContent = fallbackLetter;
        }
        openPopup('accountPopup');
    }
}

function openPopup(id) { document.getElementById(id).classList.add('show'); }
function closePopup(id) { document.getElementById(id).classList.remove('show'); }

function scrollToSection(id) {
    const el = document.getElementById(id);
    if (el) {
        el.scrollIntoView({ behavior: 'smooth' });
    }
}

if (window.location.hash) {
    const target = window.location.hash.replace(/^#/, '');
    try {
        history.replaceState(null, '', window.location.pathname + window.location.search);
    } catch(e) {}
    setTimeout(() => scrollToSection(target), 200);
}

syncAuthSession();

// Dynamic Mouse Tracking for Pure CSS Parallax / 3D (rAF throttled)
if (window.matchMedia("(prefers-reduced-motion: no-preference)").matches) {
    let mouseRaf = 0;
    let lastMouseX = 0;
    let lastMouseY = 0;
    document.addEventListener('mousemove', (e) => {
        lastMouseX = (e.clientX / window.innerWidth - 0.5) * 2;
        lastMouseY = (e.clientY / window.innerHeight - 0.5) * 2;
        if (!mouseRaf) {
            mouseRaf = requestAnimationFrame(() => {
                mouseRaf = 0;
                document.documentElement.style.setProperty('--mouse-x', lastMouseX.toFixed(3));
                document.documentElement.style.setProperty('--mouse-y', lastMouseY.toFixed(3));
            });
        }
    }, { passive: true });
}

// Scroll Reveals Observer
const revealEls = Array.from(document.querySelectorAll('.reveal'));
const observerOptions = { root: null, rootMargin: '0px', threshold: 0.05 };
if ('IntersectionObserver' in window) {
    const revealObserver = new IntersectionObserver((entries, ob) => {
        entries.forEach(entry => {
            if (entry.isIntersecting) {
                entry.target.classList.add('in-view');
                ob.unobserve(entry.target);
            }
        });
    }, observerOptions);
    revealEls.forEach(el => revealObserver.observe(el));
} else {
    revealEls.forEach(el => el.classList.add('in-view'));
}
if (revealEls[0]) revealEls[0].classList.add('in-view');


// --- COUNTDOWN DEMO INTERACTIVITY ---
const demoCountdownContainer = document.getElementById('demoCountdown');
const demoTimerText = document.getElementById('demoTimerText');
const demoLabel = document.getElementById('demoLabel');
const demoBar = document.getElementById('demoBar');
const demoCanvas = document.getElementById('demoCelebrationCanvas');

let demoTime = 10;
let demoInterval = null;
let demoFinished = false;

const timerObserver = new IntersectionObserver((entries) => {
    entries.forEach(entry => {
        if (entry.isIntersecting) {
            startDemoTimer();
        }
    });
}, { threshold: 0.5 });

if (document.getElementById('countdown')) {
    timerObserver.observe(document.getElementById('countdown'));
}

function startDemoTimer() {
    if (demoInterval || demoFinished) return;
    
    // Initial display setup
    demoTimerText.innerText = `0:${demoTime.toString().padStart(2, '0')}`;
    demoBar.style.transform = 'scaleX(0)'; 
    
    // Transition the bar over 10 seconds smoothly using GPU transform
    demoBar.style.transition = 'transform 10s linear';
    setTimeout(() => { demoBar.style.transform = 'scaleX(1)'; }, 50);

    demoInterval = setInterval(() => {
        demoTime--;
        if (demoTime > 0) {
            demoTimerText.innerText = `0:${demoTime.toString().padStart(2, '0')}`;
        } else {
            finishDemoTimer();
        }
    }, 1000);
}

function finishDemoTimer() {
    clearInterval(demoInterval);
    demoTimerText.innerText = "0:00";
    demoLabel.innerText = "School has ended.";
    demoBar.style.transition = 'none';
    demoBar.style.transform = 'scaleX(1)';
    demoFinished = true;
    triggerDemoCelebration();
}

function triggerDemoCelebration() {
    const ctx = demoCanvas.getContext('2d');
    const width = demoCanvas.offsetWidth;
    const height = demoCanvas.offsetHeight;
    demoCanvas.width = width;
    demoCanvas.height = height;
    
    let particles = [];
    const colors = ["#FF4B4B", "#FFD700", "#00E5FF", "#7CFC00", "#FF8C00", "#DA70D6"];
    
    for(let i=0; i < 100; i++) {
        particles.push({
            x: width / 2,
            y: height / 2,
            vx: (Math.random() - 0.5) * 20,
            vy: (Math.random() - 0.5) * 20 - 5,
            size: Math.random() * 8 + 4,
            color: colors[Math.floor(Math.random() * colors.length)],
            life: 1,
            rot: Math.random() * 360,
            rotSpeed: (Math.random() - 0.5) * 20
        });
    }

    function animate() {
        ctx.clearRect(0, 0, width, height);
        let alive = false;
        particles.forEach(p => {
            p.x += p.vx;
            p.y += p.vy;
            p.vy += 0.5; // gravity
            p.rot += p.rotSpeed;
            p.life -= 0.012; // fade out
            
            if (p.life > 0) {
                alive = true;
                ctx.save();
                ctx.translate(p.x, p.y);
                ctx.rotate(p.rot * Math.PI / 180);
                ctx.globalAlpha = p.life;
                ctx.fillStyle = p.color;
                ctx.fillRect(-p.size/2, -p.size/2, p.size, p.size);
                ctx.restore();
            }
        });
        if (alive) requestAnimationFrame(animate);
        else ctx.clearRect(0, 0, width, height);
    }
    animate();
    
    // Scale pop effect to match authentic countdown end
    demoCountdownContainer.style.transform = 'scale(1.05)';
    setTimeout(() => { demoCountdownContainer.style.transform = 'scale(1)'; }, 200);
    demoLabel.style.color = '#FFD700'; 
}

// --- RECENT ANNOUNCEMENT & EVENTS INTEGRATION ---
function escapeHTML(str) {
    if (!str) return '';
    return String(str)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function parseAnnouncementMarkdown(text) {
    if (!text) return '';
    let escaped = escapeHTML(text);

    // Support explicit underline <u> tags
    escaped = escaped.replace(/&lt;u&gt;(.*?)&lt;\/u&gt;/gi, '<u>$1</u>');

    // Headings: ## and #
    escaped = escaped.replace(/^##\s+(.*$)/gim, '<h2 style="font-family:var(--font-brand); font-size:18px; margin:10px 0 6px; color:#ff4458; font-weight:bold;">$1</h2>');
    escaped = escaped.replace(/^#\s+(.*$)/gim, '<h1 style="font-family:var(--font-brand); font-size:22px; margin:12px 0 8px; color:#fff; font-weight:bold;">$1</h1>');

    // Bold: **text**
    escaped = escaped.replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>');

    // Underline: __text__
    escaped = escaped.replace(/__(.+?)__/g, '<u>$1</u>');

    // Italics: *text* or _text_
    escaped = escaped.replace(/\*([^\*]+?)\*/g, '<em>$1</em>');
    escaped = escaped.replace(/\b_([^_]+?)_\b/g, '<em>$1</em>');

    // Markdown Links: [text](https://url)
    escaped = escaped.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer" style="color:var(--red); text-decoration:underline;">$1</a>');

    // Line breaks
    escaped = escaped.replace(/\n/g, '<br>');

    return escaped;
}

function formatRelativeTime(ts) {
    if (!ts) return 'Recently';
    const diff = Math.floor((Date.now() - Number(ts)) / 1000);
    if (diff < 60) return 'Just now';
    if (diff < 3600) return `${Math.floor(diff / 60)}m ago`;
    if (diff < 86400) return `${Math.floor(diff / 3600)}h ago`;
    if (diff < 604800) return `${Math.floor(diff / 86400)}d ago`;
    return new Date(Number(ts)).toLocaleDateString();
}

async function fetchRecentAnnouncement() {
    try {
        const res = await fetch('/api/announcements');
        if (!res.ok) throw new Error('API response was not ok');
        const data = await res.json();
        
        const a = data.recent || (data.announcements && data.announcements[0]);
        const titleEl = document.getElementById('homeAnnTitle');
        const contentEl = document.getElementById('homeAnnContent');
        const authorNameEl = document.getElementById('homeAnnAuthorName');
        const authorUserEl = document.getElementById('homeAnnAuthorUser');
        const authorPfpEl = document.getElementById('homeAnnPfp');
        const authorBadgeEl = document.getElementById('homeAnnAuthorBadge');
        const timeEl = document.getElementById('homeAnnTime');

        if (!a) {
            if (titleEl) titleEl.innerText = "Welcome to BSMS Web";
            if (contentEl) contentEl.innerHTML = "<p style='color:var(--fg2); margin:0;'>No announcements have been published yet. Check back soon for official updates, event notices, and tournaments!</p>";
            if (authorNameEl) authorNameEl.innerText = "BSMS Web Staff";
            if (authorUserEl) authorUserEl.innerText = "@staff";
            if (authorBadgeEl) authorBadgeEl.innerText = "SYSTEM";
            if (timeEl) timeEl.innerText = "Active";
            return;
        }

        if (titleEl) titleEl.innerText = a.title || "Official Announcement";
        if (contentEl) contentEl.innerHTML = parseAnnouncementMarkdown(a.content || "");
        if (authorNameEl) authorNameEl.innerText = a.authorDisplayName || a.authorUsername || "Administrator";
        if (authorUserEl) authorUserEl.innerText = `@${a.authorUsername || 'staff'}`;
        if (authorBadgeEl) {
            authorBadgeEl.innerText = (a.authorRole || 'ADMIN').toUpperCase();
            authorBadgeEl.className = `ann-role-badge ${a.authorRole || 'admin'}`;
        }
        if (timeEl) timeEl.innerText = formatRelativeTime(a.createdAt || a.timestamp);

        if (authorPfpEl) {
            authorPfpEl.replaceChildren();
            const safeAv = safeHomeAvatarUrl(a.authorAvatar || '');
            if (safeAv) {
                const img = document.createElement('img');
                img.src = safeAv;
                img.alt = 'PFP';
                img.style.cssText = 'width:100%; height:100%; object-fit:cover;';
                authorPfpEl.appendChild(img);
            } else {
                authorPfpEl.innerText = ((a.authorDisplayName || a.authorUsername || 'A').charAt(0)).toUpperCase();
            }
        }
    } catch (e) {
        console.warn('Failed to fetch recent announcement:', e);
        const titleEl = document.getElementById('homeAnnTitle');
        const contentEl = document.getElementById('homeAnnContent');
        if (titleEl) titleEl.innerText = "BSMS Web Announcements";
        if (contentEl) contentEl.innerHTML = "<p style='color:var(--fg2); margin:0;'>Stay tuned for upcoming news, schedule reminders, and platform updates.</p>";
    }
}

function showEventNotice() {
    const existing = document.getElementById('eventFloatingNotice');
    if (existing) existing.remove();

    const toast = document.createElement('div');
    toast.id = 'eventFloatingNotice';
    toast.style.cssText = 'position:fixed; bottom:30px; left:50%; transform:translateX(-50%); background:rgba(18,18,22,0.95); border:2px solid #eab308; color:#fff; padding:14px 24px; border-radius:16px; font-family:var(--font-brand); font-size:16px; z-index:9999; box-shadow:0 10px 40px rgba(0,0,0,0.8), 0 0 25px rgba(234,179,8,0.3); display:flex; align-items:center; gap:12px; pointer-events:none; transition:all 0.3s ease;';
    toast.innerHTML = '🏆 <span><strong>Events Starting Soon!</strong> Prepare for tournaments, roles, and Bulldog Bucks.</span>';
    document.body.appendChild(toast);

    setTimeout(() => {
        toast.style.opacity = '0';
        toast.style.transform = 'translateX(-50%) translateY(10px)';
        setTimeout(() => toast.remove(), 300);
    }, 3500);
}

// Start sequence when page renders
window.addEventListener('DOMContentLoaded', fetchRecentAnnouncement);
