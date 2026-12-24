// Scriptlet injection management.
//
// Scriptlet bundles (generated at build time, one per list and hostname
// bucket) are registered as MAIN-world content scripts at document_start,
// only for the sites which need them: when a navigation to a site with
// scriptlets starts, the site is added to the registration of the matching
// bundles (the registration persists afterwards). For that first navigation,
// a guarded executeScript() injection is also done as a fallback.

import {
    getSettings, getListsInfo, getPSL, isListEnabled, hostnameFromURL,
    isTrustedHost, perSiteSwitches, matchPatternsForHost,
} from './state.js';
import { hostnameLookupKeys, keyLabelOf, shardOf } from '../core/hostname.js';
import { getCompiledCustom } from './custom.js';
import { scriptletRuntime } from '../scriptlets/runtime.js';

const MAX_SITES = 4000;
const hostIndexCache = new Map();   // `${listId}/${bucket}` -> Promise<Set>
let siteMap = null;                 // { 'listId|bucket': { domain: timestamp } }
let siteMapPromise = null;
const pending = new Map();          // `${tabId}:${frameId}` -> [files]
let queue = Promise.resolve();

function serialize(fn) {
    const p = queue.then(fn, fn);
    queue = p.catch(() => {});
    return p;
}

async function getSiteMap() {
    if (siteMap !== null) { return siteMap; }
    if (siteMapPromise === null) {
        siteMapPromise = chrome.storage.local.get('scriptletSites').then(r => {
            siteMap = r.scriptletSites || {};
            return siteMap;
        });
    }
    return siteMapPromise;
}

let saveTimer;
function saveSiteMapSoon() {
    if (saveTimer !== undefined) { return; }
    saveTimer = setTimeout(() => {
        saveTimer = undefined;
        chrome.storage.local.set({ scriptletSites: siteMap });
    }, 2000);
}

async function loadHostIndex(listId, bucket) {
    const key = `${listId}/${bucket}`;
    let p = hostIndexCache.get(key);
    if (p === undefined) {
        p = fetch(chrome.runtime.getURL(`/data/scriptlets/${listId}/hosts-${bucket}.json`))
            .then(r => r.ok ? r.json() : [])
            .then(a => new Set(a))
            .catch(() => new Set());
        hostIndexCache.set(key, p);
    }
    return p;
}

// Which bundles have scriptlets for this hostname?
async function findBundles(hostname) {
    const info = await getListsInfo();
    const psl = await getPSL();
    const keys = hostnameLookupKeys(hostname, psl);
    const label = keyLabelOf(hostname, psl);
    const out = [];
    for (const [listId, li] of Object.entries(info.scriptlets.lists)) {
        if (await isListEnabled(listId) === false) { continue; }
        const candidates = new Set([shardOf(label, li.bucketCount), 'ps']);
        for (const bucket of candidates) {
            if (li.buckets.includes(bucket) === false) { continue; }
            const hosts = await loadHostIndex(listId, bucket);
            if (keys.some(k => hosts.has(k))) {
                out.push({ listId, bucket, file: `scriptlets/${listId}/${bucket}.js` });
            }
        }
    }
    return out;
}

async function excludeMatches() {
    const s = await getSettings();
    const out = [];
    for (const t of s.trustedSites) { out.push(...matchPatternsForHost(t)); }
    for (const [host, sw] of Object.entries(s.perSite)) {
        if (sw.noScriptlets) { out.push(...matchPatternsForHost(host)); }
    }
    return out;
}

async function upsertRegistration(id, details) {
    const existing = await chrome.scripting.getRegisteredContentScripts({ ids: [id] });
    if (details.matches.length === 0) {
        if (existing.length !== 0) {
            await chrome.scripting.unregisterContentScripts({ ids: [id] });
        }
        return;
    }
    const exclude = details.excludeMatches || [];
    const reg = {
        id,
        matches: details.matches,
        js: details.js,
        runAt: 'document_start',
        world: 'MAIN',
        allFrames: true,
        matchOriginAsFallback: true,
        persistAcrossSessions: true,
    };
    if (exclude.length !== 0) { reg.excludeMatches = exclude; }
    if (existing.length !== 0) {
        if (exclude.length === 0 && existing[0].excludeMatches && existing[0].excludeMatches.length) {
            // Can't clear excludeMatches through an update: re-register.
            await chrome.scripting.unregisterContentScripts({ ids: [id] });
            await chrome.scripting.registerContentScripts([reg]);
            return;
        }
        await chrome.scripting.updateContentScripts([reg]);
    } else {
        await chrome.scripting.registerContentScripts([reg]);
    }
}

async function updateBundleRegistration(key) {
    const map = await getSiteMap();
    const [listId, bucket] = key.split('|');
    const sites = Object.keys(map[key] || {});
    const matches = sites.flatMap(matchPatternsForHost);
    await upsertRegistration(`sl|${key}`, {
        matches,
        js: [`scriptlets/${listId}/${bucket}.js`],
        excludeMatches: await excludeMatches(),
    });
}

