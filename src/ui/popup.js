// Toolbar popup.
import { Firewall, parseFwRules } from '../core/firewall.js';

const $ = id => document.getElementById(id);
const send = msg => chrome.runtime.sendMessage(msg);

let tab = null;
let state = null;

const fmt = n => new Intl.NumberFormat().format(n || 0);

function render() {
    if (state === null || state.ok !== true || state.hostname === '') {
        $('main').classList.add('hidden');
        $('unsupported').classList.remove('hidden');
        return;
    }
    $('hostname').textContent = state.hostname;
    $('hostname').title = state.url;
    const power = $('power');
    const on = state.trusted === false;
    power.classList.toggle('on', on);
    power.classList.toggle('off', !on);
    $('powerLabel').textContent = on ? 'Protection on' : 'Protection off (trusted site)';
    power.title = on
        ? 'Click to disable all filtering on this site'
        : 'Click to enable filtering on this site again';
    $('blocked').textContent = fmt(state.blocked);
    $('lifetime').textContent = fmt(state.lifetime);
    for (const input of document.querySelectorAll('[data-switch]')) {
        input.checked = state.siteSwitches[input.dataset.switch] === true;
    }
    $('switches').classList.toggle('disabled-section', !on);
    $('tools').querySelector('#picker').disabled = !on;
    $('tools').querySelector('#zapper').disabled = false;
    const list = $('domains');
    list.textContent = '';
    for (const [domain, count] of state.domains) {
        const li = document.createElement('li');
        const a = document.createElement('span');
        a.textContent = domain;
        const b = document.createElement('span');
        b.textContent = count;
        li.append(a, b);
        list.append(li);
    }
    $('domainCount').textContent = state.domains.length;
    renderFirewall();
}

// ---------------------------------------------------------------------------
// Dynamic filtering matrix

const FW_ROWS = [
    ['*', 'All'],
    ['image', 'Images'],
    ['3p', '3rd-party'],
    ['inline-script', 'Inline scripts'],
    ['1p-script', '1st-party scripts'],
    ['3p-script', '3rd-party scripts'],
    ['3p-frame', '3rd-party frames'],
];
let fwMenuTarget = null;
let fwRenderedKey = '';

function cellButton(fw, src, des, type) {
    const b = document.createElement('button');
    b.className = 'cell';
    const st = fw.cellState(src, des, type);
    if (st.own !== '') {
        b.classList.add(`o-${st.own}`);
        b.textContent = st.own;
    } else if (st.inherited !== '') {
        b.classList.add(`i-${st.inherited}`);
        b.textContent = st.inherited;
    } else {
        b.textContent = '·';
    }
    const scope = src === '*' ? 'all sites' : src;
    const what = des !== '*' ? des : (FW_ROWS.find(r => r[0] === type) || [, type])[1].toLowerCase();
    b.title = `${what} on ${scope}: ${st.own || (st.inherited ? `${st.inherited} (inherited)` : 'no rule')}`;
    b.dataset.src = src;
    b.dataset.des = des;
    b.dataset.type = type;
    b.dataset.own = st.own;
    return b;
}

function renderFirewall() {
    const box = $('firewall');
    if (state.fw === null || state.fw === undefined || state.trusted) {
        box.classList.add('hidden');
        return;
    }
    box.classList.remove('hidden');
    // Don't rebuild while the menu is open.
    if (fwMenuTarget !== null) { return; }
    const key = JSON.stringify([state.fw.rules, state.fw.hosts.map(h => [h.host, h.seen, h.blocked]), state.hostname]);
    if (key === fwRenderedKey) { return; }
    fwRenderedKey = key;
    const fw = new Firewall(parseFwRules(state.fw.rules).rules);
    const body = $('fwBody');
    body.textContent = '';
    const site = state.hostname;
    const row = (cls, name, countHtml, des, type) => {
        const tr = document.createElement('tr');
        tr.className = cls;
        const n = document.createElement('td');
        n.className = 'name';
        n.textContent = name;
        n.title = name;
        const c = document.createElement('td');
        c.className = 'n';
        if (countHtml) { c.append(...countHtml); }
        const g = document.createElement('td');
        g.append(cellButton(fw, '*', des, type));
        const l = document.createElement('td');
        l.append(cellButton(fw, site, des, type));
        tr.append(n, c, g, l);
        body.append(tr);
    };
    for (const [type, label] of FW_ROWS) { row('type', label, null, '*', type); }
    let first = true;
    for (const h of state.fw.hosts) {
        const count = [document.createTextNode(String(h.seen))];
        if (h.blocked) {
            const b = document.createElement('span');
            b.className = 'b';
            b.textContent = ` (${h.blocked})`;
            count.push(b);
        }
        const isSub = h.domain && h.domain !== h.host;
        row(`${first ? 'sep ' : ''}${isSub ? 'sub' : ''}`, h.host, count, h.host, '*');
        first = false;
    }
    $('fwPending').textContent = `${state.fw.pending} unsaved`;
    $('fwPending').classList.toggle('hidden', state.fw.pending === 0);
    $('fwSave').disabled = state.fw.pending === 0;
    $('fwRevert').disabled = state.fw.pending === 0;
}

