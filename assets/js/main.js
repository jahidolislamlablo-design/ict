/**
 * ICT EASY LEARNING - MAIN SHARED SCRIPT
 * Handles global navigation, active link states, responsive helpers, and notifications.
 */

document.addEventListener('DOMContentLoaded', () => {
    initPreventPullToRefresh();
    initNavigation();
    initGlobalHelpers();
    initHeroSlider();
    checkWebsiteAuthentication();
    autoSyncStudentProfileToBackend();
    syncGlobalHeaderUserProfile();

    updateHeaderActualHeight();
    checkFileProtocolWarning();
    if (window.IctStudyTracker) {
        window.IctStudyTracker.init();
    }
    initKatexAutoRender();
});

function initKatexAutoRender() {
    if (document.getElementById('katex-css')) return;
    const link = document.createElement('link');
    link.id = 'katex-css';
    link.rel = 'stylesheet';
    link.href = 'https://cdn.jsdelivr.net/npm/katex@0.16.11/dist/katex.min.css';
    document.head.appendChild(link);

    const script1 = document.createElement('script');
    script1.src = 'https://cdn.jsdelivr.net/npm/katex@0.16.11/dist/katex.min.js';
    script1.onload = () => {
        const script2 = document.createElement('script');
        script2.src = 'https://cdn.jsdelivr.net/npm/katex@0.16.11/dist/contrib/auto-render.min.js';
        script2.onload = () => {
            const renderAll = () => {
                if (typeof window.renderMathInElement === 'function') {
                    window.renderMathInElement(document.body, {
                        delimiters: [
                            { left: '$$', right: '$$', display: true },
                            { left: '$', right: '$', display: false }
                        ],
                        throwOnError: false
                    });
                }
            };
            renderAll();
            let timer = null;
            const observer = new MutationObserver(() => {
                clearTimeout(timer);
                timer = setTimeout(renderAll, 150);
            });
            observer.observe(document.body, { childList: true, subtree: true });
        };
        document.head.appendChild(script2);
    };
    document.head.appendChild(script1);
}

function updateHeaderActualHeight() {
    const header = document.querySelector('.site-header');
    if (header) {
        const h = Math.round(header.getBoundingClientRect().height);
        if (h > 0) {
            document.documentElement.style.setProperty('--header-actual-height', h + 'px');
        }
    }
}
window.addEventListener('resize', updateHeaderActualHeight);
window.addEventListener('scroll', updateHeaderActualHeight, { passive: true });
updateHeaderActualHeight();

function checkFileProtocolWarning() {
    if (window.location.protocol === 'file:') {
        if (document.getElementById('file-protocol-warning')) return;
        const warningDiv = document.createElement('div');
        warningDiv.id = 'file-protocol-warning';
        warningDiv.style.cssText = 'position: fixed; bottom: 24px; left: 50%; transform: translateX(-50%); background: #1E293B; color: #FFFFFF; padding: 16px 22px; border-radius: 18px; box-shadow: 0 10px 30px rgba(0,0,0,0.4); border: 2px solid #6366F1; z-index: 999999; max-width: 92%; width: 580px; font-size: 0.92rem; line-height: 1.5; display: flex; align-items: center; justify-content: space-between; gap: 16px;';
        
        let rawPath = window.location.pathname || '';
        let match = rawPath.match(/(pages\/.*|index\.html.*)$/i);
        let subPath = match ? ('/' + match[1]) : '/index.html';
        if (!subPath.startsWith('/')) subPath = '/' + subPath;
        const localhostUrl = 'http://localhost:5000' + subPath;
        
        warningDiv.innerHTML = '<div style="display: flex; align-items: flex-start; gap: 12px;"><i class="fa-solid fa-triangle-exclamation" style="color: #F59E0B; font-size: 1.4rem; margin-top: 2px;"></i><div><strong style="display: block; font-size: 1rem; color: #F8FAFC; margin-bottom: 3px;">সরাসরি ফাইল থেকে ওপেন করা হয়েছে</strong><span style="color: #CBD5E1;">ব্রাউজার সিকিউরিটির (CORS) কারণে সরাসরি ফাইল মোডে ডাটাবেজের তথ্য আসে না। সম্পূর্ণ ডাটা দেখতে লোকাল সার্ভারে প্রবেশ করুন:</span></div></div><div style="display: flex; gap: 8px; flex-shrink: 0;"><a href="' + localhostUrl + '" style="background: linear-gradient(135deg, #4F46E5, #6366F1); color: #fff; text-decoration: none; padding: 8px 16px; border-radius: 9999px; font-weight: 700; font-size: 0.85rem; display: inline-flex; align-items: center; gap: 6px; white-space: nowrap;"><i class="fa-solid fa-arrow-up-right-from-square"></i> চালু করুন</a><button type="button" onclick="this.closest(\'#file-protocol-warning\').remove()" style="background: transparent; border: none; color: #94A3B8; font-size: 1.2rem; cursor: pointer; padding: 4px;">&times;</button></div>';
        document.body.appendChild(warningDiv);
    }
}

