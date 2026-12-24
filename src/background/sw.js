// AdBlocker service worker.
// All listeners are registered synchronously at startup (MV3 requirement).

import {
    getSettings, saveSettings, getListsInfo, hostnameFromURL, isTrustedHost,
    perSiteSwitches, DEFAULT_SETTINGS, getPSL,
} from './state.js';
import {
    syncRulesets, syncDynamicRules, allowSiteForSession, getRuleCounts, getLastError,
    getUrlskipEntries, bypassUrlskip,
} from './dnr.js';
import * as firewall from './firewall.js';
import { cloudInfo, cloudPush, cloudPull } from './cloud.js';
import { applyTwitchProxy, twitchProxyStatus, parseProxy, twitchProxyInUse, reportSlowPlaylists } from './twitch-proxy.js';
import { checkAppUpdate, appUpdateStatus } from './app-update.js';
import { FW_TYPES } from '../core/firewall.js';
import { urlskipTarget } from '../core/urlskip.js';
import * as cosmetic from './cosmetic.js';
import * as scriptlets from './scriptlets.js';
import * as popups from './popups.js';
import * as stats from './stats.js';
import * as logger from './logger.js';
import {
    getCompiledCustom, setCustomFilters, appendCustomFilter, onCustomFiltersChanged,
    refreshImportedLists, setImportedLists, importedListsStatus,
} from './custom.js';
import { normalizeHostname } from '../core/hostname.js';

// Sites whose scriptlet bundles are registered at install time, so that
// even the very first visit gets document_start injection.
const PRESEED_SITES = [
    'www.youtube.com', 'm.youtube.com', 'music.youtube.com', 'tv.youtube.com',
    'www.youtube-nocookie.com', 'www.youtubekids.com', 'www.twitch.tv', 'm.twitch.tv',
    'www.facebook.com', 'web.facebook.com', 'www.instagram.com', 'x.com', 'twitter.com',
    'www.reddit.com', 'www.google.com', 'www.bing.com', 'duckduckgo.com', 'www.yahoo.com',
    'www.amazon.com', 'www.ebay.com', 'www.linkedin.com', 'www.tiktok.com', 'www.dailymotion.com',
    'vimeo.com', 'www.cnn.com', 'www.nytimes.com', 'www.theguardian.com', 'www.bbc.com',
    'www.forbes.com', 'www.msn.com', 'news.yahoo.com', 'www.weather.com', 'www.imdb.com',
    'www.pinterest.com', 'www.tumblr.com', 'www.twitch.tv', 'kick.com', 'www.spotify.com',
    'open.spotify.com', 'www.deezer.com', 'www.fandom.com', 'www.wikihow.com', 'www.quora.com',
];

// ---------------------------------------------------------------------------
// Initialization

let initPromise = null;
async function initialize(reason) {
    const st = await chrome.storage.session.get('initialized');
    if (st.initialized && reason === 'wake') { return; }
    await chrome.storage.session.set({ initialized: true });
    await getSettings();
    await syncRulesets();
    const custom = await getCompiledCustom();
    await syncDynamicRules(custom);
    if (reason === 'install') {
        await scriptlets.preseedSites(PRESEED_SITES);
    }
    await scriptlets.syncAllRegistrations();
    await setupContextMenu();
    await applyPrivacySettings();
    await applyTwitchProxy();
    await chrome.storage.session.set({ runningBuild: await buildOnDisk() });
    chrome.alarms.create('build-check', { periodInMinutes: 30 });
    chrome.alarms.create('imported-lists', { delayInMinutes: 1, periodInMinutes: 360 });
    try {
        await chrome.action.setBadgeBackgroundColor({ color: '#5a5f66' });
        await chrome.action.setBadgeTextColor?.({ color: '#ffffff' });
    } catch {
    }
}

