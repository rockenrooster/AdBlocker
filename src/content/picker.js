// Element picker (isolated world, injected on demand into the top frame).
(() => {
'use strict';

if (globalThis.__adblockerPicker) {
    globalThis.__adblockerPicker.quit();
    return;
}
const options = globalThis.__adblockerToolOptions || {};
globalThis.__adblockerToolOptions = undefined;

const hostname = location.hostname;
const host = document.createElement('div');
host.setAttribute('style', 'all:initial;position:fixed;inset:0;z-index:2147483647;');
const root = host.attachShadow({ mode: 'closed' });
root.innerHTML = `
<style>
:host { all: initial; }
* { box-sizing: border-box; font: 13px/1.4 system-ui, "Segoe UI", sans-serif; }
#veil { position: fixed; inset: 0; cursor: crosshair; }
svg { position: fixed; inset: 0; width: 100%; height: 100%; pointer-events: none; }
#hover { fill: rgba(200,35,43,.18); stroke: #c8232b; stroke-width: 2; }
#preview { fill: rgba(37,99,235,.18); stroke: #2563eb; stroke-width: 1.5; }
#panel {
    position: fixed; right: 12px; bottom: 12px; width: min(520px, calc(100vw - 24px));
    max-height: calc(100vh - 24px); overflow: auto;
    background: #fff; color: #111827; border: 1px solid #9ca3af; border-radius: 10px;
    box-shadow: 0 10px 30px rgba(0,0,0,.35); padding: 10px; display: flex; flex-direction: column; gap: 8px;
}
@media (prefers-color-scheme: dark) {
    #panel { background: #1f2124; color: #f3f4f6; border-color: #4b5563; }
    textarea, .cand { background: #17181b; color: #f3f4f6; border-color: #4b5563; }
    .cand:hover { background: #2e3237; }
}
#panel.hidden, .hidden { display: none !important; }
h1 { font-size: 13px; font-weight: 700; margin: 0; display: flex; justify-content: space-between; align-items: center; }
#count { font-weight: 600; color: #c8232b; }
textarea {
    width: 100%; min-height: 54px; resize: vertical; font-family: ui-monospace, Consolas, monospace; font-size: 12px;
    border: 1px solid #9ca3af; border-radius: 6px; padding: 6px; background: #fff; color: #111827;
}
#cands { display: flex; flex-direction: column; gap: 3px; max-height: 190px; overflow: auto; }
.cand {
    display: flex; justify-content: space-between; gap: 8px; text-align: left; cursor: pointer;
    font-family: ui-monospace, Consolas, monospace; font-size: 11.5px; padding: 4px 7px;
    border: 1px solid #d1d5db; border-radius: 5px; background: #f9fafb; color: inherit;
}
.cand:hover { background: #e5e7eb; border-color: #6b7280; }
.cand:active { transform: translateY(1px); }
.cand.selected { border-color: #c8232b; box-shadow: inset 3px 0 0 #c8232b; }
.cand span:last-child { color: #6b7280; white-space: nowrap; }
.row { display: flex; align-items: center; gap: 8px; }
.row label { white-space: nowrap; }
input[type=range] { flex: 1; accent-color: #c8232b; }
.buttons { display: flex; gap: 8px; justify-content: flex-end; flex-wrap: wrap; }
button {
    padding: 6px 12px; border-radius: 6px; border: 1px solid #9ca3af; background: #f3f4f6; color: #111827;
    cursor: pointer; font-weight: 600;
}
button:hover { background: #e5e7eb; border-color: #374151; }
button:active { background: #d1d5db; transform: translateY(1px); }
button:focus-visible, .cand:focus-visible, textarea:focus-visible { outline: 2px solid #2563eb; outline-offset: 1px; }
button.primary { background: #c8232b; border-color: #c8232b; color: #fff; }
button.primary:hover { background: #a91c23; }
button.primary:active { background: #8a151b; }
.hint { font-size: 11.5px; color: #6b7280; }
#tip {
    position: fixed; left: 50%; top: 10px; transform: translateX(-50%); padding: 5px 10px; border-radius: 6px;
    background: rgba(17,24,39,.9); color: #fff; font-size: 12px; pointer-events: none;
}
</style>
<div id="veil"></div>
<svg><path id="preview"></path><path id="hover"></path></svg>
<div id="tip">Click the element to block · Esc to quit</div>
<div id="panel" class="hidden">
    <h1><span>Block element</span><span id="count"></span></h1>
    <textarea id="filter" spellcheck="false"></textarea>
    <div class="row"><label for="depth">Broader</label><input id="depth" type="range" min="0" max="0" value="0"><label for="depth">Narrower</label></div>
    <div id="cands"></div>
    <div class="hint">Pick a suggestion, or edit the filter above. Click anywhere on the page to pick another element.</div>
    <div class="buttons">
        <button id="previewBtn">Preview</button>
        <button id="pickBtn">Pick again</button>
        <button id="quitBtn">Quit</button>
        <button id="createBtn" class="primary">Create</button>
    </div>
</div>`;
const $ = id => root.getElementById(id);
(document.documentElement || document.body).appendChild(host);

let target = null;
let chain = [];
let previewing = false;
let hiddenByPreview = [];
let picking = true;

// ---------------------------------------------------------------------------
// Geometry

function rectPath(rects) {
    let d = '';
    for (const r of rects) {
        if (r.width === 0 || r.height === 0) { continue; }
        d += `M${r.left} ${r.top}h${r.width}v${r.height}h${-r.width}z`;
    }
    return d;
}

function elementAt(x, y) {
    host.style.pointerEvents = 'none';
    $('veil').style.pointerEvents = 'none';
    let el = null;
    try {
        for (const e of document.elementsFromPoint(x, y)) {
            if (e === host || e === document.documentElement || e === document.body) { continue; }
            el = e;
            break;
        }
    } finally {
        host.style.pointerEvents = '';
        $('veil').style.pointerEvents = '';
    }
    return el;
}

// ---------------------------------------------------------------------------
// Candidate generation

const looksRandom = s => /\d{4,}|[0-9a-f]{10,}|^[a-z]{1,2}\d|__[a-z0-9]{5,}$|^css-[a-z0-9]+$|^sc-[a-zA-Z]+$/i.test(s) || s.length > 40;

function cssEscape(s) { return CSS.escape(s); }

function compoundFor(el) {
    const tag = el.localName;
    const out = [];
    if (el.id && looksRandom(el.id) === false) {
        out.push(`#${cssEscape(el.id)}`);
    }
    const classes = Array.from(el.classList).filter(c => looksRandom(c) === false).slice(0, 3);
    if (classes.length !== 0) {
        out.push(`${tag}.${classes.map(cssEscape).join('.')}`);
        if (classes.length > 1) { out.push(`.${cssEscape(classes[0])}`); }
    }
    for (const attr of ['src', 'href', 'data-src']) {
        const v = el.getAttribute(attr);
        if (!v || v.startsWith('data:') || v.startsWith('javascript:')) { continue; }
        try {
            const u = new URL(v, location.href);
            const prefix = u.origin + u.pathname.split('/').slice(0, 3).join('/');
            out.push(`${tag}[${attr}^="${prefix.replace(/"/g, '\\"')}"]`);
        } catch {
        }
    }
    for (const attr of el.attributes) {
        if (/^(id|class|style|src|href)$/.test(attr.name)) { continue; }
        if (/^(data-ad|data-google|aria-label|title|name|role)/.test(attr.name) && attr.value.length < 60 && attr.value !== '') {
            out.push(`${tag}[${attr.name}="${attr.value.replace(/"/g, '\\"')}"]`);
            break;
        }
    }
    return out;
}

function nthPath(el) {
    // Path from the nearest ancestor with a stable id.
    const parts = [];
    let node = el;
    while (node && node.nodeType === 1 && node !== document.documentElement) {
        if (node.id && looksRandom(node.id) === false && node !== el) {
            parts.unshift(`#${cssEscape(node.id)}`);
            return parts.join(' > ');
        }
        let part = node.localName;
        const parent = node.parentElement;
        if (parent) {
            const same = Array.from(parent.children).filter(c => c.localName === node.localName);
            if (same.length > 1) { part += `:nth-of-type(${same.indexOf(node) + 1})`; }
        }
        parts.unshift(part);
        if (node.localName === 'body') { break; }
        node = parent;
    }
    return parts.join(' > ');
}

function count(selector) {
    try { return document.querySelectorAll(selector).length; } catch { return -1; }
}

function candidatesFor(el) {
    const out = new Map();
    for (const c of compoundFor(el)) { out.set(c, count(c)); }
    const parent = el.parentElement;
    if (parent && parent !== document.body) {
        for (const p of compoundFor(parent).slice(0, 2)) {
            for (const c of compoundFor(el).slice(0, 2)) {
                const sel = `${p} > ${c}`;
                out.set(sel, count(sel));
            }
        }
    }
    const path = nthPath(el);
    if (path) { out.set(path, count(path)); }
    return Array.from(out.entries()).filter(([, n]) => n > 0);
}

function networkCandidate(el) {
    const src = el.currentSrc || el.getAttribute('src') || (el.localName === 'object' ? el.getAttribute('data') : '');
    if (!src || /^(data|blob|javascript):/.test(src)) { return ''; }
    try {
        const u = new URL(src, location.href);
        if (/^https?:$/.test(u.protocol) === false) { return ''; }
        return `||${u.hostname}${u.pathname}${u.search ? '' : '^'}`.replace(/\*/g, '');
    } catch {
        return '';
    }
}

// ---------------------------------------------------------------------------

function currentSelector() {
    const text = $('filter').value.trim();
    const pos = text.indexOf('##');
    if (pos === -1) { return ''; }
    return text.slice(pos + 2);
}

function updateCount() {
    const text = $('filter').value.trim();
    if (text.startsWith('||')) {
        $('count').textContent = 'network filter';
        return;
    }
    const n = count(currentSelector());
    $('count').textContent = n < 0 ? 'invalid selector' : `${n} element${n === 1 ? '' : 's'}`;
    if (previewing) { applyPreview(); }
    drawPreview();
}

function drawPreview() {
    const sel = currentSelector();
    let rects = [];
    if (sel) {
        try {
            rects = Array.from(document.querySelectorAll(sel)).slice(0, 200).map(e => e.getBoundingClientRect());
        } catch {
        }
    }
    $('preview').setAttribute('d', rectPath(rects));
}

function setFilter(text) {
    $('filter').value = text;
    for (const c of root.querySelectorAll('.cand')) {
        c.classList.toggle('selected', c.dataset.filter === text);
    }
    updateCount();
}

function renderCandidates() {
    const el = chain[Number($('depth').value)] || target;
    const cands = candidatesFor(el);
    const box = $('cands');
    box.textContent = '';
    const filters = [];
    const net = networkCandidate(el);
    if (net) { filters.push([net, 'network']); }
    for (const [sel, n] of cands) { filters.push([`${hostname}##${sel}`, `${n}`]); }
    for (const [f, label] of filters) {
        const b = document.createElement('button');
        b.className = 'cand';
        b.dataset.filter = f;
        const a = document.createElement('span');
        a.textContent = f;
        const c = document.createElement('span');
        c.textContent = label === 'network' ? 'network' : `${label}×`;
        b.append(a, c);
        b.addEventListener('click', ev => { ev.stopPropagation(); setFilter(f); });
        box.append(b);
    }
    // Default: a structure-independent candidate (id, class, attribute)
    // matching few elements; positional paths break when the page changes.
    const cosmetic = filters.filter(([, n]) => n !== 'network');
    const stable = cosmetic.filter(([f]) => f.includes(':nth-of-type') === false);
    const preferred = stable.find(([, n]) => Number(n) <= 3) ||
        cosmetic.find(([, n]) => Number(n) <= 3) ||
        stable[0] || cosmetic[0] || filters[0];
    if (preferred) { setFilter(preferred[0]); }
    $('hover').setAttribute('d', rectPath([el.getBoundingClientRect()]));
}

function select(el) {
    if (el === null) { return; }
    target = el;
    chain = [];
    for (let n = el; n && n !== document.body && n !== document.documentElement; n = n.parentElement) {
        chain.push(n);
    }
    // Slider: left = broader (ancestor), right = narrower (the element).
    const depth = $('depth');
    depth.max = String(Math.max(0, chain.length - 1));
    chain.reverse();
    depth.value = depth.max;
    picking = false;
    $('tip').classList.add('hidden');
    $('panel').classList.remove('hidden');
    renderCandidates();
}

function applyPreview() {
    for (const [e, v] of hiddenByPreview) { e.style.display = v; }
    hiddenByPreview = [];
    if (previewing === false) { return; }
    try {
        for (const e of document.querySelectorAll(currentSelector())) {
            hiddenByPreview.push([e, e.style.display]);
            e.style.setProperty('display', 'none', 'important');
        }
    } catch {
    }
}

function quit() {
    previewing = false;
    applyPreview();
    host.remove();
    document.removeEventListener('keydown', onKey, true);
    window.removeEventListener('scroll', onScroll, true);
    globalThis.__adblockerPicker = undefined;
}

function onKey(ev) {
    if (ev.key === 'Escape') {
        ev.preventDefault();
        ev.stopPropagation();
        quit();
    }
}

function onScroll() {
    if (picking === false) { drawPreview(); }
}

$('veil').addEventListener('mousemove', ev => {
    if (picking === false) { return; }
    const el = elementAt(ev.clientX, ev.clientY);
    $('hover').setAttribute('d', el ? rectPath([el.getBoundingClientRect()]) : '');
});
$('veil').addEventListener('click', ev => {
    ev.preventDefault();
    ev.stopPropagation();
    select(elementAt(ev.clientX, ev.clientY));
});
$('depth').addEventListener('input', renderCandidates);
$('filter').addEventListener('input', updateCount);
$('previewBtn').addEventListener('click', () => {
    previewing = !previewing;
    $('previewBtn').textContent = previewing ? 'Unpreview' : 'Preview';
    applyPreview();
});
$('pickBtn').addEventListener('click', () => {
    picking = true;
    $('panel').classList.add('hidden');
    $('tip').classList.remove('hidden');
    $('preview').setAttribute('d', '');
});
$('quitBtn').addEventListener('click', quit);
$('createBtn').addEventListener('click', async () => {
    const filter = $('filter').value.trim();
    if (filter === '') { return; }
    const selector = filter.startsWith('||') ? '' : currentSelector();
    if (selector !== '' && count(selector) < 0) {
        $('count').textContent = 'invalid selector';
        return;
    }
    $('createBtn').disabled = true;
    try {
        await chrome.runtime.sendMessage({ type: 'picker:createFilter', filter, selector });
    } catch {
    }
    quit();
});
document.addEventListener('keydown', onKey, true);
window.addEventListener('scroll', onScroll, true);

globalThis.__adblockerPicker = { quit };

if (options.fromContextMenu && globalThis.__adblockerLastContextTarget instanceof Element) {
    select(globalThis.__adblockerLastContextTarget);
}
})();