/**
 * সক্রিয় নেভিগেশন লিংক সনাক্তকরণ
 */
function initNavigation() {
    const currentPath = window.location.pathname.toLowerCase();
    
    // Desktop Nav Items
    const desktopLinks = document.querySelectorAll('.desktop-nav a');
    desktopLinks.forEach(link => {
        const href = link.getAttribute('href').toLowerCase();
        if (isPathMatch(currentPath, href)) {
            link.classList.add('active');
        } else {
            link.classList.remove('active');
        }
    });

    // Mobile Bottom Nav Items
    const mobileLinks = document.querySelectorAll('.bottom-nav .nav-item');
    mobileLinks.forEach(link => {
        const href = link.getAttribute('href').toLowerCase();
        if (isPathMatch(currentPath, href)) {
            link.classList.add('active');
        } else {
            link.classList.remove('active');
        }
    });

    // মোবাইল ও ট্যাবলেটে সক্রিয় মেনু আইটেমটি সহজে নজরে আসার জন্য অনুভূমিক অটো-স্ক্রল
    const desktopNav = document.querySelector('.desktop-nav');
    const activeDesktopLink = document.querySelector('.desktop-nav a.active');
    if (desktopNav && activeDesktopLink) {
        setTimeout(() => {
            const linkLeft = activeDesktopLink.offsetLeft;
            const linkWidth = activeDesktopLink.offsetWidth;
            const navWidth = desktopNav.clientWidth;
            desktopNav.scrollTo({
                left: linkLeft - (navWidth / 2) + (linkWidth / 2),
                behavior: 'smooth'
            });
        }, 120);
    }
}

function isPathMatch(currentPath, href) {
    if ((currentPath.endsWith('/') || currentPath.endsWith('index.html')) && (href === 'index.html' || href === './index.html' || href === '../index.html' || href === '/')) {
        return true;
    }
    const filename = href.split('/').pop().replace('.html', '');
    return filename && currentPath.includes(filename);
}

/**
 * গ্লোবাল হেল্পার ফাংশনসমূহ
 */
