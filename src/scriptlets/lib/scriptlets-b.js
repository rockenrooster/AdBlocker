// Derived from uBlock Origin (https://github.com/gorhill/uBlock),
// Copyright (C) 2014-present Raymond Hill; modified for AdBlocker, 2026.
// SPDX-License-Identifier: GPL-3.0-or-later
// Scriptlets (part B). See scriptlets/lib/core.js for the constraints.

export function removeAttr(rawToken = '', rawSelector = '', behavior = '') {
    if (typeof rawToken !== 'string') { return; }
    if (rawToken === '') { return; }
    const safe = safeSelf();
    const logPrefix = safe.makeLogPrefix('remove-attr', rawToken, rawSelector, behavior);
    const tokens = safe.String_split.call(rawToken, /\s*\|\s*/);
    const selector = tokens
        .map(a => `${rawSelector}[${CSS.escape(a)}]`)
        .join(',');
    const asap = /\basap\b/.test(behavior);
    let timerId;
    const rmattr = () => {
        if (timerId !== undefined) {
            safe.offIdle(timerId);
            timerId = undefined;
        }
        try {
            const nodes = document.querySelectorAll(selector);
            for (const node of nodes) {
                for (const attr of tokens) {
                    if (node.hasAttribute(attr) === false) { continue; }
                    node.removeAttribute(attr);
                    safe.uboLog(logPrefix, `Removed attribute '${attr}'`);
                }
            }
        } catch {
        }
    };
    const rmattrAsync = () => {
        if (timerId !== undefined) { return; }
        timerId = safe.onIdle(() => {
            timerId = undefined;
            rmattr();
        }, { timeout: 17 });
    };
    const mutationHandler = mutations => {
        if (timerId !== undefined) { return; }
        let skip = true;
        for (let i = 0; i < mutations.length && skip; i++) {
            const { type, addedNodes, removedNodes } = mutations[i];
            if (type === 'attributes') { skip = false; }
            for (let j = 0; j < addedNodes.length && skip; j++) {
                if (addedNodes[j].nodeType === 1) { skip = false; break; }
            }
            for (let j = 0; j < removedNodes.length && skip; j++) {
                if (removedNodes[j].nodeType === 1) { skip = false; break; }
            }
        }
        if (skip) { return; }
        if (asap) { rmattr(); } else { rmattrAsync(); }
    };
    const start = () => {
        rmattr();
        if (/\bstay\b/.test(behavior) === false) { return; }
        const observer = new MutationObserver(mutationHandler);
        observer.observe(document, {
            attributes: true,
            attributeFilter: tokens,
            childList: true,
            subtree: true,
        });
    };
    if (asap) { rmattr(); }
    runAt(() => { start(); }, /\bcomplete\b/.test(behavior) ? 'complete' : 'interactive');
}

export function removeClass(rawToken = '', rawSelector = '', behavior = '') {
    if (typeof rawToken !== 'string') { return; }
    if (rawToken === '') { return; }
    const safe = safeSelf();
    const logPrefix = safe.makeLogPrefix('remove-class', rawToken, rawSelector, behavior);
    const tokens = safe.String_split.call(rawToken, /\s*\|\s*/);
    const selector = tokens
        .map(a => `${rawSelector}.${CSS.escape(a)}`)
        .join(',');
    const asap = /\basap\b/.test(behavior);
    let timer;
    const rmclass = () => {
        timer = undefined;
        try {
            const nodes = document.querySelectorAll(selector);
            for (const node of nodes) {
                node.classList.remove(...tokens);
                safe.uboLog(logPrefix, 'Removed class(es)');
            }
        } catch {
        }
    };
    const mutationHandler = mutations => {
        if (timer !== undefined) { return; }
        let skip = true;
        for (let i = 0; i < mutations.length && skip; i++) {
            const { type, addedNodes, removedNodes } = mutations[i];
            if (type === 'attributes') { skip = false; }
            for (let j = 0; j < addedNodes.length && skip; j++) {
                if (addedNodes[j].nodeType === 1) { skip = false; break; }
            }
            for (let j = 0; j < removedNodes.length && skip; j++) {
                if (removedNodes[j].nodeType === 1) { skip = false; break; }
            }
        }
        if (skip) { return; }
        if (asap) { rmclass(); return; }
        timer = safe.onIdle(rmclass, { timeout: 67 });
    };
    const start = () => {
        rmclass();
        if (/\bstay\b/.test(behavior) === false) { return; }
        const observer = new MutationObserver(mutationHandler);
        observer.observe(document, {
            attributes: true,
            attributeFilter: ['class'],
            childList: true,
            subtree: true,
        });
    };
    if (asap) { rmclass(); }
    runAt(() => { start(); }, /\bcomplete\b/.test(behavior) ? 'complete' : 'interactive');
}

export function removeCookie(needle = '') {
    if (typeof needle !== 'string') { return; }
    const safe = safeSelf();
    const reName = safe.patternToRegex(needle);
    const extraArgs = safe.getExtraArgs(Array.from(arguments), 1);
    const throttle = (fn, ms = 500) => {
        if (throttle.timer !== undefined) { return; }
        throttle.timer = setTimeout(() => {
            throttle.timer = undefined;
            fn();
        }, ms);
    };
    const remove = () => {
        safe.String_split.call(document.cookie, ';').forEach(cookieStr => {
            const pos = cookieStr.indexOf('=');
            if (pos === -1) { return; }
            const cookieName = cookieStr.slice(0, pos).trim();
            if (reName.test(cookieName) === false) { return; }
            const part1 = cookieName + '=';
            const part2a = '; domain=' + document.location.hostname;
            const part2b = '; domain=.' + document.location.hostname;
            let part2c, part2d;
            const domain = document.domain;
            if (domain) {
                if (domain !== document.location.hostname) {
                    part2c = '; domain=.' + domain;
                }
                if (domain.startsWith('www.')) {
                    part2d = '; domain=' + domain.replace('www', '');
                }
            }
            const part3 = '; path=/';
            const part4 = '; Max-Age=-1000; expires=Thu, 01 Jan 1970 00:00:00 GMT';
            document.cookie = part1 + part4;
            document.cookie = part1 + part2a + part4;
            document.cookie = part1 + part2b + part4;
            document.cookie = part1 + part3 + part4;
            document.cookie = part1 + part2a + part3 + part4;
            document.cookie = part1 + part2b + part3 + part4;
            if (part2c !== undefined) {
                document.cookie = part1 + part2c + part3 + part4;
            }
            if (part2d !== undefined) {
                document.cookie = part1 + part2d + part3 + part4;
            }
        });
    };
    remove();
    window.addEventListener('beforeunload', remove);
    if (typeof extraArgs.when !== 'string') { return; }
    const supportedEventTypes = ['scroll', 'keydown'];
    const eventTypes = safe.String_split.call(extraArgs.when, /\s/);
    for (const type of eventTypes) {
        if (supportedEventTypes.includes(type) === false) { continue; }
        document.addEventListener(type, () => {
            throttle(remove);
        }, { passive: true });
    }
}

export function removeNodeText(nodeName = '', includes = '', ...extraArgs) {
    replaceNodeTextFn(nodeName, '', '', 'includes', includes || '', ...extraArgs);
}

export function trustedReplaceNodeText(nodeName = '', pattern = '', replacement = '', ...extraArgs) {
    replaceNodeTextFn(nodeName, pattern, replacement, ...extraArgs);
}

