// declarativeNetRequest management: static rulesets, dynamic rules
// (trusted sites, per-site switches, the user's own filters), session rules.

import { getSettings, getListsInfo, enabledListIndices } from './state.js';
import { PRIORITY } from '../core/network-compiler.js';
import { normalizeHostname } from '../core/hostname.js';
import { compileFirewall } from '../core/firewall.js';
import { getEffectiveRules } from './firewall.js';

// Dynamic rule id ranges
export const ID_TRUSTED = 1;
const ID_PERSITE_FIRST = 100;
export const ID_CUSTOM_FIRST = 10000;
export const ID_URLSKIP_FIRST = 40000;
export const ID_FIREWALL_FIRST = 50000;
const MAX_CUSTOM = 25000;

let urlskipData = null;
export async function getUrlskipEntries(customUrlskip = []) {
    if (urlskipData === null) {
        try {
            urlskipData = await (await fetch(chrome.runtime.getURL('/data/urlskip.json'))).json();
        } catch {
            urlskipData = [];
        }
    }
    const enabled = await enabledListIndices();
    return [...urlskipData.filter(e => enabled.has(e.list)), ...customUrlskip];
}

// Labels of dynamic rules (logger), kept for the browser session.
export async function dynamicRuleLabel(id) {
    const r = await chrome.storage.session.get('dynLabels');
    return (r.dynLabels || {})[id] || '';
}

let lastError = '';
export function getLastError() { return lastError; }

export async function syncRulesets() {
    const s = await getSettings();
    const info = await getListsInfo();
    const enabledNow = await chrome.declarativeNetRequest.getEnabledRulesets();
    const want = info.lists.filter(l => s.enabledLists[l.id] ?? l.enabled).map(l => l.id);
    const enable = want.filter(id => enabledNow.includes(id) === false);
    const disable = enabledNow.filter(id => want.includes(id) === false);
    if (enable.length === 0 && disable.length === 0) { return { ok: true }; }
    try {
        // Disable first, to free room for the rules being enabled.
        if (disable.length !== 0) {
            await chrome.declarativeNetRequest.updateEnabledRulesets({ disableRulesetIds: disable });
        }
        if (enable.length !== 0) {
            await chrome.declarativeNetRequest.updateEnabledRulesets({ enableRulesetIds: enable });
        }
        lastError = '';
        return { ok: true };
    } catch (e) {
        lastError = `Could not enable all filter lists: ${e.message}`;
        console.warn(lastError);
        return { ok: false, error: lastError };
    }
}

export async function getRuleCounts() {
    const out = { static: 0, dynamic: 0, available: undefined };
    try {
        const info = await getListsInfo();
        const enabled = await chrome.declarativeNetRequest.getEnabledRulesets();
        for (const id of enabled) {
            const meta = info.lists.find(l => l.id === id);
            if (meta) { out.static += meta.rules || 0; }
        }
        out.dynamic = (await chrome.declarativeNetRequest.getDynamicRules()).length;
        if (chrome.declarativeNetRequest.getAvailableStaticRuleCount) {
            out.available = await chrome.declarativeNetRequest.getAvailableStaticRuleCount();
        }
    } catch {
    }
    return out;
}

function trustedRules(settings) {
    const domains = Array.from(new Set(settings.trustedSites.map(normalizeHostname).filter(Boolean)));
    if (domains.length === 0) { return []; }
    return [{
        id: ID_TRUSTED,
        priority: PRIORITY.trusted,
        action: { type: 'allowAllRequests' },
        condition: { requestDomains: domains, resourceTypes: ['main_frame'] },
    }];
}

function perSiteRules(settings) {
    const rules = [];
    let id = ID_PERSITE_FIRST;
    for (const [host, sw] of Object.entries(settings.perSite)) {
        if (sw.noFonts) {
            rules.push({
                id: id++,
                priority: PRIORITY.userBlock,
                action: { type: 'block' },
                condition: { initiatorDomains: [host], resourceTypes: ['font'] },
            });
        }
        if (sw.noCspReports) {
            rules.push({
                id: id++,
                priority: PRIORITY.userBlock,
                action: { type: 'block' },
                condition: { topDomains: [host], resourceTypes: ['csp_report'] },
            });
        }
        if (sw.noLargeMedia) {
            rules.push({
                id: id++,
                priority: PRIORITY.userBlock,
                action: { type: 'block' },
                condition: { initiatorDomains: [host], resourceTypes: ['media'] },
            });
        }
        if (id >= ID_CUSTOM_FIRST - 2) { break; }
    }
    if (settings.blockCspReports) {
        rules.push({
            id: id++,
            priority: PRIORITY.block,
            action: { type: 'block' },
            condition: { resourceTypes: ['csp_report'] },
        });
    }
    return rules;
}

