// Parts derived from uBlock Origin (https://github.com/gorhill/uBlock),
// Copyright (C) 2014-present Raymond Hill; modified for AdBlocker, 2026.
// SPDX-License-Identifier: GPL-3.0-or-later
// Cosmetic filtering content script (isolated world, all frames,
// document_start): procedural filters + generic-filter DOM surveyor.
(() => {
'use strict';

if (globalThis.__adblockerCosmetic) { return; }
globalThis.__adblockerCosmetic = true;
if (document instanceof HTMLDocument === false) { return; }

const url = location.href;
let ancestor = '';
if (/^https?:/.test(url) === false) {
    try { ancestor = location.ancestorOrigins[0] || ''; } catch { }
    if (ancestor === '') {
        try { ancestor = window.parent.location.href; } catch { }
    }
    if (/^https?:/.test(ancestor) === false) { return; }
}

const send = msg => {
    try {
        return chrome.runtime.sendMessage(msg).catch(() => undefined);
    } catch {
        return Promise.resolve(undefined);
    }
};

// Remember the target of the last context menu, for the element picker.
document.addEventListener('contextmenu', ev => {
    globalThis.__adblockerLastContextTarget = ev.target;
}, { capture: true, passive: true });

// Settings relay for the dedicated platform scripts (MAIN world).
if (/(^|\.)(youtube\.com|youtube-nocookie\.com|youtubekids\.com|twitch\.tv)$/.test(location.hostname)) {
    let cfg = null;
    const dispatch = () => {
        if (cfg === null) { return; }
        document.dispatchEvent(new CustomEvent('adblocker:config', { detail: JSON.stringify(cfg) }));
    };
    document.addEventListener('adblocker:config-request', () => {
        if (cfg !== null) { dispatch(); return; }
        send({ type: 'platform:config' }).then(r => { cfg = r || {}; dispatch(); });
    });
    send({ type: 'platform:config' }).then(r => { cfg = r || {}; dispatch(); });

    // Twitch: during a commercial break, offer to show the stream through a
    // proxy. Only a real click (isTrusted) enables it: page scripts can't.
    if (/(^|\.)twitch\.tv$/.test(location.hostname)) {
        let offer = null;
        const hide = () => { if (offer !== null) { offer.remove(); offer = null; } };
        const show = () => {
            const container = document.querySelector('.video-player__container, [data-a-target="video-player"], .video-player');
            if (container === null) { return; }
            if (offer !== null && offer.isConnected && offer.parentElement === container) { return; }
            hide();
            offer = document.createElement('div');
            offer.style.cssText = 'position:absolute;left:0;right:0;bottom:64px;display:flex;justify-content:center;z-index:2001;pointer-events:none;';
            const root = offer.attachShadow({ mode: 'closed' });
            const box = document.createElement('div');
            box.style.cssText = 'pointer-events:auto;display:flex;flex-direction:column;align-items:center;gap:6px;max-width:80%;' +
                'font:500 12.5px/1.4 system-ui,sans-serif;color:#e5e7eb;text-align:center;';
            const btn = document.createElement('button');
            btn.textContent = 'Watch the stream during ad breaks';
            btn.style.cssText = 'font:650 14px/1.2 system-ui,sans-serif;color:#fff;background:#c8232b;border:2px solid #fff;' +
                'border-radius:7px;padding:9px 16px;cursor:pointer;';
            btn.addEventListener('mouseenter', () => { btn.style.background = '#a91c23'; });
            btn.addEventListener('mouseleave', () => { btn.style.background = '#c8232b'; });
            btn.addEventListener('mousedown', () => { btn.style.background = '#8a151b'; });
            const note = document.createElement('div');
            note.style.cssText = 'background:rgba(20,20,24,.85);border-radius:6px;padding:4px 9px;';
            note.textContent = 'Uses TTV LOL PRO\'s public proxy for Twitch\'s playlist requests (encrypted: it can see that you use Twitch, not what you watch). Change it any time in AdBlocker\'s settings.';
            btn.addEventListener('click', ev => {
                if (ev.isTrusted !== true) { return; }
                btn.disabled = true;
                btn.textContent = 'Switching…';
                send({ type: 'twitch:useDefaultProxy' }).then(r => {
                    if (r && r.ok) { location.reload(); } else { btn.textContent = 'Could not enable the proxy'; }
                });
            });
            box.append(btn, note);
            root.append(box);
            container.appendChild(offer);
        };
        // Twitch playlist requests too slow: the proxy, if any, is paused.
        document.addEventListener('adblocker:twitch-slow', () => { send({ type: 'twitch:playlistSlow' }); });
        document.addEventListener('adblocker:twitch-offer', ev => {
            let s = false;
            try { s = JSON.parse(ev.detail).show === true; } catch { }
            if (s) { show(); } else { hide(); }
        });
    }
}

// ---------------------------------------------------------------------------
// Procedural cosmetic filters

const reRegexLiteral = /^\/(.+)\/([gimsu]*)$/;

const textMatcher = arg => {
    if (arg !== null && typeof arg === 'object') {
        if (arg.empty) { return s => s === ''; }
        return () => false;
    }
    const m = reRegexLiteral.exec(arg);
    if (m !== null) {
        const re = new RegExp(m[1], m[2].replace('g', ''));
        return s => re.test(s);
    }
    return s => s.includes(arg);
};

const exactMatcher = arg => {
    const m = reRegexLiteral.exec(arg);
    if (m !== null) {
        const re = new RegExp(m[1], m[2].replace('g', ''));
        return s => re.test(s);
    }
    return s => s === arg;
};

function qsaSiblings(node, selector) {
    const parent = node.parentElement;
    if (parent === null) { return []; }
    let pos = 1;
    let n = node;
    for (;;) {
        n = n.previousElementSibling;
        if (n === null) { break; }
        pos += 1;
    }
    return Array.from(parent.querySelectorAll(`:scope > :nth-child(${pos})${selector}`));
}

const watchedAttributes = new Set();
let watchAllAttributes = false;
const mediaQueries = [];

class PSelector {
    constructor(o) {
        this.selector = o.selector || '';
        this.tasks = [];
        for (const t of o.tasks || []) {
            const task = makeTask(t);
            if (task === null) { this.invalid = true; return; }
            this.tasks.push(task);
        }
    }
    prime(input) {
        const root = input || document;
        if (this.selector === '') { return [root]; }
        if (input && input !== document && input.nodeType === 1) {
            const c0 = this.selector.charAt(0);
            if (c0 === '+' || c0 === '~') { return qsaSiblings(input, this.selector); }
            if (c0 === '>') { return Array.from(input.querySelectorAll(`:scope ${this.selector}`)); }
        }
        return Array.from(root.querySelectorAll(this.selector));
    }
    exec(input) {
        let nodes = this.prime(input);
        for (const task of this.tasks) {
            if (nodes.length === 0) { break; }
            if (task.transposeAll) {
                nodes = task.transposeAll(nodes);
                continue;
            }
            const out = [];
            for (const n of nodes) { task.transpose(n, out); }
            nodes = out.length > 1 ? Array.from(new Set(out)) : out;
        }
        return nodes;
    }
}

function makeTask([op, arg]) {
    switch (op) {
    case 'has':
    case 'not': {
        const sub = new PSelector(arg);
        if (sub.invalid) { return null; }
        const want = op === 'has';
        return {
            transpose(node, out) {
                let found = false;
                try { found = sub.exec(node).length !== 0; } catch { }
                if (found === want) { out.push(node); }
            },
        };
    }
    case 'has-text': {
        const match = textMatcher(arg);
        return { transpose(node, out) { if (match(node.textContent)) { out.push(node); } } };
    }
    case 'matches-attr': {
        const nameMatch = exactMatcher(arg.name);
        const valueMatch = arg.value === undefined ? null : exactMatcher(arg.value);
        return {
            transpose(node, out) {
                if (node.nodeType !== 1) { return; }
                for (const attr of node.attributes) {
                    if (nameMatch(attr.name) === false) { continue; }
                    if (valueMatch === null || valueMatch(attr.value)) { out.push(node); return; }
                }
            },
        };
    }
    case 'matches-css':
    case 'matches-css-before':
    case 'matches-css-after': {
        const pseudo = op === 'matches-css' ? null : op === 'matches-css-before' ? '::before' : '::after';
        const name = arg.name;
        const match = exactMatcher(arg.value);
        return {
            transpose(node, out) {
                if (node.nodeType !== 1) { return; }
                const style = window.getComputedStyle(node, pseudo);
                if (style === null) { return; }
                if (match(style.getPropertyValue(name))) { out.push(node); }
            },
        };
    }
    case 'matches-media': {
        let mql;
        try { mql = window.matchMedia(arg); } catch { return null; }
        mediaQueries.push(mql);
        return { transpose(node, out) { if (mql.matches) { out.push(node); } } };
    }
    case 'matches-path': {
        const match = textMatcher(arg);
        return {
            transpose(node, out) {
                if (match(`${location.pathname}${location.search}`)) { out.push(node); }
            },
        };
    }
    case 'matches-prop': {
        const chain = arg.name.split('.');
        const valueMatch = arg.value === undefined ? null : exactMatcher(arg.value);
        return {
            transpose(node, out) {
                let v = node;
                for (const prop of chain) {
                    if (v === null || v === undefined) { return; }
                    if (prop in Object(v) === false) { return; }
                    v = v[prop];
                }
                if (valueMatch === null || valueMatch(String(v))) { out.push(node); }
            },
        };
    }
    case 'min-text-length': {
        const n = arg;
        return { transpose(node, out) { if (node.textContent.length >= n) { out.push(node); } } };
    }
    case 'others':
        return {
            transposeAll(nodes) {
                const toKeep = new Set(nodes);
                const toDiscard = new Set();
                const bodyEl = document.body;
                const htmlEl = document.documentElement;
                for (let node of nodes) {
                    while (node !== null && node !== bodyEl && node !== htmlEl) {
                        toKeep.add(node);
                        toDiscard.delete(node);
                        for (const dir of ['previousElementSibling', 'nextElementSibling']) {
                            let d = node[dir];
                            while (d !== null) {
                                if (d.localName !== 'script' && d.localName !== 'style' && toKeep.has(d) === false) {
                                    toDiscard.add(d);
                                }
                                d = d[dir];
                            }
                        }
                        node = node.parentElement;
                    }
                }
                return Array.from(toDiscard);
            },
        };
    case 'upward':
        if (typeof arg === 'number') {
            return {
                transpose(node, out) {
                    let n = node;
                    for (let i = 0; i < arg && n !== null; i++) { n = n.parentElement; }
                    if (n !== null) { out.push(n); }
                },
            };
        }
        return {
            transpose(node, out) {
                const parent = node.parentElement;
                if (parent === null) { return; }
                let n = null;
                try { n = parent.closest(arg); } catch { }
                if (n !== null) { out.push(n); }
            },
        };
    case 'watch-attr':
        if (arg.length === 0) { watchAllAttributes = true; }
        for (const a of arg) { watchedAttributes.add(a); }
        return { transpose(node, out) { out.push(node); } };
    case 'xpath':
        return {
            transpose(node, out) {
                let xpr;
                try {
                    xpr = document.evaluate(arg, node, null, XPathResult.UNORDERED_NODE_SNAPSHOT_TYPE, null);
                } catch {
                    return;
                }
                for (let i = 0; i < xpr.snapshotLength; i++) {
                    const n = xpr.snapshotItem(i);
                    if (n.nodeType === 1) { out.push(n); }
                }
            },
        };
    case 'spath': {
        const sibling = /^\s*[+~]/.test(arg) || arg.startsWith(':');
        let sel = arg;
        if (sibling === false && /^\s*>/.test(sel)) { sel = `:scope ${sel.trim()}`; }
        return {
            transpose(node, out) {
                try {
                    const nodes = sibling
                        ? qsaSiblings(node, arg)
                        : (node === document ? document.querySelectorAll(sel) : node.querySelectorAll(sel));
                    for (const n of nodes) { out.push(n); }
                } catch {
                }
            },
        };
    }
    }
    return null;
}

function startProcedural(list, hideAttr, styleAttr) {
    const filters = [];
    list.forEach((p, i) => {
        const sel = new PSelector(p);
        if (sel.invalid) { return; }
        filters.push({ sel, action: p.action, index: i });
    });
    if (filters.length === 0) { return; }
    let hidden = new Set();
    let styled = new Map();
    const run = () => {
        const nowHidden = new Set();
        const nowStyled = new Map();
        for (const f of filters) {
            let nodes;
            try {
                nodes = f.sel.exec(document);
            } catch {
                continue;
            }
            for (const node of nodes) {
                if (node.nodeType !== 1) { continue; }
                const action = f.action ? f.action[0] : 'hide';
                switch (action) {
                case 'hide':
                    nowHidden.add(node);
                    break;
                case 'remove':
                    node.remove();
                    break;
                case 'style': {
                    let s = nowStyled.get(node);
                    if (s === undefined) { nowStyled.set(node, s = new Set()); }
                    s.add(String(f.index));
                    break;
                }
                case 'remove-attr': {
                    const m = exactMatcher(f.action[1]);
                    for (const attr of Array.from(node.attributes)) {
                        if (m(attr.name)) { node.removeAttribute(attr.name); }
                    }
                    break;
                }
                case 'remove-class': {
                    const m = exactMatcher(f.action[1]);
                    for (const c of Array.from(node.classList)) {
                        if (m(c)) { node.classList.remove(c); }
                    }
                    break;
                }
                }
            }
        }
        for (const node of nowHidden) {
            if (node.hasAttribute(hideAttr) === false) { node.setAttribute(hideAttr, ''); }
        }
        for (const node of hidden) {
            if (nowHidden.has(node) === false) { node.removeAttribute(hideAttr); }
        }
        for (const [node, set] of nowStyled) {
            const v = Array.from(set).join(' ');
            if (node.getAttribute(styleAttr) !== v) { node.setAttribute(styleAttr, v); }
        }
        for (const node of styled.keys()) {
            if (nowStyled.has(node) === false) { node.removeAttribute(styleAttr); }
        }
        hidden = nowHidden;
        styled = nowStyled;
    };
    let timer;
    let lastRun = 0;
    const schedule = () => {
        if (timer !== undefined) { return; }
        const delay = Math.max(0, 100 - (Date.now() - lastRun));
        timer = setTimeout(() => {
            timer = undefined;
            lastRun = Date.now();
            observer.disconnect();
            try { run(); } finally { observe(); }
        }, delay);
    };
    const observer = new MutationObserver(mutations => {
        for (const m of mutations) {
            if (m.type === 'attributes') {
                // Ignore our own attribute changes.
                if (m.attributeName === hideAttr || m.attributeName === styleAttr) { continue; }
                schedule();
                return;
            }
            if (m.addedNodes.length !== 0 || m.removedNodes.length !== 0) {
                schedule();
                return;
            }
        }
    });
    const observe = () => {
        const opts = { childList: true, subtree: true, characterData: false };
        if (watchAllAttributes) {
            opts.attributes = true;
        } else if (watchedAttributes.size !== 0) {
            opts.attributes = true;
            opts.attributeFilter = Array.from(watchedAttributes);
        }
        observer.observe(document, opts);
    };
    for (const mql of mediaQueries) { mql.addEventListener('change', schedule); }
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', schedule, { once: true });
    }
    observe();
    schedule();
}

// ---------------------------------------------------------------------------
// Generic cosmetic filters: report class/id tokens to the service worker,
// which injects the matching generic selectors.

function startSurveyor() {
    const seen = new Set();
    let queue = [];
    let timer;
    const MAX_TOKENS = 20000;
    const add = token => {
        if (seen.has(token) || seen.size > MAX_TOKENS) { return; }
        seen.add(token);
        queue.push(token);
    };
    const scanElement = el => {
        const id = el.id;
        if (typeof id === 'string' && id !== '') { add(`#${id}`); }
        const cl = el.classList;
        if (cl !== undefined) {
            for (let i = 0; i < cl.length; i++) { add(`.${cl[i]}`); }
        }
    };
    const scanTree = root => {
        if (root === null || root.nodeType !== 1) { return; }
        scanElement(root);
        if (root.firstElementChild === null) { return; }
        for (const el of root.querySelectorAll('[id],[class]')) { scanElement(el); }
    };
    const flush = () => {
        timer = undefined;
        if (queue.length === 0) { return; }
        const tokens = queue;
        queue = [];
        send({ type: 'cosmetic:generic', url, ancestor, tokens });
    };
    const schedule = delay => {
        if (timer !== undefined) { return; }
        timer = setTimeout(flush, delay);
    };
    const observer = new MutationObserver(mutations => {
        for (const m of mutations) {
            for (const n of m.addedNodes) {
                if (n.nodeType === 1) { scanTree(n); }
            }
        }
        if (queue.length !== 0) { schedule(40); }
    });
    scanTree(document.documentElement);
    observer.observe(document, { childList: true, subtree: true });
    schedule(1);
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', () => {
            scanTree(document.documentElement);
            schedule(1);
        }, { once: true });
    }
}

// ---------------------------------------------------------------------------

send({ type: 'cosmetic:init', url, ancestor }).then(res => {
    if (res === undefined || res === null || res.enabled !== true) { return; }
    if (Array.isArray(res.procedural) && res.procedural.length !== 0) {
        startProcedural(res.procedural, res.hideAttr, res.styleAttr);
    }
    if (res.generic) {
        startSurveyor();
    }
});

})();