function initGlobalHelpers() {
    // স্মার্ট ব্যাক বাটন লজিক
    window.navigateBack = function(fallbackUrl = 'index.html') {
        if (window.history.length > 1 && document.referrer.includes(window.location.host)) {
            window.history.back();
        } else {
            window.location.href = fallbackUrl;
        }
    };

    // ইংরেজি সংখ্যাকে বাংলায় রূপান্তর
    window.toBanglaNum = function(num) {
        if (num === null || num === undefined) return '';
        const banglaDigits = {'0':'০','1':'১','2':'২','3':'৩','4':'৪','5':'৫','6':'৬','7':'৭','8':'৮','9':'৯'};
        return num.toString().replace(/\d/g, d => banglaDigits[d] || d);
    };

    // টোস্ট নোটিফিকেশন প্রদর্শন
    window.showToast = function(message, type = 'info') {
        let toastContainer = document.getElementById('toast-container');
        if (!toastContainer) {
            toastContainer = document.createElement('div');
            toastContainer.id = 'toast-container';
            toastContainer.style.cssText = `
                position: fixed;
                top: 20px;
                right: 20px;
                z-index: 9999;
                display: flex;
                flex-direction: column;
                gap: 10px;
                pointer-events: none;
            `;
            document.body.appendChild(toastContainer);
        }

        const toast = document.createElement('div');
        toast.style.cssText = `
            background: #0F172A;
            color: #ffffff;
            padding: 12px 20px;
            border-radius: 10px;
            font-size: 0.9rem;
            box-shadow: 0 10px 25px rgba(0,0,0,0.15);
            display: flex;
            align-items: center;
            gap: 10px;
            animation: slideIn 0.3s ease;
            pointer-events: auto;
            border-left: 4px solid ${type === 'success' ? '#10B981' : type === 'error' ? '#EF4444' : '#4F46E5'};
        `;
        toast.innerHTML = `<span>${message}</span>`;
        toastContainer.appendChild(toast);

        setTimeout(() => {
            toast.style.opacity = '0';
            toast.style.transform = 'translateY(-10px)';
            toast.style.transition = 'all 0.3s ease';
            setTimeout(() => toast.remove(), 300);
        }, 3000);
    };
}

/**
 * হিরো ব্যানার অটোমেটিক ইমেজ স্লাইডার (Hero Slider with Auto-slide & Touch)
 */
function initHeroSlider() {
    const slider = document.getElementById('heroSlider');
    if (!slider) return;

    const slides = slider.querySelectorAll('.hero-slide');
    const dots = slider.querySelectorAll('.dot-btn');
    const prevBtn = document.getElementById('heroPrevBtn');
    const nextBtn = document.getElementById('heroNextBtn');
    
    if (slides.length <= 1) return;

    let currentIndex = 0;
    let timer = null;
    const intervalTime = 4500; // ৪.৫ সেকেন্ড পরপর ছবি ও স্লাইড স্বয়ংক্রিয় পরিবর্তন হবে

    function goToSlide(index) {
        slides[currentIndex].classList.remove('active');
        if (dots[currentIndex]) dots[currentIndex].classList.remove('active');

        currentIndex = (index + slides.length) % slides.length;

        slides[currentIndex].classList.add('active');
        if (dots[currentIndex]) dots[currentIndex].classList.add('active');
    }

    function nextSlide() {
        goToSlide(currentIndex + 1);
    }

    function prevSlide() {
        goToSlide(currentIndex - 1);
    }

    function startAutoSlide() {
        stopAutoSlide();
        timer = setInterval(nextSlide, intervalTime);
    }

    function stopAutoSlide() {
        if (timer) clearInterval(timer);
    }

    // বাটন ক্লিক
    if (nextBtn) {
        nextBtn.addEventListener('click', () => {
            nextSlide();
            startAutoSlide(); // টাইমার রিসেট
        });
    }

    if (prevBtn) {
        prevBtn.addEventListener('click', () => {
            prevSlide();
            startAutoSlide();
        });
    }

    // ডটস বাটন ক্লিক
    dots.forEach((dot, idx) => {
        dot.addEventListener('click', () => {
            goToSlide(idx);
            startAutoSlide();
        });
    });

    // মাউস হোভার করলে অটো-স্লাইড সাময়িক পজ থাকবে
    slider.addEventListener('mouseenter', stopAutoSlide);
    slider.addEventListener('mouseleave', startAutoSlide);

    // মোবাইল ও ট্যাবলেট টাচ সোয়াইপ (Touch Swipe Support with Scroll Preservation)
    let touchStartX = 0;
    let touchStartY = 0;
    let touchEndX = 0;
    let touchEndY = 0;

    slider.addEventListener('touchstart', (e) => {
        touchStartX = e.changedTouches[0].screenX;
        touchStartY = e.changedTouches[0].screenY;
        stopAutoSlide();
    }, { passive: true });

    slider.addEventListener('touchend', (e) => {
        touchEndX = e.changedTouches[0].screenX;
        touchEndY = e.changedTouches[0].screenY;
        handleSwipe();
        startAutoSlide();
    }, { passive: true });

    function handleSwipe() {
        const diffX = touchEndX - touchStartX;
        const diffY = touchEndY - touchStartY;
        const threshold = 45;

        // কেবল অনুভূমিক সোয়াইপ হলেই স্লাইড পরিবর্তন হবে, যাতে উল্লম্ব পেইজ স্ক্রলিং ব্যাহত না হয়
        if (Math.abs(diffX) > Math.abs(diffY) && Math.abs(diffX) > threshold) {
            if (diffX < 0) {
                nextSlide(); // বামে সোয়াইপ -> পরবর্তী স্লাইড
            } else {
                prevSlide(); // ডানে সোয়াইপ -> পূর্ববর্তী স্লাইড
            }
        }
    }

    // স্বয়ংক্রিয় স্লাইডার চালু
    startAutoSlide();
}


