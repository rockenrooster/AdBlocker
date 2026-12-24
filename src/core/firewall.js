// Dynamic filtering ("firewall"), as in uBO's advanced mode.
//
// Rules: `source destination type action`
//   source:      `*` or a hostname (the site in the address bar)
//   destination: `*` or a hostname (type must then be `*`)
//   type:        * image 3p inline-script 1p-script 3p-script 3p-frame
//   action:      block allow noop
//
// Precedence (uBO): rules for a specific destination hostname first (most
// specific hostname first), then 3p-script / 3p-frame, then 3p / 1p-script,
// then image, then `*`; at each level the most specific source wins.
// `block` and `allow` override static filters; `noop` stops lower firewall
// rules and leaves the decision to static filters.

export const FW_TYPES = ['*', 'image', '3p', 'inline-script', '1p-script', '3p-script', '3p-frame'];
export const FW_ACTIONS = ['block', 'allow', 'noop'];

// Dynamic URL filtering (uBO): `source URL type action`, the URL matching
// requests by prefix; precedence over everything else. Types are request
// types; `noop` is not supported (DNR can't exclude a URL prefix).
export const URL_RULE_TYPES = {
    '*': null, 'image': ['image'], 'script': ['script'], 'frame': ['sub_frame'], 'sub_frame': ['sub_frame'],
    'xhr': ['xmlhttprequest'], 'xmlhttprequest': ['xmlhttprequest'], 'css': ['stylesheet'], 'stylesheet': ['stylesheet'],
    'media': ['media'], 'font': ['font'], 'websocket': ['websocket'], 'ping': ['ping'], 'other': ['other'],
};

const reHostname = /^(?:[a-z0-9_](?:[a-z0-9_-]*[a-z0-9_])?\.)*[a-z0-9_](?:[a-z0-9_-]*[a-z0-9_])?$|^\[[0-9a-f:.]+\]$/;

export function isValidFwHostname(h) {
    return h === '*' || (h.length <= 253 && reHostname.test(h));
}

// Parse one rule line; returns { src, des, type, action[, url] } or null.
export function parseFwRule(line) {
    const parts = line.trim().split(/\s+/);
    if (parts.length !== 4) { return null; }
    if (/^[a-z][a-z0-9+.-]*:\/\//i.test(parts[1])) {
        const [src, des, type, action] = [parts[0].toLowerCase(), parts[1], parts[2], parts[3]];
        if (isValidFwHostname(src) === false || Object.hasOwn(URL_RULE_TYPES, type) === false) { return null; }
        if (action !== 'block' && action !== 'allow') { return null; }
        try { new URL(des); } catch { return null; }
        return { src, des, type, action, url: true };
    }
    const [src, des, type, action] = [parts[0].toLowerCase(), parts[1].toLowerCase(), parts[2], parts[3]];
    if (isValidFwHostname(src) === false || isValidFwHostname(des) === false) { return null; }
    if (FW_TYPES.includes(type) === false || FW_ACTIONS.includes(action) === false) { return null; }
    if (des !== '*' && type !== '*') { return null; }
    return { src, des, type, action };
}

export function fwRuleToString(r) {
    return `${r.src} ${r.des} ${r.type} ${r.action}`;
}

export function parseFwRules(text) {
    const rules = [];
    const errors = [];
    const seen = new Map();
    for (const [i, raw] of String(text).split(/\r?\n/).entries()) {
        const line = raw.trim();
        if (line === '' || line.startsWith('#') || line.startsWith('!')) { continue; }
        // Switch lines (`no-popups: example.com true`) are not firewall rules.
        if (/^[a-z-]+:\s/.test(line)) { continue; }
        const r = parseFwRule(line);
        if (r === null) { errors.push({ line: i + 1, text: line }); continue; }
        seen.set(`${r.src} ${r.des} ${r.type}`, r);
    }
    rules.push(...seen.values());
    return { rules, errors };
}

function broader(h) {
    if (h === '*' || h === '') { return ''; }
    const pos = h.indexOf('.');
    return pos === -1 ? '*' : h.slice(pos + 1);
}

function depth(h) {
    return h === '*' ? 0 : h.split('.').length;
}

// ---------------------------------------------------------------------------
// Evaluation (popup, logger): same algorithm as uBO.

