// YouTube probe: compare ad presence with and without the extension.
//   node tools/e2e/yt-probe.mjs [--no-ext] [--headful] [videoId...]
import { launch } from './chrome.mjs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const args = process.argv.slice(2);
const noExt = args.includes('--no-ext');
const videos = args.filter(a => a.startsWith('--') === false);
if (videos.length === 0) { videos.push('kJQP7kiw5Fk', 'JGwWNGJdvx8', 'OPf0YbXqDm0'); }
const wait = ms => new Promise(r => setTimeout(r, ms));

const browser = await launch({
    headless: args.includes('--headful') ? false : true,
    pipe: true,
    enableExtensions: noExt ? undefined : [path.join(ROOT, 'dist')],
    args: ['--no-first-run', '--autoplay-policy=no-user-gesture-required', '--disable-blink-features=AutomationControlled', '--lang=en-US'],
    defaultViewport: { width: 1280, height: 800 },
});
try {
    if (!noExt) { await wait(3000); }
    for (const id of videos) {
        const page = await browser.newPage();
        await page.setUserAgent((await browser.userAgent()).replace('HeadlessChrome', 'Chrome'));
        const adRequests = [];
        page.on('request', r => {
            const u = r.url();
            if (/doubleclick\.net|\/pagead\/|\/api\/stats\/ads|googlesyndication|get_midroll|\/ptracking/.test(u)) { adRequests.push(u.slice(0, 100)); }
        });
        await page.goto(`https://www.youtube.com/watch?v=${id}`, { waitUntil: 'domcontentloaded', timeout: 60000 });
        await wait(3000);
        await page.evaluate(() => {
            const btn = Array.from(document.querySelectorAll('button')).find(b => /reject all|accept all/i.test(b.textContent));
            if (btn) { btn.click(); }
        });
        let adShowing = 0;
        let first = null;
        for (let i = 0; i < (Number(process.env.SECS) || 15); i++) {
            const s = await page.evaluate(() => {
                const p = document.querySelector('#movie_player');
                const v = p && p.querySelector('video');
                if (v && v.paused) { v.muted = true; v.play().catch(() => {}); }
                let resp = null;
                try { resp = p && p.getPlayerResponse ? p.getPlayerResponse() : null; } catch { }
                const adKeys = o => o ? Object.keys(o).filter(k => /^(adPlacements|playerAds|adSlots)$/.test(k) && o[k] !== undefined && o[k] !== null) : 'none';
                let ua = '';
                try { ua = window.ytcfg.data_.INNERTUBE_CONTEXT.client.userAgent.replace(/^.*?\(/, '(').slice(0, 60); } catch { }
                let stats = '';
                try { stats = (p.getStatsForNerds().debug_info || '').slice(0, 20); } catch { }
                return {
                    ad: p ? p.classList.contains('ad-showing') : null,
                    t: v ? Math.round(v.currentTime) : null,
                    initialAds: adKeys(window.ytInitialPlayerResponse),
                    playerAds: adKeys(resp),
                    playability: resp && resp.playabilityStatus ? resp.playabilityStatus.status : '?',
                    ua,
                    stats,
                };
            });
            if (first === null) { first = s; }
            if (s.ad) { adShowing += 1; }
            await wait(1000);
        }
        const last = await page.evaluate(() => {
            const v = document.querySelector('#movie_player video');
            return { t: v ? Math.round(v.currentTime) : null, title: document.title };
        });
        console.log(JSON.stringify({ id, ext: !noExt, adShowingSeconds: adShowing, first, last, adRequests: adRequests.length, sampleAdReq: adRequests.slice(0, 3) }));
        await page.close();
    }
} finally {
    await browser.close();
}