/**
 * হোম পেজ ছাড়া অন্য কোনো পেইজে থাকলে ওপর থেকে টেনে রিলোড (Pull-to-refresh) বন্ধ করা
 */
function initPreventPullToRefresh() {
    const currentPath = (window.location.pathname || '').toLowerCase();
    const isHome = currentPath === '' || 
                   currentPath === '/' || 
                   currentPath.endsWith('/') || 
                   currentPath.endsWith('/index.html') || 
                   currentPath.endsWith('\\index.html') || 
                   (!currentPath.includes('/pages/') && !currentPath.includes('\\pages\\') && currentPath.includes('index.html'));

    if (!isHome) {
        document.documentElement.classList.add('no-pull-refresh');
        document.body.classList.add('no-pull-refresh');
        document.documentElement.style.overscrollBehaviorY = 'contain';
        document.body.style.overscrollBehaviorY = 'contain';

        let touchStartY = 0;
        let isTouching = false;

        window.addEventListener('touchstart', (e) => {
            if (e.touches && e.touches.length === 1) {
                touchStartY = e.touches[0].clientY;
                isTouching = true;
            }
        }, { passive: true });

        window.addEventListener('touchmove', (e) => {
            if (!isTouching || !e.touches || e.touches.length !== 1) return;
            const currentY = e.touches[0].clientY;
            const deltaY = currentY - touchStartY;

            // যদি পেজের একদম উপরে থাকা অবস্থায় ওপর থেকে নিচে টানা হয় (Pull down)
            const scrollTop = window.scrollY || document.documentElement.scrollTop || document.body.scrollTop || 0;
            if (scrollTop <= 0 && deltaY > 0) {
                if (e.cancelable) {
                    e.preventDefault();
                }
            }
        }, { passive: false });

        window.addEventListener('touchend', () => {
            isTouching = false;
        }, { passive: true });
    }
}


/**
 * ওয়েবসাইট প্রবেশ নিয়ন্ত্রণ ও কঠোর অথেনটিকেশন চেক (গেস্ট মোড সম্পূর্ণ ব্লক)
 */