export class Firewall {
    constructor(rules = []) {
        this.map = new Map();
        this.urlRules = [];
        for (const r of rules) {
            if (r.url) { this.urlRules.push(r); continue; }
            this.map.set(`${r.src} ${r.des} ${r.type}`, r.action);
        }
    }

    get(src, des, type) {
        return this.map.get(`${src} ${des} ${type}`) || '';
    }

    // First rule found for (src..*, des, type)
    evaluateCellZ(srcHostname, des, type) {
        let s = srcHostname;
        while (s !== '') {
            const a = this.get(s, des, type);
            if (a !== '') { return { action: a, rule: { src: s, des, type, action: a } }; }
            if (s === '*') { break; }
            s = broader(s);
        }
        return null;
    }

    // URL rules: the longest matching URL of the most specific source.
    evaluateURL(srcHostname, url, type) {
        let s = srcHostname;
        while (s !== '') {
            let best = null;
            for (const r of this.urlRules || []) {
                if (r.src !== s || url.startsWith(r.des) === false) { continue; }
                const types = URL_RULE_TYPES[r.type];
                if (types !== null && types.includes(type) === false) { continue; }
                if (best === null || r.des.length > best.des.length) { best = r; }
            }
            if (best !== null) { return { action: best.action, rule: best }; }
            if (s === '*') { break; }
            s = broader(s);
        }
        return null;
    }

    // type: DNR resource type (or 'inline-script'); thirdParty: boolean
    evaluate(srcHostname, desHostname, type, thirdParty, url = '') {
        if (url !== '') {
            const u = this.evaluateURL(srcHostname, url, type);
            if (u !== null) { return u; }
        }
        let d = desHostname;
        while (d !== '' && d !== '*') {
            const r = this.evaluateCellZ(srcHostname, d, '*');
            if (r !== null) { return r; }
            d = broader(d);
        }
        if (thirdParty) {
            if (type === 'script') {
                const r = this.evaluateCellZ(srcHostname, '*', '3p-script');
                if (r !== null) { return r; }
            } else if (type === 'sub_frame') {
                const r = this.evaluateCellZ(srcHostname, '*', '3p-frame');
                if (r !== null) { return r; }
            }
            const r = this.evaluateCellZ(srcHostname, '*', '3p');
            if (r !== null) { return r; }
        } else if (type === 'script') {
            const r = this.evaluateCellZ(srcHostname, '*', '1p-script');
            if (r !== null) { return r; }
        }
        if (type === 'image' || type === 'inline-script') {
            const r = this.evaluateCellZ(srcHostname, '*', type);
            if (r !== null) { return r; }
        }
        return this.evaluateCellZ(srcHostname, '*', '*');
    }

    // State of a cell of the popup's matrix: own rule and inherited result.
    cellState(srcHostname, des, type) {
        const own = this.get(srcHostname, des, type);
        let inherited = null;
        if (des !== '*') {
            inherited = this.evaluate(srcHostname, des, '', false);
            // For hostname rows, only hostname rules + `* * *` apply in
            // the matrix display (like uBO).
            if (inherited && inherited.rule.des === '*' && inherited.rule.type !== '*') {
                inherited = this.evaluateCellZ(srcHostname, '*', '*');
            }
        } else if (type === '*') {
            inherited = this.evaluateCellZ(srcHostname, '*', '*');
        } else {
            inherited = this.evaluateCellZ(srcHostname, '*', type);
            if (inherited === null && (type === '3p-script' || type === '3p-frame')) {
                inherited = this.evaluateCellZ(srcHostname, '*', '3p');
            }
            if (inherited === null) { inherited = this.evaluateCellZ(srcHostname, '*', '*'); }
        }
        return { own, inherited: inherited ? inherited.action : '', from: inherited ? inherited.rule : null };
    }
}

// ---------------------------------------------------------------------------
// Compilation to DNR rules.
//
// A rule's match set is described as { src, des, atoms } where atoms is a
// list of { party: 'any'|'1p'|'3p', inc: Set|null, exc: Set } (inc null =
// all request types except `exc`). Higher-precedence noop rules are
// subtracted from lower ones.

const ALL_TYPES_BUT_DOC = { inc: null, exc: new Set(['main_frame']) };

