// Derived from uBlock Origin (https://github.com/gorhill/uBlock),
// Copyright (C) 2014-present Raymond Hill; modified for AdBlocker, 2026.
// SPDX-License-Identifier: GPL-3.0-or-later
// Scriptlet core helpers.
//
// IMPORTANT: every function in this directory is serialized with
// Function.prototype.toString() into the scriptlet bundles injected in the
// page's MAIN world. Functions must therefore be self-contained: they may
// only reference globals, `scriptletGlobals` (declared by the bundle
// prologue), and other functions exported from the scriptlet lib modules
// (which the bundler includes automatically, by name).

export function safeSelf() {
    if (scriptletGlobals.safeSelf) { return scriptletGlobals.safeSelf; }
    const self = globalThis;
    const safe = {
        'Array_from': Array.from,
        'Error': self.Error,
        'Function_toStringFn': self.Function.prototype.toString,
        'Function_toString': thisArg => safe.Function_toStringFn.call(thisArg),
        'Math_floor': Math.floor,
        'Math_max': Math.max,
        'Math_min': Math.min,
        'Math_random': Math.random,
        'Object': Object,
        'Object_defineProperty': Object.defineProperty.bind(Object),
        'Object_defineProperties': Object.defineProperties.bind(Object),
        'Object_fromEntries': Object.fromEntries.bind(Object),
        'Object_getOwnPropertyDescriptor': Object.getOwnPropertyDescriptor.bind(Object),
        'Object_hasOwn': Object.hasOwn.bind(Object),
        'Object_keys': Object.keys.bind(Object),
        'RegExp': self.RegExp,
        'RegExp_test': self.RegExp.prototype.test,
        'RegExp_exec': self.RegExp.prototype.exec,
        'Request_clone': self.Request.prototype.clone,
        'Response': self.Response,
        'String': self.String,
        'String_fromCharCode': String.fromCharCode,
        'String_split': String.prototype.split,
        'XMLHttpRequest': self.XMLHttpRequest,
        'addEventListener': self.EventTarget.prototype.addEventListener,
        'removeEventListener': self.EventTarget.prototype.removeEventListener,
        'fetch': self.fetch,
        'JSON': self.JSON,
        'JSON_parseFn': self.JSON.parse,
        'JSON_stringifyFn': self.JSON.stringify,
        'JSON_parse': (...args) => safe.JSON_parseFn.call(safe.JSON, ...args),
        'JSON_stringify': (...args) => safe.JSON_stringifyFn.call(safe.JSON, ...args),
        'log': console.log.bind(console),
        'setTimeout': self.setTimeout.bind(self),
        'clearTimeout': self.clearTimeout.bind(self),
        logLevel: scriptletGlobals.logLevel || 0,
        makeLogPrefix(...args) {
            return `[${args.filter(a => a !== '').join(', ')}]`;
        },
        uboLog(...args) {
            if (safe.logLevel === 0) { return; }
            if (args[0] === undefined) { return; }
            safe.log('[adblocker scriptlet]', ...args);
        },
        uboErr(...args) {
            if (safe.logLevel === 0) { return; }
            safe.log('[adblocker scriptlet error]', ...args);
        },
        escapeRegexChars(s) {
            return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        },
        initPattern(pattern, options = {}) {
            if (pattern === '') {
                return { matchAll: true, expect: true };
            }
            const expect = (options.canNegate !== true || pattern.startsWith('!') === false);
            if (expect === false) {
                pattern = pattern.slice(1);
            }
            const match = /^\/(.+)\/([gimsu]*)$/.exec(pattern);
            if (match !== null) {
                return {
                    re: new safe.RegExp(match[1], match[2] || options.flags),
                    expect,
                };
            }
            if (options.flags !== undefined) {
                return {
                    re: new safe.RegExp(safe.escapeRegexChars(pattern), options.flags),
                    expect,
                };
            }
            return { pattern, expect };
        },
        testPattern(details, haystack) {
            if (details.matchAll) { return true; }
            if (details.re) {
                return safe.RegExp_test.call(details.re, haystack) === details.expect;
            }
            return haystack.includes(details.pattern) === details.expect;
        },
        patternToRegex(pattern, flags = undefined, verbatim = false) {
            if (pattern === '') { return /^/; }
            const match = /^\/(.+)\/([gimsu]*)$/.exec(pattern);
            if (match === null) {
                const reStr = safe.escapeRegexChars(pattern);
                return new RegExp(verbatim ? `^${reStr}$` : reStr, flags);
            }
            try {
                return new RegExp(match[1], match[2] || undefined);
            } catch {
            }
            return /^/;
        },
        getExtraArgs(args, offset = 0) {
            const entries = args.slice(offset).reduce((out, v, i, a) => {
                if ((i & 1) === 0) {
                    const rawValue = a[i + 1];
                    const value = /^\d+$/.test(rawValue)
                        ? parseInt(rawValue, 10)
                        : rawValue;
                    out.push([a[i], value]);
                }
                return out;
            }, []);
            return safe.Object_fromEntries(entries);
        },
        onIdle(fn, options) {
            if (self.requestIdleCallback) {
                return self.requestIdleCallback(fn, options);
            }
            return self.requestAnimationFrame(fn);
        },
        offIdle(id) {
            if (self.requestIdleCallback) {
                return self.cancelIdleCallback(id);
            }
            return self.cancelAnimationFrame(id);
        },
    };
    scriptletGlobals.safeSelf = safe;
    return safe;
}

