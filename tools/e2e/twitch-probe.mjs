// Twitch probe: watch a live channel and report ad markers in the media
// playlists the player receives.
//   node tools/e2e/twitch-probe.mjs [--no-ext] [--headful] [--channel=name] [--secs=60] [--simulate=N [--simulate-backup[=fail]]]
// --simulate=N: simulate an unavoidable ad break N seconds after playback
// starts (30 s; --simulate-length=<segments of 2 s>). The extension fills it
// from the broadcast's recording (--no-recording: with filler).
// Break modes are printed as they change.
import { launch } from './chrome.mjs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const args = process.argv.slice(2);
const noExt = args.includes('--no-ext');
const channelArg = args.find(a => a.startsWith('--channel='))?.slice(10) || '';
const secs = Number(args.find(a => a.startsWith('--secs='))?.slice(7) || 60);
const simulate = Number(args.find(a => a.startsWith('--simulate='))?.slice(11) || 0);
const simulateBackup = args.includes('--simulate-backup') ? '1' : (args.find(a => a.startsWith('--simulate-backup='))?.slice(18) || '');
const simulateLength = Number(args.find(a => a.startsWith('--simulate-length='))?.slice(18) || 0);
const noRecording = args.includes('--no-recording');
const shots = args.find(a => a.startsWith('--shots='))?.slice(8) || '';   // folder: a screenshot every 6 s
const wait = ms => new Promise(r => setTimeout(r, ms));

