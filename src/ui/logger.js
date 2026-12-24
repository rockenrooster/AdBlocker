// Network request logger.
const $ = id => document.getElementById(id);
const MAX_ROWS = 3000;

const entries = new Map();   // requestId -> entry
const order = [];            // requestIds, oldest first
let paused = false;
const tabTitles = new Map();

const hashTab = /tab=(\d+)/.exec(location.hash);
let tabFilter = hashTab ? hashTab[1] : 'all';

const port = chrome.runtime.connect({ name: 'logger' });

function entryFor(id) {
    let e = entries.get(id);
    if (e === undefined) {
        e = { id, url: '', type: '', tabId: -1, time: Date.now(), status: 'pending', filter: '', row: null };
        entries.set(id, e);
        order.push(id);
        while (order.length > MAX_ROWS) {
            const old = entries.get(order.shift());
            entries.delete(old.id);
            if (old.row) { old.row.remove(); }
        }
    }
    return e;
}

function matchesFilters(e) {
    if (tabFilter !== 'all' && String(e.tabId) !== tabFilter) { return false; }
    const sf = $('statusFilter').value;
    if (sf === 'blocked' && e.status !== 'blocked') { return false; }
    if (sf === 'redirected' && e.status !== 'redirected' && e.status !== 'modified') { return false; }
    if (sf === 'allowed' && (e.status === 'blocked' || e.status === 'redirected')) { return false; }
    if (sf === 'filtered' && e.filter === '') { return false; }
    const tf = $('textFilter').value.trim().toLowerCase();
    if (tf !== '') {
        const hay = `${e.url} ${e.type} ${e.filter} ${e.status}`.toLowerCase();
        if (hay.includes(tf) === false) { return false; }
    }
    return true;
}

function renderEntry(e) {
    if (matchesFilters(e) === false) {
        if (e.row) { e.row.remove(); e.row = null; }
        return;
    }
    if (e.row === null) {
        e.row = document.createElement('tr');
        for (const cls of ['time', 'tab', 'type', 'status', 'url', 'filter']) {
            const td = document.createElement('td');
            td.className = cls;
            e.row.append(td);
        }
        $('rows').prepend(e.row);
        e.row.addEventListener('click', () => toggleRulePanel(e));
        e.row.title = 'Click to create a rule for this URL';
    }
    const [time, tab, type, status, url, filter] = e.row.children;
    time.textContent = new Date(e.time).toLocaleTimeString();
    tab.textContent = e.tabId >= 0 ? e.tabId : '–';
    tab.title = tabTitles.get(e.tabId) || '';
    type.textContent = e.type;
    status.textContent = e.status;
    url.textContent = e.url;
    url.title = e.url;
    filter.textContent = e.filter;
    filter.title = e.filter;
    e.row.className = e.status === 'blocked' ? 'blocked'
        : e.status === 'redirected' || e.status === 'modified' ? 'redirected'
        : e.filter !== '' ? 'allowed-rule' : '';
}

function updateCount() {
    $('count').textContent = `${entries.size} requests`;
}

port.onMessage.addListener(msg => {
    if (msg.kind === 'hello') {
        if (msg.debugAvailable === false) {
            $('hint').textContent = 'Filter names are only available when the extension is loaded unpacked (developer mode).';
            $('hint').classList.remove('hidden');
        }
        return;
    }
    if (msg.kind === 'ruleText') {
        const e = entries.get(msg.key);
        if (e && msg.filter) {
            e.filter = msg.filter;
            renderEntry(e);
        }
        return;
    }
    if (paused) { return; }
    switch (msg.kind) {
    case 'request': {
        const e = entryFor(msg.id);
        Object.assign(e, { url: msg.url, type: msg.type, tabId: msg.tabId, time: msg.time || Date.now() });
        renderEntry(e);
        break;
    }
    case 'redirect': {
        const e = entryFor(msg.id);
        e.status = msg.to.startsWith('chrome-extension://') ? 'redirected' : 'modified';
        renderEntry(e);
        break;
    }
    case 'complete': {
        const e = entryFor(msg.id);
        if (e.status === 'pending') { e.status = String(msg.status); }
        renderEntry(e);
        break;
    }
    case 'error': {
        const e = entryFor(msg.id);
        e.status = msg.error === 'net::ERR_BLOCKED_BY_CLIENT' ? 'blocked' : 'error';
        renderEntry(e);
        break;
    }
    case 'rule': {
        const e = entryFor(msg.id);
        if (e.url === '') { e.url = msg.url; e.tabId = msg.tabId; }
        port.postMessage({ what: 'resolveRule', key: msg.id, rulesetId: msg.rulesetId, ruleId: msg.ruleId, url: msg.url });
        break;
    }
    }
    updateCount();
});

