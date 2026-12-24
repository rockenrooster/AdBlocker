// Cosmetic filtering engine (service worker side).
//
// CSS is injected with chrome.scripting.insertCSS (user origin, so that it
// can't be overridden by the page), as early as possible: on
// webNavigation.onCommitted, and/or when the content script asks for it.

import {
    getSettings, getListsInfo, getPSL, enabledListIndices, hostnameFromURL,
    isTrustedHost, perSiteSwitches,
} from './state.js';
import { hostnameLookupKeys, keyLabelOf, shardOf } from '../core/hostname.js';
import { getCompiledCustom } from './custom.js';

const shardCache = new Map();          // shard id -> Promise<object>
let genericData = null;                // { low, high, specificGeneric }
let genericPromise = null;
const hostCache = new Map();           // hostname -> Promise<hostData>
const docStates = new Map();           // documentId -> state
const tabDocs = new Map();             // tabId -> Set(documentId)
let highGenericCache = { key: '', css: '' };

export function invalidateCosmetics() {
    hostCache.clear();
    highGenericCache = { key: '', css: '' };
}

async function loadShard(id) {
    let p = shardCache.get(id);
    if (p === undefined) {
        p = fetch(chrome.runtime.getURL(`/data/cosmetic/${id}.json`))
            .then(r => r.ok ? r.json() : {})
            .catch(() => ({}));
        shardCache.set(id, p);
        if (shardCache.size > 48) {
            shardCache.delete(shardCache.keys().next().value);
        }
    }
    return p;
}

async function loadGeneric() {
    if (genericData !== null) { return genericData; }
    if (genericPromise === null) {
        genericPromise = fetch(chrome.runtime.getURL('/data/cosmetic/generic.json'))
            .then(r => r.json())
            .then(d => { genericData = d; return d; });
    }
    return genericPromise;
}

function withImportant(decl) {
    return decl.split(';').map(d => {
        const t = d.trim();
        if (t === '' || /!important$/i.test(t)) { return t; }
        return `${t} !important`;
    }).filter(Boolean).join('; ');
}

// Everything cosmetic which applies to a hostname.
async function computeHostData(hostname) {
    const psl = await getPSL();
    const info = await getListsInfo();
    const enabled = await enabledListIndices();
    const custom = await getCompiledCustom();
    const keys = hostnameLookupKeys(hostname, psl);
    const shardIds = new Set(['ps', shardOf(keyLabelOf(hostname, psl), info.shardCount)]);
    const shards = await Promise.all(Array.from(shardIds).map(loadShard));
    const hide = new Set();
    const styles = [];
    const procedural = [];
    const exceptions = new Set();
    let elemHide = false, genericHide = false, specificHide = false;
    const visit = entries => {
        if (entries === undefined) { return; }
        for (const [list, kind, value] of entries) {
            if (enabled.has(list) === false) { continue; }
            switch (kind) {
            case 'h': hide.add(value); break;
            case 'x': exceptions.add(value); break;
            case 's': styles.push(value); break;
            case 'p': procedural.push(value); break;
            case 'eh': elemHide = true; break;
            case 'gh': genericHide = true; break;
            case 'sh': specificHide = true; break;
            }
        }
    };
    for (const key of keys) {
        for (const shard of shards) { visit(shard[key]); }
        visit(custom.cosmetic.specific[key]);
    }
    const data = {
        hostname,
        elemHide,
        genericHide,
        exceptions,
        hide: [],
        styles: [],
        procedural: [],
    };
    if (specificHide === false) {
        data.hide = Array.from(hide).filter(s => exceptions.has(s) === false);
        const seenStyles = new Set();
        for (const [sel, decl] of styles) {
            const raw = `${sel}:style(${decl})`;
            if (exceptions.has(raw) || seenStyles.has(raw)) { continue; }
            seenStyles.add(raw);
            data.styles.push([sel, decl]);
        }
        const seenProc = new Set();
        for (const p of procedural) {
            if (exceptions.has(p.raw) || seenProc.has(p.raw)) { continue; }
            seenProc.add(p.raw);
            data.procedural.push(p);
        }
    }
    return data;
}