function trimSiteMap(map) {
    const all = [];
    for (const [key, sites] of Object.entries(map)) {
        for (const [domain, ts] of Object.entries(sites)) { all.push([ts, key, domain]); }
    }
    if (all.length <= MAX_SITES) { return []; }
    all.sort((a, b) => a[0] - b[0]);
    const touched = new Set();
    for (const [, key, domain] of all.slice(0, all.length - MAX_SITES)) {
        delete map[key][domain];
        touched.add(key);
    }
    return Array.from(touched);
}

export async function onBeforeNavigate(details) {
    const hostname = hostnameFromURL(details.url);
    if (hostname === '') { return; }
    const s = await getSettings();
    if (isTrustedHost(s, hostname)) { return; }
    if (perSiteSwitches(s, hostname).noScriptlets) { return; }
    const bundles = await findBundles(hostname);
    if (bundles.length === 0) { return; }
    const psl = await getPSL();
    const domain = psl.getDomain(hostname) || hostname;
    await serialize(async () => {
        const map = await getSiteMap();
        const changed = [];
        const now = Date.now();
        for (const b of bundles) {
            const key = `${b.listId}|${b.bucket}`;
            const sites = map[key] || (map[key] = {});
            if (sites[domain] === undefined) { changed.push(key); }
            sites[domain] = now;
        }
        changed.push(...trimSiteMap(map));
        saveSiteMapSoon();
        if (changed.length === 0) { return; }
        pending.set(`${details.tabId}:${details.frameId}`, bundles.map(b => b.file));
        for (const key of new Set(changed)) {
            try {
                await updateBundleRegistration(key);
            } catch (e) {
                console.warn('scriptlet registration failed', key, e.message);
            }
        }
    });
}

// Fallback injection for the navigation which caused a registration.
export async function onCommitted(details) {
    const key = `${details.tabId}:${details.frameId}`;
    const files = pending.get(key);
    if (files !== undefined) {
        pending.delete(key);
        try {
            await chrome.scripting.executeScript({
                target: details.documentId
                    ? { tabId: details.tabId, documentIds: [details.documentId] }
                    : { tabId: details.tabId, frameIds: [details.frameId] },
                files,
                world: 'MAIN',
                injectImmediately: true,
            });
        } catch {
        }
    }
    await injectCustomFallback(details);
}

// Re-sync all registrations (lists enabled/disabled, trusted sites changed).
export async function syncAllRegistrations() {
    return serialize(async () => {
        const info = await getListsInfo();
        const map = await getSiteMap();
        const registered = await chrome.scripting.getRegisteredContentScripts();
        const wanted = new Set();
        const exclude = await excludeMatches();
        for (const [listId, li] of Object.entries(info.scriptlets.lists)) {
            const enabled = await isListEnabled(listId);
            if (enabled === false) { continue; }
            if (li.all) {
                const id = `sl|${listId}|all`;
                wanted.add(id);
                await upsertRegistration(id, {
                    matches: ['http://*/*', 'https://*/*'],
                    js: [`scriptlets/${listId}/all.js`],
                    excludeMatches: exclude,
                });
            }
            for (const bucket of li.buckets) {
                const key = `${listId}|${bucket}`;
                if (map[key] === undefined || Object.keys(map[key]).length === 0) { continue; }
                wanted.add(`sl|${key}`);
                await updateBundleRegistration(key);
            }
        }
        await syncPlatformScripts(wanted, exclude);
        await syncCustomScriptlets(wanted, exclude);
        const stale = registered.map(r => r.id).filter(id => wanted.has(id) === false);
        if (stale.length !== 0) {
            await chrome.scripting.unregisterContentScripts({ ids: stale });
        }
    });
}

// Pre-register the important sites so that the very first visit is covered.
export async function preseedSites(hostnames) {
    const psl = await getPSL();
    const map = await getSiteMap();
    const now = Date.now();
    for (const hostname of hostnames) {
        const bundles = await findBundles(hostname);
        const domain = psl.getDomain(hostname) || hostname;
        for (const b of bundles) {
            const key = `${b.listId}|${b.bucket}`;
            (map[key] || (map[key] = {}))[domain] = now;
        }
    }
    saveSiteMapSoon();
}

// ---------------------------------------------------------------------------
// Platform modules (dedicated YouTube / Twitch protections)

const PLATFORM_SCRIPTS = [
    {
        id: 'platform|youtube',
        setting: 'youtube',
        js: ['platform/youtube.js'],
        matches: [
            '*://*.youtube.com/*', '*://*.youtube-nocookie.com/*', '*://*.youtubekids.com/*',
        ],
    },
    {
        id: 'platform|twitch',
        setting: 'twitch',
        js: ['platform/twitch.js'],
        matches: ['*://*.twitch.tv/*'],
    },
];

async function syncPlatformScripts(wanted, exclude) {
    const s = await getSettings();
    for (const p of PLATFORM_SCRIPTS) {
        if (s[p.setting] === false) { continue; }
        wanted.add(p.id);
        await upsertRegistration(p.id, { matches: p.matches, js: p.js, excludeMatches: exclude });
    }
}

