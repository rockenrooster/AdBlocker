// Optional: send Twitch's video playlist requests (only those) through a
// proxy. Twitch puts commercial breaks in every viewer's stream in most
// countries; a proxy in a country without them gets the stream instead
// (the approach of TTV LOL PRO). Off unless the user sets a proxy.

import { getSettings } from './state.js';

const SCHEMES = { 'http:': 'PROXY', 'https:': 'HTTPS', 'socks4:': 'SOCKS', 'socks5:': 'SOCKS5' };
const DEFAULT_PORTS = { 'http:': 80, 'https:': 443, 'socks4:': 1080, 'socks5:': 1080 };

// Returns { type, host, port, username, password } or null.
export function parseProxy(value) {
    const v = String(value || '').trim();
    if (v === '') { return null; }
    let u;
    try { u = new URL(v); } catch { return null; }
    const type = SCHEMES[u.protocol];
    if (type === undefined || u.hostname === '' || (u.pathname !== '' && u.pathname !== '/') || u.search !== '' || u.hash !== '') { return null; }
    return {
        type,
        host: u.hostname.replace(/^\[|\]$/g, ''),
        port: Number(u.port) || DEFAULT_PORTS[u.protocol],
        username: decodeURIComponent(u.username || ''),
        password: decodeURIComponent(u.password || ''),
    };
}

// Twitch decides whether to put ads in a stream on each media playlist
// request (measured: master playlist direct + media playlists through the
// proxy = no ads), so only the media playlist hosts use the proxy.
export function pacScript(proxy) {
    const target = `${proxy.type} ${proxy.host.includes(':') ? `[${proxy.host}]` : proxy.host}:${proxy.port}`;
    return [
        'function FindProxyForURL(url, host) {',
        "    if (shExpMatch(host, '*.playlist.ttvnw.net') || shExpMatch(host, '*.playlist.live-video.net') ||",
        "        shExpMatch(host, 'video-weaver.*.hls.ttvnw.net')) {",
        `        return '${target}; DIRECT';`,
        '    }',
        "    return 'DIRECT';",
        '}',
    ].join('\n');
}

// The proxy is used for the whole session: moving a playing session's
// playlists to another route mid-stream changes their content (ad-free
// instead of ad-stitched), which Twitch's player doesn't survive.
let active = null;   // parsed proxy in use

// TTV LOL PRO's public proxy (run by that project for this purpose).
export const PUBLIC_PROXY = 'http://chromium.api.cdn-perfprod.com:2023';

// Is the computer using a proxy of its own (e.g. a company proxy)? Then our
// PAC script, which sends everything else DIRECT, would break browsing: the
// public proxy isn't used by default. Two unrelated servers reached through
// the same address mean a proxy. Checked while Chrome uses the system
// settings, i.e. before our PAC script is in place.
// Returns true (a proxy is used), false, or null (couldn't tell yet).
async function systemProxyInUse() {
    const stored = await chrome.storage.local.get('systemProxy');
    if (typeof stored.systemProxy === 'boolean') { return stored.systemProxy; }
    // Connectivity checks of two different companies (never filtered).
    const urls = ['https://www.gstatic.com/generate_204', 'https://www.apple.com/library/test/success.html'];
    const ips = new Map();
    const listener = d => { if (urls.some(u => d.url.startsWith(u))) { ips.set(d.url.slice(0, 30), d.ip || ''); } };
    chrome.webRequest.onCompleted.addListener(listener, { urls: urls.map(u => `${u}*`) });
    try {
        await Promise.all(urls.map(u => fetch(`${u}?r=${Date.now()}`, { cache: 'no-store', credentials: 'omit' }).catch(() => null)));
        await new Promise(r => setTimeout(r, 300));
    } finally {
        chrome.webRequest.onCompleted.removeListener(listener);
    }
    const seen = Array.from(ips.values());
    if (seen.length !== 2 || seen.includes('')) { return null; }   // inconclusive: retry later
    const used = seen[0] === seen[1];
    await chrome.storage.local.set({ systemProxy: used });
    return used;
}

