// YouTube: compare ads with and without the extension, across many videos,
// mid-roll positions, the embedded player, YouTube Music and the mobile site.
//   node tools/e2e/yt-compare.mjs [--secs=20] [--only=ext|control]
import { launch as launchChrome } from './chrome.mjs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const args = process.argv.slice(2);
const opt = (name, def) => args.find(a => a.startsWith(`--${name}=`))?.slice(name.length + 3) ?? def;
const SECS = Number(opt('secs', 20));
const only = opt('only', '');
const wait = ms => new Promise(r => setTimeout(r, ms));

// Popular music videos (high ad load) + long videos found by search (mid-rolls).
const MUSIC = ['kJQP7kiw5Fk', 'JGwWNGJdvx8', 'OPf0YbXqDm0', '9bZkp7q19f0', 'RgKAFK5djSk', 'hT_nvWreIhg'];
const LONG_QUERY = 'full documentary';

// Local page embedding the player.
const server = http.createServer((req, res) => {
    const id = new URL(req.url, 'http://x').searchParams.get('v') || MUSIC[0];
    res.writeHead(200, { 'content-type': 'text/html', 'referrer-policy': 'strict-origin-when-cross-origin' });
    res.end(`<!DOCTYPE html><html><body><iframe id="yt" width="960" height="540" allow="autoplay; encrypted-media" src="https://www.youtube.com/embed/${id}?autoplay=1&mute=1"></iframe></body></html>`);
});
await new Promise(r => server.listen(0, '127.0.0.1', r));
// YouTube refuses embeds on IP-address pages: use a hostname.
const embedBase = `http://embed.test:${server.address().port}/`;

function launch(withExt, mobile = false) {
    return launchChrome({
        headless: true,
        pipe: true,
        enableExtensions: withExt ? [path.join(ROOT, 'dist')] : undefined,
        args: ['--no-first-run', '--autoplay-policy=no-user-gesture-required', '--disable-blink-features=AutomationControlled', '--lang=en-US', '--mute-audio', '--host-resolver-rules=MAP embed.test 127.0.0.1'],
        defaultViewport: mobile ? { width: 412, height: 915, isMobile: true, hasTouch: true } : { width: 1280, height: 800 },
    });
}

async function newPage(browser, mobile = false) {
    const page = await browser.newPage();
    const ua = (await browser.userAgent()).replace('HeadlessChrome', 'Chrome');
    await page.setUserAgent(mobile
        ? 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/160.0.0.0 Mobile Safari/537.36'
        : ua);
    return page;
}

async function consent(page) {
    await page.evaluate(() => {
        const btn = Array.from(document.querySelectorAll('button')).find(b => /reject all|accept all/i.test(b.textContent));
        if (btn) { btn.click(); }
    }).catch(() => {});
}

// Ad placements of the current player response: { total, pre, mid: [ms...] }
const PLACEMENTS = () => {
    const p = document.querySelector('#movie_player');
    let resp = null;
    try { resp = p && p.getPlayerResponse ? p.getPlayerResponse() : null; } catch { }
    resp = resp || window.ytInitialPlayerResponse || null;
    const out = { total: 0, pre: 0, mid: [], playerAds: 0, adSlots: 0 };
    if (resp === null) { return out; }
    for (const pl of resp.adPlacements || []) {
        out.total += 1;
        const c = pl.adPlacementRenderer && pl.adPlacementRenderer.config && pl.adPlacementRenderer.config.adPlacementConfig;
        if (!c) { continue; }
        if (c.kind === 'AD_PLACEMENT_KIND_START') { out.pre += 1; }
        if (c.kind === 'AD_PLACEMENT_KIND_MILLISECONDS' && c.adTimeOffset) { out.mid.push(Number(c.adTimeOffset.offsetStartMilliseconds)); }
    }
    out.playerAds = (resp.playerAds || []).length;
    out.adSlots = (resp.adSlots || []).length;
    return out;
};

