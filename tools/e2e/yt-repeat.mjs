// YouTube: repeated fresh-browser sessions with the extension; reports every
// video load where ad data survived or an ad showed.
//   node tools/e2e/yt-repeat.mjs [--runs=6] [--secs=15] [--no-ext | --ext=<other unpacked extension>] [--chrome=<chrome.exe>] [--fresh-lists]
// --chrome: another Chrome build (e.g. 137 for classic uBO, an MV2 extension).
// --fresh-lists (classic uBO): before the videos, wait until uBO has updated
//   every enabled filter list (it starts from the lists in its package).
import { launch } from './chrome.mjs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const args = process.argv.slice(2);
const opt = (name, def) => args.find(a => a.startsWith(`--${name}=`))?.slice(name.length + 3) ?? def;
const RUNS = Number(opt('runs', 6));
const SECS = Number(opt('secs', 15));
const noExt = args.includes('--no-ext');
const EXT = opt('ext', '') || path.join(ROOT, 'dist');
const CHROME = opt('chrome', '');
const wait = ms => new Promise(r => setTimeout(r, ms));
const FRESH = args.includes('--fresh-lists');

// Classic uBO: wait until all enabled filter lists are fresh (updated).
async function waitUboLists(browser, limitMs = 300000) {
    const t0 = Date.now();
    const bg = await browser.waitForTarget(t => /^chrome-extension:\/\/[a-p]{32}\/background\.html/.test(t.url()), { timeout: 60000 });
    const page = await browser.newPage();
    await page.goto(`chrome-extension://${new URL(bg.url()).host}/3p-filters.html`);
    let st = null;
    while (Date.now() - t0 < limitMs) {
        st = await page.evaluate(async () => {
            const r = await vAPI.messaging.send('dashboard', { what: 'getLists' });
            const keys = Object.keys(r.available).filter(k => k !== 'user-filters' && r.available[k].off !== true && r.available[k].content === 'filters');
            const fresh = k => r.cache[k] && r.cache[k].obsolete !== true && r.cache[k].writeTime > Date.now() - 86400000;
            return { enabled: keys.length, fresh: keys.filter(fresh).length, updating: r.isUpdating, stale: keys.filter(k => !fresh(k)) };
        }).catch(e => ({ error: e.message }));
        if (st.enabled && st.fresh === st.enabled && st.updating === false) { break; }
        await wait(5000);
    }
    await wait(5000);   // filters reloaded after the update
    await page.close();
    return { ...st, seconds: Math.round((Date.now() - t0) / 1000) };
}
const VIDEOS = ['kJQP7kiw5Fk', 'JGwWNGJdvx8', 'OPf0YbXqDm0', '9bZkp7q19f0', 'RgKAFK5djSk', 'hT_nvWreIhg', 'fJ9rUzIMcZQ', 'YQHsXMglC9A'];

let loads = 0, withData = 0, withAd = 0, adSecondsTotal = 0, notPlaying = 0;
for (let run = 0; run < RUNS; run++) {
    const browser = await launch({
        headless: true, pipe: true,
        executablePath: CHROME || undefined,
        enableExtensions: noExt || CHROME ? undefined : [EXT],
        ignoreDefaultArgs: CHROME && !noExt ? ['--disable-extensions'] : [],
        args: ['--no-first-run', '--autoplay-policy=no-user-gesture-required', '--disable-blink-features=AutomationControlled', '--lang=en-US', '--mute-audio',
            ...(CHROME && !noExt ? [`--load-extension=${EXT}`, `--disable-extensions-except=${EXT}`,
                '--disable-features=ExtensionManifestV2Disabled,ExtensionManifestV2Unsupported,ExtensionManifestV2DeprecationWarning'] : [])],
        defaultViewport: { width: 1280, height: 800 },
    });
    try {
        if (CHROME && FRESH && !noExt) {
            const st = await waitUboLists(browser);
            console.log(`  run ${run + 1}: uBO filter lists fresh ${st.fresh}/${st.enabled} after ${st.seconds} s${st.stale && st.stale.length ? ` (stale: ${st.stale.join(', ')})` : ''}`);
        } else {
            // classic uBO loads its lists on first run; other extensions get time to start
            await wait(CHROME ? 20000 : (noExt || EXT === path.join(ROOT, 'dist') ? 3000 : 15000));
        }
        const ua = (await browser.userAgent()).replace('HeadlessChrome', 'Chrome');
        const warm = await browser.newPage();
        await warm.setUserAgent(ua);
        await warm.goto('https://www.youtube.com/', { waitUntil: 'domcontentloaded', timeout: 60000 }).catch(() => {});
        await wait(3000);
        await warm.evaluate(() => {
            const btn = Array.from(document.querySelectorAll('button')).find(b => /reject all|accept all/i.test(b.textContent));
            if (btn) { btn.click(); }
        }).catch(() => {});
        await wait(1000);
        await warm.close();
        const ids = VIDEOS.slice(run % VIDEOS.length).concat(VIDEOS).slice(0, 4);
        for (const id of ids) {
            const page = await browser.newPage();
            await page.setUserAgent(ua);
            await page.goto(`https://www.youtube.com/watch?v=${id}`, { waitUntil: 'domcontentloaded', timeout: 60000 }).catch(() => {});
            let adSeconds = 0, t0 = null, t1 = null, info = null;
            for (let i = 0; i < SECS; i++) {
                await wait(1000);
                const s = await page.evaluate(() => {
                    const p = document.querySelector('#movie_player');
                    const v = p && p.querySelector('video');
                    if (v && v.paused) { v.muted = true; v.play().catch(() => {}); }
                    let r = null;
                    try { r = p.getPlayerResponse(); } catch { }
                    const keys = o => o ? ['adPlacements', 'playerAds', 'adSlots'].filter(k => o[k] !== undefined && o[k] !== null && (!Array.isArray(o[k]) || o[k].length)) : [];
                    const d = Object.getOwnPropertyDescriptor(window, 'ytInitialPlayerResponse');
                    return {
                        ad: p ? p.classList.contains('ad-showing') : false, t: v ? v.currentTime : null,
                        initial: keys(window.ytInitialPlayerResponse), player: keys(r),
                        guards: Object.getOwnPropertyNames(window).filter(n => n.startsWith('__adbl')).length,
                        accessor: d ? (d.get ? 'accessor' : 'data') : 'absent',
                    };
                }).catch(() => null);
                if (s === null) { continue; }
                if (s.ad) { adSeconds += 1; }
                if (s.t !== null) { if (t0 === null) { t0 = s.t; } t1 = s.t; }
                if (info === null || s.initial.length || s.player.length) { info = s; }
            }
            loads += 1;
            const data = info && (info.initial.length || info.player.length);
            if (data) { withData += 1; }
            if (adSeconds) { withAd += 1; adSecondsTotal += adSeconds; }
            const played = t0 !== null ? Math.round(t1 - t0) : 0;
            if (played < SECS / 3) { notPlaying += 1; }
            if (data || adSeconds || played < SECS / 3) {
                console.log(`  run ${run + 1} ${id}: ad ${adSeconds}s, played ${played}s, ${JSON.stringify(info)}`);
            }
            await page.close();
        }
    } finally {
        await browser.close();
    }
    console.log(`run ${run + 1}/${RUNS} done`);
}
console.log(`\n${noExt ? 'Without an extension' : `With ${path.basename(EXT)}`}: ${loads} video loads, ad data present: ${withData}, ad shown: ${withAd} (${adSecondsTotal}s), not playing: ${notPlaying}`);