export function setAttrFn(trusted = false, logPrefix = '', selector = '', attr = '', value = '') {
    if (selector === '') { return; }
    if (attr === '') { return; }
    const safe = safeSelf();
    const attrs = attr.split(/\s*,\s*/);
    if (trusted === false) {
        for (const a of attrs) {
            if (a.toLowerCase().startsWith('on')) { return; }
            if (a.toLowerCase() === 'style') { return; }
        }
    }
    const allowCopy = trusted === false && value.startsWith('[') && value.endsWith(']');
    const copyFrom = allowCopy ? value.slice(1, -1) : '';
    const applySetAttr = () => {
        let elems;
        try {
            elems = document.querySelectorAll(selector);
        } catch {
            return false;
        }
        for (const elem of elems) {
            for (const a of attrs) {
                const before = elem.getAttribute(a);
                const after = copyFrom !== '' ? (elem.getAttribute(copyFrom) || '') : value;
                if (after === before) { continue; }
                elem.setAttribute(a, after);
                safe.uboLog(logPrefix, `${a}="${after}"`);
            }
        }
        return true;
    };
    let timer;
    const onDomChanged = mutations => {
        if (timer !== undefined) { return; }
        let shouldWork = false;
        for (const mutation of mutations) {
            if (mutation.addedNodes.length === 0) { continue; }
            for (const node of mutation.addedNodes) {
                if (node.nodeType !== 1) { continue; }
                shouldWork = true;
                break;
            }
            if (shouldWork) { break; }
        }
        if (shouldWork === false) { return; }
        timer = self.requestAnimationFrame(() => {
            timer = undefined;
            applySetAttr();
        });
    };
    const start = () => {
        if (applySetAttr() === false) { return; }
        const observer = new MutationObserver(onDomChanged);
        observer.observe(document.body || document.documentElement, {
            subtree: true,
            childList: true,
        });
    };
    runAt(() => { start(); }, 'idle');
}

export function setAttr(selector = '', attr = '', value = '') {
    const safe = safeSelf();
    const logPrefix = safe.makeLogPrefix('set-attr', selector, attr, value);
    const validValues = ['', 'false', 'true'];
    if (validValues.includes(value.toLowerCase()) === false) {
        if (/^\d+$/.test(value)) {
            const n = parseInt(value, 10);
            if (n >= 32768) { return; }
            value = `${n}`;
        } else if (/^\[.+\]$/.test(value) === false) {
            return;
        }
    }
    setAttrFn(false, logPrefix, selector, attr, value);
}

export function trustedSetAttr(selector = '', attr = '', value = '') {
    const safe = safeSelf();
    const logPrefix = safe.makeLogPrefix('trusted-set-attr', selector, attr, value);
    setAttrFn(true, logPrefix, selector, attr, value);
}

export function setConstant(...args) {
    setConstantFn(false, ...args);
}

export function trustedSetConstant(...args) {
    setConstantFn(true, ...args);
}

