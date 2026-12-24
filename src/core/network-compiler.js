// Network filters -> declarativeNetRequest rules.

import { ALL_DNR_TYPES } from './filter-parser.js';
import { normalizeHostname } from './hostname.js';
import { resolveRedirectResource, RESOURCE_DIR } from './resources.js';
import { patternToRegExp } from './url-pattern.js';
import { parseUrlskipSteps } from './urlskip.js';

export const PRIORITY = Object.freeze({
    block: 1,
    modify: 1,          // csp / permissions / removeparam
    redirect: 10,       // 10 +/- redirect priority (2..20)
    allow: 30,          // @@ exception filters
    important: 50,      // $important block
    importantRedirect: 55,
    userBlock: 60,      // user's own important filters
    firewall: 1000,     // dynamic filtering: 1000 + precedence rank (< 8000)
    urlskipBypass: 3,   // session: let a navigation through a urlskip redirect
    trusted: 1000000,   // user's trusted sites (dynamic rules)
});

// Top-level domains used to expand entity hostnames (`example.*`), which DNR
// can't express natively.
export const ENTITY_TLDS = [
    'com', 'net', 'org', 'info', 'biz', 'io', 'co', 'me', 'tv', 'cc', 'to', 'ws',
    'xyz', 'top', 'site', 'online', 'club', 'live', 'pro', 'app', 'one', 'vip',
    'de', 'fr', 'it', 'es', 'nl', 'be', 'ch', 'at', 'pl', 'ru', 'ua', 'cz', 'sk',
    'hu', 'ro', 'bg', 'gr', 'pt', 'se', 'dk', 'no', 'fi', 'ie', 'lt', 'lv', 'ee',
    'si', 'hr', 'rs', 'tr', 'il', 'in', 'pk', 'bd', 'id', 'my', 'ph', 'th', 'vn',
    'sg', 'hk', 'tw', 'jp', 'kr', 'cn', 'au', 'nz', 'ca', 'us', 'mx', 'ar', 'cl',
    'pe', 've', 'za', 'ng', 'eu', 'la', 'li', 'lol', 'icu', 'fun', 'cfd', 'sbs',
    'cyou', 'buzz', 'link', 'click', 'mov', 'ac', 'is', 'gg', 'nu', 'st', 'sh',
    'co.uk', 'com.br', 'com.au', 'co.in', 'co.jp', 'com.mx', 'com.tr', 'com.ar',
    'co.id', 'com.vn', 'com.ph', 'com.my', 'co.za', 'com.tw', 'com.hk', 'com.sg',
];

export function expandEntity(hn) {
    if (hn.endsWith('.*') === false) { return [hn]; }
    const base = hn.slice(0, -2);
    return ENTITY_TLDS.map(tld => `${base}.${tld}`);
}

function expandDomains(list) {
    const out = new Set();
    for (const hn of list) {
        for (const h of expandEntity(hn)) { out.add(h); }
    }
    return Array.from(out);
}

// ---------------------------------------------------------------------------
// JS regex -> RE2 (as used by DNR). Returns null if not convertible.

const INLINE_SCRIPT_CSP = "script-src * blob: data: 'unsafe-eval'";
const INLINE_FONT_CSP = 'font-src *';

