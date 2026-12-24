// Extended filters (cosmetic, scriptlet, response header) compiler.
//
// Cosmetic data layout (all entries tagged with the index of the list they
// come from, so that the runtime can honor enabled/disabled lists):
//
//   specific[host] = [ [list, kind, value], ... ]
//     kind 'h'  : hide (plain CSS selector)
//     kind 'x'  : exception (selector text, matches 'h', 'p', 's', generic)
//     kind 's'  : style  value = [selector, declarations]
//     kind 'p'  : procedural  value = compiled object (with .raw)
//     kind 'eh' / 'gh' / 'sh' : elemhide / generichide / specifichide
//   genericLow[key]  = [ list | [list, selector], ... ]   key = '.class' | '#id'
//   genericHigh      = [ [list, selector], ... ]
//   specificGeneric  = [ [list, selector], ... ]   (`*##selector`)

import { compileCosmeticSelector, genericKeyOf } from './selector.js';
import { resolveScriptletName, SCRIPTLETS } from './scriptlet-names.js';
import { keyLabelOf, shardOf } from './hostname.js';

export class ExtendedCompiler {
    constructor({ psl, shardCount = 256 } = {}) {
        this.psl = psl;
        this.shardCount = shardCount;
        this.specific = new Map();
        this.genericLow = new Map();
        this.genericHigh = [];
        this.specificGeneric = [];
        // scriptlets[listIdx] = { entries: Map key -> [name, ...args], hosts: Map host -> Set(key) }
        this.scriptlets = new Map();
        this.scriptletExceptions = new Map();  // host -> Set(key | '*')
        this.responseHeaders = [];             // { list, host, header, exception }
        this.stats = { css: 0, procedural: 0, style: 0, genericLow: 0, genericHigh: 0, exceptions: 0, scriptlets: 0, dropped: {} };
    }

    drop(reason) {
        this.stats.dropped[reason] = (this.stats.dropped[reason] || 0) + 1;
    }

    addSpecific(host, list, kind, value) {
        let a = this.specific.get(host);
        if (a === undefined) { this.specific.set(host, a = []); }
        a.push(value === undefined ? [list, kind] : [list, kind, value]);
    }

    // Network-derived cosmetic exceptions
    addCosmeticException(type, hostnames, list) {
        const kind = type === 'elemhide' ? 'eh' : type === 'generichide' ? 'gh' : 'sh';
        for (const h of hostnames) { this.addSpecific(h, list, kind); }
    }

    addFilter(f, list, { trusted = false } = {}) {
        if (f.unsupported) { this.drop(f.unsupported); return; }
        if (f.type === 'scriptlet') { return this.addScriptlet(f, list, trusted); }
        if (f.type === 'responseheader') {
            for (const h of f.hostnames.include) {
                this.responseHeaders.push({ list, host: h, header: f.header, exception: f.exception });
            }
            return;
        }
        const { include, exclude, star } = f.hostnames;
        const body = f.body;
        if (f.exception) {
            if (include.length === 0) { this.drop('generic exception'); return; }
            for (const h of include) { this.addSpecific(h, list, 'x', body); }
            this.stats.exceptions += 1;
            return;
        }
        const compiled = compileCosmeticSelector(body);
        if (compiled.type === 'invalid') { this.drop('invalid selector'); return; }
        // Negated hostnames are exceptions for this very filter.
        for (const h of exclude) { this.addSpecific(h, list, 'x', body); }
        if (include.length === 0) {
            // Generic
            if (compiled.type !== 'css') {
                this.drop(compiled.type === 'style' ? 'generic style' : 'generic procedural');
                return;
            }
            if (star) {
                this.specificGeneric.push([list, compiled.selector]);
                return;
            }
            const key = genericKeyOf(compiled.selector);
            if (key !== '') {
                let a = this.genericLow.get(key);
                if (a === undefined) { this.genericLow.set(key, a = []); }
                a.push(compiled.selector === key ? list : [list, compiled.selector]);
                this.stats.genericLow += 1;
            } else {
                this.genericHigh.push([list, compiled.selector]);
                this.stats.genericHigh += 1;
            }
            return;
        }
        for (const h of include) {
            switch (compiled.type) {
            case 'css':
                this.addSpecific(h, list, 'h', compiled.selector);
                this.stats.css += 1;
                break;
            case 'style':
                this.addSpecific(h, list, 's', [compiled.selector, compiled.style]);
                this.stats.style += 1;
                break;
            case 'procedural':
                this.addSpecific(h, list, 'p', { ...compiled.data, raw: body });
                this.stats.procedural += 1;
                break;
            }
        }
    }

