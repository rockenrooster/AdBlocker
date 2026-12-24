// Derived from uBlock Origin (https://github.com/gorhill/uBlock),
// Copyright (C) 2014-present Raymond Hill; modified for AdBlocker, 2026.
// SPDX-License-Identifier: GPL-3.0-or-later
// Scriptlets (part A). See scriptlets/lib/core.js for the constraints.

export function abortCurrentScript(...args) {
    runAt(() => {
        abortCurrentScriptFn(...args);
    }, 'loading');
}

export function abortOnPropertyRead(chain = '') {
    if (typeof chain !== 'string') { return; }
    if (chain === '') { return; }
    const safe = safeSelf();
    const logPrefix = safe.makeLogPrefix('abort-on-property-read', chain);
    const exceptionToken = getExceptionTokenFn();
    const abort = function() {
        safe.uboLog(logPrefix, 'Aborted');
        throw new ReferenceError(exceptionToken);
    };
    const makeProxy = function(owner, chain) {
        const pos = chain.indexOf('.');
        if (pos === -1) {
            const desc = Object.getOwnPropertyDescriptor(owner, chain);
            if (!desc || desc.get !== abort) {
                try {
                    Object.defineProperty(owner, chain, {
                        get: abort,
                        set: function() {},
                    });
                } catch {
                }
            }
            return;
        }
        const prop = chain.slice(0, pos);
        let v = owner[prop];
        chain = chain.slice(pos + 1);
        if (v) {
            makeProxy(v, chain);
            return;
        }
        const desc = Object.getOwnPropertyDescriptor(owner, prop);
        if (desc && desc.set !== undefined) { return; }
        try {
            Object.defineProperty(owner, prop, {
                get: function() { return v; },
                set: function(a) {
                    v = a;
                    if (a instanceof Object) {
                        makeProxy(a, chain);
                    }
                },
            });
        } catch {
        }
    };
    makeProxy(window, chain);
}

export function abortOnPropertyWrite(prop = '') {
    if (typeof prop !== 'string') { return; }
    if (prop === '') { return; }
    const safe = safeSelf();
    const logPrefix = safe.makeLogPrefix('abort-on-property-write', prop);
    const exceptionToken = getExceptionTokenFn();
    let owner = window;
    for (;;) {
        const pos = prop.indexOf('.');
        if (pos === -1) { break; }
        owner = owner[prop.slice(0, pos)];
        if (owner instanceof Object === false) { return; }
        prop = prop.slice(pos + 1);
    }
    delete owner[prop];
    try {
        Object.defineProperty(owner, prop, {
            set: function() {
                safe.uboLog(logPrefix, 'Aborted');
                throw new ReferenceError(exceptionToken);
            },
        });
    } catch {
    }
}

export function abortOnStackTrace(chain = '', needle = '') {
    if (typeof chain !== 'string') { return; }
    const safe = safeSelf();
    const needleDetails = safe.initPattern(needle, { canNegate: true });
    const makeProxy = function(owner, chain) {
        const pos = chain.indexOf('.');
        if (pos === -1) {
            let v = owner[chain];
            try {
                Object.defineProperty(owner, chain, {
                    configurable: true,
                    get: function() {
                        const log = safe.logLevel > 1 ? 'all' : 'match';
                        if (matchesStackTraceFn(needleDetails, log)) {
                            throw new ReferenceError(getExceptionTokenFn());
                        }
                        return v;
                    },
                    set: function(a) {
                        const log = safe.logLevel > 1 ? 'all' : 'match';
                        if (matchesStackTraceFn(needleDetails, log)) {
                            throw new ReferenceError(getExceptionTokenFn());
                        }
                        v = a;
                    },
                });
            } catch {
            }
            return;
        }
        const prop = chain.slice(0, pos);
        let v = owner[prop];
        chain = chain.slice(pos + 1);
        if (v) {
            makeProxy(v, chain);
            return;
        }
        const desc = Object.getOwnPropertyDescriptor(owner, prop);
        if (desc && desc.set !== undefined) { return; }
        try {
            Object.defineProperty(owner, prop, {
                get: function() { return v; },
                set: function(a) {
                    v = a;
                    if (a instanceof Object) {
                        makeProxy(a, chain);
                    }
                },
            });
        } catch {
        }
    };
    makeProxy(window, chain);
}

export function addEventListenerDefuser(type = '', pattern = '') {
    const safe = safeSelf();
    const extraArgs = safe.getExtraArgs(Array.from(arguments), 2);
    const logPrefix = safe.makeLogPrefix('prevent-addEventListener', type, pattern);
    const reType = safe.patternToRegex(type, undefined, true);
    const rePattern = safe.patternToRegex(pattern);
    const targetSelector = extraArgs.elements || undefined;
    const elementMatches = elem => {
        if (targetSelector === 'window') { return elem === window; }
        if (targetSelector === 'document') { return elem === document; }
        try {
            if (elem && elem.matches && elem.matches(targetSelector)) { return true; }
            const elems = Array.from(document.querySelectorAll(targetSelector));
            return elems.includes(elem);
        } catch {
            return false;
        }
    };
    const shouldPrevent = (thisArg, type, handler) => {
        const matchesType = safe.RegExp_test.call(reType, type);
        const matchesHandler = safe.RegExp_test.call(rePattern, handler);
        const matchesBoth = matchesType && matchesHandler;
        if (matchesBoth && targetSelector !== undefined) {
            if (elementMatches(thisArg) === false) { return false; }
        }
        return matchesBoth;
    };
    const proxyFn = function(context) {
        const { callArgs, thisArg } = context;
        let t, h;
        try {
            t = String(callArgs[0]);
            if (typeof callArgs[1] === 'function') {
                h = String(safe.Function_toString(callArgs[1]));
            } else if (typeof callArgs[1] === 'object' && callArgs[1] !== null) {
                if (typeof callArgs[1].handleEvent === 'function') {
                    h = String(safe.Function_toString(callArgs[1].handleEvent));
                }
            } else {
                h = String(callArgs[1]);
            }
        } catch {
        }
        if (type === '' && pattern === '') {
            safe.uboLog(logPrefix, `Called: ${t}\n${h}`);
        } else if (shouldPrevent(thisArg, t, h)) {
            return safe.uboLog(logPrefix, `Prevented: ${t}\n${h}`);
        }
        return context.reflect();
    };
    runAt(() => {
        proxyApplyFn('EventTarget.prototype.addEventListener', proxyFn);
        proxyApplyFn('document.addEventListener', proxyFn);
    }, extraArgs.runAt);
}

