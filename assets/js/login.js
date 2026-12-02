/**
 * ICT EASY LEARNING - NEUMORPHIC AUTH SCRIPT (login.js)
 * Handles authentic login, registration, password reset, avatar uploads, and sessions
 * Seamlessly integrates with Node.js Express & MongoDB backend (port 5000 / Live Server / GitHub Pages)
 */

let uploadedAvatarDataUrl = '';

/**
 * বাংলা ও ইংরেজি সংখ্যার স্বাভাবিক রূপান্তরকারী হেল্পার
 * (যেমন: মোবাইল নম্বর '০১৭...' বা পাসওয়ার্ড '১২৩৪' যাতে ইংরেজি '017...', '1234' এর সাথে হুবহু মিলে)
 */
function normalizeBanglaDigits(str) {
    if (!str && str !== 0) return '';
    const bn = ['০', '১', '২', '৩', '৪', '৫', '৬', '৭', '৮', '৯'];
    return String(str).replace(/[০-৯]/g, d => bn.indexOf(d)).trim();
}
window.normalizeBanglaDigits = normalizeBanglaDigits;

document.addEventListener('DOMContentLoaded', () => {
    initAuthTabs();
    initPasswordToggles();
    initAvatarUpload();
    initInputClearListeners();
    checkExistingSession();
    checkServerConnectionStatus();
});

/**
 * ব্যাকএন্ড এপিআই বেস URL নির্ধারণ
 * লাইভ সার্ভার (৫৫০০), লোকালহোস্ট (৩০০০/৫০০), ফাইল বা গিটহাব পেজ সব জায়গা থেকেই ব্যাকএন্ড যুক্ত থাকবে
 */
const CLOUD_AUTH_API_URL = 'https://hscict.onrender.com';

async function fetchJsonWithTimeout(url, options = {}, timeoutMs = 25000) {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), timeoutMs);
    try {
        const response = await fetch(url, { ...options, signal: controller.signal });
        const data = await response.json().catch(() => null);
        return { response, data };
    } finally {
        clearTimeout(timeoutId);
    }
}

function getAuthApiBaseUrl() {
    // ১. কাস্টম লাইভ ব্যাকএন্ড URL (যদি কনফিগার করা থাকে)
    const liveApi = localStorage.getItem('ICT_LIVE_API_URL');
    if (liveApi && liveApi.trim() !== '') {
        return liveApi.trim().replace(/\/+$/, '');
    }

    // ২. গ্লোবাল BACKEND_URL যদি api.js থেকে সেট থাকে
    if (window.BACKEND_URL && window.BACKEND_URL.trim() !== '') {
        return window.BACKEND_URL.trim().replace(/\/+$/, '');
    }

    // ৩. ব্যাকএন্ড সার্ভার পোর্ট (৫০০০ বা ১০০০০) থেকে সরাসরি ব্রাউজ করলে রিলেটিভ রুট ''
    if (window.location.port === '5000' || window.location.port === '10000' || (window.location.origin && (window.location.origin.includes(':5000') || window.location.origin.includes(':10000')))) {
        return '';
    }

    const hostname = window.location.hostname;

    // ৪. লোকাল নেটওয়ার্ক আইপি (মোবাইল ব্রাউজিং: 192.168.x.x, 10.x.x.x, 172.x.x.x)
    if (/^(192\.168\.|10\.|172\.(1[6-9]|2[0-9]|3[0-1])\.)/.test(hostname)) {
        return `${window.location.protocol}//${hostname}:5000`;
    }

    // ৫. লোকালহোস্ট বা লাইভ সার্ভার (e.g. 127.0.0.1:5500, localhost:3000, localhost:5173 ইত্যাদি)
    if (hostname === 'localhost' || hostname === '127.0.0.1') {
        return 'http://localhost:5000';
    }

    // ৬. ফাইল সিস্টেম (file:///)
    if (window.location.protocol === 'file:') {
        return 'https://hscict.onrender.com';
    }

    // ৭. গিটহাব পেজ - ডিফল্ট লাইভ Render ব্যাকএন্ড ব্যবহার করবে
    if (window.location.host.includes('github.io')) {
        return 'https://hscict.onrender.com';
    }

    // ৮. যদি কোনো লাইভ ডোমেইনে থাকে (যেমন onrender.com বা অন্য কোনো হোস্টিং)
    if (window.location.protocol.startsWith('http') && window.location.origin) {
        return window.location.origin;
    }

    return 'https://hscict.onrender.com';
}
window.getAuthApiBaseUrl = getAuthApiBaseUrl;

// ==========================================
// ক্লাউড একাউন্ট সিঙ্ক হেল্পার (Cross-Device Cloud Sync via keyvalue.immanuel.co)
// ==========================================
const CLOUD_KV_APPKEY = 'nxr3z06b';

function b64UrlEncode(str) {
    try {
        return btoa(unescape(encodeURIComponent(str)))
            .replace(/\+/g, '-')
            .replace(/\//g, '_')
            .replace(/=+$/, '');
    } catch(e) {
        return '';
    }
}

function b64UrlDecode(str) {
    try {
        let base64 = str.replace(/-/g, '+').replace(/_/g, '/');
        while (base64.length % 4) base64 += '=';
        return decodeURIComponent(escape(atob(base64)));
    } catch(e) {
        return '';
    }
}

function normalizeAccountIdentifier(str) {
    if (!str) return '';
    let s = normalizeBanglaDigits(String(str)).toLowerCase().trim();
    const digitsOnly = s.replace(/\D/g, '');
    if (digitsOnly.length >= 10) {
        if (digitsOnly.startsWith('8801')) return digitsOnly.substring(2);
        return digitsOnly;
    }
    return s;
}
window.normalizeAccountIdentifier = normalizeAccountIdentifier;

async function saveAccountToCloud(accountObj) {
    try {
        if (!accountObj) return false;
        const iden = accountObj.emailOrNumber || accountObj.email || '';
        if (!iden) return false;

        const payload = {
            action: 'save_account',
            emailOrNumber: String(iden).trim(),
            password: String(accountObj.password || '').trim(),
            name: String(accountObj.name || '').trim(),
            college: accountObj.college || 'এইচএসসি পরীক্ষার্থী',
            hscYear: accountObj.hscYear || 'HSC 2026',
            points: accountObj.points !== undefined ? accountObj.points : 25,
            avatar: accountObj.avatar || '',
            testsCompleted: accountObj.testsCompleted || 0,
            timestamp: Date.now()
        };

        const res = await fetch('https://ntfy.sh/ict_easy_learning_accounts_v1', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload),
            mode: 'cors'
        });
        return res.ok;
    } catch(err) {
        console.warn('saveAccountToCloud error:', err);
        return false;
    }
}
window.saveAccountToCloud = saveAccountToCloud;