function checkWebsiteAuthentication() {
    const isLoginPage = window.location.pathname.toLowerCase().includes('login.html');
    if (isLoginPage) return;

    let isValidUser = false;
    try {
        const isLoggedIn = localStorage.getItem('ict_is_logged_in') === 'true';
        const profileRaw = localStorage.getItem('ict_student_profile');
        if (isLoggedIn && profileRaw) {
            const profile = JSON.parse(profileRaw);
            const contact = String(profile.emailOrNumber || profile.email || '').trim();
            // একজন আসল শিক্ষার্থীর অবশ্যই একটি ভ্যালিড মোবাইল নম্বর বা ইমেইল থাকবে (কমপক্ষে ৬ অক্ষর)
            if (contact && contact.length >= 6 && !profile.isGuest && profile.name && profile.name.trim() !== '') {
                isValidUser = true;
            }
        }
    } catch (e) {
        isValidUser = false;
    }

    if (!isValidUser) {
        // গেস্ট মোডের সমস্ত ডেটা স্থায়ীভাবে মুছে ফেলা
        try {
            localStorage.removeItem('ict_is_logged_in');
            localStorage.removeItem('ict_student_profile');
            localStorage.removeItem('ict_auth_token');
            localStorage.removeItem('ict_logged_in_user');
            localStorage.removeItem('ict_remember_login');
        } catch (e) {}

        let targetLogin = 'login.html';
        const isPages = window.location.pathname.includes('/pages/');
        if (isPages) {
            targetLogin = '../login.html';
        }
        if (window.location.host.includes('github.io')) {
            const parts = window.location.pathname.split('/').filter(Boolean);
            const repo = parts.length > 0 ? parts[0] : '';
            targetLogin = repo ? `/${repo}/login.html` : '/login.html';
        }
        window.location.href = targetLogin;
    }
}
window.checkWebsiteAuthentication = checkWebsiteAuthentication;
try { checkWebsiteAuthentication(); } catch(e) {}

/**
 * গ্লোবাল হেডার প্রোফাইল ইনফো সিঙ্ক (সকল পেজের হেডারে নাম ও ছবি আপডেট)
 */
function syncGlobalHeaderUserProfile() {
    try {
        const cached = localStorage.getItem('ict_student_profile');
        if (!cached) return;
        const user = JSON.parse(cached);
        if (!user) return;

        if (user.name) {
            document.querySelectorAll('.header-user-name').forEach(el => {
                el.innerText = user.name;
            });
        }
        if (user.avatar) {
            document.querySelectorAll('.header-user-btn img').forEach(img => {
                img.src = user.avatar;
            });
        }
    } catch (e) {}
}
window.syncGlobalHeaderUserProfile = syncGlobalHeaderUserProfile;

/**
 * ব্যাকএন্ডে লোকাল প্রোফাইল স্বয়ংক্রিয় সিঙ্ক (র‍্যাংকিং ও রিডিং রুমে উপস্থিতি নিশ্চিতকরণ)
 */
async function autoSyncStudentProfileToBackend() {
    try {
        const cached = localStorage.getItem('ict_student_profile');
        if (!cached) return;
        const user = JSON.parse(cached);
        if (!user || !user.name) return;

        let baseUrl = '';
        if (typeof getAuthApiBaseUrl === 'function') {
            baseUrl = getAuthApiBaseUrl();
        } else if (typeof getApiBaseUrl === 'function') {
            baseUrl = getApiBaseUrl();
        } else if (window.location.protocol.startsWith('http') && !window.location.host.includes('github.io') && window.location.hostname !== 'localhost') {
            baseUrl = window.location.origin;
        } else if (window.location.host.includes('github.io')) {
            baseUrl = 'https://hscict.onrender.com';
        }

        fetch(`${baseUrl}/api/auth/sync-profile`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                name: user.name,
                emailOrNumber: user.emailOrNumber || user.email || '',
                college: user.college || '',
                hscYear: user.hscYear || user.hsc_batch || 'HSC 2026',
                avatar: user.avatar || '',
                points: user.points || 25,
                testsCompleted: user.testsCompleted || 0,
                studyStats: window.IctStudyTracker ? window.IctStudyTracker.getStats() : undefined
            })
        }).catch(() => {});
    } catch (e) {}
}
window.autoSyncStudentProfileToBackend = autoSyncStudentProfileToBackend;