export function runAt(fn, when) {
    const intFromReadyState = state => {
        const targets = {
            'loading': 1, 'asap': 1, '1': 1,
            'interactive': 2, 'end': 2, '2': 2,
            'complete': 3, 'idle': 3, '3': 3,
        };
        const tokens = Array.isArray(state) ? state : [state];
        for (const token of tokens) {
            const prop = `${token}`;
            if (Object.hasOwn(targets, prop) === false) { continue; }
            return targets[prop];
        }
        return 0;
    };
    const runAtVal = intFromReadyState(when);
    if (intFromReadyState(document.readyState) >= runAtVal) {
        fn();
        return;
    }
    const safe = safeSelf();
    const onStateChange = () => {
        if (intFromReadyState(document.readyState) < runAtVal) { return; }
        fn();
        safe.removeEventListener.apply(document, args);
    };
    const args = ['readystatechange', onStateChange, { capture: true }];
    safe.addEventListener.apply(document, args);
}

export function getRandomTokenFn() {
    const safe = safeSelf();
    return safe.String_fromCharCode(Date.now() % 26 + 97) +
        safe.Math_floor(safe.Math_random() * 982451653 + 982451653).toString(36);
}

export function getExceptionTokenFn() {
    if (scriptletGlobals.exceptionToken) { return scriptletGlobals.exceptionToken; }
    const token = getRandomTokenFn();
    const oe = self.onerror;
    self.onerror = function(msg, ...args) {
        if (typeof msg === 'string' && msg.includes(token)) { return true; }
        if (oe instanceof Function) {
            return oe.call(this, msg, ...args);
        }
    }.bind();
    scriptletGlobals.exceptionToken = token;
    return token;
}

export function shouldDebugFn(details) {
    if (details instanceof Object === false) { return false; }
    return scriptletGlobals.canDebug && details.debug;
}

// Wrap the function found at `target` (a property chain) with a Proxy whose
// apply (and construct, for constructors) traps call `handler(context)`.
export function proxyApplyFn(target = '', handler = '') {
    let context = globalThis;
    let prop = target;
    for (;;) {
        const pos = prop.indexOf('.');
        if (pos === -1) { break; }
        context = context[prop.slice(0, pos)];
        if (context instanceof Object === false) { return; }
        prop = prop.slice(pos + 1);
    }
    const fn = context[prop];
    if (typeof fn !== 'function') { return; }
    if (proxyApplyFn.CtorContext === undefined) {
        proxyApplyFn.ctorContexts = [];
        proxyApplyFn.CtorContext = class {
            constructor(...args) {
                this.init(...args);
            }
            init(callFn, callArgs) {
                this.callFn = callFn;
                this.callArgs = callArgs;
                return this;
            }
            reflect() {
                const r = Reflect.construct(this.callFn, this.callArgs);
                this.callFn = this.callArgs = this.private = undefined;
                proxyApplyFn.ctorContexts.push(this);
                return r;
            }
            static factory(...args) {
                return proxyApplyFn.ctorContexts.length !== 0
                    ? proxyApplyFn.ctorContexts.pop().init(...args)
                    : new proxyApplyFn.CtorContext(...args);
            }
        };
        proxyApplyFn.applyContexts = [];
        proxyApplyFn.ApplyContext = class {
            constructor(...args) {
                this.init(...args);
            }
            init(callFn, thisArg, callArgs) {
                this.callFn = callFn;
                this.thisArg = thisArg;
                this.callArgs = callArgs;
                return this;
            }
            reflect() {
                const r = Reflect.apply(this.callFn, this.thisArg, this.callArgs);
                this.callFn = this.thisArg = this.callArgs = this.private = undefined;
                proxyApplyFn.applyContexts.push(this);
                return r;
            }
            static factory(...args) {
                return proxyApplyFn.applyContexts.length !== 0
                    ? proxyApplyFn.applyContexts.pop().init(...args)
                    : new proxyApplyFn.ApplyContext(...args);
            }
        };
        proxyApplyFn.isCtor = new Map();
        proxyApplyFn.proxies = new WeakSet();
        // Make wrapped functions look native.
        const toStringFn = Function.prototype.toString;
        Function.prototype.toString = new Proxy(toStringFn, {
            apply(target, thisArg, args) {
                if (proxyApplyFn.originals && proxyApplyFn.originals.has(thisArg)) {
                    return Reflect.apply(target, proxyApplyFn.originals.get(thisArg), args);
                }
                return Reflect.apply(target, thisArg, args);
            },
        });
        proxyApplyFn.originals = new WeakMap();
        proxyApplyFn.originals.set(Function.prototype.toString, toStringFn);
    }
    if (proxyApplyFn.isCtor.has(target) === false) {
        proxyApplyFn.isCtor.set(target, fn.prototype?.constructor === fn);
    }
    const proxyDetails = {
        apply(target, thisArg, args) {
            return handler(proxyApplyFn.ApplyContext.factory(target, thisArg, args));
        },
    };
    if (proxyApplyFn.isCtor.get(target)) {
        proxyDetails.construct = function(target, args) {
            return handler(proxyApplyFn.CtorContext.factory(target, args));
        };
    }
    const proxy = new Proxy(fn, proxyDetails);
    proxyApplyFn.originals.set(proxy, proxyApplyFn.originals.get(fn) || fn);
    context[prop] = proxy;
}

