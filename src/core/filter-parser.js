// Static filter parser: uBO / ABP / (partially) AdGuard syntax.
// Produces plain objects consumed by the network, cosmetic and scriptlet
// compilers. Shared by the build tool and the extension service worker.

import { normalizeHostname } from './hostname.js';

// ---------------------------------------------------------------------------
// Network filter options

// uBO type option -> DNR resource type (null = not representable in DNR)
const TYPE_OPTIONS = new Map([
    ['script', 'script'],
    ['image', 'image'],
    ['stylesheet', 'stylesheet'],
    ['css', 'stylesheet'],
    ['object', 'object'],
    ['object-subrequest', 'object'],
    ['xmlhttprequest', 'xmlhttprequest'],
    ['xhr', 'xmlhttprequest'],
    ['subdocument', 'sub_frame'],
    ['frame', 'sub_frame'],
    ['ping', 'ping'],
    ['beacon', 'ping'],
    ['websocket', 'websocket'],
    ['font', 'font'],
    ['media', 'media'],
    ['other', 'other'],
    ['document', 'main_frame'],
    ['doc', 'main_frame'],
    ['webrtc', null],
]);

export const ALL_DNR_TYPES = [
    'main_frame', 'sub_frame', 'stylesheet', 'script', 'image', 'font',
    'object', 'xmlhttprequest', 'ping', 'csp_report', 'media', 'websocket',
    'webtransport', 'webbundle', 'other',
];

// Options which, when present, make the filter unusable for us.
const UNSUPPORTED_OPTIONS = new Set([
    'cname', 'replace', 'genericblock',
    'app', 'network', 'extension', 'content', 'jsinject', 'urlblock',
    'stealth', 'cookie', 'hls', 'jsonprune', 'referrerpolicy', 'xmlprune',
    'webrtc', 'strict-first-party', 'strict-third-party', 'empty-redirect',
]);

const reHostnameLike = /^(?:[a-z0-9_](?:[a-z0-9_-]*[a-z0-9_])?\.)+(?:[a-z][a-z0-9-]*[a-z0-9]|xn--[a-z0-9-]+)$/;
const reIPv4Like = /^\d{1,3}(?:\.\d{1,3}){3}$/;
const reHostsLine = /^(?:0\.0\.0\.0|127\.0\.0\.1|::1?|::0|0)\s+(\S+)/;

// Split an options string on commas, taking care of commas which belong to
// option values (csp=, permissions=, removeparam=/regex/, ...).
function splitOptions(s) {
    const out = [];
    let i = 0;
    let cur = '';
    while (i < s.length) {
        const c = s[i];
        if (c === '\\' && s[i + 1] === ',') {
            cur += ',';
            i += 2;
            continue;
        }
        if (c === ',') {
            // A comma starts a new option only if what follows looks like
            // an option name.
            const rest = s.slice(i + 1);
            if (/^\s*~?[a-z0-9_-]+(?:=|,|$)/i.test(rest)) {
                out.push(cur);
                cur = '';
                i += 1;
                continue;
            }
        }
        cur += c;
        i += 1;
    }
    out.push(cur);
    return out.map(o => o.trim()).filter(o => o !== '');
}

const reOptionName = /^~?[a-z0-9_-]+(?:=|$)/i;

// Find where the options start: the right-most `$` after which a valid
// option list follows.
function findOptionsAnchor(s) {
    let pos = s.length;
    for (;;) {
        pos = s.lastIndexOf('$', pos - 1);
        if (pos === -1) { return -1; }
        // Regex literal patterns can contain `$`: the anchor must be after
        // the closing slash.
        const opts = s.slice(pos + 1);
        if (opts === '') {
            if (pos === 0) { return -1; }
            continue;
        }
        const parts = splitOptions(opts);
        if (parts.length !== 0 && parts.every(p => reOptionName.test(p))) {
            return pos;
        }
        if (pos === 0) { return -1; }
    }
}

