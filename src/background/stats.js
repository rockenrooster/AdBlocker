// Per-tab statistics (badge), lifetime counter, strict blocking.

import { getSettings, hostnameFromURL, isTrustedHost } from './state.js';

const tabs = new Map();   // tabId -> { blocked, allowed, domains: {domain: n}, url }
let restored = false;
let lifetime = null;
let dirty = false;

async function restore() {
    if (restored) { return; }
    restored = true;
    try {
        const r = await chrome.storage.session.get('tabStats');
        for (const [k, v] of Object.entries(r.tabStats || {})) {
            if (tabs.has(Number(k)) === false) { tabs.set(Number(k), v); }
        }
    } catch {
    }
    const l = await chrome.storage.local.get('lifetimeBlocked');
    lifetime = l.lifetimeBlocked || 0;
}

let persistTimer;
function persistSoon() {
    dirty = true;
    if (persistTimer !== undefined) { return; }
    persistTimer = setTimeout(async () => {
        persistTimer = undefined;
        if (dirty === false) { return; }
        dirty = false;
        const obj = {};
        for (const [k, v] of tabs) { obj[k] = v; }
        try {
            await chrome.storage.session.set({ tabStats: obj });
            await chrome.storage.local.set({ lifetimeBlocked: lifetime });
        } catch {
        }
    }, 1500);
}

const badgeTimers = new Map();
function updateBadgeSoon(tabId) {
    if (badgeTimers.has(tabId)) { return; }
    badgeTimers.set(tabId, setTimeout(async () => {
        badgeTimers.delete(tabId);
        const s = await getSettings();
        const st = tabs.get(tabId);
        let text = '';
        if (s.showBadge && st && st.blocked > 0) {
            text = st.blocked > 999 ? `${Math.floor(st.blocked / 1000)}k` : String(st.blocked);
        }
        try {
            await chrome.action.setBadgeText({ tabId, text });
        } catch {
        }
    }, 250));
}

function statsFor(tabId) {
    let st = tabs.get(tabId);
    if (st === undefined) {
        st = { blocked: 0, domains: {}, seen: {}, url: '' };
        tabs.set(tabId, st);
    }
    return st;
}

async function count(tabId, url) {
    await restore();
    lifetime += 1;
    if (tabId >= 0) {
        const st = statsFor(tabId);
        st.blocked += 1;
        const d = hostnameFromURL(url);
        if (d !== '') { st.domains[d] = (st.domains[d] || 0) + 1; }
        updateBadgeSoon(tabId);
    }
    persistSoon();
}

// Every request: hostnames contacted by the page (dynamic filtering matrix).
export async function onBeforeRequest(details) {
    if (details.tabId < 0 || details.type === 'main_frame') { return; }
    await restore();
    const st = statsFor(details.tabId);
    const d = hostnameFromURL(details.url);
    if (d === '') { return; }
    st.seen ??= {};
    st.seen[d] = (st.seen[d] || 0) + 1;
    persistSoon();
}

const strictListeners = new Set();
export function onStrictBlock(fn) { strictListeners.add(fn); }

export async function onErrorOccurred(details) {
    if (details.error !== 'net::ERR_BLOCKED_BY_CLIENT') { return; }
    if (details.type === 'main_frame') {
        for (const fn of strictListeners) { fn(details); }
        return;
    }
    await count(details.tabId, details.url);
}

export async function onBeforeRedirect(details) {
    const target = details.redirectUrl || '';
    if (target.startsWith(chrome.runtime.getURL('/web_accessible_resources/')) === false) { return; }
    await count(details.tabId, details.url);
}

export async function onMainFrameCommitted(details) {
    if (details.frameId !== 0) { return; }
    await restore();
    const prev = tabs.get(details.tabId);
    // Keep counts across same-document reloads of the same URL? No: like
    // uBO, counts are per page load.
    tabs.set(details.tabId, { blocked: 0, domains: {}, seen: {}, url: details.url });
    if (prev && prev.blocked > 0) { updateBadgeSoon(details.tabId); }
    persistSoon();
}

// Requests made before the document committed are attributed to the
// previous page; reassign the main frame URL when it is known.
export function noteTabURL(tabId, url) {
    const st = tabs.get(tabId);
    if (st !== undefined) { st.url = url; }
}

export function forgetStatsTab(tabId) {
    tabs.delete(tabId);
    persistSoon();
}

export async function getTabStats(tabId) {
    await restore();
    const st = tabs.get(tabId) || { blocked: 0, domains: {}, seen: {}, url: '' };
    return { ...st, lifetime };
}

export async function getLifetime() {
    await restore();
    return lifetime;
}

export async function refreshAllBadges() {
    for (const tabId of tabs.keys()) { updateBadgeSoon(tabId); }
}

// Strict blocking: navigation to a blocked site shows a warning page.
export async function handleStrictBlock(details) {
    const s = await getSettings();
    const hostname = hostnameFromURL(details.url);
    if (hostname === '' || isTrustedHost(s, hostname)) { return; }
    if (details.tabId < 0) { return; }
    const page = chrome.runtime.getURL(`/ui/blocked.html#${encodeURIComponent(details.url)}`);
    try {
        await chrome.tabs.update(details.tabId, { url: page });
    } catch {
    }
}