export function validateConstantFn(trusted, raw, extraArgs = {}) {
    const safe = safeSelf();
    let value;
    if (raw === 'undefined') {
        value = undefined;
    } else if (raw === 'false') {
        value = false;
    } else if (raw === 'true') {
        value = true;
    } else if (raw === 'null') {
        value = null;
    } else if (raw === "''" || raw === '' || raw === 'emptyStr') {
        value = '';
    } else if (raw === '[]' || raw === 'emptyArr') {
        value = [];
    } else if (raw === '{}' || raw === 'emptyObj') {
        value = {};
    } else if (raw === 'noopFunc') {
        value = function() {};
    } else if (raw === 'trueFunc') {
        value = function() { return true; };
    } else if (raw === 'falseFunc') {
        value = function() { return false; };
    } else if (raw === 'throwFunc') {
        value = function() { throw ''; };
    } else if (raw === 'noopCallbackFunc') {
        value = function() { return function() {}; };
    } else if (raw === 'noopPromiseResolve') {
        value = function() { return Promise.resolve(new Response()); };
    } else if (raw === 'noopPromiseReject') {
        value = function() { return Promise.reject(); };
    } else if (/^-?\d+$/.test(raw)) {
        value = parseInt(raw);
        if (isNaN(raw)) { return; }
        if (Math.abs(raw) > 0x7FFF && trusted !== true) { return; }
    } else if (trusted) {
        if (raw.startsWith('json:')) {
            try { value = safe.JSON_parse(raw.slice(5)); } catch { return; }
        } else if (raw.startsWith('{') && raw.endsWith('}')) {
            try { value = safe.JSON_parse(raw).value; } catch { return; }
        } else if (/^-?\d*\.\d+$/.test(raw)) {
            value = parseFloat(raw);
        } else {
            value = raw;
        }
    } else {
        return;
    }
    if (extraArgs.as !== undefined) {
        if (extraArgs.as === 'function') {
            return () => value;
        } else if (extraArgs.as === 'callback') {
            return () => (() => value);
        } else if (extraArgs.as === 'resolved') {
            return Promise.resolve(value);
        } else if (extraArgs.as === 'rejected') {
            return Promise.reject(value);
        }
    }
    return value;
}

export class RangeParser {
    constructor(s) {
        this.not = s.charAt(0) === '!';
        if (this.not) { s = s.slice(1); }
        if (s === '') { return; }
        const pos = s.indexOf('-');
        if (pos !== 0) {
            this.min = this.max = parseInt(s, 10) || 0;
        }
        if (pos !== -1) {
            this.max = parseInt(s.slice(pos + 1), 10) || Number.MAX_SAFE_INTEGER;
        }
    }
    unbound() {
        return this.min === undefined && this.max === undefined;
    }
    test(v) {
        const n = Math.min(Math.max(Number(v) || 0, 0), Number.MAX_SAFE_INTEGER);
        if (this.min === this.max) {
            return (this.min === undefined || n === this.min) !== this.not;
        }
        if (this.min === undefined) {
            return (n <= this.max) !== this.not;
        }
        if (this.max === undefined) {
            return (n >= this.min) !== this.not;
        }
        return (n >= this.min && n <= this.max) !== this.not;
    }
}

// Normalized stack trace matching (abort-on-stack-trace & friends).
export function matchesStackTraceFn(needleDetails, logLevel = '') {
    const safe = safeSelf();
    const exceptionToken = getExceptionTokenFn();
    const error = new safe.Error(exceptionToken);
    const docURL = new URL(self.location.href);
    docURL.hash = '';
    const reLine = /(.*?@)?(\S+)(:\d+):\d+\)?$/;
    const lines = [];
    for (let line of safe.String_split.call(error.stack, /[\n\r]+/)) {
        if (line.includes(exceptionToken)) { continue; }
        line = line.trim();
        const match = safe.RegExp_exec.call(reLine, line);
        if (match === null) { continue; }
        let url = match[2];
        if (url.startsWith('(')) { url = url.slice(1); }
        if (url === docURL.href) {
            url = 'inlineScript';
        } else if (url.startsWith('<anonymous>')) {
            url = 'injectedScript';
        }
        let fn = match[1] !== undefined
            ? match[1].slice(0, -1)
            : line.slice(0, match.index).trim();
        if (fn.startsWith('at')) { fn = fn.slice(2).trim(); }
        const rowcol = match[3];
        lines.push(' ' + `${fn} ${url}${rowcol}:1`.trim());
    }
    lines[0] = `stackDepth:${lines.length - 1}`;
    const stack = lines.join('\t');
    const r = needleDetails.matchAll !== true &&
        safe.testPattern(needleDetails, stack);
    if (logLevel === 'all' || (logLevel === 'match' && r) || (logLevel === 'nomatch' && !r)) {
        safe.uboLog(stack.replace(/\t/g, '\n'));
    }
    return r;
}

