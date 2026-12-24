// Twitch soak test: watch several live channels at once (one browser each)
// with the extension, for a while, and report ad breaks and playback health.
//   node tools/e2e/twitch-soak.mjs [--minutes=12] [--channels=a,b,c] [--count=4] [--no-ext | --ext=<other extension>]
//   node tools/e2e/twitch-soak.mjs --compare=<other extension> [--channels=a,b] [--minutes=20]
// --compare: each channel is watched at the same time with no blocker, with
// this extension and with the other extension, so that all three see the
// same ad breaks; reports seconds of ads shown per configuration.
// --proxy=<scheme://host:port>: adds a configuration "this extension + proxy"
// (Twitch playlists through the proxy), and in compare mode replaces the
// other extension unless --compare is also given.
import { launch } from './chrome.mjs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const args = process.argv.slice(2);
const opt = (name, def) => args.find(a => a.startsWith(`--${name}=`))?.slice(name.length + 3) ?? def;
const minutes = Number(opt('minutes', 12));
const count = Number(opt('count', 4));
const noExt = args.includes('--no-ext');
const EXT = opt('ext', '') || path.join(ROOT, 'dist');
const wait = ms => new Promise(r => setTimeout(r, ms));

async function topChannels(n) {
    const r = await fetch('https://gql.twitch.tv/gql', {
        method: 'POST',
        headers: { 'Client-ID': 'kimne78kx3ncx6brgo4mv6wki5h1ko', 'Content-Type': 'text/plain' },
        body: JSON.stringify({ query: 'query { streams(first: 20) { edges { node { broadcaster { login } } } } }' }),
    });
    const j = await r.json();
    return j.data.streams.edges.map(e => e.node.broadcaster.login).filter(l => l !== 'primevideo').slice(0, n);
}