async function firewallRules(labels) {
    const fw = compileFirewall(await getEffectiveRules(), { basePriority: PRIORITY.firewall });
    return fw.slice(0, 9000).map((r, i) => {
        const id = ID_FIREWALL_FIRST + i;
        labels[id] = `${r._fw} (dynamic filtering)`;
        return { id, priority: r.priority, action: r.action, condition: r.condition };
    });
}

async function urlskipRules(customUrlskip, labels) {
    const entries = await getUrlskipEntries(customUrlskip);
    const page = chrome.runtime.getURL('/ui/urlskip.html');
    return entries.slice(0, 4000).map((e, i) => {
        const id = ID_URLSKIP_FIRST + i;
        labels[id] = `${e.raw}${e.list === 1000 ? ' (my filters)' : ''}`;
        return {
            id,
            priority: e.blocked ? 2 : 1,
            action: { type: 'redirect', redirect: { regexSubstitution: `${page}#\\0` } },
            condition: e.condition,
        };
    });
}

let lastCustom = { dnr: [], urlskip: [] };
let syncChain = Promise.resolve();
// Serialized: concurrent updates would collide on rule ids.
export function syncDynamicRules(custom = lastCustom) {
    lastCustom = custom;
    const run = syncChain.then(() => syncDynamicRulesNow(lastCustom));
    syncChain = run.catch(() => {});
    return run;
}

async function syncDynamicRulesNow(custom) {
    const s = await getSettings();
    const labels = {};
    const rules = [...trustedRules(s), ...perSiteRules(s)];
    let id = ID_CUSTOM_FIRST;
    for (const rule of (custom.dnr || []).slice(0, MAX_CUSTOM)) {
        rules.push({ ...rule, id: id++ });
    }
    const extra = [];
    try { extra.push(...await firewallRules(labels)); } catch (e) { console.warn('firewall rules', e); }
    try {
        extra.push(...await urlskipRules(s.trustCustomFilters ? custom.urlskip || [] : [], labels));
    } catch (e) {
        console.warn('urlskip rules', e);
    }
    rules.push(...extra);
    await chrome.storage.session.set({ dynLabels: labels });
    const existing = await chrome.declarativeNetRequest.getDynamicRules();
    try {
        await chrome.declarativeNetRequest.updateDynamicRules({
            removeRuleIds: existing.map(r => r.id),
            addRules: rules,
        });
        return { ok: true, count: rules.length };
    } catch (e) {
        // Retry without the user's filters, so that trusted sites still work.
        console.warn('Dynamic rules error:', e.message);
        try {
            await chrome.declarativeNetRequest.updateDynamicRules({
                removeRuleIds: (await chrome.declarativeNetRequest.getDynamicRules()).map(r => r.id),
                addRules: [...trustedRules(s), ...perSiteRules(s), ...extra],
            });
        } catch {
        }
        return { ok: false, error: e.message };
    }
}

// "Proceed anyway" from the strict-blocking page: allow navigating to the
// site for the rest of the browser session.
let sessionId = 1;
export async function allowSiteForSession(hostname) {
    const rules = await chrome.declarativeNetRequest.getSessionRules();
    for (const r of rules) { sessionId = Math.max(sessionId, r.id + 1); }
    await chrome.declarativeNetRequest.updateSessionRules({
        addRules: [{
            id: sessionId++,
            priority: PRIORITY.trusted,
            action: { type: 'allow' },
            condition: { requestDomains: [hostname], resourceTypes: ['main_frame'] },
        }],
    });
}

// urlskip: a navigation whose destination couldn't be extracted goes to the
// original URL, past the redirect (this tab, a short while).
export async function bypassUrlskip(tabId, url) {
    const rules = await chrome.declarativeNetRequest.getSessionRules();
    for (const r of rules) { sessionId = Math.max(sessionId, r.id + 1); }
    const id = sessionId++;
    const esc = url.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    await chrome.declarativeNetRequest.updateSessionRules({
        addRules: [{
            id,
            priority: PRIORITY.urlskipBypass,
            action: { type: 'allow' },
            condition: { regexFilter: `^${esc}$`, resourceTypes: ['main_frame'], tabIds: [tabId] },
        }],
    });
    setTimeout(() => {
        chrome.declarativeNetRequest.updateSessionRules({ removeRuleIds: [id] }).catch(() => {});
    }, 15000);
}