function ensureInit(reason = 'wake') {
    if (initPromise === null) {
        initPromise = initialize(reason).catch(e => {
            console.error('init failed', e);
            initPromise = null;
        });
    }
    return initPromise;
}

chrome.runtime.onInstalled.addListener(details => {
    initPromise = null;
    chrome.storage.session.remove('initialized').then(() => {
        ensureInit(details.reason === 'install' ? 'install' : 'update');
    });
});

chrome.runtime.onStartup.addListener(() => {
    initPromise = null;
    chrome.storage.session.remove('initialized').then(() => ensureInit('startup'));
});

// ---------------------------------------------------------------------------
// Navigation events

chrome.webNavigation.onBeforeNavigate.addListener(details => {
    ensureInit();
    scriptlets.onBeforeNavigate(details).catch(e => console.warn(e));
    popups.onBeforeNavigatePopup(details).catch(() => {});
});

async function updateIcon(tabId, url) {
    const s = await getSettings();
    const off = isTrustedHost(s, hostnameFromURL(url));
    const p = off ? 'icon-off' : 'icon';
    try {
        await chrome.action.setIcon({ tabId, path: { 16: `/icons/${p}-16.png`, 32: `/icons/${p}-32.png` } });
    } catch {
    }
}

chrome.webNavigation.onCommitted.addListener(details => {
    ensureInit();
    if (details.frameId === 0) {
        stats.onMainFrameCommitted(details);
        updateIcon(details.tabId, details.url);
    }
    cosmetic.onCommitted(details).catch(e => console.warn(e));
    scriptlets.onCommitted(details).catch(e => console.warn(e));
});

chrome.webNavigation.onCreatedNavigationTarget.addListener(details => {
    popups.onCreatedNavigationTarget(details).catch(() => {});
});

chrome.webRequest.onErrorOccurred.addListener(details => {
    stats.onErrorOccurred(details);
}, { urls: ['<all_urls>'] });

chrome.webRequest.onBeforeRequest.addListener(details => {
    stats.onBeforeRequest(details);
}, { urls: ['http://*/*', 'https://*/*', 'ws://*/*', 'wss://*/*'] });

chrome.webRequest.onBeforeRedirect.addListener(details => {
    stats.onBeforeRedirect(details);
}, { urls: ['<all_urls>'] });

stats.onStrictBlock(async details => {
    const s = await getSettings();
    if (s.strictBlocking) {
        stats.handleStrictBlock(details);
        return;
    }
    // Strict blocking disabled: let the navigation through.
    const hostname = hostnameFromURL(details.url);
    if (hostname === '' || details.tabId < 0) { return; }
    await allowSiteForSession(hostname);
    chrome.tabs.update(details.tabId, { url: details.url }).catch(() => {});
});

chrome.tabs.onRemoved.addListener(tabId => {
    stats.forgetStatsTab(tabId);
    cosmetic.forgetTab(tabId);
    popups.forgetPopupTab(tabId);
});

chrome.runtime.onConnect.addListener(port => logger.onConnect(port));

// ---------------------------------------------------------------------------
// Automatic updates: tools/update.mjs rebuilds dist/ in place (daily, as a
// scheduled task, or by hand); the extension then reloads itself to use the
// new filter lists -- at browser start, or when the user is idle.

async function buildOnDisk() {
    try {
        const r = await fetch(chrome.runtime.getURL('/build-info.json'), { cache: 'no-store' });
        return (await r.json()).buildId || '';
    } catch {
        return '';
    }
}

async function checkForNewBuild(reason) {
    const { runningBuild } = await chrome.storage.session.get('runningBuild');
    const disk = await buildOnDisk();
    if (!runningBuild || disk === '' || disk === runningBuild) { return false; }
    if (reason !== 'startup') {
        const state = await chrome.idle.queryState(300);
        if (state === 'active') { return false; }
    }
    // Only an unpacked (development) install runs from dist/.
    try {
        if ((await chrome.management.getSelf()).installType !== 'development') { return false; }
    } catch {
        return false;
    }
    console.log(`New build ${disk} (running ${runningBuild}): reloading`);
    chrome.runtime.reload();
    return true;
}