// json-prune path lookup. With `prune`, removes the found property.
export function objectFindOwnerFn(root, path, prune = false) {
    const safe = safeSelf();
    let owner = root;
    let chain = path;
    for (;;) {
        if (typeof owner !== 'object' || owner === null) { return false; }
        const pos = chain.indexOf('.');
        if (pos === -1) {
            if (prune === false) {
                return safe.Object_hasOwn(owner, chain);
            }
            let modified = false;
            if (chain === '*') {
                for (const key in owner) {
                    if (safe.Object_hasOwn(owner, key) === false) { continue; }
                    delete owner[key];
                    modified = true;
                }
            } else if (safe.Object_hasOwn(owner, chain)) {
                delete owner[chain];
                modified = true;
            }
            return modified;
        }
        const prop = chain.slice(0, pos);
        const next = chain.slice(pos + 1);
        let found = false;
        if (prop === '[-]' && Array.isArray(owner)) {
            let i = owner.length;
            while (i--) {
                if (objectFindOwnerFn(owner[i], next) === false) { continue; }
                owner.splice(i, 1);
                found = true;
            }
            return found;
        }
        if (prop === '{-}' && owner instanceof Object) {
            for (const key of Object.keys(owner)) {
                if (objectFindOwnerFn(owner[key], next) === false) { continue; }
                delete owner[key];
                found = true;
            }
            return found;
        }
        if (
            (prop === '[]' && Array.isArray(owner)) ||
            (prop === '{}' && owner instanceof Object) ||
            (prop === '*' && owner instanceof Object)
        ) {
            for (const key of Object.keys(owner)) {
                if (objectFindOwnerFn(owner[key], next, prune) === false) { continue; }
                found = true;
            }
            return found;
        }
        if (safe.Object_hasOwn(owner, prop) === false) { return false; }
        owner = owner[prop];
        chain = next;
    }
}

// Returns the (modified) object when pruning occurred, undefined otherwise.
export function objectPruneFn(obj, rawPrunePaths, rawNeedlePaths, stackNeedleDetails = { matchAll: true }, extraArgs = {}) {
    if (typeof rawPrunePaths !== 'string') { return; }
    const safe = safeSelf();
    const prunePaths = rawPrunePaths !== ''
        ? safe.String_split.call(rawPrunePaths, / +/)
        : [];
    const needlePaths = prunePaths.length !== 0 && rawNeedlePaths !== ''
        ? safe.String_split.call(rawNeedlePaths, / +/)
        : [];
    if (stackNeedleDetails.matchAll !== true) {
        if (matchesStackTraceFn(stackNeedleDetails, extraArgs.logstack) === false) {
            return;
        }
    }
    if (prunePaths.length === 0) { return; }
    for (const needlePath of needlePaths) {
        if (objectFindOwnerFn(obj, needlePath) === false) { return; }
    }
    let outcome = 'nomatch';
    for (const path of prunePaths) {
        if (objectFindOwnerFn(obj, path, true)) {
            outcome = 'match';
        }
    }
    if (outcome === 'match') { return obj; }
}

export function parsePropertiesToMatchFn(propsToMatch, implicit = '') {
    const safe = safeSelf();
    const needles = new Map();
    if (propsToMatch === undefined || propsToMatch === '') { return needles; }
    const options = { canNegate: true };
    for (const needle of safe.String_split.call(propsToMatch, /\s+/)) {
        if (needle === '') { continue; }
        const pos = needle.indexOf(':');
        let prop = pos === -1 ? needle : needle.slice(0, pos);
        let pattern = pos === -1 ? undefined : needle.slice(pos + 1);
        if (prop === '') { continue; }
        if (pattern !== undefined && /[^$\w -]/.test(prop)) {
            prop = `${prop}:${pattern}`;
            pattern = undefined;
        }
        if (pattern !== undefined) {
            needles.set(prop, safe.initPattern(pattern, options));
        } else if (implicit !== '') {
            needles.set(implicit, safe.initPattern(prop, options));
        }
    }
    return needles;
}

