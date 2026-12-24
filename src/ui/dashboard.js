// Dashboard: settings, filter lists, my filters, trusted sites.
const $ = id => document.getElementById(id);
const send = msg => chrome.runtime.sendMessage(msg);
const fmt = n => new Intl.NumberFormat().format(n || 0);

let state = null;
const listChanges = {};

const GROUPS = [
    ['default', 'Built-in and uBlock Origin'],
    ['ads', 'Ads'],
    ['privacy', 'Privacy'],
    ['malware', 'Malware protection'],
    ['annoyances', 'Annoyances (cookie banners, pop-overs, etc.)'],
    ['regions', 'Regions and languages'],
];

// ---------------------------------------------------------------------------
// Tabs

function showPane(name) {
    for (const b of document.querySelectorAll('#tabs button')) {
        b.classList.toggle('active', b.dataset.pane === name);
    }
    for (const p of document.querySelectorAll('.pane')) {
        p.classList.toggle('active', p.id === `pane-${name}`);
    }
    history.replaceState(null, '', `#${name}`);
}
for (const b of document.querySelectorAll('#tabs button')) {
    b.addEventListener('click', () => showPane(b.dataset.pane));
}

// ---------------------------------------------------------------------------
// Settings

function renderSettings() {
    const s = state.settings;
    for (const el of document.querySelectorAll('[data-setting]')) {
        const v = s[el.dataset.setting];
        if (el.type === 'checkbox') { el.checked = v === true; } else { el.value = v ?? ''; }
    }
    $('userScriptsStatus').innerHTML = state.userScripts
        ? '<span class="ok">✔ User scripts API available: custom scriptlets are injected at document start.</span>'
        : 'User scripts API not available: custom scriptlets are injected on a best-effort basis.';
    $('enableUserScripts').classList.toggle('hidden', state.userScripts);
    if (state.lastError) {
        $('globalError').textContent = state.lastError;
        $('globalError').classList.remove('hidden');
    } else {
        $('globalError').classList.add('hidden');
    }
}

for (const el of document.querySelectorAll('[data-setting]')) {
    el.addEventListener('change', async () => {
        const value = el.type === 'checkbox' ? el.checked : el.value;
        await send({ type: 'dashboard:setSetting', name: el.dataset.setting, value });
        state.settings[el.dataset.setting] = value;
    });
}

$('enableUserScripts').addEventListener('click', async () => {
    try {
        const granted = await chrome.permissions.request({ permissions: ['userScripts'] });
        if (granted) {
            chrome.tabs.create({ url: `chrome://extensions/?id=${chrome.runtime.id}` });
        }
    } catch (e) {
        alert(e.message);
    }
    await send({ type: 'dashboard:resyncScripts' });
    await load();
});

// ---------------------------------------------------------------------------
// Filter lists

function renderLists() {
    const container = $('listGroups');
    container.textContent = '';
    for (const [groupId, title] of GROUPS) {
        const lists = state.lists.filter(l => l.group === groupId);
        if (lists.length === 0) { continue; }
        const group = document.createElement('div');
        group.className = 'group';
        const h = document.createElement('h3');
        const enabledCount = lists.filter(l => (listChanges[l.id] ?? l.enabledNow)).length;
        h.innerHTML = `<span></span><span class="muted small"></span>`;
        h.firstChild.textContent = title;
        h.lastChild.textContent = `${enabledCount} of ${lists.length} enabled`;
        group.append(h);
        for (const l of lists) {
            const row = document.createElement('label');
            row.className = 'list-row';
            const cb = document.createElement('input');
            cb.type = 'checkbox';
            cb.checked = listChanges[l.id] ?? l.enabledNow;
            cb.addEventListener('change', () => {
                if (cb.checked === l.enabledNow) { delete listChanges[l.id]; } else { listChanges[l.id] = cb.checked; }
                row.classList.toggle('changed', listChanges[l.id] !== undefined);
                $('applyLists').disabled = Object.keys(listChanges).length === 0;
            });
            const name = document.createElement('span');
            const n = document.createElement('span');
            n.className = 'name';
            n.textContent = l.name;
            name.append(n);
            if (l.homepage) {
                const a = document.createElement('a');
                a.href = l.homepage;
                a.target = '_blank';
                a.rel = 'noopener';
                a.textContent = 'home';
                name.append(a);
            }
            const meta = document.createElement('span');
            meta.className = 'meta';
            meta.textContent = `${fmt(l.filters)} filters · ${fmt(l.rules)} network rules`;
            row.append(cb, name, meta);
            row.classList.toggle('changed', listChanges[l.id] !== undefined);
            group.append(row);
        }
        container.append(group);
    }
    const c = state.counts;
    let summary = `${fmt(c.static)} network rules enabled`;
    if (c.dynamic) { summary += ` · ${fmt(c.dynamic)} from your filters and settings`; }
    if (typeof c.available === 'number') { summary += ` · room for ${fmt(c.available)} more`; }
    $('rulesSummary').textContent = summary;
    $('builtDate').textContent = new Date(state.built).toLocaleString();
}