chrome.alarms.onAlarm.addListener(alarm => {
    if (alarm.name === 'build-check') { checkForNewBuild('alarm'); applyTwitchProxy(); checkAppUpdate(); }
    if (alarm.name === 'twitch-proxy-resume') { applyTwitchProxy(); }
    if (alarm.name === 'imported-lists') { refreshImportedLists(false).catch(e => console.warn('imported lists', e)); }
});
chrome.idle.onStateChanged.addListener(state => {
    if (state !== 'active') { checkForNewBuild('idle'); }
});

// ---------------------------------------------------------------------------
// Privacy settings (as in uBO's settings page)

async function applyPrivacySettings() {
    const s = await getSettings();
    const set = async (setting, value) => {
        try {
            if (setting === undefined) { return; }
            if (value === null) {
                await setting.clear({});
            } else {
                await setting.set({ value });
            }
        } catch (e) {
            console.warn('privacy setting', e.message);
        }
    };
    if (chrome.privacy === undefined) { return; }
    await set(chrome.privacy.network.networkPredictionEnabled, s.noPrefetch ? false : null);
    await set(chrome.privacy.websites.hyperlinkAuditingEnabled, s.noHyperlinkAuditing ? false : null);
    await set(chrome.privacy.network.webRTCIPHandlingPolicy, s.webrtcNoLeak ? 'disable_non_proxied_udp' : null);
}

onFirewallSync();
function onFirewallSync() {
    firewall.onFirewallChanged(async () => {
        const custom = await getCompiledCustom();
        await syncDynamicRules(custom);
    });
}

// ---------------------------------------------------------------------------
// Settings changes

onCustomFiltersChanged(async compiled => {
    await syncDynamicRules(compiled);
    cosmetic.invalidateCosmetics();
    popups.invalidatePopupFilters();
    await scriptlets.syncAllRegistrations();
});

async function applyTrustAndSwitches() {
    const custom = await getCompiledCustom();
    await syncDynamicRules(custom);
    cosmetic.invalidateCosmetics();
    await scriptlets.syncAllRegistrations();
}

async function setTrusted(hostname, trusted) {
    const s = await getSettings();
    let sites = s.trustedSites.filter(h => h !== hostname);
    if (trusted) {
        sites.push(hostname);
    } else {
        // Also remove parent-domain entries which cover this hostname.
        sites = sites.filter(h => (hostname === h || hostname.endsWith(`.${h}`)) === false);
    }
    await saveSettings({ trustedSites: Array.from(new Set(sites)).sort() });
    await applyTrustAndSwitches();
}

async function setSwitch(hostname, name, value) {
    const s = await getSettings();
    const perSite = { ...s.perSite };
    const sw = { ...(perSite[hostname] || {}) };
    if (value) { sw[name] = true; } else { delete sw[name]; }
    if (Object.keys(sw).length === 0) { delete perSite[hostname]; } else { perSite[hostname] = sw; }
    await saveSettings({ perSite });
    if (name === 'noScripting') {
        try {
            await chrome.contentSettings.javascript.set({
                primaryPattern: `*://*.${hostname}/*`,
                setting: value ? 'block' : 'allow',
            });
            if (value === false) {
                await chrome.contentSettings.javascript.clear({}).catch(() => {});
                // Re-apply remaining no-JS sites after clearing.
                for (const [h, v] of Object.entries(perSite)) {
                    if (v.noScripting) {
                        await chrome.contentSettings.javascript.set({ primaryPattern: `*://*.${h}/*`, setting: 'block' });
                    }
                }
            }
        } catch (e) {
            console.warn('contentSettings error', e.message);
        }
    }
    await applyTrustAndSwitches();
}