export function matchObjectPropertiesFn(propNeedles, ...objs) {
    const safe = safeSelf();
    const matched = [];
    for (const obj of objs) {
        if (obj instanceof Object === false) { continue; }
        for (const [prop, details] of propNeedles) {
            let value = obj[prop];
            if (value === undefined) { continue; }
            if (typeof value !== 'string') {
                try { value = safe.JSON_stringify(value); } catch { }
                if (typeof value !== 'string') { continue; }
            }
            if (safe.testPattern(details, value) === false) { return; }
            matched.push(`${prop}: ${value}`);
        }
    }
    return matched;
}

// Build a fetch() "details" object from fetch arguments, for matching.
export function fetchArgsToObjectsFn(args) {
    const safe = safeSelf();
    const objs = [args[0] instanceof Object ? args[0] : { url: args[0] }];
    if (objs[0] instanceof Request) {
        try {
            objs[0] = safe.Request_clone.call(objs[0]);
        } catch {
        }
    }
    if (args[1] instanceof Object) {
        objs.push(args[1]);
    }
    return objs;
}

// Responses generated by prevent-fetch / prevent-xhr.
export function generateContentFn(trusted, directive) {
    const safe = safeSelf();
    const randomize = len => {
        const chunks = [];
        let textSize = 0;
        do {
            const s = safe.Math_random().toString(36).slice(2);
            chunks.push(s);
            textSize += s.length;
        } while (textSize < len);
        return chunks.join(' ').slice(0, len);
    };
    if (directive === 'true') {
        return randomize(10);
    }
    if (directive === 'emptyObj') {
        return '{}';
    }
    if (directive === 'emptyArr') {
        return '[]';
    }
    if (directive === 'emptyStr') {
        return '';
    }
    if (directive.startsWith('length:')) {
        const match = /^length:(\d+)(?:-(\d+))?$/.exec(directive);
        if (match === null) { return ''; }
        const min = parseInt(match[1], 10);
        const extent = safe.Math_max(parseInt(match[2], 10) || 0, min) - min;
        const len = safe.Math_min(min + extent * safe.Math_random(), 500000);
        return randomize(len | 0);
    }
    if (directive.startsWith('war:')) {
        const name = directive.slice(4);
        const war = scriptletGlobals.war || {};
        const text = war[name] ?? war[name.replace(/\.js$/, '')] ?? war[`${name}.js`];
        return typeof text === 'string' ? text : '';
    }
    if (trusted) {
        return directive;
    }
    return '';
}

export function getSafeCookieValuesFn() {
    return [
        'accept', 'reject',
        'accepted', 'rejected', 'notaccepted',
        'allow', 'disallow', 'deny',
        'allowed', 'denied',
        'approved', 'disapproved',
        'checked', 'unchecked',
        'dismiss', 'dismissed',
        'enable', 'disable',
        'enabled', 'disabled',
        'essential', 'nonessential',
        'forbidden', 'forever',
        'hide', 'hidden',
        'necessary', 'required',
        'ok',
        'on', 'off',
        'true', 't', 'false', 'f',
        'yes', 'y', 'no', 'n',
        'all', 'none', 'functional',
        'granted', 'done',
        'decline', 'declined',
        'closed', 'next', 'mandatory',
        'disagree', 'agree',
    ];
}

export function getAllCookiesFn() {
    const safe = safeSelf();
    return safe.String_split.call(document.cookie, /\s*;\s*/).map(s => {
        const pos = s.indexOf('=');
        if (pos === 0) { return; }
        if (pos === -1) { return `${s.trim()}=`; }
        const key = s.slice(0, pos).trim();
        const value = s.slice(pos + 1).trim();
        return { key, value };
    }).filter(s => s !== undefined);
}

export function getCookieFn(name = '') {
    const safe = safeSelf();
    for (const s of safe.String_split.call(document.cookie, /\s*;\s*/)) {
        const pos = s.indexOf('=');
        if (pos === -1) { continue; }
        if (s.slice(0, pos) !== name) { continue; }
        return s.slice(pos + 1).trim();
    }
}