export function adjustTimerFn(which, needleArg = '', delayArg = '', boostArg = '') {
    if (typeof needleArg !== 'string') { return; }
    const safe = safeSelf();
    const reNeedle = safe.patternToRegex(needleArg);
    let delay = delayArg !== '*' ? parseInt(delayArg, 10) : -1;
    if (isNaN(delay) || isFinite(delay) === false) { delay = 1000; }
    let boost = parseFloat(boostArg);
    boost = isNaN(boost) === false && isFinite(boost)
        ? Math.min(Math.max(boost, 0.001), 50)
        : 0.05;
    proxyApplyFn(which, function(context) {
        const { callArgs } = context;
        const [a, b] = callArgs;
        if ((delay === -1 || b === delay) && reNeedle.test(safe.String(a))) {
            callArgs[1] = b * boost;
        }
        return context.reflect();
    });
}

export function adjustSetInterval(...args) {
    adjustTimerFn('setInterval', ...args);
}

export function adjustSetTimeout(...args) {
    adjustTimerFn('setTimeout', ...args);
}

export function alertBuster() {
    proxyApplyFn('alert', function(context) {
        console.info(...context.callArgs);
    });
}

export function callNothrow(chain = '') {
    if (typeof chain !== 'string') { return; }
    if (chain === '') { return; }
    const parts = chain.split('.');
    let owner = window, prop;
    for (;;) {
        prop = parts.shift();
        if (parts.length === 0) { break; }
        owner = owner[prop];
        if (owner instanceof Object === false) { return; }
    }
    if (prop === '' || prop === undefined) { return; }
    const fn = owner[prop];
    if (typeof fn !== 'function') { return; }
    owner[prop] = new Proxy(fn, {
        apply: function(...args) {
            let r;
            try {
                r = Reflect.apply(...args);
            } catch {
            }
            return r;
        },
    });
}

export function closeWindow(arg1 = '') {
    if (typeof arg1 !== 'string') { return; }
    const safe = safeSelf();
    let subject = '';
    if (/^\/.*\/$/.test(arg1)) {
        subject = window.location.href;
    } else if (arg1 !== '') {
        subject = `${window.location.pathname}${window.location.search}`;
    }
    try {
        const re = safe.patternToRegex(arg1);
        if (re.test(subject)) {
            window.close();
        }
    } catch {
    }
}

export function disableNewtabLinks() {
    document.addEventListener('click', ev => {
        let target = ev.target;
        while (target !== null) {
            if (target.localName === 'a' && target.hasAttribute('target')) {
                ev.stopPropagation();
                ev.preventDefault();
                break;
            }
            target = target.parentNode;
        }
    }, { capture: true });
}

export function evaldataPrune(rawPrunePaths = '', rawNeedlePaths = '') {
    proxyApplyFn('eval', function(context) {
        const before = context.reflect();
        if (typeof before !== 'object') { return before; }
        if (before === null) { return null; }
        const after = objectPruneFn(before, rawPrunePaths, rawNeedlePaths);
        return after || before;
    });
}

export function hrefSanitizer(selector = '', source = '') {
    if (typeof selector !== 'string') { return; }
    if (selector === '') { return; }
    const safe = safeSelf();
    const logPrefix = safe.makeLogPrefix('href-sanitizer', selector, source);
    if (source === '') { source = 'text'; }
    const sanitizeCopycats = (href, text) => {
        let elems = [];
        try {
            elems = document.querySelectorAll(`a[href="${href}"`);
        } catch {
        }
        for (const elem of elems) {
            elem.setAttribute('href', text);
        }
        return elems.length;
    };
    const validateURL = text => {
        if (typeof text !== 'string') { return ''; }
        if (text === '') { return ''; }
        if (/[\x00-\x20\x7f]/.test(text)) { return ''; }
        try {
            const url = new URL(text, document.location);
            return url.href;
        } catch {
        }
        return '';
    };
    const extractURL = (elem, source) => {
        if (/^\[.*\]$/.test(source)) {
            return elem.getAttribute(source.slice(1, -1).trim()) || '';
        }
        if (source === 'text') {
            return elem.textContent
                .replace(/^[^\x21-\x7e]+/, '')
                .replace(/[^\x21-\x7e]+$/, '');
        }
        const steps = source.replace(/(\S)\?/g, '$1 ?').split(/\s+/);
        const url = urlSkipFn(elem.href, false, steps);
        if (url === undefined) { return; }
        return url.replace(/ /g, '%20');
    };
    const sanitize = () => {
        let elems;
        try {
            elems = document.querySelectorAll(selector);
        } catch {
            return false;
        }
        for (const elem of elems) {
            if (elem.localName !== 'a') { continue; }
            if (elem.hasAttribute('href') === false) { continue; }
            const href = elem.getAttribute('href');
            const text = extractURL(elem, source);
            const hrefAfter = validateURL(text);
            if (hrefAfter === '') { continue; }
            if (hrefAfter === href) { continue; }
            elem.setAttribute('href', hrefAfter);
            const count = sanitizeCopycats(href, hrefAfter);
            safe.uboLog(logPrefix, `Sanitized ${count + 1} links to\n${hrefAfter}`);
        }
        return true;
    };
    let observer, timer;
    const onDomChanged = mutations => {
        if (timer !== undefined) { return; }
        let shouldSanitize = false;
        for (const mutation of mutations) {
            if (mutation.addedNodes.length === 0) { continue; }
            for (const node of mutation.addedNodes) {
                if (node.nodeType !== 1) { continue; }
                shouldSanitize = true;
                break;
            }
            if (shouldSanitize) { break; }
        }
        if (shouldSanitize === false) { return; }
        timer = safe.onIdle(() => {
            timer = undefined;
            sanitize();
        });
    };
    const start = () => {
        if (sanitize() === false) { return; }
        observer = new MutationObserver(onDomChanged);
        observer.observe(document.body, {
            subtree: true,
            childList: true,
        });
    };
    runAt(() => { start(); }, 'interactive');
}