// Domain lists: `a.com|~b.com|c.*|/regex/`
export function parseDomainList(s, separator = '|') {
    const include = [];
    const exclude = [];
    let hasEntity = false;
    let hasRegex = false;
    let bad = false;
    for (let entry of s.split(separator)) {
        entry = entry.trim();
        if (entry === '') { continue; }
        let not = false;
        if (entry.startsWith('~')) { not = true; entry = entry.slice(1); }
        if (entry.startsWith('/') && entry.endsWith('/') && entry.length > 2) {
            hasRegex = true;
            continue;
        }
        let entity = false;
        if (entry.endsWith('.*')) {
            entity = true;
            entry = entry.slice(0, -2);
            hasEntity = true;
        }
        let hn = normalizeHostname(entry);
        if (hn === '') { bad = true; continue; }
        if (entity) { hn += '.*'; }
        (not ? exclude : include).push(hn);
    }
    return { include, exclude, hasEntity, hasRegex, bad };
}

function parseMethods(s) {
    const include = [], exclude = [];
    for (let m of s.split('|')) {
        m = m.trim().toLowerCase();
        if (m === '') { continue; }
        let not = false;
        if (m.startsWith('~')) { not = true; m = m.slice(1); }
        if (!['connect', 'delete', 'get', 'head', 'options', 'patch', 'post', 'put', 'other'].includes(m)) {
            return null;
        }
        (not ? exclude : include).push(m);
    }
    return { include, exclude };
}

// ---------------------------------------------------------------------------
// `header=name[:[~]value]` -> DNR HeaderInfo. DNR matches header values with
// globs ('*' any characters, '?' zero or one character, case-insensitive), so
// regex values are converted to an equivalent or broader glob, when possible.