async function watch(channel, ext = noExt ? null : EXT, proxy = '') {
    const browser = await launch({
        headless: true,
        pipe: true,
        enableExtensions: ext ? [ext] : undefined,
        args: ['--no-first-run', '--autoplay-policy=no-user-gesture-required', '--disable-blink-features=AutomationControlled', '--lang=en-US', '--mute-audio'],
        defaultViewport: { width: 1280, height: 800 },
    });
    const report = { channel, config: ext ? path.basename(ext) + (proxy ? '+proxy' : '') : 'none', samples: 0, adUi: 0, maxStall: 0, stalls: [], breaks: [], played: 0, restarts: [], timeline: [], error: '', events: [] };
    try {
        // Other blockers: time to load their filter lists
        await wait(ext && ext !== EXT ? 15000 : 2500);
        if (ext === EXT) {
            // This extension: no proxy, the public proxy (default), or a proxy
            const swT = await browser.waitForTarget(t => t.type() === 'service_worker' && t.url().endsWith('background/sw.js'));
            const p = await browser.newPage();
            await p.goto(`chrome-extension://${new URL(swT.url()).host}/ui/dashboard.html`);
            await p.evaluate(on => chrome.runtime.sendMessage({ type: 'dashboard:setSetting', name: 'twitchPublicProxy', value: on }), proxy === 'public');
            if (proxy && proxy !== 'public') {
                report.proxySet = await p.evaluate(v => chrome.runtime.sendMessage({ type: 'dashboard:setTwitchProxy', value: v }), proxy);
            }
            report.proxyStatus = await p.evaluate(() => chrome.runtime.sendMessage({ type: 'dashboard:getTwitchProxy' }));
            await p.close();
        }
        const page = await browser.newPage();
        await page.setUserAgent((await browser.userAgent()).replace('HeadlessChrome', 'Chrome'));
        const t0 = Date.now();
        const now = () => Math.round((Date.now() - t0) / 1000);
        page.on('console', m => {
            const text = m.text();
            const s = /\[adblocker twitch\] ad state (\{.*\})/.exec(text);
            if (s) {
                const st = JSON.parse(s[1]);
                if (st.active) {
                    const last = report.breaks[report.breaks.length - 1];
                    if (last === undefined || last.end !== undefined) {
                        report.breaks.push({ start: now(), modes: [st.mode] });
                    } else if (last.modes.includes(st.mode) === false) {
                        last.modes.push(st.mode);
                    }
                } else {
                    const last = report.breaks[report.breaks.length - 1];
                    if (last && last.end === undefined) { last.end = now(); }
                }
            }
            if (/serving (ad-free|original) session/.test(text)) { report.session = text.replace(/.*serving /, ''); }
            // Playlist health, for the causes of stalls
            if (/\[adblocker twitch\] (slow playlist|playlist request|playlists:|playlist requests too slow|media error|master error|recording|player error screen|playback stuck|nudging)/.test(text)) {
                report.events.push([now(), text.replace('[adblocker twitch] ', '')]);
            }
        });
        await page.goto('https://www.twitch.tv/', { waitUntil: 'domcontentloaded', timeout: 60000 });
        await page.evaluate(() => {
            localStorage.setItem('adblockerDebug', '1');
            localStorage.removeItem('adblockerTwitchSimulate');
        });
        await page.goto(`https://www.twitch.tv/${channel}`, { waitUntil: 'domcontentloaded', timeout: 60000 });
        let lastT = null, stallStart = null, stallDiag = null;
        while (Date.now() - t0 < minutes * 60000) {
            await wait(2000);
            const st = await page.evaluate(() => {
                const v = document.querySelector('video');
                if (v && v.paused) { v.muted = true; v.play().catch(() => {}); }
                // Mature-content gate
                const gate = document.querySelector('[data-a-target="content-classification-gate-overlay-start-watching-button"], [data-a-target="player-overlay-mature-accept"]');
                if (gate) { gate.click(); }
                let ahead = null;
                if (v) { for (let k = 0; k < v.buffered.length; k += 1) { if (v.buffered.start(k) <= v.currentTime + 0.1 && v.buffered.end(k) >= v.currentTime) { ahead = Math.round((v.buffered.end(k) - v.currentTime) * 10) / 10; } } }
                const overlay = document.querySelector('[data-a-target="player-overlay-content-gate"], .content-overlay-gate');
                return {
                    diag: v ? { ready: v.readyState, net: v.networkState, ahead, paused: v.paused, error: v.error ? v.error.code : 0, overlay: overlay ? overlay.innerText.slice(0, 120) : '' } : null,
                    t: v ? v.currentTime : null,
                    w: v ? v.videoWidth : 0,
                    adUi: !!document.querySelector('[data-a-target="video-ad-label"], [data-a-target="video-ad-countdown"], .player-ad-notice'),
                };
            }).catch(() => ({ t: null, adUi: false }));
            report.samples += 1;
            report.timeline.push([Date.now(), st.t, st.adUi ? 1 : 0, st.w || 0]);
            if (st.adUi) { report.adUi += 1; }
            if (st.t !== null && lastT !== null && st.t < lastT - 5) {
                report.restarts.push(now());   // the player started over
            }
            if (st.t !== null && lastT !== null) {
                if (st.t > lastT + 0.2) {
                    report.played += st.t - lastT;
                    if (stallStart !== null) {
                        const len = now() - stallStart;
                        if (len >= 4) { report.stalls.push({ at: stallStart, len, diag: stallDiag }); }
                        report.maxStall = Math.max(report.maxStall, len);
                        stallStart = null;
                    }
                } else if (stallStart === null && report.played > 5) {
                    stallStart = now() - 2;
                    stallDiag = st.diag;
                }
            }
            if (st.t !== null) { lastT = st.t; }
        }
        if (stallStart !== null) {
            const len = now() - stallStart;
            report.stalls.push({ at: stallStart, len, open: true, diag: stallDiag });
            report.maxStall = Math.max(report.maxStall, len);
        }
        if (ext === EXT) {
            const swT = await browser.waitForTarget(t => t.type() === 'service_worker' && t.url().endsWith('background/sw.js'));
            const p = await browser.newPage();
            await p.goto(`chrome-extension://${new URL(swT.url()).host}/ui/dashboard.html`);
            report.proxyEnd = await p.evaluate(() => chrome.runtime.sendMessage({ type: 'dashboard:getTwitchProxy' }));
            await p.close();
        }
    } catch (e) {
        report.error = e.message;
    } finally {
        await browser.close();
    }
    report.played = Math.round(report.played);
    return report;
}

