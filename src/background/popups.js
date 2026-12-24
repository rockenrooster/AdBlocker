// Popup blocking ($popup filters, per-site "no popups" switch).

import {
    getSettings, getPSL, enabledListIndices, hostnameFromURL, isTrustedHost, perSiteSwitches,
} from './state.js';
import { patternToRegExp, hostnameMatchesDomain } from '../core/url-pattern.js';
import { getCompiledCustom } from './custom.js';

let index = null;          // { popup: { byHost, generic }, popunder: { byHost, generic } }
let indexPromise = null;
const watched = new Map(); // tabId -> { opener, until }
const openers = new Map(); // opener tabId -> { openerURL, newTabId, until } (popunders)

export function invalidatePopupFilters() {
    index = null;
}

async function getIndex() {
    if (index !== null) { return index; }
    if (indexPromise === null) {
        indexPromise = (async () => {
            const res = await fetch(chrome.runtime.getURL('/data/popup.json'));
            const filters = await res.json();
            const custom = await getCompiledCustom();
            filters.push(...custom.popup);
            const make = () => ({ byHost: new Map(), generic: [] });
            const idx = { popup: make(), popunder: make() };
            for (const f of filters) {
                const { byHost, generic } = f.kind === 'popunder' ? idx.popunder : idx.popup;
                const m = /^\|\|([a-z0-9.-]+)\^?(.*)$/i.exec(f.pattern);
                if (m !== null && m[1].includes('.')) {
                    const host = m[1].toLowerCase();
                    let a = byHost.get(host);
                    if (a === undefined) { byHost.set(host, a = []); }
                    a.push(f);
                } else {
                    generic.push(f);
                }
            }
            index = idx;
            return index;
        })().finally(() => { indexPromise = null; });
    }
    return indexPromise;
}

function filterMatches(f, url, targetHost, openerHost, thirdParty) {
    if (f.party === '3p' && thirdParty === false) { return false; }
    if (f.party === '1p' && thirdParty) { return false; }
    if (f.domains !== null) {
        if (f.domains.include.length !== 0 &&
            f.domains.include.some(d => hostnameMatchesDomain(openerHost, d)) === false) {
            return false;
        }
        if (f.domains.exclude.some(d => hostnameMatchesDomain(openerHost, d))) {
            return false;
        }
    }
    if (f.re === undefined) {
        f.re = patternToRegExp(f.pattern, f.matchCase);
    }
    if (f.re === null) { return false; }
    return f.re.test(url);
}

// Returns the matching blocking filter (raw text) or '' if allowed.
async function checkPopup(url, openerURL, kind = 'popup') {
    const targetHost = hostnameFromURL(url);
    const openerHost = hostnameFromURL(openerURL);
    if (targetHost === '' || openerHost === '') { return ''; }
    const idx = (await getIndex())[kind];
    const enabled = await enabledListIndices();
    const psl = await getPSL();
    const thirdParty = (psl.getDomain(targetHost) || targetHost) !== (psl.getDomain(openerHost) || openerHost);
    const candidates = [];
    let h = targetHost;
    for (;;) {
        const a = idx.byHost.get(h);
        if (a !== undefined) { candidates.push(...a); }
        const pos = h.indexOf('.');
        if (pos === -1) { break; }
        h = h.slice(pos + 1);
    }
    candidates.push(...idx.generic);
    let blockedBy = '';
    for (const f of candidates) {
        if (enabled.has(f.list) === false) { continue; }
        if (filterMatches(f, url, targetHost, openerHost, thirdParty) === false) { continue; }
        if (f.exception) { return ''; }
        if (blockedBy === '') { blockedBy = f.raw; }
    }
    return blockedBy;
}

async function openerURLOf(details) {
    try {
        const frame = await chrome.webNavigation.getFrame({
            tabId: details.sourceTabId,
            frameId: details.sourceFrameId,
        });
        if (frame && frame.url) { return frame.url; }
    } catch {
    }
    try {
        const tab = await chrome.tabs.get(details.sourceTabId);
        return tab.url || '';
    } catch {
    }
    return '';
}

const blockedListeners = new Set();
export function onPopupBlocked(fn) { blockedListeners.add(fn); }

async function evaluate(tabId, url, openerURL, sourceTabId) {
    const s = await getSettings();
    if (s.popupBlocking === false) { return false; }
    const openerHost = hostnameFromURL(openerURL);
    if (openerHost === '' || isTrustedHost(s, openerHost)) { return false; }
    let reason = '';
    if (perSiteSwitches(s, openerHost).noPopups) {
        if (hostnameFromURL(url) !== '' || url === 'about:blank') { reason = 'no-popups switch'; }
    }
    if (reason === '' && url !== '' && url !== 'about:blank') {
        reason = await checkPopup(url, openerURL);
    }
    if (reason === '') { return false; }
    try {
        await chrome.tabs.remove(tabId);
    } catch {
        return false;
    }
    for (const fn of blockedListeners) { fn({ tabId: sourceTabId, url, reason }); }
    return true;
}

export async function onCreatedNavigationTarget(details) {
    const openerURL = await openerURLOf(details);
    if (openerURL === '') { return; }
    const url = details.url || '';
    if (await evaluate(details.tabId, url, openerURL, details.sourceTabId)) { return; }
    // Popunder: the opener may now navigate away to an ad.
    if (details.sourceFrameId === 0 || details.sourceFrameId === undefined) {
        openers.set(details.sourceTabId, { openerURL, newTabId: details.tabId, until: Date.now() + 5000 });
    }
    // `window.open()` without a URL: watch the next navigation of the tab.
    watched.set(details.tabId, { opener: openerURL, sourceTabId: details.sourceTabId, until: Date.now() + 5000 });
}

// The opener tab of a just-opened tab navigates elsewhere: popunder?
async function checkPopunder(details) {
    const o = openers.get(details.tabId);
    if (o === undefined) { return false; }
    openers.delete(details.tabId);
    if (Date.now() > o.until) { return false; }
    const s = await getSettings();
    if (s.popupBlocking === false) { return false; }
    const openerHost = hostnameFromURL(o.openerURL);
    const targetHost = hostnameFromURL(details.url);
    if (openerHost === '' || targetHost === '' || isTrustedHost(s, openerHost)) { return false; }
    const psl = await getPSL();
    const site = h => psl.getDomain(h) || h;
    let reason = '';
    if (perSiteSwitches(s, openerHost).noPopups && site(openerHost) !== site(targetHost)) {
        reason = 'no-popups switch';
    }
    if (reason === '') { reason = await checkPopup(details.url, o.openerURL, 'popunder'); }
    if (reason === '') { return false; }
    // The new tab has the content the user wanted; the opener got the ad.
    try {
        await chrome.tabs.update(o.newTabId, { active: true });
        await chrome.tabs.remove(details.tabId);
    } catch {
        return false;
    }
    for (const fn of blockedListeners) { fn({ tabId: o.newTabId, url: details.url, reason }); }
    return true;
}

export async function onBeforeNavigatePopup(details) {
    if (details.frameId !== 0) { return; }
    if (openers.has(details.tabId) && await checkPopunder(details)) { return; }
    const w = watched.get(details.tabId);
    if (w === undefined) { return; }
    if (Date.now() > w.until) {
        watched.delete(details.tabId);
        return;
    }
    if (details.url === 'about:blank') { return; }
    watched.delete(details.tabId);
    await evaluate(details.tabId, details.url, w.opener, w.sourceTabId);
}

export function forgetPopupTab(tabId) {
    watched.delete(tabId);
    openers.delete(tabId);
}