export function setCookieFn(trusted = false, name = '', value = '', expires = '', path = '', options = {}) {
    // https://datatracker.ietf.org/doc/html/rfc2616#section-2.2
    if (trusted === false && /[^!#$%&'*+\-.0-9A-Z[\]^_`a-z|~]/.test(name)) {
        name = encodeURIComponent(name);
    }
    if (/[^ -:<-[\]-~]/.test(value)) {
        value = encodeURIComponent(value);
    }
    const cookieBefore = getCookieFn(name);
    if (cookieBefore !== undefined && options.dontOverwrite) { return; }
    if (cookieBefore === value && options.reload) { return; }
    const cookieParts = [name, '=', value];
    if (expires !== '') {
        cookieParts.push('; expires=', expires);
    }
    if (path === '') { path = '/'; } else if (path === 'none') { path = ''; }
    if (path !== '' && path !== '/') { return; }
    if (path === '/') {
        cookieParts.push('; path=/');
    }
    if (trusted) {
        if (options.domain) {
            let domain = options.domain;
            if (/^\/.+\//.test(domain)) {
                const baseURL = new URL(document.baseURI);
                const reDomain = new RegExp(domain.slice(1, -1));
                const match = reDomain.exec(baseURL.hostname);
                domain = match ? match[0] : undefined;
            }
            if (domain) {
                cookieParts.push(`; domain=${domain}`);
            }
        }
        cookieParts.push('; Secure');
    } else if (/^__(Host|Secure)-/.test(name)) {
        cookieParts.push('; Secure');
    }
    try {
        document.cookie = cookieParts.join('');
    } catch {
    }
    const done = getCookieFn(name) === value;
    if (done && options.reload) {
        window.location.reload();
    }
    return done;
}

export function setLocalStorageItemFn(which = 'local', trusted = false, key = '', value = '') {
    if (key === '') { return; }
    if (value === 'emptyArr') {
        value = '[]';
    } else if (value === 'emptyObj') {
        value = '{}';
    }
    const trustedValues = [
        '',
        'undefined', 'null',
        '{}', '[]', '""',
        '$remove$',
        ...getSafeCookieValuesFn(),
    ];
    if (trusted) {
        if (value.includes('$now$')) {
            value = value.replaceAll('$now$', Date.now());
        }
        if (value.includes('$currentDate$')) {
            value = value.replaceAll('$currentDate$', `${Date()}`);
        }
        if (value.includes('$currentISODate$')) {
            value = value.replaceAll('$currentISODate$', (new Date()).toISOString());
        }
    } else {
        const normalized = value.toLowerCase();
        const match = /^("?)(.+)\1$/.exec(normalized);
        const unquoted = (match && match[2]) || normalized;
        if (trustedValues.includes(unquoted) === false) {
            if (/^-?\d+$/.test(unquoted) === false) { return; }
            const n = parseInt(unquoted, 10) || 0;
            if (n < -32767 || n > 32767) { return; }
        }
    }
    try {
        const storage = self[`${which}Storage`];
        if (value === '$remove$') {
            const safe = safeSelf();
            const pattern = safe.patternToRegex(key, undefined, true);
            const toRemove = [];
            for (let i = 0, n = storage.length; i < n; i++) {
                const k = storage.key(i);
                if (pattern.test(k)) { toRemove.push(k); }
            }
            for (const k of toRemove) {
                storage.removeItem(k);
            }
        } else {
            storage.setItem(key, `${value}`);
        }
    } catch {
    }
}

// set-constant core: trap a property chain so that it always reads as the
// specified value.
export function setConstantFn(trusted = false, chain = '', rawValue = '') {
    if (chain === '') { return; }
    const safe = safeSelf();
    const logPrefix = safe.makeLogPrefix('set-constant', chain, rawValue);
    const extraArgs = safe.getExtraArgs(Array.from(arguments), 3);
    function setConstant(chain, rawValue) {
        const trappedProp = (() => {
            const pos = chain.lastIndexOf('.');
            if (pos === -1) { return chain; }
            return chain.slice(pos + 1);
        })();
        const cloakFunc = fn => {
            safe.Object_defineProperty(fn, 'name', { value: trappedProp });
            return new Proxy(fn, {
                defineProperty(target, prop) {
                    if (prop !== 'toString') {
                        return Reflect.defineProperty(...arguments);
                    }
                    return true;
                },
                deleteProperty(target, prop) {
                    if (prop !== 'toString') {
                        return Reflect.deleteProperty(...arguments);
                    }
                    return true;
                },
                get(target, prop) {
                    if (prop === 'toString') {
                        return function() {
                            return `function ${trappedProp}() { [native code] }`;
                        }.bind(null);
                    }
                    return Reflect.get(...arguments);
                },
            });
        };
        if (trappedProp === '') { return; }
        const thisScript = document.currentScript;
        let normalValue = validateConstantFn(trusted, rawValue, extraArgs);
        if (rawValue === 'noopFunc' || rawValue === 'trueFunc' || rawValue === 'falseFunc') {
            normalValue = cloakFunc(normalValue);
        }
        let aborted = false;
        const mustAbort = function(v) {
            if (trusted) { return false; }
            if (aborted) { return true; }
            aborted =
                (v !== undefined && v !== null) &&
                (normalValue !== undefined && normalValue !== null) &&
                (typeof v !== typeof normalValue);
            if (aborted) {
                safe.uboLog(logPrefix, `Aborted because value set to ${v}`);
            }
            return aborted;
        };
        // Support multiple trappers for the same property.
        const trapProp = function(owner, prop, configurable, handler) {
            if (handler.init(configurable ? owner[prop] : normalValue) === false) { return; }
            const odesc = safe.Object_getOwnPropertyDescriptor(owner, prop);
            let prevGetter, prevSetter;
            if (odesc instanceof safe.Object) {
                owner[prop] = normalValue;
                if (odesc.get instanceof Function) {
                    prevGetter = odesc.get;
                }
                if (odesc.set instanceof Function) {
                    prevSetter = odesc.set;
                }
            }
            try {
                safe.Object_defineProperty(owner, prop, {
                    configurable,
                    get() {
                        if (prevGetter !== undefined) {
                            prevGetter();
                        }
                        return handler.getter();
                    },
                    set(a) {
                        if (prevSetter !== undefined) {
                            prevSetter(a);
                        }
                        handler.setter(a);
                    },
                });
                safe.uboLog(logPrefix, 'Trap installed');
            } catch (ex) {
                safe.uboErr(logPrefix, ex);
            }
        };
        const trapChain = function(owner, chain) {
            const pos = chain.indexOf('.');
            if (pos === -1) {
                trapProp(owner, chain, false, {
                    v: undefined,
                    init: function(v) {
                        if (mustAbort(v)) { return false; }
                        this.v = v;
                        return true;
                    },
                    getter: function() {
                        if (document.currentScript === thisScript) {
                            return this.v;
                        }
                        safe.uboLog(logPrefix, 'Property read');
                        return normalValue;
                    },
                    setter: function(a) {
                        if (mustAbort(a) === false) { return; }
                        normalValue = a;
                    },
                });
                return;
            }
            const prop = chain.slice(0, pos);
            const v = owner[prop];
            chain = chain.slice(pos + 1);
            if (v instanceof safe.Object || (typeof v === 'object' && v !== null)) {
                trapChain(v, chain);
                return;
            }
            trapProp(owner, prop, true, {
                v: undefined,
                init: function(v) {
                    this.v = v;
                    return true;
                },
                getter: function() {
                    return this.v;
                },
                setter: function(a) {
                    this.v = a;
                    if (a instanceof safe.Object) {
                        trapChain(a, chain);
                    }
                },
            });
        };
        trapChain(window, chain);
    }
    runAt(() => {
        setConstant(chain, rawValue);
    }, extraArgs.runAt);
}

// Trap a property chain: `onSet(value)` is called whenever the final
// property is assigned (used by edit-object-on-setter).
export function trapPropertySetterFn(chain, onSet) {
    const safe = safeSelf();
    const trap = (owner, chain) => {
        const pos = chain.indexOf('.');
        if (pos === -1) {
            let value = owner[chain];
            if (value !== undefined) { value = onSet(value) ?? value; }
            try {
                safe.Object_defineProperty(owner, chain, {
                    configurable: true,
                    get() { return value; },
                    set(a) { value = onSet(a) ?? a; },
                });
            } catch {
            }
            return;
        }
        const prop = chain.slice(0, pos);
        const rest = chain.slice(pos + 1);
        const v = owner[prop];
        if (v instanceof Object) {
            trap(v, rest);
            return;
        }
        let current = v;
        try {
            safe.Object_defineProperty(owner, prop, {
                configurable: true,
                get() { return current; },
                set(a) {
                    current = a;
                    if (a instanceof Object) { trap(a, rest); }
                },
            });
        } catch {
        }
    };
    trap(window, chain);
}

// abort-current-script core
export function abortCurrentScriptFn(target = '', needle = '', context = '') {
    if (typeof target !== 'string') { return; }
    if (target === '') { return; }
    const safe = safeSelf();
    const logPrefix = safe.makeLogPrefix('abort-current-script', target, needle, context);
    const reNeedle = safe.patternToRegex(needle);
    const reContext = safe.patternToRegex(context);
    const extraArgs = safe.getExtraArgs(Array.from(arguments), 3);
    const thisScript = document.currentScript;
    const chain = safe.String_split.call(target, '.');
    let owner = window;
    let prop;
    for (;;) {
        prop = chain.shift();
        if (chain.length === 0) { break; }
        if (prop in owner === false) { break; }
        owner = owner[prop];
        if (owner instanceof Object === false) { return; }
    }
    let value;
    let desc = Object.getOwnPropertyDescriptor(owner, prop);
    if (desc instanceof Object === false || desc.get instanceof Function === false) {
        value = owner[prop];
        desc = undefined;
    }
    const debug = shouldDebugFn(extraArgs);
    const exceptionToken = getExceptionTokenFn();
    const scriptTexts = new WeakMap();
    const getScriptText = elem => {
        let text = elem.textContent;
        if (text.trim() !== '') { return text; }
        if (scriptTexts.has(elem)) { return scriptTexts.get(elem); }
        const [, mime, content] =
            /^data:([^,]*),(.+)$/.exec(elem.src.trim()) ||
            ['', '', ''];
        try {
            switch (true) {
            case mime.endsWith(';base64'):
                text = self.atob(content);
                break;
            default:
                text = self.decodeURIComponent(content);
                break;
            }
        } catch {
        }
        scriptTexts.set(elem, text);
        return text;
    };
    const validate = () => {
        const e = document.currentScript;
        if (e instanceof HTMLScriptElement === false) { return; }
        if (e === thisScript) { return; }
        if (context !== '' && reContext.test(e.src) === false) {
            return;
        }
        const scriptText = getScriptText(e);
        if (reNeedle.test(scriptText) === false) {
            return;
        }
        if (debug) { debugger; } // eslint-disable-line no-debugger
        safe.uboLog(logPrefix, 'Aborted');
        throw new ReferenceError(exceptionToken);
    };
    try {
        // Configurable, so that several abort-current-script traps can be
        // chained on the same property (each wraps the previous one).
        Object.defineProperty(owner, prop, {
            configurable: true,
            get: function() {
                validate();
                return desc instanceof Object
                    ? desc.get.call(owner)
                    : value;
            },
            set: function(a) {
                validate();
                if (desc instanceof Object) {
                    desc.set.call(owner, a);
                } else {
                    value = a;
                }
            },
        });
    } catch (ex) {
        safe.uboErr(logPrefix, `Error: ${ex}`);
    }
}

// replace-node-text core (also used by remove-node-text)
export function replaceNodeTextFn(nodeName = '', pattern = '', replacement = '') {
    const safe = safeSelf();
    const logPrefix = safe.makeLogPrefix('replace-node-text.fn', ...Array.from(arguments));
    const reNodeName = safe.patternToRegex(nodeName, 'i', true);
    const rePattern = safe.patternToRegex(pattern, 'gms');
    const extraArgs = safe.getExtraArgs(Array.from(arguments), 3);
    const reIncludes = extraArgs.includes || extraArgs.condition
        ? safe.patternToRegex(extraArgs.includes || extraArgs.condition, 'ms')
        : null;
    const reExcludes = extraArgs.excludes
        ? safe.patternToRegex(extraArgs.excludes, 'ms')
        : null;
    const stop = (takeRecord = true) => {
        if (takeRecord) {
            handleMutations(observer.takeRecords());
        }
        observer.disconnect();
        if (safe.logLevel > 1) {
            safe.uboLog(logPrefix, 'Quitting');
        }
    };
    const textContentFactory = (() => {
        const out = { createScript: s => s };
        const { trustedTypes: tt } = self;
        if (tt instanceof Object) {
            if (typeof tt.getPropertyType === 'function') {
                if (tt.getPropertyType('script', 'textContent') === 'TrustedScript') {
                    try {
                        return tt.createPolicy(getRandomTokenFn(), out);
                    } catch {
                    }
                }
            }
        }
        return out;
    })();
    let sedCount = extraArgs.sedCount || 0;
    const handleNode = node => {
        const before = node.textContent;
        if (reIncludes) {
            reIncludes.lastIndex = 0;
            if (safe.RegExp_test.call(reIncludes, before) === false) { return true; }
        }
        if (reExcludes) {
            reExcludes.lastIndex = 0;
            if (safe.RegExp_test.call(reExcludes, before)) { return true; }
        }
        rePattern.lastIndex = 0;
        if (safe.RegExp_test.call(rePattern, before) === false) { return true; }
        rePattern.lastIndex = 0;
        const after = pattern !== ''
            ? before.replace(rePattern, replacement)
            : replacement;
        node.textContent = node.nodeName === 'SCRIPT'
            ? textContentFactory.createScript(after)
            : after;
        safe.uboLog(logPrefix, `Text after:\n${after.trim()}`);
        return sedCount === 0 || (sedCount -= 1) !== 0;
    };
    const handleMutations = mutations => {
        for (const mutation of mutations) {
            for (const node of mutation.addedNodes) {
                if (reNodeName.test(node.nodeName) === false) { continue; }
                if (handleNode(node)) { continue; }
                stop(false);
                return;
            }
        }
    };
    const observer = new MutationObserver(handleMutations);
    observer.observe(document, { childList: true, subtree: true });
    if (document.documentElement) {
        const treeWalker = document.createTreeWalker(
            document.documentElement,
            NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT
        );
        for (;;) {
            const node = treeWalker.nextNode();
            if (node === null) { break; }
            if (reNodeName.test(node.nodeName) === false) { continue; }
            if (node === document.currentScript) { continue; }
            if (handleNode(node)) { continue; }
            stop();
            break;
        }
    }
    if (extraArgs.stay) { return; }
    runAt(() => {
        const quitAfter = extraArgs.quitAfter || 0;
        if (quitAfter !== 0) {
            setTimeout(() => { stop(); }, quitAfter);
        } else {
            stop();
        }
    }, 'interactive');
}

// Regex replacement directive: `/pattern/replacement/flags`
export function parseReplaceFn(s) {
    if (s.charCodeAt(0) !== 0x2F /* / */) { return; }
    const parts = [];
    let cur = '';
    let i = 1;
    for (; i < s.length; i++) {
        const c = s[i];
        if (c === '\\' && s[i + 1] === '/') { cur += '/'; i += 1; continue; }
        if (c === '\\' && i + 1 < s.length) { cur += c + s[i + 1]; i += 1; continue; }
        if (c === '/') {
            parts.push(cur);
            cur = '';
            if (parts.length === 2) { i += 1; break; }
            continue;
        }
        cur += c;
    }
    if (parts.length !== 2) { return; }
    const [pattern, replacement] = parts;
    if (pattern === '') { return; }
    const flags = s.slice(i);
    try {
        return { re: new RegExp(pattern, flags), replacement };
    } catch {
    }
}