function atomsOf(type) {
    switch (type) {
    case '*': return [{ party: 'any', ...cloneTypes(ALL_TYPES_BUT_DOC) }];
    case 'image': return [{ party: 'any', inc: new Set(['image']), exc: new Set() }];
    case '3p': return [{ party: '3p', ...cloneTypes(ALL_TYPES_BUT_DOC) }];
    case '1p-script': return [{ party: '1p', inc: new Set(['script']), exc: new Set() }];
    case '3p-script': return [{ party: '3p', inc: new Set(['script']), exc: new Set() }];
    case '3p-frame': return [{ party: '3p', inc: new Set(['sub_frame']), exc: new Set() }];
    default: return [];
    }
}

function cloneTypes(t) {
    return { inc: t.inc === null ? null : new Set(t.inc), exc: new Set(t.exc) };
}

function typesMinus(a, b) {
    // a - b, b always being "all but main_frame" or an inclusion set.
    if (b.inc === null) {
        // b covers everything but b.exc (main_frame): keep only a ∩ b.exc
        if (a.inc === null) { return null; }   // a ⊆ all-but-doc too (a never includes main_frame)
        const left = new Set([...a.inc].filter(t => b.exc.has(t)));
        return left.size === 0 ? null : { inc: left, exc: new Set() };
    }
    if (a.inc === null) {
        return { inc: null, exc: new Set([...a.exc, ...b.inc]) };
    }
    const left = new Set([...a.inc].filter(t => b.inc.has(t) === false));
    return left.size === 0 ? null : { inc: left, exc: new Set() };
}

function partyAnd(a, b) {
    if (a === 'any') { return b; }
    if (b === 'any' || a === b) { return a; }
    return null;
}

function partyMinus(a, b) {
    if (b === 'any') { return null; }
    if (a === 'any') { return b === '1p' ? '3p' : '1p'; }
    return a === b ? null : a;
}

function atomsMinus(atoms, natoms) {
    let out = atoms;
    for (const n of natoms) {
        const next = [];
        for (const a of out) {
            const common = partyAnd(a.party, n.party);
            if (common === null) { next.push(a); continue; }
            const p = partyMinus(a.party, n.party);
            if (p !== null) { next.push({ party: p, inc: a.inc, exc: a.exc }); }
            const t = typesMinus(a, n);
            if (t !== null) { next.push({ party: common, ...t }); }
        }
        out = next;
    }
    return out;
}

function covers(general, specific) {
    // Does hostname constraint `general` include `specific`?
    if (general === '*') { return true; }
    if (specific === '*') { return false; }
    return specific === general || specific.endsWith(`.${general}`);
}

function rank(r) {
    let primary;
    if (r.des !== '*') {
        primary = 100 + depth(r.des);
    } else {
        primary = { '3p-script': 4, '3p-frame': 4, '3p': 3, '1p-script': 3, 'image': 2, 'inline-script': 2, '*': 1 }[r.type];
    }
    return primary * 64 + Math.min(depth(r.src), 63);
}

// A "piece": { srcInc: host|'*', srcExc: Set, desInc: host|'*', desExc: Set, atoms }
function subtract(piece, n) {
    // Does n possibly overlap piece?
    const srcOverlap = covers(piece.srcInc, n.src) || covers(n.src, piece.srcInc);
    const desOverlap = covers(piece.desInc, n.des) || covers(n.des, piece.desInc);
    if (!srcOverlap || !desOverlap) { return [piece]; }
    const natoms = atomsOf(n.type);
    const out = [];
    // 1. outside n's source
    if (covers(n.src, piece.srcInc) === false) {
        out.push({ ...piece, srcExc: new Set([...piece.srcExc, n.src]) });
    }
    const srcInc = covers(n.src, piece.srcInc) ? piece.srcInc : n.src;
    // 2. within n's source, outside n's destination
    if (covers(n.des, piece.desInc) === false) {
        out.push({ ...piece, srcInc, desExc: new Set([...piece.desExc, n.des]) });
    }
    const desInc = covers(n.des, piece.desInc) ? piece.desInc : n.des;
    // 3. within both, outside n's types
    const atoms = atomsMinus(piece.atoms, natoms);
    if (atoms.length !== 0) {
        out.push({ ...piece, srcInc, desInc, atoms });
    }
    // Exclusions which no longer matter (excluded source equal to the
    // included one) make the piece empty.
    return out.filter(p => p.srcExc.has(p.srcInc) === false && p.desExc.has(p.desInc) === false);
}