async function fetchAccountFromCloud(emailOrNumber) {
    try {
        const cleanTarget = normalizeAccountIdentifier(emailOrNumber);
        if (!cleanTarget) return null;

        const res = await fetch('https://ntfy.sh/ict_easy_learning_accounts_v1/json?poll=1&since=all', {
            cache: 'no-cache',
            mode: 'cors'
        });
        if (!res.ok) return null;

        const text = await res.text();
        const lines = text.trim().split('\n');
        let matched = null;

        let localAccounts = [];
        try {
            localAccounts = JSON.parse(localStorage.getItem('ict_registered_accounts') || '[]');
        } catch(e) {}

        for (let i = lines.length - 1; i >= 0; i--) {
            try {
                const item = JSON.parse(lines[i]);
                if (item.message) {
                    const acc = typeof item.message === 'string' ? JSON.parse(item.message) : item.message;
                    if (acc && acc.emailOrNumber) {
                        const accKey = normalizeAccountIdentifier(acc.emailOrNumber);
                        const existingIdx = localAccounts.findIndex(l => normalizeAccountIdentifier(l.emailOrNumber) === accKey);
                        if (existingIdx === -1) {
                            localAccounts.push(acc);
                        } else if (acc.password) {
                            localAccounts[existingIdx] = { ...localAccounts[existingIdx], ...acc };
                        }

                        if (!matched && accKey === cleanTarget) {
                            matched = acc;
                        }
                    }
                }
            } catch(e) {}
        }

        try {
            localStorage.setItem('ict_registered_accounts', JSON.stringify(localAccounts));
        } catch(e) {}

        return matched;
    } catch(err) {
        console.warn('fetchAccountFromCloud error:', err);
        return null;
    }
}
window.fetchAccountFromCloud = fetchAccountFromCloud;

/**
 * নিরাপদভাবে ওয়েবসাইটের হোম পেজে নিয়ে যাওয়ার হেল্পার (GitHub Pages ও Localhost উভয় ক্ষেত্রে নির্ভুল)
 */
function redirectToHome() {
    if (window.location.host.includes('github.io')) {
        const parts = window.location.pathname.split('/').filter(Boolean);
        const repo = parts.length > 0 ? parts[0] : '';
        window.location.href = repo ? `/${repo}/index.html` : '/index.html';
        return;
    }
    const isPages = window.location.pathname.includes('/pages/');
    window.location.href = isPages ? '../index.html' : 'index.html';
}
window.redirectToHome = redirectToHome;

let authAlertTimer = null;

/**
 * লগইন/ক্রিয়েট একাউন্ট বাটনের ঠিক উপরে এরর বা স্বাগত মেসেজ প্রদর্শনকারী হেল্পার
 * (ইউজার রিকোয়ারমেন্ট অনুযায়ী ৫ সেকেন্ড পর স্বয়ংক্রিয়ভাবে মুছে যাবে)
 */
function setAuthAlert(message, type = 'error', viewId = null) {
    if (authAlertTimer) {
        clearTimeout(authAlertTimer);
        authAlertTimer = null;
    }

    let targetAlert = null;
    if (viewId === 'signup' || (!viewId && document.getElementById('signupView')?.classList.contains('active'))) {
        targetAlert = document.getElementById('signupAuthAlert');
    } else if (viewId === 'forgot' || (!viewId && document.getElementById('forgotView')?.classList.contains('active'))) {
        targetAlert = document.getElementById('forgotAuthAlert');
    } else {
        targetAlert = document.getElementById('loginAuthAlert');
    }

    if (!targetAlert) {
        showToast(message, type);
        return;
    }

    if (!message) {
        targetAlert.style.display = 'none';
        targetAlert.innerHTML = '';
        targetAlert.className = 'auth-inline-alert';
        return;
    }

    let icon = '<i class="fa-solid fa-circle-exclamation"></i>';
    if (type === 'success') {
        icon = '<i class="fa-solid fa-circle-check"></i>';
    } else if (type === 'info') {
        icon = '<i class="fa-solid fa-circle-info"></i>';
    }

    targetAlert.className = `auth-inline-alert ${type}`;
    targetAlert.innerHTML = `${icon}<span>${message}</span>`;
    targetAlert.style.display = 'flex';

    // ব্যবহারকারীর দৃষ্টি আকর্ষণের জন্য সুন্দর স্মুথ স্ক্রোল
    targetAlert.scrollIntoView({ behavior: 'smooth', block: 'nearest' });

    // ৫ সেকেন্ড পর স্বয়ংক্রিয়ভাবে মেসেজ চলে যাবে (Auto dismiss after 5s)
    authAlertTimer = setTimeout(() => {
        clearAuthAlerts();
    }, 5000);
}
window.setAuthAlert = setAuthAlert;

/**
 * সকল ইনলাইন অ্যালার্ট মুছে ফেলা
 */
function clearAuthAlerts() {
    ['loginAuthAlert', 'signupAuthAlert', 'forgotAuthAlert'].forEach(id => {
        const el = document.getElementById(id);
        if (el) {
            el.style.display = 'none';
            el.innerHTML = '';
            el.className = 'auth-inline-alert';
        }
    });
}
window.clearAuthAlerts = clearAuthAlerts;

/**
 * ইনপুটে টাইপ করার সাথে সাথে পূর্ববর্তী এরর মেসেজ স্বয়ংক্রিয়ভাবে মুছে যাওয়ার ব্যবস্থা
 */
function initInputClearListeners() {
    document.querySelectorAll('.neumorphic-input').forEach(input => {
        input.addEventListener('input', () => {
            clearAuthAlerts();
        });
    });
}

/**
 * ভিউ সুইচিং (Login <-> Create Account <-> Forgot Password)
 */
function initAuthTabs() {
    const hash = window.location.hash.toLowerCase();
    if (hash === '#signup' || hash === '#register') {
        switchAuthView('signup');
    } else if (hash === '#forgot' || hash === '#reset') {
        switchAuthView('forgot');
    } else {
        switchAuthView('login');
    }

    window.addEventListener('hashchange', () => {
        const h = window.location.hash.toLowerCase();
        if (h === '#signup' || h === '#register') {
            switchAuthView('signup');
        } else if (h === '#forgot' || h === '#reset') {
            switchAuthView('forgot');
        } else {
            switchAuthView('login');
        }
    });
}