    addScriptlet(f, list, trusted) {
        const { include, exclude, star } = f.hostnames;
        const s = f.scriptlet;
        if (f.exception) {
            const key = s.name === '' ? '*' : scriptletKey(resolveScriptletName(s.name, s.adguard) || s.name, s.args);
            const hosts = include.length === 0 && !star ? ['*'] : include;
            for (const h of hosts) {
                let set = this.scriptletExceptions.get(h);
                if (set === undefined) { this.scriptletExceptions.set(h, set = new Set()); }
                set.add(key);
            }
            return;
        }
        if (s.name === '') { this.drop('empty scriptlet'); return; }
        const name = resolveScriptletName(s.name, s.adguard);
        if (name === '') { this.drop(`unknown scriptlet ${s.name}`); return; }
        if (SCRIPTLETS.get(name).trusted && trusted === false) { this.drop('untrusted source for trusted scriptlet'); return; }
        // Generic (`##+js(...)`, `~a.com##+js(...)`) and specific-generic
        // (`*##+js(...)`) scriptlets apply everywhere.
        const everywhere = star || include.length === 0;
        const key = scriptletKey(name, s.args);
        let bucket = this.scriptlets.get(list);
        if (bucket === undefined) {
            this.scriptlets.set(list, bucket = { entries: new Map(), hosts: new Map() });
        }
        if (bucket.entries.has(key) === false) { bucket.entries.set(key, [name, ...s.args]); }
        const hosts = everywhere ? ['*'] : include;
        for (const h of hosts) {
            let set = bucket.hosts.get(h);
            if (set === undefined) { bucket.hosts.set(h, set = new Set()); }
            set.add(key);
        }
        // Negated hostnames: exception for this scriptlet on these hosts
        for (const h of exclude) {
            let set = this.scriptletExceptions.get(h);
            if (set === undefined) { this.scriptletExceptions.set(h, set = new Set()); }
            set.add(key);
        }
        this.stats.scriptlets += 1;
    }

    // ---------------------------------------------------------------------
    // Output

    cosmeticShards() {
        const shards = new Map();
        for (const [host, entries] of this.specific) {
            const id = shardOf(keyLabelOf(host, this.psl), this.shardCount);
            let shard = shards.get(id);
            if (shard === undefined) { shards.set(id, shard = {}); }
            shard[host] = entries;
        }
        return shards;
    }

    genericData() {
        const low = {};
        for (const [k, v] of this.genericLow) { low[k] = v; }
        return { low, high: this.genericHigh, specificGeneric: this.specificGeneric };
    }

    // Per list: { entries: [[name, ...args]], hosts: { host: [entryIndex] } }
    scriptletData(list) {
        const bucket = this.scriptlets.get(list);
        if (bucket === undefined) { return null; }
        const keys = Array.from(bucket.entries.keys());
        const index = new Map(keys.map((k, i) => [k, i]));
        const entries = keys.map(k => bucket.entries.get(k));
        const hosts = {};
        for (const [h, set] of bucket.hosts) {
            hosts[h] = Array.from(set).map(k => index.get(k));
        }
        return { entries, keys, hosts };
    }

    scriptletExceptionData() {
        const out = {};
        for (const [h, set] of this.scriptletExceptions) { out[h] = Array.from(set); }
        return out;
    }
}

export function scriptletKey(name, args) {
    // Trailing empty args do not change a scriptlet's behavior.
    const a = args.slice();
    while (a.length !== 0 && a.at(-1) === '') { a.pop(); }
    return JSON.stringify([name, ...a]);
}
