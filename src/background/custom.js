// The user's own filters ("My filters"): compilation and storage.

import { getSettings, saveSettings, getPSL } from './state.js';
import { compileCustomFilters } from '../core/custom-compiler.js';
import { preprocess, DEFAULT_ENV } from '../core/preprocessor.js';

// Imported filter lists (by URL): stored as text, compiled with "My filters"
// (untrusted), refreshed daily.
const IMPORT_KEY = 'importedListData';
const IMPORT_MAX_AGE = 24 * 3600 * 1000;

async function importedData() {
    const r = await chrome.storage.local.get(IMPORT_KEY);
    return r[IMPORT_KEY] || {};
}

async function importedTexts() {
    const s = await getSettings();
    const data = await importedData();
    return (s.importedLists || []).filter(u => data[u] && data[u].text).map(u => data[u].text);
}

export async function importedListsStatus() {
    const s = await getSettings();
    const data = await importedData();
    return (s.importedLists || []).map(url => {
        const d = data[url] || {};
        return { url, fetched: d.fetched || 0, error: d.error || '', filters: d.filters || 0 };
    });
}

async function fetchList(url) {
    const res = await fetch(url, { cache: 'no-store', credentials: 'omit' });
    if (res.ok === false) { throw new Error(`HTTP ${res.status}`); }
    const text = await res.text();
    if (/^\s*<(?:!doctype|html)/i.test(text)) { throw new Error('not a filter list (HTML page)'); }
    const base = new URL('.', url).href;
    return preprocess(text, {
        env: DEFAULT_ENV,
        include: async name => {
            try {
                const u = new URL(name, base);
                if (u.href.startsWith(base) === false) { return null; }   // same folder only, as uBO
                const r = await fetch(u.href, { cache: 'no-store', credentials: 'omit' });
                return r.ok ? await r.text() : null;
            } catch {
                return null;
            }
        },
    });
}

// Fetch the lists which are missing or old (all of them with `force`).
export async function refreshImportedLists(force = false) {
    const s = await getSettings();
    const data = await importedData();
    let changed = false;
    for (const url of s.importedLists || []) {
        const d = data[url];
        if (!force && d && d.text && Date.now() - d.fetched < IMPORT_MAX_AGE) { continue; }
        try {
            const text = await fetchList(url);
            const filters = text.split('\n').filter(l => l.trim() !== '' && /^\s*[!#[]/.test(l) === false).length;
            changed = changed || d === undefined || d.text !== text;
            data[url] = { text, fetched: Date.now(), error: '', filters };
        } catch (e) {
            data[url] = { ...(d || {}), fetched: Date.now(), error: String(e.message || e) };
        }
    }
    for (const url of Object.keys(data)) {
        if ((s.importedLists || []).includes(url) === false) { delete data[url]; changed = true; }
    }
    await chrome.storage.local.set({ [IMPORT_KEY]: data });
    if (changed) { await setCustomFilters(s.customFilters); }
    return importedListsStatus();
}

export async function setImportedLists(urls) {
    const clean = Array.from(new Set(urls.map(u => u.trim()).filter(u => {
        try { return /^https?:$/.test(new URL(u).protocol); } catch { return false; }
    })));
    await saveSettings({ importedLists: clean });
    return refreshImportedLists(false);
}

let compiled = null;
let compiledPromise = null;

const EMPTY = {
    dnr: [], sources: {}, popup: [], cosmetic: { specific: {}, generic: { low: {}, high: [], specificGeneric: [] } },
    scriptlets: null, scriptletExceptions: {}, responseHeaders: [], errors: [], stats: {},
};

export async function getCompiledCustom() {
    if (compiled !== null) { return compiled; }
    if (compiledPromise === null) {
        compiledPromise = chrome.storage.local.get('customCompiled').then(async r => {
            if (r.customCompiled && r.customCompiled.v === 1) {
                compiled = r.customCompiled.data;
            } else {
                const s = await getSettings();
                const extra = await importedTexts();
                compiled = s.customFilters.trim() === '' && extra.length === 0
                    ? EMPTY
                    : compileCustomFilters(s.customFilters, { psl: await getPSL(), trusted: s.trustCustomFilters, extra });
            }
            return compiled;
        }).finally(() => { compiledPromise = null; });
    }
    return compiledPromise;
}

const listeners = new Set();
export function onCustomFiltersChanged(fn) { listeners.add(fn); }

export async function setCustomFilters(text, trusted = undefined) {
    const patch = { customFilters: text };
    if (trusted !== undefined) { patch.trustCustomFilters = trusted; }
    const s = await saveSettings(patch);
    const psl = await getPSL();
    const extra = await importedTexts();
    compiled = text.trim() === '' && extra.length === 0
        ? EMPTY
        : compileCustomFilters(text, { psl, trusted: s.trustCustomFilters, extra });
    await chrome.storage.local.set({ customCompiled: { v: 1, data: compiled } });
    for (const fn of listeners) {
        try { await fn(compiled); } catch (e) { console.error(e); }
    }
    return compiled;
}

export async function appendCustomFilter(line) {
    const s = await getSettings();
    const lines = s.customFilters.split(/\r?\n/).map(l => l.trimEnd());
    if (lines.includes(line)) { return getCompiledCustom(); }
    const text = (s.customFilters.trimEnd() + (s.customFilters.trim() ? '\n' : '') + line + '\n');
    return setCustomFilters(text);
}

export async function removeCustomFiltersForHost(hostname) {
    // Used by the popup's "undo element picker filters" for a site.
    const s = await getSettings();
    const lines = s.customFilters.split(/\r?\n/);
    const kept = lines.filter(l => {
        const pos = l.indexOf('##');
        if (pos <= 0) { return true; }
        const hosts = l.slice(0, pos).split(',');
        return hosts.includes(hostname) === false;
    });
    if (kept.length === lines.length) { return false; }
    await setCustomFilters(kept.join('\n'));
    return true;
}