function getHostData(hostname) {
    let p = hostCache.get(hostname);
    if (p === undefined) {
        p = computeHostData(hostname);
        hostCache.set(hostname, p);
        if (hostCache.size > 300) {
            hostCache.delete(hostCache.keys().next().value);
        }
        p.catch(() => hostCache.delete(hostname));
    }
    return p;
}

async function highGenericCSS(exceptions) {
    const g = await loadGeneric();
    const custom = await getCompiledCustom();
    const enabled = await enabledListIndices();
    const key = Array.from(enabled).sort().join(',');
    const build = filterFn => {
        let css = '';
        for (const [list, sel] of g.high) {
            if (enabled.has(list) && filterFn(sel)) { css += `${sel}\n{display:none!important;}\n`; }
        }
        for (const [list, sel] of g.specificGeneric) {
            if (enabled.has(list) && filterFn(sel)) { css += `${sel}\n{display:none!important;}\n`; }
        }
        for (const [, sel] of custom.cosmetic.generic.high) {
            if (filterFn(sel)) { css += `${sel}\n{display:none!important;}\n`; }
        }
        for (const [, sel] of custom.cosmetic.generic.specificGeneric) {
            if (filterFn(sel)) { css += `${sel}\n{display:none!important;}\n`; }
        }
        return css;
    };
    if (exceptions.size !== 0) {
        return build(sel => exceptions.has(sel) === false);
    }
    if (highGenericCache.key !== key) {
        highGenericCache = { key, css: build(() => true) };
    }
    return highGenericCache.css;
}

function randomAttr() {
    const a = 'abcdefghijklmnopqrstuvwxyz';
    let s = a[Math.floor(Math.random() * 26)];
    for (let i = 0; i < 9; i++) { s += Math.floor(Math.random() * 36).toString(36); }
    return s;
}

async function shouldFilter(hostname) {
    const s = await getSettings();
    if (s.cosmeticFiltering === false) { return false; }
    if (isTrustedHost(s, hostname)) { return false; }
    const sw = perSiteSwitches(s, hostname);
    if (sw.noCosmetic) { return false; }
    return true;
}

async function insertCSS(target, css) {
    if (css === '') { return; }
    try {
        await chrome.scripting.insertCSS({ target, css, origin: 'USER' });
    } catch {
        // Frame went away, or not injectable.
    }
}

function targetFor(tabId, frameId, documentId) {
    return documentId
        ? { tabId, documentIds: [documentId] }
        : { tabId, frameIds: [frameId] };
}

function trackDoc(tabId, documentId) {
    let set = tabDocs.get(tabId);
    if (set === undefined) { tabDocs.set(tabId, set = new Set()); }
    set.add(documentId);
}

// State for one document; created once (both onCommitted and the content
// script may ask), and injects the base CSS once.
function getDocState(tabId, frameId, documentId, hostname) {
    const key = documentId || `${tabId}:${frameId}:${hostname}`;
    let st = docStates.get(key);
    if (st !== undefined) { return st; }
    st = {
        hostname,
        hideAttr: randomAttr(),
        styleAttr: randomAttr(),
        injected: new Set(),
        ready: null,
    };
    docStates.set(key, st);
    trackDoc(tabId, key);
    st.ready = (async () => {
        if (await shouldFilter(hostname) === false) {
            st.enabled = false;
            return st;
        }
        const data = await getHostData(hostname);
        st.data = data;
        st.enabled = data.elemHide === false;
        if (st.enabled === false) { return st; }
        let css = '';
        for (const sel of data.hide) {
            css += `${sel}\n{display:none!important;}\n`;
        }
        for (const [sel, decl] of data.styles) {
            css += `${sel}\n{${withImportant(decl)}}\n`;
        }
        css += `[${st.hideAttr}]\n{display:none!important;}\n`;
        data.procedural.forEach((p, i) => {
            if (p.action && p.action[0] === 'style') {
                css += `[${st.styleAttr}~="${i}"]\n{${withImportant(p.action[1])}}\n`;
            }
        });
        if (data.genericHide === false) {
            css += await highGenericCSS(data.exceptions);
        }
        await insertCSS(targetFor(tabId, frameId, documentId), css);
        return st;
    })();
    return st;
}

