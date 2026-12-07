/*
 * BSMS Web
 * Copyright © 2026 Jellyfish Jelly
 * SPDX-License-Identifier: AGPL-3.0-only
 */

const SESSION_KEY = 'bsms_auth_session';
const ALT_SESSION_KEY = 'bsms_session';
const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;

function generateDeviceUuid() {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
        return crypto.randomUUID();
    }
    return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, function(c) {
        const r = Math.random() * 16 | 0, v = c === 'x' ? r : (r & 0x3 | 0x8);
        return v.toString(16);
    });
}

function safeAvatarUrl(raw) {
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

function readStoredAuthSession() {
    for (const key of [SESSION_KEY, ALT_SESSION_KEY]) {
        const raw = localStorage.getItem(key);
        if (!raw) continue;
        try {
            const parsed = JSON.parse(raw);
            if (parsed && typeof parsed === 'object' && parsed.loggedIn === true && (parsed.sessionId || parsed.sid || parsed.uid || parsed.username)) {
                const sid = String(parsed.sessionId || parsed.sid || '').trim();
                const av = safeAvatarUrl(parsed.pfp || parsed.avatar || '');
                const normalized = {
                    ...parsed,
                    loggedIn: true,
                    sessionId: sid || (localStorage.getItem('session_id') || '').trim(),
                    pfp: av,
                    avatar: av
                };
                if (sid && localStorage.getItem('session_id') !== sid) {
                    localStorage.setItem('session_id', sid);
                }
                return normalized;
            }
        } catch (e) {
            localStorage.removeItem(key);
        }
    }
    return null;
}

function getEffectiveSessionId() {
    const authSid = authSession && typeof authSession.sessionId === 'string' ? authSession.sessionId.trim() : '';
    const lsSid = (localStorage.getItem('session_id') || '').trim();
    if (authSid) {
        if (lsSid !== authSid) localStorage.setItem('session_id', authSid);
        return authSid;
    }
    if (lsSid) return lsSid;
    const newId = generateDeviceUuid();
    localStorage.setItem('session_id', newId);
    return newId;
}

function syncStoredSessions(sessionObj) {
    if (!sessionObj) return;
    const cleanAv = safeAvatarUrl(sessionObj.pfp || sessionObj.avatar || '');
    const sid = String(sessionObj.sessionId || getEffectiveSessionId() || '').trim();
    const normalized = {
        ...sessionObj,
        loggedIn: true,
        sessionId: sid,
        pfp: cleanAv,
        avatar: cleanAv
    };
    authSession = normalized;
    if (sid) localStorage.setItem('session_id', sid);
    localStorage.setItem(SESSION_KEY, JSON.stringify(normalized));
    localStorage.setItem(ALT_SESSION_KEY, JSON.stringify(normalized));
    try {
        if (cleanAv) {
            localStorage.setItem('bsms_pfp', cleanAv);
            localStorage.setItem('bsms_chess_pfp_v1', cleanAv);
        } else {
            localStorage.removeItem('bsms_pfp');
            localStorage.removeItem('bsms_chess_pfp_v1');
        }
    } catch {}
    window.dispatchEvent(new Event('bsms:auth-changed'));
}

function clearStoredSessions() {
    localStorage.removeItem(SESSION_KEY);
    localStorage.removeItem(ALT_SESSION_KEY);
    authSession = null;
    currentAccountData = null;
    pendingAvatarBase64 = null;
    pendingAvatarPreviewUrl = null;
    pendingAvatarChanged = false;
    window.dispatchEvent(new Event('bsms:auth-changed'));
}

// Establish global session ID on load if missing and no active auth session exists
let authSession = readStoredAuthSession();
if (!localStorage.getItem('session_id')) {
    localStorage.setItem('session_id', (authSession && authSession.sessionId) || generateDeviceUuid());
}

let currentAccountData = null;
let authMode = 'login';
let pendingAvatarBase64 = null;
let pendingAvatarPreviewUrl = null;
let pendingAvatarChanged = false;
let deleteInterval = null;
let deleteTimer = 10;

// ---------- INIT & ROUTING ----------
window.addEventListener('hashchange', handleHash);

function init() {
    authSession = readStoredAuthSession();
    if (authSession && authSession.loggedIn && getEffectiveSessionId()) {
        fetchCloudProfile();
        return;
    }

    // Logged out
    authSession = null;
    handleHash();
}

async function apiFetch(endpoint, options = {}) {
    if (!options.headers) options.headers = {};
    const sessionId = getEffectiveSessionId();

    options.headers['X-Session-ID'] = sessionId;
    options.headers['X-Device-ID'] = sessionId;
    options.headers['Content-Type'] = 'application/json';

    try {
        const response = await fetch(endpoint, options);
        const data = await response.json().catch(() => ({}));

        if (response.status === 403 && data.account_status === "banned") {
            console.warn("[BSMS Web :: Auth] Device/Account banned. Showing UI.");
            if (window.showBanScreen) {
                window.showBanScreen({
                    banType: data.banType,
                    reason: data.reason,
                    expires: data.ban_expires
                });
            }
            return null;
        }

        if (response.status === 428) {
            try { window.BSMSLegalUpdates?.check?.(); } catch {}
        }

        if (!response.ok) {
            const error = new Error(data.error || `HTTP error ${response.status}`);
            error.status = response.status;
            error.code = response.status === 401 || response.status === 403
                ? 'AUTHENTICATION_ERROR'
                : response.status === 428
                    ? 'LEGAL_ACCEPTANCE_REQUIRED'
                    : response.status === 404
                        ? 'NOT_FOUND'
                        : response.status >= 500
                            ? 'SERVER_ERROR'
                            : 'HTTP_ERROR';
            throw error;
        }

        return data;
    } catch (err) {
        console.error(`[BSMS Web :: API] Fetch failed for ${endpoint}:`, err);
        if (!err.status && !err.code) {
            const networkError = new Error(
                err.name === 'AbortError' ? 'The request timed out.' : 'Unable to reach the server.'
            );
            networkError.code = err.name === 'AbortError' ? 'TIMEOUT' : 'NETWORK_ERROR';
            networkError.cause = err;
            throw networkError;
        }
        throw err;
    }
}

async function fetchCloudProfile() {
    try {
        const data = await apiFetch(`/api/auth`, {
            method: 'POST',
            body: JSON.stringify({ action: 'getProfile' })
        });

        if (data && data.profile) {
            currentAccountData = data.profile;
            const resolvedAv = safeAvatarUrl(data.profile.avatar || '');
            syncStoredSessions({
                ...(authSession || {}),
                loggedIn: true,
                sessionId: getEffectiveSessionId(),
                uid: data.profile.uid || authSession?.uid || '',
                username: data.profile.username || authSession?.username || '',
                displayName: data.profile.displayName || data.profile.username || authSession?.displayName || '',
                pfp: resolvedAv,
                avatar: resolvedAv,
                chatColor: data.profile.chatColor || '',
                nameColor: data.profile.nameColor || data.profile.chatColor || ''
            });
            loadDashboard();
        } else if (data === null) {
            return;
        } else {
            throw new Error("Invalid session data");
        }
    } catch(err) {
        // Only an explicit authentication rejection invalidates the local session.
        if (err && err.status === 401) {
            clearStoredSessions();
            handleHash();
            return;
        }

        console.warn("[BSMS Web :: Auth] Profile lookup failed; preserving the session.", err);
        document.getElementById('initLoadingScreen')?.classList.remove('show');
        showScreen('authScreen');
        updateAuthUI();
        showAlert("BSMS Web couldn't load your account because the server is unavailable. Your session has been preserved. Try again when the connection returns.");
    }
}

window.addEventListener('bsms:connection-restored', () => {
    if (authSession && authSession.loggedIn && !currentAccountData) {
        fetchCloudProfile();
    }
});

function handleHash() {
    const banScreen = document.getElementById('ban-screen');
    if (banScreen && banScreen.style.display !== 'none') return;

    let hash = window.location.hash || '#';

    setTimeout(() => {
        document.getElementById('initLoadingScreen')?.classList.remove('show');

        if (authSession && authSession.loggedIn && currentAccountData) {
            showScreen('appShell');
            if (hash === '#security') switchPanel('security');
            else if (hash === '#sessions') { switchPanel('sessions'); loadSessions(); }
            else switchPanel('profile');
        } else {
            showScreen('authScreen');
            if (hash === '#signup') {
                authMode = 'signup';
            } else if (hash === '#login') {
                authMode = 'login';
            }
            updateAuthUI();
        }
    }, 50);
}

// ---------- UI HELPERS ----------
function showScreen(id) {
    document.querySelectorAll('.screen, #appShell').forEach(s => s.classList.remove('show'));
    void document.getElementById(id).offsetWidth;
    document.getElementById(id).classList.add('show');
}
function openPopup(id) { document.getElementById(id).classList.add('show'); }
function closePopup(id) { document.getElementById(id).classList.remove('show'); }

function setButtonLoading(btnId, isLoading, originalText = "") {
    const btn = document.getElementById(btnId);
    if (!btn) return;
    if (isLoading) {
        btn.disabled = true;
        btn.dataset.originalText = btn.textContent;
        btn.textContent = "Please wait...";
    } else {
        btn.disabled = false;
        btn.textContent = originalText || btn.dataset.originalText || "Submit";
    }
}

function showAction(msg) { document.getElementById('actionLoadingText').textContent = msg; document.getElementById('actionLoadingScreen').classList.add('show'); }
function hideAction() { document.getElementById('actionLoadingScreen').classList.remove('show'); }
function showAlert(msg) { document.getElementById('alertText').innerText = msg; openPopup('alertOverlay'); }
function showToast(msg) {
    const c = document.getElementById('notifContainer');
    const n = document.createElement('div'); n.className = 'notif'; n.textContent = msg;
    n.onclick = () => { n.style.opacity='0'; setTimeout(()=>n.remove(), 280); }; c.appendChild(n);
    setTimeout(() => { if(n.parentNode) n.click(); }, 4000);
}

function preventAuthSpaces() {
    if (authMode === 'signup') {
        this.value = this.value.replace(/ /g, '_');
    }
}
function preventSpaces() { this.value = this.value.replace(/ /g, '_'); }
document.getElementById('authUsername').addEventListener('input', preventAuthSpaces);
document.getElementById('newUsernameInput').addEventListener('input', preventSpaces);

function toggleMobileDrawer(){
    const d=document.getElementById('mobileDrawer'), bd=document.getElementById('mobileDrawerBackdrop');
    const o=d.classList.toggle('open'); bd.classList.toggle('show',o);
}
function closeMobileDrawer(){
    document.getElementById('mobileDrawer').classList.remove('open');
    document.getElementById('mobileDrawerBackdrop').classList.remove('show');
}

function switchPanel(name) {
    document.querySelectorAll('.panel').forEach(p => p.classList.remove('show'));
    document.querySelectorAll('.navBtn').forEach(b => b.classList.remove('active'));
    document.getElementById(name + 'Panel').classList.add('show');
    if(document.getElementById('dock-' + name)) document.getElementById('dock-' + name).classList.add('active');
    if(document.getElementById('mob-' + name)) document.getElementById('mob-' + name).classList.add('active');
    window.location.hash = `#${name}`;
}

// ---------- AUTHENTICATION ----------
function toggleAuthMode() {
    authMode = authMode === 'login' ? 'signup' : 'login';
    const nextHash = authMode === 'signup' ? '#signup' : '#login';
    if (window.location.hash !== nextHash) {
        window.location.hash = nextHash;
    }
    updateAuthUI();
}

function updateAuthUI() {
    const title = document.getElementById('authTitle');
    const subtitle = document.getElementById('authSubtitle');
    const btn = document.getElementById('authSubmitBtn');
    const toggleText = document.getElementById('authToggleText');
    const toggleLink = toggleText.nextElementSibling;
    const userInp = document.getElementById('authUsername');
    const passInp = document.getElementById('authPassword');

    if (authMode === 'signup') {
        title.textContent = 'Create Account'; subtitle.textContent = 'Join the BSMS Web ecosystem';
        btn.textContent = 'Sign Up'; toggleText.textContent = 'Already have an account?'; toggleLink.textContent = 'Log in here';
        document.getElementById('signupLegalRequirements').hidden = false;
        if (userInp) {
            userInp.placeholder = 'Username (3-20 chars)';
            userInp.maxLength = 20;
        }
        if (passInp) passInp.autocomplete = 'new-password';
    } else {
        title.textContent = 'Sign In'; subtitle.textContent = 'Access your BSMS Web Account';
        btn.textContent = 'Login'; toggleText.textContent = "Don't have an account?"; toggleLink.textContent = 'Sign up here';
        document.getElementById('signupLegalRequirements').hidden = true;
        if (userInp) {
            userInp.placeholder = 'Username or Email';
            userInp.removeAttribute('maxlength');
        }
        if (passInp) passInp.autocomplete = 'current-password';
    }
}

async function handleAuth() {
    const rawInput = document.getElementById('authUsername').value.trim();
    const pass = document.getElementById('authPassword').value;
    let user = rawInput;

    if (authMode === 'signup') {
        user = rawInput.replace(/ /g, '_');
        if (user.length < 3 || user.length > 20) return showAlert("Username must be between 3 and 20 characters.");
        if (!/^[a-zA-Z0-9_.-]{3,20}$/.test(user) || user.includes('..') || user.startsWith('.') || user.endsWith('.')) {
            return showAlert("Username must be 3-20 characters and contain only letters, numbers, dashes, underscores, or single dots.");
        }
        if (pass.trim().length < 6) return showAlert("Password must be at least 6 characters.");
    } else {
        if (!user) return showAlert("Username or email is required.");
        if (user.length > 254) return showAlert("Username or email is too long.");
        if (!pass || !pass.trim()) return showAlert("Password is required.");
    }

    const termsAccepted = document.getElementById('signupTermsAccepted')?.checked === true;
    const privacyAcknowledged = document.getElementById('signupPrivacyAcknowledged')?.checked === true;
    if (authMode === 'signup' && (!termsAccepted || !privacyAcknowledged)) {
        return showAlert("Please agree to the Terms of Service and acknowledge the Privacy Policy before creating your account.");
    }

    setButtonLoading('authSubmitBtn', true);

    try {
        const data = await apiFetch(`/api/auth`, {
            method: 'POST',
            body: JSON.stringify({
                action: authMode === 'signup' ? 'register' : 'login',
                username: user,
                password: pass,
                termsAccepted: authMode === 'signup' ? termsAccepted : undefined,
                privacyAcknowledged: authMode === 'signup' ? privacyAcknowledged : undefined
            })
        });

        if (data && data.success) {
            completeLogin(data);
        }
    } catch (err) {
        showAlert(err.message || "Connection error.");
    } finally {
        setButtonLoading('authSubmitBtn', false);
    }
}

function completeLogin(data) {
    if (data.sessionId) {
        localStorage.setItem('session_id', data.sessionId);
    }
    const cleanAvatar = safeAvatarUrl(data.profile?.avatar || '');
    const sessionObj = {
        loggedIn: true,
        sessionId: data.sessionId || localStorage.getItem('session_id') || "",
        uid: data.uid || data.profile?.uid || "",
        username: data.profile.username,
        displayName: data.profile.displayName || data.profile.username,
        pfp: cleanAvatar,
        avatar: cleanAvatar,
        chatColor: data.profile.chatColor || "",
        nameColor: data.profile.nameColor || data.profile.chatColor || ""
    };

    currentAccountData = data.profile;
    syncStoredSessions(sessionObj);

    document.getElementById('authPassword').value = '';

    const cb = new URLSearchParams(window.location.search).get('callback_url');
    if (cb && cb.startsWith('/') && !cb.startsWith('//')) {
        window.location.href = cb;
    } else {
        window.location.hash = '#profile';
        loadDashboard();
    }
}

async function logout() {
    try {
        await apiFetch(`/api/auth`, {
            method: 'POST',
            body: JSON.stringify({ action: 'logout' })
        });
    } catch(e) {
        console.warn("[BSMS Web :: Auth] Backend logout failed, clearing locally.");
    }
    clearStoredSessions();
    showToast("Logged out.");
    window.location.hash = '#login';
    handleHash();
}

// ---------- COLOR SWITCHER HELPERS ----------
function updateChatColorPreview() {
    const hexInput = document.getElementById('profileChatColorHex');
    const colorInput = document.getElementById('profileChatColor');
    const preview = document.getElementById('chatColorPreviewText');
    const dNameInput = document.getElementById('profileDisplayName');
    
    if (!preview) return;
    const name = (dNameInput && dNameInput.value.trim()) || (authSession && authSession.displayName) || (authSession && authSession.username) || 'Username';
    preview.textContent = name;

    const val = (hexInput && hexInput.value.trim()) || (colorInput && colorInput.value) || '';
    if (/^#[0-9a-fA-F]{3,6}$/.test(val)) {
        preview.style.color = val;
    } else {
        preview.style.color = 'var(--fg)';
    }
}

function onColorPickerChange(hex) {
    const hexInput = document.getElementById('profileChatColorHex');
    if (hexInput) hexInput.value = hex;
    updateChatColorPreview();
}

function onHexInputChange(val) {
    const colorInput = document.getElementById('profileChatColor');
    if (/^#[0-9a-fA-F]{6}$/.test(val)) {
        if (colorInput) colorInput.value = val;
    }
    updateChatColorPreview();
}

function setPresetColor(hex) {
    const colorInput = document.getElementById('profileChatColor');
    const hexInput = document.getElementById('profileChatColorHex');
    if (colorInput) colorInput.value = hex;
    if (hexInput) hexInput.value = hex;
    updateChatColorPreview();
}

function resetChatColor() {
    const colorInput = document.getElementById('profileChatColor');
    const hexInput = document.getElementById('profileChatColorHex');
    if (colorInput) colorInput.value = '#ffffff';
    if (hexInput) hexInput.value = '';
    updateChatColorPreview();
}

// ---------- DASHBOARD POPULATION ----------
function loadDashboard() {
    document.getElementById('initLoadingScreen').classList.remove('show');
    showScreen('appShell');
    
    const savedColor = currentAccountData.nameColor || currentAccountData.chatColor || authSession.nameColor || authSession.chatColor || "";
    document.getElementById('sidebarUsername').textContent = authSession.username;
    document.getElementById('sidebarUsername').style.color = savedColor || 'var(--fg)';
    document.getElementById('mobileSidebarUsername').textContent = authSession.username;
    document.getElementById('mobileSidebarUsername').style.color = savedColor || 'var(--fg)';
    
    document.getElementById('profileUsername').value = authSession.username;
    document.getElementById('profileDisplayName').value = currentAccountData.displayName || authSession.username;
    document.getElementById('profileBio').value = currentAccountData.bio || "";
    document.getElementById('profileEmail').value = currentAccountData.email || "";
    document.getElementById('profilePhone').value = currentAccountData.phone || "";
    document.getElementById('toggleShowInUsers').checked = (currentAccountData.showInUsersList !== false);
    pendingAvatarBase64 = currentAccountData.avatar || null;
    pendingAvatarPreviewUrl = typeof currentAccountData.avatar === 'string' ? currentAccountData.avatar : null;
    pendingAvatarChanged = false;
    
    const colorInput = document.getElementById('profileChatColor');
    const hexInput = document.getElementById('profileChatColorHex');
    if (colorInput) colorInput.value = (savedColor && /^#[0-9a-fA-F]{6}$/.test(savedColor)) ? savedColor : (savedColor.toLowerCase() === 'red' ? '#ef4444' : '#ffffff');
    if (hexInput) hexInput.value = savedColor;
    updateChatColorPreview();

    let cd = 'Unknown';
    if (currentAccountData.createdAt) {
        const dateObj = new Date(currentAccountData.createdAt);
        if (!isNaN(dateObj.getTime())) {
            cd = dateObj.toLocaleDateString();
        }
    }
    document.getElementById('accountCreatedDate').textContent = cd;
    
    renderAvatarPreview();
    updateBioPreview();
    renderChessBadges();
}

function renderChessBadges() {
    const container = document.getElementById('accountChessBadgesContainer');
    if (!container) return;
    let localBadges = {};
    try { localBadges = JSON.parse(localStorage.getItem('bsms_chess_badges_v1') || '{}') || {}; } catch (e) {}
    const accountBadges = (currentAccountData && currentAccountData.chessBadges) ? currentAccountData.chessBadges : {};
    const merged = { ...localBadges, ...accountBadges };

    // Sync any local-only badges up to backend profile
    const missingRemote = Object.keys(localBadges).filter(k => localBadges[k] && !accountBadges[k]);
    if (missingRemote.length > 0 && authSession && authSession.loggedIn) {
        apiFetch('/api/auth', {
            method: 'POST',
            body: JSON.stringify({ action: 'recordChessBadge', badges: missingRemote })
        }).then(res => {
            if (res && res.chessBadges && currentAccountData) {
                currentAccountData.chessBadges = res.chessBadges;
            }
        }).catch(() => {});
    }

    const defs = [
        {
            id: 'netanyahu',
            title: 'Netanyahu Slayer',
            subtitle: 'Defeated Benjamin Netanyahu (10,000 ELO)',
            img: '/img/bots/netanyahu.png',
            imgContain: true,
            unlockedBg: 'linear-gradient(135deg, rgba(187,0,30,0.22), rgba(245,158,11,0.12))',
            unlockedBorder: 'rgba(245,158,11,0.65)',
            accent: '#fde68a'
        },
        {
            id: 'david_martinez',
            title: 'Sandevistan Survivor',
            subtitle: 'Defeated David Martinez (3,000 ELO)',
            img: '/img/bots/david_martinez.jpg',
            imgContain: false,
            unlockedBg: 'linear-gradient(135deg, rgba(0,240,255,0.18), rgba(74,222,128,0.14))',
            unlockedBorder: 'rgba(0,240,255,0.65)',
            accent: '#67e8f9'
        },
        {
            id: 'super_gothamchess',
            title: 'Gotham Conqueror',
            subtitle: 'Defeated Super Gothamchess (2,850 ELO)',
            img: '/img/bots/super_gothamchess.jpg',
            imgContain: false,
            unlockedBg: 'linear-gradient(135deg, rgba(245,158,11,0.24), rgba(180,83,9,0.16))',
            unlockedBorder: 'rgba(250,204,21,0.7)',
            accent: '#fde047'
        },
        {
            id: 'pirate_token',
            title: 'Fate Breaker',
            subtitle: 'Defeated The Pirate Token (3,600 ELO)',
            img: '/img/bots/pirate_token.png',
            imgContain: true,
            unlockedBg: 'linear-gradient(135deg, rgba(168,85,247,0.22), rgba(245,158,11,0.14))',
            unlockedBorder: 'rgba(192,132,252,0.7)',
            accent: '#e9d5ff'
        },
        {
            id: 'tom_pearl',
            title: 'Nutella Nemesis',
            subtitle: 'Defeated Tom Pearl (2,000 ELO)',
            img: '/img/bots/tom_pearl.jpg',
            imgContain: false,
            unlockedBg: 'linear-gradient(135deg, rgba(146,64,14,0.28), rgba(217,119,6,0.16))',
            unlockedBorder: 'rgba(217,119,6,0.7)',
            accent: '#fdba74'
        },
        {
            id: 'diavolo',
            title: 'Time Eraser',
            subtitle: 'Defeated Diavolo (2,040 ELO)',
            img: '/img/bots/diavolo.jpg',
            imgContain: false,
            unlockedBg: 'linear-gradient(135deg, rgba(190,18,60,0.28), rgba(136,19,55,0.18))',
            unlockedBorder: 'rgba(244,63,94,0.75)',
            accent: '#fda4af'
        }
    ];

    container.innerHTML = defs.map(d => {
        const ts = merged[d.id];
        const unlocked = Boolean(ts);
        const dateStr = unlocked && typeof ts === 'number' ? new Date(ts).toLocaleDateString() : '';
        return `
        <div style="display:flex; align-items:center; gap:12px; padding:12px 14px; border-radius:14px; border:1.5px solid ${unlocked ? d.unlockedBorder : 'var(--border)'}; background:${unlocked ? d.unlockedBg : 'var(--input-bg)'}; opacity:${unlocked ? '1' : '0.58'};">
            <img src="${d.img}" alt="${d.title}" style="width:44px; height:44px; border-radius:10px; object-fit:${d.imgContain ? 'contain' : 'cover'}; flex-shrink:0; border:1px solid rgba(255,255,255,0.12);">
            <div style="min-width:0; flex:1;">
                <div style="font-size:17px; font-weight:bold; color:${unlocked ? d.accent : 'var(--fg)'};">${d.title}</div>
                <div style="font-size:13px; color:var(--fg2); line-height:1.3;">${d.subtitle}</div>
                <div style="font-size:12px; margin-top:3px; font-weight:bold; color:${unlocked ? '#4ade80' : 'var(--fg2)'};">
                    ${unlocked ? ('Unlocked' + (dateStr ? ' · ' + dateStr : '')) : 'Locked — Beat in /chess'}
                </div>
            </div>
        </div>`;
    }).join('');
}

function renderBioMarkdown(str) {
    if (!str) return '';
    let out = str.replace(/[&<>'"]/g, t => ({'&':'&amp;','<':'&lt;','>':'&gt;',"'":'&#39;','"':'&quot;'}[t]));
    out = out.replace(/&lt;u&gt;(.*?)&lt;\/u&gt;/gi, '<u>$1</u>');
    out = out.replace(/\*\*(.*?)\*\*/g, '<strong>$1</strong>');
    out = out.replace(/__(.*?)__/g, '<u>$1</u>');
    out = out.replace(/(^|[^*])\*(?!\*)(.*?)\*(?!\*)/g, '$1<em>$2</em>');
    out = out.replace(/(^|[^_])_(?!_)(.*?)(?<!_)_/g, '$1<em>$2</em>');
    return out;
}

function updateBioPreview() {
    const text = document.getElementById('profileBio').value.trim();
    const preview = document.getElementById('bioPreviewContent');
    if (!preview) return;
    if (!text) {
        preview.innerHTML = '<span style="color:var(--fg2); font-style:italic;">No bio set.</span>';
    } else {
        preview.innerHTML = renderBioMarkdown(text);
    }
}

function renderAvatarPreview() {
    const container = document.getElementById('avatarPreviewContainer');
    const removeBtn = document.getElementById('removeAvatarBtn');
    const avatarSource = safeAvatarUrl(pendingAvatarPreviewUrl || (typeof pendingAvatarBase64 === 'string' ? pendingAvatarBase64 : ''));
    const fallbackChar = ((document.getElementById('profileDisplayName').value || authSession?.username || '?')).charAt(0).toUpperCase();
    container.replaceChildren();
    if (avatarSource) {
        const img = document.createElement('img');
        img.src = avatarSource;
        img.alt = 'Avatar';
        img.referrerPolicy = 'no-referrer';
        img.onerror = function() {
            this.onerror = null;
            this.remove();
            container.textContent = ((document.getElementById('profileDisplayName').value || authSession?.username || '?')).charAt(0).toUpperCase();
            container.style.border = '3px solid var(--red)';
        };
        container.appendChild(img);
        container.style.border = "none";
        if (removeBtn) removeBtn.style.display = 'inline-block';
    } else {
        container.textContent = fallbackChar;
        container.style.border = "3px solid var(--red)";
        if (removeBtn) removeBtn.style.display = 'none';
    }
}

function setAvatarStatus(text, isError = false) {
    const el = document.getElementById('avatarUploadStatus');
    if (!el) return;
    el.textContent = text || '';
    el.style.color = isError ? '#ef4444' : 'var(--fg2)';
}

async function confirmRemoveAvatar() {
    closePopup('removeAvatarModal');
    setAvatarStatus('Removing picture...');
    try {
        await apiFetch('/api/auth', {
            method: 'POST',
            body: JSON.stringify({ action: 'removeAvatar' })
        });
        pendingAvatarBase64 = null;
        pendingAvatarPreviewUrl = null;
        pendingAvatarChanged = false;
        currentAccountData.avatar = "";
        syncStoredSessions({
            ...(authSession || {}),
            pfp: "",
            avatar: ""
        });
        const fileInp = document.getElementById('avatarUpload');
        if (fileInp) fileInp.value = '';
        renderAvatarPreview();
        setAvatarStatus('');
        showToast("Profile picture removed!");
        loadDashboard();
    } catch (err) {
        setAvatarStatus(err.message || "Failed to remove picture.", true);
        showAlert(err.message || "Failed to remove picture.");
    }
}

function handleAvatarUpload(e) {
    const file = e?.target?.files?.[0];
    if (e?.target) e.target.value = '';
    if (!file) return;
    if (!String(file.type || '').startsWith('image/')) return showAlert('Please select a valid image.');
    if (file.size > 10 * 1024 * 1024) return showAlert('Choose an image smaller than 10 MB.');

    const uploadBtn = document.getElementById('uploadAvatarBtn');
    if (uploadBtn) uploadBtn.disabled = true;
    setAvatarStatus('Preparing image...');

    const uploadAvatarBlob = async (blob, mimeType) => {
        try {
            setAvatarStatus('Uploading picture...');
            const sessionId = getEffectiveSessionId();
            const mediaOrigin = window.BSMS_MEDIA_ORIGIN || window.location.origin;
            const ticketResponse = await fetch(`${mediaOrigin}/v1/media-upload-ticket`, {
                method: 'POST',
                mode: 'cors',
                cache: 'no-store',
                headers: {
                    'Content-Type': 'application/json',
                    'X-Session-ID': sessionId
                },
                body: JSON.stringify({ type: 'profile', cid: 'profile', mimeType, size: blob.size })
            });
            const ticket = await ticketResponse.json().catch(() => ({}));
            if (ticketResponse.status === 428) {
                try { window.BSMSLegalUpdates?.check?.(); } catch {}
                throw new Error(ticket.error || 'Please accept the updated Terms and Privacy Policy first.');
            }
            if (ticketResponse.status === 401) {
                clearStoredSessions();
                handleHash();
                throw new Error('Your session expired. Please sign in again.');
            }
            if (!ticketResponse.ok || !ticket?.uploadUrl || !ticket.mediaId) {
                throw new Error(ticket.error || 'Could not authorize the avatar upload.');
            }

            const uploadTarget = new URL(ticket.uploadUrl, mediaOrigin).href;
            const response = await fetch(uploadTarget, {
                method: 'PUT',
                mode: 'cors',
                cache: 'no-store',
                headers: { 'Content-Type': mimeType },
                body: blob
            });
            const result = await response.json().catch(() => ({}));
            if (!response.ok || !result.success || !result.url) {
                throw new Error(result.error || 'Avatar upload failed.');
            }

            const resolvedResultUrl = new URL(result.url, mediaOrigin).href;
            const avatarRef = { type: 'media', mediaId: ticket.mediaId, mimeType };

            setAvatarStatus('Saving to profile...');
            const saveRes = await apiFetch(`/api/auth`, {
                method: 'POST',
                body: JSON.stringify({ action: 'updateProfile', avatar: avatarRef })
            });

            const savedUrl = safeAvatarUrl(saveRes?.profile?.avatar || resolvedResultUrl || result.url) || resolvedResultUrl;
            if (currentAccountData) currentAccountData.avatar = savedUrl;
            pendingAvatarBase64 = savedUrl;
            pendingAvatarPreviewUrl = savedUrl;
            pendingAvatarChanged = false;

            syncStoredSessions({
                ...(authSession || {}),
                pfp: savedUrl,
                avatar: savedUrl
            });

            renderAvatarPreview();
            setAvatarStatus('Profile picture saved!');
            showToast('Profile picture updated!');
        } catch (error) {
            setAvatarStatus(error.message || 'Failed to upload profile picture.', true);
            showAlert(error.message || 'Failed to upload profile picture.');
        } finally {
            if (uploadBtn) uploadBtn.disabled = false;
        }
    };

    const reader = new FileReader();
    reader.onload = (event) => {
        const image = new Image();
        image.onload = () => {
            const canvas = document.createElement('canvas');
            canvas.width = 256;
            canvas.height = 256;
            const context = canvas.getContext('2d');
            if (!context) {
                if (uploadBtn) uploadBtn.disabled = false;
                setAvatarStatus('');
                return showAlert('Could not prepare this image.');
            }

            const scale = Math.max(256 / image.width, 256 / image.height);
            const x = (256 / 2) - (image.width / 2) * scale;
            const y = (256 / 2) - (image.height / 2) * scale;
            context.drawImage(image, x, y, image.width * scale, image.height * scale);

            const targetMime = file.type === 'image/png' ? 'image/png' : 'image/jpeg';
            canvas.toBlob(async (blob) => {
                if (!blob) {
                    if (uploadBtn) uploadBtn.disabled = false;
                    setAvatarStatus('');
                    return showAlert('Could not prepare this image.');
                }
                await uploadAvatarBlob(blob, targetMime);
            }, targetMime, targetMime === 'image/jpeg' ? 0.88 : undefined);
        };
        image.onerror = () => {
            if (uploadBtn) uploadBtn.disabled = false;
            setAvatarStatus('');
            showAlert('This image could not be opened.');
        };
        image.src = event.target.result;
    };
    reader.onerror = () => {
        if (uploadBtn) uploadBtn.disabled = false;
        setAvatarStatus('');
        showAlert('This image could not be read.');
    };
    reader.readAsDataURL(file);
}

// ---------- UPDATES ----------
async function saveProfile() {
    const dName = document.getElementById('profileDisplayName').value.trim();
    if (dName.length > 30) return showAlert("Display name cannot exceed 30 characters.");

    setButtonLoading('saveProfileBtn', true);

    try {
        const colorVal = document.getElementById('profileChatColorHex').value.trim();
        const validColor = (/^#[0-9a-fA-F]{3,8}$/.test(colorVal) || /^[a-zA-Z]+$/.test(colorVal)) ? colorVal : "";
        const updateObj = {
            action: 'updateProfile',
            displayName: dName || authSession.username,
            bio: document.getElementById('profileBio').value.trim(),
            email: document.getElementById('profileEmail').value.trim(),
            phone: document.getElementById('profilePhone').value.trim(),
            chatColor: validColor,
            nameColor: validColor,
            showInUsersList: document.getElementById('toggleShowInUsers').checked
        };

        const avatarChanged = pendingAvatarChanged;
        if (avatarChanged) updateObj.avatar = pendingAvatarBase64 || '';
        const saveRes = await apiFetch(`/api/auth`, {
            method: 'POST',
            body: JSON.stringify(updateObj)
        });

        Object.assign(currentAccountData, updateObj);
        if (saveRes?.profile?.avatar !== undefined) {
            currentAccountData.avatar = saveRes.profile.avatar;
            pendingAvatarBase64 = saveRes.profile.avatar || null;
            pendingAvatarPreviewUrl = saveRes.profile.avatar || null;
            pendingAvatarChanged = false;
        } else if (avatarChanged) {
            currentAccountData.avatar = pendingAvatarPreviewUrl || '';
            pendingAvatarBase64 = currentAccountData.avatar || null;
            pendingAvatarChanged = false;
        }

        const nextAv = safeAvatarUrl(currentAccountData.avatar || '');
        syncStoredSessions({
            ...(authSession || {}),
            displayName: updateObj.displayName,
            pfp: nextAv,
            avatar: nextAv,
            chatColor: updateObj.chatColor,
            nameColor: updateObj.nameColor
        });

        showToast("Profile updated!");
        loadDashboard();
    } catch (err) {
        showAlert(err.message || "Failed to save profile.");
    } finally {
        setButtonLoading('saveProfileBtn', false);
    }
}

function openUsernameModal() {
    const lastChange = currentAccountData.lastUsernameChange || 0;
    const timeSince = Date.now() - lastChange;
    const warnText = document.getElementById('usernameCooldownText');

    if (timeSince < SEVEN_DAYS_MS) {
        const daysLeft = Math.ceil((SEVEN_DAYS_MS - timeSince) / (1000 * 60 * 60 * 24));
        warnText.textContent = `Cooldown active. Change available in ${daysLeft} day(s).`;
        warnText.style.display = 'block';
    } else {
        warnText.style.display = 'none';
        document.getElementById('newUsernameInput').value = '';
        openPopup('changeUsernameModal');
    }
}

async function executeUsernameChange() {
    let newName = document.getElementById('newUsernameInput').value.replace(/ /g, '_').trim();
    if (newName.length < 3 || newName.length > 20) return showAlert("3-20 characters required.");
    if (!/^[a-zA-Z0-9_.-]{3,20}$/.test(newName) || newName.includes('..') || newName.startsWith('.') || newName.endsWith('.')) {
        return showAlert("Letters, numbers, underscores, dashes, and single dots only.");
    }
    if (newName === authSession.username) return showAlert("That is already your username.");

    setButtonLoading('confirmUsernameBtn', true);
    try {
        await apiFetch(`/api/auth`, {
            method: 'POST',
            body: JSON.stringify({ action: 'changeUsername', newUsername: newName })
        });

        syncStoredSessions({ ...(authSession || {}), username: newName });

        closePopup('changeUsernameModal'); showToast("Username changed!");
        fetchCloudProfile();
    } catch (err) {
        showAlert(err.message || "Error changing username.");
    } finally {
        setButtonLoading('confirmUsernameBtn', false);
    }
}

async function changePassword() {
    const cp = document.getElementById('secCurrentPass').value, np = document.getElementById('secNewPass').value, cnp = document.getElementById('secConfirmPass').value;
    if (!cp || !np || !cnp) return showAlert("All fields required.");
    if (np.length < 6) return showAlert("New password min 6 characters.");
    if (np !== cnp) return showAlert("Passwords do not match.");
    
    setButtonLoading('updatePasswordBtn', true);
    try {
        await apiFetch(`/api/auth`, {
            method: 'POST',
            body: JSON.stringify({ action: 'changePassword', currentPassword: cp, newPassword: np })
        });
        
        document.getElementById('secCurrentPass').value = ''; document.getElementById('secNewPass').value = ''; document.getElementById('secConfirmPass').value = '';
        showToast("Password updated successfully.");
    } catch(err) { 
        showAlert(err.message || "Error changing password."); 
    } finally {
        setButtonLoading('updatePasswordBtn', false);
    }
}

async function loadSessions() {
    const container = document.getElementById('sessionsListContainer');
    container.innerHTML = `<div style="text-align:center; color:var(--fg2); padding: 20px;">Loading sessions...</div>`;
    
    try {
        const data = await apiFetch(`/api/auth`, {
            method: 'POST',
            body: JSON.stringify({ action: 'getSessions' })
        });
        container.innerHTML = '';
        
        if (!data.sessions || Object.keys(data.sessions).length === 0) {
            container.innerHTML = `<div style="text-align:center; color:var(--fg2); padding: 20px;">No active sessions found.</div>`;
            return;
        }

        const freshSessionId = localStorage.getItem('session_id');

        for (const [sid, sData] of Object.entries(data.sessions)) {
            const isCurrent = sid === freshSessionId;
            const lastActive = new Date(sData.lastActive).toLocaleString();

            const card = document.createElement('div');
            card.className = `session-card ${isCurrent ? 'current' : ''}`;

            const info = document.createElement('div');
            info.className = 'session-info';
            const title = document.createElement('strong');
            title.textContent = isCurrent ? 'This Device' : 'Other Device';
            const timeSpan = document.createElement('span');
            timeSpan.textContent = `Last Active: ${lastActive}`;
            info.append(title, timeSpan);
            card.appendChild(info);

            if (!isCurrent) {
                const btn = document.createElement('button');
                btn.className = 'btn sec';
                btn.style.cssText = 'width:auto; margin:0; padding:6px 12px; font-size:16px;';
                btn.textContent = 'Revoke';
                btn.addEventListener('click', () => revokeSession(sid));
                card.appendChild(btn);
            } else {
                const badge = document.createElement('span');
                badge.style.cssText = 'color:var(--red); font-weight:bold;';
                badge.textContent = 'Active';
                card.appendChild(badge);
            }

            container.appendChild(card);
        }
    } catch(err) {
        container.innerHTML = `<div style="text-align:center; color:#ff3333; padding: 20px;">Failed to load sessions.</div>`;
    }
}

async function revokeSession(sid) {
    if(!confirm("Are you sure you want to log out this device?")) return;
    try {
        await apiFetch(`/api/auth`, {
            method: 'POST',
            body: JSON.stringify({ action: 'revokeSession', sessionId: sid })
        });
        showToast("Session revoked.");
        loadSessions();
    } catch(err) {
        showAlert("Failed to revoke session.");
    }
}

async function exportData() {
    setButtonLoading('exportDataBtn', true, "Preparing Data...");
    try {
        const data = await apiFetch(`/api/export-data`);
        
        const zip = new JSZip();
        zip.file("profile.json", JSON.stringify(data.profile, null, 2));
        if (data.messages) zip.file("messages.json", JSON.stringify(data.messages, null, 2));
        if (data.game_saves) zip.file("game_saves.json", JSON.stringify(data.game_saves, null, 2));
        
        const content = await zip.generateAsync({ type: "blob" });
        const a = document.createElement('a');
        a.href = URL.createObjectURL(content);
        a.download = `bsms_export_${authSession.username}.zip`;
        a.click();
        
        showToast("Export complete.");
    } catch(err) {
        showAlert("Failed to export data.");
    } finally {
        setButtonLoading('exportDataBtn', false, "Request Data Export");
    }
}

function verifyAccountDeletion() {
    const iu = document.getElementById('delAuthUser').value.trim(), ip = document.getElementById('delAuthPass').value.trim();
    if (iu !== authSession.username) return showAlert("Incorrect username.");
    if (!ip) return showAlert("Password is required.");

    closePopup('deleteAccountModal');
    
    deleteTimer = 10;
    document.getElementById('deleteCountdownDisplay').textContent = deleteTimer;
    openPopup('deleteCountdownModal');
    deleteInterval = setInterval(() => {
        deleteTimer--; document.getElementById('deleteCountdownDisplay').textContent = deleteTimer;
        if (deleteTimer <= 0) { clearInterval(deleteInterval); executeFinalDeletion(ip); }
    }, 1000);
}

function cancelDeletion() {
    if (deleteInterval) clearInterval(deleteInterval);
    closePopup('deleteCountdownModal'); 
    document.getElementById('delAuthUser').value = ''; document.getElementById('delAuthPass').value = '';
    showToast("Deletion Canceled.");
}

async function executeFinalDeletion(password) {
    showAction("Deleting account...");
    try {
        await apiFetch(`/api/auth`, {
            method: 'POST',
            body: JSON.stringify({ action: 'deleteAccount', password })
        });
        
        closePopup('deleteCountdownModal');
        localStorage.removeItem(SESSION_KEY);
        localStorage.removeItem('bsms_session');
        authSession = null;
        showAlert("Account successfully deleted.");
        setTimeout(() => window.location.hash = '#login', 1500);
    } catch (err) { 
        hideAction();
        closePopup('deleteCountdownModal'); 
        showAlert(err.message || "Failed to delete account. Incorrect password?"); 
    }
}

// Add Enter listeners
document.getElementById('authUsername').addEventListener('keydown', e => { if(e.key === 'Enter') document.getElementById('authPassword').focus(); });
document.getElementById('authPassword').addEventListener('keydown', e => { if(e.key === 'Enter') handleAuth(); });

setTimeout(init, 300);