async function setListEnabled(changes) {
    const s = await getSettings();
    const enabledLists = { ...s.enabledLists };
    for (const [id, on] of Object.entries(changes)) { enabledLists[id] = on; }
    await saveSettings({ enabledLists });
    const r = await syncRulesets();
    await syncDynamicRules();
    cosmetic.invalidateCosmetics();
    popups.invalidatePopupFilters();
    await scriptlets.syncAllRegistrations();
    return r;
}

// ---------------------------------------------------------------------------
// Element picker / zapper

async function launchContentTool(tabId, file, extra = {}) {
    try {
        await chrome.scripting.executeScript({
            target: { tabId },
            func: opts => { globalThis.__adblockerToolOptions = opts; },
            args: [extra],
        });
        await chrome.scripting.executeScript({ target: { tabId }, files: [file] });
        return true;
    } catch (e) {
        return false;
    }
}

async function setupContextMenu() {
    try {
        await chrome.contextMenus.removeAll();
        const s = await getSettings();
        if (s.contextMenu === false) { return; }
        chrome.contextMenus.create({
            id: 'block-element',
            title: 'Block element…',
            contexts: ['page', 'image', 'video', 'audio', 'frame', 'link', 'selection'],
            documentUrlPatterns: ['http://*/*', 'https://*/*'],
        });
    } catch {
    }
}

chrome.contextMenus.onClicked.addListener((info, tab) => {
    if (info.menuItemId === 'block-element' && tab) {
        launchContentTool(tab.id, 'content/picker.js', { fromContextMenu: true });
    }
});