function switchAuthView(viewName) {
    clearAuthAlerts();

    const loginView = document.getElementById('loginView');
    const signupView = document.getElementById('signupView');
    const forgotView = document.getElementById('forgotView');

    if (!loginView || !signupView) return;

    // Reset all views
    loginView.classList.remove('active');
    signupView.classList.remove('active');
    if (forgotView) forgotView.classList.remove('active');

    if (viewName === 'signup') {
        signupView.classList.add('active');
        window.location.hash = 'signup';
        setTimeout(() => document.getElementById('signupFullName')?.focus(), 150);
    } else if (viewName === 'forgot') {
        if (forgotView) forgotView.classList.add('active');
        window.location.hash = 'forgot';
        setTimeout(() => document.getElementById('forgotEmailOrNumber')?.focus(), 150);
    } else {
        loginView.classList.add('active');
        window.location.hash = 'login';
        setTimeout(() => document.getElementById('loginEmailOrNumber')?.focus(), 150);
    }
}
window.switchAuthView = switchAuthView;

/**
 * পাসওয়ার্ড লুকানো/দেখানোর আইকন টগল
 */
function initPasswordToggles() {
    document.querySelectorAll('.password-toggle-btn').forEach(btn => {
        btn.addEventListener('click', function(e) {
            e.preventDefault();
            const targetId = this.getAttribute('data-target');
            const input = document.getElementById(targetId);
            if (!input) return;

            const icon = this.querySelector('i');
            if (input.type === 'password') {
                input.type = 'text';
                if (icon) {
                    icon.classList.remove('fa-eye');
                    icon.classList.add('fa-eye-slash');
                }
            } else {
                input.type = 'password';
                if (icon) {
                    icon.classList.remove('fa-eye-slash');
                    icon.classList.add('fa-eye');
                }
            }
        });
    });
}

/**
 * ছবি আপলোড ও প্রিভিউ (ইনসেট সার্কেলের ভেতরে ক্লিক করলেই ফাইল পিকার ওপেন হবে)
 * স্বয়ংক্রিয়ভাবে ক্যানভাসে ২৪০x২৪০ সাইজে অপ্টিমাইজড করে যাতে সহজে সেভ হয়
 */
function initAvatarUpload() {
    const avatarInput = document.getElementById('signupAvatarInput');
    const avatarSocket = document.getElementById('signupAvatarSocket');
    const avatarPreview = document.getElementById('signupAvatarPreview');
    const defaultIcon = document.getElementById('signupDefaultIcon');

    if (!avatarInput || !avatarSocket) return;

    avatarSocket.addEventListener('click', (e) => {
        if (e.target !== avatarInput) {
            avatarInput.click();
        }
    });

    avatarInput.addEventListener('change', function(e) {
        const file = e.target.files && e.target.files[0];
        if (!file) return;

        // সাইজ চেক (১০ মেগাবাইট পর্যন্ত অনুমোদিত)
        if (file.size > 10 * 1024 * 1024) {
            setAuthAlert('ছবির সাইজ সর্বোচ্চ ১০ মেগাবাইট হতে পারবে!', 'error', 'signup');
            return;
        }

        const reader = new FileReader();
        reader.onload = function(evt) {
            const rawDataUrl = evt.target.result;
            const img = new Image();
            img.onload = function() {
                try {
                    // সুন্দর সেন্টার ক্রপিং এবং অপ্টিমাইজেশন
                    const canvas = document.createElement('canvas');
                    const targetSize = 240;
                    canvas.width = targetSize;
                    canvas.height = targetSize;
                    const ctx = canvas.getContext('2d');

                    const minSide = Math.min(img.width, img.height);
                    const startX = (img.width - minSide) / 2;
                    const startY = (img.height - minSide) / 2;

                    ctx.drawImage(img, startX, startY, minSide, minSide, 0, 0, targetSize, targetSize);
                    uploadedAvatarDataUrl = canvas.toDataURL('image/jpeg', 0.88);
                } catch(canvasErr) {
                    uploadedAvatarDataUrl = rawDataUrl;
                }

                if (avatarPreview && defaultIcon) {
                    avatarPreview.src = uploadedAvatarDataUrl;
                    avatarPreview.style.display = 'block';
                    defaultIcon.style.display = 'none';
                }
                setAuthAlert('প্রোফাইল ছবি সফলভাবে যুক্ত হয়েছে!', 'info', 'signup');
            };
            img.onerror = function() {
                uploadedAvatarDataUrl = rawDataUrl;
                if (avatarPreview && defaultIcon) {
                    avatarPreview.src = uploadedAvatarDataUrl;
                    avatarPreview.style.display = 'block';
                    defaultIcon.style.display = 'none';
                }
            };
            img.src = rawDataUrl;
        };
        reader.readAsDataURL(file);
    });
}

/**
 * রেজিস্টার / অ্যাকাউন্ট তৈরি হ্যান্ডলার (ডাটাবেজ ও ব্যাকএন্ডে সরাসরি সংরক্ষণ)
 */