export function setCookie(name = '', value = '', path = '') {
    if (name === '') { return; }
    const safe = safeSelf();
    const normalized = value.toLowerCase();
    const match = /^("?)(.+)\1$/.exec(normalized);
    const unquoted = (match && match[2]) || normalized;
    const validValues = getSafeCookieValuesFn();
    if (validValues.includes(unquoted) === false) {
        if (/^-?\d+$/.test(unquoted) === false) { return; }
        const n = parseInt(value, 10) || 0;
        if (n < -32767 || n > 32767) { return; }
    }
    setCookieFn(false, name, value, '', path, safe.getExtraArgs(Array.from(arguments), 3));
}

export function setCookieReload(name, value, path, ...args) {
    setCookie(name, value, path, 'reload', '1', ...args);
}

export function trustedSetCookie(name = '', value = '', offsetExpiresSec = '', path = '') {
    if (name === '') { return; }
    const safe = safeSelf();
    const time = new Date();
    if (value.includes('$now$')) {
        value = value.replaceAll('$now$', time.getTime());
    }
    if (value.includes('$currentDate$')) {
        value = value.replaceAll('$currentDate$', time.toUTCString());
    }
    if (value.includes('$currentISODate$')) {
        value = value.replaceAll('$currentISODate$', time.toISOString());
    }
    let expires = '';
    if (offsetExpiresSec !== '') {
        if (offsetExpiresSec === '1day') {
            time.setDate(time.getDate() + 1);
        } else if (offsetExpiresSec === '1year') {
            time.setFullYear(time.getFullYear() + 1);
        } else {
            if (/^\d+$/.test(offsetExpiresSec) === false) { return; }
            time.setSeconds(time.getSeconds() + parseInt(offsetExpiresSec, 10));
        }
        expires = time.toUTCString();
    }
    setCookieFn(true, name, value, expires, path, safe.getExtraArgs(Array.from(arguments), 4));
}

export function trustedSetCookieReload(name, value, offsetExpiresSec, path, ...args) {
    trustedSetCookie(name, value, offsetExpiresSec, path, 'reload', '1', ...args);
}

export function setLocalStorageItem(key = '', value = '') {
    setLocalStorageItemFn('local', false, key, value);
}

export function setSessionStorageItem(key = '', value = '') {
    setLocalStorageItemFn('session', false, key, value);
}

export function trustedSetLocalStorageItem(key = '', value = '') {
    setLocalStorageItemFn('local', true, key, value);
}

export function trustedSetSessionStorageItem(key = '', value = '') {
    setLocalStorageItemFn('session', true, key, value);
}

export function spoofCss(selector, ...args) {
    if (typeof selector !== 'string') { return; }
    if (selector === '') { return; }
    const toCamelCase = s => s.replace(/-[a-z]/g, s => s.charAt(1).toUpperCase());
    const propToValueMap = new Map();
    const privatePropToValueMap = new Map();
    for (let i = 0; i < args.length; i += 2) {
        const prop = toCamelCase(args[i + 0]);
        if (prop === '') { break; }
        const value = args[i + 1];
        if (typeof value !== 'string') { break; }
        if (prop.charCodeAt(0) === 0x5F /* _ */) {
            privatePropToValueMap.set(prop, value);
        } else {
            propToValueMap.set(prop, value);
        }
    }
    const safe = safeSelf();
    const instanceProperties = ['cssText', 'length', 'parentRule'];
    const spoofStyle = (prop, real) => {
        const normalProp = toCamelCase(prop);
        const shouldSpoof = propToValueMap.has(normalProp);
        const value = shouldSpoof ? propToValueMap.get(normalProp) : real;
        return value;
    };
    const cloackFunc = (fn, thisArg, name) => {
        const trap = fn.bind(thisArg);
        Object.defineProperty(trap, 'name', { value: name });
        Object.defineProperty(trap, 'toString', {
            value: () => `function ${name}() { [native code] }`,
        });
        return trap;
    };
    self.getComputedStyle = new Proxy(self.getComputedStyle, {
        apply: function(target, thisArg, args) {
            const style = Reflect.apply(target, thisArg, args);
            const targetElements = new WeakSet(document.querySelectorAll(selector));
            if (targetElements.has(args[0]) === false) { return style; }
            const proxiedStyle = new Proxy(style, {
                get(target, prop) {
                    if (typeof target[prop] === 'function') {
                        if (prop === 'getPropertyValue') {
                            return cloackFunc(function getPropertyValue(prop) {
                                return spoofStyle(prop, target[prop]);
                            }, target, 'getPropertyValue');
                        }
                        return cloackFunc(target[prop], target, prop);
                    }
                    if (instanceProperties.includes(prop)) {
                        return Reflect.get(target, prop);
                    }
                    return spoofStyle(prop, Reflect.get(target, prop));
                },
                getOwnPropertyDescriptor(target, prop) {
                    if (propToValueMap.has(prop)) {
                        return {
                            configurable: true,
                            enumerable: true,
                            value: propToValueMap.get(prop),
                            writable: true,
                        };
                    }
                    return Reflect.getOwnPropertyDescriptor(target, prop);
                },
            });
            return proxiedStyle;
        },
        get(target, prop) {
            if (prop === 'toString') {
                return target.toString.bind(target);
            }
            return Reflect.get(target, prop);
        },
    });
    Element.prototype.getBoundingClientRect = new Proxy(Element.prototype.getBoundingClientRect, {
        apply: function(target, thisArg, args) {
            const rect = Reflect.apply(target, thisArg, args);
            const targetElements = new WeakSet(document.querySelectorAll(selector));
            if (targetElements.has(thisArg) === false) { return rect; }
            let { x, y, height, width } = rect;
            if (privatePropToValueMap.has('_rectx')) {
                x = parseFloat(privatePropToValueMap.get('_rectx'));
            }
            if (privatePropToValueMap.has('_recty')) {
                y = parseFloat(privatePropToValueMap.get('_recty'));
            }
            if (privatePropToValueMap.has('_rectw')) {
                width = parseFloat(privatePropToValueMap.get('_rectw'));
            } else if (propToValueMap.has('width')) {
                width = parseFloat(propToValueMap.get('width'));
            }
            if (privatePropToValueMap.has('_recth')) {
                height = parseFloat(privatePropToValueMap.get('_recth'));
            } else if (propToValueMap.has('height')) {
                height = parseFloat(propToValueMap.get('height'));
            }
            return new self.DOMRect(x, y, width, height);
        },
        get(target, prop) {
            if (prop === 'toString') {
                return target.toString.bind(target);
            }
            return Reflect.get(target, prop);
        },
    });
    void safe;
}

export function webrtcIf(good = '') {
    if (typeof good !== 'string') { return; }
    const safe = safeSelf();
    const reGood = safe.patternToRegex(good);
    const rtcName = window.RTCPeerConnection
        ? 'RTCPeerConnection'
        : (window.webkitRTCPeerConnection ? 'webkitRTCPeerConnection' : '');
    if (rtcName === '') { return; }
    const log = console.log.bind(console);
    const neuteredPeerConnections = new WeakSet();
    const isGoodConfig = function(instance, config) {
        if (neuteredPeerConnections.has(instance)) { return false; }
        if (config instanceof Object === false) { return true; }
        if (Array.isArray(config.iceServers) === false) { return true; }
        for (const server of config.iceServers) {
            const urls = typeof server.urls === 'string'
                ? [server.urls]
                : server.urls;
            if (Array.isArray(urls)) {
                for (const url of urls) {
                    if (reGood.test(url)) { return true; }
                }
            }
            if (typeof server.username === 'string') {
                if (reGood.test(server.username)) { return true; }
            }
            if (typeof server.credential === 'string') {
                if (reGood.test(server.credential)) { return true; }
            }
        }
        neuteredPeerConnections.add(instance);
        return false;
    };
    const peerConnectionCtor = window[rtcName];
    const peerConnectionProto = peerConnectionCtor.prototype;
    peerConnectionProto.createDataChannel =
        new Proxy(peerConnectionProto.createDataChannel, {
            apply: function(target, thisArg, args) {
                if (isGoodConfig(target, args[1]) === false) {
                    log('Neutered webrtc', args[1]);
                    return Reflect.apply(target, thisArg, args.slice(0, 1));
                }
                return Reflect.apply(target, thisArg, args);
            },
        });
    window[rtcName] =
        new Proxy(peerConnectionCtor, {
            construct: function(target, args) {
                if (isGoodConfig(target, args[0]) === false) {
                    log('Neutered webrtc', args[0]);
                    return Reflect.construct(target);
                }
                return Reflect.construct(target, args);
            },
        });
}

export function windowNameDefuser() {
    if (window === window.top) {
        window.name = '';
    }
}

export function xmlPruneFn(selector = '', selectorCheck = '', urlPattern = '', which = 'xml') {
    if (typeof selector !== 'string') { return; }
    if (selector === '') { return; }
    const safe = safeSelf();
    const logPrefix = safe.makeLogPrefix(which === 'mpd' ? 'mpegdash-prune' : 'xml-prune', selector, selectorCheck, urlPattern);
    const reUrl = safe.patternToRegex(urlPattern);
    const queryAll = (xmlDoc, selector) => {
        const isXpath = /^xpath\(.+\)$/.test(selector);
        if (isXpath === false) {
            return Array.from(xmlDoc.querySelectorAll(selector));
        }
        const xpr = xmlDoc.evaluate(
            selector.slice(6, -1),
            xmlDoc,
            null,
            XPathResult.UNORDERED_NODE_SNAPSHOT_TYPE,
            null
        );
        const out = [];
        for (let i = 0; i < xpr.snapshotLength; i++) {
            const node = xpr.snapshotItem(i);
            out.push(node);
        }
        return out;
    };
    const pruneFromDoc = xmlDoc => {
        try {
            if (selectorCheck !== '' && xmlDoc.querySelector(selectorCheck) === null) {
                return xmlDoc;
            }
            const items = queryAll(xmlDoc, selector);
            if (items.length === 0) { return xmlDoc; }
            safe.uboLog(logPrefix, `Removing ${items.length} items`);
            for (const item of items) {
                if (item.nodeType === 1) {
                    item.remove();
                } else if (item.nodeType === 2) {
                    item.ownerElement.removeAttribute(item.nodeName);
                }
            }
        } catch {
        }
        return xmlDoc;
    };
    const pruneFromText = text => {
        if ((/^\s*</.test(text) && />\s*$/.test(text)) === false) {
            return text;
        }
        try {
            const xmlParser = new DOMParser();
            const xmlDoc = xmlParser.parseFromString(text, 'text/xml');
            pruneFromDoc(xmlDoc);
            const serializer = new XMLSerializer();
            text = serializer.serializeToString(xmlDoc);
        } catch {
        }
        return text;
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
            const response = responseBefore.clone();
            return response.text().then(text => {
                const textAfter = pruneFromText(text);
                if (textAfter === text) { return responseBefore; }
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
            if (type === 'document' || (type === '' && thisArg.responseXML instanceof XMLDocument)) {
                pruneFromDoc(thisArg.responseXML);
                const serializer = new XMLSerializer();
                const textout = serializer.serializeToString(thisArg.responseXML);
                Object.defineProperty(thisArg, 'responseText', { value: textout });
                if (typeof thisArg.response === 'string') {
                    Object.defineProperty(thisArg, 'response', { value: textout });
                }
                return;
            }
            if (type === 'text' || type === '') {
                const textin = thisArg.responseText;
                const textout = pruneFromText(textin);
                if (textout === textin) { return; }
                Object.defineProperty(thisArg, 'response', { value: textout });
                Object.defineProperty(thisArg, 'responseText', { value: textout });
            }
        });
        return context.reflect();
    });
}

export function xmlPrune(selector = '', selectorCheck = '', urlPattern = '') {
    xmlPruneFn(selector, selectorCheck, urlPattern, 'xml');
}

export function mpegdashPrune(selector = '', urlPattern = '') {
    xmlPruneFn(selector, '', urlPattern, 'mpd');
}

// ---------------------------------------------------------------------------
// Trusted scriptlets

