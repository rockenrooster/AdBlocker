// AdBlocker – YouTube safety net (MAIN world, document_start).
//
// Ads are primarily removed from YouTube's data by the filter lists'
// scriptlets (json-prune, response/request editing, ...). This script is a
// fallback for whatever gets through: it skips/fast-forwards video ads,
// seeks over server-stitched ads, and removes the anti-adblock dialog.
(function() {
'use strict';

const FLAG = '__adblockerYouTube';
if (window[FLAG]) { return; }
try { Object.defineProperty(window, FLAG, { value: true }); } catch { return; }

const config = { skipper: true };
document.addEventListener('adblocker:config', ev => {
    try {
        const c = JSON.parse(ev.detail);
        if (typeof c.youtubeSkipper === 'boolean') { config.skipper = c.youtubeSkipper; }
    } catch {
    }
});
try { document.dispatchEvent(new CustomEvent('adblocker:config-request')); } catch { }

const SKIP_SELECTORS = [
    '.ytp-ad-skip-button',
    '.ytp-ad-skip-button-modern',
    '.ytp-skip-ad-button',
    '.ytp-ad-skip-button-slot button',
    '.ytp-ad-skip-button-container button',
    'button.ytp-ad-skip-button-modern',
    '.videoAdUiSkipButton',
    '.ytp-ad-overlay-close-button',
    'ytm-skip-ad-button button',
].join(',');

let inAd = false;
let saved = null;          // { muted, rate } before the ad
let lastStatsCheck = 0;

function getPlayer() {
    return document.querySelector('#movie_player') ||
        document.querySelector('.html5-video-player');
}

function handleVideoAd(player) {
    const video = player.querySelector('video.html5-main-video, video');
    if (video === null) { return; }
    const adShowing = player.classList.contains('ad-showing') ||
        player.classList.contains('ad-interrupting');
    if (adShowing) {
        if (inAd === false) {
            inAd = true;
            saved = { muted: video.muted, rate: video.playbackRate || 1 };
        }
        for (const btn of document.querySelectorAll(SKIP_SELECTORS)) {
            try { btn.click(); } catch { }
        }
        video.muted = true;
        const d = video.duration;
        if (Number.isFinite(d) && d > 0 && video.currentTime < d - 0.3) {
            try {
                video.playbackRate = 16;
                video.currentTime = Math.max(0, d - 0.1);
            } catch {
            }
        }
        return;
    }
    if (inAd) {
        inAd = false;
        if (saved !== null) {
            video.muted = saved.muted;
            video.playbackRate = saved.rate === 16 ? 1 : saved.rate;
            saved = null;
        }
    }
}

// Server-side stitched ads ("SSAP"): seek past them.
function handleStitchedAd(player) {
    const now = Date.now();
    if (now - lastStatsCheck < 1000) { return; }
    lastStatsCheck = now;
    if (typeof player.getStatsForNerds !== 'function') { return; }
    let stats;
    try { stats = player.getStatsForNerds(); } catch { return; }
    const info = stats && stats.debug_info;
    if (typeof info !== 'string' || info.startsWith('SSAP, AD') === false) { return; }
    try {
        const p = player.getProgressState && player.getProgressState();
        if (p && p.duration > 0 && p.duration - p.current > 0.5) {
            player.seekTo(p.duration);
        }
    } catch {
    }
}

// The "Ad blockers are not allowed on YouTube" dialog.
function handleEnforcementDialog() {
    const msg = document.querySelector('ytd-enforcement-message-view-model, ytd-enforcement-message-renderer');
    if (msg === null) { return; }
    const dialog = msg.closest('tp-yt-paper-dialog, ytd-popup-container > *');
    (dialog || msg).remove();
    for (const backdrop of document.querySelectorAll('tp-yt-iron-overlay-backdrop')) {
        backdrop.remove();
    }
    document.body.style.removeProperty('overflow');
    const video = document.querySelector('#movie_player video');
    if (video && video.paused) {
        const p = video.play();
        if (p && p.catch) { p.catch(() => {}); }
    }
}

function tick() {
    if (config.skipper === false) { return; }
    const player = getPlayer();
    if (player !== null) {
        handleVideoAd(player);
        handleStitchedAd(player);
    }
    handleEnforcementDialog();
}

let observedPlayer = null;
const classObserver = new MutationObserver(tick);
function watchPlayer() {
    const player = getPlayer();
    if (player === null || player === observedPlayer) { return; }
    observedPlayer = player;
    classObserver.disconnect();
    classObserver.observe(player, { attributes: true, attributeFilter: ['class'] });
}

const start = () => {
    setInterval(() => {
        watchPlayer();
        tick();
    }, 500);
    watchPlayer();
    tick();
};

if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', start, { once: true });
} else {
    start();
}

})();