async function handleCreateAccount(e) {
    if (e) e.preventDefault();
    clearAuthAlerts();

    const fullName = (document.getElementById('signupFullName')?.value || '').trim();
    const emailOrNumber = (document.getElementById('signupEmailOrNumber')?.value || '').trim();
    const collegeName = (document.getElementById('signupCollegeName')?.value || '').trim();
    const hscYear = (document.getElementById('signupHscYear')?.value || '').trim();
    const password = (document.getElementById('signupPassword')?.value || '').trim();
    const confirmPassword = (document.getElementById('signupConfirmPassword')?.value || '').trim();

    if (!fullName) {
        setAuthAlert('দয়া করে আপনার সম্পূর্ণ নাম লিখুন', 'error', 'signup');
        document.getElementById('signupFullName')?.focus();
        return;
    }

    if (!emailOrNumber) {
        setAuthAlert('ইমেইল অথবা মোবাইল নম্বর লিখুন', 'error', 'signup');
        document.getElementById('signupEmailOrNumber')?.focus();
        return;
    }

    if (!password) {
        setAuthAlert('একটি পাসওয়ার্ড প্রদান করুন', 'error', 'signup');
        document.getElementById('signupPassword')?.focus();
        return;
    }

    if (password.length < 4) {
        setAuthAlert('পাসওয়ার্ড কমপক্ষে ৪ অক্ষরের হতে হবে', 'error', 'signup');
        document.getElementById('signupPassword')?.focus();
        return;
    }

    if (password !== confirmPassword) {
        setAuthAlert('পাসওয়ার্ড এবং কনফার্ম পাসওয়ার্ড মিলছে না!', 'error', 'signup');
        document.getElementById('signupConfirmPassword')?.focus();
        return;
    }

    // ডিফল্ট বা ইউজার আপলোডকৃত ছবি
    const defaultAvatar = 'https://images.unsplash.com/photo-1535713875002-d1d0cf377fde?auto=format&fit=crop&w=200&q=80';
    const finalAvatar = uploadedAvatarDataUrl || defaultAvatar;

    const normEmailOrNumber = emailOrNumber.includes('@') 
        ? emailOrNumber.toLowerCase().trim() 
        : normalizeBanglaDigits(emailOrNumber).replace(/[\s\-\(\)\+]/g, '').replace(/^880/, '0');
    const normPass = normalizeBanglaDigits(password);

    const payload = {
        name: fullName,
        emailOrNumber: normEmailOrNumber,
        college: collegeName || 'এইচএসসি পরীক্ষার্থী',
        hscYear: hscYear || 'HSC 2026',
        password: normPass,
        avatar: finalAvatar
    };

    const submitBtn = document.querySelector('#signupView button[type="submit"]');
    if (submitBtn) {
        submitBtn.disabled = true;
        submitBtn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> অ্যাকাউন্ট তৈরি হচ্ছে...';
    }

    let backendSuccess = false;
    let savedUser = null;
    const baseUrl = getAuthApiBaseUrl();

    // ১. ব্যাকএন্ডে রেজিস্ট্রেশন রিকোয়েস্ট পাঠানো (Render cold start এর জন্য ২৫ সেকেন্ড টাইমআউট)
    try {
        const { response, data } = await fetchJsonWithTimeout(`${baseUrl}/api/auth/register`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload)
        }, 25000);

        if (!response.ok) {
            const errorMsg = (data && data.message) || 'এই ইমেইল বা নম্বর দিয়ে ইতিমধ্যে একাউন্ট রয়েছে!';
            setAuthAlert(errorMsg, 'error', 'signup');
            if (submitBtn) {
                submitBtn.disabled = false;
                submitBtn.innerText = 'CREATE ACCOUNT';
            }
            return; // ডুপ্লিকেট বা ভ্যালিডেশন এরর হলে বন্ধ করবে
        }

        if (data && data.success) {
            backendSuccess = true;
            savedUser = data.user;
            if (data.token) localStorage.setItem('ict_auth_token', data.token);
        }
    } catch (netErr) {
        console.warn('Backend register request failed or timed out, trying cloud fallback:', netErr.message);
    }

    // ১.১ যদি পিসি localhost থেকে একাউন্ট খোলা হয়, তাহলে ক্লাউড সার্ভারেও (Render) সিঙ্ক করা যাতে মোবাইল থেকেও লগইন করা যায়
    if (baseUrl !== CLOUD_AUTH_API_URL) {
        try {
            const { response: cloudRes, data: cloudData } = await fetchJsonWithTimeout(`${CLOUD_AUTH_API_URL}/api/auth/register`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(payload)
            }, 15000);
            if (!backendSuccess && cloudRes && cloudRes.ok && cloudData && cloudData.success) {
                backendSuccess = true;
                savedUser = cloudData.user;
                if (cloudData.token) localStorage.setItem('ict_auth_token', cloudData.token);
            }
        } catch (cloudSyncErr) {
            console.warn('Cloud mirror registration skipped/offline:', cloudSyncErr.message);
        }
    }

    // ২. লোকাল রেজিস্ট্রি আপডেট (GitHub Pages ও অফলাইন ফলব্যাক)
    let accounts = [];
    try {
        accounts = JSON.parse(localStorage.getItem('ict_registered_accounts') || '[]');
    } catch (err) { accounts = []; }

    // যদি ব্যাকএন্ড অফলাইনে থাকে তবে লোকাল ডুপ্লিকেট চেক
    if (!backendSuccess) {
        const existing = accounts.find(a => normalizeAccountIdentifier(a.emailOrNumber || a.email || '') === normEmailOrNumber);
        if (existing) {
            setAuthAlert('এই ইমেইল বা নম্বর দিয়ে ইতিমধ্যে অ্যাকাউন্ট রয়েছে! অনুগ্রহ করে লগইন করুন।', 'error', 'signup');
            if (submitBtn) {
                submitBtn.disabled = false;
                submitBtn.innerText = 'CREATE ACCOUNT';
            }
            return;
        }
    }

    // স্টুডেন্ট প্রোফাইল অবজেক্ট তৈরি
    const profile = {
        name: (savedUser && savedUser.name) || fullName,
        email: (savedUser && savedUser.emailOrNumber) || normEmailOrNumber,
        emailOrNumber: (savedUser && savedUser.emailOrNumber) || normEmailOrNumber,
        college: (savedUser && savedUser.college) || payload.college,
        hsc_batch: (savedUser && savedUser.hscYear) || payload.hscYear,
        batch: (savedUser && savedUser.hscYear) || payload.hscYear,
        hscYear: (savedUser && savedUser.hscYear) || payload.hscYear,
        avatar: (savedUser && savedUser.avatar) || finalAvatar,
        points: (savedUser && savedUser.points !== undefined) ? savedUser.points : 25,
        testsCompleted: (savedUser && savedUser.testsCompleted) || 0,
        isCurrentUser: true
    };

    localStorage.setItem('ict_student_profile', JSON.stringify(profile));
    localStorage.setItem('ict_is_logged_in', 'true');

    // লোকাল অ্যাকাউন্টেও সংরক্ষণ
    accounts = accounts.filter(a => normalizeAccountIdentifier(a.emailOrNumber || a.email || '') !== normEmailOrNumber);
    accounts.push({
        name: profile.name,
        emailOrNumber: normEmailOrNumber,
        college: profile.college,
        hscYear: profile.hscYear,
        password: normPass,
        avatar: profile.avatar
    });
    localStorage.setItem('ict_registered_accounts', JSON.stringify(accounts));

    // ৩. ক্লাউড কেভি ডাটাবেজে একাউন্ট সিঙ্ক (যেকোনো ডিভাইস থেকে যেন সরাসরি লগইন করা যায়)
    try {
        await saveAccountToCloud({
            name: profile.name,
            emailOrNumber: emailOrNumber,
            college: profile.college,
            hscYear: profile.hscYear,
            password: password,
            avatar: profile.avatar,
            points: profile.points,
            testsCompleted: profile.testsCompleted
        });
    } catch(cErr) {
        console.warn('Cloud sync error on registration:', cErr);
    }

    // বাটনের ঠিক উপরে স্বাগত মেসেজ প্রদর্শন
    if (backendSuccess) {
        setAuthAlert(`স্বাগতম, ${fullName}! অ্যাকাউন্ট সফলভাবে তৈরি হয়েছে এবং সার্ভারে জমা হয়েছে।`, 'success', 'signup');
    } else {
        const isLive = localStorage.getItem('ICT_LIVE_API_URL');
        const hint = isLive ? 'সার্ভার অফলাইন হওয়ায় ডিভাইসে সেভ হয়েছে।' : 'সার্ভার অফলাইন থাকায় ডিভাইসে সেভ হয়েছে। অন্য ফোনে পেতে সার্ভার কানেক্ট করুন।';
        setAuthAlert(`স্বাগতম, ${fullName}! অ্যাকাউন্ট তৈরি হয়েছে (${hint})`, 'success', 'signup');
    }

    if (submitBtn) {
        submitBtn.innerHTML = '<i class="fa-solid fa-circle-check"></i> সফল হয়েছে!';
    }

    // ব্যবহারকারী যাতে স্বাগত মেসেজ দেখতে পান তাই ১.২ সেকেন্ড পর রিডাইরেক্ট
    setTimeout(() => {
        redirectToHome();
    }, 1200);
}
window.handleCreateAccount = handleCreateAccount;