function closeFwMenu() {
    fwMenuTarget = null;
    $('fwMenu').classList.add('hidden');
}

$('fwBody').addEventListener('click', ev => {
    const b = ev.target.closest('.cell');
    if (b === null) { return; }
    fwMenuTarget = b;
    const menu = $('fwMenu');
    for (const m of menu.querySelectorAll('button')) {
        m.classList.toggle('current', m.dataset.action === b.dataset.own && b.dataset.own !== '');
    }
    menu.classList.remove('hidden');
    const box = $('firewall').getBoundingClientRect();
    const r = b.getBoundingClientRect();
    const left = Math.max(0, Math.min(r.right - box.left - menu.offsetWidth, box.width - menu.offsetWidth));
    menu.style.left = `${left}px`;
    menu.style.top = `${r.bottom - box.top + 2}px`;
    menu.querySelector('button').focus();
});

$('fwMenu').addEventListener('click', async ev => {
    const m = ev.target.closest('button');
    if (m === null || fwMenuTarget === null) { return; }
    const t = fwMenuTarget;
    closeFwMenu();
    await send({ type: 'popup:fwSet', src: t.dataset.src, des: t.dataset.des, fwType: t.dataset.type, action: m.dataset.action });
    $('reloadHint').classList.remove('hidden');
    fwRenderedKey = '';
    await refresh();
});

document.addEventListener('keydown', ev => { if (ev.key === 'Escape' && fwMenuTarget !== null) { closeFwMenu(); } });
document.addEventListener('click', ev => {
    if (fwMenuTarget !== null && ev.target.closest('#fwMenu, .cell') === null) { closeFwMenu(); }
});

$('fwSave').addEventListener('click', async () => {
    await send({ type: 'popup:fwSave', hostname: state.hostname });
    fwRenderedKey = '';
    await refresh();
});

$('fwRevert').addEventListener('click', async () => {
    await send({ type: 'popup:fwRevert', hostname: state.hostname });
    $('reloadHint').classList.remove('hidden');
    fwRenderedKey = '';
    await refresh();
});

async function refresh() {
    state = await send({ type: 'popup:getState', tabId: tab.id });
    render();
}

async function init() {
    const forced = /tab=(\d+)/.exec(location.hash);
    if (forced) {
        tab = await chrome.tabs.get(Number(forced[1])).catch(() => undefined);
    } else {
        [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    }
    if (tab === undefined) { return; }
    await refresh();
    setInterval(refresh, 1500);
}

send({ type: 'popup:getAppUpdate' }).then(u => {
    if (!u?.available || u.on === false) { return; }
    $('appUpdateText').textContent = `Update available: ${u.available}`;
    $('appUpdateBtn').addEventListener('click', () => { chrome.tabs.create({ url: u.url }); window.close(); });
    $('appUpdate').classList.remove('hidden');
}).catch(() => {});

$('openDashboard').addEventListener('click', () => {
    chrome.runtime.openOptionsPage();
    window.close();
});

$('power').addEventListener('click', async () => {
    if (state === null) { return; }
    await send({ type: 'popup:setTrusted', hostname: state.hostname, trusted: state.trusted === false });
    await chrome.tabs.reload(tab.id);
    await refresh();
});

for (const input of document.querySelectorAll('[data-switch]')) {
    input.addEventListener('change', async () => {
        await send({ type: 'popup:setSwitch', hostname: state.hostname, name: input.dataset.switch, value: input.checked });
        $('reloadHint').classList.remove('hidden');
        await refresh();
    });
}

$('reload').addEventListener('click', async () => {
    await chrome.tabs.reload(tab.id);
    $('reloadHint').classList.add('hidden');
});

$('picker').addEventListener('click', async () => {
    await send({ type: 'popup:launch', what: 'picker', tabId: tab.id });
    window.close();
});

$('zapper').addEventListener('click', async () => {
    await send({ type: 'popup:launch', what: 'zapper', tabId: tab.id });
    window.close();
});

$('logger').addEventListener('click', () => {
    chrome.tabs.create({ url: chrome.runtime.getURL(`ui/logger.html#tab=${tab.id}`) });
    window.close();
});

init();