const channels = opt('channels', '') ? opt('channels', '').split(',') : await topChannels(count);
const compare = opt('compare', '');
const proxyOpt = opt('proxy', '');
// --baseline: the same channels at once without a blocker and with this one
if (compare || proxyOpt || args.includes('--baseline')) {
    const cfgs = [[null, '']];
    if (args.includes('--no-plain') === false) { cfgs.push([EXT, '']); }
    if (proxyOpt) { cfgs.push([EXT, proxyOpt]); }
    if (compare) { cfgs.push([compare, '']); }
    const labels = cfgs.map(([e, p]) => (e ? path.basename(e) : 'none') + (p ? '+proxy' : ''));
    console.log(`Watching ${channels.join(', ')} for ${minutes} min, each with: ${labels.join(', ')}`);
    const jobs = [];
    let k = 0;
    for (const c of channels) {
        for (const [cfg, px] of cfgs) { const delay = k++ * 15000; jobs.push(wait(delay).then(() => watch(c, cfg, px))); }
    }
    const reps = await Promise.all(jobs);
    for (const r of reps) { const { timeline, ...rest } = r; console.log(JSON.stringify(rest)); }
    // While the no-blocker browser showed an ad, what did the others show?
    for (const c of channels) {
        const none = reps.find(r => r.channel === c && r.config === 'none');
        if (!none) { continue; }
        const adTimes = none.timeline.filter(x => x[2] === 1).map(x => x[0]);
        if (adTimes.length === 0) { console.log(`  ${c}: no ad shown to the no-blocker browser`); continue; }
        for (const r of reps.filter(r => r.channel === c && r.config !== 'none')) {
            let playing = 0, filler = 0, adUi = 0;
            for (const at of adTimes) {
                const k = r.timeline.findIndex(x => x[0] >= at - 1000);
                if (k <= 0 || k >= r.timeline.length) { continue; }
                const [, t, ad, w] = r.timeline[k];
                const prevT = r.timeline[k - 1][1];
                if (ad) { adUi += 1; }
                if (w === 640 && r.config.includes('+proxy') === false) { filler += 1; }
                else if (t !== null && prevT !== null && t > prevT + 0.5) { playing += 1; }
            }
            console.log(`  ${c}: during ${adTimes.length * 2} s of ads in the no-blocker browser, ${r.config}: stream playing ${playing * 2} s, countdown/filler ${filler * 2} s, ad UI ${adUi * 2} s`);
        }
    }
    console.log('\nSeconds of ads shown (ad UI visible, 2 s samples), playback seconds, longest stall:');
    for (const cfg of labels) {
        const rs = reps.filter(r => r.config === cfg);
        console.log(`  ${cfg.padEnd(10)} ads shown ${String(rs.reduce((n, r) => n + r.adUi * 2, 0)).padStart(4)} s   played ${rs.reduce((n, r) => n + r.played, 0)} s   longest stall ${Math.max(...rs.map(r => r.maxStall))} s   breaks handled ${rs.reduce((n, r) => n + r.breaks.length, 0)}   player restarts ${rs.reduce((n, r) => n + r.restarts.length, 0)}`);
    }
    // Stalls: total time, and the long ones with what was happening
    console.log('\nStalls of 4 s or more (stalls still open at the end, e.g. the stream ended, listed apart):');
    for (const cfg of labels) {
        const rs = reps.filter(r => r.config === cfg);
        const closed = rs.flatMap(r => r.stalls.filter(x => !x.open).map(x => ({ ...x, channel: r.channel, events: r.events })));
        const open = rs.flatMap(r => r.stalls.filter(x => x.open).map(x => `${r.channel} from ${x.at} s`));
        console.log(`  ${cfg.padEnd(10)} ${closed.length} stalls, ${closed.reduce((n, x) => n + x.len, 0)} s in all, ${closed.filter(x => x.len >= 10).length} of 10 s or more${open.length ? `; open at the end: ${open.join(', ')}` : ''}`);
        for (const x of closed.filter(x => x.len >= 8)) {
            const ev = x.events.filter(([t]) => t >= x.at - 15 && t <= x.at + x.len + 2).map(([t, m]) => `${t}s ${m}`).slice(0, 6);
            console.log(`     ${x.channel} at ${x.at} s for ${x.len} s, player ${JSON.stringify(x.diag)}${ev.length ? `\n       ${ev.join('\n       ')}` : ''}`);
        }
    }
    for (const r of reps.filter(r => r.proxyEnd)) {
        if (r.proxyEnd.source !== 'public' || r.proxyEnd.lastError) { console.log(`  ${r.channel} ${r.config}: proxy at the end ${JSON.stringify(r.proxyEnd)}`); }
    }
    process.exit(0);
}
console.log(`Watching ${channels.join(', ')} for ${minutes} min ${noExt ? '(no extension)' : `with ${path.basename(EXT)}`}`);
// Browsers are started one after the other: Chrome writes the indexed
// rulesets into the (shared) unpacked extension folder when loading it.
const reports = await Promise.all(channels.map((c, i) => wait(i * 15000).then(() => watch(c))));
let ok = true;
for (const r of reports) {
    console.log(JSON.stringify(r));
    if (r.adUi !== 0 || r.error || r.stalls.some(s => s.len > 10)) { ok = false; }
}
const breaks = reports.reduce((n, r) => n + r.breaks.length, 0);
console.log(`\n${breaks} ad break(s) seen; ad UI samples: ${reports.reduce((n, r) => n + r.adUi, 0)}; longest stall: ${Math.max(...reports.map(r => r.maxStall))}s`);
console.log(ok ? 'healthy' : 'PROBLEMS');
process.exit(ok ? 0 : 1);