/**
 * লগইন হ্যান্ডলার (যাচাইকরণ ব্যতীত কোনো ইউজার প্রবেশ করতে পারবে না)
 */
async function handleLogin(e) {
    if (e) e.preventDefault();
    clearAuthAlerts();

    const emailOrNumber = (document.getElementById('loginEmailOrNumber')?.value || '').trim();
    const password = (document.getElementById('loginPassword')?.value || '').trim();
    const rememberMe = document.getElementById('loginRememberMe')?.checked;

    if (!emailOrNumber) {
        setAuthAlert('ইমেইল অথবা মোবাইল নম্বর লিখুন', 'error', 'login');
        document.getElementById('loginEmailOrNumber')?.focus();
        return;
    }

    if (!password) {
        setAuthAlert('পাসওয়ার্ড লিখুন', 'error', 'login');
        document.getElementById('loginPassword')?.focus();
        return;
    }

    const submitBtn = document.querySelector('#loginView button[type="submit"]');
    if (submitBtn) {
        submitBtn.disabled = true;
        submitBtn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> যাচাই হচ্ছে...';
    }

    let loggedInUser = null;
    let backendErrorMsg = '';
    const baseUrl = getAuthApiBaseUrl();

    const normInput = emailOrNumber.includes('@') 
        ? emailOrNumber.toLowerCase().trim() 
        : normalizeBanglaDigits(emailOrNumber).replace(/[\s\-\(\)\+]/g, '').replace(/^880/, '0');
    const normPass = normalizeBanglaDigits(password);

    // ১. ব্যাকএন্ডের মাধ্যমে অথেনটিকেশন যাচাইকরণ (Render cold start সহ ২৫ সেকেন্ড পর্যন্ত অপেক্ষা করবে)
    try {
        const { response, data } = await fetchJsonWithTimeout(`${baseUrl}/api/auth/login`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ emailOrNumber: normInput, password: normPass })
        }, 25000);

        if (response.ok && data && data.success) {
            loggedInUser = data.user;
            if (data.token) localStorage.setItem('ict_auth_token', data.token);
        } else if (response.status === 400 || response.status === 401 || (data && data.message)) {
            const msg = (data && data.message) || 'ভুল ইমেইল/নম্বর অথবা পাসওয়ার্ড!';
            // পাসওয়ার্ড ভুল হলে সরাসরি থেমে যাবে; শুধু "খুঁজে পাওয়া যায়নি" হলে ক্লাউড/অফলাইন ফলব্যাক চেক করবে
            if (msg.includes('ভুল পাসওয়ার্ড') || response.status === 401) {
                setAuthAlert(msg, 'error', 'login');
                if (submitBtn) {
                    submitBtn.disabled = false;
                    submitBtn.innerText = 'Login';
                }
                return;
            }
            backendErrorMsg = msg;
        }
    } catch (netErr) {
        console.warn('Backend login network error, checking cloud/local fallback:', netErr.message);
    }

    // ১.১ যদি পিসি localhost-এ না পাওয়া যায়, তাহলে Render ক্লাউড ব্যাকএন্ডেও চেক করবে
    if (!loggedInUser && baseUrl !== CLOUD_AUTH_API_URL) {
        try {
            const { response: cRes, data: cData } = await fetchJsonWithTimeout(`${CLOUD_AUTH_API_URL}/api/auth/login`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ emailOrNumber: normInput, password: normPass })
            }, 20000);
            if (cRes.ok && cData && cData.success) {
                loggedInUser = cData.user;
                if (cData.token) localStorage.setItem('ict_auth_token', cData.token);
                // লোকাল ব্যাকএন্ডেও সিঙ্ক করে রাখি যাতে পরবর্তীতে অফলাইন/লোকালে কাজ করে
                fetch(`${baseUrl}/api/auth/register`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ ...loggedInUser, emailOrNumber: loggedInUser.emailOrNumber || normInput, password: normPass }),
                    keepalive: true
                }).catch(() => {});
            } else if (cData && cData.message && cData.message.includes('ভুল পাসওয়ার্ড')) {
                setAuthAlert(cData.message, 'error', 'login');
                if (submitBtn) {
                    submitBtn.disabled = false;
                    submitBtn.innerText = 'Login';
                }
                return;
            }
        } catch (cErr) {}
    }

    // ২. ফলব্যাক চেক (GitHub Pages বা ডাটাবেজ students.json ও লোকাল/ক্লাউড রেজিস্ট্রি)
    if (!loggedInUser) {
        let allAccounts = [];

        // প্রথমে লোকাল স্টোরেজের একাউন্ট লোড করি
        try {
            const localAccs = JSON.parse(localStorage.getItem('ict_registered_accounts') || '[]');
            if (Array.isArray(localAccs)) allAccounts.push(...localAccs);
        } catch (err) {}

        // GitHub Pages বা অন্যান্য ডিভাইসে থাকা database/students.json থেকে একাউন্ট লোড করি
        try {
            const isPages = window.location.pathname.includes('/pages/');
            const jsonPath = isPages ? '../database/students.json' : 'database/students.json';
            const res = await fetch(jsonPath, { cache: 'no-cache' });
            if (res.ok) {
                const remoteList = await res.json();
                if (Array.isArray(remoteList)) {
                    remoteList.forEach(s => {
                        const sNum = normalizeBanglaDigits(s.emailOrNumber || s.email || '');
                        if (sNum && !allAccounts.some(a => normalizeBanglaDigits(a.emailOrNumber || a.email || '') === sNum)) {
                            allAccounts.push(s);
                        }
                    });
                }
            }
        } catch (e) {
            console.warn('students.json fallback fetch error:', e.message);
        }

        const cleanInput = (typeof normalizeAccountIdentifier === 'function') ? normalizeAccountIdentifier(emailOrNumber) : normalizeBanglaDigits(emailOrNumber).toLowerCase().trim();
        const cleanPass = normalizeBanglaDigits(password).trim();

        let matchedAccount = allAccounts.find(a => {
            const userNum = (typeof normalizeAccountIdentifier === 'function') ? normalizeAccountIdentifier(a.emailOrNumber || a.email || '') : normalizeBanglaDigits(a.emailOrNumber || a.email || '').toLowerCase().trim();
            return userNum === cleanInput || ((a.emailOrNumber || a.email || '').toLowerCase() === emailOrNumber.toLowerCase().trim());
        });

        // ৩. অন্য ডিভাইস থেকে একাউন্ট করা হলে ক্লাউড কেভি ডাটাবেজ থেকে রিয়েল-টাইম ফেচ
        if (!matchedAccount) {
            try {
                const cloudAcc = await fetchAccountFromCloud(emailOrNumber);
                if (cloudAcc && cloudAcc.password) {
                    matchedAccount = cloudAcc;
                }
            } catch(e) {}
        }

        if (!matchedAccount) {
            setAuthAlert(backendErrorMsg || 'এই ইমেইল বা নম্বর দিয়ে কোনো অ্যাকাউন্ট খুঁজে পাওয়া যায়নি! সঠিক তথ্য দিন অথবা নতুন একাউন্ট তৈরি করুন।', 'error', 'login');
            if (submitBtn) {
                submitBtn.disabled = false;
                submitBtn.innerText = 'Login';
            }
            return;
        }

        const matchedPass = normalizeBanglaDigits(matchedAccount.password || '').trim();
        const passMatches = (matchedPass === cleanPass) || (matchedPass.toLowerCase() === cleanPass.toLowerCase()) || (matchedAccount.password === password);
        if (!passMatches) {
            setAuthAlert('ভুল পাসওয়ার্ড! দয়া করে সঠিক পাসওয়ার্ড দিন অথবা Forgot Password ব্যবহার করুন।', 'error', 'login');
            if (submitBtn) {
                submitBtn.disabled = false;
                submitBtn.innerText = 'Login';
            }
            return;
        }

        loggedInUser = {
            id: matchedAccount._id || ('user_' + Date.now()),
            name: matchedAccount.name,
            emailOrNumber: matchedAccount.emailOrNumber || matchedAccount.email || normInput,
            college: matchedAccount.college || 'এইচএসসি পরীক্ষার্থী',
            hscYear: matchedAccount.hscYear || 'HSC 2026',
            avatar: matchedAccount.avatar || 'https://images.unsplash.com/photo-1535713875002-d1d0cf377fde?auto=format&fit=crop&w=200&q=80',
            points: matchedAccount.points !== undefined ? matchedAccount.points : 25,
            testsCompleted: matchedAccount.testsCompleted || 0
        };

        // ফলব্যাক থেকে রিকভার করা একাউন্টটি ব্যাকএন্ডেও স্থায়ীভাবে সিঙ্ক করে দেই যাতে পরবর্তী সব ডিভাইস সরাসরি সার্ভারে পায়
        const syncRegisterUrls = baseUrl === CLOUD_AUTH_API_URL ? [baseUrl] : [baseUrl, CLOUD_AUTH_API_URL];
        syncRegisterUrls.forEach(u => {
            fetch(`${u}/api/auth/register`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ ...loggedInUser, password: cleanPass }),
                keepalive: true
            }).catch(() => {});
        });

        // লোকাল স্টোরেজেও ক্যাশ করে রাখি যাতে পরবর্তীতে দ্রুত কাজ করে
        try {
            let cached = JSON.parse(localStorage.getItem('ict_registered_accounts') || '[]');
            if (!cached.some(c => normalizeBanglaDigits(c.emailOrNumber) === cleanInput)) {
                cached.push(matchedAccount);
                localStorage.setItem('ict_registered_accounts', JSON.stringify(cached));
            }
        } catch(e) {}
    }

    // ৩. সফল লগইন হলে প্রোফাইল সংরক্ষণ
    const profile = {
        name: loggedInUser.name,
        email: loggedInUser.emailOrNumber,
        emailOrNumber: loggedInUser.emailOrNumber,
        college: loggedInUser.college,
        hsc_batch: loggedInUser.hscYear || 'HSC 2026',
        batch: loggedInUser.hscYear || 'HSC 2026',
        hscYear: loggedInUser.hscYear || 'HSC 2026',
        avatar: loggedInUser.avatar,
        points: loggedInUser.points !== undefined ? loggedInUser.points : 25,
        testsCompleted: loggedInUser.testsCompleted || 0,
        isCurrentUser: true
    };

    localStorage.setItem('ict_student_profile', JSON.stringify(profile));
    localStorage.setItem('ict_is_logged_in', 'true');

    if (rememberMe) {
        localStorage.setItem('ict_remember_login', 'true');
    }

    // বাটনের ঠিক উপরে স্বাগত মেসেজ প্রদর্শন
    setAuthAlert(`স্বাগতম, ${profile.name}! সফলভাবে লগইন হয়েছে।`, 'success', 'login');

    if (submitBtn) {
        submitBtn.innerHTML = '<i class="fa-solid fa-circle-check"></i> সফল হয়েছে!';
    }

    // ১.২ সেকেন্ড পর সরাসরি হোম পেজে রিডাইরেক্ট
    setTimeout(() => {
        redirectToHome();
    }, 1200);
}
window.handleLogin = handleLogin;