// ---------------------------------------------------------------------------
// The user's own scriptlet filters

function userScriptsAvailable() {
    try {
        if (chrome.userScripts === undefined) { return false; }
        chrome.userScripts.getScripts();
        return true;
    } catch {
        return false;
    }
}

export function canUseUserScripts() {
    return userScriptsAvailable();
}

function customEntriesFor(compiled, hostname, psl) {
    const data = compiled.scriptlets;
    if (data === null || data === undefined) { return []; }
    const keys = ['*', ...hostnameLookupKeys(hostname, psl)];
    const exceptions = new Set();
    for (const k of keys) {
        for (const e of compiled.scriptletExceptions[k] || []) { exceptions.add(e); }
    }
    if (exceptions.has('*')) { return []; }
    const indices = new Set();
    for (const k of keys) {
        for (const i of data.hosts[k] || []) { indices.add(i); }
    }
    return Array.from(indices).sort((a, b) => a - b)
        .filter(i => exceptions.has(data.keys[i]) === false)
        .map(i => data.entries[i]);
}

async function syncCustomScriptlets(wanted, exclude) {
    const compiled = await getCompiledCustom();
    const data = compiled.scriptlets;
    if (userScriptsAvailable() === false) { return; }
    try {
        const existing = await chrome.userScripts.getScripts({ ids: ['custom-scriptlets'] });
        if (existing.length !== 0) {
            await chrome.userScripts.unregister({ ids: ['custom-scriptlets'] });
        }
        if (data === null || data === undefined || data.entries.length === 0) { return; }
        const hosts = Object.keys(data.hosts);
        const matches = hosts.includes('*')
            ? ['http://*/*', 'https://*/*']
            : hosts.filter(h => h.endsWith('.*') === false).flatMap(matchPatternsForHost);
        if (hosts.some(h => h.endsWith('.*'))) {
            matches.length = 0;
            matches.push('http://*/*', 'https://*/*');
        }
        if (matches.length === 0) { return; }
        const code = `(${customDispatcher.toString()})(${scriptletRuntime.toString()}, ${JSON.stringify({
            entries: data.entries, keys: data.keys, hosts: data.hosts, exceptions: compiled.scriptletExceptions,
        })});`;
        const reg = {
            id: 'custom-scriptlets',
            matches,
            js: [{ code }],
            runAt: 'document_start',
            world: 'MAIN',
            allFrames: true,
        };
        if (exclude.length !== 0) { reg.excludeMatches = exclude; }
        await chrome.userScripts.register([reg]);
    } catch (e) {
        console.warn('userScripts registration failed:', e.message);
    }
}

// Runs in the page: select the user's scriptlets for the current hostname.
function customDispatcher(runtime, data) {
    let hn = '';
    try { hn = document.location.hostname; } catch { }
    if (hn === '') {
        try { hn = new URL(document.location.ancestorOrigins[0]).hostname; } catch { }
    }
    const candidates = ['*'];
    let h = hn;
    while (h) {
        candidates.push(h);
        const p = h.indexOf('.');
        if (p === -1) { break; }
        h = h.slice(p + 1);
    }
    const labels = hn.split('.');
    for (let i = 0; i < labels.length - 1; i++) {
        for (let k = 1; k <= 3; k++) {
            if (labels.length - k <= i) { break; }
            candidates.push(labels.slice(i, labels.length - k).join('.') + '.*');
        }
    }
    const excepted = new Set();
    for (const c of candidates) {
        for (const e of data.exceptions[c] || []) { excepted.add(e); }
    }
    if (excepted.has('*')) { return; }
    const todo = new Set();
    for (const c of candidates) {
        for (const i of data.hosts[c] || []) { todo.add(i); }
    }
    const entries = Array.from(todo).sort((a, b) => a - b)
        .filter(i => excepted.has(data.keys[i]) === false)
        .map(i => data.entries[i]);
    if (entries.length !== 0) { runtime(entries, { guard: '__adbl_custom' }); }
}

// Without the userScripts API: inject the user's scriptlets on commit
// (best effort, may run after some page scripts).
async function injectCustomFallback(details) {
    if (userScriptsAvailable()) { return; }
    const compiled = await getCompiledCustom();
    if (compiled.scriptlets === null || compiled.scriptlets === undefined) { return; }
    const hostname = hostnameFromURL(details.url);
    if (hostname === '') { return; }
    const s = await getSettings();
    if (isTrustedHost(s, hostname)) { return; }
    const entries = customEntriesFor(compiled, hostname, await getPSL());
    if (entries.length === 0) { return; }
    try {
        await chrome.scripting.executeScript({
            target: details.documentId
                ? { tabId: details.tabId, documentIds: [details.documentId] }
                : { tabId: details.tabId, frameIds: [details.frameId] },
            func: scriptletRuntime,
            args: [entries, { guard: '__adbl_custom' }],
            world: 'MAIN',
            injectImmediately: true,
        });
    } catch {
    }
}
