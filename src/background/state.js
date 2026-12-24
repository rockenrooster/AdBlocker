// Settings and shared data for the service worker.

import { PublicSuffixList, normalizeHostname } from '../core/hostname.js';

export const DEFAULT_SETTINGS = Object.freeze({
    version: 1,
    enabledLists: {},          // listId -> bool (overrides defaults)
    trustedSites: [],          // hostnames where the blocker is disabled
    customFilters: '',
    trustCustomFilters: false,
    showBadge: true,
    cosmeticFiltering: true,
    strictBlocking: true,
    popupBlocking: true,
    youtube: true,             // dedicated YouTube protections
    youtubeSkipper: true,      // fallback ad skipper
    twitch: true,              // dedicated Twitch ad blocking
    twitchBanner: true,        // show a small "ad blocked" banner on Twitch
    twitchRecording: true,     // commercial breaks: show the stream from the broadcast's recording
    perSite: {},               // host -> { noCosmetic, noPopups, noFonts, noScripting }
    contextMenu: true,
    checkAppUpdates: true,     // ask GitHub once a day for a newer version of AdBlocker
    advancedUser: false,       // show the dynamic filtering matrix in the popup
    firewallRules: '',         // permanent dynamic filtering rules (uBO syntax)
    blockCspReports: false,    // privacy: block CSP violation reports
    noPrefetch: true,          // privacy: disable network prediction
    noHyperlinkAuditing: true, // privacy: disable <a ping>
    webrtcNoLeak: false,       // privacy: keep WebRTC from exposing local IPs
    importedLists: [],         // URLs of filter lists imported by the user
    twitchProxy: '',           // your own proxy for Twitch playlist requests (scheme://[user:pass@]host:port)
    twitchPublicProxy: false,  // else (opt-in): TTV LOL PRO's public proxy (live stream during commercial breaks)
});

let settingsCache = null;
let settingsPromise = null;

export async function getSettings() {
    if (settingsCache !== null) { return settingsCache; }
    if (settingsPromise === null) {
        settingsPromise = chrome.storage.local.get('settings').then(r => {
            settingsCache = { ...DEFAULT_SETTINGS, ...(r.settings || {}) };
            return settingsCache;
        });
    }
    return settingsPromise;
}

export async function saveSettings(patch) {
    const s = await getSettings();
    Object.assign(s, patch);
    settingsCache = s;
    await chrome.storage.local.set({ settings: s });
    return s;
}

chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes.settings) {
        settingsCache = { ...DEFAULT_SETTINGS, ...(changes.settings.newValue || {}) };
    }
});

// ---------------------------------------------------------------------------

let listsInfo = null;
export async function getListsInfo() {
    if (listsInfo === null) {
        const res = await fetch(chrome.runtime.getURL('/data/lists.json'));
        listsInfo = await res.json();
    }
    return listsInfo;
}

export async function isListEnabled(listId) {
    const s = await getSettings();
    const info = await getListsInfo();
    const meta = info.lists.find(l => l.id === listId);
    if (meta === undefined) { return false; }
    return s.enabledLists[listId] ?? meta.enabled;
}

// Set of enabled list indices (+ the user's own filters).
export const USER_LIST_INDEX = 1000;
export async function enabledListIndices() {
    const s = await getSettings();
    const info = await getListsInfo();
    const out = new Set([USER_LIST_INDEX]);
    for (const meta of info.lists) {
        if (s.enabledLists[meta.id] ?? meta.enabled) { out.add(meta.index); }
    }
    return out;
}

// ---------------------------------------------------------------------------

let psl = null;
let pslPromise = null;
export async function getPSL() {
    if (psl !== null) { return psl; }
    if (pslPromise === null) {
        pslPromise = fetch(chrome.runtime.getURL('/data/psl.json'))
            .then(r => r.json())
            .then(data => { psl = new PublicSuffixList(data); return psl; });
    }
    return pslPromise;
}

// ---------------------------------------------------------------------------

export function hostnameFromURL(url) {
    try {
        const u = new URL(url);
        if (u.protocol !== 'http:' && u.protocol !== 'https:') { return ''; }
        return normalizeHostname(u.hostname);
    } catch {
        return '';
    }
}

// Trusted sites: exact hostnames or parent domains of the visited hostname.
export function isTrustedHost(settings, hostname) {
    if (hostname === '') { return false; }
    for (const t of settings.trustedSites) {
        if (hostname === t || hostname.endsWith(`.${t}`)) { return true; }
    }
    return false;
}

export function perSiteSwitches(settings, hostname) {
    const out = {};
    let h = hostname;
    for (;;) {
        const sw = settings.perSite[h];
        if (sw) {
            for (const [k, v] of Object.entries(sw)) {
                if (out[k] === undefined) { out[k] = v; }
            }
        }
        const pos = h.indexOf('.');
        if (pos === -1) { break; }
        h = h.slice(pos + 1);
    }
    return out;
}

// Match patterns for a hostname and its subdomains.
export function matchPatternsForHost(hostname) {
    if (/^\d+\.\d+\.\d+\.\d+$/.test(hostname) || hostname.includes(':')) {
        return [`*://${hostname}/*`];
    }
    return [`*://*.${hostname}/*`];
}