/**
 * পাসওয়ার্ড রিসেট হ্যান্ডলার (Forgot Password)
 */
async function handleResetPassword(e) {
    if (e) e.preventDefault();
    clearAuthAlerts();

    const emailOrNumber = (document.getElementById('forgotEmailOrNumber')?.value || '').trim();
    const newPassword = (document.getElementById('forgotNewPassword')?.value || '').trim();
    const confirmPassword = (document.getElementById('forgotConfirmPassword')?.value || '').trim();

    if (!emailOrNumber) {
        setAuthAlert('দয়া করে নিবন্ধিত ইমেইল বা মোবাইল নম্বর দিন', 'error', 'forgot');
        document.getElementById('forgotEmailOrNumber')?.focus();
        return;
    }

    if (!newPassword) {
        setAuthAlert('নতুন পাসওয়ার্ড লিখুন', 'error', 'forgot');
        document.getElementById('forgotNewPassword')?.focus();
        return;
    }

    if (newPassword.length < 4) {
        setAuthAlert('নতুন পাসওয়ার্ড কমপক্ষে ৪ অক্ষরের হতে হবে', 'error', 'forgot');
        document.getElementById('forgotNewPassword')?.focus();
        return;
    }

    if (newPassword !== confirmPassword) {
        setAuthAlert('নতুন পাসওয়ার্ড এবং কনফার্ম পাসওয়ার্ড মিলছে না!', 'error', 'forgot');
        document.getElementById('forgotConfirmPassword')?.focus();
        return;
    }

    const submitBtn = document.querySelector('#forgotView button[type="submit"]');
    if (submitBtn) {
        submitBtn.disabled = true;
        submitBtn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> পাসওয়ার্ড রিসেট হচ্ছে...';
    }

    let resetDone = false;
    const baseUrl = getAuthApiBaseUrl();
    const normResetInput = emailOrNumber.includes('@')
        ? emailOrNumber.toLowerCase().trim()
        : normalizeBanglaDigits(emailOrNumber).replace(/[\s\-\(\)\+]/g, '').replace(/^880/, '0');
    const normNewPass = normalizeBanglaDigits(newPassword);

    // ১. ব্যাকএন্ডে রিসেট রিকোয়েস্ট পাঠানো
    try {
        const { response, data } = await fetchJsonWithTimeout(`${baseUrl}/api/auth/reset-password`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ emailOrNumber: normResetInput, newPassword: normNewPass })
        }, 25000);

        if (response.ok && data && data.success) {
            resetDone = true;
        } else if (response.status === 404 || response.status === 400 || (data && data.message)) {
            if (baseUrl !== CLOUD_AUTH_API_URL) {
                try {
                    const { response: cRes, data: cData } = await fetchJsonWithTimeout(`${CLOUD_AUTH_API_URL}/api/auth/reset-password`, {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({ emailOrNumber: normResetInput, newPassword: normNewPass })
                    }, 15000);
                    if (cRes.ok && cData && cData.success) resetDone = true;
                } catch (e) {}
            }
            if (!resetDone) {
                setAuthAlert((data && data.message) || 'কোনো অ্যাকাউন্ট পাওয়া যায়নি!', 'error', 'forgot');
                if (submitBtn) {
                    submitBtn.disabled = false;
                    submitBtn.innerText = 'RESET PASSWORD';
                }
                return;
            }
        }
    } catch (err) {
        console.warn('Backend reset password network error:', err.message);
    }

    if (resetDone && baseUrl !== CLOUD_AUTH_API_URL) {
        fetch(`${CLOUD_AUTH_API_URL}/api/auth/reset-password`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ emailOrNumber: normResetInput, newPassword: normNewPass }),
            keepalive: true
        }).catch(() => {});
    }

    // ২. লোকাল ও ক্লাউড অ্যাকাউন্ট আপডেট
    let accounts = [];
    try {
        accounts = JSON.parse(localStorage.getItem('ict_registered_accounts') || '[]');
    } catch (e) { accounts = []; }

    let targetAccount = accounts.find(a => a.emailOrNumber === emailOrNumber);
    if (!targetAccount) {
        try {
            const cloudAcc = await fetchAccountFromCloud(emailOrNumber);
            if (cloudAcc) {
                targetAccount = cloudAcc;
                accounts.push(targetAccount);
            }
        } catch(e) {}
    }

    if (!resetDone && !targetAccount) {
        setAuthAlert('এই ইমেইল বা নম্বর দিয়ে কোনো অ্যাকাউন্ট খুঁজে পাওয়া যায়নি!', 'error', 'forgot');
        if (submitBtn) {
            submitBtn.disabled = false;
            submitBtn.innerText = 'RESET PASSWORD';
        }
        return;
    }

    if (targetAccount) {
        targetAccount.password = newPassword;
        localStorage.setItem('ict_registered_accounts', JSON.stringify(accounts));
        try {
            await saveAccountToCloud(targetAccount);
        } catch(e) {}
    }

    setAuthAlert('পাসওয়ার্ড সফলভাবে পরিবর্তন হয়েছে! নতুন পাসওয়ার্ড দিয়ে লগইন করুন।', 'success', 'forgot');

    if (submitBtn) {
        submitBtn.innerHTML = '<i class="fa-solid fa-circle-check"></i> সম্পন্ন হয়েছে';
    }

    // লগইন ভিউতে ফেরত পাঠানো এবং ইমেইল প্রি-ফিল করা
    const loginEmailInput = document.getElementById('loginEmailOrNumber');
    if (loginEmailInput) loginEmailInput.value = emailOrNumber;
    const loginPassInput = document.getElementById('loginPassword');
    if (loginPassInput) {
        loginPassInput.value = '';
    }

    setTimeout(() => {
        switchAuthView('login');
        if (submitBtn) {
            submitBtn.disabled = false;
            submitBtn.innerText = 'RESET PASSWORD';
        }
    }, 1500);
}
window.handleResetPassword = handleResetPassword;

