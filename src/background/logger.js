// Network request logger: streams events to open logger pages.

import { getCompiledCustom } from './custom.js';
import { dynamicRuleLabel } from './dnr.js';

const ports = new Set();
let attached = false;
const mapCache = new Map();     // rulesetId -> Promise<map>
const rulesetCache = new Map(); // rulesetId -> Promise<rules by id>

function post(msg) {
    for (const port of ports) {
        try { port.postMessage(msg); } catch { }
    }
}

const onBeforeRequest = d => {
    post({
        kind: 'request', id: d.requestId, tabId: d.tabId, frameId: d.frameId, url: d.url,
        type: d.type, method: d.method, initiator: d.initiator || '', time: d.timeStamp,
    });
};
const onBeforeRedirect = d => {
    post({ kind: 'redirect', id: d.requestId, to: d.redirectUrl, time: d.timeStamp });
};
const onCompleted = d => {
    post({ kind: 'complete', id: d.requestId, status: d.statusCode, fromCache: d.fromCache, time: d.timeStamp });
};
const onErrorOccurred = d => {
    post({ kind: 'error', id: d.requestId, error: d.error, time: d.timeStamp });
};
const onRuleMatched = info => {
    post({
        kind: 'rule',
        id: info.request.requestId,
        url: info.request.url,
        tabId: info.request.tabId,
        rulesetId: info.rule.rulesetId,
        ruleId: info.rule.ruleId,
    });
};

function attach() {
    if (attached) { return; }
    attached = true;
    const filter = { urls: ['<all_urls>'] };
    chrome.webRequest.onBeforeRequest.addListener(onBeforeRequest, filter);
    chrome.webRequest.onBeforeRedirect.addListener(onBeforeRedirect, filter);
    chrome.webRequest.onCompleted.addListener(onCompleted, filter);
    chrome.webRequest.onErrorOccurred.addListener(onErrorOccurred, filter);
    if (chrome.declarativeNetRequest.onRuleMatchedDebug) {
        chrome.declarativeNetRequest.onRuleMatchedDebug.addListener(onRuleMatched);
    }
}

function detach() {
    if (attached === false) { return; }
    attached = false;
    chrome.webRequest.onBeforeRequest.removeListener(onBeforeRequest);
    chrome.webRequest.onBeforeRedirect.removeListener(onBeforeRedirect);
    chrome.webRequest.onCompleted.removeListener(onCompleted);
    chrome.webRequest.onErrorOccurred.removeListener(onErrorOccurred);
    if (chrome.declarativeNetRequest.onRuleMatchedDebug) {
        chrome.declarativeNetRequest.onRuleMatchedDebug.removeListener(onRuleMatched);
    }
}

export function onConnect(port) {
    if (port.name !== 'logger') { return; }
    ports.add(port);
    attach();
    port.onDisconnect.addListener(() => {
        ports.delete(port);
        if (ports.size === 0) { detach(); }
    });
    port.onMessage.addListener(async msg => {
        if (msg && msg.what === 'resolveRule') {
            const filter = await resolveRule(msg.rulesetId, msg.ruleId, msg.url);
            port.postMessage({ kind: 'ruleText', key: msg.key, filter });
        }
    });
    port.postMessage({ kind: 'hello', debugAvailable: chrome.declarativeNetRequest.onRuleMatchedDebug !== undefined });
}

async function loadJSON(path) {
    const res = await fetch(chrome.runtime.getURL(path));
    if (res.ok === false) { return null; }
    return res.json();
}

// rule id -> filter text (best effort)
export async function resolveRule(rulesetId, ruleId, url = '') {
    if (rulesetId === '_dynamic') {
        if (ruleId === 1) { return '(trusted site)'; }
        if (ruleId < 10000) { return '(per-site switch)'; }
        if (ruleId >= 40000) { return (await dynamicRuleLabel(ruleId)) || '(dynamic rule)'; }
        const custom = await getCompiledCustom();
        const srcs = custom.sources[ruleId - 10000 + 1];
        if (Array.isArray(srcs) && srcs.length !== 0) {
            return `${srcs[0].split('\t').pop()} (my filters)`;
        }
        return '(my filters)';
    }
    if (rulesetId === '_session') { return '(allowed for this session)'; }
    let p = mapCache.get(rulesetId);
    if (p === undefined) {
        p = loadJSON(`/rulesets/${rulesetId}.map.json`);
        mapCache.set(rulesetId, p);
    }
    const map = await p;
    if (map === null) { return ''; }
    const src = map[ruleId];
    if (src === undefined) { return ''; }
    if (typeof src === 'string') { return src; }
    if (Array.isArray(src)) { return src[0]; }
    if (src.tpl !== undefined) {
        // Find the matching domain from the rule itself.
        let rp = rulesetCache.get(rulesetId);
        if (rp === undefined) {
            rp = loadJSON(`/rulesets/${rulesetId}.json`).then(rules => {
                const byId = new Map();
                for (const r of rules || []) { byId.set(r.id, r); }
                return byId;
            });
            rulesetCache.set(rulesetId, rp);
        }
        const rule = (await rp).get(ruleId);
        let host = '';
        try { host = new URL(url).hostname; } catch { }
        let domain = host;
        if (rule && Array.isArray(rule.condition.requestDomains)) {
            domain = rule.condition.requestDomains
                .filter(d => host === d || host.endsWith(`.${d}`))
                .sort((a, b) => b.length - a.length)[0] || host;
        }
        return src.tpl.replace('%d', domain);
    }
    return '';
}
