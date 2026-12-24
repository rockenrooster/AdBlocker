// YouTube in-app navigation: click through recommended videos and record
// ad data left in the player response and ads shown, per navigation.
//   node tools/e2e/yt-spa.mjs [--ext=<other extension>] [--hops=8]
import { launch } from './chrome.mjs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const args = process.argv.slice(2);
const opt = (name, def) => args.find(a => a.startsWith(`--${name}=`))?.slice(name.length + 3) ?? def;
const EXT = opt('ext', '') || path.join(ROOT, 'dist');
const HOPS = Number(opt('hops', 8));
const wait = ms => new Promise(r => setTimeout(r, ms));

const browser = await launch({
    headless: true, pipe: true, enableExtensions: [EXT],
    args: ['--no-first-run', '--autoplay-policy=no-user-gesture-required', '--disable-blink-features=AutomationControlled', '--lang=en-US', '--mute-audio'],
    defaultViewport: { width: 1280, height: 800 },
});
let withData = 0, withAd = 0, hops = 0;
try {
    await wait(4000);
    const page = await browser.newPage();
    await page.setUserAgent((await browser.userAgent()).replace('HeadlessChrome', 'Chrome'));
    await page.goto('https://www.youtube.com/watch?v=JGwWNGJdvx8', { waitUntil: 'domcontentloaded', timeout: 60000 });
    await wait(5000);
    const seen = new Set(['JGwWNGJdvx8']);
    for (let i = 0; i < HOPS; i++) {
        const next = await page.evaluate(seenIds => {
            const links = Array.from(document.querySelectorAll('a[href*="/watch?v="]')).filter(a => a.offsetParent !== null);
            for (const a of links) {
                const id = new URL(a.href).searchParams.get('v');
                if (id && seenIds.includes(id) === false && /shorts/.test(a.href) === false) { a.click(); return id; }
            }
            return '';
        }, Array.from(seen));
        if (next === '') { break; }
        seen.add(next);
        hops += 1;
        await wait(2000);
        let ad = 0, keys = new Set(), t0 = null, t1 = null;
        for (let s = 0; s < 12; s++) {
            const st = await page.evaluate(() => {
                const p = document.querySelector('#movie_player');
                const v = p && p.querySelector('video');
                if (v && v.paused) { v.muted = true; v.play().catch(() => {}); }
                let r = null;
                try { r = p.getPlayerResponse(); } catch { }
                const keys = r ? ['adPlacements', 'playerAds', 'adSlots'].filter(k => r[k] !== undefined && r[k] !== null && (!Array.isArray(r[k]) || r[k].length)) : [];
                return { ad: p ? p.classList.contains('ad-showing') : false, keys, t: v ? v.currentTime : null };
            }).catch(() => null);
            if (st) {
                if (st.ad) { ad += 1; }
                st.keys.forEach(k => keys.add(k));
                if (st.t !== null) { if (t0 === null) { t0 = st.t; } t1 = st.t; }
            }
            await wait(1000);
        }
        if (keys.size) { withData += 1; }
        if (ad) { withAd += 1; }
        console.log(`  hop ${i + 1} ${next}: ad data ${[...keys].join(',') || 'none'}, ad shown ${ad}s, played ${t0 === null ? 0 : Math.round(t1 - t0)}s`);
    }
} finally {
    await browser.close();
}
console.log(`\n${path.basename(EXT)}: ${hops} in-app navigations, ad data left: ${withData}, ad shown: ${withAd}`);