/**
 * গেস্ট হিসেবে প্রবেশ (বর্তমানে বন্ধ রাখা হয়েছে)
 */
function continueAsGuest() {
    setAuthAlert('গেস্ট মোড বন্ধ রয়েছে। দয়া করে অ্যাকাউন্ট তৈরি করে লগইন করুন।', 'error', 'login');
    return false;
}
window.continueAsGuest = continueAsGuest;

/**
 * পূর্ববর্তী সেশন চেক (যদি ইতিমধ্যে আসল অ্যাকাউন্টে লগইন থাকে)
 */
function checkExistingSession() {
    const isLoggedIn = localStorage.getItem('ict_is_logged_in') === 'true';
    let profile = null;
    try {
        profile = JSON.parse(localStorage.getItem('ict_student_profile') || 'null');
    } catch(e) {}

    const contact = profile ? String(profile.emailOrNumber || profile.email || '').trim() : '';
    const hasValidAccount = isLoggedIn && profile && contact && contact.length >= 6 && !profile.isGuest;

    if (!hasValidAccount) {
        // গেস্ট মোডের পুরনো সমস্ত ক্যাশ মুছে ফেলা যাতে কোনো অবস্থাতেই গেস্টে প্রবেশ না করা যায়
        try {
            localStorage.removeItem('ict_is_logged_in');
            localStorage.removeItem('ict_student_profile');
            localStorage.removeItem('ict_auth_token');
            localStorage.removeItem('ict_logged_in_user');
            localStorage.removeItem('ict_remember_login');
        } catch(e) {}
        return;
    }

    const params = new URLSearchParams(window.location.search);
    const forceShow = params.get('force') === 'true';

    if (hasValidAccount && !forceShow) {
        const guestFooter = document.querySelector('.auth-guest-footer');
        if (guestFooter) {
            guestFooter.innerHTML = `
                <button type="button" onclick="redirectToHome()" class="guest-link-btn" style="color: #0066FF; font-weight: 700;">
                    <i class="fa-solid fa-house"></i> আপনি ইতিমধ্যে লগইন আছেন (${escapeHtml(profile.name || 'শিক্ষার্থী')}) - হোম পেজে প্রবেশ করুন &rarr;
                </button>
            `;
        }
    }
}