async function observe(page, secs, frame = null) {
    const target = frame || page;
    let adSeconds = 0, t0 = null, t1 = null;
    for (let i = 0; i < secs; i++) {
        const s = await target.evaluate(() => {
            const p = document.querySelector('#movie_player, .html5-video-player');
            const v = p && p.querySelector('video');
            if (v && v.paused) { v.muted = true; v.play().catch(() => {}); }
            return { ad: p ? p.classList.contains('ad-showing') : false, t: v ? v.currentTime : null };
        }).catch(() => ({ ad: false, t: null }));
        if (s.ad) { adSeconds += 1; }
        if (s.t !== null) { if (t0 === null) { t0 = s.t; } t1 = s.t; }
        await wait(1000);
    }
    return { adSeconds, advanced: t0 !== null && t1 !== null ? Math.round(t1 - t0) : 0 };
}

async function longVideos(browser, n) {
    const page = await newPage(browser);
    await page.goto(`https://www.youtube.com/results?search_query=${encodeURIComponent(LONG_QUERY)}&sp=EgIYAg%253D%253D`, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await wait(3000);
    await consent(page);
    await wait(2000);
    const ids = await page.evaluate(() => {
        const out = [];
        for (const r of document.querySelectorAll('ytd-video-renderer')) {
            const a = r.querySelector('a[href*="watch?v="]');
            const m = /^\s*((?:\d+:)?\d+:\d\d)/.exec(r.innerText);
            if (!a || m === null) { continue; }
            const parts = m[1].split(':').map(Number);
            const secs = parts.reduce((s, x) => s * 60 + (x || 0), 0);
            if (secs >= 20 * 60) { out.push(new URL(a.href).searchParams.get('v')); }
        }
        return out;
    });
    await page.close();
    return ids.slice(0, n);
}

async function run(withExt, longIds, cues = {}) {
    const label = withExt ? 'extension' : 'control';
    const browser = await launch(withExt);
    const results = { label, videos: [], embed: null, music: null, mobile: null, cues };
    try {
        if (withExt) {
            // An installed extension has had time to set itself up: give it
            // a few seconds and one page load, like a normal session.
            await wait(3000);
            const warm = await newPage(browser);
            await warm.goto('https://www.youtube.com/', { waitUntil: 'domcontentloaded', timeout: 60000 }).catch(() => {});
            await wait(4000);
            await warm.close();
        }
        for (const id of [...MUSIC, ...longIds]) {
            const page = await newPage(browser);
            await page.goto(`https://www.youtube.com/watch?v=${id}`, { waitUntil: 'domcontentloaded', timeout: 60000 }).catch(() => {});
            await wait(2500);
            await consent(page);
            const obs = await observe(page, SECS);
            const pl = await page.evaluate(PLACEMENTS).catch(() => ({}));
            const r = { id, long: longIds.includes(id), placements: pl, ...obs };
            // Mid-roll: seek just before the first mid-roll cue (from the control run)
            const cue = (results.cues && results.cues[id]) || (pl.mid || []).find(ms => ms > 60000);
            if (r.long && cue) {
                await page.evaluate(sec => {
                    const v = document.querySelector('#movie_player video');
                    if (v) { v.currentTime = sec; }
                }, Math.max(0, cue / 1000 - 4));
                const m = await observe(page, 20);
                r.midroll = { cue: Math.round(cue / 1000), ...m };
            }
            results.videos.push(r);
            console.log(`  [${label}] ${id}${r.long ? ' (long)' : ''}: ad-showing ${r.adSeconds}s, played ${r.advanced}s, placements ${JSON.stringify(pl)}${r.midroll ? `, mid-roll@${r.midroll.cue}s: ad ${r.midroll.adSeconds}s played ${r.midroll.advanced}s` : ''}`);
            await page.close();
        }
        // Embedded player
        {
            const page = await newPage(browser);
            await page.goto(`${embedBase}?v=${MUSIC[1]}`, { waitUntil: 'load', timeout: 60000 }).catch(() => {});
            await wait(4000);
            const frame = page.frames().find(f => f.url().includes('/embed/'));
            if (frame) {
                await frame.evaluate(() => { const b = document.querySelector('.ytp-large-play-button'); if (b) { b.click(); } }).catch(() => {});
                const obs = await observe(page, SECS, frame);
                results.embed = obs;
                console.log(`  [${label}] embed: ad-showing ${obs.adSeconds}s, played ${obs.advanced}s`);
            }
            await page.close();
        }
        // YouTube Music
        {
            const page = await newPage(browser);
            await page.goto(`https://music.youtube.com/watch?v=${MUSIC[1]}`, { waitUntil: 'domcontentloaded', timeout: 60000 }).catch(() => {});
            await wait(3000);
            await consent(page);
            const obs = await observe(page, SECS);
            const pl = await page.evaluate(PLACEMENTS).catch(() => ({}));
            results.music = { ...obs, placements: pl };
            console.log(`  [${label}] music: ad-showing ${obs.adSeconds}s, played ${obs.advanced}s, placements ${JSON.stringify(pl)}`);
            await page.close();
        }
    } finally {
        await browser.close();
    }
    // Mobile site
    const mb = await launch(withExt, true);
    try {
        if (withExt) { await wait(3000); }
        const page = await newPage(mb, true);
        await page.goto(`https://m.youtube.com/watch?v=${MUSIC[1]}`, { waitUntil: 'domcontentloaded', timeout: 60000 }).catch(() => {});
        await wait(3000);
        await consent(page);
        const obs = await observe(page, SECS);
        const pl = await page.evaluate(() => {
            const r = window.ytInitialPlayerResponse;
            return r ? { total: (r.adPlacements || []).length, playerAds: (r.playerAds || []).length } : { total: -1 };
        }).catch(() => ({}));
        results.mobile = { ...obs, placements: pl };
        console.log(`  [${label}] mobile: ad-showing ${obs.adSeconds}s, played ${obs.advanced}s, placements ${JSON.stringify(pl)}`);
    } finally {
        await mb.close();
    }
    return results;
}

let longIds = [];
{
    const b = await launch(false);
    try { longIds = await longVideos(b, 3); } finally { await b.close(); }
}
console.log(`Videos: ${MUSIC.length} music videos, long videos: ${longIds.join(', ') || '(none found)'}`);
const control = only === 'ext' ? null : await run(false, longIds);
let ext = null;
if (only !== 'control') {
    // Mid-roll cue points as seen without the extension
    const cues = {};
    for (const v of control ? control.videos : []) {
        const c = (v.placements.mid || []).find(ms => ms > 60000);
        if (c) { cues[v.id] = c; }
    }
    ext = await run(true, longIds, cues);
}
server.close();

// Summary
const sum = (r, f) => r ? r.videos.reduce((n, v) => n + f(v), 0) : 0;
if (control) {
    console.log(`\nWithout the extension: ${sum(control, v => v.placements.total > 0 ? 1 : 0)}/${control.videos.length} videos with ad placements, ${sum(control, v => v.adSeconds > 0 ? 1 : 0)} showed an ad (${sum(control, v => v.adSeconds)}s), mid-roll ads seen: ${sum(control, v => v.midroll && v.midroll.adSeconds > 0 ? 1 : 0)}`);
}
if (ext) {
    const badPlay = ext.videos.filter(v => v.advanced < SECS / 3).map(v => v.id);
    console.log(`With the extension:    ${sum(ext, v => v.placements.total > 0 ? 1 : 0)}/${ext.videos.length} videos with ad placements, ${sum(ext, v => v.adSeconds > 0 ? 1 : 0)} showed an ad (${sum(ext, v => v.adSeconds)}s), mid-roll ads seen: ${sum(ext, v => v.midroll && v.midroll.adSeconds > 0 ? 1 : 0)}, not playing: ${badPlay.join(',') || 'none'}`);
    console.log(`  embed: ${JSON.stringify(ext.embed)}  music: ${JSON.stringify(ext.music)}  mobile: ${JSON.stringify(ext.mobile)}`);
}