chrome.commands.onCommand.addListener(async (command, tab) => {
    if (tab === undefined) {
        [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    }
    if (tab === undefined) { return; }
    if (command === 'launch-picker') { launchContentTool(tab.id, 'content/picker.js'); }
    if (command === 'launch-zapper') { launchContentTool(tab.id, 'content/zapper.js'); }
});

// ---------------------------------------------------------------------------
// Messaging

async function popupState(tabId) {
    let tab;
    try { tab = await chrome.tabs.get(tabId); } catch { return { ok: false }; }
    const s = await getSettings();
    const url = tab.url || '';
    const hostname = hostnameFromURL(url);
    const st = await stats.getTabStats(tabId);
    let cosmeticStats = null;
    try { cosmeticStats = hostname ? await cosmetic.cosmeticStatsForHost(hostname) : null; } catch { }
    const domains = Object.entries(st.domains).sort((a, b) => b[1] - a[1]).slice(0, 30);
    let fw = null;
    if (s.advancedUser && hostname !== '') {
        const seen = { ...(st.seen || {}) };
        // Blocked requests are seen too (onBeforeRequest fires for them).
        const psl = await getPSL();
        const rows = new Map();
        for (const [h, n] of Object.entries(seen)) {
            const domain = psl.getDomain(h) || h;
            rows.set(h, { host: h, domain, seen: n, blocked: st.domains[h] || 0 });
        }
        // A row for each registrable domain, with the sum of its hostnames.
        for (const r of Array.from(rows.values())) {
            if (r.domain === r.host) { continue; }
            let d = rows.get(r.domain);
            if (d === undefined) {
                d = { host: r.domain, domain: r.domain, seen: 0, blocked: 0, agg: true };
                rows.set(r.domain, d);
            }
            if (d.agg) { d.seen += r.seen; d.blocked += r.blocked; }
        }
        const key = r => `${r.domain.split('.').reverse().join('.')} ${r.host === r.domain ? '' : r.host.split('.').reverse().join('.')}`;
        const hosts = Array.from(rows.values()).sort((a, b) => key(a).localeCompare(key(b)));
        fw = {
            rules: await firewall.getTemporaryText(),
            pending: await firewall.pendingChanges(hostname),
            hosts: hosts.slice(0, 150),
        };
    }
    return {
        ok: true,
        url,
        hostname,
        trusted: isTrustedHost(s, hostname),
        trustedExact: s.trustedSites.includes(hostname),
        switches: perSiteSwitches(s, hostname),
        siteSwitches: s.perSite[hostname] || {},
        blocked: st.blocked,
        domains,
        lifetime: st.lifetime,
        cosmeticStats,
        settings: { showBadge: s.showBadge, cosmeticFiltering: s.cosmeticFiltering, advancedUser: s.advancedUser },
        fw,
    };
}

async function dashboardState() {
    const s = await getSettings();
    const info = await getListsInfo();
    const counts = await getRuleCounts();
    const custom = await getCompiledCustom();
    const lists = info.lists.map(l => ({
        ...l,
        enabledNow: s.enabledLists[l.id] ?? l.enabled,
    }));
    return {
        settings: s,
        lists,
        built: info.built,
        counts,
        customErrors: custom.errors.slice(0, 200),
        imported: await importedListsStatus(),
        customStats: custom.stats,
        userScripts: scriptlets.canUseUserScripts(),
        lastError: getLastError(),
        lifetime: await stats.getLifetime(),
        version: chrome.runtime.getManifest().version,
    };
}

const handlers = {
    'cosmetic:init': (msg, sender) => cosmetic.handleInit(msg, sender),
    'cosmetic:generic': (msg, sender) => cosmetic.handleGenericTokens(msg, sender),
    'platform:config': async () => {
        const s = await getSettings();
        return {
            youtubeSkipper: s.youtubeSkipper,
            twitchBanner: s.twitchBanner,
            twitchRecording: s.twitchRecording !== false,
            twitchProxy: await twitchProxyInUse(),
        };
    },
    'popup:getState': msg => popupState(msg.tabId),
    'popup:getAppUpdate': () => appUpdateStatus(),
    'popup:setTrusted': async msg => { await setTrusted(normalizeHostname(msg.hostname), msg.trusted); return true; },
    'popup:setSwitch': async msg => { await setSwitch(normalizeHostname(msg.hostname), msg.name, msg.value); return true; },
    'popup:launch': async msg => {
        const file = msg.what === 'zapper' ? 'content/zapper.js' : 'content/picker.js';
        return launchContentTool(msg.tabId, file);
    },
    'picker:createFilter': async (msg, sender) => {
        const line = String(msg.filter || '').trim();
        if (line === '' || line.includes('\n')) { return { ok: false }; }
        await appendCustomFilter(line);
        if (sender.tab && msg.selector) {
            await cosmetic.injectSelector(sender.tab.id, sender.frameId || 0, msg.selector);
        }
        return { ok: true };
    },
    'popup:fwSet': async msg => {
        const src = normalizeHostname(String(msg.src || '')) || (msg.src === '*' ? '*' : '');
        const des = msg.des === '*' ? '*' : normalizeHostname(String(msg.des || ''));
        if (src === '' || des === '' || FW_TYPES.includes(msg.fwType) === false) { return false; }
        return firewall.setTemporaryRule(src, des, msg.fwType, String(msg.action || ''));
    },
    'logger:urlRule': async msg => {
        const src = msg.src === '*' ? '*' : normalizeHostname(String(msg.src || ''));
        const url = String(msg.url || '');
        if (src === '' || /^https?:\/\/\S+$/.test(url) === false) { return { ok: false, error: 'bad rule' }; }
        const ok = await firewall.setTemporaryRule(src, url, String(msg.fwType || '*'), String(msg.action || ''));
        return { ok };
    },
    'popup:fwSave': async msg => { await firewall.commitTemporary(normalizeHostname(String(msg.hostname || '')) || null); return true; },
    'popup:fwRevert': async msg => { await firewall.revertTemporary(normalizeHostname(String(msg.hostname || '')) || null); return true; },
    'dashboard:getRules': async () => ({
        permanent: await firewall.getPermanentText(),
        temporary: await firewall.getTemporaryText(),
        pending: await firewall.pendingChanges(null),
    }),
    'dashboard:setRules': async msg => firewall.setPermanentText(String(msg.text || '')),
    'dashboard:commitRules': async () => { await firewall.commitTemporary(null); return true; },
    'dashboard:revertRules': async () => { await firewall.revertTemporary(null); return true; },
    'urlskip:resolve': async (msg, sender) => {
        const url = String(msg.url || '');
        const custom = await getCompiledCustom();
        const s = await getSettings();
        const entries = await getUrlskipEntries(s.trustCustomFilters ? custom.urlskip || [] : []);
        const r = urlskipTarget(entries, url);
        if (r !== null) { return { target: r.target, filter: r.entry.raw }; }
        // No destination could be extracted: go to the URL itself, past the
        // redirect -- only for URLs which a urlskip filter does redirect
        // (the page is web-accessible).
        const redirected = entries.some(e => {
            try { return new RegExp(e.re, e.flags).test(url); } catch { return false; }
        });
        if (redirected && sender.tab && /^https?:/.test(url)) {
            await bypassUrlskip(sender.tab.id, url);
            return { target: url, bypass: true };
        }
        return { target: '' };
    },
    'blocked:urlskip': async msg => {
        const custom = await getCompiledCustom();
        const s = await getSettings();
        const entries = await getUrlskipEntries(s.trustCustomFilters ? custom.urlskip || [] : []);
        const r = urlskipTarget(entries, String(msg.url || ''));
        return r === null ? '' : r.target;
    },
    'dashboard:setImportedLists': async msg => setImportedLists(String(msg.text || '').split(/\s+/)),
    'dashboard:refreshImportedLists': async () => refreshImportedLists(true),
    'twitch:playlistSlow': async (msg, sender) => {
        if (!sender.tab || /^https:\/\/(www|m)\.twitch\.tv\//.test(sender.url || '') === false) { return { paused: false }; }
        return reportSlowPlaylists();
    },
    'twitch:useDefaultProxy': async (msg, sender) => {
        if (!sender.tab || /^https:\/\/(www|m)\.twitch\.tv\//.test(sender.url || '') === false) { return { ok: false }; }
        await saveSettings({ twitchPublicProxy: true });
        const r = await applyTwitchProxy();
        return { ok: r.ok && r.state === 'on' };
    },
    'dashboard:setTwitchProxy': async msg => {
        const value = String(msg.value || '').trim();
        if (value !== '' && parseProxy(value) === null) {
            return { ok: false, error: 'Use scheme://host:port with http, https, socks4 or socks5 (credentials optional: scheme://user:password@host:port).' };
        }
        await saveSettings({ twitchProxy: value });
        await chrome.storage.session.remove('twitchProxyPausedUntil');
        const r = await applyTwitchProxy();
        return { ...r, status: await twitchProxyStatus() };
    },
    'dashboard:getTwitchProxy': () => twitchProxyStatus(),
    'dashboard:getState': () => dashboardState(),
    'dashboard:getAppUpdate': () => appUpdateStatus(),
    'dashboard:checkAppUpdate': async () => { await checkAppUpdate({ force: true }); return appUpdateStatus(); },
    'dashboard:setLists': msg => setListEnabled(msg.changes || {}),
    'dashboard:setCustomFilters': async msg => {
        const c = await setCustomFilters(String(msg.text || ''), msg.trusted);
        return { errors: c.errors.slice(0, 200), stats: c.stats };
    },
    'dashboard:setTrustedSites': async msg => {
        const sites = String(msg.text || '').split(/[\s,]+/)
            .map(h => normalizeHostname(h.replace(/^\*\./, '').replace(/^https?:\/\//, '').replace(/\/.*$/, '')))
            .filter(Boolean);
        await saveSettings({ trustedSites: Array.from(new Set(sites)).sort() });
        await applyTrustAndSwitches();
        return true;
    },
    'dashboard:setSetting': async msg => {
        if (Object.hasOwn(DEFAULT_SETTINGS, msg.name) === false) { return false; }
        await saveSettings({ [msg.name]: msg.value });
        if (msg.name === 'showBadge') { stats.refreshAllBadges(); }
        if (msg.name === 'contextMenu') { await setupContextMenu(); }
        if (msg.name === 'cosmeticFiltering') { cosmetic.invalidateCosmetics(); }
        if (msg.name === 'youtube' || msg.name === 'twitch') { await scriptlets.syncAllRegistrations(); }
        if (['noPrefetch', 'noHyperlinkAuditing', 'webrtcNoLeak'].includes(msg.name)) { await applyPrivacySettings(); }
        if (msg.name === 'twitch' || msg.name === 'twitchPublicProxy') {
            await chrome.storage.session.remove('twitchProxyPausedUntil');
            await applyTwitchProxy();
        }
        if (msg.name === 'blockCspReports' || msg.name === 'trustCustomFilters') { await syncDynamicRules(await getCompiledCustom()); }
        return true;
    },
    'dashboard:export': async () => {
        const s = await getSettings();
        return {
            app: 'adblocker',
            exported: new Date().toISOString(),
            settings: s,
        };
    },
    'dashboard:cloudInfo': () => cloudInfo(),
    'dashboard:cloudPush': async () => {
        const s = await getSettings();
        const data = { app: 'adblocker', exported: new Date().toISOString(), settings: s };
        return cloudPush(data);
    },
    'dashboard:cloudPull': async () => {
        const r = await cloudPull();
        if (r.ok === false) { return r; }
        return handlers['dashboard:import']({ data: r.data });
    },
    'dashboard:import': async msg => {
        const data = msg.data;
        if (data === null || typeof data !== 'object' || data.app !== 'adblocker' || typeof data.settings !== 'object') {
            return { ok: false, error: 'Not an AdBlocker backup file' };
        }
        const clean = {};
        for (const k of Object.keys(DEFAULT_SETTINGS)) {
            if (Object.hasOwn(data.settings, k)) { clean[k] = data.settings[k]; }
        }
        await saveSettings(clean);
        await refreshImportedLists(false);
        await setCustomFilters(String(clean.customFilters || ''));
        await firewall.setPermanentText(String(clean.firewallRules || ''));
        await syncRulesets();
        await applyTrustAndSwitches();
        return { ok: true };
    },
    'dashboard:reset': async () => {
        await chrome.storage.local.clear();
        await saveSettings({ ...DEFAULT_SETTINGS });
        await firewall.setPermanentText('');
        await setCustomFilters('');
        await syncRulesets();
        await applyTrustAndSwitches();
        return { ok: true };
    },
    'dashboard:resyncScripts': async () => {
        await scriptlets.syncAllRegistrations();
        return true;
    },
    'blocked:proceed': async msg => {
        const hostname = hostnameFromURL(msg.url);
        if (hostname === '') { return false; }
        await allowSiteForSession(hostname);
        return true;
    },
};

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (msg === null || typeof msg !== 'object') { return false; }
    const handler = handlers[msg.type];
    if (handler === undefined) { return false; }
    // Only our own pages may use privileged messages.
    const fromExtensionPage = sender.url && sender.url.startsWith(chrome.runtime.getURL('/'));
    const contentAllowed = msg.type.startsWith('cosmetic:') || msg.type === 'platform:config' || msg.type === 'picker:createFilter' || msg.type === 'twitch:useDefaultProxy' || msg.type === 'twitch:playlistSlow';
    if (fromExtensionPage === false && contentAllowed === false) { return false; }
    ensureInit().then(() => handler(msg, sender)).then(
        r => sendResponse(r),
        e => { console.error(msg.type, e); sendResponse(undefined); }
    );
    return true;
});

ensureInit();