/**
 * সাধারণ টোস্ট নোটিফিকেশন (যদি অতিরিক্ত নোটিফিকেশন দরকার হয়)
 */
function showToast(message, type = 'info') {
    let toast = document.getElementById('auth-toast');
    if (!toast) {
        toast = document.createElement('div');
        toast.id = 'auth-toast';
        toast.style.cssText = `
            position: fixed;
            top: 55px;
            left: 50%;
            transform: translateX(-50%) translateY(-15px);
            background: #1E293B;
            color: #FFFFFF;
            padding: 12px 24px;
            border-radius: 9999px;
            font-size: 0.92rem;
            font-weight: 600;
            box-shadow: 0 12px 30px rgba(0, 0, 0, 0.35);
            z-index: 99999999;
            opacity: 0;
            transition: all 0.35s cubic-bezier(0.16, 1, 0.3, 1);
            pointer-events: none;
            display: flex;
            align-items: center;
            gap: 10px;
            max-width: 90%;
            text-align: center;
        `;
        document.body.appendChild(toast);
    }

    let icon = '<i class="fa-solid fa-circle-info" style="color: #60A5FA; font-size: 1.1rem;"></i>';
    if (type === 'success') icon = '<i class="fa-solid fa-circle-check" style="color: #4ADE80; font-size: 1.1rem;"></i>';
    if (type === 'error') icon = '<i class="fa-solid fa-circle-exclamation" style="color: #F87171; font-size: 1.1rem;"></i>';

    toast.innerHTML = `${icon} <span>${message}</span>`;
    toast.style.opacity = '1';
    toast.style.transform = 'translateX(-50%) translateY(0)';
    toast.style.top = '55px';

    clearTimeout(window.authToastTimeout);
    window.authToastTimeout = setTimeout(() => {
        toast.style.opacity = '0';
        toast.style.transform = 'translateX(-50%) translateY(-15px)';
    }, 5000);
}

/**
 * সার্ভার সংযোগ ও লাইভ API কনফিগারেশন হেল্পার
 */
function openServerConfigModal() {
    const modal = document.getElementById('serverConfigModal');
    const input = document.getElementById('customApiUrlInput');
    if (input) {
        input.value = localStorage.getItem('ICT_LIVE_API_URL') || getAuthApiBaseUrl();
    }
    const wifiHint = document.getElementById('serverConfigWifiHint');
    if (wifiHint) {
        const mobileUrl = window.ICT_SUGGESTED_MOBILE_URL || localStorage.getItem('ICT_LAST_WIFI_URL');
        if (mobileUrl) {
            wifiHint.innerHTML = `
                <div style="background: #E0F2FE; border: 1.5px solid #BAE6FD; border-radius: 12px; padding: 10px 14px; margin-top: 12px; font-size: 0.82rem; color: #0369A1; text-align: left;">
                    <div style="font-weight: 700; margin-bottom: 4px; display: flex; align-items: center; gap: 6px;">
                        <span>📱 একই Wi-Fi থেকে ফোনে যুক্ত হতে:</span>
                    </div>
                    <div style="font-size: 0.78rem; color: #475569; margin-bottom: 6px;">মোবাইলের ব্রাউজারে এই লিংকটি সরাসরি ওপেন করুন:</div>
                    <a href="${mobileUrl}" target="_blank" style="color: #0284C7; font-weight: 800; word-break: break-all; text-decoration: underline;">${mobileUrl}</a>
                </div>
            `;
        } else {
            wifiHint.innerHTML = '';
        }
    }
    if (modal) modal.style.display = 'flex';
}
window.openServerConfigModal = openServerConfigModal;

function closeServerConfigModal() {
    const modal = document.getElementById('serverConfigModal');
    if (modal) modal.style.display = 'none';
}
window.closeServerConfigModal = closeServerConfigModal;

function saveCustomServerConfig() {
    const input = document.getElementById('customApiUrlInput');
    let url = (input ? input.value : '').trim().replace(/\/+$/, '');
    if (url) {
        localStorage.setItem('ICT_LIVE_API_URL', url);
        window.BACKEND_URL = url;
        showToast('সার্ভার URL সফলভাবে সংরক্ষণ করা হয়েছে!', 'success');
    } else {
        localStorage.removeItem('ICT_LIVE_API_URL');
        showToast('ডিফল্ট সার্ভার URL নির্ধারণ করা হয়েছে!', 'info');
    }
    closeServerConfigModal();
    checkServerConnectionStatus();
}
window.saveCustomServerConfig = saveCustomServerConfig;

function resetServerConfigToDefault() {
    localStorage.removeItem('ICT_LIVE_API_URL');
    const input = document.getElementById('customApiUrlInput');
    if (input) input.value = '';
    showToast('ডিফল্ট সেটিংসে ফিরিয়ে নেওয়া হয়েছে', 'info');
    closeServerConfigModal();
    checkServerConnectionStatus();
}
window.resetServerConfigToDefault = resetServerConfigToDefault;

async function checkServerConnectionStatus() {
    const statusDot = document.getElementById('serverStatusDot');
    const statusText = document.getElementById('serverStatusText');
    const baseUrl = getAuthApiBaseUrl();

    try {
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), 20000);
        const res = await fetch(`${baseUrl}/api/health`, { signal: controller.signal });
        clearTimeout(timeoutId);

        if (res.ok) {
            const data = await res.json().catch(() => ({}));
            if (statusDot) {
                statusDot.className = 'server-status-dot';
                statusDot.title = 'সার্ভার সচল (Online)';
            }
            if (statusText) statusText.textContent = 'সার্ভার সচল (Online)';
            if (data.suggestedMobileUrl) {
                window.ICT_SUGGESTED_MOBILE_URL = data.suggestedMobileUrl;
                window.ICT_WIFI_IPS = data.wifiIps;
                try { localStorage.setItem('ICT_LAST_WIFI_URL', data.suggestedMobileUrl); } catch(e){}
            }
            return true;
        }
    } catch (e) {}

    if (statusDot) {
        statusDot.className = 'server-status-dot offline';
        statusDot.title = 'সার্ভার অফলাইন (Offline)';
    }
    if (statusText) statusText.textContent = 'সার্ভার অফলাইন (Offline)';
    return false;
}
window.checkServerConnectionStatus = checkServerConnectionStatus;