$('applyLists').addEventListener('click', async () => {
    $('applyLists').disabled = true;
    const r = await send({ type: 'dashboard:setLists', changes: { ...listChanges } });
    for (const k of Object.keys(listChanges)) { delete listChanges[k]; }
    if (r && r.ok === false) { alert(r.error); }
    await load();
});

// ---------------------------------------------------------------------------
// My filters

let customSaved = '';
function renderCustom(errors, stats) {
    $('customFilters').value = state.settings.customFilters;
    customSaved = state.settings.customFilters;
    $('trustCustom').checked = state.settings.trustCustomFilters === true;
    showCustomResult(errors || state.customErrors, stats || state.customStats);
    updateCustomButtons();
}

function showCustomResult(errors, stats) {
    const box = $('customResult');
    box.textContent = '';
    if (stats && (stats.network || stats.cosmetic || stats.scriptlets)) {
        const p = document.createElement('p');
        p.className = 'muted';
        p.textContent = `Active: ${fmt(stats.network)} network rules, ${fmt(stats.cosmetic)} cosmetic filters, ${fmt(stats.scriptlets)} scriptlet filters.`;
        box.append(p);
    }
    if (errors && errors.length !== 0) {
        const p = document.createElement('p');
        p.className = 'notice';
        p.textContent = `${errors.length} filter(s) could not be used:`;
        const ul = document.createElement('ul');
        for (const e of errors.slice(0, 100)) {
            const li = document.createElement('li');
            li.textContent = `${e.line ? `line ${e.line}: ` : ''}${e.filter} — ${e.error}`;
            ul.append(li);
        }
        box.append(p, ul);
    }
}

function updateCustomButtons() {
    const dirty = $('customFilters').value !== customSaved ||
        $('trustCustom').checked !== (state.settings.trustCustomFilters === true);
    $('applyCustom').disabled = !dirty;
    $('revertCustom').disabled = !dirty;
}
$('customFilters').addEventListener('input', updateCustomButtons);
$('trustCustom').addEventListener('change', updateCustomButtons);
$('revertCustom').addEventListener('click', () => {
    $('customFilters').value = customSaved;
    $('trustCustom').checked = state.settings.trustCustomFilters === true;
    updateCustomButtons();
});
$('applyCustom').addEventListener('click', async () => {
    $('applyCustom').disabled = true;
    const r = await send({
        type: 'dashboard:setCustomFilters',
        text: $('customFilters').value,
        trusted: $('trustCustom').checked,
    });
    state.settings.customFilters = $('customFilters').value;
    state.settings.trustCustomFilters = $('trustCustom').checked;
    customSaved = state.settings.customFilters;
    showCustomResult(r.errors, r.stats);
    updateCustomButtons();
});
$('customFilters').addEventListener('keydown', ev => {
    if (ev.key === 's' && (ev.ctrlKey || ev.metaKey)) {
        ev.preventDefault();
        if ($('applyCustom').disabled === false) { $('applyCustom').click(); }
    }
});

// ---------------------------------------------------------------------------
// Trusted sites

let trustedSaved = '';
function renderTrusted() {
    trustedSaved = state.settings.trustedSites.join('\n');
    $('trustedSites').value = trustedSaved;
    updateTrustedButtons();
}
function updateTrustedButtons() {
    const dirty = $('trustedSites').value.trim() !== trustedSaved.trim();
    $('applyTrusted').disabled = !dirty;
    $('revertTrusted').disabled = !dirty;
}
$('trustedSites').addEventListener('input', updateTrustedButtons);
$('revertTrusted').addEventListener('click', () => {
    $('trustedSites').value = trustedSaved;
    updateTrustedButtons();
});
$('applyTrusted').addEventListener('click', async () => {
    await send({ type: 'dashboard:setTrustedSites', text: $('trustedSites').value });
    await load();
});

// ---------------------------------------------------------------------------
// Imported filter lists

