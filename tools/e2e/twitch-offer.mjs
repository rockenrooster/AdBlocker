// The "Watch the stream during ad breaks" offer: shown during a commercial
// break covered by fillers; a real click enables the proxy and reloads; a
// synthetic click from page scripts does nothing.
//   node tools/e2e/twitch-offer.mjs [--channel=name]
import { launch } from './chrome.mjs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const args = process.argv.slice(2);
const DIST = path.resolve(ROOT, args.find(a => a.startsWith('--dist='))?.slice(7) || 'dist');
let channel = args.find(a => a.startsWith('--channel='))?.slice(10) || '';
const wait = ms => new Promise(r => setTimeout(r, ms));
let failures = 0;
const check = (name, ok, detail = '') => {
    console.log(`  ${ok ? 'ok   ' : 'FAIL '} ${name}${ok || !detail ? '' : `\n        ${detail}`}`);
    if (!ok) { failures += 1; }
};

if (channel === '') {
    const r = await fetch('https://gql.twitch.tv/gql', {
        method: 'POST',
        headers: { 'Client-ID': 'kimne78kx3ncx6brgo4mv6wki5h1ko', 'Content-Type': 'text/plain' },
        body: JSON.stringify({ query: 'query { streams(first: 3) { edges { node { broadcaster { login } } } } }' }),
    });
    channel = (await r.json()).data.streams.edges.map(e => e.node.broadcaster.login).find(l => l !== 'primevideo');
}

const browser = await launch({
    headless: true, pipe: true, enableExtensions: [DIST],
    args: ['--no-first-run', '--autoplay-policy=no-user-gesture-required', '--disable-blink-features=AutomationControlled', '--mute-audio'],
    defaultViewport: { width: 1280, height: 800 },
});
try {
    const swT = await browser.waitForTarget(t => t.type() === 'service_worker' && t.url().endsWith('background/sw.js'));
    const extId = new URL(swT.url()).host;
    await wait(3000);
    const status = async () => {
        const p = await browser.newPage();
        await p.goto(`chrome-extension://${extId}/ui/dashboard.html`);
        const r = await p.evaluate(() => chrome.runtime.sendMessage({ type: 'dashboard:getTwitchProxy' }));
        await p.close();
        return r;
    };
    console.log(`Channel: ${channel}`);
    {
        const p = await browser.newPage();
        await p.goto(`chrome-extension://${extId}/ui/dashboard.html`);
        await p.evaluate(() => chrome.runtime.sendMessage({ type: 'dashboard:setSetting', name: 'twitchPublicProxy', value: false }));
        await p.close();
    }
    check('no proxy at first (public proxy turned off)', (await status()).active === false);

    const page = await browser.newPage();
    await page.setUserAgent((await browser.userAgent()).replace('HeadlessChrome', 'Chrome'));
    const logs = [];
    page.on('console', m => { if (/adblocker/.test(m.text())) { logs.push(m.text()); } });
    await page.goto('https://www.twitch.tv/', { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.evaluate(() => {
        localStorage.setItem('adblockerDebug', '1');
        localStorage.setItem('adblockerTwitchSimulate', '12');
        localStorage.setItem('adblockerTwitchSimulateBackup', 'fail');
        localStorage.setItem('adblockerTwitchNoRecording', '1');   // a channel without a usable recording
    });
    await page.goto(`https://www.twitch.tv/${channel}`, { waitUntil: 'domcontentloaded', timeout: 60000 });
    const findOffer = () => page.evaluate(() => {
        const host = Array.from(document.querySelectorAll('.video-player__container > div, [data-a-target="video-player"] > div'))
            .find(e => e.style.zIndex === '2001');
        if (!host) { return null; }
        const r = host.getBoundingClientRect();
        return { x: r.left + r.width / 2, y: r.top + 20, w: r.width, h: r.height };
    });
    let offer = null;
    for (let i = 0; i < 40 && offer === null; i++) {
        await wait(1500);
        offer = await findOffer().catch(() => null);
    }
    check('offer shown during the (simulated) commercial break', offer !== null && offer.h > 20, JSON.stringify(offer));
    await wait(1500);
    await page.screenshot({ path: path.join(ROOT, '.cache', 'twitch-offer.png') }).catch(() => {});

    // A page script can't use it: synthetic click on the host does nothing
    await page.evaluate(() => {
        const host = Array.from(document.querySelectorAll('.video-player__container > div, [data-a-target="video-player"] > div'))
            .find(e => e.style.zIndex === '2001');
        if (host) { host.click(); host.dispatchEvent(new MouseEvent('click', { bubbles: true, composed: true })); }
    });
    await wait(1500);
    check('synthetic clicks from the page do not enable it', (await status()).active === false);

    if (offer !== null) {
        await page.evaluate(() => {
            localStorage.removeItem('adblockerTwitchSimulate');
            localStorage.removeItem('adblockerTwitchSimulateBackup');
        });
        const origin0 = await page.evaluate(() => performance.timeOrigin);
        await page.mouse.click(offer.x, offer.y);
        let origin1 = origin0;
        for (let i = 0; i < 20 && origin1 === origin0; i++) {
            await wait(1000);
            origin1 = await page.evaluate(() => performance.timeOrigin).catch(() => origin0);
        }
        check('a real click enables the proxy and reloads the page', origin1 !== origin0 && (await status()).active === true, JSON.stringify(await status()));
        let t = 0, w = 0;
        for (let i = 0; i < 12; i++) {
            await wait(2000);
            const st = await page.evaluate(() => {
                const v = document.querySelector('video');
                if (v && v.paused) { v.muted = true; v.play().catch(() => {}); }
                return { t: v ? v.currentTime : 0, w: v ? v.videoWidth : 0 };
            }).catch(() => ({ t, w }));
            t = st.t;
            w = st.w;
        }
        check('after the reload: stream plays (original session, through the proxy)', t > 8 && logs.some(l => /proxy in use: serving the original session/.test(l)), `t=${t} w=${w} ${logs.filter(l => /serving/.test(l)).join(' | ')}`);
    }
    // Leave no proxy behind
    const p = await browser.newPage();
    await p.goto(`chrome-extension://${extId}/ui/dashboard.html`);
    await p.evaluate(() => chrome.runtime.sendMessage({ type: 'dashboard:setTwitchProxy', value: '' }));
    await p.close();
} finally {
    await browser.close();
}
console.log(failures === 0 ? '\nall passed' : `\n${failures} failure(s)`);
process.exit(failures === 0 ? 0 : 1);