/**
 * গ্লোবাল অ্যাপ-ব্যাপী অটো স্টাডি টাইম ট্র্যাকার
 * অ্যাপে ঢোকার সাথে সাথেই সময় গণনা শুরু হয় এবং লোকাল + ব্যাকএন্ডে সিঙ্ক হয়
 */
(function () {
    const HISTORY_KEY = 'ict_study_history_v1';
    const MANUAL_PAUSE_KEY = 'ict_study_manual_pause';
    const SESSION_COUNTED_KEY = 'ict_study_session_counted_date';
    const SESSION_ACTIVE_SECS_KEY = 'ict_study_run_secs';

    let tickInterval = null;
    let lastSyncedSeconds = -1;
    let lastSyncTs = 0;
    const listeners = new Set();

    function getLocalDateStr(d = new Date()) {
        const y = d.getFullYear();
        const m = String(d.getMonth() + 1).padStart(2, '0');
        const day = String(d.getDate()).padStart(2, '0');
        return `${y}-${m}-${day}`;
    }

    function getLocalMonthKey(d = new Date()) {
        const y = d.getFullYear();
        const m = String(d.getMonth() + 1).padStart(2, '0');
        return `${y}-${m}`;
    }

    function getLocalWeekKey(d = new Date()) {
        const day = d.getDay(); // 0=Sun .. 6=Sat
        const diffToSat = (day + 1) % 7; // শনিবার থেকে সপ্তাহ শুরু
        const sat = new Date(d.getFullYear(), d.getMonth(), d.getDate() - diffToSat);
        return getLocalDateStr(sat);
    }

    function getYesterdayDateStr(d = new Date()) {
        const prev = new Date(d.getFullYear(), d.getMonth(), d.getDate() - 1);
        return getLocalDateStr(prev);
    }

    function parseLocalDate(str) {
        const parts = String(str || '').split('-');
        if (parts.length !== 3) return null;
        const y = parseInt(parts[0], 10);
        const m = parseInt(parts[1], 10) - 1;
        const day = parseInt(parts[2], 10);
        if (isNaN(y) || isNaN(m) || isNaN(day)) return null;
        return new Date(y, m, day);
    }

    function loadHistory() {
        let hist = {};
        try {
            const raw = localStorage.getItem(HISTORY_KEY);
            if (raw) {
                const parsed = JSON.parse(raw);
                if (parsed && typeof parsed === 'object') hist = parsed;
            }
        } catch (e) {}

        // পুরনো লোকাল স্টোরেজ কী থেকে ডেটা মাইগ্রেশন (যদি থাকে)
        const todayStr = getLocalDateStr();
        if (Object.keys(hist).length === 0) {
            const oldDate = localStorage.getItem('ict_study_date');
            const oldAcc = parseInt(localStorage.getItem('ict_study_accumulated') || '0', 10) || 0;
            const oldSessions = parseInt(localStorage.getItem('ict_study_sessions') || '0', 10) || 0;
            if (oldDate === todayStr && oldAcc > 0) {
                hist[todayStr] = { seconds: oldAcc, sessions: Math.max(oldSessions, 1) };
            }
            const yestAcc = parseInt(localStorage.getItem('ict_study_yesterday') || '0', 10) || 0;
            if (yestAcc > 0) {
                const yStr = getYesterdayDateStr();
                hist[yStr] = { seconds: yestAcc, sessions: Math.max(1, Math.round(yestAcc / 1800)) };
            }
            if (Object.keys(hist).length > 0) {
                saveHistory(hist);
            }
        }
        return hist;
    }

    function saveHistory(hist) {
        try {
            localStorage.setItem(HISTORY_KEY, JSON.stringify(hist));
            const todayStr = getLocalDateStr();
            const todayEntry = hist[todayStr] || { seconds: 0, sessions: 0 };
            const yStr = getYesterdayDateStr();
            const yEntry = hist[yStr] || { seconds: 0, sessions: 0 };
            localStorage.setItem('ict_study_date', todayStr);
            localStorage.setItem('ict_study_accumulated', String(todayEntry.seconds || 0));
            localStorage.setItem('ict_study_sessions', String(todayEntry.sessions || 0));
            localStorage.setItem('ict_study_yesterday', String(yEntry.seconds || 0));
        } catch (e) {}
    }

    function isUserAuthenticated() {
        try {
            if (window.location.pathname.toLowerCase().includes('login.html')) return false;
            const isLoggedIn = localStorage.getItem('ict_is_logged_in') === 'true';
            const profileRaw = localStorage.getItem('ict_student_profile');
            if (!isLoggedIn || !profileRaw) return false;
            const profile = JSON.parse(profileRaw);
            return Boolean(profile && profile.name && !profile.isGuest);
        } catch (e) {
            return false;
        }
    }

    function isRunning() {
        return tickInterval !== null;
    }

    function getStats() {
        const now = new Date();
        const todayStr = getLocalDateStr(now);
        const yestStr = getYesterdayDateStr(now);
        const weekKey = getLocalWeekKey(now);
        const monthKey = getLocalMonthKey(now);
        const hist = loadHistory();

        let todaySeconds = 0;
        let todaySessions = 0;
        let yesterdaySeconds = 0;
        let yesterdaySessions = 0;
        let weekSeconds = 0;
        let weekSessions = 0;
        let monthSeconds = 0;
        let monthSessions = 0;
        let totalSeconds = 0;
        let totalSessions = 0;

        Object.keys(hist).forEach(dateKey => {
            const item = hist[dateKey];
            if (!item) return;
            const secs = Math.max(0, parseInt(item.seconds || 0, 10) || 0);
            const sess = Math.max(0, parseInt(item.sessions || 0, 10) || 0);

            totalSeconds += secs;
            totalSessions += sess;

            if (dateKey === todayStr) {
                todaySeconds = secs;
                todaySessions = sess;
            }
            if (dateKey === yestStr) {
                yesterdaySeconds = secs;
                yesterdaySessions = sess;
            }
            if (dateKey.startsWith(monthKey)) {
                monthSeconds += secs;
                monthSessions += sess;
            }
            const dObj = parseLocalDate(dateKey);
            if (dObj && getLocalWeekKey(dObj) === weekKey) {
                weekSeconds += secs;
                weekSessions += sess;
            }
        });

        return {
            todayDate: todayStr,
            todaySeconds,
            todaySessions,
            yesterdayDate: yestStr,
            yesterdaySeconds,
            yesterdaySessions,
            weekKey,
            weekSeconds,
            weekSessions,
            monthKey,
            monthSeconds,
            monthSessions,
            totalSeconds,
            totalSessions,
            isRunning: isRunning(),
            lastActiveAt: new Date().toISOString()
        };
    }

    function notifyListeners() {
        const stats = getStats();
        listeners.forEach(fn => {
            try { fn(stats); } catch (e) {}
        });
    }

    function resolveBackendBaseUrl() {
        if (typeof getApiBaseUrl === 'function') return getApiBaseUrl();
        if (typeof getAuthApiBaseUrl === 'function') return getAuthApiBaseUrl();
        if (window.location.protocol.startsWith('http') && !window.location.host.includes('github.io') && window.location.hostname !== 'localhost') {
            return window.location.origin;
        }
        if (window.location.host.includes('github.io')) {
            return 'https://hscict.onrender.com';
        }
        return 'http://localhost:5000';
    }

    function syncNow(force = false) {
        if (!isUserAuthenticated()) return;
        let user = null;
        try {
            user = JSON.parse(localStorage.getItem('ict_student_profile') || 'null');
        } catch (e) {}
        if (!user || !user.name) return;

        const stats = getStats();
        const now = Date.now();
        if (!force && stats.totalSeconds === lastSyncedSeconds && (now - lastSyncTs) < 15000) {
            return;
        }
        if (!force && (now - lastSyncTs) < 10000) return;

        lastSyncedSeconds = stats.totalSeconds;
        lastSyncTs = now;

        const baseUrl = resolveBackendBaseUrl();
        const payload = JSON.stringify({
            studentId: user._id || user.id || '',
            emailOrNumber: user.emailOrNumber || user.email || '',
            name: user.name,
            studyStats: stats
        });

        try {
            fetch(`${baseUrl}/api/students/study-time`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: payload,
                keepalive: true
            }).catch(() => {});
        } catch (e) {}
    }

    function tick() {
        if (!isUserAuthenticated()) return;
        if (document.visibilityState === 'hidden') return;

        const todayStr = getLocalDateStr();
        const hist = loadHistory();
        if (!hist[todayStr]) {
            hist[todayStr] = { seconds: 0, sessions: 0 };
        }
        hist[todayStr].seconds = (parseInt(hist[todayStr].seconds || 0, 10) || 0) + 1;

        // এই রানে অন্তত ১০ সেকেন্ড পড়লে ১টি সেশন যোগ করা
        let runSecs = parseInt(sessionStorage.getItem(SESSION_ACTIVE_SECS_KEY) || '0', 10) || 0;
        runSecs += 1;
        sessionStorage.setItem(SESSION_ACTIVE_SECS_KEY, String(runSecs));

        const countedDate = sessionStorage.getItem(SESSION_COUNTED_KEY);
        if (runSecs >= 10 && countedDate !== todayStr) {
            hist[todayStr].sessions = (parseInt(hist[todayStr].sessions || 0, 10) || 0) + 1;
            sessionStorage.setItem(SESSION_COUNTED_KEY, todayStr);
        }

        saveHistory(hist);
        notifyListeners();

        // প্রতি ২০ সেকেন্ডে ব্যাকএন্ডে সিঙ্ক করা
        if (Date.now() - lastSyncTs >= 20000) {
            syncNow(false);
        }
    }

    function start() {
        if (!isUserAuthenticated()) return;
        sessionStorage.removeItem(MANUAL_PAUSE_KEY);
        localStorage.setItem('ict_study_running', 'true');
        if (!tickInterval) {
            tickInterval = setInterval(tick, 1000);
        }
        notifyListeners();
    }

    function pause() {
        sessionStorage.setItem(MANUAL_PAUSE_KEY, 'true');
        sessionStorage.setItem(SESSION_ACTIVE_SECS_KEY, '0');
        sessionStorage.removeItem(SESSION_COUNTED_KEY);
        localStorage.setItem('ict_study_running', 'false');
        if (tickInterval) {
            clearInterval(tickInterval);
            tickInterval = null;
        }
        notifyListeners();
        syncNow(true);
    }

    function toggle() {
        if (isRunning()) {
            pause();
        } else {
            start();
        }
        return isRunning();
    }

    function subscribe(fn) {
        if (typeof fn === 'function') listeners.add(fn);
        return () => listeners.delete(fn);
    }

    function init() {
        if (!isUserAuthenticated()) return;
        const manuallyPaused = sessionStorage.getItem(MANUAL_PAUSE_KEY) === 'true';
        if (!manuallyPaused) {
            start();
        } else {
            localStorage.setItem('ict_study_running', 'false');
            notifyListeners();
        }

        document.addEventListener('visibilitychange', () => {
            if (document.visibilityState === 'hidden') {
                syncNow(true);
            }
        });
        window.addEventListener('pagehide', () => syncNow(true));
    }

    window.IctStudyTracker = {
        init,
        start,
        resume: start,
        pause,
        toggle,
        isRunning,
        getStats,
        syncNow,
        subscribe,
        getLocalDateStr,
        getLocalWeekKey,
        getLocalMonthKey
    };
})();