const browser = await launch({
    headless: args.includes('--headful') ? false : true,
    pipe: true,
    enableExtensions: noExt ? undefined : [path.resolve(ROOT, args.find(a => a.startsWith('--dist='))?.slice(7) || 'dist')],
    args: ['--no-first-run', '--autoplay-policy=no-user-gesture-required', '--disable-blink-features=AutomationControlled', '--lang=en-US'],
    defaultViewport: { width: 1280, height: 800 },
});
try {
    if (!noExt) { await wait(3000); }
    const proxyArg = args.find(a => a.startsWith('--proxy='))?.slice(8) || '';
    if (args.includes('--no-public-proxy') && !noExt) {
        const swT = await browser.waitForTarget(t => t.type() === 'service_worker' && t.url().endsWith('background/sw.js'));
        const p = await browser.newPage();
        await p.goto(`chrome-extension://${new URL(swT.url()).host}/ui/dashboard.html`);
        await p.evaluate(() => chrome.runtime.sendMessage({ type: 'dashboard:setSetting', name: 'twitchPublicProxy', value: false }));
        await p.close();
    }
    if (proxyArg && !noExt) {
        const swT = await browser.waitForTarget(t => t.type() === 'service_worker' && t.url().endsWith('background/sw.js'));
        const p = await browser.newPage();
        await p.goto(`chrome-extension://${new URL(swT.url()).host}/ui/dashboard.html`);
        console.log('proxy:', JSON.stringify(await p.evaluate(v => chrome.runtime.sendMessage({ type: 'dashboard:setTwitchProxy', value: v }), proxyArg)));
        await p.close();
    }
    const page = await browser.newPage();
    await page.setUserAgent((await browser.userAgent()).replace('HeadlessChrome', 'Chrome'));
    const cdp = await page.createCDPSession();
    await cdp.send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: false, flatten: true });
    const stats = { mediaPlaylists: 0, withAds: 0, adSegments: 0, liveSegments: 0, masters: 0 };
    const consoleLines = [];
    let tStart = Date.now();
    page.on('console', m => {
        const text = m.text();
        if (/adblocker/.test(text) === false) { return; }
        consoleLines.push(text);
        const s = /\[adblocker twitch\] ad state (\{.*\})/.exec(text);
        if (s) {
            const st = JSON.parse(s[1]);
            console.log(`  ${Math.round((Date.now() - tStart) / 1000)}s ad state: ${st.active ? `${st.mode}${st.recSoon ? ' (recording soon)' : ''}${st.mode === 'recording' ? ` ${Math.round(st.delay / 1000)} s behind live` : ''}` : 'over'}`);
        }
        if (/recording (run|unavailable|chunk unavailable|piece not)|recording \d+:/.test(text)) { console.log(`  ${Math.round((Date.now() - tStart) / 1000)}s ${text.replace('[adblocker twitch] ', '')}`); }
    });
    browser.on('targetcreated', async t => {
        if (t.type() !== 'worker') { return; }
        const w = await t.worker().catch(() => null);
        if (!w) { return; }
        w.on('console', m => { if (/adblocker/.test(m.text())) { consoleLines.push(`[worker] ${m.text()}`); } });
    });
    await page.goto('https://www.twitch.tv/', { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.evaluate((sim, simBackup, simLen, noRec) => {
        localStorage.setItem('adblockerDebug', '1');
        if (sim) { localStorage.setItem('adblockerTwitchSimulate', String(sim)); } else { localStorage.removeItem('adblockerTwitchSimulate'); }
        if (simBackup) { localStorage.setItem('adblockerTwitchSimulateBackup', simBackup); } else { localStorage.removeItem('adblockerTwitchSimulateBackup'); }
        if (simLen) { localStorage.setItem('adblockerTwitchSimulateLength', String(simLen)); } else { localStorage.removeItem('adblockerTwitchSimulateLength'); }
        if (noRec) { localStorage.setItem('adblockerTwitchNoRecording', '1'); } else { localStorage.removeItem('adblockerTwitchNoRecording'); }
    }, simulate, simulateBackup, simulateLength, noRecording);
    let channel = channelArg;
    if (channel === '') {
        await page.goto('https://www.twitch.tv/directory/all', { waitUntil: 'domcontentloaded', timeout: 60000 });
        await wait(7000);
        channel = await page.evaluate(() => {
            const a = document.querySelector('a[data-a-target="preview-card-image-link"]');
            return a ? new URL(a.href).pathname.slice(1) : '';
        });
    }
    console.log('channel:', channel);
    await page.goto(`https://www.twitch.tv/${channel}`, { waitUntil: 'domcontentloaded', timeout: 60000 });
    const t0 = Date.now();
    tStart = t0;
    let adUi = 0;
    let lastT = -1, stalls = 0;
    while (Date.now() - t0 < secs * 1000) {
        await wait(2000);
        const st = await page.evaluate(() => {
            const v = document.querySelector('video');
            if (v && v.paused) { v.muted = true; v.play().catch(() => {}); }
            const c = document.querySelector('.video-player__container, [data-a-target="video-player"], .video-player');
            return {
                t: v ? Math.round(v.currentTime) : null,
                w: v ? v.videoWidth : 0,
                banner: c ? Array.from(c.children).some(e => e.shadowRoot === null && e.style.zIndex === '2000') : false,
                adUi: !!document.querySelector('[data-a-target="video-ad-label"], [data-a-target="video-ad-countdown"], .player-ad-notice'),
                text: (document.querySelector('[data-a-target="player-overlay-content-gate"], .content-overlay-gate') || {}).textContent || '',
            };
        });
        if (shots && Math.round((Date.now() - t0) / 1000) % 6 < 2) {
            const el = await page.$('video');
            if (el) { await el.screenshot({ path: path.join(shots, `t${String(Math.round((Date.now() - t0) / 1000)).padStart(3, '0')}-w${st.w}.png`) }).catch(() => {}); }
        }
        if (st.adUi) { adUi += 1; }
        if (st.t !== null && st.t === lastT) { stalls += 1; }
        lastT = st.t;
        process.stdout.write(`  ${Math.round((Date.now() - t0) / 1000)}s t=${st.t} w=${st.w} adUi=${st.adUi}${st.banner ? ' BANNER' : ''}${st.text ? ` gate="${st.text.slice(0, 60)}"` : ''}\n`);
    }
    // Inspect what the player saw, from inside the page: fetch the playlist
    // the worker last used is not accessible; rely on console logs instead.
    console.log(JSON.stringify({ ext: !noExt, channel, adUiSamples: adUi, stalls, stats }));
    for (const l of consoleLines.slice(0, 400)) { console.log('  ', l); }
} finally {
    await browser.close();
}