// URL transformation steps shared by href-sanitizer (urlskip syntax)
export function urlSkipFn(url, blocked, steps) {
    try {
        let redirectBlocked = false;
        let urlout = url;
        for (const step of steps) {
            const urlin = urlout;
            const c0 = step.charCodeAt(0);
            // Extract from hash
            if (c0 === 0x23 && step === '#') { // #
                const pos = urlin.indexOf('#');
                urlout = pos !== -1 ? urlin.slice(pos + 1) : '';
                continue;
            }
            // Extract from URL parameter name at position i
            if (c0 === 0x26) { // &
                const i = (parseInt(step.slice(1)) || 0) - 1;
                if (i < 0) { return; }
                const url = new URL(urlin);
                if (i >= url.searchParams.size) { return; }
                const params = Array.from(url.searchParams.keys());
                urlout = decodeURIComponent(params[i]);
                continue;
            }
            // Enforce https
            if (c0 === 0x2B && step === '+https') { // +
                const s = urlin.replace(/^https?:\/\//, '');
                if (/^[\w-]:\/\//.test(s)) { return; }
                urlout = `https://${s}`;
                continue;
            }
            // Decode
            if (c0 === 0x2D) { // -
                // Base64
                if (step === '-base64') {
                    urlout = self.atob(urlin);
                    continue;
                }
                // Safe Base64
                if (step === '-safebase64') {
                    if (urlSkipFn.safeBase64Replacer === undefined) {
                        urlSkipFn.safeBase64Map = { '-': '+', '_': '/' };
                        urlSkipFn.safeBase64Replacer = s => urlSkipFn.safeBase64Map[s];
                    }
                    urlout = urlin.replace(/[-_]/g, urlSkipFn.safeBase64Replacer);
                    urlout = self.atob(urlout);
                    continue;
                }
                // URI component
                if (step === '-uricomponent') {
                    urlout = decodeURIComponent(urlin);
                    continue;
                }
                // Enable skip of blocked requests
                if (step === '-blocked') {
                    redirectBlocked = true;
                    continue;
                }
            }
            // Regex extraction from first capture group
            if (c0 === 0x2F) { // /
                const re = new RegExp(step.slice(1, -1));
                const match = re.exec(urlin);
                if (match === null) { return; }
                if (match.length <= 1) { return; }
                urlout = match[1];
                continue;
            }
            // Extract from URL parameter
            if (c0 === 0x3F) { // ?
                urlout = (new URL(urlin)).searchParams.get(step.slice(1));
                if (urlout === null) { return; }
                if (urlout.includes(' ')) {
                    urlout = urlout.replace(/ /g, '%20');
                }
                continue;
            }
            // Unknown directive
            return;
        }
        const urlfinal = new URL(urlout);
        if (urlfinal.protocol !== 'https:') {
            if (urlfinal.protocol !== 'http:') { return; }
        }
        if (blocked && redirectBlocked !== true) { return; }
        return urlout;
    } catch {
    }
}

export function jsonPrune(rawPrunePaths = '', rawNeedlePaths = '', stackNeedle = '') {
    const safe = safeSelf();
    const logPrefix = safe.makeLogPrefix('json-prune', rawPrunePaths, rawNeedlePaths, stackNeedle);
    const stackNeedleDetails = safe.initPattern(stackNeedle, { canNegate: true });
    const extraArgs = safe.getExtraArgs(Array.from(arguments), 3);
    proxyApplyFn('JSON.parse', function(context) {
        const objBefore = context.reflect();
        if (rawPrunePaths === '') {
            safe.uboLog(logPrefix, safe.JSON_stringify(objBefore, null, 2));
        }
        const objAfter = objectPruneFn(objBefore, rawPrunePaths, rawNeedlePaths, stackNeedleDetails, extraArgs);
        if (objAfter === undefined) { return objBefore; }
        safe.uboLog(logPrefix, 'Pruned');
        return objAfter;
    });
    proxyApplyFn('Response.prototype.json', function(context) {
        const promise = context.reflect();
        return promise.then(objBefore => {
            const objAfter = objectPruneFn(objBefore, rawPrunePaths, rawNeedlePaths, stackNeedleDetails, extraArgs);
            if (objAfter === undefined) { return objBefore; }
            safe.uboLog(logPrefix, 'Pruned');
            return objAfter;
        });
    });
}

export function jsonPruneFetchResponse(rawPrunePaths = '', rawNeedlePaths = '') {
    const safe = safeSelf();
    const logPrefix = safe.makeLogPrefix('json-prune-fetch-response', rawPrunePaths, rawNeedlePaths);
    const extraArgs = safe.getExtraArgs(Array.from(arguments), 2);
    const propNeedles = parsePropertiesToMatchFn(extraArgs.propsToMatch, 'url');
    const stackNeedle = safe.initPattern(extraArgs.stackToMatch || '', { canNegate: true });
    const logall = rawPrunePaths === '';
    proxyApplyFn('fetch', function(context) {
        const args = context.callArgs;
        const fetchPromise = context.reflect();
        if (propNeedles.size !== 0) {
            const matched = matchObjectPropertiesFn(propNeedles, ...fetchArgsToObjectsFn(args));
            if (matched === undefined) { return fetchPromise; }
        }
        return fetchPromise.then(responseBefore => {
            const response = responseBefore.clone();
            return response.json().then(objBefore => {
                if (typeof objBefore !== 'object') { return responseBefore; }
                if (logall) {
                    safe.uboLog(logPrefix, safe.JSON_stringify(objBefore, null, 2));
                    return responseBefore;
                }
                const objAfter = objectPruneFn(objBefore, rawPrunePaths, rawNeedlePaths, stackNeedle, extraArgs);
                if (typeof objAfter !== 'object') { return responseBefore; }
                safe.uboLog(logPrefix, 'Pruned');
                return responseFromFn(responseBefore, safe.JSON_stringify(objAfter), 'application/json');
            }).catch(reason => {
                safe.uboErr(logPrefix, 'Error:', reason);
                return responseBefore;
            });
        }).catch(reason => {
            safe.uboErr(logPrefix, 'Error:', reason);
            return fetchPromise;
        });
    });
}

// Build a Response which looks like `responseBefore` but with a new body.
export function responseFromFn(responseBefore, text, contentType = '') {
    const headers = new Headers(responseBefore.headers);
    headers.delete('content-length');
    if (contentType !== '' && headers.has('content-type') === false) {
        headers.set('content-type', contentType);
    }
    const responseAfter = new Response(text, {
        status: responseBefore.status,
        statusText: responseBefore.statusText,
        headers,
    });
    Object.defineProperties(responseAfter, {
        ok: { value: responseBefore.ok },
        redirected: { value: responseBefore.redirected },
        type: { value: responseBefore.type },
        url: { value: responseBefore.url },
    });
    return responseAfter;
}

export function jsonPruneXhrResponse(rawPrunePaths = '', rawNeedlePaths = '') {
    const safe = safeSelf();
    const logPrefix = safe.makeLogPrefix('json-prune-xhr-response', rawPrunePaths, rawNeedlePaths);
    const xhrInstances = new WeakMap();
    const extraArgs = safe.getExtraArgs(Array.from(arguments), 2);
    const propNeedles = parsePropertiesToMatchFn(extraArgs.propsToMatch, 'url');
    const stackNeedle = safe.initPattern(extraArgs.stackToMatch || '', { canNegate: true });
    self.XMLHttpRequest = class extends self.XMLHttpRequest {
        open(method, url, ...args) {
            const xhrDetails = { method, url };
            let outcome = 'match';
            if (propNeedles.size !== 0) {
                if (matchObjectPropertiesFn(propNeedles, xhrDetails) === undefined) {
                    outcome = 'nomatch';
                }
            }
            if (outcome === 'match') {
                xhrInstances.set(this, xhrDetails);
            }
            return super.open(method, url, ...args);
        }
        get response() {
            const innerResponse = super.response;
            const xhrDetails = xhrInstances.get(this);
            if (xhrDetails === undefined) {
                return innerResponse;
            }
            const responseLength = typeof innerResponse === 'string'
                ? innerResponse.length
                : undefined;
            if (xhrDetails.lastResponseLength !== responseLength) {
                xhrDetails.response = undefined;
                xhrDetails.lastResponseLength = responseLength;
            }
            if (xhrDetails.response !== undefined) {
                return xhrDetails.response;
            }
            let objBefore;
            if (typeof innerResponse === 'object') {
                objBefore = innerResponse;
            } else if (typeof innerResponse === 'string') {
                try {
                    objBefore = safe.JSON_parse(innerResponse);
                } catch {
                }
            }
            if (typeof objBefore !== 'object' || this.readyState !== 4) {
                return innerResponse;
            }
            const objAfter = objectPruneFn(objBefore, rawPrunePaths, rawNeedlePaths, stackNeedle, extraArgs);
            let outerResponse;
            if (typeof objAfter === 'object') {
                outerResponse = typeof innerResponse === 'string'
                    ? safe.JSON_stringify(objAfter)
                    : objAfter;
                safe.uboLog(logPrefix, 'Pruned');
            } else {
                outerResponse = innerResponse;
            }
            return (xhrDetails.response = outerResponse);
        }
        get responseText() {
            const response = this.response;
            return typeof response !== 'string'
                ? super.responseText
                : response;
        }
    };
}

export function m3uPrune(m3uPattern = '', urlPattern = '') {
    if (typeof m3uPattern !== 'string') { return; }
    const safe = safeSelf();
    const logPrefix = safe.makeLogPrefix('m3u-prune', m3uPattern, urlPattern);
    const toLog = [];
    const regexFromArg = arg => {
        if (arg === '') { return /^/; }
        const match = /^\/(.+)\/([gms]*)$/.exec(arg);
        if (match !== null) {
            let flags = match[2] || '';
            if (flags.includes('m')) { flags += 's'; }
            return new RegExp(match[1], flags);
        }
        return new RegExp(arg.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*+/g, '.*?'));
    };
    const reM3u = regexFromArg(m3uPattern);
    const reUrl = regexFromArg(urlPattern);
    const pruneSpliceoutBlock = (lines, i) => {
        if (lines[i].startsWith('#EXT-X-CUE:TYPE="SpliceOut"') === false) { return false; }
        toLog.push(`\t${lines[i]}`);
        lines[i] = undefined; i += 1;
        if (lines[i].startsWith('#EXT-X-ASSET:CAID')) {
            toLog.push(`\t${lines[i]}`);
            lines[i] = undefined; i += 1;
        }
        if (lines[i].startsWith('#EXT-X-SCTE35:')) {
            toLog.push(`\t${lines[i]}`);
            lines[i] = undefined; i += 1;
        }
        if (lines[i].startsWith('#EXT-X-CUE-IN')) {
            toLog.push(`\t${lines[i]}`);
            lines[i] = undefined; i += 1;
        }
        if (lines[i].startsWith('#EXT-X-SCTE35:')) {
            toLog.push(`\t${lines[i]}`);
            lines[i] = undefined; i += 1;
        }
        return true;
    };
    const pruneInfBlock = (lines, i) => {
        if (lines[i].startsWith('#EXTINF') === false) { return false; }
        if (reM3u.test(lines[i + 1]) === false) { return false; }
        toLog.push('Discarding', `\t${lines[i]}, \t${lines[i + 1]}`);
        lines[i] = lines[i + 1] = undefined; i += 2;
        if (lines[i] && lines[i].startsWith('#EXT-X-DISCONTINUITY')) {
            lines[i] = undefined; i += 1;
        }
        return true;
    };
    const pruner = text => {
        if ((/^\s*#EXTM3U/.test(text)) === false) { return text; }
        if (m3uPattern === '') {
            safe.uboLog(` Content:\n${text}`);
            return text;
        }
        if (reM3u.multiline) {
            reM3u.lastIndex = 0;
            for (;;) {
                const match = reM3u.exec(text);
                if (match === null) { break; }
                let discard = match[0];
                let before = text.slice(0, match.index);
                if (
                    /^[\n\r]+/.test(discard) === false &&
                    /[\n\r]+$/.test(before) === false
                ) {
                    const startOfLine = /[^\n\r]+$/.exec(before);
                    if (startOfLine !== null) {
                        before = before.slice(0, startOfLine.index);
                        discard = startOfLine[0] + discard;
                    }
                }
                let after = text.slice(match.index + match[0].length);
                if (
                    /[\n\r]+$/.test(discard) === false &&
                    /^[\n\r]+/.test(after) === false
                ) {
                    const endOfLine = /^[^\n\r]+/.exec(after);
                    if (endOfLine !== null) {
                        after = after.slice(endOfLine.index);
                        discard += discard + endOfLine[0];
                    }
                }
                text = before.trim() + '\n' + after.trim();
                reM3u.lastIndex = before.length + 1;
                toLog.push('Discarding', ...safe.String_split.call(discard, /\n+/).map(s => `\t${s}`));
                if (reM3u.global === false) { break; }
            }
            return text;
        }
        const lines = safe.String_split.call(text, /\n\r|\n|\r/);
        for (let i = 0; i < lines.length; i++) {
            if (lines[i] === undefined) { continue; }
            if (pruneSpliceoutBlock(lines, i)) { continue; }
            if (pruneInfBlock(lines, i)) { continue; }
        }
        return lines.filter(l => l !== undefined).join('\n');
    };
    const urlFromArg = arg => {
        if (typeof arg === 'string') { return arg; }
        if (arg instanceof Request) { return arg.url; }
        return String(arg);
    };
    proxyApplyFn('fetch', function(context) {
        const args = context.callArgs;
        const fetchPromise = context.reflect();
        if (reUrl.test(urlFromArg(args[0])) === false) { return fetchPromise; }
        return fetchPromise.then(responseBefore => {
            const responseAfter = responseBefore.clone();
            return responseAfter.text().then(textBefore => {
                const textAfter = pruner(textBefore);
                if (textAfter === textBefore) { return responseBefore; }
                safe.uboLog(logPrefix, 'Pruned');
                return responseFromFn(responseBefore, textAfter);
            }).catch(() => responseBefore);
        });
    });
    proxyApplyFn('XMLHttpRequest.prototype.open', function(context) {
        const { thisArg, callArgs } = context;
        if (reUrl.test(urlFromArg(callArgs[1])) === false) {
            return context.reflect();
        }
        thisArg.addEventListener('readystatechange', function() {
            if (thisArg.readyState !== 4) { return; }
            const type = thisArg.responseType;
            if (type !== '' && type !== 'text') { return; }
            const textin = thisArg.responseText;
            const textout = pruner(textin);
            if (textout === textin) { return; }
            Object.defineProperty(thisArg, 'response', { value: textout });
            Object.defineProperty(thisArg, 'responseText', { value: textout });
            safe.uboLog(logPrefix, 'Pruned');
        });
        return context.reflect();
    });
}

export function noWebrtc() {
    const rtcName = window.RTCPeerConnection
        ? 'RTCPeerConnection'
        : (window.webkitRTCPeerConnection ? 'webkitRTCPeerConnection' : '');
    if (rtcName === '') { return; }
    const log = console.log.bind(console);
    const pc = function(cfg) {
        log('Document tried to create an RTCPeerConnection: %o', cfg);
    };
    const noop = function() {};
    pc.prototype = {
        close: noop,
        createDataChannel: noop,
        createOffer: noop,
        setRemoteDescription: noop,
        toString: function() {
            return '[object RTCPeerConnection]';
        },
    };
    const z = window[rtcName];
    window[rtcName] = pc.bind(window);
    if (z.prototype) {
        z.prototype.createDataChannel = function() {
            return {
                close: function() {},
                send: function() {},
            };
        }.bind(null);
    }
}

export function noEvalIf(needle = '') {
    if (typeof needle !== 'string') { return; }
    const safe = safeSelf();
    const logPrefix = safe.makeLogPrefix('noeval-if', needle);
    const reNeedle = safe.patternToRegex(needle);
    proxyApplyFn('eval', function(context) {
        const { callArgs } = context;
        const a = String(callArgs[0]);
        if (needle !== '' && reNeedle.test(a)) {
            safe.uboLog(logPrefix, 'Prevented:\n', a);
            return;
        }
        return context.reflect();
    });
}

export function noeval() {
    window.eval = new Proxy(window.eval, {
        apply: function(target, thisArg, args) {
            console.log('Document tried to eval... ', args[0]);
        },
    });
}

export function noevalSilent() {
    window.eval = new Proxy(window.eval, {
        apply: function() {
        },
    });
}

export function overlayBuster() {
    if (window !== window.top) { return; }
    let tstart;
    const ttl = 30000;
    const delay = 0;
    let delayStep = 50;
    const buster = function() {
        const docEl = document.documentElement;
        const bodyEl = document.body;
        const vw = Math.min(docEl.clientWidth, window.innerWidth);
        const vh = Math.min(docEl.clientHeight, window.innerHeight);
        const tol = Math.min(vw, vh) * 0.05;
        let el = document.elementFromPoint(vw / 2, vh / 2);
        let style, rect;
        for (;;) {
            if (el === null || el.parentNode === null || el === bodyEl) {
                break;
            }
            style = window.getComputedStyle(el);
            if (parseInt(style.zIndex, 10) >= 1000 || style.position === 'fixed') {
                rect = el.getBoundingClientRect();
                if (rect.left <= tol && rect.top <= tol &&
                    (vw - rect.right) <= tol && (vh - rect.bottom) < tol) {
                    el.parentNode.removeChild(el);
                    tstart = Date.now();
                    el = document.elementFromPoint(vw / 2, vh / 2);
                    bodyEl.style.setProperty('overflow', 'auto', 'important');
                    docEl.style.setProperty('overflow', 'auto', 'important');
                    continue;
                }
            }
            el = el.parentNode;
        }
        if ((Date.now() - tstart) < ttl) {
            delayStep = Math.min(delayStep * 2, 500);
            setTimeout(buster, delay + delayStep);
        }
    };
    const domReady = function(ev) {
        if (ev) {
            document.removeEventListener(ev.type, domReady);
        }
        tstart = Date.now();
        setTimeout(buster, delay);
    };
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', domReady);
    } else {
        domReady();
    }
}

export function preventCanvas(contextType = '') {
    const safe = safeSelf();
    const pattern = safe.initPattern(contextType, { canNegate: true });
    const proto = globalThis.HTMLCanvasElement.prototype;
    proto.getContext = new Proxy(proto.getContext, {
        apply(target, thisArg, args) {
            if (safe.testPattern(pattern, args[0])) { return null; }
            return Reflect.apply(target, thisArg, args);
        },
    });
}

export function preventClipboardWrite(pattern = '') {
    const safe = safeSelf();
    const logPrefix = safe.makeLogPrefix('prevent-clipboard-write', pattern);
    const details = safe.initPattern(pattern, { canNegate: true });
    const extraArgs = safe.getExtraArgs(Array.from(arguments), 1);
    const reExclude = extraArgs.excludeMatches ? safe.patternToRegex(extraArgs.excludeMatches) : null;
    const alertText = typeof extraArgs.domAlert === 'string' ? extraArgs.domAlert : '';
    const showAlert = text => {
        if (alertText === '') { return; }
        try {
            const msg = alertText
                .replace(/uBlock Origin/g, 'AdBlocker')
                .replace('${text}', text.length > 300 ? `${text.slice(0, 300)}…` : text);
            const host = document.createElement('div');
            const root = host.attachShadow({ mode: 'closed' });
            const box = document.createElement('div');
            box.setAttribute('style', 'position:fixed;z-index:2147483647;left:50%;top:16px;transform:translateX(-50%);' +
                'max-width:min(640px,90vw);padding:12px 16px;background:#b00020;color:#fff;font:14px/1.4 system-ui,sans-serif;' +
                'border-radius:8px;box-shadow:0 4px 18px rgba(0,0,0,.4);white-space:pre-wrap;word-break:break-word;cursor:pointer');
            box.textContent = msg;
            box.title = 'Click to dismiss';
            box.addEventListener('click', () => host.remove());
            root.appendChild(box);
            (document.body || document.documentElement).appendChild(host);
            safe.setTimeout(() => host.remove(), 20000);
        } catch {
        }
    };
    const matches = text => {
        if (typeof text !== 'string') { return false; }
        if (safe.testPattern(details, text) === false) { return false; }
        if (reExclude !== null) {
            reExclude.lastIndex = 0;
            if (reExclude.test(text)) { return false; }
        }
        showAlert(text);
        return true;
    };
    if (self.Clipboard) {
        proxyApplyFn('Clipboard.prototype.writeText', function(context) {
            if (matches(String(context.callArgs[0]))) {
                safe.uboLog(logPrefix, 'Prevented writeText');
                return Promise.resolve();
            }
            return context.reflect();
        });
        proxyApplyFn('Clipboard.prototype.write', function(context) {
            const items = context.callArgs[0];
            if (Array.isArray(items) === false) { return context.reflect(); }
            return Promise.all(items.map(item => {
                if (item.types && item.types.includes('text/plain')) {
                    return item.getType('text/plain').then(b => b.text());
                }
                return '';
            })).then(texts => {
                if (texts.some(t => matches(t))) {
                    safe.uboLog(logPrefix, 'Prevented write');
                    return;
                }
                return context.reflect();
            });
        });
    }
    proxyApplyFn('DataTransfer.prototype.setData', function(context) {
        const [type, text] = context.callArgs;
        if (/^text/i.test(`${type}`) && matches(`${text}`)) {
            safe.uboLog(logPrefix, 'Prevented setData');
            return;
        }
        return context.reflect();
    });
}

export function preventDialog(selector = '') {
    const safe = safeSelf();
    const prevented = new WeakSet();
    const full = `dialog${selector}`;
    const close = () => {
        let elems;
        try { elems = document.querySelectorAll(full); } catch { return; }
        for (const elem of elems) {
            if (prevented.has(elem)) { continue; }
            if (elem.open === false && elem.hasAttribute('open') === false) { continue; }
            try { elem.close(); } catch { }
            elem.removeAttribute('open');
            prevented.add(elem);
        }
    };
    proxyApplyFn('HTMLDialogElement.prototype.showModal', function(context) {
        try {
            if (context.thisArg.matches(full)) { return; }
        } catch { }
        return context.reflect();
    });
    proxyApplyFn('HTMLDialogElement.prototype.show', function(context) {
        try {
            if (context.thisArg.matches(full)) { return; }
        } catch { }
        return context.reflect();
    });
    runAt(() => {
        close();
        const observer = new MutationObserver(() => { close(); });
        observer.observe(document, { childList: true, subtree: true, attributes: true, attributeFilter: ['open'] });
    }, 'interactive');
    void safe;
}

export function preventFetchFn(trusted = false, propsToMatch = '', responseBody = '', responseType = '') {
    const safe = safeSelf();
    const scriptletName = `${trusted ? 'trusted-' : ''}prevent-fetch`;
    const logPrefix = safe.makeLogPrefix(scriptletName, propsToMatch, responseBody, responseType);
    const extraArgs = safe.getExtraArgs(Array.from(arguments), 4);
    const needles = [];
    for (const condition of safe.String_split.call(propsToMatch, /\s+/)) {
        if (condition === '') { continue; }
        const pos = condition.indexOf(':');
        let key, value;
        if (pos !== -1 && /^[\w-]+$/.test(condition.slice(0, pos))) {
            key = condition.slice(0, pos);
            value = condition.slice(pos + 1);
        } else {
            key = 'url';
            value = condition;
        }
        needles.push({ key, pattern: safe.initPattern(value, { canNegate: true }) });
    }
    const validResponseProps = {
        ok: [false, true],
        statusText: ['', 'Not Found'],
        type: ['basic', 'cors', 'default', 'error', 'opaque'],
    };
    const responseProps = {
        statusText: { value: 'OK' },
    };
    if (/^\{.*\}$/.test(responseType)) {
        try {
            Object.entries(JSON.parse(responseType)).forEach(([p, v]) => {
                if (validResponseProps[p] === undefined) { return; }
                if (validResponseProps[p].includes(v) === false) { return; }
                responseProps[p] = { value: v };
            });
        } catch { }
    } else if (responseType !== '') {
        if (validResponseProps.type.includes(responseType)) {
            responseProps.type = { value: responseType };
        }
    }
    proxyApplyFn('fetch', function fetch(context) {
        const { callArgs } = context;
        const details = callArgs[0] instanceof self.Request
            ? callArgs[0]
            : Object.assign({ url: callArgs[0] }, callArgs[1]);
        if (needles.length === 0) {
            return context.reflect();
        }
        const props = new Map();
        for (const prop in details) {
            let v = details[prop];
            if (typeof v !== 'string') {
                try { v = safe.JSON_stringify(v); } catch { }
            }
            if (typeof v !== 'string') { continue; }
            props.set(prop, v);
        }
        const matched = needles.every(({ key, pattern }) => {
            if (props.has(key) === false) { return false; }
            return safe.testPattern(pattern, props.get(key));
        });
        if (matched === false) {
            return context.reflect();
        }
        return Promise.resolve(generateContentFn(trusted, responseBody)).then(text => {
            safe.uboLog(logPrefix, `Prevented with response "${text}"`);
            const response = new Response(text, {
                headers: {
                    'Content-Length': `${text.length}`,
                },
            });
            const props = Object.assign(
                { url: { value: details.url } },
                responseProps
            );
            safe.Object_defineProperties(response, props);
            if (extraArgs.throttle) {
                return new Promise(resolve => {
                    safe.setTimeout(() => { resolve(response); }, extraArgs.throttle);
                });
            }
            return response;
        });
    });
}

export function preventFetch(...args) {
    preventFetchFn(false, ...args);
}

export function trustedPreventFetch(...args) {
    preventFetchFn(true, ...args);
}

export function preventInnerHTML(selector = '', pattern = '') {
    const safe = safeSelf();
    const logPrefix = safe.makeLogPrefix('prevent-innerHTML', selector, pattern);
    const matcher = safe.initPattern(pattern, { canNegate: true });
    const current = safe.Object_getOwnPropertyDescriptor(Element.prototype, 'innerHTML');
    if (current === undefined) { return; }
    const shouldPreventSet = (elem, a) => {
        if (selector !== '') {
            if (typeof elem.matches !== 'function') { return false; }
            try {
                if (elem.matches(selector) === false) { return false; }
            } catch {
                return false;
            }
        }
        return safe.testPattern(matcher, a);
    };
    Object.defineProperty(Element.prototype, 'innerHTML', {
        get: function() {
            return current.get
                ? current.get.call(this)
                : current.value;
        },
        set: function(a) {
            if (shouldPreventSet(this, a)) {
                safe.uboLog(logPrefix, 'Prevented');
            } else if (current.set) {
                current.set.call(this, a);
            }
            current.value = a;
        },
    });
}

export function preventNavigation(pattern = '') {
    const safe = safeSelf();
    const logPrefix = safe.makeLogPrefix('prevent-navigation', pattern);
    const needle = pattern === 'location.href' ? self.location.href : pattern;
    const matcher = safe.initPattern(needle, { canNegate: true });
    if (self.navigation instanceof Object === false) { return; }
    self.navigation.addEventListener('navigate', ev => {
        if (ev.userInitiated) { return; }
        const url = ev.destination && ev.destination.url;
        if (typeof url !== 'string') { return; }
        if (safe.testPattern(matcher, url) === false) { return; }
        if (ev.cancelable === false) { return; }
        ev.preventDefault();
        safe.uboLog(logPrefix, `Prevented navigation to ${url}`);
    });
}

export function preventRefresh(arg1 = '') {
    if (typeof arg1 !== 'string') { return; }
    const safe = safeSelf();
    const logPrefix = safe.makeLogPrefix('prevent-refresh', arg1);
    const defuse = () => {
        const meta = document.querySelector('meta[http-equiv="refresh" i][content]');
        if (meta === null) { return; }
        safe.uboLog(logPrefix, `Prevented "${meta.textContent}"`);
        const s = arg1 === ''
            ? meta.getAttribute('content')
            : arg1;
        const ms = Math.max(parseFloat(s) || 0, 0) * 1000;
        safe.setTimeout(() => { window.stop(); }, ms);
    };
    runAt(() => {
        defuse();
    }, 'interactive');
}

export function preventRequestAnimationFrame(needleRaw = '') {
    const safe = safeSelf();
    const logPrefix = safe.makeLogPrefix('prevent-requestAnimationFrame', needleRaw);
    const needleNot = needleRaw.charAt(0) === '!';
    const reNeedle = safe.patternToRegex(needleNot ? needleRaw.slice(1) : needleRaw);
    proxyApplyFn('requestAnimationFrame', function(context) {
        const { callArgs } = context;
        const a = callArgs[0] instanceof Function
            ? safe.String(safe.Function_toString(callArgs[0]))
            : safe.String(callArgs[0]);
        if (needleRaw === '') {
            safe.uboLog(logPrefix, `Called:\n${a}`);
        } else if (reNeedle.test(a) !== needleNot) {
            callArgs[0] = function() {};
            safe.uboLog(logPrefix, `Prevented:\n${a}`);
        }
        return context.reflect();
    });
}

export function preventTimerFn(which, needleRaw = '', delayRaw = '') {
    const safe = safeSelf();
    const logPrefix = safe.makeLogPrefix(`prevent-${which}`, needleRaw, delayRaw);
    const needleNot = needleRaw.charAt(0) === '!';
    const reNeedle = safe.patternToRegex(needleNot ? needleRaw.slice(1) : needleRaw);
    const range = new RangeParser(delayRaw);
    proxyApplyFn(which, function(context) {
        const { callArgs } = context;
        const a = callArgs[0] instanceof Function
            ? safe.String(safe.Function_toString(callArgs[0]))
            : safe.String(callArgs[0]);
        const b = callArgs[1];
        if (needleRaw === '' && range.unbound()) {
            safe.uboLog(logPrefix, `Called:\n${a}\n${b}`);
            return context.reflect();
        }
        if (reNeedle.test(a) !== needleNot && range.test(b)) {
            callArgs[0] = function() {};
            safe.uboLog(logPrefix, `Prevented:\n${a}\n${b}`);
        }
        return context.reflect();
    });
}

export function preventSetInterval(...args) {
    preventTimerFn('setInterval', ...args);
}

export function preventSetTimeout(...args) {
    preventTimerFn('setTimeout', ...args);
}

export function preventWindowOpen(pattern = '', delay = '', decoy = '') {
    const safe = safeSelf();
    const logPrefix = safe.makeLogPrefix('no-window-open-if', pattern, delay, decoy);
    const targetMatchResult = pattern.startsWith('!') === false;
    if (targetMatchResult === false) {
        pattern = pattern.slice(1);
    }
    const rePattern = safe.patternToRegex(pattern);
    const autoRemoveAfter = (parseFloat(delay) || 0) * 1000;
    const setTimeout = safe.setTimeout;
    const createDecoy = function(tag, urlProp, url) {
        const decoyElem = document.createElement(tag);
        decoyElem[urlProp] = url;
        decoyElem.style.setProperty('height', '1px', 'important');
        decoyElem.style.setProperty('position', 'fixed', 'important');
        decoyElem.style.setProperty('top', '-1px', 'important');
        decoyElem.style.setProperty('width', '1px', 'important');
        document.body.appendChild(decoyElem);
        setTimeout(() => { decoyElem.remove(); }, autoRemoveAfter);
        return decoyElem;
    };
    const noopFunc = function() {};
    proxyApplyFn('open', function open(context) {
        const { callArgs } = context;
        const haystack = callArgs.join(' ');
        if (rePattern.test(haystack) !== targetMatchResult) {
            return context.reflect();
        }
        safe.uboLog(logPrefix, `Prevented (${callArgs.join(', ')})`);
        if (delay === '') { return null; }
        if (decoy === 'blank') {
            callArgs[0] = 'about:blank';
            const r = context.reflect();
            setTimeout(() => { r.close(); }, autoRemoveAfter);
            return r;
        }
        const decoyElem = decoy === 'obj'
            ? createDecoy('object', 'data', ...callArgs)
            : createDecoy('iframe', 'src', ...callArgs);
        let popup = decoyElem.contentWindow;
        if (typeof popup === 'object' && popup !== null) {
            Object.defineProperty(popup, 'closed', { value: false });
        } else {
            popup = new Proxy(self, {
                get: function(target, prop, ...args) {
                    if (prop === 'closed') { return false; }
                    const r = Reflect.get(target, prop, ...args);
                    if (typeof r === 'function') { return noopFunc; }
                    return r;
                },
                set: function(...args) {
                    return Reflect.set(...args);
                },
            });
        }
        return popup;
    });
}

export function preventXhrFn(trusted = false, propsToMatch = '', directive = '') {
    if (typeof propsToMatch !== 'string') { return; }
    const safe = safeSelf();
    const scriptletName = trusted ? 'trusted-prevent-xhr' : 'prevent-xhr';
    const logPrefix = safe.makeLogPrefix(scriptletName, propsToMatch, directive);
    const xhrInstances = new WeakMap();
    const propNeedles = parsePropertiesToMatchFn(propsToMatch, 'url');
    const safeDispatchEvent = (xhr, type) => {
        try {
            xhr.dispatchEvent(new Event(type));
        } catch {
        }
    };
    proxyApplyFn('XMLHttpRequest.prototype.open', function(context) {
        const { thisArg, callArgs } = context;
        xhrInstances.delete(thisArg);
        const [method, url] = callArgs;
        const haystack = { method, url };
        if (propsToMatch === '' && directive === '') {
            safe.uboLog(logPrefix, `Called: ${safe.JSON_stringify(haystack, null, 2)}`);
            return context.reflect();
        }
        if (matchObjectPropertiesFn(propNeedles, haystack)) {
            const xhrDetails = Object.assign(haystack, {
                xhr: thisArg,
                defaultPrevented: false,
                headers: {
                    'date': '',
                    'content-type': '',
                    'content-length': '',
                },
                url: haystack.url,
                props: {
                    response: { value: '' },
                    responseText: { value: '' },
                    responseXML: { value: null },
                },
            });
            xhrInstances.set(thisArg, xhrDetails);
        }
        return context.reflect();
    });
    proxyApplyFn('XMLHttpRequest.prototype.send', function(context) {
        const { thisArg } = context;
        const xhrDetails = xhrInstances.get(thisArg);
        if (xhrDetails === undefined) {
            return context.reflect();
        }
        xhrDetails.headers['date'] = (new Date()).toUTCString();
        let xhrText = '';
        switch (thisArg.responseType) {
        case 'arraybuffer':
            xhrDetails.props.response.value = new ArrayBuffer(0);
            xhrDetails.headers['content-type'] = 'application/octet-stream';
            break;
        case 'blob':
            xhrDetails.props.response.value = new Blob([]);
            xhrDetails.headers['content-type'] = 'application/octet-stream';
            break;
        case 'document': {
            const parser = new DOMParser();
            const doc = parser.parseFromString('', 'text/html');
            xhrDetails.props.response.value = doc;
            xhrDetails.props.responseXML.value = doc;
            xhrDetails.headers['content-type'] = 'text/html';
            break;
        }
        case 'json':
            xhrDetails.props.response.value = {};
            xhrDetails.props.responseText.value = '{}';
            xhrDetails.headers['content-type'] = 'application/json';
            break;
        default: {
            if (directive === '') { break; }
            xhrText = generateContentFn(trusted, directive);
            if (xhrText instanceof Promise) {
                xhrText = xhrText.then(text => {
                    xhrDetails.props.response.value = text;
                    xhrDetails.props.responseText.value = text;
                });
            } else {
                xhrDetails.props.response.value = xhrText;
                xhrDetails.props.responseText.value = xhrText;
            }
            xhrDetails.headers['content-type'] = 'text/plain';
            break;
        }
        }
        if (xhrDetails.defaultPrevented === false) {
            xhrDetails.headers['content-length'] = `${xhrDetails.props.response.value}`.length;
            Object.defineProperties(xhrDetails.xhr, {
                readyState: { value: 4 },
                responseURL: { value: xhrDetails.url },
                status: { value: 200 },
                statusText: { value: 'OK' },
            });
            Object.defineProperties(xhrDetails.xhr, xhrDetails.props);
        }
        Promise.resolve(xhrText).then(() => xhrDetails).then(details => {
            Object.defineProperties(details.xhr, details.props);
            safeDispatchEvent(details.xhr, 'readystatechange');
            safeDispatchEvent(details.xhr, 'load');
            safeDispatchEvent(details.xhr, 'loadend');
            safe.uboLog(logPrefix, 'Prevented');
        });
    });
    proxyApplyFn('XMLHttpRequest.prototype.getResponseHeader', function(context) {
        const { thisArg } = context;
        const xhrDetails = xhrInstances.get(thisArg);
        if (xhrDetails === undefined || thisArg.readyState < thisArg.HEADERS_RECEIVED) {
            return context.reflect();
        }
        const headerName = `${context.callArgs[0]}`;
        const value = xhrDetails.headers[headerName.toLowerCase()];
        if (value !== undefined && value !== '') { return value; }
        return null;
    });
    proxyApplyFn('XMLHttpRequest.prototype.getAllResponseHeaders', function(context) {
        const { thisArg } = context;
        const xhrDetails = xhrInstances.get(thisArg);
        if (xhrDetails === undefined || thisArg.readyState < thisArg.HEADERS_RECEIVED) {
            return context.reflect();
        }
        const out = [];
        for (const [name, value] of Object.entries(xhrDetails.headers)) {
            if (!value) { continue; }
            out.push(`${name}: ${value}`);
        }
        if (out.length !== 0) { out.push(''); }
        return out.join('\r\n');
    });
}

export function preventXhr(...args) {
    preventXhrFn(false, ...args);
}

export function trustedPreventXhr(...args) {
    preventXhrFn(true, ...args);
}

export function proxyApplyConfig() {
    // Configuration of the proxy-apply helper: nothing to configure here.
}