let importedSaved = '';
function renderImported(status) {
    importedSaved = status.map(l => l.url).join('\n');
    $('importedLists').value = importedSaved;
    $('applyImported').disabled = true;
    const ul = $('importedStatus');
    ul.textContent = '';
    for (const l of status) {
        const li = document.createElement('li');
        const url = document.createElement('span');
        url.className = 'url';
        url.textContent = url.title = l.url;
        const info = document.createElement('span');
        if (l.error) {
            info.className = 'err';
            info.textContent = `error: ${l.error}`;
        } else if (l.fetched) {
            info.textContent = `${fmt(l.filters)} filters · updated ${new Date(l.fetched).toLocaleString()}`;
        } else {
            info.textContent = 'not downloaded yet';
        }
        li.append(url, info);
        ul.append(li);
    }
}
$('importedLists').addEventListener('input', () => {
    $('applyImported').disabled = $('importedLists').value.trim() === importedSaved.trim();
});
$('applyImported').addEventListener('click', async () => {
    $('applyImported').disabled = true;
    $('importedStatus').textContent = 'Downloading…';
    renderImported(await send({ type: 'dashboard:setImportedLists', text: $('importedLists').value }));
});
$('refreshImported').addEventListener('click', async () => {
    $('refreshImported').disabled = true;
    $('importedStatus').textContent = 'Downloading…';
    renderImported(await send({ type: 'dashboard:refreshImportedLists' }));
    $('refreshImported').disabled = false;
});

// ---------------------------------------------------------------------------
// My rules (dynamic filtering)

let rulesState = null;
async function loadRules() {
    rulesState = await send({ type: 'dashboard:getRules' });
    $('permRules').value = rulesState.permanent;
    $('tempRules').value = rulesState.temporary;
    $('rulesPending').textContent = rulesState.pending ? `${rulesState.pending} unsaved` : '';
    $('commitTemp').disabled = rulesState.pending === 0;
    $('revertTemp').disabled = rulesState.pending === 0;
    updateRulesButtons();
}
function updateRulesButtons() {
    const dirty = rulesState !== null && $('permRules').value.trim() !== rulesState.permanent.trim();
    $('savePerm').disabled = !dirty;
    $('revertPerm').disabled = !dirty;
}
$('permRules').addEventListener('input', updateRulesButtons);
$('revertPerm').addEventListener('click', () => {
    $('permRules').value = rulesState.permanent;
    updateRulesButtons();
});
$('savePerm').addEventListener('click', async () => {
    const r = await send({ type: 'dashboard:setRules', text: $('permRules').value });
    const box = $('rulesResult');
    box.textContent = '';
    if (r.errors.length !== 0) {
        box.className = 'small notice';
        box.textContent = `${r.errors.length} invalid line(s) ignored: ` + r.errors.slice(0, 5).map(e => `line ${e.line}: ${e.text}`).join('; ');
    } else {
        box.className = 'small ok';
        box.textContent = `${r.count} rule(s) saved.`;
    }
    await loadRules();
});
$('commitTemp').addEventListener('click', async () => {
    await send({ type: 'dashboard:commitRules' });
    await loadRules();
});
$('revertTemp').addEventListener('click', async () => {
    await send({ type: 'dashboard:revertRules' });
    await loadRules();
});

// ---------------------------------------------------------------------------
// Twitch proxy

function renderTwitchProxy(st) {
    const el = $('twitchProxyStatus');
    el.className = 'small';
    if (st.conflict) {
        el.classList.add('err-text');
        el.textContent = 'Another extension controls Chrome\'s proxy settings: disable it to use this.';
    } else if (st.configured && state.settings.twitch === false) {
        el.textContent = 'Not in use: Twitch ad blocking is off.';
    } else if (st.active) {
        el.classList.add('ok');
        el.textContent = `✔ ${st.source === 'own' ? 'Your proxy is' : 'TTV LOL PRO\'s public proxy is'} in use for Twitch's video playlists.${st.lastError ? ` Last proxy error: ${st.lastError}` : ''}`;
    } else if (st.source === 'paused') {
        el.textContent = 'Paused for a few minutes: Twitch playlists were too slow through the proxy (it is retried automatically).';
    } else if (st.source === 'checking') {
        el.textContent = 'Not used yet: checking whether this computer uses a proxy of its own (retried every 30 minutes).';
    } else if (st.source === 'system-proxy') {
        el.textContent = 'Not used: this computer uses a proxy of its own (set your own proxy above to use one anyway).';
    } else if (st.configured || st.source === 'public') {
        el.textContent = 'Set, but not active: check that no other extension controls the proxy settings.';
    } else {
        el.textContent = 'Not used (commercial breaks show the stream from its recording).';
    }
}
document.querySelector('[data-setting="twitchPublicProxy"]').addEventListener('change', () => {
    setTimeout(async () => renderTwitchProxy(await send({ type: 'dashboard:getTwitchProxy' })), 400);
});
$('saveTwitchProxy').addEventListener('click', async () => {
    const r = await send({ type: 'dashboard:setTwitchProxy', value: $('twitchProxy').value });
    if (r.ok === false && r.status === undefined) {
        $('twitchProxyStatus').className = 'small err-text';
        $('twitchProxyStatus').textContent = r.error;
        return;
    }
    state.settings.twitchProxy = $('twitchProxy').value.trim();
    renderTwitchProxy(r.status);
    if (r.ok === false) { $('twitchProxyStatus').textContent += ` ${r.error || ''}`; }
});

