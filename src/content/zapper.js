// Element zapper: remove elements until the page is reloaded.
(() => {
'use strict';

if (globalThis.__adblockerZapper) {
    globalThis.__adblockerZapper.quit();
    return;
}

const host = document.createElement('div');
host.setAttribute('style', 'all:initial;position:fixed;inset:0;z-index:2147483647;');
const root = host.attachShadow({ mode: 'closed' });
root.innerHTML = `
<style>
:host { all: initial; }
#veil { position: fixed; inset: 0; cursor: crosshair; }
svg { position: fixed; inset: 0; width: 100%; height: 100%; pointer-events: none; }
path { fill: rgba(234,88,12,.22); stroke: #ea580c; stroke-width: 2; }
#tip {
    position: fixed; left: 50%; top: 10px; transform: translateX(-50%); padding: 5px 10px; border-radius: 6px;
    background: rgba(17,24,39,.9); color: #fff; font: 12px/1.4 system-ui, sans-serif; pointer-events: none;
}
</style>
<div id="veil"></div>
<svg><path id="hl"></path></svg>
<div id="tip">Zapper: click to remove an element · Delete removes the highlighted one · Esc or right-click to quit</div>`;
const $ = id => root.getElementById(id);
(document.documentElement || document.body).appendChild(host);

let current = null;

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

function highlight(el) {
    current = el;
    if (el === null) { $('hl').setAttribute('d', ''); return; }
    const r = el.getBoundingClientRect();
    $('hl').setAttribute('d', `M${r.left} ${r.top}h${r.width}v${r.height}h${-r.width}z`);
}

function zap() {
    if (current === null) { return; }
    current.remove();
    highlight(null);
    // Some pages lock scrolling while an overlay is shown.
    for (const el of [document.documentElement, document.body]) {
        if (el && getComputedStyle(el).overflow === 'hidden') {
            el.style.setProperty('overflow', 'auto', 'important');
        }
    }
}

function quit() {
    host.remove();
    document.removeEventListener('keydown', onKey, true);
    globalThis.__adblockerZapper = undefined;
}

function onKey(ev) {
    if (ev.key === 'Escape') { ev.preventDefault(); quit(); }
    if (ev.key === 'Delete' || ev.key === 'Backspace') { ev.preventDefault(); zap(); }
}

$('veil').addEventListener('mousemove', ev => highlight(elementAt(ev.clientX, ev.clientY)));
$('veil').addEventListener('click', ev => {
    ev.preventDefault();
    highlight(elementAt(ev.clientX, ev.clientY));
    zap();
});
$('veil').addEventListener('contextmenu', ev => { ev.preventDefault(); quit(); });
$('veil').addEventListener('wheel', () => highlight(null), { passive: true });
document.addEventListener('keydown', onKey, true);

globalThis.__adblockerZapper = { quit };
})();
