// Hostname helpers: normalization, Public Suffix List lookups, entities.
// Works in Node (build) and in the extension service worker.

const reIPv4 = /^\d{1,3}(?:\.\d{1,3}){3}$/;
const reAsciiHostname = /^[a-z0-9._-]+$/;

export function isIPAddress(hn) {
    return reIPv4.test(hn) || hn.startsWith('[') || hn.includes(':');
}

// Lowercase + punycode. Returns '' when the hostname is not usable.
export function normalizeHostname(hn) {
    if (typeof hn !== 'string') { return ''; }
    hn = hn.trim().toLowerCase();
    if (hn === '') { return ''; }
    if (hn.endsWith('.')) { hn = hn.slice(0, -1); }
    if (reAsciiHostname.test(hn)) { return hn; }
    try {
        const out = new URL(`http://${hn}/`).hostname;
        return reAsciiHostname.test(out) || out.startsWith('[') ? out : '';
    } catch {
        return '';
    }
}

// Compact Public Suffix List: built from the .dat file at build time.
export class PublicSuffixList {
    constructor(data = null) {
        this.rules = new Set();       // normal rules: "co.uk"
        this.wildcards = new Set();   // "*.ck" stored as "ck"
        this.exceptions = new Set();  // "!www.ck" stored as "www.ck"
        if (data) { this.load(data); }
    }
    static parse(datText) {
        const rules = [], wildcards = [], exceptions = [];
        for (let line of datText.split(/\r?\n/)) {
            line = line.trim();
            if (line === '' || line.startsWith('//')) { continue; }
            line = line.split(/\s/)[0];
            if (line.startsWith('!')) {
                exceptions.push(normalizeHostname(line.slice(1)));
            } else if (line.startsWith('*.')) {
                wildcards.push(normalizeHostname(line.slice(2)));
            } else {
                rules.push(normalizeHostname(line));
            }
        }
        return { r: rules.filter(Boolean), w: wildcards.filter(Boolean), x: exceptions.filter(Boolean) };
    }
    load(data) {
        this.rules = new Set(data.r);
        this.wildcards = new Set(data.w);
        this.exceptions = new Set(data.x);
    }
    // Returns the public suffix of a hostname (default rule "*" when unknown).
    getPublicSuffix(hn) {
        if (hn === '' || isIPAddress(hn)) { return ''; }
        const labels = hn.split('.');
        for (let i = 0; i < labels.length; i++) {
            const candidate = labels.slice(i).join('.');
            if (this.exceptions.has(candidate)) {
                return labels.slice(i + 1).join('.');
            }
            if (this.rules.has(candidate)) { return candidate; }
            if (i + 1 < labels.length + 1) {
                const parent = labels.slice(i + 1).join('.');
                if (parent !== '' && this.wildcards.has(parent)) { return candidate; }
            }
        }
        return labels.at(-1);
    }
    // eTLD+1. Returns '' when the hostname is itself a public suffix.
    getDomain(hn) {
        if (hn === '') { return ''; }
        if (isIPAddress(hn)) { return hn; }
        const ps = this.getPublicSuffix(hn);
        if (ps === hn) { return ''; }
        const rest = hn.slice(0, hn.length - ps.length - 1);
        const pos = rest.lastIndexOf('.');
        return `${rest.slice(pos + 1)}.${ps}`;
    }
}

// The label used to group a hostname or an entity in sharded data:
// "www.example.co.uk" -> "example", "example.*" -> "example",
// public suffixes themselves -> "" (special shard).
export function keyLabelOf(hostOrEntity, psl) {
    if (hostOrEntity.endsWith('.*')) {
        const name = hostOrEntity.slice(0, -2);
        return name.slice(name.lastIndexOf('.') + 1);
    }
    if (isIPAddress(hostOrEntity)) { return hostOrEntity; }
    if (hostOrEntity.includes('.') === false) { return hostOrEntity; }
    const domain = psl.getDomain(hostOrEntity);
    if (domain === '') { return ''; }
    return domain.slice(0, domain.indexOf('.'));
}

// FNV-1a based shard index.
export function shardOf(keyLabel, shardCount) {
    if (keyLabel === '') { return 'ps'; }
    let h = 0x811c9dc5;
    for (let i = 0; i < keyLabel.length; i++) {
        h ^= keyLabel.charCodeAt(i);
        h = Math.imul(h, 0x01000193) >>> 0;
    }
    return String(h % shardCount);
}

// All the keys under which filters applying to `hn` may be stored:
// the hostname, its ancestors, and entity forms ("google.*").
export function hostnameLookupKeys(hn, psl) {
    const keys = [];
    if (hn === '') { return keys; }
    let pos = 0;
    let h = hn;
    for (;;) {
        keys.push(h);
        pos = h.indexOf('.');
        if (pos === -1) { break; }
        h = h.slice(pos + 1);
    }
    if (isIPAddress(hn) === false && psl) {
        const ps = psl.getPublicSuffix(hn);
        if (ps !== '' && ps !== hn && hn.endsWith(`.${ps}`)) {
            const base = hn.slice(0, hn.length - ps.length - 1);
            let b = base;
            for (;;) {
                keys.push(`${b}.*`);
                const p = b.indexOf('.');
                if (p === -1) { break; }
                b = b.slice(p + 1);
            }
        }
    }
    return keys;
}