// A proxy which makes Twitch's playlist requests too slow is paused for a
// while (playlists go direct; commercial breaks then show the countdown).
const PAUSE_MS = 10 * 60 * 1000;
export async function reportSlowPlaylists() {
    const s = await getSettings();
    if (s.twitch !== true || (await effectiveProxy(s)).proxy === null) { return { paused: false }; }
    const until = Date.now() + PAUSE_MS;
    await chrome.storage.session.set({ twitchProxyPausedUntil: until, twitchProxyError: 'Twitch playlists too slow through the proxy: paused for 10 minutes' });
    chrome.alarms.create('twitch-proxy-resume', { when: until + 1000 });
    await applyTwitchProxy();
    return { paused: true, until };
}

async function pausedUntil() {
    const r = await chrome.storage.session.get('twitchProxyPausedUntil');
    return r.twitchProxyPausedUntil > Date.now() ? r.twitchProxyPausedUntil : 0;
}

// The proxy to use: your own, else the public one (unless turned off, or
// the computer uses a proxy of its own).
async function effectiveProxy(s) {
    if (await pausedUntil()) { return { proxy: null, source: 'paused' }; }
    const own = parseProxy(s.twitchProxy);
    if (own !== null) { return { proxy: own, source: 'own' }; }
    if (s.twitchPublicProxy !== true) { return { proxy: null, source: 'off' }; }
    let control = '';
    try { control = (await chrome.proxy.settings.get({ incognito: false })).levelOfControl; } catch { }
    if (control !== 'controlled_by_this_extension') {
        const sys = await systemProxyInUse();
        if (sys === true) { return { proxy: null, source: 'system-proxy' }; }
        if (sys === null) { return { proxy: null, source: 'checking' }; }   // fail safe; retried later
    }
    return { proxy: parseProxy(PUBLIC_PROXY), source: 'public' };
}

export async function twitchProxyInUse() {
    const s = await getSettings();
    return s.twitch && (await effectiveProxy(s)).proxy !== null;
}

export async function applyTwitchProxy() {
    const s = await getSettings();
    const eff = s.twitch ? await effectiveProxy(s) : { proxy: null, source: 'off' };
    const proxy = eff.proxy;
    active = proxy;
    try {
        const cur = await chrome.proxy.settings.get({ incognito: false });
        if (proxy === null) {
            if (cur.levelOfControl === 'controlled_by_this_extension') {
                await chrome.proxy.settings.clear({ scope: 'regular' });
            }
            return { ok: true, state: 'off' };
        }
        if (cur.levelOfControl === 'controlled_by_other_extensions' || cur.levelOfControl === 'not_controllable') {
            return { ok: false, state: 'conflict', error: 'Another extension (or a policy) controls Chrome\'s proxy settings.' };
        }
        await chrome.proxy.settings.set({ value: { mode: 'pac_script', pacScript: { data: pacScript(proxy) } }, scope: 'regular' });
        await chrome.storage.session.remove('twitchProxyError');
        return { ok: true, state: 'on' };
    } catch (e) {
        return { ok: false, state: 'error', error: e.message };
    }
}

export async function twitchProxyStatus() {
    const s = await getSettings();
    const proxy = parseProxy(s.twitchProxy);
    let control = '';
    try { control = (await chrome.proxy.settings.get({ incognito: false })).levelOfControl; } catch { }
    const { twitchProxyError } = await chrome.storage.session.get('twitchProxyError');
    const eff = await effectiveProxy(s);
    return {
        configured: proxy !== null,
        valid: s.twitchProxy.trim() === '' || proxy !== null,
        source: eff.source,
        publicProxy: s.twitchPublicProxy === true,
        active: eff.proxy !== null && s.twitch && control === 'controlled_by_this_extension',
        conflict: control === 'controlled_by_other_extensions',
        lastError: twitchProxyError || '',
    };
}

// Proxy errors (e.g. proxy unreachable): requests fall back to direct.
chrome.proxy.onProxyError.addListener(details => {
    chrome.storage.session.set({ twitchProxyError: `${details.error}${details.details ? ` (${details.details})` : ''}` }).catch(() => {});
});

// Proxy authentication (the configured proxy, even when not active yet)
async function credentials() {
    if (active !== null) { return active; }
    return parseProxy((await getSettings()).twitchProxy);
}
chrome.webRequest.onAuthRequired.addListener((details, callback) => {
    if (details.isProxy !== true) { callback({}); return; }
    credentials().then(p => {
        if (p && p.username !== '' && details.challenger && details.challenger.host === p.host) {
            callback({ authCredentials: { username: p.username, password: p.password } });
        } else {
            callback({});
        }
    }, () => callback({}));
}, { urls: ['<all_urls>'] }, ['asyncBlocking']);