// Early injection, as soon as the navigation commits.
export async function onCommitted(details) {
    const { tabId, frameId, documentId, url } = details;
    if (frameId === 0) { forgetTab(tabId, documentId); }
    const hostname = hostnameFromURL(url);
    if (hostname === '') { return; }
    const st = getDocState(tabId, frameId, documentId, hostname);
    await st.ready;
}

export function forgetTab(tabId, keepDocumentId) {
    const set = tabDocs.get(tabId);
    if (set === undefined) { return; }
    for (const key of set) {
        if (key === keepDocumentId) { continue; }
        docStates.delete(key);
        set.delete(key);
    }
    if (set.size === 0) { tabDocs.delete(tabId); }
}

// Content script: initial request.
export async function handleInit(msg, sender) {
    if (sender.tab === undefined) { return { enabled: false }; }
    let hostname = hostnameFromURL(msg.url || sender.url || '');
    if (hostname === '' && typeof msg.ancestor === 'string') {
        hostname = hostnameFromURL(msg.ancestor);
    }
    if (hostname === '') { return { enabled: false }; }
    const st = getDocState(sender.tab.id, sender.frameId, sender.documentId, hostname);
    await st.ready;
    if (st.enabled === false) { return { enabled: false }; }
    const data = st.data;
    return {
        enabled: true,
        hideAttr: st.hideAttr,
        styleAttr: st.styleAttr,
        procedural: data.procedural,
        generic: data.genericHide === false,
    };
}

// Content script: class/id tokens found in the DOM (generic filters).
export async function handleGenericTokens(msg, sender) {
    if (sender.tab === undefined || Array.isArray(msg.tokens) === false) { return 0; }
    let hostname = hostnameFromURL(msg.url || sender.url || '');
    if (hostname === '' && typeof msg.ancestor === 'string') {
        hostname = hostnameFromURL(msg.ancestor);
    }
    if (hostname === '') { return 0; }
    const st = getDocState(sender.tab.id, sender.frameId, sender.documentId, hostname);
    await st.ready;
    if (st.enabled === false || st.data.genericHide) { return 0; }
    const g = await loadGeneric();
    const custom = await getCompiledCustom();
    const enabled = await enabledListIndices();
    const exceptions = st.data.exceptions;
    let css = '';
    let count = 0;
    const add = sel => {
        if (st.injected.has(sel) || exceptions.has(sel)) { return; }
        st.injected.add(sel);
        css += `${sel}\n{display:none!important;}\n`;
        count += 1;
    };
    for (const token of msg.tokens.slice(0, 5000)) {
        if (typeof token !== 'string') { continue; }
        const entries = g.low[token];
        if (entries !== undefined) {
            for (const e of entries) {
                if (typeof e === 'number') {
                    if (enabled.has(e)) { add(token); }
                } else if (enabled.has(e[0])) {
                    add(e[1]);
                }
            }
        }
        const ce = custom.cosmetic.generic.low[token];
        if (ce !== undefined) {
            for (const e of ce) { add(typeof e === 'number' ? token : e[1]); }
        }
    }
    if (css !== '') {
        await insertCSS(targetFor(sender.tab.id, sender.frameId, sender.documentId), css);
    }
    return count;
}

// Element picker / zapper: apply a new cosmetic filter right away.
export async function injectSelector(tabId, frameId, selector) {
    await insertCSS({ tabId, frameIds: [frameId] }, `${selector}\n{display:none!important;}\n`);
}

// For the popup: number of cosmetic filters which apply to a hostname.
export async function cosmeticStatsForHost(hostname) {
    if (hostname === '') { return null; }
    const data = await getHostData(hostname);
    return {
        specific: data.hide.length + data.styles.length,
        procedural: data.procedural.length,
        genericHide: data.genericHide,
        elemHide: data.elemHide,
    };
}