const reHeaderToken = /^[!#$%&'*+.^_`|~0-9a-z-]+$/;

export function escapeGlob(s) {
    return s.replace(/[\\*?]/g, '\\$&');
}

// Index of the character closing the group/class which starts at `i`.
function findClose(s, i) {
    const open = s[i];
    if (open === '[') {
        let j = i + 1;
        if (s[j] === '^') { j += 1; }
        if (s[j] === ']') { j += 1; }
        for (; j < s.length; j++) {
            if (s[j] === '\\') { j += 1; continue; }
            if (s[j] === ']') { return j; }
        }
        return -1;
    }
    let depth = 0;
    for (let j = i; j < s.length; j++) {
        const c = s[j];
        if (c === '\\') { j += 1; continue; }
        if (c === '[') {
            const k = findClose(s, j);
            if (k === -1) { return -1; }
            j = k;
            continue;
        }
        if (c === '(') { depth += 1; }
        else if (c === ')') {
            depth -= 1;
            if (depth === 0) { return j; }
        }
    }
    return -1;
}

// Split on top-level `|`.
function splitAlternatives(s) {
    const out = [];
    let start = 0;
    for (let j = 0; j < s.length; j++) {
        const c = s[j];
        if (c === '\\') { j += 1; continue; }
        if (c === '[' || c === '(') {
            const k = findClose(s, j);
            if (k === -1) { return null; }
            j = k;
            continue;
        }
        if (c === '|') {
            out.push(s.slice(start, j));
            start = j + 1;
        }
    }
    out.push(s.slice(start));
    return out;
}

function sequenceToGlob(s) {
    let out = '';
    let i = 0;
    while (i < s.length) {
        const c = s[i];
        let atom;   // { glob, single (one char), literal }
        if (c === '\\') {
            const n = s[i + 1];
            if (n === undefined) { return null; }
            if ('dDwWsS'.includes(n)) {
                atom = { glob: '?', single: true, literal: false };
            } else if (n === 'b' || n === 'B') {
                i += 2;
                continue;
            } else if (/[a-zA-Z0-9]/.test(n)) {
                return null;
            } else {
                atom = { glob: escapeGlob(n), single: true, literal: true };
            }
            i += 2;
        } else if (c === '.') {
            atom = { glob: '?', single: true, literal: false };
            i += 1;
        } else if (c === '[') {
            const k = findClose(s, i);
            if (k === -1) { return null; }
            atom = { glob: '?', single: true, literal: false };
            i = k + 1;
        } else if (c === '(') {
            const k = findClose(s, i);
            if (k === -1) { return null; }
            let inner = s.slice(i + 1, k);
            if (inner.startsWith('?:')) { inner = inner.slice(2); }
            else if (inner.startsWith('?')) { return null; }
            const alts = splitAlternatives(inner);
            if (alts === null) { return null; }
            if (alts.length > 1) {
                atom = { glob: '*', single: false, literal: false };
            } else {
                const g = sequenceToGlob(inner);
                if (g === null) { return null; }
                atom = { glob: g, single: false, literal: false };
            }
            i = k + 1;
        } else if ('^$*+?{})]|'.includes(c)) {
            return null;
        } else {
            atom = { glob: escapeGlob(c), single: true, literal: true };
            i += 1;
        }
        const q = s[i];
        if (q === '*' || q === '+') {
            out += '*';
            i += 1;
            if (s[i] === '?') { i += 1; }
            continue;
        }
        if (q === '?') {
            out += atom.single ? '?' : '*';
            i += 1;
            if (s[i] === '?') { i += 1; }
            continue;
        }
        if (q === '{') {
            const m = /^\{(\d+)(?:(,)(\d*))?\}/.exec(s.slice(i));
            if (m === null) { return null; }
            const min = parseInt(m[1], 10);
            const max = m[2] === undefined ? min : (m[3] === '' ? Infinity : parseInt(m[3], 10));
            i += m[0].length;
            if (s[i] === '?') { i += 1; }
            if (max === Infinity || max > 64) { out += '*'; continue; }
            if (min === max && (atom.literal || atom.single === false)) {
                if (atom.glob.includes('*') && min > 1) { out += '*'; continue; }
                out += atom.glob.repeat(min);
                continue;
            }
            out += atom.single ? '?'.repeat(max) : '*';
            continue;
        }
        out += atom.glob;
    }
    return out;
}

// Convert a JS regex source into DNR globs matching the same values or more.
export function regexToGlobs(source) {
    const alts = splitAlternatives(source);
    if (alts === null) { return null; }
    const out = [];
    for (let alt of alts) {
        let start = false, end = false;
        if (alt.startsWith('^')) { start = true; alt = alt.slice(1); }
        if (alt.endsWith('$') && alt.endsWith('\\$') === false) { end = true; alt = alt.slice(0, -1); }
        const body = sequenceToGlob(alt);
        if (body === null) { return null; }
        const g = `${start ? '' : '*'}${body}${end ? '' : '*'}`.replace(/\*{2,}/g, '*');
        if (g === '*') { return null; }   // would match any value
        out.push(g);
    }
    return out;
}

export function parseHeaderOption(value) {
    if (value === undefined || value === '') { return null; }
    const pos = value.indexOf(':');
    const header = (pos === -1 ? value : value.slice(0, pos)).trim().toLowerCase();
    if (reHeaderToken.test(header) === false) { return null; }
    if (pos === -1) { return { header }; }
    let v = value.slice(pos + 1);
    let not = false;
    if (v.startsWith('~')) { not = true; v = v.slice(1); }
    if (v === '') { return not ? null : { header }; }
    let globs;
    const m = /^\/(.+)\/([dgimsuy]*)$/.exec(v);
    if (m !== null) {
        globs = regexToGlobs(m[1]);
        if (globs === null) { return null; }
    } else {
        globs = [escapeGlob(v)];
    }
    return not ? { header, excludedValues: globs } : { header, values: globs };
}

function parseNetworkFilter(raw, line) {
    const f = {
        kind: 'network',
        raw,
        exception: false,
        pattern: '',
        regex: null,
        hostnameOnly: '',
        matchCase: false,
        types: null,          // Set of DNR types (positive)
        notTypes: null,       // Set of DNR types (negated)
        popup: false,
        popunder: false,
        party: '',            // '1p' | '3p' | ''
        important: false,
        badfilter: false,
        domains: null,        // { include, exclude }
        to: null,             // { include, exclude }
        denyallow: null,      // [ ... ]
        methods: null,        // { include, exclude }
        redirect: null,       // { name, priority, rule }
        removeparam: null,    // string ('' means all)
        csp: null,
        permissions: null,
        uritransform: null,
        header: null,         // { header, values?, excludedValues? } (DNR HeaderInfo)
        ipaddress: null,      // string
        top: null,            // { include, exclude }
        urlskip: null,        // string (steps)
        cosmeticException: '',
        inlineScript: false,
        inlineFont: false,
        hasOptions: false,
        unsupported: '',
        typeOnlyUnsupported: false,
    };
    let s = line;
    if (s.startsWith('@@')) {
        f.exception = true;
        s = s.slice(2);
    }
    let optionsStr = '';
    const anchor = findOptionsAnchor(s);
    if (anchor !== -1) {
        optionsStr = s.slice(anchor + 1);
        s = s.slice(0, anchor);
    }
    f.pattern = s;
    if (optionsStr !== '') {
        f.hasOptions = true;
        let explicitTypes = 0;
        let unsupportedTypes = 0;
        for (const opt of splitOptions(optionsStr)) {
            let name = opt, value;
            const eq = opt.indexOf('=');
            if (eq !== -1) {
                name = opt.slice(0, eq);
                value = opt.slice(eq + 1);
            }
            let not = false;
            if (name.startsWith('~')) { not = true; name = name.slice(1); }
            name = name.toLowerCase();
            if (/^_+$/.test(name)) { continue; }
            if (TYPE_OPTIONS.has(name)) {
                const t = TYPE_OPTIONS.get(name);
                if (t === null) {
                    if (not === false) { unsupportedTypes += 1; explicitTypes += 1; }
                    continue;
                }
                if (not) {
                    (f.notTypes ??= new Set()).add(t);
                } else {
                    explicitTypes += 1;
                    (f.types ??= new Set()).add(t);
                }
                continue;
            }
            switch (name) {
            case 'third-party':
            case '3p':
                f.party = not ? '1p' : '3p';
                break;
            case 'first-party':
            case '1p':
                f.party = not ? '3p' : '1p';
                break;
            case 'strict1p':
                f.party = '1p';
                break;
            case 'strict3p':
                f.party = '3p';
                break;
            case 'match-case':
                f.matchCase = true;
                break;
            case 'important':
                f.important = true;
                break;
            case 'badfilter':
                f.badfilter = true;
                break;
            case 'domain':
            case 'from': {
                if (value === undefined) { f.unsupported = 'empty domain='; break; }
                f.domains = parseDomainList(value);
                if (f.domains.bad) { f.unsupported = 'bad domain='; }
                break;
            }
            case 'to': {
                if (value === undefined) { f.unsupported = 'empty to='; break; }
                f.to = parseDomainList(value);
                if (f.to.bad) { f.unsupported = 'bad to='; }
                break;
            }
            case 'denyallow': {
                if (value === undefined) { f.unsupported = 'empty denyallow='; break; }
                const d = parseDomainList(value);
                if (d.bad || d.exclude.length !== 0 || d.hasRegex) { f.unsupported = 'bad denyallow='; break; }
                f.denyallow = d.include;
                break;
            }
            case 'method': {
                if (value === undefined) { f.unsupported = 'empty method='; break; }
                f.methods = parseMethods(value);
                if (f.methods === null) { f.unsupported = 'bad method='; }
                break;
            }
            case 'popup':
                if (not === false) { f.popup = true; explicitTypes += 1; }
                break;
            case 'popunder':
                if (not === false) { f.popunder = true; explicitTypes += 1; }
                break;
            case 'header': {
                const h = parseHeaderOption(value);
                if (h === null) { f.unsupported = 'header= value not supported'; break; }
                f.header = h;
                break;
            }
            case 'ipaddress':
                if (!value) { f.unsupported = 'empty ipaddress='; break; }
                f.ipaddress = value;
                break;
            case 'top': {
                if (value === undefined) { f.unsupported = 'empty top='; break; }
                f.top = parseDomainList(value);
                if (f.top.bad || f.top.hasRegex) { f.unsupported = 'bad top='; }
                break;
            }
            case 'urlskip':
                f.urlskip = value === undefined ? '' : value;
                break;
            case 'all':
                explicitTypes += 1;
                f.types = new Set(ALL_DNR_TYPES);
                f.popup = true;
                f.inlineScript = true;
                f.inlineFont = true;
                break;
            case 'inline-script':
                if (not === false) { f.inlineScript = true; explicitTypes += 1; }
                break;
            case 'inline-font':
                if (not === false) { f.inlineFont = true; explicitTypes += 1; }
                break;
            case 'elemhide':
            case 'ehide':
                f.cosmeticException = 'elemhide';
                explicitTypes += 1;
                break;
            case 'generichide':
            case 'ghide':
                f.cosmeticException = 'generichide';
                explicitTypes += 1;
                break;
            case 'specifichide':
            case 'shide':
                f.cosmeticException = 'specifichide';
                explicitTypes += 1;
                break;
            case 'redirect':
            case 'redirect-rule': {
                if (value === undefined || value === '') {
                    // `@@...$redirect-rule` disables all redirections.
                    f.redirect = { name: '', priority: 0, rule: name === 'redirect-rule' };
                    break;
                }
                let priority = 0;
                const m = /^(.+?):(-?\d+)$/.exec(value);
                if (m !== null) {
                    value = m[1];
                    priority = parseInt(m[2], 10);
                }
                f.redirect = { name: value, priority, rule: name === 'redirect-rule' };
                break;
            }
            case 'empty':
                f.redirect = { name: 'empty', priority: 0, rule: false };
                break;
            case 'mp4':
                f.redirect = { name: 'noopmp4-1s', priority: 0, rule: false };
                (f.types ??= new Set()).add('media');
                explicitTypes += 1;
                break;
            case 'rewrite': {
                const abp = {
                    'abp-resource:blank-js': 'noop.js',
                    'abp-resource:blank-text': 'noop.txt',
                    'abp-resource:blank-css': 'noop.css',
                    'abp-resource:blank-html': 'noop.html',
                    'abp-resource:blank-mp3': 'noop-0.1s.mp3',
                    'abp-resource:blank-mp4': 'noop-1s.mp4',
                    'abp-resource:1x1-transparent-gif': '1x1.gif',
                    'abp-resource:2x2-transparent-png': '2x2.png',
                    'abp-resource:3x2-transparent-png': '3x2.png',
                    'abp-resource:32x32-transparent-png': '32x32.png',
                }[value];
                if (abp === undefined) { f.unsupported = 'rewrite='; break; }
                f.redirect = { name: abp, priority: 0, rule: false };
                break;
            }
            case 'removeparam':
            case 'queryprune':
                f.removeparam = value === undefined ? '' : value;
                break;
            case 'csp':
                f.csp = value === undefined ? '' : value;
                break;
            case 'permissions':
                f.permissions = value === undefined ? '' : value.replace(/\|/g, ', ');
                break;
            case 'uritransform':
            case 'urltransform':
                f.uritransform = value === undefined ? '' : value;
                break;
            case 'reason':
                break;
            default:
                if (UNSUPPORTED_OPTIONS.has(name) === false) {
                    f.unsupported = `unknown option: ${name}`;
                } else {
                    f.unsupported = `unsupported option: ${name}`;
                }
                break;
            }
        }
        if (explicitTypes !== 0 && explicitTypes === unsupportedTypes) {
            f.unsupported ||= 'unsupported types only';
            f.typeOnlyUnsupported = true;
        }
    }

    // Pattern analysis
    let p = f.pattern;
    if (p.length > 2 && p.startsWith('/') && p.endsWith('/') && /[\\^$*+?.()[\]{}|]/.test(p.slice(1, -1))) {
        f.regex = p.slice(1, -1);
        return f;
    }
    // Any pattern which reads as a valid hostname means `||hostname^` (uBO)
    const lower = p.toLowerCase();
    if (/^[a-z0-9]/.test(lower) && /[a-z0-9]$/.test(lower) &&
        (reHostnameLike.test(lower) || reIPv4Like.test(lower))) {
        f.hostnameOnly = normalizeHostname(lower);
        f.pattern = `||${f.hostnameOnly}^`;
        f.hostsSyntax = true;
        return f;
    }
    const m = /^\|\|([a-z0-9._-]+|[^/^|*:?#]+)\^\|?$/i.exec(p);
    if (m !== null) {
        const hn = normalizeHostname(m[1]);
        if (hn !== '' && hn.includes('.') || reIPv4Like.test(hn)) {
            f.hostnameOnly = hn;
        }
    }
    return f;
}

// ---------------------------------------------------------------------------
// Scriptlet arguments, as per uBO's ArgListParser

export function parseScriptletArgs(s) {
    const args = [];
    let i = 0;
    const len = s.length;
    const skipWs = () => { while (i < len && /\s/.test(s[i])) { i += 1; } };
    for (;;) {
        skipWs();
        const start = i;
        const q = s[i];
        if (q === '"' || q === "'" || q === '`') {
            // Quoted argument: ends at the next unescaped quote char.
            let j = i + 1;
            let arg = '';
            let closed = false;
            while (j < len) {
                const c = s[j];
                if (c === '\\' && s[j + 1] === q) { arg += q; j += 2; continue; }
                if (c === q) { closed = true; break; }
                arg += c;
                j += 1;
            }
            if (closed) {
                let k = j + 1;
                while (k < len && /\s/.test(s[k])) { k += 1; }
                if (k === len) { args.push(arg); return args; }
                if (s[k] === ',') { args.push(arg); i = k + 1; continue; }
            }
            i = start;
        }
        // Unquoted argument: ends at the next unescaped comma.
        let arg = '';
        while (i < len) {
            const c = s[i];
            if (c === ',') {
                // count preceding backslashes
                let n = 0;
                let k = arg.length - 1;
                while (k >= 0 && arg[k] === '\\') { n += 1; k -= 1; }
                if ((n & 1) === 1) {
                    arg = arg.slice(0, -1) + ',';
                    i += 1;
                    continue;
                }
                break;
            }
            arg += c;
            i += 1;
        }
        args.push(arg.trim());
        if (i >= len) { return args; }
        i += 1; // skip comma
        if (i >= len) { args.push(''); return args; }
    }
}

// ---------------------------------------------------------------------------
// Cosmetic / extended filters

const COSMETIC_SEPARATORS = [
    '#@$?#', '#@?#', '#@$#', '#@%#', '#@#', '#$?#', '#?#', '#$#', '#%#', '##',
];

// Split a cosmetic hostname list on commas, keeping regex-based entries
// (`/re{1,2}/`) intact.
function splitHostnameList(s) {
    const out = [];
    let i = 0;
    while (i < s.length) {
        const start = i;
        if (s[i] === '~') { i += 1; }
        if (s[i] === '/') {
            let j = i + 1;
            while (j < s.length) {
                if (s[j] === '\\') { j += 2; continue; }
                if (s[j] === '/' && (j + 1 === s.length || s[j + 1] === ',' || s.startsWith('>>', j + 1))) { break; }
                j += 1;
            }
            let end = j + 1;
            if (s.startsWith('>>', end)) { end += 2; }
            out.push(s.slice(start, end));
            i = end + 1;
            continue;
        }
        let j = s.indexOf(',', i);
        if (j === -1) { j = s.length; }
        out.push(s.slice(start, j));
        i = j + 1;
    }
    return out;
}

function findCosmeticSeparator(line) {
    let from = 0;
    for (;;) {
        const pos = line.indexOf('#', from);
        if (pos === -1) { return null; }
        let sep = '';
        for (const s of COSMETIC_SEPARATORS) {
            if (line.startsWith(s, pos)) { sep = s; break; }
        }
        if (sep !== '') {
            const domains = line.slice(0, pos);
            // The domain part must look like a hostname list.
            const ok = splitHostnameList(domains).every(e => {
                const h = e.replace(/^~/, '');
                if (h.startsWith('/')) { return /\/(?:>>)?$/.test(h) && h.length > 2; }
                return /^[^\/^|$?=\s]*$/.test(h);
            });
            return ok ? { pos, sep } : null;
        }
        from = pos + 1;
    }
}

export function parseCosmeticHostnames(s) {
    const include = [];
    const exclude = [];
    let hasRegex = false;
    let bad = false;
    let generic = false;
    for (let entry of splitHostnameList(s)) {
        entry = entry.trim();
        if (entry === '') { continue; }
        let not = false;
        if (entry.startsWith('~')) { not = true; entry = entry.slice(1); }
        if (entry.endsWith('>>')) { entry = entry.slice(0, -2); }
        if (entry === '*') {
            if (not === false) { generic = true; }
            continue;
        }
        if (entry.startsWith('/') && entry.endsWith('/') && entry.length > 2) {
            hasRegex = true;
            continue;
        }
        let entity = false;
        if (entry.endsWith('.*')) { entity = true; entry = entry.slice(0, -2); }
        let hn = normalizeHostname(entry);
        if (hn === '') { bad = true; continue; }
        if (entity) { hn += '.*'; }
        (not ? exclude : include).push(hn);
    }
    return { include, exclude, hasRegex, bad, star: generic };
}

function parseCosmeticFilter(raw, line, sepInfo) {
    const { pos, sep } = sepInfo;
    const hostnames = parseCosmeticHostnames(line.slice(0, pos));
    let body = line.slice(pos + sep.length).trim();
    const exception = sep.includes('@');
    const f = {
        kind: 'cosmetic',
        raw,
        exception,
        hostnames,
        type: 'hide',     // 'hide' | 'scriptlet' | 'responseheader' | 'unsupported'
        body,
        unsupported: '',
    };
    if (hostnames.hasRegex && hostnames.include.length === 0 && !hostnames.star) {
        f.unsupported = 'regex hostnames';
    }
    if (body === '') {
        f.unsupported = 'empty body';
        return f;
    }
    if (sep.includes('%')) {
        // AdGuard JS rules: only scriptlets can be converted.
        const m = /^\/\/scriptlet\((.*)\)$/.exec(body);
        if (m === null) { f.unsupported = 'adguard js'; return f; }
        f.type = 'scriptlet';
        const args = parseScriptletArgs(m[1]);
        f.scriptlet = { name: (args[0] || '').trim(), args: args.slice(1), adguard: true };
        return f;
    }
    if (sep.includes('$')) {
        // AdGuard CSS injection: `selector { declarations }`
        const m = /^(.+?)\s*\{([^{}]*)\}\s*$/.exec(body);
        if (m === null) { f.unsupported = 'abp snippet'; return f; }
        const decl = m[2].trim();
        if (/^remove\s*:\s*true\s*;?$/.test(decl)) {
            f.body = `${m[1]}:remove()`;
        } else {
            f.body = `${m[1]}:style(${decl})`;
        }
        return f;
    }
    if (body.startsWith('+js(') && body.endsWith(')')) {
        f.type = 'scriptlet';
        const inner = body.slice(4, -1);
        if (inner.trim() === '') {
            f.scriptlet = { name: '', args: [] };
            return f;
        }
        const args = parseScriptletArgs(inner);
        let name = (args[0] || '').trim();
        if (name.endsWith('.js')) { name = name.slice(0, -3); }
        f.scriptlet = { name, args: args.slice(1) };
        return f;
    }
    if (body.startsWith('^')) {
        const m = /^\^responseheader\(([a-z0-9-]+)\)$/.exec(body);
        if (m !== null) {
            f.type = 'responseheader';
            f.header = m[1];
            return f;
        }
        f.unsupported = 'html filter';
        return f;
    }
    return f;
}

// ---------------------------------------------------------------------------

// Returns null for comments / empty lines, or a filter object.
export function parseFilter(rawLine) {
    let line = rawLine.trim();
    if (line === '') { return null; }
    const c0 = line.charCodeAt(0);
    // Comments
    if (c0 === 0x21 /* ! */) { return null; }
    if (c0 === 0x5B /* [ */ && /^\[(?:Adblock|uBlock|AdGuard)/i.test(line)) { return null; }
    // HOSTS file entries
    const hm = reHostsLine.exec(line);
    if (hm !== null) {
        const hn = normalizeHostname(hm[1]);
        if (hn === '' || hn === 'localhost' || hn === 'localhost.localdomain' ||
            hn === 'broadcasthost' || hn === 'local' || hn === '0.0.0.0' || hn.includes('.') === false) {
            return null;
        }
        return parseNetworkFilter(rawLine, `||${hn}^`);
    }
    if (c0 === 0x23 /* # */) {
        // `# comment` (hosts files) vs `##selector`
        if (/^#[#@?$%]/.test(line) === false) { return null; }
    }
    // Strip inline hosts-file comments: `example.com # comment`
    const sepInfo = findCosmeticSeparator(line);
    if (sepInfo !== null) {
        return parseCosmeticFilter(rawLine, line, sepInfo);
    }
    if (line.includes(' #')) {
        line = line.slice(0, line.indexOf(' #')).trim();
        if (line === '') { return null; }
    }
    // AdGuard HTML filtering rules ($$, $@$): unsupported
    if (/^[^\/]*\$@?\$/.test(line) && !line.startsWith('/')) {
        return { kind: 'network', raw: rawLine, unsupported: 'adguard html' };
    }
    return parseNetworkFilter(rawLine, line);
}