export function trustedClickElement(selectors = '', extraMatch = '', delay = '') {
    if (typeof selectors !== 'string') { return; }
    if (selectors === '') { return; }
    const safe = safeSelf();
    const logPrefix = safe.makeLogPrefix('trusted-click-element', selectors, extraMatch, delay);
    const getShadowRoot = elem => {
        if (elem.shadowRoot) { return elem.shadowRoot; }
        if (elem.openOrClosedShadowRoot) { return elem.openOrClosedShadowRoot; }
        if (typeof chrome === 'object' && chrome.dom && chrome.dom.openOrClosedShadowRoot) {
            try { return chrome.dom.openOrClosedShadowRoot(elem); } catch { }
        }
        return null;
    };
    const querySelectorEx = (selector, context = document) => {
        const pos = selector.indexOf(' >>> ');
        if (pos === -1) { return context.querySelector(selector); }
        const outside = selector.slice(0, pos).trim();
        const inside = selector.slice(pos + 5).trim();
        const elem = context.querySelector(outside);
        if (elem === null) { return null; }
        const shadowRoot = getShadowRoot(elem);
        return shadowRoot && querySelectorEx(inside, shadowRoot);
    };
    const selectorList = safe.String_split.call(selectors, /\s*,\s*/)
        .filter(s => {
            try {
                void querySelectorEx(s.replace(/^(?:when-visible|xpath):/, ''));
            } catch {
                return /^xpath:/.test(s);
            }
            return true;
        });
    if (extraMatch !== '') {
        const extraMatchers = safe.String_split.call(extraMatch, /\s*,\s*/).map(s => {
            const not = s.startsWith('!');
            if (not) { s = s.slice(1); }
            const pos = s.indexOf(':');
            if (pos === -1) { return; }
            const type = s.slice(0, pos);
            const rest = s.slice(pos + 1);
            return { not, type, rest };
        }).filter(Boolean);
        const testCookie = (rest) => {
            const re = safe.patternToRegex(rest);
            return re.test(document.cookie.replace(/\s*;\s*/g, '\n'));
        };
        const testStorage = (rest) => {
            const pos = rest.indexOf('=');
            const key = pos === -1 ? rest : rest.slice(0, pos);
            const value = pos === -1 ? undefined : rest.slice(pos + 1);
            try {
                const v = localStorage.getItem(key);
                if (v === null) { return false; }
                return value === undefined || v === value;
            } catch {
                return false;
            }
        };
        for (const m of extraMatchers) {
            let r = false;
            if (m.type === 'cookie') { r = testCookie(m.rest); }
            else if (m.type === 'localStorage') { r = testStorage(m.rest); }
            if (r === m.not) { return; }
        }
    }
    const getElement = selector => {
        if (selector.startsWith('xpath:')) {
            const xpr = document.evaluate(selector.slice(6), document, null, XPathResult.FIRST_ORDERED_NODE_TYPE, null);
            return xpr.singleNodeValue;
        }
        return querySelectorEx(selector);
    };
    const steps = [];
    const clickDelay = parseInt(delay, 10) || 1;
    for (const s of selectorList) {
        if (/^\d+$/.test(s)) {
            steps.push(parseInt(s, 10));
        } else {
            steps.push(s);
        }
    }
    const tryAfter = (fn, ms) => safe.setTimeout(fn, ms);
    const tStart = Date.now();
    const terminate = () => {
        safe.uboLog(logPrefix, 'Quitting');
    };
    const next = () => {
        if (steps.length === 0) { return terminate(); }
        if (Date.now() - tStart > 10000) { return terminate(); }
        const step = steps[0];
        if (typeof step === 'number') {
            steps.shift();
            tryAfter(next, step);
            return;
        }
        const whenVisible = step.startsWith('when-visible:');
        const sel = whenVisible ? step.slice(13) : step;
        let elem;
        try { elem = getElement(sel); } catch { elem = null; }
        if (elem === null || elem === undefined) {
            tryAfter(next, 250);
            return;
        }
        if (whenVisible) {
            const r = elem.getBoundingClientRect();
            if (r.width === 0 || r.height === 0) {
                tryAfter(next, 250);
                return;
            }
        }
        steps.shift();
        try {
            elem.click();
            safe.uboLog(logPrefix, `Clicked ${sel}`);
        } catch {
        }
        tryAfter(next, clickDelay);
    };
    runAt(() => {
        tryAfter(next, clickDelay);
    }, 'idle');
}

export function trustedCreateHtml(parentSelector = '', htmlStr = '', durationStr = '') {
    if (parentSelector === '') { return; }
    if (htmlStr === '') { return; }
    const safe = safeSelf();
    const logPrefix = safe.makeLogPrefix('trusted-create-html', parentSelector, htmlStr, durationStr);
    const domParser = new DOMParser();
    const externalDoc = domParser.parseFromString(htmlStr, 'text/html');
    const docFragment = new DocumentFragment();
    const toRemove = [];
    while (externalDoc.body.firstChild !== null) {
        const imported = document.adoptNode(externalDoc.body.firstChild);
        docFragment.appendChild(imported);
        if (isNaN(parseInt(durationStr, 10))) { continue; }
        toRemove.push(imported);
    }
    if (docFragment.firstChild === null) { return; }
    const remove = () => {
        for (const node of toRemove) {
            if (node.parentNode === null) { continue; }
            node.parentNode.removeChild(node);
        }
        safe.uboLog(logPrefix, 'Node(s) removed');
    };
    const append = () => {
        let parent;
        try { parent = document.querySelector(parentSelector); } catch { return false; }
        if (parent === null) { return false; }
        parent.append(docFragment);
        safe.uboLog(logPrefix, 'Node(s) appended');
        if (toRemove.length === 0) { return true; }
        safe.setTimeout(remove, parseInt(durationStr, 10) || 0);
        return true;
    };
    if (append()) { return; }
    const observer = new MutationObserver(() => {
        if (append() === false) { return; }
        observer.disconnect();
    });
    observer.observe(document, { childList: true, subtree: true });
}

export function trustedOverrideElementMethod(methodPath = '', selector = '', disposition = '') {
    if (methodPath === '') { return; }
    const safe = safeSelf();
    const logPrefix = safe.makeLogPrefix('trusted-override-element-method', methodPath, selector, disposition);
    const extraArgs = safe.getExtraArgs(Array.from(arguments), 3);
    proxyApplyFn(methodPath, function(context) {
        let override = selector === '';
        if (override === false) {
            const { thisArg } = context;
            try {
                override = thisArg.closest(selector) === thisArg;
            } catch {
            }
        }
        if (override === false) {
            return context.reflect();
        }
        safe.uboLog(logPrefix, 'Overridden');
        if (disposition === '') { return; }
        if (disposition === 'throw') {
            throw new ReferenceError();
        }
        return validateConstantFn(false, disposition, extraArgs);
    });
}

export function trustedPreventDomBypass(methodPath = '', targetProp = '') {
    if (methodPath === '') { return; }
    const safe = safeSelf();
    const logPrefix = safe.makeLogPrefix('trusted-prevent-dom-bypass', methodPath, targetProp);
    const fix = elem => {
        try {
            if (`${elem.contentWindow}` !== '[object Window]') { return; }
            const href = elem.contentWindow.location.href;
            if (href !== 'about:blank' && href !== self.location.href) { return; }
            if (targetProp !== '') {
                let me = self, it = elem.contentWindow;
                let chain = targetProp;
                for (;;) {
                    const pos = chain.indexOf('.');
                    if (pos === -1) { break; }
                    const prop = chain.slice(0, pos);
                    me = me[prop]; it = it[prop];
                    chain = chain.slice(pos + 1);
                }
                it[chain] = me[chain];
            } else {
                Object.defineProperty(elem, 'contentWindow', { value: self });
            }
            safe.uboLog(logPrefix, 'Bypass prevented');
        } catch {
        }
    };
    proxyApplyFn(methodPath, function(context) {
        const elems = context.callArgs.filter(e => e instanceof HTMLElement);
        const r = context.reflect();
        for (const elem of elems) {
            if (elem.localName === 'iframe' || elem.localName === 'frame' || elem.localName === 'object') {
                fix(elem);
            }
            if (typeof elem.querySelectorAll === 'function') {
                for (const frame of elem.querySelectorAll('iframe,frame')) { fix(frame); }
            }
        }
        return r;
    });
}