// ---------------------------------------------------------------------------
// Cloud storage

async function renderCloud() {
    const meta = await send({ type: 'dashboard:cloudInfo' });
    $('cloudStatus').textContent = meta
        ? `Last push: ${new Date(meta.time).toLocaleString()} (${Math.round(meta.size / 1024)} KB compressed).`
        : 'Nothing pushed yet.';
}
$('cloudPush').addEventListener('click', async () => {
    const r = await send({ type: 'dashboard:cloudPush' });
    if (r.ok) { await renderCloud(); } else { $('cloudStatus').textContent = `Push failed: ${r.error}`; }
});
$('cloudPull').addEventListener('click', async () => {
    if (confirm('Replace the current settings, filters and rules with the ones in the cloud?') === false) { return; }
    const r = await send({ type: 'dashboard:cloudPull' });
    $('cloudStatus').textContent = r.ok ? 'Settings pulled from the cloud.' : `Pull failed: ${r.error}`;
    if (r.ok) { await load(); }
});

// ---------------------------------------------------------------------------
// Backup

$('exportBtn').addEventListener('click', async () => {
    const data = await send({ type: 'dashboard:export' });
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `adblocker-backup-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 10000);
    $('backupStatus').textContent = 'Backup saved.';
});
$('importBtn').addEventListener('click', () => $('importFile').click());
$('importFile').addEventListener('change', async () => {
    const file = $('importFile').files[0];
    if (!file) { return; }
    try {
        const data = JSON.parse(await file.text());
        const r = await send({ type: 'dashboard:import', data });
        $('backupStatus').textContent = r.ok ? 'Settings restored.' : `Restore failed: ${r.error}`;
    } catch (e) {
        $('backupStatus').textContent = `Restore failed: ${e.message}`;
    }
    $('importFile').value = '';
    await load();
});
$('resetBtn').addEventListener('click', async () => {
    if (confirm('Reset all settings, your filters and trusted sites to defaults?') === false) { return; }
    await send({ type: 'dashboard:reset' });
    $('backupStatus').textContent = 'Settings reset to defaults.';
    await load();
});

// ---------------------------------------------------------------------------

async function load() {
    state = await send({ type: 'dashboard:getState' });
    renderSettings();
    renderLists();
    renderCustom();
    renderTrusted();
    renderImported(state.imported || []);
    $('twitchProxy').value = state.settings.twitchProxy || '';
    renderTwitchProxy(await send({ type: 'dashboard:getTwitchProxy' }));
    await loadRules();
    await renderCloud();
    $('version').textContent = `v${state.version}`;
    renderAppUpdate(await send({ type: 'dashboard:getAppUpdate' }));
    $('lifetime').textContent = fmt(state.lifetime);
}

function renderAppUpdate(u) {
    const when = u.checked ? new Date(u.checked).toLocaleString() : '';
    $('appUpdateStatus').textContent = u.available
        ? `Version ${u.available} is available. Run the new installer: your settings are kept.`
        : u.failed ? 'GitHub could not be reached: try again later.'
        : when ? `AdBlocker is up to date (checked ${when}).` : '';
    $('openAppUpdate').classList.toggle('hidden', !u.available);
    $('openAppUpdate').onclick = () => { chrome.tabs.create({ url: u.url }); };
}

$('checkAppUpdate').addEventListener('click', async () => {
    const b = $('checkAppUpdate');
    b.disabled = true;
    $('appUpdateStatus').textContent = 'Checking…';
    try { renderAppUpdate(await send({ type: 'dashboard:checkAppUpdate' })); } finally { b.disabled = false; }
});

const paneFromHash = () => {
    const name = location.hash.slice(1);
    if (name && document.getElementById(`pane-${name}`)) { showPane(name); }
};
window.addEventListener('hashchange', paneFromHash);
paneFromHash();
load();
