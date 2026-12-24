// AdBlocker – Twitch stream ad blocking (MAIN world, document_start).
//
// Twitch inserts ads server-side into the HLS stream ("stitched ads"); every
// new playback session starts with a pre-roll. The web player fetches its
// playlists from a Web Worker, which this script wraps:
//
//  1. When the player requests the stream's master playlist, a playback
//     session is requested for a player type/platform which currently gets
//     no ads, verified ad-free, and served instead (no pre-roll at all).
//  2. If ads still show up in a media playlist (mid-rolls), a playlist from
//     another ad-free session is served while the ad break lasts.
//  3. Commercial breaks run by the streamer reach every session: then the
//     ad segments are replaced with black, silent filler segments, and a
//     countdown shows when the stream resumes. Ad metadata is always removed,
//     so the player never shows its ad UI.
(function() {
'use strict';

const FLAG = '__adblockerTwitch';
if (window[FLAG]) { return; }
try { Object.defineProperty(window, FLAG, { value: true }); } catch { return; }

// Sessions to try, in order. Twitch changes its ad policies from time to time,
// so each candidate is verified before use.
const CANDIDATES = [
    { type: 'mobile_web', platform: 'web' },
    { type: 'clips-watch', platform: 'web' },
    { type: 'squad', platform: 'web' },
    { type: 'pulsar', platform: 'web' },
    { type: 'onboarding', platform: 'web' },
    { type: 'site', platform: 'ios' },
    { type: 'popout', platform: 'android' },
    { type: 'frontpage', platform: 'ios' },
    { type: 'embed', platform: 'web' },
    { type: 'popout', platform: 'web' },
    { type: 'autoplay', platform: 'web' },
];

// Black, silent 2 s MPEG-TS segment (H.264 + AAC), inserted by the build.
const FILLER_TS = '__ADBLOCKER_TWITCH_FILLER__';
const FILLER_MP4 = '__ADBLOCKER_TWITCH_FILLER_MP4__';   // the same for fMP4 streams (init + one fragment)

const config = {
    banner: true,
    proxy: false,   // a proxy carries Twitch's media playlists (no ads there)
    recording: true,   // commercial breaks: show the stream from the broadcast's recording
    debug: false,
    simulate: 0,   // testing: simulate an ad break after N seconds
    simulateLength: 15,   // testing: its length, in 2 s segments
    simulateBackup: '',     // testing: '1' fill it from another session, 'fail' all sessions have ads
};
try {
    config.debug = localStorage.getItem('adblockerDebug') === '1';
    config.simulate = parseInt(localStorage.getItem('adblockerTwitchSimulate') || '0', 10) || 0;
    config.simulateLength = parseInt(localStorage.getItem('adblockerTwitchSimulateLength') || '15', 10) || 15;
    config.simulateBackup = localStorage.getItem('adblockerTwitchSimulateBackup') || '';
    if (localStorage.getItem('adblockerTwitchNoRecording') === '1') { config.recording = false; }   // testing
} catch { }

const log = (...args) => {
    if (config.debug) { console.log('[adblocker twitch]', ...args); }
};

document.addEventListener('adblocker:config', ev => {
    try {
        const c = JSON.parse(ev.detail);
        if (typeof c.twitchBanner === 'boolean') { config.banner = c.twitchBanner; }
        let changed = false;
        if (typeof c.twitchProxy === 'boolean' && c.twitchProxy !== config.proxy) {
            config.proxy = c.twitchProxy;
            changed = true;
        }
        if (typeof c.twitchRecording === 'boolean' && localStorage.getItem('adblockerTwitchNoRecording') !== '1' && c.twitchRecording !== config.recording) {
            config.recording = c.twitchRecording;
            changed = true;
        }
        if (changed) {
            for (const port of workerPorts) { port.postMessage({ type: 'config', proxy: config.proxy, recording: config.recording }); }
        }
    } catch {
    }
});
try { document.dispatchEvent(new CustomEvent('adblocker:config-request')); } catch { }

// ---------------------------------------------------------------------------
// GQL: capture the headers Twitch uses, so that access tokens for other
// sessions can be requested the same way.

const gqlHeaders = {};
const HEADER_NAMES = ['client-id', 'client-integrity', 'client-session-id', 'client-version', 'device-id', 'x-device-id', 'authorization'];

function captureHeaders(headers) {
    if (!headers) { return; }
    const set = (k, v) => {
        const name = String(k).toLowerCase();
        if (HEADER_NAMES.includes(name) && v) { gqlHeaders[name] = String(v); }
    };
    try {
        if (headers instanceof Headers) {
            headers.forEach((v, k) => set(k, v));
        } else if (Array.isArray(headers)) {
            for (const [k, v] of headers) { set(k, v); }
        } else if (typeof headers === 'object') {
            for (const [k, v] of Object.entries(headers)) { set(k, v); }
        }
    } catch {
    }
}

const nativeFetch = window.fetch;
window.fetch = new Proxy(nativeFetch, {
    apply(target, thisArg, args) {
        try {
            const [input, init] = args;
            const url = typeof input === 'string' ? input : (input instanceof Request ? input.url : String(input));
            if (url.includes('gql.twitch.tv')) {
                if (input instanceof Request) { captureHeaders(input.headers); }
                if (init && init.headers) { captureHeaders(init.headers); }
            }
        } catch {
        }
        return Reflect.apply(target, thisArg, args);
    },
});

function cookie(name) {
    const m = new RegExp(`(?:^|;\\s*)${name}=([^;]*)`).exec(document.cookie);
    return m ? decodeURIComponent(m[1]) : '';
}

// A device id for "fresh" sessions, which Twitch treats as a new viewer.
const freshDeviceId = (() => {
    const chars = 'abcdefghijklmnopqrstuvwxyz0123456789';
    let s = '';
    for (let i = 0; i < 32; i++) { s += chars[Math.floor(Math.random() * chars.length)]; }
    return s;
})();

async function gqlRequest(body, fresh = false) {
    const headers = {
        'Client-ID': gqlHeaders['client-id'] || 'kimne78kx3ncx6brgo4mv6wki5h1ko',
        'Content-Type': 'text/plain;charset=UTF-8',
    };
    if (fresh) {
        headers['X-Device-Id'] = freshDeviceId;
    } else {
        const deviceId = gqlHeaders['x-device-id'] || gqlHeaders['device-id'] || cookie('unique_id');
        if (deviceId) { headers['X-Device-Id'] = deviceId; headers['Device-ID'] = deviceId; }
        if (gqlHeaders['client-integrity']) { headers['Client-Integrity'] = gqlHeaders['client-integrity']; }
        if (gqlHeaders['client-session-id']) { headers['Client-Session-Id'] = gqlHeaders['client-session-id']; }
    }
    if (gqlHeaders['client-version']) { headers['Client-Version'] = gqlHeaders['client-version']; }
    let auth = gqlHeaders['authorization'];
    if (!auth) {
        const token = cookie('auth-token');
        if (token) { auth = `OAuth ${token}`; }
    }
    if (auth) { headers['Authorization'] = auth; }
    const res = await Reflect.apply(nativeFetch, window, ['https://gql.twitch.tv/gql', {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
        credentials: 'omit',
    }]);
    return { status: res.status, body: await res.text() };
}

// ---------------------------------------------------------------------------
// Small notice shown over the player while an ad break is being blocked.

let banner = null;
function setBanner(state, big = false) {
    if (config.banner === false || state === null) {
        if (banner !== null) { banner.host.remove(); banner = null; }
        return;
    }
    const container = document.querySelector('.video-player__container, [data-a-target="video-player"], .video-player');
    if (container === null) { return; }
    if (banner === null || banner.host.isConnected === false || banner.host.parentElement !== container || banner.big !== big) {
        if (banner !== null) { banner.host.remove(); }
        const host = document.createElement('div');
        host.style.cssText = big
            ? 'position:absolute;inset:0;display:flex;align-items:center;justify-content:center;z-index:2000;pointer-events:none;'
            : 'position:absolute;top:10px;left:10px;z-index:2000;pointer-events:none;';
        const root = host.attachShadow({ mode: 'closed' });
        const box = document.createElement('div');
        box.style.cssText = big
            ? 'font:600 15px/1.5 system-ui,sans-serif;color:#fff;background:rgba(20,20,24,.88);text-align:center;' +
              'border:1px solid rgba(255,255,255,.3);border-radius:8px;padding:12px 18px;max-width:80%;'
            : 'font:600 12px/1.4 system-ui,sans-serif;color:#fff;background:rgba(20,20,24,.82);' +
              'border:1px solid rgba(255,255,255,.25);border-radius:6px;padding:5px 9px;';
        root.appendChild(box);
        container.appendChild(host);
        banner = { host, box, big };
    }
    banner.box.textContent = state;
}

// Twitch's media player, found through React (as vaft does).
function twitchPlayer() {
    const root = document.querySelector('#root');
    if (root === null) { return null; }
    let node = null;
    const key = Object.keys(root).find(k => k.startsWith('__reactContainer'));
    if (key) { node = root[key]; }
    if (!node && root._reactRootContainer && root._reactRootContainer._internalRoot) {
        node = root._reactRootContainer._internalRoot.current;
    }
    if (!node) { return null; }
    const stack = [node];
    let n = 0;
    while (stack.length !== 0 && n++ < 20000) {
        const f = stack.pop();
        const sn = f.stateNode;
        if (sn && sn.props && sn.props.mediaPlayerInstance && sn.setPlayerActive) {
            const p = sn.props.mediaPlayerInstance;
            return p.playerInstance || p;
        }
        if (f.sibling) { stack.push(f.sibling); }
        if (f.child) { stack.push(f.child); }
    }
    return null;
}

// Watchdog during and right after an ad break: if playback is stuck
// (position and buffer frozen while playing), pause/play the player.
// Outside breaks it waits longer (6 s), so as not to disturb normal
// rebuffering. If Twitch's player shows its fatal network error anyway, its
// own "Reload Player" link is clicked (at most every 30 s).
const watchdog = { until: 0, last: null, same: 0, lastFix: 0, lastReload: 0, timer: 0, player: null, lookedUp: 0, fixes: 0 };
function watchPlayback(ms) {
    watchdog.until = Math.max(watchdog.until, Date.now() + ms);
    if (watchdog.timer !== 0) { return; }
    watchdog.timer = setInterval(() => {
        const inBreak = Date.now() <= watchdog.until;
        const gate = document.querySelector('[data-a-target="player-overlay-content-gate"], .content-overlay-gate');
        if (gate && /#\s*[12]000\b|network error/i.test(gate.textContent || '') && Date.now() - watchdog.lastReload > 30000) {
            const link = Array.from(gate.querySelectorAll('button, a')).find(el => /reload/i.test(el.textContent || ''));
            if (link) {
                watchdog.lastReload = Date.now();
                log('player error screen: reloading the player');
                link.click();
                return;
            }
        }
        // Pages without a video need nothing; the player is looked up (a
        // walk through React's tree) at most every 5 s.
        if (document.querySelector('video') === null) { watchdog.player = null; watchdog.same = 0; return; }
        let player = watchdog.player;
        if ((!player || !player.core) && Date.now() - watchdog.lookedUp > 5000) {
            watchdog.lookedUp = Date.now();
            try { player = watchdog.player = twitchPlayer(); } catch { player = null; }
        }
        if (!player || typeof player.isPaused !== 'function' || player.isPaused()) { watchdog.same = 0; return; }
        const st = player.core && player.core.state;
        const pos = st ? st.position : NaN;
        const ahead = st ? st.bufferedPosition - st.position : NaN;
        if (Number.isFinite(pos) && pos === watchdog.last) {
            watchdog.same += 1;
        } else {
            watchdog.same = 0;
            if (Number.isFinite(pos) && watchdog.last !== null && pos > watchdog.last) { watchdog.fixes = 0; }   // playing again
        }
        watchdog.last = Number.isFinite(pos) ? pos : null;
        // After 4 nudges without progress (e.g. the stream has ended), only
        // once a minute.
        if (Date.now() - watchdog.lastFix < (watchdog.fixes >= 4 ? 60000 : 10000)) { return; }
        if (watchdog.same >= (inBreak ? 3 : 4) && ahead > 1 && ahead < 60) {
            // Stuck with video buffered ahead (a stuck playhead): skip a
            // little forward within the buffer.
            watchdog.same = 0;
            watchdog.lastFix = Date.now();
            watchdog.fixes += 1;
            log(`playback stuck with ${Math.round(ahead * 10) / 10} s buffered: skipping forward`);
            try {
                if (typeof player.seekTo === 'function') { player.seekTo(pos + Math.min(1, ahead - 0.5)); } else { player.pause(); player.play(); }
            } catch {
            }
        } else if (watchdog.same >= (inBreak ? 3 : 20)) {
            // Nothing coming for a while (outside breaks, rebuffering is the
            // player's job for 20 s): pause/play.
            watchdog.same = 0;
            watchdog.lastFix = Date.now();
            watchdog.fixes += 1;
            log('playback stuck: pause/play');
            try {
                player.pause();
                player.play();
            } catch {
            }
        }
    }, 1000);
}

// The watchdog runs on every Twitch page with a player, not only around
// breaks.
watchPlayback(0);

// After a switch between sessions, playback sometimes stalls: nudge it.
function nudgePlayer() {
    const video = document.querySelector('.video-player__container video, video');
    if (!video) { return; }
    const t0 = video.currentTime;
    setTimeout(() => {
        if (video.paused || video.currentTime !== t0) { return; }
        log('nudging stalled player');
        try {
            video.pause();
            const p = video.play();
            if (p && p.catch) { p.catch(() => {}); }
        } catch {
        }
    }, 2500);
}

// ---------------------------------------------------------------------------
// Worker hook

const workerPorts = new Set();
let bannerTimer;

function workerConfig() {
    return {
        candidates: CANDIDATES,
        debug: config.debug,
        simulate: config.simulate,
        simulateLength: config.simulateLength,
        proxy: config.proxy,
        recording: config.recording,
        simulateBackup: config.simulateBackup,
        filler: FILLER_TS.startsWith('__') ? '' : FILLER_TS,
        fillerMp4: FILLER_MP4.startsWith('__') ? '' : FILLER_MP4,
    };
}

function onWorkerMessage(port, ev) {
    const msg = ev.data;
    if (msg === null || typeof msg !== 'object') { return; }
    if (msg.type === 'gql') {
        gqlRequest(msg.body, msg.fresh === true).then(
            r => port.postMessage({ type: 'gqlResponse', id: msg.id, status: r.status, body: r.body }),
            e => port.postMessage({ type: 'gqlResponse', id: msg.id, status: 0, error: String(e) })
        );
    } else if (msg.type === 'adState') {
        log('ad state', JSON.stringify(msg));
        clearInterval(bannerTimer);
        watchPlayback(msg.active ? 600000 : 30000);
        // During a break covered by fillers, the extension can offer to show
        // the stream through a proxy (button made by the content script,
        // which only accepts real clicks).
        try {
            document.dispatchEvent(new CustomEvent('adblocker:twitch-offer', {
                detail: JSON.stringify({ show: msg.active === true && msg.mode === 'filler' && msg.recSoon !== true && msg.recPending !== true && config.proxy === false }),
            }));
        } catch { }
        if (msg.active) {
            if (msg.mode === 'backup') {
                setBanner('Ad blocked — showing the stream without ads');
            } else if (msg.mode === 'recording') {
                setBanner(`Commercial break blocked — showing the stream from its recording, ${Math.round((msg.delay || 0) / 1000)} s behind live`);
            } else if (msg.recSoon === true) {
                setBanner('Commercial break blocked — the stream continues from its recording in a few seconds', true);
            } else if (msg.recPending === true) {
                setBanner('Commercial break blocked', true);
            } else {
                const fmt = n => n >= 60 ? `${Math.floor(n / 60)}:${String(n % 60).padStart(2, '0')}` : `${n}s`;
                const update = () => {
                    const left = Math.round((msg.end - Date.now()) / 1000);
                    setBanner(msg.end && left > 0
                        ? `Commercial break blocked — the stream resumes in ${fmt(left)}`
                        : 'Commercial break blocked — the stream resumes shortly', msg.mode === 'filler');
                };
                update();
                bannerTimer = setInterval(update, 1000);
            }
        } else {
            setBanner(null);
            nudgePlayer();
        }
    } else if (msg.type === 'playlistSlow') {
        log('playlist requests too slow');
        try { document.dispatchEvent(new CustomEvent('adblocker:twitch-slow')); } catch { }
    } else if (msg.type === 'log') {
        log(...msg.args);
    }
}

// Code running inside the player's worker, before Twitch's own code.
// Self-contained: serialized with Function.prototype.toString().
function workerMain(initialConfig) {
    const CONFIG = Object.assign({ candidates: [], debug: false }, initialConfig);
    let port = null;
    const pending = new Map();
    let nextId = 1;
    const queuedToMain = [];
    const toMain = msg => {
        if (port !== null) { port.postMessage(msg); } else { queuedToMain.push(msg); }
    };
    const wlog = (...args) => { if (CONFIG.debug) { toMain({ type: 'log', args: args.map(String) }); } };
    self.addEventListener('message', ev => {
        const d = ev.data;
        if (d && d.__adblockerInit === true && ev.ports && ev.ports[0]) {
            ev.stopImmediatePropagation();
            port = ev.ports[0];
            if (d.config) { Object.assign(CONFIG, d.config); }
            port.onmessage = e => {
                const m = e.data;
                if (m && m.type === 'gqlResponse') {
                    const p = pending.get(m.id);
                    if (p) { pending.delete(m.id); p(m); }
                } else if (m && m.type === 'config') {
                    CONFIG.proxy = m.proxy === true;
                    if (typeof m.recording === 'boolean') { CONFIG.recording = m.recording; }
                }
            };
            for (const m of queuedToMain.splice(0)) { port.postMessage(m); }
        }
    });
    const gql = (body, fresh) => new Promise(resolve => {
        if (port === null) { resolve({ status: 0 }); return; }
        const id = nextId++;
        pending.set(id, resolve);
        port.postMessage({ type: 'gql', id, body, fresh: fresh === true });
        setTimeout(() => {
            if (pending.has(id)) { pending.delete(id); resolve({ status: 0 }); }
        }, 8000);
    });

    const realFetch = self.fetch.bind(self);
    const streams = new Map();         // channel -> info
    const mediaToStream = new Map();   // media playlist URL -> info

    const reAd = /stitched|X-TV-TWITCH-AD|twitch-maf-ad|twitch-ad-quartile|EXT-X-CUE-OUT|SCTE35-OUT/;
    const reAdMeta = /CLASS="twitch-(?:stitched-ad|maf-ad|ad-quartile)"|X-TV-TWITCH-AD-|X-TTV-MAF-AD|EXT-X-CUE-OUT|SCTE35-OUT/;
    // Ad segments: Twitch marks live segments `#EXTINF:<d>,live`; ad
    // segments carry the ad's id instead. Ad metadata alone (an announced
    // break) is not an ad.
    const countAdSegments = text => {
        let n = 0;
        for (const m of text.matchAll(/^#EXTINF:[^,\n]*,(.*)$/gm)) {
            if (m[1].trim() !== 'live') { n += 1; }
        }
        return n;
    };
    const hasAds = text => countAdSegments(text) !== 0;
    const candKey = c => `${c.type}/${c.platform}${c.fresh ? '/fresh' : ''}`;
    // Each candidate is tried as a new viewer first, then as this viewer.
    const allCandidates = [
        ...CONFIG.candidates.map(c => ({ ...c, fresh: true })),
        ...CONFIG.candidates.map(c => ({ ...c, fresh: false })),
    ];

    const parseAttributes = line => {
        const out = {};
        const re = /([A-Z0-9-]+)=("[^"]*"|[^,]*)/g;
        let m;
        while ((m = re.exec(line)) !== null) {
            out[m[1]] = m[2].replace(/^"|"$/g, '');
        }
        return out;
    };

    const parseMaster = text => {
        const variants = [];
        const lines = text.split(/\r?\n/);
        for (let i = 0; i < lines.length; i++) {
            const line = lines[i];
            if (line.startsWith('#EXT-X-STREAM-INF:') === false) { continue; }
            const attrs = parseAttributes(line.slice(18));
            const uri = (lines[i + 1] || '').trim();
            if (uri === '' || uri.startsWith('#')) { continue; }
            variants.push({
                uri,
                resolution: attrs.RESOLUTION || '',
                frameRate: parseFloat(attrs['FRAME-RATE']) || 0,
                bandwidth: parseInt(attrs.BANDWIDTH, 10) || 0,
                video: attrs.VIDEO || '',
                codecs: attrs.CODECS || '',
            });
        }
        return variants;
    };

    const pickVariant = (variants, wanted) => {
        if (variants.length === 0) { return null; }
        if (wanted) {
            const exact = variants.find(v => v.resolution === wanted.resolution && Math.round(v.frameRate) === Math.round(wanted.frameRate));
            if (exact) { return exact; }
            const sameRes = variants.find(v => v.resolution === wanted.resolution);
            if (sameRes) { return sameRes; }
            const [ww, wh] = wanted.resolution.split('x').map(Number);
            let best = null, bestDiff = Infinity;
            for (const v of variants) {
                const [w, h] = v.resolution.split('x').map(Number);
                const diff = Math.abs((w || 0) * (h || 0) - (ww || 0) * (wh || 0));
                if (diff < bestDiff) { best = v; bestDiff = diff; }
            }
            if (best) { return best; }
        }
        return variants[0];
    };

    // Remove ad segments, keeping media sequence numbering consistent.
    // Remove ad metadata (the player shows its ad UI from it).
    const cleanMetadata = text => {
        const announced = reAdMeta.test(text);
        return text.split('\n')
            .filter(line => (line.startsWith('#EXT-X-DATERANGE') && reAdMeta.test(line)) === false)
            .filter(line => announced === false || line.startsWith('#EXT-X-TWITCH-PREFETCH:') === false)
            .join('\n');
    };

    // -----------------------------------------------------------------------
    // Filler segments, served in place of ad segments when no ad-free session
    // exists. Timestamps are rewritten so that consecutive fillers play as one
    // continuous stream.
    const FILLER_ORIGIN = 'https://adblocker-filler.invalid';
    let fillerTemplate = null;
    try {
        if (CONFIG.filler) {
            const bin = atob(CONFIG.filler);
            fillerTemplate = new Uint8Array(bin.length);
            for (let i = 0; i < bin.length; i++) { fillerTemplate[i] = bin.charCodeAt(i); }
        }
    } catch {
        fillerTemplate = null;
    }
    // The filler for fMP4 streams (their playlists declare EXT-X-MAP): an init
    // segment (ftyp + moov) and one 2 s fragment (moof + mdat). Consecutive
    // fillers get their decode times (tfdt) and fragment numbers moved on.
    const u32 = (b, o) => ((b[o] << 24) >>> 0) + (b[o + 1] << 16) + (b[o + 2] << 8) + b[o + 3];
    const childBoxes = (b, start, end) => {
        const out = [];
        let o = start;
        while (o + 8 <= end) {
            const size = u32(b, o);
            if (size < 8 || o + size > end) { break; }
            out.push({ type: String.fromCharCode(b[o + 4], b[o + 5], b[o + 6], b[o + 7]), o, size });
            o += size;
        }
        return out;
    };
    const parseMp4Filler = b => {
        const top = childBoxes(b, 0, b.length);
        const moov = top.find(x => x.type === 'moov');
        const m = top.findIndex(x => x.type === 'moof');
        const mdat = m >= 0 ? top[m + 1] : undefined;
        if (!moov || !mdat || mdat.type !== 'mdat') { return null; }
        const timescales = new Map();
        for (const trak of childBoxes(b, moov.o + 8, moov.o + moov.size).filter(x => x.type === 'trak')) {
            const kids = childBoxes(b, trak.o + 8, trak.o + trak.size);
            const tkhd = kids.find(x => x.type === 'tkhd');
            const mdia = kids.find(x => x.type === 'mdia');
            const mdhd = mdia ? childBoxes(b, mdia.o + 8, mdia.o + mdia.size).find(x => x.type === 'mdhd') : undefined;
            if (!tkhd || !mdhd) { continue; }
            timescales.set(u32(b, tkhd.o + (b[tkhd.o + 8] === 1 ? 28 : 20)), u32(b, mdhd.o + (b[mdhd.o + 8] === 1 ? 28 : 20)));
        }
        return { init: b.slice(0, top[m].o), frag: b.slice(top[m].o, mdat.o + mdat.size), timescales };
    };
    let mp4Filler = null;
    try {
        if (CONFIG.fillerMp4) {
            const bin = atob(CONFIG.fillerMp4);
            const b = new Uint8Array(bin.length);
            for (let i = 0; i < bin.length; i++) { b[i] = bin.charCodeAt(i); }
            mp4Filler = parseMp4Filler(b);
        }
    } catch {
        mp4Filler = null;
    }
    const mp4FillerSegment = k => {
        const b = mp4Filler.frag.slice();
        const view = new DataView(b.buffer, b.byteOffset, b.byteLength);
        for (const moof of childBoxes(b, 0, b.length).filter(x => x.type === 'moof')) {
            for (const kid of childBoxes(b, moof.o + 8, moof.o + moof.size)) {
                if (kid.type === 'mfhd') { view.setUint32(kid.o + 12, (view.getUint32(kid.o + 12) + k) >>> 0); continue; }
                if (kid.type !== 'traf') { continue; }
                const parts = childBoxes(b, kid.o + 8, kid.o + kid.size);
                const tfhd = parts.find(x => x.type === 'tfhd');
                const tfdt = parts.find(x => x.type === 'tfdt');
                if (!tfhd || !tfdt) { continue; }
                const add = Math.round(k * 2 * (mp4Filler.timescales.get(view.getUint32(tfhd.o + 12)) || 90000));
                if (b[tfdt.o + 8] === 1) {
                    view.setBigUint64(tfdt.o + 12, view.getBigUint64(tfdt.o + 12) + BigInt(add));
                } else {
                    view.setUint32(tfdt.o + 12, (view.getUint32(tfdt.o + 12) + add) >>> 0);
                }
            }
        }
        return b;
    };

    const TS_MOD = 2 ** 33;
    const readTS = (b, o) => ((b[o] >> 1) & 7) * 2 ** 30 + (((b[o + 1] << 22) | ((b[o + 2] >> 1) << 15) | (b[o + 3] << 7) | (b[o + 4] >> 1)) >>> 0);
    const writeTS = (b, o, v) => {
        b[o] = (b[o] & 0xf1) | ((Math.floor(v / 2 ** 30) & 7) << 1) | 1;
        const lo = v % 2 ** 30;
        b[o + 1] = (lo >>> 22) & 0xff;
        b[o + 2] = (((lo >>> 15) & 0x7f) << 1) | 1;
        b[o + 3] = (lo >>> 7) & 0xff;
        b[o + 4] = ((lo & 0x7f) << 1) | 1;
    };
    // Timestamps (PCR, PTS, DTS) of a transport stream, moved by `offset`
    // (90 kHz ticks), in a copy.
    const shiftTimestamps = (src, offset) => {
        const b = src.slice();
        for (let i = 0; i + 188 <= b.length; i += 188) {
            if (b[i] !== 0x47) { continue; }
            const pusi = (b[i + 1] & 0x40) !== 0;
            const afc = (b[i + 3] >> 4) & 3;
            let p = i + 4;
            if (afc === 2 || afc === 3) {
                const len = b[p];
                if (len > 0 && (b[p + 1] & 0x10) !== 0) {
                    const o = p + 2;
                    let base = b[o] * 2 ** 25 + b[o + 1] * 2 ** 17 + b[o + 2] * 2 ** 9 + b[o + 3] * 2 + (b[o + 4] >> 7);
                    base = (base + offset) % TS_MOD;
                    b[o] = Math.floor(base / 2 ** 25) & 0xff;
                    b[o + 1] = Math.floor(base / 2 ** 17) & 0xff;
                    b[o + 2] = Math.floor(base / 2 ** 9) & 0xff;
                    b[o + 3] = Math.floor(base / 2) & 0xff;
                    b[o + 4] = ((base & 1) << 7) | (b[o + 4] & 0x7f);
                }
                p += 1 + len;
            }
            if ((afc === 1 || afc === 3) && pusi && b[p] === 0 && b[p + 1] === 0 && b[p + 2] === 1) {
                const flags = b[p + 7] >> 6;
                if (flags & 2) { writeTS(b, p + 9, (readTS(b, p + 9) + offset) % TS_MOD); }
                if (flags === 3) { writeTS(b, p + 14, (readTS(b, p + 14) + offset) % TS_MOD); }
            }
        }
        return b;
    };
    const fillerSegment = offset => shiftTimestamps(fillerTemplate, offset);

    // Segments of a media playlist: { seq, pdt (ms), extinf, uri }
    const parseSegments = text => {
        const out = [];
        let seq = 0;
        let pdt = NaN;
        let extinf = '';
        for (const line of text.split('\n')) {
            if (line.startsWith('#EXT-X-MEDIA-SEQUENCE:')) { seq = parseInt(line.slice(22), 10); continue; }
            if (line.startsWith('#EXT-X-PROGRAM-DATE-TIME:')) { pdt = Date.parse(line.slice(25)); continue; }
            if (line.startsWith('#EXTINF:')) { extinf = line; continue; }
            if (line === '' || line.startsWith('#')) { continue; }
            out.push({ seq, pdt, extinf, uri: line.trim() });
            seq += 1;
            pdt = NaN;
            extinf = '';
        }
        return out;
    };
    const isLiveExtinf = extinf => /,live\s*$/.test(extinf);

    // -----------------------------------------------------------------------
    // The broadcast's recording. A commercial break run by the streamer
    // reaches every live session, but the recording of the broadcast (its
    // VOD, updated within seconds, without ads) goes on. Its 10 s pieces are
    // five self-contained 2 s chunks (each starts with PAT/PMT, a keyframe and
    // a new PES on every stream). During a break, each 2 s ad slot gets the
    // next chunk, from the moment the break started on, `delay` behind live;
    // until the recording has caught up, slots get filler.
    const REC_MIN_DELAY = 10000;
    const REC_MARGIN = 14000;   // the recording grows by 10 s pieces
    const REC_MAX_DELAY = 60000;
    const CHUNK_MS = 2000;
    const sleep = ms => new Promise(r => setTimeout(r, ms));

    // Pieces of a recording playlist: { index, pdt, dur, uri }. Times come
    // from its PROGRAM-DATE-TIME tags; recordings without them get times from
    // the stream's start (live playlist time minus Twitch's elapsed seconds)
    // and their own elapsed seconds.
    const parseRecPlaylist = (text, uri, streamStart = NaN) => {
        const segs = [];
        let index = 0, pdt = NaN, dur = 0, elapsed = 0;
        for (const raw of text.split('\n')) {
            const line = raw.trim();
            if (line.startsWith('#EXT-X-TWITCH-ELAPSED-SECS:') && segs.length === 0) { elapsed = parseFloat(line.slice(27)) || 0; continue; }
            if (line.startsWith('#EXT-X-MEDIA-SEQUENCE:')) { index = parseInt(line.slice(22), 10) || 0; continue; }
            if (line.startsWith('#EXT-X-PROGRAM-DATE-TIME:')) { pdt = Date.parse(line.slice(25)); continue; }
            if (line.startsWith('#EXTINF:')) { dur = parseFloat(line.slice(8)) || 0; continue; }
            if (line.startsWith('#EXT-X-MAP')) { return null; }   // fMP4 pieces: not handled
            if (line === '' || line.startsWith('#')) { continue; }
            segs.push({ index, pdt, dur, elapsed, uri: new URL(line, uri).href });
            index += 1;
            elapsed += dur;
            pdt = NaN;
            dur = 0;
        }
        const tagged = segs.some(sg => Number.isFinite(sg.pdt));
        for (let i = 0; i < segs.length; i++) {
            if (Number.isFinite(segs[i].pdt)) { continue; }
            if (i > 0 && Number.isFinite(segs[i - 1].pdt)) {
                segs[i].pdt = segs[i - 1].pdt + segs[i - 1].dur * 1000;
            } else if (tagged === false && Number.isFinite(streamStart)) {
                segs[i].pdt = streamStart + segs[i].elapsed * 1000;
            }
        }
        return segs.length !== 0 && Number.isFinite(segs[segs.length - 1].pdt) ? segs : null;
    };

    // The video PID of a transport stream (from its PAT and PMT), or -1.
    const videoPid = b => {
        const section = (pid, from) => {
            for (let o = from; o + 188 <= b.length; o += 188) {
                if ((((b[o + 1] & 0x1f) << 8) | b[o + 2]) !== pid || (b[o + 1] & 0x40) === 0) { continue; }
                let q = o + 4;
                if ((b[o + 3] & 0x20) !== 0) { q += 1 + b[q]; }
                return q + 1 + b[q];   // skip the pointer field
            }
            return -1;
        };
        const pat = section(0, 0);
        if (pat < 0) { return -1; }
        const pmtPid = ((b[pat + 10] & 0x1f) << 8) | b[pat + 11];
        const pmt = section(pmtPid, 0);
        if (pmt < 0) { return -1; }
        const end = pmt + 3 + (((b[pmt + 1] & 0x0f) << 8) | b[pmt + 2]) - 4;
        let q = pmt + 12 + (((b[pmt + 10] & 0x0f) << 8) | b[pmt + 11]);
        while (q + 5 <= end && q + 5 <= b.length) {
            const type = b[q];
            const pid = ((b[q + 1] & 0x1f) << 8) | b[q + 2];
            if ([0x01, 0x02, 0x10, 0x1b, 0x24].includes(type)) { return pid; }
            q += 5 + (((b[q + 3] & 0x0f) << 8) | b[q + 4]);
        }
        return -1;
    };

    // Self-contained chunks of a recording piece, or null: a chunk starts at
    // a PAT packet, every stream in it starts with a new PES, the video with
    // a keyframe; and there are `expected` of them.
    const splitChunks = (b, expected = 0) => {
        if (b.length === 0 || b.length % 188 !== 0 || b[0] !== 0x47) { return null; }
        const vpid = videoPid(b);
        if (vpid < 0) { return null; }
        const n = b.length / 188;
        const starts = [];
        for (let i = 0; i < n; i++) {
            const o = i * 188;
            if (b[o] !== 0x47) { return null; }
            if ((((b[o + 1] & 0x1f) << 8) | b[o + 2]) === 0 && (b[o + 1] & 0x40) !== 0) { starts.push(i); }
        }
        // A chunk also takes the service tables (SDT) or null packets right
        // before its PAT.
        for (let k = 0; k < starts.length; k++) {
            const floor = k === 0 ? 0 : starts[k - 1] + 1;
            while (starts[k] > floor) {
                const o = (starts[k] - 1) * 188;
                const pid = ((b[o + 1] & 0x1f) << 8) | b[o + 2];
                if (pid !== 0x11 && pid !== 0x1fff) { break; }
                starts[k] -= 1;
            }
        }
        if (starts.length === 0 || starts[0] !== 0) { return null; }
        const chunks = [];
        for (let k = 0; k < starts.length; k++) {
            const a = starts[k];
            const z = k + 1 < starts.length ? starts[k + 1] : n;
            const seen = new Set();
            for (let i = a; i < z; i++) {
                const o = i * 188;
                const pid = ((b[o + 1] & 0x1f) << 8) | b[o + 2];
                if (seen.has(pid)) { continue; }
                seen.add(pid);
                if (pid !== 0x1fff && (b[o + 1] & 0x40) === 0) { return null; }   // continues a PES
                if (pid === vpid && ((b[o + 3] & 0x20) === 0 || b[o + 4] === 0 || (b[o + 5] & 0x40) === 0)) { return null; }   // no keyframe
            }
            if (seen.has(vpid) === false) { return null; }
            chunks.push(b.subarray(a * 188, z * 188));
        }
        return expected === 0 || chunks.length === expected ? chunks : null;
    };

    // Look up the broadcast's recording (once per stream; retried after a
    // minute when there was none).
    const findRecording = info => {
        if (CONFIG.recording === false) { return; }
        const r = info.rec;
        if (r !== null && (r.state === 'pending' || (r.state === 'none' && Date.now() - r.time < 60000))) { return; }
        if (r !== null && r.state === 'ok') {
            // After a while, check in the background that it's still this
            // broadcast's recording; it's replaced only between runs.
            if (Date.now() - r.time > 600000 && r.checking !== true) {
                r.checking = true;
                gql({ query: `query { user(login: ${JSON.stringify(info.channel)}) { videos(first: 1, type: ARCHIVE, sort: TIME) { edges { node { id status } } } } }` }).then(q => {
                    let vod = null;
                    try { vod = JSON.parse(q.body).data.user.videos.edges[0].node; } catch { }
                    r.checking = false;
                    if (vod === null) { return; }   // unknown: keep it
                    if (vod.id === r.vodId) { r.time = Date.now(); return; }
                    if (info.rec === r && (info.recRun === null || info.recRun.startIndex === null)) {
                        wlog('recording changed: looked up again');
                        info.rec = null;   // the next break looks it up
                    }
                }, () => { r.checking = false; });
            }
            return;
        }
        info.rec = { state: 'pending', time: Date.now(), vodId: '', variants: [], playlists: new Map(), pieces: new Map(), counts: new Map(), playable: false, unusable: false };
        (async () => {
            const q = await gql({ query: `query { user(login: ${JSON.stringify(info.channel)}) { videos(first: 1, type: ARCHIVE, sort: TIME) { edges { node { id status } } } } }` });
            let vod = null;
            try { vod = JSON.parse(q.body).data.user.videos.edges[0].node; } catch { }
            if (!vod || vod.status !== 'RECORDING') { throw new Error(`no recording of this broadcast (${vod ? vod.status : 'none'})`); }
            const t = await gql({
                operationName: 'PlaybackAccessToken_Template',
                query: tokenQuery,
                variables: { isLive: false, login: '', isVod: true, vodID: vod.id, playerType: 'site', platform: 'web' },
            });
            let tok = null;
            try { tok = JSON.parse(t.body).data.videoPlaybackAccessToken; } catch { }
            if (!tok || !tok.value || !tok.signature) { throw new Error('no access to the recording'); }
            let codecs = 'h264';
            try { codecs = new URL(info.masterURL).searchParams.get('supported_codecs') || codecs; } catch { }
            const u = new URL(`https://usher.ttvnw.net/vod/${encodeURIComponent(vod.id)}.m3u8`);
            u.searchParams.set('allow_source', 'true');
            u.searchParams.set('player_backend', 'mediaplayer');
            u.searchParams.set('playlist_include_framerate', 'true');
            u.searchParams.set('supported_codecs', codecs);
            u.searchParams.set('p', String(Math.floor(Math.random() * 9000000) + 1000000));
            u.searchParams.set('sig', tok.signature);
            u.searchParams.set('token', tok.value);
            const text = await fetchText(u.href, 6000);
            if (text === null) { throw new Error('recording playlist unavailable'); }
            info.rec.variants = parseMaster(text);
            info.rec.vodId = vod.id;
            info.rec.state = info.rec.variants.length !== 0 ? 'ok' : 'none';
            wlog(`recording ${vod.id}: ${info.rec.variants.map(v => v.video).join(' ')}`);
        })().catch(e => {
            info.rec.state = 'none';
            info.rec.time = Date.now();
            wlog('recording unavailable:', e && e.message);
        });
    };

    // Can this break still use the recording?
    const recordingUsable = info => CONFIG.recording !== false && info.rec !== null && info.rec.state === 'ok' &&
        info.rec.unusable !== true && info.backupUsed !== true && !(info.recRun !== null && info.recRun.failed);

    const recVariantFor = (info, wanted) => {
        const vs = info.rec !== null && info.rec.state === 'ok' ? info.rec.variants : [];
        if (vs.length === 0 || (wanted && /audio/i.test(wanted.video || ''))) { return null; }
        return (wanted && wanted.video && vs.find(v => v.video === wanted.video)) || pickVariant(vs, wanted);
    };

    // The recording's pieces for a variant (refreshed when older than maxAge).
    const recPlaylist = (info, variant, maxAge = 2000) => {
        const c = info.rec.playlists.get(variant.uri) || { time: 0, segs: null, pending: null };
        if (c.segs !== null && Date.now() - c.time < maxAge) { return Promise.resolve(c.segs); }
        if (c.pending !== null) { return c.pending; }
        c.pending = fetchText(variant.uri, 4000).then(text => {
            const segs = text === null ? null : parseRecPlaylist(text, variant.uri, info.streamStart);
            if (segs !== null) { c.segs = segs; c.time = Date.now(); info.rec.playable = true; }
            else if (text !== null && /#EXT-X-MAP/.test(text)) { info.rec.unusable = true; wlog('recording in fMP4 pieces: not used'); }
            if (text !== null) {
                info.rec.ended = /#EXT-X-ENDLIST/.test(text);
                const total = /#EXT-X-TWITCH-TOTAL-SECS:([\d.]+)/.exec(text);
                info.rec.total = total ? parseFloat(total[1]) : (segs && segs.length ? segs[segs.length - 1].elapsed + segs[segs.length - 1].dur : NaN);
            }
            return c.segs;
        }).finally(() => { c.pending = null; });
        info.rec.playlists.set(variant.uri, c);
        return c.pending;
    };

    // A piece, split into chunks (cached: the newest few).
    const recPiece = (info, url, index) => {
        let p = info.rec.pieces.get(url);
        if (p === undefined) {
            p = (async () => {
                for (let attempt = 0; attempt < 3; attempt++) {
                    try {
                        const res = await realFetch(url);
                        if (res.status === 200) {
                            const chunks = splitChunks(new Uint8Array(await res.arrayBuffer()));
                            if (chunks === null) { wlog('recording piece not in self-contained chunks: not used'); }
                            else { info.rec.counts.set(index, chunks.length); }
                            return chunks;
                        }
                    } catch { }
                    await sleep(500);
                }
                info.rec.pieces.delete(url);   // not cached: retried by a later request
                return null;
            })();
            info.rec.pieces.set(url, p);
            while (info.rec.pieces.size > 4) { info.rec.pieces.delete(info.rec.pieces.keys().next().value); }
        }
        return p;
    };

    // The recording for a media playlist's variant: { variant, segs } (segs
    // null when its playlist is late), or null.
    const recordingContext = async (info, mediaURL) => {
        if (recordingUsable(info) === false) { return null; }
        const variant = recVariantFor(info, info.variants.get(mediaURL));
        if (variant === null) { return null; }
        const segs = await withDeadline(recPlaylist(info, variant), 1500);
        return { variant, segs: segs || null };
    };

    // Does ad slot `seq` get the recording? Decided once per slot: slots of
    // a run are numbered (k = 0, 1, ...) and get consecutive chunks from the
    // run's start (resolved when the player asks, see walkChunks); null
    // (filler) while the recording has not caught up with the break.
    const recordingSlot = (info, seq, pdt, rec) => {
        const known = info.recSlots.get(seq);
        if (known !== undefined) { return known; }
        if (info.fillerSeqs.has(seq) || rec === null) {
            info.fillerSeqs.add(seq);
            return null;
        }
        const segs = rec.segs || [];
        const run = info.recRun;
        if ((run !== null && run.failed) || info.backupUsed) {   // the recording can't be used (now): filler
            info.fillerSeqs.add(seq);
            return null;
        }
        if (run === null || run.startIndex === null) {
            if (segs.length === 0 || Number.isFinite(pdt) === false) {   // nothing to start from yet
                info.fillerSeqs.add(seq);
                return null;
            }
            if (run === null) {
                const last = segs[segs.length - 1];
                const recEnd = last.pdt + last.dur * 1000;
                // This broadcast's recording? (Right after a restart, the
                // previous one may still be listed.) Its length must match the
                // live stream's, it must not be finished, and its end must be
                // near the live edge.
                const lengthOff = Number.isFinite(info.rec.total) && Number.isFinite(info.liveTotal) ? Math.abs(info.liveTotal - info.rec.total) : 0;
                if (info.rec.ended || lengthOff > 90 || recEnd > pdt + 30000 || pdt - recEnd > REC_MAX_DELAY - REC_MARGIN) {
                    wlog(`recording does not match the live stream (length off ${Math.round(lengthOff)} s, end ${Math.round((pdt - recEnd) / 1000)} s behind${info.rec.ended ? ', finished' : ''}): looked up again soon`);
                    info.rec.state = 'none';
                    info.rec.time = Date.now() - 45000;   // retried in about 15 s
                    info.fillerSeqs.add(seq);
                    return null;
                }
                info.recRun = { delay: Math.min(REC_MAX_DELAY, Math.max(REC_MIN_DELAY, pdt - recEnd + REC_MARGIN)), startIndex: null, startChunk: 0, startTime: NaN, next: 0, failed: false };
                wlog(`recording run: ${Math.round(info.recRun.delay / 100) / 10} s behind live`);
            }
            const r = info.recRun;
            const target = pdt - r.delay;
            let breakStart = info.breakStartPdt !== null ? info.breakStartPdt : target;
            if (Number.isFinite(info.lastBackupPdt)) { breakStart = Math.max(breakStart, info.lastBackupPdt + CHUNK_MS); }
            const piece = segs.find(sg => sg.pdt <= target && target < sg.pdt + sg.dur * 1000);
            if (target < breakStart - CHUNK_MS / 2 || piece === undefined) {   // the recording has not reached the break yet
                info.fillerSeqs.add(seq);
                return null;
            }
            r.startIndex = piece.index;
            r.startChunk = Math.floor((target - piece.pdt) / CHUNK_MS);
            r.startTime = piece.pdt + r.startChunk * CHUNK_MS;
        }
        // Has the recording got this slot's chunk yet? Its piece, found by
        // walking the chunk counts (pieces not downloaded yet: the largest
        // count seen), must be listed, or be the next piece (they come every
        // 10 s or so). If the recording fell behind, the rest of the break
        // gets filler rather than waits. (Chunks are not always 2 s: some
        // channels have 6 per 10 s piece.)
        if (segs.length !== 0 && info.recRun.startIndex !== null) {
            const known = Array.from(info.rec.counts.values());
            const assumed = known.length !== 0 ? Math.max(...known) : 5;
            let index = info.recRun.startIndex;
            let c = info.recRun.startChunk + info.recRun.next;
            for (let guard = 0; guard < 1000; guard++) {
                const n = info.rec.counts.get(index) || assumed;
                if (c < n) { break; }
                c -= n;
                index += 1;
            }
            const lastIndex = segs[segs.length - 1].index;
            if (index > lastIndex + 1) {
                wlog(`recording fell behind (needs piece ${index}, has ${lastIndex}): filler for the rest of the break`);
                info.recRun.failed = true;
                info.recRun.failedK = info.recRun.next;
                info.fillerSeqs.add(seq);
                return null;
            }
        }
        // The slot keeps its run: the player still asks for the last slots
        // after the break has ended (and the run was reset).
        const slot = { k: info.recRun.next, run: info.recRun };
        info.recRun.next += 1;
        info.recSlots.set(seq, slot);
        // Prefetch the piece this slot most likely needs
        const t = pdt - info.recRun.delay;
        const guess = segs.find(sg => sg.pdt <= t && t < sg.pdt + sg.dur * 1000);
        if (guess) { recPiece(info, guess.uri, guess.index); }
        return slot;
    };

    // The k-th chunk from (startIndex, startChunk): { index, chunk }, or
    // { need: index } when that piece's chunk count is not known yet.
    const walkChunks = (counts, startIndex, startChunk, k) => {
        let index = startIndex;
        let c = startChunk + k;
        for (let guard = 0; guard < 1000; guard++) {
            const n = counts.get(index);
            if (n === undefined) { return { need: index }; }
            if (c < n) { return { index, chunk: c }; }
            c -= n;
            index += 1;
        }
        return null;
    };

    // A piece of the recording, split into chunks: waits for the recording
    // to list it (it grows by about 10 s at a time).
    const loadPiece = async (info, variant, index) => {
        for (let i = 0; i < 3; i++) {
            const segs = await recPlaylist(info, variant, i === 0 ? 2000 : 0);
            const piece = segs ? segs.find(sg => sg.index === index) : undefined;
            if (piece !== undefined) { return recPiece(info, piece.uri, index); }
            await sleep(1500);
        }
        return null;
    };

    // A slot's chunk, for the player.
    const handleRecordingSlot = async url => {
        const m = /\/rec\/(\d+)\/([^/]+)\/(\d+)\.ts$/.exec(url);
        let info;
        if (m) { for (const st of streams.values()) { if (st.id === parseInt(m[1], 10)) { info = st; } } }
        const slot = info && info.recSlots.get(parseInt(m[3], 10));
        const run = slot && slot.run;
        const variant = slot && info.rec && info.rec.variants.find(v => v.video === decodeURIComponent(m[2]));
        // A slot the recording can't serve gets a stand-in, never an error
        // (repeated segment errors make Twitch's player give up: Error #2000):
        // the last chunk served, its timestamps moved on, so the timeline goes
        // on; or a filler where no chunk was served yet (the run starts after
        // a discontinuity).
        const standIn = why => {
            wlog(`recording slot stand-in (${why})`);
            const last = run && run.lastChunk;
            const body = last && slot && slot.k > last.k
                ? shiftTimestamps(last.bytes, ((slot.k - last.k) * 180000) % TS_MOD)
                : (fillerTemplate !== null ? fillerSegment(90000 * 10) : new Uint8Array(0));
            return new Response(body, { status: 200, headers: { 'Content-Type': 'video/mp2t' } });
        };
        if (!slot || !variant || !run || run.startIndex === null) {
            return standIn('unknown slot');
        }
        if (run.failed && Number.isInteger(run.failedK) && slot.k >= run.failedK) {
            return standIn('the recording fell behind');
        }
        // At most 5 s: past that the player would stall.
        const resolve = async () => {
            let pos = null;
            for (let guard = 0; guard < 50; guard++) {
                pos = walkChunks(info.rec.counts, run.startIndex, run.startChunk, slot.k);
                if (pos === null || pos.need === undefined) { break; }
                if (await loadPiece(info, variant, pos.need) === null) { return { pos: null, chunks: null }; }
            }
            return { pos, chunks: pos ? await loadPiece(info, variant, pos.index) : null };
        };
        const got = await withDeadline(resolve(), 5000);
        const pos = got ? got.pos : null;
        const chunks = got ? got.chunks : null;
        if (!chunks || pos.chunk >= chunks.length) {
            wlog('recording chunk unavailable', JSON.stringify(pos));
            // Next slots get filler; after repeated failures, look for the
            // recording again (the broadcast may have restarted).
            run.failed = true;
            if (Number.isInteger(run.failedK) === false || slot.k < run.failedK) { run.failedK = slot.k; }
            info.rec.failures = (info.rec.failures || 0) + 1;
            if (info.rec.failures >= 3) { info.rec.state = 'none'; info.rec.time = Date.now(); }
            return standIn('chunk unavailable');
        }
        info.rec.failures = 0;
        if (!run.lastChunk || slot.k > run.lastChunk.k) { run.lastChunk = { k: slot.k, bytes: chunks[pos.chunk] }; }
        if (pos.chunk >= chunks.length - 2) {   // prefetch the next piece
            loadPiece(info, variant, pos.index + 1);
        }
        return new Response(chunks[pos.chunk], { status: 200, headers: { 'Content-Type': 'video/mp2t' } });
    };

    // Replace ad segments (media sequence numbers unchanged): with the live
    // segment of another session covering the same time (by program date
    // time) when available, else with filler segments. Switches between
    // sources are marked as discontinuities.
    const fillAds = (text, info, isAd, backupLive = [], rec = null, backupMap = null) => {
        if (info.recSlots === undefined) { Object.assign(info, { recSlots: new Map(), fillerSeqs: new Set(), recRun: null, breakStartPdt: null }); }
        if (info.fillerK === undefined) { Object.assign(info, { fillerK: new Map(), backupSlots: new Map(), backupUsed: false, lastBackupPdt: null }); }
        const lines = text.split('\n');
        let seq = -1;
        for (const line of lines) {
            if (line.startsWith('#EXT-X-MEDIA-SEQUENCE:')) { seq = parseInt(line.slice(22), 10); break; }
        }
        const used = new Set();
        // fMP4 streams: each segment's init segment is declared by the last
        // EXT-X-MAP before it. Fillers have their own; MAP tags are written
        // wherever the init changes.
        const fmp4 = mp4Filler !== null && /^#EXT-X-MAP:/m.test(text);
        const FILLER_MAP = `#EXT-X-MAP:URI="${FILLER_ORIGIN}/init.mp4"`;
        let currentMap = null;
        let emittedMap = null;
        const findBackup = pdt => {
            if (Number.isFinite(pdt) === false) { return null; }
            let best = null;
            for (const b of backupLive) {
                if (used.has(b.uri) || Number.isFinite(b.pdt) === false) { continue; }
                const d = Math.abs(b.pdt - pdt);
                if (d <= 1100 && (best === null || d < Math.abs(best.pdt - pdt))) { best = b; }
            }
            return best;
        };
        const out = [];
        let tags = [];
        let inSegments = false;
        let prevSource = null;   // 'live' | 'backup' | 'recording' | 'filler'
        let edgeSource = 'live';
        // Low-latency prefetch hints may point at upcoming ad segments: drop
        // them whenever an ad is announced or present (as vaft does).
        const dropPrefetch = reAdMeta.test(text) || lines.some(l => l.startsWith('#EXTINF:') && isAd(l, -1));
        for (const line of lines) {
            if (line === '') { continue; }
            if (line.startsWith('#EXT-X-MAP:')) { currentMap = line; continue; }
            if (line.startsWith('#EXT-X-DATERANGE') && reAdMeta.test(line)) { continue; }
            if (line.startsWith('#EXT-X-TWITCH-PREFETCH:')) {
                if (prevSource === 'live' && dropPrefetch === false) { out.push(...tags.splice(0), line); }
                continue;
            }
            if (line.startsWith('#')) {
                if (line.startsWith('#EXTINF:') || line.startsWith('#EXT-X-PROGRAM-DATE-TIME') || line.startsWith('#EXT-X-DISCONTINUITY')) {
                    inSegments = true;
                }
                if (inSegments) { tags.push(line); } else { out.push(line); }
                continue;
            }
            const extinf = tags.find(t => t.startsWith('#EXTINF:')) || '';
            const pdtTag = tags.find(t => t.startsWith('#EXT-X-PROGRAM-DATE-TIME:'));
            const pdt = pdtTag ? Date.parse(pdtTag.slice(25)) : NaN;
            let source = 'live';
            let uri = line;
            if (isAd(extinf, seq)) {
                // (handleMedia sets the break's start from the ad run at the
                // edge; leftover ad slots of an ended break must not.)
                if (info.breakStartPdt === null && info.inBreak !== false && Number.isFinite(pdt)) { info.breakStartPdt = pdt; }
                // Decisions are kept per slot: a slot once served from
                // another session stays so (no rewind into the recording).
                let b = null;
                const kept = info.backupSlots.get(seq);
                if (kept !== undefined) {
                    b = { uri: kept };
                } else if (info.recSlots.has(seq) === false && info.fillerK.has(seq) === false) {
                    b = findBackup(pdt);
                    if (b !== null) {
                        info.backupSlots.set(seq, b.uri);
                        if (info.recRun !== null && info.recRun.startIndex !== null) {
                            info.backupUsed = true;   // no switch back to the (delayed) recording
                        } else if (Number.isFinite(pdt)) {
                            info.lastBackupPdt = pdt;   // a recording run starts after it
                        }
                    }
                }
                const slot = b === null ? recordingSlot(info, seq, pdt, rec) : null;
                if (b !== null) {
                    used.add(b.uri);
                    source = 'backup';
                    uri = b.uri;
                } else if (slot !== null) {
                    source = 'recording';
                    const name = (rec && rec.variant.video) || info.recVariantName || 'chunked';
                    info.recVariantName = name;
                    uri = `${FILLER_ORIGIN}/rec/${info.id}/${encodeURIComponent(name)}/${seq}.ts`;
                } else {
                    source = 'filler';
                    if (Number.isInteger(info.breakStartSeq) === false && info.inBreak !== false) { info.breakStartSeq = seq; }
                    // The filler's place in the break is fixed now: the player
                    // may ask for it after the break has ended.
                    let k = info.fillerK.get(seq);
                    if (k === undefined) {
                        k = Number.isInteger(info.breakStartSeq) ? Math.max(0, seq - info.breakStartSeq) : 0;
                        info.fillerK.set(seq, k);
                    }
                    uri = `${FILLER_ORIGIN}/${info.id}/${seq}/${k}.${fmp4 ? 'm4s' : 'ts'}`;
                }
            }
            if (prevSource !== null && source !== prevSource && tags.some(t => t.startsWith('#EXT-X-DISCONTINUITY')) === false) {
                tags.unshift('#EXT-X-DISCONTINUITY');
            }
            if (currentMap !== null || emittedMap !== null) {
                const want = source === 'filler' && fmp4 ? FILLER_MAP : (source === 'backup' && backupMap ? backupMap : currentMap);
                if (want !== null && want !== emittedMap) {
                    const d = tags.findIndex(t => t.startsWith('#EXT-X-DISCONTINUITY'));
                    tags.splice(d + 1, 0, want);
                    emittedMap = want;
                }
            }
            out.push(...(source === 'live' ? tags : tags.map(t => t.startsWith('#EXTINF:') ? t.replace(/,.*$/, ',live') : t)), uri);
            tags = [];
            prevSource = source;
            edgeSource = source;
            seq += 1;
        }
        out.push(...tags);
        info.edgeSource = edgeSource;
        return out.join('\n') + '\n';
    };

    const stripAds = text => {
        const lines = text.split(/\r?\n/);
        const header = [];
        const segments = [];
        let tags = [];
        let mediaSeq = -1;
        let seenSegment = false;
        for (const line of lines) {
            if (line === '') { continue; }
            if (line.startsWith('#EXT-X-MEDIA-SEQUENCE:')) {
                mediaSeq = parseInt(line.slice(22), 10);
                continue;
            }
            if (line.startsWith('#EXT-X-TWITCH-PREFETCH:')) { continue; }
            if (line.startsWith('#EXT-X-DATERANGE') && reAd.test(line)) { continue; }
            if (line.startsWith('#')) {
                if (seenSegment === false && /^#EXT(M3U|-X-VERSION|-X-TARGETDURATION|-X-TWITCH-ELAPSED-SECS|-X-TWITCH-TOTAL-SECS|-X-PLAYLIST-TYPE|-X-INDEPENDENT-SEGMENTS|-X-START)/.test(line)) {
                    header.push(line);
                    continue;
                }
                tags.push(line);
                continue;
            }
            seenSegment = true;
            const extinf = tags.find(t => t.startsWith('#EXTINF:')) || '';
            const isAd = extinf !== '' && /,live$/.test(extinf.trim()) === false;
            segments.push({ tags, uri: line, isAd });
            tags = [];
        }
        let leadingAds = 0;
        for (const s of segments) {
            if (s.isAd === false) { break; }
            leadingAds += 1;
        }
        const out = [...header];
        if (mediaSeq >= 0) {
            out.splice(Math.min(out.length, 3), 0, `#EXT-X-MEDIA-SEQUENCE:${mediaSeq + leadingAds}`);
        }
        let skippedAd = false;
        for (const s of segments) {
            if (s.isAd) { skippedAd = true; continue; }
            if (skippedAd && s.tags.some(t => t.startsWith('#EXT-X-DISCONTINUITY')) === false) {
                out.push('#EXT-X-DISCONTINUITY');
            }
            skippedAd = false;
            out.push(...s.tags, s.uri);
        }
        return out.join('\n') + '\n';
    };

    const tokenQuery = 'query PlaybackAccessToken_Template($login: String!, $isLive: Boolean!, $vodID: ID!, $isVod: Boolean!, $playerType: String!, $platform: String!) {  streamPlaybackAccessToken(channelName: $login, params: {platform: $platform, playerBackend: "mediaplayer", playerType: $playerType}) @include(if: $isLive) {    value    signature   authorization { isForbidden forbiddenReasonCode }   __typename  }  videoPlaybackAccessToken(id: $vodID, params: {platform: $platform, playerBackend: "mediaplayer", playerType: $playerType}) @include(if: $isVod) {    value    signature   __typename  }}';

    // Master playlist of a new playback session for a candidate.
    const fetchSession = async (info, cand) => {
        const key = candKey(cand);
        const cached = info.sessions.get(key);
        if (cached && (Date.now() - cached.time < 90000 || (info.backupCand && candKey(info.backupCand) === key))) { return cached; }
        const r = await gql({
            operationName: 'PlaybackAccessToken_Template',
            query: tokenQuery,
            variables: { isLive: true, login: info.channel, isVod: false, vodID: '', playerType: cand.type, platform: cand.platform },
        }, cand.fresh);
        if (r.status !== 200 || typeof r.body !== 'string') {
            wlog('token request failed', key, r.status);
            return null;
        }
        let token;
        try { token = JSON.parse(r.body).data.streamPlaybackAccessToken; } catch { }
        if (!token || !token.value || !token.signature) {
            wlog('no token', key);
            return null;
        }
        const u = new URL(info.masterURL);
        u.searchParams.set('sig', token.signature);
        u.searchParams.set('token', token.value);
        u.searchParams.delete('parent_domains');
        // A new playback session: Twitch ties ad decisions to the session.
        u.searchParams.delete('acmb');
        u.searchParams.set('p', String(Math.floor(Math.random() * 9000000) + 1000000));
        if (u.searchParams.has('play_session_id')) {
            let id = '';
            for (let i = 0; i < 32; i++) { id += Math.floor(Math.random() * 16).toString(16); }
            u.searchParams.set('play_session_id', id);
        }
        if (u.searchParams.has('platform')) { u.searchParams.set('platform', cand.platform); }
        if (u.searchParams.has('player_type')) { u.searchParams.set('player_type', cand.type); }
        const res = await realFetch(u.href);
        if (res.status !== 200) {
            wlog('session master failed', key, res.status);
            return null;
        }
        const text = await res.text();
        const session = { time: Date.now(), cand, text, variants: parseMaster(text) };
        info.sessions.set(key, session);
        return session;
    };

    const orderedCandidates = info => {
        const all = allCandidates.slice();
        if (info.goodCand) {
            const i = all.findIndex(c => candKey(c) === candKey(info.goodCand));
            if (i > 0) { all.unshift(all.splice(i, 1)[0]); }
        }
        return all;
    };

    // Is a candidate's session ad-free? Returns the session or null.
    const tryCandidate = async (info, cand) => {
        try {
            const s = await fetchSession(info, cand);
            if (s === null || s.variants.length === 0) { return null; }
            const res = await realFetch(s.variants[0].uri);
            if (res.status !== 200) { return null; }
            const text = await res.text();
            if (hasAds(text)) {
                wlog('session has ads', candKey(cand));
                info.sessions.delete(candKey(cand));
                return null;
            }
            return s;
        } catch (e) {
            wlog('session error', candKey(cand), e && e.message);
            return null;
        }
    };

    // Find an ad-free session, preferring the full quality ladder. Candidates
    // are tried in small parallel batches to keep stream startup fast.
    const findCleanSession = async (info, minVariants) => {
        let fallback = null;
        const cands = orderedCandidates(info);
        for (let i = 0; i < cands.length; i += 3) {
            const batch = cands.slice(i, i + 3);
            const results = await Promise.all(batch.map(c => tryCandidate(info, c)));
            for (const s of results) {
                if (s === null) { continue; }
                if (s.variants.length >= minVariants) {
                    info.goodCand = s.cand;
                    return s;
                }
                if (fallback === null) { fallback = s; }
            }
        }
        if (fallback !== null) { info.goodCand = fallback.cand; }
        return fallback;
    };

    // Fetch with a deadline: the player waits for our playlist responses,
    // so nothing slow may sit in their path.
    const fetchText = async (url, ms) => {
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), ms);
        try {
            const res = await realFetch(url, { signal: ctrl.signal });
            return res.status === 200 ? await res.text() : null;
        } catch {
            return null;
        } finally {
            clearTimeout(timer);
        }
    };
    const withDeadline = (promise, ms) => Promise.race([promise, new Promise(r => setTimeout(() => r(null), ms))]);

    // Background search for an ad-free session during a break. While none
    // exists (a commercial break run by the streamer reaches all sessions),
    // retry at most every 15 seconds.
    const searchBackup = (info, wanted) => {
        const now = Date.now();
        if (info.searching || info.backupCand !== null || now - info.lastBackupSearch < 15000) { return; }
        info.searching = true;
        info.lastBackupSearch = now;
        const cands = orderedCandidates(info).filter(c => info.current === null || candKey(c) !== candKey(info.current));
        (async () => {
            for (let i = 0; i < cands.length && info.inBreak; i += 4) {
                const batch = cands.slice(i, i + 4);
                const found = await Promise.all(batch.map(async cand => {
                    const sess = await withDeadline(fetchSession(info, cand).catch(() => null), 5000);
                    if (sess === null) { return null; }
                    const v = pickVariant(sess.variants, wanted);
                    if (v === null) { return null; }
                    const text = await fetchText(v.uri, 3000);
                    if (text === null) { return null; }
                    if (hasAds(text) || (info.sim !== null && CONFIG.simulateBackup === 'fail')) {
                        wlog('backup has ads', candKey(cand));
                        info.sessions.delete(candKey(cand));
                        return null;
                    }
                    return cand;
                }));
                const cand = found.find(c => c !== null);
                if (cand) {
                    wlog('backup ok', candKey(cand));
                    info.goodCand = cand;
                    info.backupCand = cand;
                    break;
                }
            }
        })().finally(() => { info.searching = false; });
    };

    // The backup session's current playlist for this variant (fast, or null).
    const getBackupPlaylist = async (info, mediaURL) => {
        const wanted = info.variants.get(mediaURL);
        searchBackup(info, wanted);
        const cand = info.backupCand;
        if (cand === null) { return null; }
        const sess = info.sessions.get(candKey(cand));
        const v = sess ? pickVariant(sess.variants, wanted) : null;
        if (v === null) { info.backupCand = null; return null; }
        const text = await fetchText(v.uri, 1500);
        if (text === null) { return null; }
        const segs = parseSegments(text);
        const edge = segs[segs.length - 1];
        if (edge === undefined || isLiveExtinf(edge.extinf) === false) {
            // The backup got an ad break too.
            wlog('backup has ads', candKey(cand));
            info.backupCand = null;
            info.sessions.delete(candKey(cand));
            return null;
        }
        return { text, cand, url: v.uri };
    };

    // When does the current ad break end? (from the ad's DATERANGE)
    // Estimated end of the break: the latest ad of the pod, plus the ads
    // still to come (assumed of the same length).
    const adBreakEnd = text => {
        let latest = null;
        for (const line of text.split('\n')) {
            if (line.startsWith('#EXT-X-DATERANGE') === false || line.includes('twitch-stitched-ad') === false) { continue; }
            const a = parseAttributes(line.slice(17));
            const start = Date.parse(a['START-DATE'] || '');
            const dur = parseFloat(a.DURATION || a['PLANNED-DURATION'] || '0');
            if (Number.isFinite(start) === false || dur <= 0) { continue; }
            if (latest === null || start > latest.start) {
                latest = {
                    start, dur,
                    left: Math.max(0, (parseInt(a['X-TV-TWITCH-AD-POD-LENGTH'] || '1', 10) || 1) - 1 -
                        (parseInt(a['X-TV-TWITCH-AD-POD-POSITION'] || '0', 10) || 0)),
                };
            }
        }
        return latest === null ? 0 : latest.start + latest.dur * 1000 * (1 + latest.left);
    };

    const textResponse = (text, res) => new Response(text, {
        status: res.status,
        statusText: res.statusText,
        headers: res.headers,
    });

    const registerVariants = (info, variants) => {
        for (const v of variants) {
            info.variants.set(v.uri, v);
            mediaToStream.set(v.uri, info);
        }
    };

    const handleMaster = async (input, init, url) => {
        const res = await realFetch(input, init);
        if (res.status !== 200) { return res; }
        const text = await res.text();
        const m = /\/channel\/hls\/([^/?#]+)\.m3u8/.exec(url);
        const channel = m ? decodeURIComponent(m[1]).toLowerCase() : '';
        let info = streams.get(channel);
        if (info === undefined) {
            info = {
                channel, sessions: new Map(), goodCand: null, current: null, backupCand: null,
                lastBackupSearch: 0, adActive: false, adEnd: 0, variants: new Map(),
                id: streams.size + 1, breakStartSeq: null, firstMedia: 0, sim: null, searching: false,
                rec: null, recRun: null, recSlots: new Map(), fillerSeqs: new Set(), breakStartPdt: null, recVariantName: '', streamStart: NaN,
                fillerK: new Map(), backupSlots: new Map(), backupUsed: false, lastBackupPdt: null, lastSeq: null,
            };
            streams.set(channel, info);
        }
        info.masterURL = url;
        info.sessions.clear();
        if (CONFIG.debug) {
            try {
                const sp = new URL(url).searchParams;
                wlog('usher params:', Array.from(sp.keys()).join(','));
            } catch { }
        }
        const originalVariants = parseMaster(text);
        // With a proxy for the media playlists, the player's own session is
        // ad-free already: keep it (full quality ladder).
        if (CONFIG.proxy) {
            info.current = null;
            registerVariants(info, originalVariants);
            wlog('proxy in use: serving the original session', channel);
            return textResponse(text, res);
        }
        // Serve an ad-free session from the start, if one can be found fast.
        const clean = await Promise.race([
            findCleanSession(info, originalVariants.length),
            new Promise(r => setTimeout(() => r(null), 6000)),
        ]);
        if (clean !== null && clean.variants.length !== 0) {
            info.current = clean.cand;
            registerVariants(info, clean.variants);
            wlog('serving ad-free session', candKey(clean.cand), `${clean.variants.length} variants`);
            return textResponse(clean.text, res);
        }
        info.current = null;
        registerVariants(info, originalVariants);
        wlog('serving original session', channel);
        return textResponse(text, res);
    };

    // Testing aid: treat the next 15 live segments (30 s) as an ad break.
    const simulatedAd = (text, info) => {
        if (!CONFIG.simulate) { return null; }
        if (info.firstMedia === 0) { info.firstMedia = Date.now(); }
        const m = /#EXT-X-MEDIA-SEQUENCE:(\d+)/.exec(text);
        if (m === null) { return null; }
        const first = parseInt(m[1], 10);
        const count = (text.match(/^#EXTINF/gm) || []).length;
        if (info.sim === null && Date.now() - info.firstMedia > CONFIG.simulate * 1000) {
            const len = CONFIG.simulateLength || 15;
            info.sim = { from: first + count, to: first + count + len, end: Date.now() + len * 2000 + 6000 };
            wlog('simulating an ad break', info.sim.from, info.sim.to);
        }
        return info.sim;
    };

    // A media playlist request which hangs (a stuck network path or proxy:
    // Chrome falls back from a proxy only when it refuses connections) is
    // given up after PLAYLIST_HANG ms: the player gets the previous playlist
    // and asks again, playing from its buffer meanwhile. Slow answers are
    // waited for: a late playlist still lists the next segments. A hang, or
    // two failures in a row (network or server errors), pause the proxy if
    // one is in use: playlists then go direct.
    // (Commercial breaks are covered by the recording without a proxy, so a
    // misbehaving proxy is paused quickly: stability first.)
    const PLAYLIST_HANG = 6000;
    // Three answers in a row slower than this: the proxy is paused. (Twitch's
    // own playlist servers can answer in 2-5 s for a while; that alone must
    // not move a session off the proxy.)
    const PLAYLIST_SLOW = 5000;
    let playlistSlowRun = 0;
    const lastPlaylist = new Map();   // url -> { text, time } (as served)
    const playlistMs = [];
    let playlistFailures = 0;
    let playlistStatsAt = Date.now();
    const playlistMiss = (why, hang) => {
        playlistFailures += 1;
        wlog(`playlist request ${why} (${playlistFailures} in a row)`);
        if (hang || playlistFailures === 2) { toMain({ type: 'playlistSlow' }); }
    };
    const fetchMediaPlaylist = async (input, init) => {
        const t0 = Date.now();
        const ctrl = new AbortController();
        let hung = false;
        // Only a proxy can hang where a direct request would not: without
        // one, requests wait like the player's own.
        const timer = CONFIG.proxy ? setTimeout(() => { hung = true; ctrl.abort(); }, PLAYLIST_HANG) : 0;
        const outer = (init && init.signal) || (input instanceof Request ? input.signal : null);
        if (outer) {
            if (outer.aborted) { ctrl.abort(); } else { outer.addEventListener('abort', () => ctrl.abort(), { once: true }); }
        }
        try {
            const res = await realFetch(input, Object.assign({}, init, { signal: ctrl.signal }));
            const text = res.status === 200 ? await res.text() : null;
            const ms = Date.now() - t0;
            if (res.status >= 500 || res.status === 429) {
                playlistMiss(`answered ${res.status}`, false);
                return { res, text, failed: true };
            }
            playlistFailures = 0;
            if (ms > PLAYLIST_SLOW) {
                playlistSlowRun += 1;
                if (playlistSlowRun === 3) { wlog(`playlist answers slow (${ms} ms)`); toMain({ type: 'playlistSlow' }); }
            } else {
                playlistSlowRun = 0;
            }
            if (CONFIG.debug && playlistMs.length < 5000) { playlistMs.push(ms); }
            if (ms > 2000) { wlog(`slow playlist: ${ms} ms`); }
            if (CONFIG.debug && Date.now() - playlistStatsAt > 60000 && playlistMs.length !== 0) {
                const s = playlistMs.slice().sort((a, b) => a - b);
                wlog(`playlists: ${s.length} in ${Math.round((Date.now() - playlistStatsAt) / 1000)} s, median ${s[s.length >> 1]} ms, max ${s[s.length - 1]} ms`);
                playlistMs.length = 0;
                playlistStatsAt = Date.now();
            }
            return { res, text, failed: false };
        } catch (e) {
            if (outer && outer.aborted) { throw e; }   // cancelled by the player
            playlistMiss(hung ? `hung for ${PLAYLIST_HANG / 1000} s` : `failed after ${Date.now() - t0} ms (${e && e.message})`, hung);
            throw Object.assign(e, { network: true });
        } finally {
            clearTimeout(timer);
        }
    };
    const previousPlaylist = url => {
        const last = lastPlaylist.get(url);
        return last && Date.now() - last.time < 30000
            ? new Response(last.text, { status: 200, headers: { 'Content-Type': 'application/vnd.apple.mpegurl' } })
            : null;
    };

    const handleMedia = async (input, init, url, info) => {
        let got;
        try {
            got = await fetchMediaPlaylist(input, init);
        } catch (e) {
            const prev = e && e.network ? previousPlaylist(url) : null;
            if (prev !== null) { return prev; }
            throw e;
        }
        const res = got.res;
        if (got.failed) { return previousPlaylist(url) || res; }
        if (res.status !== 200) { return res; }
        let text = got.text;
        const original = text;
        const sim = simulatedAd(text, info);
        const segs = parseSegments(text);
        // The stream's start (wall clock): for recordings without times
        const elapsedTag = /#EXT-X-TWITCH-ELAPSED-SECS:([\d.]+)/.exec(text);
        if (elapsedTag !== null && segs.length !== 0 && Number.isFinite(segs[0].pdt)) {
            const start = segs[0].pdt - parseFloat(elapsedTag[1]) * 1000;
            const drift = Number.isFinite(info.streamStart) ? start - info.streamStart : 0;
            if (Math.abs(drift) > 1000) { wlog(`stream start moved by ${Math.round(drift / 100) / 10} s`); }
            // A new broadcast restarts the numbering: forget what belonged
            // to the previous one. (A moved start alone only gets the
            // recording checked again.)
            if (Number.isInteger(info.lastSeq) && segs[segs.length - 1].seq < info.lastSeq - 30) {
                wlog('new broadcast: per-broadcast state reset');
                Object.assign(info, { rec: null, recRun: null, breakStartPdt: null, breakStartSeq: null, backupUsed: false, lastBackupPdt: null, adActive: false });
                for (const m of [info.recSlots, info.fillerSeqs, info.fillerK, info.backupSlots]) { if (m) { m.clear(); } }
            } else if (Math.abs(drift) > 10000) {
                // The broadcast changed without a numbering drop: end the
                // previous break's state (slot decisions stay), look the
                // recording up again.
                Object.assign(info, { adActive: false, recRun: null, breakStartPdt: null, breakStartSeq: null, backupUsed: false, lastBackupPdt: null, rec: null });
            }
            info.streamStart = start;
        }
        const totalTag = /#EXT-X-TWITCH-TOTAL-SECS:([\d.]+)/.exec(text);
        if (totalTag !== null) { info.liveTotal = parseFloat(totalTag[1]); }
        if (segs.length !== 0) { info.lastSeq = segs[segs.length - 1].seq; }
        const isAd = (extinf, seq) => isLiveExtinf(extinf) === false ||
            (sim !== null && seq >= sim.from && seq < sim.to);
        const adCount = segs.filter(sg => isAd(sg.extinf, sg.seq)).length;
        // A break is in progress when the newest segment is an ad.
        const edge = segs[segs.length - 1];
        const inBreak = edge !== undefined && isAd(edge.extinf, edge.seq);
        info.inBreak = inBreak;
        if (inBreak && info.adActive === false) {
            // A new break: it starts with the ad run which reaches the edge
            let i = segs.length - 1;
            while (i > 0 && isAd(segs[i - 1].extinf, segs[i - 1].seq)) { i -= 1; }
            info.breakStartSeq = segs[i].seq;
            info.breakStartPdt = Number.isFinite(segs[i].pdt) ? segs[i].pdt : null;
            info.recRun = null;
            info.backupUsed = false;
            info.lastBackupPdt = null;
        }
        if (adCount !== 0) {
            if (CONFIG.debug) { wlog(`ad playlist: ${segs.length} segments, ${adCount} ads${inBreak ? '' : ' (break over)'}${sim ? ' (simulated)' : ''}`); }
            let backupLive = [];
            let backup = null;
            if (inBreak && (sim === null || CONFIG.simulateBackup !== '')) {
                backup = await getBackupPlaylist(info, url);
                if (backup !== null) { backupLive = parseSegments(backup.text).filter(sg => isLiveExtinf(sg.extinf)); }
            }
            let rec = null;
            const isFmp4 = /^#EXT-X-MAP:/m.test(text);
            if (inBreak && backupLive.length === 0 && CONFIG.recording !== false && isFmp4 === false) {
                findRecording(info);
                rec = await recordingContext(info, url);
            }
            if (fillerTemplate !== null || mp4Filler !== null || backupLive.length !== 0 || rec !== null || info.recSlots.size !== 0) {
                let backupMap = null;
                if (backup !== null && isFmp4) {
                    const mm = /^#EXT-X-MAP:URI="([^"]+)"(.*)$/m.exec(backup.text);
                    if (mm) { try { backupMap = `#EXT-X-MAP:URI="${new URL(mm[1], backup.url).href}"${mm[2]}`; } catch { } }
                }
                text = fillAds(text, info, isAd, backupLive, rec, backupMap);
            } else {
                text = cleanMetadata(stripAds(text));
                info.edgeSource = 'strip';
            }
        } else {
            text = cleanMetadata(text);
        }
        // Forget slot decisions which left the playlist window
        if (segs.length !== 0 && (info.recSlots.size !== 0 || info.fillerSeqs.size !== 0 || (info.fillerK && info.fillerK.size !== 0))) {
            const first = segs[0].seq;
            for (const k of info.recSlots.keys()) { if (k < first) { info.recSlots.delete(k); } }
            for (const k of info.fillerSeqs) { if (k < first) { info.fillerSeqs.delete(k); } }
            for (const m of [info.fillerK, info.backupSlots]) { if (m) { for (const k of m.keys()) { if (k < first) { m.delete(k); } } } }
        }
        if (inBreak) {
            const mode = info.edgeSource === 'backup' ? 'backup' : info.edgeSource === 'strip' ? 'strip'
                : info.edgeSource === 'recording' ? 'recording' : 'filler';
            const recSoon = mode === 'filler' && recordingUsable(info) && info.rec.playable === true;
            const recPending = mode === 'filler' && CONFIG.recording !== false && info.rec !== null && info.rec.state === 'pending';
            const end = sim !== null ? sim.end : (adBreakEnd(original) || info.adEnd);
            if (info.adActive === false || info.adMode !== mode || info.adRecSoon !== recSoon || info.adRecPending !== recPending || Math.abs(end - info.adEnd) > 1500) {
                info.adActive = true;
                info.adMode = mode;
                info.adRecSoon = recSoon;
                info.adRecPending = recPending;
                info.adEnd = end;
                toMain({ type: 'adState', active: true, mode, end, recSoon, recPending, delay: info.recRun !== null ? info.recRun.delay : 0 });
            }
        } else if (info.adActive) {
            info.adActive = false;
            info.adMode = '';
            info.adRecSoon = false;
            info.adEnd = 0;
            info.backupCand = null;
            info.breakStartSeq = null;
            info.breakStartPdt = null;
            info.recRun = null;
            toMain({ type: 'adState', active: false });
        }
        lastPlaylist.set(url, { text, time: Date.now() });
        return textResponse(text, res);
    };

    if (CONFIG.__test) {
        self.__adblockerTwitchTest = { fillAds, fillerSegment, countAdSegments, cleanMetadata, adBreakEnd, parseSegments, splitChunks, parseRecPlaylist, recordingSlot, walkChunks, shiftTimestamps, mp4FillerSegment, mp4Filler: () => mp4Filler };
    }

    const handleFiller = url => {
        const m = /\/(\d+)\/(\d+)\/(\d+)\.ts$/.exec(url);
        const k = m ? parseInt(m[3], 10) : 0;   // its place in the break
        // 2 s per segment, plus a margin so that the first filler follows
        // the original timeline's start.
        const body = fillerSegment((90000 * 10 + k * 180000) % TS_MOD);
        return new Response(body, { status: 200, headers: { 'Content-Type': 'video/mp2t', 'Content-Length': String(body.length) } });
    };

    const urlOf = input => typeof input === 'string' ? input
        : (input instanceof Request ? input.url : String(input));

    self.fetch = function(input, init) {
        let url;
        try { url = urlOf(input); } catch { return realFetch(input, init); }
        if (url.startsWith(FILLER_ORIGIN)) {
            if (url.includes('/rec/')) {
                return handleRecordingSlot(url).catch(e => {
                    wlog('recording slot error', e && e.message);
                    return new Response(fillerTemplate !== null ? fillerSegment(90000 * 10) : new Uint8Array(0), { status: 200, headers: { 'Content-Type': 'video/mp2t' } });
                });
            }
            if (mp4Filler !== null && url.endsWith('/init.mp4')) {
                return Promise.resolve(new Response(mp4Filler.init.slice(), { status: 200, headers: { 'Content-Type': 'video/mp4' } }));
            }
            if (mp4Filler !== null && url.endsWith('.m4s')) {
                const m = /\/(\d+)\.m4s$/.exec(url);
                return Promise.resolve(new Response(mp4FillerSegment(m ? parseInt(m[1], 10) : 0), { status: 200, headers: { 'Content-Type': 'video/mp4' } }));
            }
            return Promise.resolve(handleFiller(url));
        }
        if (/\/channel\/hls\/[^/?#]+\.m3u8/.test(url) && url.includes('picture-by-picture') === false) {
            return handleMaster(input, init, url).catch(e => {
                wlog('master error', e && e.message);
                return realFetch(input, init);
            });
        }
        if (url.includes('.m3u8')) {
            const info = mediaToStream.get(url);
            if (info !== undefined) {
                return handleMedia(input, init, url, info).catch(e => {
                    wlog('media error', e && e.message);
                    if (e && (e.network || e.name === 'AbortError')) { throw e; }   // the player retries
                    return realFetch(input, init);
                });
            }
        }
        return realFetch(input, init);
    };
}

const NativeWorker = window.Worker;

function readBlobSync(url) {
    try {
        const xhr = new XMLHttpRequest();
        xhr.open('GET', url, false);
        xhr.send();
        return xhr.status === 200 || xhr.status === 0 ? xhr.responseText : null;
    } catch {
        return null;
    }
}

function isTwitchPlayerWorker(url, source) {
    if (typeof source === 'string' && /wasmworker|amazon-ivs|ivs-worker/i.test(source)) { return true; }
    return /wasmworker|amazon-ivs/i.test(url);
}

class Worker extends NativeWorker {
    constructor(scriptURL, options) {
        const url = String(scriptURL);
        let source = null;
        if (url.startsWith('blob:')) { source = readBlobSync(url); }
        if (isTwitchPlayerWorker(url, source) === false) {
            super(scriptURL, options);
            return;
        }
        const original = source !== null
            ? source
            : `importScripts(${JSON.stringify(new URL(url, location.href).href)});`;
        const code = `(${workerMain.toString()})(${JSON.stringify(workerConfig())});\n${original}`;
        const blobURL = URL.createObjectURL(new Blob([code], { type: 'text/javascript' }));
        super(blobURL, options);
        setTimeout(() => URL.revokeObjectURL(blobURL), 10000);
        const channel = new MessageChannel();
        const port = channel.port1;
        workerPorts.add(port);
        port.onmessage = ev => onWorkerMessage(port, ev);
        super.postMessage({ __adblockerInit: true, config: workerConfig() }, [channel.port2]);
        log('player worker wrapped');
    }
}

try {
    Object.defineProperty(Worker, 'name', { value: 'Worker' });
    window.Worker = Worker;
} catch {
}

})();