export function trustedReplaceArgument(propChain = '', argposRaw = '', argraw = '') {
    if (propChain === '') { return; }
    const safe = safeSelf();
    const logPrefix = safe.makeLogPrefix('trusted-replace-argument', propChain, argposRaw, argraw);
    if (argposRaw === '') {
        proxyApplyFn(propChain, function(context) {
            safe.uboLog(logPrefix, `Arguments:\n${context.callArgs.join('\n')}`);
            return context.reflect();
        });
        return;
    }
    const argoffset = parseInt(argposRaw, 10) || 0;
    const extraArgs = safe.getExtraArgs(Array.from(arguments), 3);
    let replacer;
    if (argraw.startsWith('repl:/')) {
        const parsed = parseReplaceFn(argraw.slice(5));
        if (parsed === undefined) { return; }
        replacer = arg => `${arg}`.replace(parsed.re, parsed.replacement);
    } else if (argraw.startsWith('add:')) {
        const delta = parseFloat(argraw.slice(4));
        if (isNaN(delta)) { return; }
        replacer = arg => Number(arg) + delta;
    } else {
        const value = validateConstantFn(true, argraw, extraArgs);
        replacer = () => value;
    }
    const reCondition = extraArgs.condition
        ? safe.patternToRegex(extraArgs.condition)
        : /^/;
    proxyApplyFn(propChain, function(context) {
        let argBefore;
        let argpos = -1;
        if (argposRaw === 'this') {
            argBefore = context.thisArg;
        } else {
            const { callArgs } = context;
            argpos = argoffset >= 0 ? argoffset : callArgs.length + argoffset;
            if (argpos < 0 || argpos >= callArgs.length) { return context.reflect(); }
            argBefore = callArgs[argpos];
        }
        if (extraArgs.condition !== undefined) {
            reCondition.lastIndex = 0;
            if (safe.RegExp_test.call(reCondition, `${argBefore}`) === false) {
                return context.reflect();
            }
        }
        const argAfter = replacer(argBefore);
        if (argAfter !== argBefore) {
            if (argposRaw === 'this') {
                context.thisArg = argAfter;
            } else {
                context.callArgs[argpos] = argAfter;
            }
            safe.uboLog(logPrefix, 'Replaced argument');
        }
        return context.reflect();
    });
}

export function replaceFetchResponseFn(trusted = false, pattern = '', replacement = '', propsToMatch = '') {
    if (trusted !== true) { return; }
    const safe = safeSelf();
    const logPrefix = safe.makeLogPrefix('replace-fetch-response', pattern, replacement, propsToMatch);
    if (pattern === '*') { pattern = '.*'; }
    const rePattern = safe.patternToRegex(pattern);
    const propNeedles = parsePropertiesToMatchFn(propsToMatch, 'url');
    const extraArgs = safe.getExtraArgs(Array.from(arguments), 4);
    const reIncludes = extraArgs.includes ? safe.patternToRegex(extraArgs.includes) : null;
    proxyApplyFn('fetch', function(context) {
        const args = context.callArgs;
        const fetchPromise = context.reflect();
        if (pattern === '') { return fetchPromise; }
        if (propNeedles.size !== 0) {
            const matched = matchObjectPropertiesFn(propNeedles, ...fetchArgsToObjectsFn(args));
            if (matched === undefined) { return fetchPromise; }
        }
        return fetchPromise.then(responseBefore => {
            const response = responseBefore.clone();
            return response.text().then(textBefore => {
                if (reIncludes && reIncludes.test(textBefore) === false) {
                    return responseBefore;
                }
                const textAfter = textBefore.replace(rePattern, replacement);
                if (textAfter === textBefore) { return responseBefore; }
                safe.uboLog(logPrefix, 'Replaced');
                return responseFromFn(responseBefore, textAfter);
            }).catch(reason => {
                safe.uboErr(logPrefix, reason);
                return responseBefore;
            });
        }).catch(reason => {
            safe.uboErr(logPrefix, reason);
            return fetchPromise;
        });
    });
}

export function trustedReplaceFetchResponse(...args) {
    replaceFetchResponseFn(true, ...args);
}