function pieceToDnr(piece, action, priority, opts) {
    const rules = [];
    for (const atom of piece.atoms) {
        const condition = {};
        if (piece.srcInc !== '*') {
            condition[opts.topDomains ? 'topDomains' : 'initiatorDomains'] = [piece.srcInc];
        }
        const srcExc = [...piece.srcExc].filter(h => h !== '*');
        if (srcExc.length !== 0) {
            condition[opts.topDomains ? 'excludedTopDomains' : 'excludedInitiatorDomains'] = srcExc;
        }
        if (piece.desInc !== '*') { condition.requestDomains = [piece.desInc]; }
        const desExc = [...piece.desExc].filter(h => h !== '*');
        if (desExc.length !== 0) { condition.excludedRequestDomains = desExc; }
        if (atom.party === '1p') { condition.domainType = 'firstParty'; }
        if (atom.party === '3p') { condition.domainType = 'thirdParty'; }
        if (atom.inc !== null) {
            condition.resourceTypes = [...atom.inc].sort();
        } else {
            condition.excludedResourceTypes = [...new Set([...atom.exc, 'main_frame'])].sort();
        }
        rules.push({ priority, action: { type: action }, condition });
    }
    return rules;
}

const INLINE_SCRIPT_CSP = "script-src 'unsafe-eval' * blob: data:";

// Returns DNR rules (without ids), each with a `_fw` property (rule text).
export function compileFirewall(rules, { basePriority = 1000, topDomains = true } = {}) {
    const out = [];
    // URL rules: above all hostname/type rules (ranks stay below 64 * 111).
    for (const r of rules) {
        if (r.url !== true) { continue; }
        const esc = r.des.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const condition = { regexFilter: `^${esc}`, isUrlFilterCaseSensitive: true };
        if (r.src !== '*') { condition[topDomains ? 'topDomains' : 'initiatorDomains'] = [r.src]; }
        const types = URL_RULE_TYPES[r.type];
        if (types !== null) { condition.resourceTypes = types; } else { condition.excludedResourceTypes = ['main_frame']; }
        out.push({
            priority: basePriority + 64 * 120 + Math.min(depth(r.src), 30) * 100 + Math.min(r.des.length, 99),
            action: { type: r.action },
            condition,
            _fw: fwRuleToString(r),
        });
    }
    const sorted = rules.filter(r => r.url !== true).sort((a, b) => rank(b) - rank(a));
    for (const [i, r] of sorted.entries()) {
        if (r.action === 'noop') { continue; }
        if (r.type === 'inline-script') {
            if (r.action !== 'block') { continue; }
            // Inline scripts: CSP on documents of the source site, minus
            // more specific allow/noop inline-script rules.
            const exc = sorted.filter(n => n.type === 'inline-script' && n.action !== 'block' &&
                rank(n) > rank(r) && covers(r.src, n.src) && n.src !== r.src).map(n => n.src);
            const cond = { resourceTypes: ['main_frame', 'sub_frame'] };
            if (r.src !== '*') { cond.requestDomains = [r.src]; }
            if (exc.length !== 0) { cond.excludedRequestDomains = exc; }
            out.push({
                priority: basePriority,
                action: { type: 'modifyHeaders', responseHeaders: [{ header: 'content-security-policy', operation: 'append', value: INLINE_SCRIPT_CSP }] },
                condition: cond,
                _fw: fwRuleToString(r),
            });
            continue;
        }
        let pieces = [{ srcInc: r.src, srcExc: new Set(), desInc: r.des, desExc: new Set(), atoms: atomsOf(r.type) }];
        for (const n of sorted.slice(0, i)) {
            if (n.action !== 'noop' || n.type === 'inline-script') { continue; }
            if (rank(n) <= rank(r)) { continue; }
            pieces = pieces.flatMap(p => subtract(p, n));
            if (pieces.length > 50) { break; }
        }
        const priority = basePriority + rank(r);
        for (const p of pieces) {
            for (const d of pieceToDnr(p, r.action, priority, { topDomains })) {
                d._fw = fwRuleToString(r);
                out.push(d);
            }
        }
    }
    return out;
}
