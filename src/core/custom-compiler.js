// Compile the user's own filters ("My filters") at runtime, in the service
// worker. Produces the same kinds of artifacts as the build tool.

import { parseFilter } from './filter-parser.js';
import { compileNetworkFilter, assembleRuleset, applyModifierExceptions, validateRule } from './network-compiler.js';
import { ExtendedCompiler } from './extended-compiler.js';

export const USER_LIST_INDEX = 1000;

// `text` is the user's filters; `extra` are imported filter lists, always
// compiled as untrusted (their errors are not reported line by line).
export function compileCustomFilters(text, { psl, trusted = false, extra = [] } = {}) {
    const sections = [{ text, trusted, report: true }, ...extra.map(t => ({ text: t, trusted: false, report: false }))];
    const errors = [];
    const rules = [];
    const popup = [];
    const urlskip = [];
    const modifierExceptions = [];
    const extended = new ExtendedCompiler({ psl, shardCount: 1 });
    const badfilters = new Set();
    const filters = [];
    let importedFilters = 0;
    for (const section of sections) {
        for (const [i, line] of section.text.split(/\r?\n/).entries()) {
            const f = parseFilter(line);
            if (f === null) { continue; }
            if (f.kind === 'network' && f.badfilter) {
                badfilters.add(line.replace(/[,$]badfilter\b/, '').trim());
                continue;
            }
            filters.push({ f, line: i + 1, trusted: section.trusted, report: section.report });
            if (section.report === false) { importedFilters += 1; }
        }
    }
    for (const { f, line, trusted, report } of filters) {
        if (f.kind === 'network') {
            if (badfilters.has(f.raw.trim())) { continue; }
            const r = compileNetworkFilter(f, { trusted });
            if (r.error && report) {
                errors.push({ line, filter: f.raw.trim(), error: r.error });
            }
            for (const rule of r.rules) { rule._src = f.raw.trim(); rules.push(rule); }
            if (r.popup) { popup.push({ ...r.popup, list: USER_LIST_INDEX, raw: f.raw.trim() }); }
            if (r.popunder) { popup.push({ ...r.popunder, list: USER_LIST_INDEX, raw: f.raw.trim() }); }
            if (r.urlskip) { urlskip.push({ ...r.urlskip, list: USER_LIST_INDEX, raw: f.raw.trim() }); }
            for (const ce of r.cosmeticExceptions) {
                extended.addCosmeticException(ce.type, ce.hostnames, USER_LIST_INDEX);
            }
            modifierExceptions.push(...r.modifierExceptions);
            continue;
        }
        const before = { ...extended.stats.dropped };
        extended.addFilter(f, USER_LIST_INDEX, { trusted });
        for (const [k, v] of Object.entries(extended.stats.dropped)) {
            if ((before[k] || 0) !== v && report) {
                errors.push({ line, filter: f.raw.trim(), error: k });
            }
        }
    }
    const fixed = applyModifierExceptions(rules, modifierExceptions);
    const assembled = assembleRuleset(fixed, { maxRegexRules: 900 });
    const dnr = [];
    const sources = {};
    for (const rule of assembled.rules) {
        const err = validateRule(rule);
        if (err) {
            errors.push({ line: 0, filter: (rule._srcs || []).join(' | '), error: `invalid rule: ${err}` });
            continue;
        }
        sources[rule.id] = rule._srcs;
        delete rule._srcs;
        dnr.push(rule);
    }
    // Cosmetic: a single "shard" keyed by hostname
    const specific = {};
    for (const [host, entries] of extended.specific) { specific[host] = entries; }
    const generic = extended.genericData();
    const scriptlets = extended.scriptletData(USER_LIST_INDEX);
    const scriptletExceptions = extended.scriptletExceptionData();
    return {
        dnr,
        sources,
        popup,
        urlskip,
        cosmetic: { specific, generic },
        scriptlets,
        scriptletExceptions,
        responseHeaders: extended.responseHeaders,
        errors,
        stats: {
            network: dnr.length,
            cosmetic: extended.stats.css + extended.stats.procedural + extended.stats.style +
                extended.stats.genericLow + extended.stats.genericHigh,
            scriptlets: extended.stats.scriptlets,
            imported: importedFilters,
        },
    };
}