export function toRE2(source) {
    if (/\(\?[=!]|\(\?<[=!]/.test(source)) { return null; }        // lookarounds
    for (const m of source.matchAll(/\{(\d+)(?:,(\d*))?\}/g)) {   // RE2 repeat limit
        if (parseInt(m[1], 10) > 1000 || (m[2] && parseInt(m[2], 10) > 1000)) { return null; }
    }
    if (/\\[1-9]|\\k</.test(source)) { return null; }              // backrefs
    if (/\[\^\]/.test(source)) { return null; }                    // [^]
    if (/\\c[A-Za-z]|\\u\{/.test(source)) { return null; }
    if (/\\p\{|\\P\{/.test(source)) { return null; }
    let s = source.replace(/\(\?<([A-Za-z_][A-Za-z0-9_]*)>/g, '(?:');
    s = s.replace(/\\u([0-9a-fA-F]{4})/g, '\\x{$1}');
    if (/[^\x20-\x7e]/.test(s)) { return null; }
    try { new RegExp(source); } catch { return null; }
    return s;
}

// ---------------------------------------------------------------------------
// urlFilter normalization

function normalizeUrlFilter(pattern) {
    let p = pattern;
    if (p === '' || p === '*' || p === '|' || p === '||') { return ''; }
    if (p.startsWith('||*')) { p = p.slice(2); }
    // Strip redundant wildcards
    if (p.startsWith('|') === false) {
        while (p.startsWith('*')) { p = p.slice(1); }
    }
    if (p.endsWith('|') === false) {
        while (p.endsWith('*') && p.length > 1) { p = p.slice(0, -1); }
    }
    if (p === '' || p === '*') { return ''; }
    // Hostname part of `||` patterns: punycode
    if (p.startsWith('||')) {
        const m = /^\|\|([^/^|*:?#]+)(.*)$/.exec(p);
        if (m !== null && /[^\x20-\x7e]/.test(m[1])) {
            const hn = normalizeHostname(m[1]);
            if (hn === '') { return null; }
            p = `||${hn}${m[2]}`;
        }
    }
    if (/\s/.test(p)) { return null; }
    if (/[^\x20-\x7e]/.test(p)) {
        p = p.replace(/[^\x20-\x7e]+/g, s => encodeURIComponent(s));
    }
    if (p.startsWith('||*') || p === '||') { return null; }
    return p;
}

// Is the pattern anchored to a specific hostname?
function isHostnameAnchored(pattern) {
    return /^\|\|[a-z0-9-]+\.[a-z0-9.-]+[/^]/i.test(pattern) ||
           /^\|https?:\/\/[a-z0-9-]+\.[a-z0-9.-]+\//i.test(pattern);
}

function patternHostname(f) {
    if (f.hostnameOnly) { return f.hostnameOnly; }
    const m = /^\|\|([a-z0-9.-]+?)(\.\*)?(?:[\^/]|$)/i.exec(f.pattern);
    if (m === null) { return ''; }
    const hn = normalizeHostname(m[1]);
    if (hn === '') { return ''; }
    return m[2] ? `${hn}.*` : hn;
}

// ---------------------------------------------------------------------------

function computeTypes(f, ctx) {
    // Returns { resourceTypes, excludedResourceTypes } or null (no network part)
    let types = null;
    if (f.types !== null) {
        types = new Set(f.types);
        if (f.notTypes !== null) {
            for (const t of f.notTypes) { types.delete(t); }
        }
        if (types.size === 0) { return null; }
        return { resourceTypes: Array.from(types).sort() };
    }
    if (f.notTypes !== null) {
        const ex = new Set(f.notTypes);
        if (f.exception === false) { ex.add('main_frame'); }
        if (ex.size >= ALL_DNR_TYPES.length) { return null; }
        return { excludedResourceTypes: Array.from(ex).sort() };
    }
    // No explicit types
    if (f.popup || f.popunder || f.inlineScript || f.inlineFont || f.cosmeticException) {
        return null;   // only special types were given
    }
    if (ctx.strictBlocking !== false && f.hostnameOnly && f.party === '' &&
        f.domains === null && f.to === null && f.denyallow === null &&
        f.methods === null && f.redirect === null && f.removeparam === null &&
        f.csp === null && f.permissions === null && f.header === null &&
        f.ipaddress === null && f.top === null && f.urlskip === null) {
        return { resourceTypes: ALL_DNR_TYPES.slice() };
    }
    return {};
}

function addDomainConditions(cond, f) {
    if (f.domains !== null) {
        const inc = expandDomains(f.domains.include);
        const exc = expandDomains(f.domains.exclude);
        if (f.domains.include.length === 0 && f.domains.hasRegex) { return false; }
        if (inc.length !== 0) { cond.initiatorDomains = inc; }
        if (exc.length !== 0) { cond.excludedInitiatorDomains = exc; }
    }
    if (f.to !== null) {
        if (f.to.include.length === 0 && f.to.hasRegex) { return false; }
        const inc = expandDomains(f.to.include);
        const exc = expandDomains(f.to.exclude);
        if (inc.length !== 0) {
            cond.requestDomains = cond.requestDomains
                ? cond.requestDomains.filter(d => inc.some(i => d === i || d.endsWith(`.${i}`)))
                : inc;
            if (cond.requestDomains.length === 0) { return false; }
        }
        if (exc.length !== 0) { cond.excludedRequestDomains = exc; }
    }
    if (f.denyallow !== null) {
        const d = expandDomains(f.denyallow);
        cond.excludedRequestDomains = Array.from(new Set([...(cond.excludedRequestDomains || []), ...d]));
    }
    if (f.top !== null) {
        const inc = expandDomains(f.top.include);
        const exc = expandDomains(f.top.exclude);
        if (inc.length !== 0) { cond.topDomains = inc; }
        if (exc.length !== 0) { cond.excludedTopDomains = exc; }
    }
    if (f.party === '1p') { cond.domainType = 'firstParty'; }
    else if (f.party === '3p') { cond.domainType = 'thirdParty'; }
    if (f.methods !== null) {
        if (f.methods.include.length !== 0) { cond.requestMethods = f.methods.include; }
        if (f.methods.exclude.length !== 0) { cond.excludedRequestMethods = f.methods.exclude; }
    }
    return true;
}

// `ipaddress=`: in Chromium, only URLs which use an IP address as hostname
// can match (as in uBO). Returns a regex for the hostname part, or null.
const IPV4_PRIVATE = '10\\.\\d+\\.\\d+\\.\\d+|172\\.(?:1[6-9]|2\\d|3[01])\\.\\d+\\.\\d+|192\\.168\\.\\d+\\.\\d+|169\\.254\\.\\d+\\.\\d+|\\[f[cd][0-9a-f]*:[0-9a-f:]*\\]|\\[fe[89ab][0-9a-f]*:[0-9a-f:]*\\]';
const IP_LOOPBACK = '127\\.\\d+\\.\\d+\\.\\d+|\\[::1\\]';
function ipHostRegex(value) {
    const esc = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    if (value === 'lan') { return IPV4_PRIVATE; }
    if (value === 'loopback') { return IP_LOOPBACK; }
    if (value.length > 2 && value.startsWith('/') && value.endsWith('/')) {
        let re = value.slice(1, -1);
        const start = re.startsWith('^');
        const end = re.endsWith('$') && re.endsWith('\\$') === false;
        if (start) { re = re.slice(1); }
        if (end) { re = re.slice(0, -1); }
        if (toRE2(re) === null) { return null; }
        return `${start ? '' : '[0-9a-f.:]*?'}(?:${re})${end ? '' : '[0-9a-f.:]*'}`;
    }
    if (/^[\d.]+\*$/.test(value)) { return `${esc(value.slice(0, -1))}[\\d.]*`; }
    if (/^[0-9a-f:]+$/i.test(value) && value.includes(':')) { return `\\[${esc(value.toLowerCase())}\\]`; }
    if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(value)) { return esc(value); }
    return null;
}

function buildCondition(f, types) {
    const cond = {};
    if (f.ipaddress !== null) {
        if (f.regex !== null || normalizeUrlFilter(f.pattern) !== '') {
            return { error: 'ipaddress= with a URL pattern never matches in Chromium' };
        }
        if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(f.ipaddress)) {
            cond.requestDomains = [f.ipaddress];
        } else {
            const host = ipHostRegex(f.ipaddress);
            if (host === null) { return { error: 'ipaddress= value unsupported' }; }
            cond.regexFilter = `^[a-z][a-z0-9+.-]*://(?:${host})(?::\\d+)?(?:[/?#]|$)`;
        }
    } else if (f.regex !== null) {
        const re = toRE2(f.regex);
        if (re === null) { return { error: 'regex not RE2-compatible' }; }
        cond.regexFilter = re;
    } else if (f.hostnameOnly && f.to === null) {
        cond.requestDomains = [f.hostnameOnly];
    } else {
        const uf = normalizeUrlFilter(f.pattern);
        if (uf === null) { return { error: 'bad urlFilter' }; }
        if (uf !== '') { cond.urlFilter = uf; }
    }
    if (f.matchCase) { cond.isUrlFilterCaseSensitive = true; }
    if (f.header !== null) { cond.responseHeaders = [f.header]; }
    if (addDomainConditions(cond, f) === false) { return { error: 'regex/entity-only domains' }; }
    if (types.resourceTypes) { cond.resourceTypes = types.resourceTypes; }
    if (types.excludedResourceTypes) { cond.excludedResourceTypes = types.excludedResourceTypes; }
    // A blocking rule which matches everything everywhere is too dangerous
    // (modifiers such as removeparam/csp/permissions are fine).
    if (cond.urlFilter === undefined && cond.regexFilter === undefined &&
        cond.requestDomains === undefined && cond.initiatorDomains === undefined &&
        cond.topDomains === undefined && cond.responseHeaders === undefined &&
        f.exception === false && f.removeparam === null && f.csp === null &&
        f.permissions === null && !f.inlineScript && !f.inlineFont) {
        return { error: 'filter would match everything' };
    }
    return { cond };
}

// Compile one parsed network filter.
// Returns { rules: [], popup: null|{...}, popunder: null|{...}, urlskip: null|{...},
//           cosmeticExceptions: [], modifierExceptions: [], error: '' }
export function compileNetworkFilter(f, ctx = {}) {
    const result = {
        rules: [], popup: null, popunder: null, urlskip: null,
        cosmeticExceptions: [], modifierExceptions: [], error: '',
    };
    if (f.unsupported) { result.error = f.unsupported; return result; }

    // urlskip (trusted lists only): skip over tracking/redirection pages.
    // Applied at runtime (the target is computed from the URL).
    if (f.urlskip !== null) {
        if (ctx.trusted !== true) { result.error = 'urlskip in untrusted list'; return result; }
        if (f.exception) { result.error = 'urlskip exception'; return result; }
        if (f.types !== null && f.types.has('main_frame') === false) {
            result.error = 'urlskip on subresources';
            return result;
        }
        const steps = parseUrlskipSteps(f.urlskip);
        if (steps === null) { result.error = 'urlskip steps unsupported'; return result; }
        const re = f.regex !== null ? new RegExp(f.regex, f.matchCase ? '' : 'i') : patternToRegExp(f.pattern, f.matchCase);
        if (re === null) { result.error = 'urlskip pattern'; return result; }
        const core = toRE2(re.source);
        if (core === null) { result.error = 'urlskip regex not RE2-compatible'; return result; }
        const g = { ...f, regex: null, pattern: '*' };
        const r = buildCondition(g, { resourceTypes: ['main_frame'] });
        if (r.error && r.error !== 'filter would match everything') { result.error = r.error; return result; }
        const condition = r.cond || { resourceTypes: ['main_frame'] };
        condition.regexFilter = core.startsWith('^') ? `${core}.*` : `^.*?(?:${core}).*`;
        result.urlskip = {
            re: re.source,
            flags: re.flags,
            steps,
            blocked: steps.includes('-blocked'),
            condition,
        };
        return result;
    }

    // Cosmetic exceptions ($elemhide, $generichide, $specifichide)
    if (f.cosmeticException) {
        if (f.exception === false) { result.error = 'cosmetic option on block filter'; return result; }
        const hostnames = [];
        const hn = patternHostname(f);
        if (hn) { hostnames.push(hn); }
        if (f.domains !== null) { hostnames.push(...f.domains.include); }
        if (hostnames.length === 0) {
            if (f.pattern === '' || f.pattern === '*') {
                result.error = 'generic cosmetic exception';
                return result;
            }
            result.error = 'unsupported cosmetic exception pattern';
            return result;
        }
        result.cosmeticExceptions.push({ type: f.cosmeticException, hostnames });
        return result;
    }

    // Popup filters are handled by the runtime popup blocker.
    if (f.popunder) {
        result.popunder = {
            pattern: f.regex !== null ? `/${f.regex}/` : f.pattern,
            matchCase: f.matchCase,
            exception: f.exception,
            domains: f.domains ? { include: f.domains.include, exclude: f.domains.exclude } : null,
            party: f.party,
            kind: 'popunder',
        };
    }
    if (f.popup) {
        result.popup = {
            pattern: f.regex !== null ? `/${f.regex}/` : f.pattern,
            matchCase: f.matchCase,
            exception: f.exception,
            domains: f.domains ? { include: f.domains.include, exclude: f.domains.exclude } : null,
            party: f.party,
        };
    }

    // Modifier exceptions: emulated at ruleset assembly time.
    if (f.exception && (f.removeparam !== null || f.csp !== null || f.permissions !== null ||
        f.inlineScript || f.inlineFont) && f.types === null) {
        const kind = f.removeparam !== null ? 'removeparam'
            : f.permissions !== null ? 'permissions' : 'csp';
        const value = f.removeparam ?? f.csp ?? f.permissions ??
            (f.inlineScript ? INLINE_SCRIPT_CSP : f.inlineFont ? INLINE_FONT_CSP : '');
        const requestHostnames = [];
        const hn = patternHostname(f);
        if (hn) { requestHostnames.push(hn); }
        result.modifierExceptions.push({
            kind,
            value,
            requestHostnames,
            initiatorHostnames: f.domains ? f.domains.include : [],
            generic: hn === '' && (f.domains === null || f.domains.include.length === 0) &&
                     (f.pattern === '' || f.pattern === '*'),
        });
        return result;
    }

    // Special CSP-like options. Not needed when the document itself gets
    // blocked anyway (`$all`).
    const blocksDocuments = f.types !== null && f.types.has('main_frame') && f.types.has('sub_frame') &&
        f.exception === false && f.redirect === null && f.removeparam === null;
    const cspValues = [];
    if (f.csp !== null && f.exception === false) {
        if (f.csp === '') { result.error = 'empty csp'; return result; }
        cspValues.push(f.csp);
    }
    if (f.inlineScript && f.exception === false && blocksDocuments === false) {
        cspValues.push(INLINE_SCRIPT_CSP);
    }
    if (f.inlineFont && f.exception === false && blocksDocuments === false) {
        cspValues.push(INLINE_FONT_CSP);
    }

    if (cspValues.length !== 0 || (f.permissions !== null && f.exception === false)) {
        let docTypes = ['main_frame', 'sub_frame'];
        if (f.types !== null) {
            const t = Array.from(f.types).filter(t => t === 'main_frame' || t === 'sub_frame');
            if (t.length !== 0 && f.csp !== null) { docTypes = t; }
        }
        const r = buildCondition(f, { resourceTypes: docTypes });
        if (r.error) { result.error = r.error; return result; }
        const responseHeaders = [];
        for (const v of cspValues) {
            responseHeaders.push({ header: 'content-security-policy', operation: 'append', value: v });
        }
        if (f.permissions !== null && f.permissions !== '') {
            responseHeaders.push({ header: 'permissions-policy', operation: 'append', value: f.permissions });
        }
        result.rules.push({
            priority: PRIORITY.modify,
            action: { type: 'modifyHeaders', responseHeaders },
            condition: r.cond,
        });
        // `$all` also implies regular blocking: fall through in that case.
        if (f.types === null || f.csp !== null || f.permissions !== null) { return result; }
    }

    const types = computeTypes(f, ctx);
    if (types === null) {
        if (result.popup === null && result.popunder === null && result.rules.length === 0) { result.error = 'no applicable type'; }
        return result;
    }

    // removeparam
    if (f.removeparam !== null) {
        if (f.exception) { return result; }
        const v = f.removeparam;
        if (v.startsWith('/') || v.startsWith('~') || v.includes('|')) {
            result.error = 'removeparam regex/negation';
            return result;
        }
        if (types.resourceTypes === undefined && types.excludedResourceTypes === undefined) {
            types.resourceTypes = ALL_DNR_TYPES.filter(t => t !== 'websocket' && t !== 'webtransport' && t !== 'webbundle');
        }
        const r = buildCondition(f, types);
        if (r.error) { result.error = r.error; return result; }
        const transform = v === ''
            ? { query: '' }
            : { queryTransform: { removeParams: [v] } };
        result.rules.push({
            priority: PRIORITY.modify,
            action: { type: 'redirect', redirect: { transform } },
            condition: r.cond,
        });
        return result;
    }

    // uritransform (trusted lists only): regex filter + `//substitution/`
    if (f.uritransform !== null) {
        if (ctx.trusted !== true || f.exception || f.regex === null) {
            result.error = 'uritransform unsupported';
            return result;
        }
        const m = /^\/\/(.*)\/$/.exec(f.uritransform);
        if (m === null) { result.error = 'uritransform form unsupported'; return result; }
        // uBO replacement syntax -> RE2 substitution: `\/` is an escaped
        // delimiter, `$n` a capture group; DNR only allows `\0`-`\9`, `\\`.
        const subst = m[1]
            .replace(/\\([^\d\\])/g, '$1')
            .replace(/\$(\d)/g, '\\$1');
        if (/\\(?![\d\\])/.test(subst)) { result.error = 'uritransform substitution'; return result; }
        const r = buildCondition(f, types);
        if (r.error) { result.error = r.error; return result; }
        result.rules.push({
            priority: PRIORITY.redirect + 5,
            action: { type: 'redirect', redirect: { regexSubstitution: subst } },
            condition: r.cond,
        });
        return result;
    }

    if (f.exception) {
        if (f.redirect !== null) {
            // Exceptions for redirect directives: emulated at assembly time
            // (redirect rules get excluded domains + a plain block rule).
            const hn = patternHostname(f);
            result.modifierExceptions.push({
                kind: 'redirect',
                value: f.redirect.name === '' || f.redirect.name === 'none' ? '' : (resolveRedirectResource(f.redirect.name) || f.redirect.name),
                requestHostnames: hn ? [hn] : [],
                initiatorHostnames: f.domains ? f.domains.include : [],
                pattern: f.pattern,
                generic: false,
            });
            return result;
        }
        let t = types;
        // `@@||example.com^` also negates strict blocking of example.com
        if (t.resourceTypes === undefined && t.excludedResourceTypes === undefined && f.hostnameOnly && f.domains === null) {
            t = { resourceTypes: ALL_DNR_TYPES.slice() };
        }
        const r = buildCondition(f, t);
        if (r.error) { result.error = r.error; return result; }
        result.rules.push({
            priority: PRIORITY.allow,
            action: { type: 'allow' },
            condition: r.cond,
        });
        return result;
    }

    if (f.redirect !== null) {
        const name = f.redirect.name;
        if (name === '' || name === 'none') { result.error = 'redirect=none on block filter'; return result; }
        const file = resolveRedirectResource(name);
        if (file === null) { result.error = `unknown redirect resource: ${name}`; return result; }
        if (f.redirect.rule && isHostnameAnchored(f.pattern) === false && f.hostnameOnly === '') {
            // Generic redirect-rule: would only apply to otherwise-blocked
            // requests, which DNR can't express.
            result.error = 'generic redirect-rule';
            return result;
        }
        const r = buildCondition(f, types);
        if (r.error) { result.error = r.error; return result; }
        const prio = Math.max(-8, Math.min(8, f.redirect.priority));
        result.rules.push({
            priority: f.important ? PRIORITY.importantRedirect : PRIORITY.redirect + prio,
            action: { type: 'redirect', redirect: { extensionPath: `${RESOURCE_DIR}/${file}` } },
            condition: r.cond,
        });
        return result;
    }

    const r = buildCondition(f, types);
    if (r.error) { result.error = r.error; return result; }
    result.rules.push({
        priority: f.important ? PRIORITY.important : PRIORITY.block,
        action: { type: 'block' },
        condition: r.cond,
    });
    return result;
}

// ---------------------------------------------------------------------------
// Ruleset assembly: apply modifier exceptions, dedupe, merge, assign ids.

function ruleKey(rule, omit) {
    const cond = { ...rule.condition };
    for (const k of omit) { delete cond[k]; }
    return JSON.stringify([rule.priority, rule.action, Object.keys(cond).sort().map(k => [k, cond[k]])]);
}

function ruleTargetsHostname(rule, hn) {
    const c = rule.condition;
    if (hn.endsWith('.*')) { hn = hn.slice(0, -1); }
    if (c.urlFilter !== undefined && c.urlFilter.includes(hn)) { return true; }
    if (c.requestDomains !== undefined && c.requestDomains.some(d => d === hn || hn.endsWith(`.${d}`) || d.endsWith(`.${hn}`))) { return true; }
    return false;
}

function applyRedirectExceptions(rule, exceptions) {
    const file = rule.action.redirect.extensionPath.slice(rule.action.redirect.extensionPath.lastIndexOf('/') + 1);
    const blockOn = new Set();
    let toBlock = false;
    const excluded = new Set(rule.condition.excludedInitiatorDomains || []);
    for (const ex of exceptions) {
        if (ex.kind !== 'redirect') { continue; }
        if (ex.value !== '' && ex.value !== file) { continue; }
        if (ex.requestHostnames.length !== 0 && ex.requestHostnames.some(h => ruleTargetsHostname(rule, h)) === false) { continue; }
        if (ex.requestHostnames.length === 0 && ex.pattern !== '' && ex.pattern !== '*') {
            if (rule.condition.urlFilter === undefined || rule.condition.urlFilter.includes(ex.pattern.replace(/^\|\|/, '')) === false) { continue; }
        }
        if (ex.initiatorHostnames.length === 0) { toBlock = true; break; }
        for (const h of ex.initiatorHostnames) {
            for (const e of expandEntity(h)) { excluded.add(e); blockOn.add(e); }
        }
    }
    const block = { ...rule, priority: rule.priority >= PRIORITY.important ? PRIORITY.important : PRIORITY.block, action: { type: 'block' } };
    if (toBlock) { return [block]; }
    if (blockOn.size === 0) { return [rule]; }
    const out = [{ ...rule, condition: { ...rule.condition, excludedInitiatorDomains: Array.from(excluded) } }];
    if (rule.condition.initiatorDomains === undefined) {
        out.push({ ...block, condition: { ...rule.condition, initiatorDomains: Array.from(blockOn) } });
    } else {
        const kept = rule.condition.initiatorDomains.filter(d => blockOn.has(d) ||
            Array.from(blockOn).some(b => d.endsWith(`.${b}`)));
        if (kept.length !== 0) {
            out.push({ ...block, condition: { ...rule.condition, initiatorDomains: kept } });
        }
    }
    return out;
}

export function applyModifierExceptions(rules, exceptions) {
    if (exceptions.length === 0) { return rules; }
    const hasRedirectExceptions = exceptions.some(e => e.kind === 'redirect');
    const out = [];
    for (const rule of rules) {
        const a = rule.action;
        let kind = '', values = [];
        if (a.type === 'redirect' && a.redirect.extensionPath !== undefined) {
            if (hasRedirectExceptions) {
                out.push(...applyRedirectExceptions(rule, exceptions));
            } else {
                out.push(rule);
            }
            continue;
        }
        if (a.type === 'redirect' && a.redirect.transform) {
            kind = 'removeparam';
            const t = a.redirect.transform;
            values = t.queryTransform ? t.queryTransform.removeParams : [''];
        } else if (a.type === 'modifyHeaders') {
            kind = a.responseHeaders.some(h => h.header === 'permissions-policy') ? 'permissions' : 'csp';
            values = a.responseHeaders.map(h => h.value);
        } else {
            out.push(rule);
            continue;
        }
        let drop = false;
        const excludedRequest = new Set(rule.condition.excludedRequestDomains || []);
        const excludedInitiator = new Set(rule.condition.excludedInitiatorDomains || []);
        for (const ex of exceptions) {
            if (ex.kind !== kind) { continue; }
            if (ex.value !== '' && values.includes(ex.value) === false) { continue; }
            if (ex.generic) { drop = true; break; }
            for (const h of ex.requestHostnames) {
                for (const e of expandEntity(h)) { excludedRequest.add(e); }
            }
            for (const h of ex.initiatorHostnames) {
                for (const e of expandEntity(h)) { excludedInitiator.add(e); }
            }
        }
        if (drop) { continue; }
        const cond = { ...rule.condition };
        if (excludedRequest.size !== 0) { cond.excludedRequestDomains = Array.from(excludedRequest); }
        if (excludedInitiator.size !== 0) { cond.excludedInitiatorDomains = Array.from(excludedInitiator); }
        out.push({ ...rule, condition: cond });
    }
    return out;
}

// Rules may carry a `_src` property (the filter they come from); the output
// rules carry `_srcs` (array of sources, `domain\tfilter` for merged hostname
// rules), which the caller may use to build a rule -> filter map.
export function assembleRuleset(rules, options = {}) {
    const { maxRegexRules = 1000 } = options;
    // 1. Merge hostname-only rules (requestDomains without url/regex filter),
    //    and rules differing only by their initiator domains.
    const merged = new Map();
    const passthrough = [];
    for (const rule of rules) {
        const c = rule.condition;
        if (c.requestDomains && c.urlFilter === undefined && c.regexFilter === undefined &&
            c.initiatorDomains === undefined) {
            const key = 'rd:' + ruleKey(rule, ['requestDomains']);
            let entry = merged.get(key);
            if (entry === undefined) {
                merged.set(key, entry = { rule, set: new Set(), field: 'requestDomains', srcs: [] });
            }
            for (const d of c.requestDomains) {
                entry.set.add(d);
                if (rule._src) { entry.srcs.push(`${d}\t${rule._src}`); }
            }
            continue;
        }
        if (c.initiatorDomains && c.excludedInitiatorDomains === undefined) {
            const key = 'id:' + ruleKey(rule, ['initiatorDomains']);
            let entry = merged.get(key);
            if (entry === undefined) {
                merged.set(key, entry = { rule, set: new Set(), field: 'initiatorDomains', srcs: [] });
            }
            for (const d of c.initiatorDomains) { entry.set.add(d); }
            if (rule._src && entry.srcs.includes(rule._src) === false) { entry.srcs.push(rule._src); }
            continue;
        }
        passthrough.push(rule);
    }
    const out = [];
    for (const { rule, set, field, srcs } of merged.values()) {
        const condition = { ...rule.condition, [field]: Array.from(set).sort() };
        out.push({ priority: rule.priority, action: rule.action, condition, _srcs: srcs });
    }
    // 2. Merge removeparam rules sharing the same condition; dedupe others.
    const byKey = new Map();
    for (const rule of passthrough) {
        const t = rule.action.type === 'redirect' && rule.action.redirect.transform &&
                  rule.action.redirect.transform.queryTransform;
        const key = t
            ? JSON.stringify(['rp', rule.priority, rule.condition])
            : JSON.stringify([rule.priority, rule.action, rule.condition]);
        const entry = byKey.get(key);
        if (entry !== undefined) {
            if (t) {
                const params = entry.action.redirect.transform.queryTransform.removeParams;
                for (const p of t.removeParams) {
                    if (params.includes(p) === false) { params.push(p); }
                }
            }
            if (rule._src) { entry._srcs.push(rule._src); }
            continue;
        }
        const clone = {
            priority: rule.priority,
            action: t ? structuredClone(rule.action) : rule.action,
            condition: rule.condition,
            _srcs: rule._src ? [rule._src] : [],
        };
        byKey.set(key, clone);
        out.push(clone);
    }
    // 3. Regex cap
    let regexCount = 0;
    let droppedRegex = 0;
    const final = [];
    for (const rule of out) {
        if (rule.condition.regexFilter !== undefined) {
            if (regexCount >= maxRegexRules) { droppedRegex += 1; continue; }
            regexCount += 1;
        }
        final.push(rule);
    }
    // 4. ids
    final.forEach((rule, i) => { rule.id = i + 1; });
    return {
        rules: final.map(r => ({ id: r.id, priority: r.priority, action: r.action, condition: r.condition, _srcs: r._srcs })),
        regexCount,
        droppedRegex,
    };
}

// Light validation mirroring Chrome's checks, to avoid shipping a ruleset
// which would prevent the extension from loading.
const reHeaderName = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;
export function validateRule(rule) {
    const c = rule.condition || {};
    if (!Number.isInteger(rule.id) || rule.id < 1) { return 'bad id'; }
    if (rule.priority !== undefined && (!Number.isInteger(rule.priority) || rule.priority < 1)) { return 'bad priority'; }
    if (c.urlFilter !== undefined) {
        if (c.urlFilter === '' || /[^\x20-\x7e]/.test(c.urlFilter) || c.urlFilter.startsWith('||*')) { return 'bad urlFilter'; }
    }
    if (c.urlFilter !== undefined && c.regexFilter !== undefined) { return 'both filters'; }
    for (const k of ['responseHeaders', 'excludedResponseHeaders']) {
        if (c[k] === undefined) { continue; }
        if (Array.isArray(c[k]) === false || c[k].length === 0) { return `empty ${k}`; }
        for (const h of c[k]) {
            if (typeof h.header !== 'string' || reHeaderName.test(h.header) === false) { return 'bad header condition'; }
            for (const v of [...(h.values || []), ...(h.excludedValues || [])]) {
                if (typeof v !== 'string' || v === '' || /[\r\n\0]/.test(v)) { return 'bad header value'; }
            }
        }
    }
    for (const k of ['initiatorDomains', 'excludedInitiatorDomains', 'requestDomains', 'excludedRequestDomains', 'topDomains', 'excludedTopDomains']) {
        if (c[k] === undefined) { continue; }
        if (Array.isArray(c[k]) === false || c[k].length === 0) { return `empty ${k}`; }
        for (const d of c[k]) {
            if (typeof d !== 'string' || d === '' || /[^a-z0-9.\-_[\]:]/.test(d)) { return `bad domain ${d}`; }
        }
    }
    for (const k of ['resourceTypes', 'excludedResourceTypes']) {
        if (c[k] === undefined) { continue; }
        if (c[k].length === 0) { return `empty ${k}`; }
        for (const t of c[k]) { if (ALL_DNR_TYPES.includes(t) === false) { return `bad type ${t}`; } }
    }
    if (c.resourceTypes && c.excludedResourceTypes) {
        if (c.resourceTypes.some(t => c.excludedResourceTypes.includes(t))) { return 'type both included and excluded'; }
    }
    const a = rule.action;
    switch (a.type) {
    case 'block':
    case 'allow':
    case 'upgradeScheme':
        break;
    case 'allowAllRequests':
        if (!c.resourceTypes || c.resourceTypes.some(t => t !== 'main_frame' && t !== 'sub_frame')) {
            return 'allowAllRequests types';
        }
        break;
    case 'redirect': {
        const r = a.redirect || {};
        const n = ['extensionPath', 'url', 'transform', 'regexSubstitution'].filter(k => r[k] !== undefined).length;
        if (n !== 1) { return 'redirect target'; }
        if (r.extensionPath !== undefined && r.extensionPath.startsWith('/') === false) { return 'extensionPath'; }
        if (r.regexSubstitution !== undefined && c.regexFilter === undefined) { return 'regexSubstitution without regexFilter'; }
        if (r.regexSubstitution !== undefined && /\\(?![\d\\])/.test(r.regexSubstitution.replace(/\\\\/g, ''))) {
            return 'regexSubstitution escapes';
        }
        if (r.transform && r.transform.queryTransform) {
            const rp = r.transform.queryTransform.removeParams;
            if (!Array.isArray(rp) || rp.length === 0 || rp.some(p => p === '')) { return 'removeParams'; }
        }
        break;
    }
    case 'modifyHeaders': {
        const lists = [a.requestHeaders, a.responseHeaders].filter(Boolean);
        if (lists.length === 0 || lists.every(l => l.length === 0)) { return 'no headers'; }
        for (const l of lists) {
            for (const h of l) {
                if (reHeaderName.test(h.header) === false) { return 'header name'; }
                if (h.operation === 'remove' && h.value !== undefined) { return 'header value with remove'; }
                if (h.operation !== 'remove' && (typeof h.value !== 'string' || h.value === '')) { return 'header value'; }
                if (/[\r\n\0]/.test(h.value || '')) { return 'header value chars'; }
            }
        }
        break;
    }
    default:
        return 'bad action';
    }
    return '';
}
