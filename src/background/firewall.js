// Dynamic filtering rules: permanent (settings) and temporary (this browser
// session). Like uBO, changes made from the popup are temporary until saved.

import { getSettings, saveSettings } from './state.js';
import { parseFwRules, fwRuleToString, parseFwRule } from '../core/firewall.js';

let tempCache;   // undefined: not loaded; null: same as permanent

async function loadTemp() {
    if (tempCache === undefined) {
        const r = await chrome.storage.session.get('fwTemp');
        tempCache = typeof r.fwTemp === 'string' ? r.fwTemp : null;
    }
    return tempCache;
}

async function storeTemp(text) {
    tempCache = text;
    if (text === null) {
        await chrome.storage.session.remove('fwTemp');
    } else {
        await chrome.storage.session.set({ fwTemp: text });
    }
}

const listeners = new Set();
export function onFirewallChanged(fn) { listeners.add(fn); }
async function changed() { for (const fn of listeners) { await fn(); } }

export async function getPermanentText() {
    return (await getSettings()).firewallRules || '';
}

export async function getTemporaryText() {
    const t = await loadTemp();
    return t === null ? await getPermanentText() : t;
}

export async function getEffectiveRules() {
    return parseFwRules(await getTemporaryText()).rules;
}

function toMap(text) {
    const m = new Map();
    for (const r of parseFwRules(text).rules) { m.set(`${r.src} ${r.des} ${r.type}`, r); }
    return m;
}

function fromMap(m) {
    return Array.from(m.values()).map(fwRuleToString).sort().join('\n');
}

// Set or clear (action '') one temporary rule.
export async function setTemporaryRule(src, des, type, action) {
    const m = toMap(await getTemporaryText());
    const key = `${src} ${des} ${type}`;
    if (action === '') {
        m.delete(key);
    } else {
        const r = parseFwRule(`${src} ${des} ${type} ${action}`);
        if (r === null) { return false; }
        m.set(key, r);
    }
    await storeTemp(fromMap(m));
    await changed();
    return true;
}

// Save (commit) or revert temporary changes. `scope`: a source hostname
// (rules whose source is that hostname or `*`), or null for all rules.
function inScope(r, scope) {
    return scope === null || r.src === scope || r.src === '*';
}

export async function commitTemporary(scope = null) {
    const perm = toMap(await getPermanentText());
    const temp = toMap(await getTemporaryText());
    for (const [k, r] of perm) { if (inScope(r, scope) && temp.has(k) === false) { perm.delete(k); } }
    for (const [k, r] of temp) { if (inScope(r, scope)) { perm.set(k, r); } }
    await saveSettings({ firewallRules: fromMap(perm) });
    if (fromMap(perm) === fromMap(temp)) { await storeTemp(null); }
    await changed();
}

export async function revertTemporary(scope = null) {
    const perm = toMap(await getPermanentText());
    const temp = toMap(await getTemporaryText());
    for (const [k, r] of temp) { if (inScope(r, scope) && perm.has(k) === false) { temp.delete(k); } }
    for (const [k, r] of perm) { if (inScope(r, scope)) { temp.set(k, r); } }
    await storeTemp(fromMap(temp) === fromMap(perm) ? null : fromMap(temp));
    await changed();
}

// Number of differences between temporary and permanent rules in scope.
export async function pendingChanges(scope = null) {
    const perm = toMap(await getPermanentText());
    const temp = toMap(await getTemporaryText());
    let n = 0;
    for (const [k, r] of temp) {
        if (inScope(r, scope) && (perm.has(k) === false || perm.get(k).action !== r.action)) { n += 1; }
    }
    for (const [k, r] of perm) { if (inScope(r, scope) && temp.has(k) === false) { n += 1; } }
    return n;
}

// Replace the permanent rules (dashboard); temporary rules follow.
export async function setPermanentText(text) {
    const { rules, errors } = parseFwRules(text);
    await saveSettings({ firewallRules: rules.map(fwRuleToString).sort().join('\n') });
    await storeTemp(null);
    await changed();
    return { errors, count: rules.length };
}