function rerender() {
    $('rows').textContent = '';
    for (const id of order) {
        const e = entries.get(id);
        e.row = null;
    }
    for (const id of order) { renderEntry(entries.get(id)); }
}

async function refreshTabs() {
    const tabs = await chrome.tabs.query({});
    const sel = $('tabFilter');
    const current = tabFilter;
    sel.textContent = '';
    const all = document.createElement('option');
    all.value = 'all';
    all.textContent = 'All tabs';
    sel.append(all);
    for (const t of tabs) {
        if (t.url && t.url.startsWith(chrome.runtime.getURL(''))) { continue; }
        tabTitles.set(t.id, t.title || t.url || '');
        const o = document.createElement('option');
        o.value = String(t.id);
        o.textContent = `${t.id}: ${(t.title || t.url || '').slice(0, 60)}`;
        sel.append(o);
    }
    sel.value = current;
    if (sel.value !== current) { sel.value = 'all'; }
}

$('tabFilter').addEventListener('change', () => {
    tabFilter = $('tabFilter').value;
    rerender();
});
$('statusFilter').addEventListener('change', rerender);
$('textFilter').addEventListener('input', rerender);
$('pause').addEventListener('click', () => {
    paused = !paused;
    $('pause').textContent = paused ? 'Resume' : 'Pause';
});
$('clear').addEventListener('click', () => {
    entries.clear();
    order.length = 0;
    $('rows').textContent = '';
    updateCount();
});

refreshTabs();
setInterval(refreshTabs, 5000);

// ---------------------------------------------------------------------------
// Dynamic URL rules from the logger (as in uBO): block or allow a URL, on
// the tab's site or on all sites. Temporary until saved (popup or My rules).

const URL_TYPES = ['image', 'script', 'sub_frame', 'xmlhttprequest', 'stylesheet', 'media', 'font', 'websocket', 'ping', 'other'];
let panel = null;

async function siteOfTab(tabId) {
    try {
        const tab = await chrome.tabs.get(tabId);
        return new URL(tab.url).hostname;
    } catch {
        return '';
    }
}

async function toggleRulePanel(e) {
    if (panel !== null) {
        const same = panel.entry === e;
        panel.row.remove();
        panel = null;
        if (same) { return; }
    }
    if (/^https?:\/\//.test(e.url) === false || e.row === null) { return; }
    const site = e.tabId >= 0 ? await siteOfTab(e.tabId) : '';
    const url = e.url.replace(/[?#].*$/, '');
    const type = URL_TYPES.includes(e.type) ? e.type : '*';
    const row = document.createElement('tr');
    row.className = 'rule-panel';
    const td = document.createElement('td');
    td.colSpan = 6;
    const label = document.createElement('span');
    label.className = 'mono';
    label.textContent = `${url}  (${type === '*' ? 'any type' : type})`;
    td.append('URL rule: ', label, document.createElement('br'));
    const mk = (text, src, action, cls) => {
        const b = document.createElement('button');
        b.textContent = text;
        if (cls) { b.className = cls; }
        b.addEventListener('click', async ev => {
            ev.stopPropagation();
            const r = await chrome.runtime.sendMessage({ type: 'logger:urlRule', src, url, fwType: type, action });
            note.textContent = r && r.ok
                ? (action ? `Rule added: ${src} ${url} ${type} ${action} (temporary: save it from the popup or in My rules)` : 'Rule removed.')
                : `Could not create the rule${r && r.error ? `: ${r.error}` : ''}`;
        });
        return b;
    };
    if (site) {
        td.append(`On ${site}: `, mk('Block', site, 'block', 'r-block'), mk('Allow', site, 'allow', 'r-allow'), mk('Remove', site, ''), '  ');
    }
    td.append('On all sites: ', mk('Block', '*', 'block', 'r-block'), mk('Allow', '*', 'allow', 'r-allow'), mk('Remove', '*', ''));
    const note = document.createElement('div');
    note.className = 'muted';
    td.append(note);
    row.append(td);
    e.row.after(row);
    panel = { row, entry: e };
}