export function trustedReplaceXhrResponse(pattern = '', replacement = '', propsToMatch = '') {
    const safe = safeSelf();
    const logPrefix = safe.makeLogPrefix('trusted-replace-xhr-response', pattern, replacement, propsToMatch);
    const xhrInstances = new WeakMap();
    if (pattern === '*') { pattern = '.*'; }
    const rePattern = safe.patternToRegex(pattern);
    const propNeedles = parsePropertiesToMatchFn(propsToMatch, 'url');
    const extraArgs = safe.getExtraArgs(Array.from(arguments), 3);
    const reIncludes = extraArgs.includes ? safe.patternToRegex(extraArgs.includes) : null;
    self.XMLHttpRequest = class extends self.XMLHttpRequest {
        open(method, url, ...args) {
            const outerXhr = this;
            const xhrDetails = { method, url };
            let outcome = 'match';
            if (propNeedles.size !== 0) {
                if (matchObjectPropertiesFn(propNeedles, xhrDetails) === undefined) {
                    outcome = 'nomatch';
                }
            }
            if (outcome === 'match') {
                xhrInstances.set(outerXhr, xhrDetails);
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
            if (typeof innerResponse !== 'string' || this.readyState !== 4) {
                return innerResponse;
            }
            if (reIncludes && reIncludes.test(innerResponse) === false) {
                return (xhrDetails.response = innerResponse);
            }
            const textBefore = innerResponse;
            const textAfter = textBefore.replace(rePattern, replacement);
            if (textAfter !== textBefore) {
                safe.uboLog(logPrefix, 'Match');
            }
            return (xhrDetails.response = textAfter);
        }
        get responseText() {
            const response = this.response;
            if (typeof response !== 'string') {
                return super.responseText;
            }
            return response;
        }
    };
}

export function trustedReplaceOutboundText(propChain = '', rawPattern = '', rawReplacement = '', ...args) {
    if (propChain === '') { return; }
    const safe = safeSelf();
    const logPrefix = safe.makeLogPrefix('trusted-replace-outbound-text', propChain, rawPattern, rawReplacement, ...args);
    const rePattern = safe.patternToRegex(rawPattern);
    let replacement = rawReplacement;
    if (rawReplacement.startsWith('json:')) {
        try { replacement = safe.JSON_parse(rawReplacement.slice(5)); } catch { return; }
    }
    const extraArgs = safe.getExtraArgs(args);
    const reCondition = safe.patternToRegex(extraArgs.condition || '');
    proxyApplyFn(propChain, function(context) {
        const encodedTextBefore = context.reflect();
        let textBefore = encodedTextBefore;
        if (extraArgs.encoding === 'base64') {
            try { textBefore = self.atob(encodedTextBefore); } catch { return encodedTextBefore; }
        }
        if (rawPattern === '') {
            safe.uboLog(logPrefix, 'Decoded outbound text:\n', textBefore);
            return encodedTextBefore;
        }
        if (typeof textBefore !== 'string') { return encodedTextBefore; }
        reCondition.lastIndex = 0;
        if (reCondition.test(textBefore) === false) { return encodedTextBefore; }
        const textAfter = textBefore.replace(rePattern, replacement);
        if (textAfter === textBefore) { return encodedTextBefore; }
        safe.uboLog(logPrefix, 'Matched and replaced');
        let encodedTextAfter = textAfter;
        if (extraArgs.encoding === 'base64') {
            encodedTextAfter = self.btoa(textAfter);
        }
        return encodedTextAfter;
    });
}

export function trustedSuppressNativeMethod(methodPath = '', signature = '', how = '', stack = '') {
    if (methodPath === '') { return; }
    const safe = safeSelf();
    const logPrefix = safe.makeLogPrefix('trusted-suppress-native-method', methodPath, signature, how, stack);
    const parseMatcher = v => {
        const s = v.trim();
        if (s === '') { return; }
        if (/^".*"$/.test(s)) {
            const inner = s.slice(1, -1);
            if (inner === '') { return { type: 'exact', value: '' }; }
            return { type: 'pattern', re: safe.patternToRegex(inner) };
        }
        if (/^\/.+\/[a-z]*$/.test(s)) {
            return { type: 'pattern', re: safe.patternToRegex(s) };
        }
        if (s === 'false') { return { type: 'exact', value: false }; }
        if (s === 'true') { return { type: 'exact', value: true }; }
        if (s === 'null') { return { type: 'exact', value: null }; }
        if (s === 'undefined') { return { type: 'exact', value: undefined }; }
        if (/^-?\d+(?:\.\d+)?$/.test(s)) { return { type: 'exact', value: parseFloat(s) }; }
        if (/^[{[]/.test(s)) {
            try { return { type: 'partial', value: safe.JSON_parse(s) }; } catch { }
        }
        return { type: 'pattern', re: safe.patternToRegex(s) };
    };
    const signatureArgs = signature === '' ? [] : safe.String_split.call(signature, '|').map(parseMatcher);
    const partialMatch = (target, pattern) => {
        if (Array.isArray(pattern)) {
            if (Array.isArray(target) === false) { return false; }
            return pattern.every(p => target.some(t => t === p || (typeof p === 'object' && partialMatch(t, p))));
        }
        if (pattern instanceof Object) {
            if (target instanceof Object === false) { return false; }
            for (const [k, v] of Object.entries(pattern)) {
                const tv = target[k];
                if (v instanceof Object) {
                    if (partialMatch(tv, v) === false) { return false; }
                } else if (typeof v === 'string' && typeof tv === 'string') {
                    if (tv.includes(v) === false) { return false; }
                } else if (tv !== v) {
                    return false;
                }
            }
            return true;
        }
        return target === pattern;
    };
    const stackNeedle = safe.initPattern(stack, { canNegate: true });
    proxyApplyFn(methodPath, function(context) {
        const { callArgs } = context;
        if (signature === '') {
            safe.uboLog(logPrefix, `Arguments:\n${callArgs.join('\n')}`);
            return context.reflect();
        }
        for (let i = 0; i < signatureArgs.length; i++) {
            const matcher = signatureArgs[i];
            if (matcher === undefined) { continue; }
            const targetArg = i < callArgs.length ? callArgs[i] : undefined;
            if (matcher.type === 'exact') {
                if (targetArg !== matcher.value) { return context.reflect(); }
            } else if (matcher.type === 'pattern') {
                if (typeof targetArg === 'object' && targetArg !== null) { return context.reflect(); }
                matcher.re.lastIndex = 0;
                if (safe.RegExp_test.call(matcher.re, `${targetArg}`) === false) {
                    return context.reflect();
                }
            } else if (matcher.type === 'partial') {
                if (partialMatch(targetArg, matcher.value) === false) {
                    return context.reflect();
                }
            }
        }
        if (stackNeedle.matchAll !== true) {
            const logLevel = safe.logLevel > 1 ? 'all' : '';
            if (matchesStackTraceFn(stackNeedle, logLevel) === false) {
                return context.reflect();
            }
        }
        safe.uboLog(logPrefix, 'Suppressed');
        if (how === 'prevent') { return; }
        throw new ReferenceError(getExceptionTokenFn());
    });
}

export function trustedPruneInboundObject(entryPoint = '', argPos = '', rawPrunePaths = '', rawNeedlePaths = '') {
    if (entryPoint === '') { return; }
    let context = globalThis;
    let prop = entryPoint;
    for (;;) {
        const pos = prop.indexOf('.');
        if (pos === -1) { break; }
        context = context[prop.slice(0, pos)];
        if (context instanceof Object === false) { return; }
        prop = prop.slice(pos + 1);
    }
    if (typeof context[prop] !== 'function') { return; }
    const argIndex = parseInt(argPos);
    if (isNaN(argIndex)) { return; }
    if (argIndex < 1) { return; }
    const safe = safeSelf();
    const extraArgs = safe.getExtraArgs(Array.from(arguments), 4);
    const needlePaths = [];
    if (rawPrunePaths !== '') {
        needlePaths.push(...safe.String_split.call(rawPrunePaths, / +/));
    }
    if (rawNeedlePaths !== '') {
        needlePaths.push(...safe.String_split.call(rawNeedlePaths, / +/));
    }
    const stackNeedle = safe.initPattern(extraArgs.stackToMatch || '', { canNegate: true });
    const mustProcess = root => {
        for (const needlePath of needlePaths) {
            if (objectFindOwnerFn(root, needlePath) === false) {
                return false;
            }
        }
        return true;
    };
    context[prop] = new Proxy(context[prop], {
        apply: function(target, thisArg, args) {
            const targetArg = argIndex <= args.length
                ? args[argIndex - 1]
                : undefined;
            if (targetArg instanceof Object && mustProcess(targetArg)) {
                let objBefore = targetArg;
                if (extraArgs.dontOverwrite) {
                    try {
                        objBefore = safe.JSON_parse(safe.JSON_stringify(targetArg));
                    } catch {
                        objBefore = undefined;
                    }
                }
                if (objBefore !== undefined) {
                    const objAfter = objectPruneFn(objBefore, rawPrunePaths, rawNeedlePaths, stackNeedle, extraArgs);
                    args[argIndex - 1] = objAfter || objBefore;
                }
            }
            return Reflect.apply(target, thisArg, args);
        },
    });
}

export function trustedPruneOutboundObject(propChain = '', rawPrunePaths = '', rawNeedlePaths = '') {
    if (propChain === '') { return; }
    const safe = safeSelf();
    const extraArgs = safe.getExtraArgs(Array.from(arguments), 3);
    proxyApplyFn(propChain, function(context) {
        const objBefore = context.reflect();
        if (objBefore instanceof Object === false) { return objBefore; }
        const objAfter = objectPruneFn(objBefore, rawPrunePaths, rawNeedlePaths, { matchAll: true }, extraArgs);
        if (typeof objAfter !== 'object') { return objBefore; }
        return objAfter;
    });
}

// ---------------------------------------------------------------------------
// JSON edit suite (uBO-flavored JSONPath)

export function jsonEditMakeFn(trusted, name, jsonq) {
    const safe = safeSelf();
    const jsonp = JSONPath.create(jsonq);
    if (jsonp.valid === false || (jsonp.value !== undefined && trusted !== true)) {
        safe.uboLog(safe.makeLogPrefix(name, jsonq), 'Bad JSONPath query');
        return;
    }
    return jsonp;
}

export function jsonEditFn(trusted, jsonq = '', ...args) {
    const safe = safeSelf();
    const name = `${trusted ? 'trusted-' : ''}json-edit`;
    const logPrefix = safe.makeLogPrefix(name, jsonq);
    const jsonp = jsonEditMakeFn(trusted, name, jsonq);
    if (jsonp === undefined) { return; }
    const extraArgs = safe.getExtraArgs(args);
    const reMatches = extraArgs.matches ? safe.patternToRegex(extraArgs.matches) : null;
    proxyApplyFn('JSON.parse', function(context) {
        const text = context.callArgs[0];
        const obj = context.reflect();
        if (obj === null || typeof obj !== 'object') { return obj; }
        if (reMatches !== null) {
            reMatches.lastIndex = 0;
            if (typeof text !== 'string' || reMatches.test(text) === false) { return obj; }
        }
        const objAfter = jsonp.apply(obj);
        if (objAfter === undefined) { return obj; }
        safe.uboLog(logPrefix, 'Edited');
        return objAfter;
    });
}

export function jsonEdit(...args) {
    jsonEditFn(false, ...args);
}

export function trustedJsonEdit(...args) {
    jsonEditFn(true, ...args);
}

export function jsonEditFetchResponseFn(trusted, lines, jsonq = '', ...args) {
    const safe = safeSelf();
    const name = `${trusted ? 'trusted-' : ''}json${lines ? 'l' : ''}-edit-fetch-response`;
    const logPrefix = safe.makeLogPrefix(name, jsonq);
    const jsonp = jsonEditMakeFn(trusted, name, jsonq);
    if (jsonp === undefined) { return; }
    const extraArgs = safe.getExtraArgs(args);
    const propNeedles = parsePropertiesToMatchFn(extraArgs.propsToMatch, 'url');
    proxyApplyFn('fetch', function(context) {
        const fetchArgs = context.callArgs;
        const fetchPromise = context.reflect();
        if (propNeedles.size !== 0) {
            const matched = matchObjectPropertiesFn(propNeedles, ...fetchArgsToObjectsFn(fetchArgs));
            if (matched === undefined) { return fetchPromise; }
        }
        return fetchPromise.then(responseBefore => {
            const response = responseBefore.clone();
            return response.text().then(textBefore => {
                const textAfter = jsonEditTextFn(jsonp, textBefore, lines);
                if (textAfter === undefined) { return responseBefore; }
                safe.uboLog(logPrefix, 'Edited');
                return responseFromFn(responseBefore, textAfter);
            }).catch(() => responseBefore);
        }).catch(() => fetchPromise);
    });
}

// Apply a JSONPath to a JSON (or JSON lines) text; undefined if unchanged.
export function jsonEditTextFn(jsonp, text, lines) {
    const safe = safeSelf();
    if (typeof text !== 'string') { return; }
    if (lines) {
        let modified = false;
        const out = safe.String_split.call(text, /\n/).map(line => {
            if (line.trim() === '') { return line; }
            let obj;
            try { obj = safe.JSON_parse(line); } catch { return line; }
            if (obj === null || typeof obj !== 'object') { return line; }
            const after = jsonp.apply(obj);
            if (after === undefined) { return line; }
            modified = true;
            return safe.JSON_stringify(after);
        });
        return modified ? out.join('\n') : undefined;
    }
    let obj;
    try { obj = safe.JSON_parse(text); } catch { return; }
    if (obj === null || typeof obj !== 'object') { return; }
    const after = jsonp.apply(obj);
    if (after === undefined) { return; }
    return safe.JSON_stringify(after);
}

export function jsonEditFetchResponse(...args) { jsonEditFetchResponseFn(false, false, ...args); }
export function trustedJsonEditFetchResponse(...args) { jsonEditFetchResponseFn(true, false, ...args); }
export function jsonlEditFetchResponse(...args) { jsonEditFetchResponseFn(false, true, ...args); }
export function trustedJsonlEditFetchResponse(...args) { jsonEditFetchResponseFn(true, true, ...args); }

export function jsonEditXhrResponseFn(trusted, lines, jsonq = '', ...args) {
    const safe = safeSelf();
    const name = `${trusted ? 'trusted-' : ''}json${lines ? 'l' : ''}-edit-xhr-response`;
    const logPrefix = safe.makeLogPrefix(name, jsonq);
    const jsonp = jsonEditMakeFn(trusted, name, jsonq);
    if (jsonp === undefined) { return; }
    const extraArgs = safe.getExtraArgs(args);
    const propNeedles = parsePropertiesToMatchFn(extraArgs.propsToMatch, 'url');
    const xhrInstances = new WeakMap();
    self.XMLHttpRequest = class extends self.XMLHttpRequest {
        open(method, url, ...a) {
            const xhrDetails = { method, url };
            if (propNeedles.size === 0 || matchObjectPropertiesFn(propNeedles, xhrDetails) !== undefined) {
                xhrInstances.set(this, xhrDetails);
            }
            return super.open(method, url, ...a);
        }
        get response() {
            const innerResponse = super.response;
            const xhrDetails = xhrInstances.get(this);
            if (xhrDetails === undefined || this.readyState !== 4) {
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
            let outer = innerResponse;
            if (typeof innerResponse === 'string') {
                const after = jsonEditTextFn(jsonp, innerResponse, lines);
                if (after !== undefined) {
                    outer = after;
                    safe.uboLog(logPrefix, 'Edited');
                }
            } else if (innerResponse !== null && typeof innerResponse === 'object' && lines === false) {
                const after = jsonp.apply(innerResponse);
                if (after !== undefined) {
                    outer = after;
                    safe.uboLog(logPrefix, 'Edited');
                }
            }
            return (xhrDetails.response = outer);
        }
        get responseText() {
            const response = this.response;
            return typeof response !== 'string'
                ? super.responseText
                : response;
        }
    };
}

export function jsonEditXhrResponse(...args) { jsonEditXhrResponseFn(false, false, ...args); }
export function trustedJsonEditXhrResponse(...args) { jsonEditXhrResponseFn(true, false, ...args); }
export function jsonlEditXhrResponse(...args) { jsonEditXhrResponseFn(false, true, ...args); }
export function trustedJsonlEditXhrResponse(...args) { jsonEditXhrResponseFn(true, true, ...args); }

export function jsonEditFetchRequestFn(trusted, jsonq = '', ...args) {
    const safe = safeSelf();
    const name = `${trusted ? 'trusted-' : ''}json-edit-fetch-request`;
    const logPrefix = safe.makeLogPrefix(name, jsonq);
    const jsonp = jsonEditMakeFn(trusted, name, jsonq);
    if (jsonp === undefined) { return; }
    // Accept both `propsToMatch, value` and a bare url pattern as 2nd arg
    let extraArgs = safe.getExtraArgs(args);
    if (extraArgs.propsToMatch === undefined && args.length === 1) {
        extraArgs = { propsToMatch: args[0] };
    }
    const propNeedles = parsePropertiesToMatchFn(extraArgs.propsToMatch, 'url');
    proxyApplyFn('fetch', function(context) {
        const { callArgs } = context;
        const init = callArgs[1];
        if (init instanceof Object === false || typeof init.body !== 'string') {
            return context.reflect();
        }
        if (propNeedles.size !== 0) {
            const matched = matchObjectPropertiesFn(propNeedles, ...fetchArgsToObjectsFn(callArgs));
            if (matched === undefined) { return context.reflect(); }
        }
        const after = jsonEditTextFn(jsonp, init.body, false);
        if (after !== undefined) {
            callArgs[1] = Object.assign({}, init, { body: after });
            safe.uboLog(logPrefix, 'Edited');
        }
        return context.reflect();
    });
}

export function jsonEditFetchRequest(...args) { jsonEditFetchRequestFn(false, ...args); }
export function trustedJsonEditFetchRequest(...args) { jsonEditFetchRequestFn(true, ...args); }

export function jsonEditXhrRequestFn(trusted, jsonq = '', ...args) {
    const safe = safeSelf();
    const name = `${trusted ? 'trusted-' : ''}json-edit-xhr-request`;
    const logPrefix = safe.makeLogPrefix(name, jsonq);
    const jsonp = jsonEditMakeFn(trusted, name, jsonq);
    if (jsonp === undefined) { return; }
    const extraArgs = safe.getExtraArgs(args);
    const propNeedles = parsePropertiesToMatchFn(extraArgs.propsToMatch, 'url');
    const xhrInstances = new WeakMap();
    proxyApplyFn('XMLHttpRequest.prototype.open', function(context) {
        const { thisArg, callArgs } = context;
        const [method, url] = callArgs;
        if (propNeedles.size === 0 || matchObjectPropertiesFn(propNeedles, { method, url }) !== undefined) {
            xhrInstances.set(thisArg, true);
        } else {
            xhrInstances.delete(thisArg);
        }
        return context.reflect();
    });
    proxyApplyFn('XMLHttpRequest.prototype.send', function(context) {
        const { thisArg, callArgs } = context;
        if (xhrInstances.has(thisArg) && typeof callArgs[0] === 'string') {
            const after = jsonEditTextFn(jsonp, callArgs[0], false);
            if (after !== undefined) {
                callArgs[0] = after;
                safe.uboLog(logPrefix, 'Edited');
            }
        }
        return context.reflect();
    });
}

export function jsonEditXhrRequest(...args) { jsonEditXhrRequestFn(false, ...args); }
export function trustedJsonEditXhrRequest(...args) { jsonEditXhrRequestFn(true, ...args); }

export function editInboundObjectFn(trusted = false, propChain = '', argPosRaw = '', jsonq = '') {
    if (propChain === '') { return; }
    const safe = safeSelf();
    const name = `${trusted ? 'trusted-' : ''}edit-inbound-object`;
    const logPrefix = safe.makeLogPrefix(name, propChain, jsonq);
    const jsonp = jsonEditMakeFn(trusted, name, jsonq);
    if (jsonp === undefined) { return; }
    const argPos = parseInt(argPosRaw, 10);
    if (isNaN(argPos)) { return; }
    const getArgPos = args => {
        if (Array.isArray(args) === false) { return; }
        if (argPos >= 0) {
            if (args.length <= argPos) { return; }
            return argPos;
        }
        if (args.length < -argPos) { return; }
        return args.length + argPos;
    };
    const editObj = obj => {
        let clone;
        try {
            clone = safe.JSON_parse(safe.JSON_stringify(obj));
        } catch {
        }
        if (typeof clone !== 'object' || clone === null) { return; }
        const objAfter = jsonp.apply(clone);
        if (objAfter === undefined) { return; }
        safe.uboLog(logPrefix, 'Edited');
        return objAfter;
    };
    proxyApplyFn(propChain, function(context) {
        const i = getArgPos(context.callArgs);
        if (i !== undefined) {
            const obj = editObj(context.callArgs[i]);
            if (obj) {
                context.callArgs[i] = obj;
            }
        }
        return context.reflect();
    });
}

export function editInboundObject(...args) { editInboundObjectFn(false, ...args); }
export function trustedEditInboundObject(...args) { editInboundObjectFn(true, ...args); }

export function editOutboundObjectFn(trusted = false, propChain = '', jsonq = '') {
    if (propChain === '') { return; }
    const safe = safeSelf();
    const name = `${trusted ? 'trusted-' : ''}edit-outbound-object`;
    const logPrefix = safe.makeLogPrefix(name, propChain, jsonq);
    const jsonp = jsonEditMakeFn(trusted, name, jsonq);
    if (jsonp === undefined) { return; }
    proxyApplyFn(propChain, function(context) {
        const obj = context.reflect();
        if (obj === null || typeof obj !== 'object') { return obj; }
        const objAfter = jsonp.apply(obj);
        if (objAfter === undefined) { return obj; }
        safe.uboLog(logPrefix, 'Edited');
        return objAfter;
    });
}

export function editOutboundObject(...args) { editOutboundObjectFn(false, ...args); }
export function trustedEditOutboundObject(...args) { editOutboundObjectFn(true, ...args); }

export function editThisObjectFn(trusted = false, propChain = '', jsonq = '') {
    if (propChain === '') { return; }
    const safe = safeSelf();
    const name = `${trusted ? 'trusted-' : ''}edit-this-object`;
    const logPrefix = safe.makeLogPrefix(name, propChain, jsonq);
    const jsonp = jsonEditMakeFn(trusted, name, jsonq);
    if (jsonp === undefined) { return; }
    proxyApplyFn(propChain, function(context) {
        const { thisArg } = context;
        if (thisArg !== null && typeof thisArg === 'object') {
            if (jsonp.apply(thisArg) !== undefined) {
                safe.uboLog(logPrefix, 'Edited');
            }
        }
        return context.reflect();
    });
}

export function editThisObject(...args) { editThisObjectFn(false, ...args); }
export function trustedEditThisObject(...args) { editThisObjectFn(true, ...args); }

export function editElementObjectFn(trusted = false, selector = '', jsonq = '', timeout = '') {
    if (selector === '') { return; }
    const safe = safeSelf();
    const name = `${trusted ? 'trusted-' : ''}edit-element-object`;
    const logPrefix = safe.makeLogPrefix(name, selector, jsonq);
    const jsonp = jsonEditMakeFn(trusted, name, jsonq);
    if (jsonp === undefined) { return; }
    const done = new WeakSet();
    const apply = () => {
        let elems;
        try { elems = document.querySelectorAll(selector); } catch { return; }
        for (const elem of elems) {
            if (done.has(elem)) { continue; }
            done.add(elem);
            if (jsonp.apply(elem) !== undefined) {
                safe.uboLog(logPrefix, 'Edited');
            }
        }
    };
    apply();
    const observer = new MutationObserver(apply);
    observer.observe(document, { childList: true, subtree: true });
    const ms = parseInt(timeout, 10);
    if (ms > 0) {
        safe.setTimeout(() => observer.disconnect(), ms);
    }
}

export function editElementObject(...args) { editElementObjectFn(false, ...args); }
export function trustedEditElementObject(...args) { editElementObjectFn(true, ...args); }

export function editObjectOnSetterFn(trusted = false, chain = '', jsonq = '') {
    if (chain === '') { return; }
    const safe = safeSelf();
    const name = `${trusted ? 'trusted-' : ''}edit-object-on-setter`;
    const logPrefix = safe.makeLogPrefix(name, chain, jsonq);
    const jsonp = jsonEditMakeFn(trusted, name, jsonq);
    if (jsonp === undefined) { return; }
    trapPropertySetterFn(chain, value => {
        if (value === null || typeof value !== 'object') { return; }
        const after = jsonp.apply(value);
        if (after === undefined) { return; }
        safe.uboLog(logPrefix, 'Edited');
        return after;
    });
}

export function editObjectOnSetter(...args) { editObjectOnSetterFn(false, ...args); }
export function trustedEditObjectOnSetter(...args) { editObjectOnSetterFn(true, ...args); }
