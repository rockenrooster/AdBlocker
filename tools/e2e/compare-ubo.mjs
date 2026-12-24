// Benchmark against uBlock Origin: the same pages with no blocker, this
// extension, uBO Lite (MV3) and classic uBO (MV2, needs Chrome <= 137).
//   node tools/e2e/compare-ubo.mjs [--ubo-lite=<dir>] [--ubo=<dir> --chrome-mv2=<chrome.exe>]
//                                   [--secs=12] [--sites=a,b] [--only=label,...]
// Reported: scores on public ad blocker test pages; per site, requests that
// reached known ad/tracking servers (fewer is better), blocked requests,
// visible ad frames and ad containers.
import { launch as launchChrome } from './chrome.mjs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const args = process.argv.slice(2);
const opt = (name, def) => args.find(a => a.startsWith(`--${name}=`))?.slice(name.length + 3) ?? def;
const SECS = Number(opt('secs', 12));
const wait = ms => new Promise(r => setTimeout(r, ms));

const SITES = opt('sites', '') ? opt('sites', '').split(',') : [
    'https://www.cnn.com/', 'https://www.theguardian.com/international', 'https://www.speedtest.net/',
    'https://www.forbes.com/', 'https://www.dailymail.co.uk/home/index.html', 'https://weather.com/',
    'https://www.msn.com/', 'https://www.wired.com/', 'https://www.cnet.com/', 'https://www.imdb.com/',
    'https://www.yahoo.com/', 'https://www.foxnews.com/', 'https://www.businessinsider.com/',
    'https://www.independent.co.uk/', 'https://www.huffpost.com/', 'https://www.usatoday.com/',
    'https://www.accuweather.com/', 'https://www.nbcnews.com/', 'https://www.cbsnews.com/', 'https://www.techradar.com/',
    'https://www.theverge.com/', 'https://www.ign.com/', 'https://www.gamespot.com/', 'https://www.tomsguide.com/',
    'https://www.allrecipes.com/', 'https://nypost.com/', 'https://www.bbc.com/news', 'https://www.wunderground.com/',
    'https://www.merriam-webster.com/', 'https://www.fandom.com/',
];

// Well-known ad/tracking domains (subdomains included).
const TRACKERS = [
    'doubleclick.net', 'googlesyndication.com', 'googleadservices.com', 'google-analytics.com', 'googletagmanager.com',
    'googletagservices.com', 'adnxs.com', 'rubiconproject.com', 'pubmatic.com', 'openx.net', 'criteo.com', 'criteo.net',
    'taboola.com', 'outbrain.com', 'amazon-adsystem.com', 'scorecardresearch.com', 'quantserve.com', 'quantcount.com',
    'moatads.com', 'adsrvr.org', 'casalemedia.com', '3lift.com', 'sharethrough.com', 'indexww.com', 'teads.tv',
    'smartadserver.com', 'yieldmo.com', 'media.net', 'bidswitch.net', 'demdex.net', 'krxd.net', 'bluekai.com',
    'adform.net', 'hotjar.com', 'chartbeat.com', 'chartbeat.net', 'nr-data.net', 'adsafeprotected.com',
    'doubleverify.com', 'everesttech.net', 'rlcdn.com', 'agkn.com', 'mathtag.com', 'contextweb.com', 'lijit.com',
    'sovrn.com', 'gumgum.com', 'zemanta.com', 'adsymptotic.com', 'tapad.com', 'crwdcntrl.net',
    'permutive.com', 'permutive.app', 'id5-sync.com', 'onetag-sys.com', 'connatix.com', 'jwpltx.com',
    'imasdk.googleapis.com', 'adthrive.com', 'facebook.net', 'clarity.ms', 'ads-twitter.com', 'analytics.tiktok.com',
    'snap.licdn.com', 'segment.io', 'mixpanel.com', 'optimizely.com', 'omtrdc.net', '2o7.net', 'cxense.com',
    'parsely.com', 'adlightning.com', 'confiant-integrations.net', 'ad-delivery.net',
];
const isTracker = url => {
    let host;
    try { host = new URL(url).hostname; } catch { return false; }
    return TRACKERS.some(t => host === t || host.endsWith(`.${t}`));
};

const configs = [['none', null, null], ['adblocker', path.join(ROOT, 'dist'), null]];
if (opt('ubo-lite', '')) { configs.push(['ubo-lite', opt('ubo-lite', ''), null]); }
if (opt('ubo', '')) { configs.push(['ubo-mv2', opt('ubo', ''), opt('chrome-mv2', '')]); }
const only = opt('only', '') ? opt('only', '').split(',') : null;

async function launch(extPath, chrome) {
    const extArgs = extPath ? [`--load-extension=${extPath}`, `--disable-extensions-except=${extPath}`] : [];
    return launchChrome({
        headless: true,
        pipe: true,
        executablePath: chrome || undefined,
        ignoreDefaultArgs: extPath ? ['--disable-extensions'] : [],
        args: ['--no-first-run', '--disable-blink-features=AutomationControlled', '--lang=en-US', '--mute-audio', '--window-size=1366,900',
            ...extArgs,
            ...(chrome ? ['--disable-features=ExtensionManifestV2Disabled,ExtensionManifestV2Unsupported,ExtensionManifestV2DeprecationWarning'] : [])],
        defaultViewport: { width: 1366, height: 860 },
    });
}

async function newPage(browser) {
    const page = await browser.newPage();
    await page.setUserAgent((await browser.userAgent()).replace('HeadlessChrome', 'Chrome'));
    return page;
}

// Visible ad frames and ad containers
const VISIBLE_ADS = () => {
    const visible = el => {
        const b = el.getBoundingClientRect();
        const s = getComputedStyle(el);
        return b.width > 30 && b.height > 30 && s.display !== 'none' && s.visibility !== 'hidden' && s.opacity !== '0';
    };
    const frames = 'iframe[id^="google_ads_iframe"], iframe[src*="doubleclick.net"], iframe[src*="googlesyndication"], iframe[src*="amazon-adsystem"], iframe[src*="adnxs"], iframe[id*="taboola"], iframe[src*="safeframe"], ins.adsbygoogle';
    const containers = '[id^="div-gpt-ad"], [id*="taboola"], [class*="taboola"], .OUTBRAIN, [data-ad-slot], [id^="ad-slot"], [class^="ad-slot"], [class*=" ad-slot"], .adsbygoogle, [id^="google_ads"]';
    const leaf = el => el.querySelector(containers) === null;
    return {
        frames: Array.from(document.querySelectorAll(frames)).filter(visible).length,
        containers: Array.from(document.querySelectorAll(containers)).filter(e => visible(e) && leaf(e) && e.getBoundingClientRect().height > 60).length,
    };
};

async function testPages(browser, label) {
    const out = {};
    // adblock-tester.com: "N points" and passed tests
    {
        const page = await newPage(browser);
        await page.goto('https://adblock-tester.com/', { waitUntil: 'domcontentloaded', timeout: 45000 }).catch(() => {});
        await wait(25000);
        const r = await page.evaluate(() => {
            const res = Array.from(document.querySelectorAll('.result')).map(e => e.textContent);
            const m = /(\d+)\s*points?/i.exec(document.body.innerText);
            return { points: m ? Number(m[1]) : null, passed: res.filter(t => /passed/i.test(t)).length, total: res.length };
        }).catch(() => ({ points: null, passed: 0, total: 0 }));
        out.adblockTester = `${r.points} points (${r.passed}/${r.total} tests)`;
        await page.close();
    }
    // adblock.turtlecute.org: blocked / total
    {
        const page = await newPage(browser);
        await page.goto('https://adblock.turtlecute.org/', { waitUntil: 'domcontentloaded', timeout: 45000 }).catch(() => {});
        await wait(20000);
        const txt = await page.evaluate(() => document.body.innerText.replace(/\s+/g, ' ')).catch(() => '');
        const m = /Total:\s*(\d+)\s*(\d+)\s*blocked\s*(\d+)\s*not blocked/i.exec(txt);
        out.turtlecute = m ? `${m[2]}/${m[1]}` : null;
        await page.close();
    }
    // canyoublockit extreme test: visible ads
    {
        const page = await newPage(browser);
        await page.goto('https://canyoublockit.com/extreme-test/', { waitUntil: 'domcontentloaded', timeout: 45000 }).catch(() => {});
        await wait(15000);
        out.extremeTest = await page.evaluate(VISIBLE_ADS).catch(() => null);
        await page.close();
    }
    console.log(`  [${label}] test pages: adblock-tester ${out.adblockTester}, turtlecute ${out.turtlecute}, canyoublockit extreme: ${JSON.stringify(out.extremeTest)}`);
    return out;
}

async function runConfig(label, extPath, chrome) {
    const browser = await launch(extPath, chrome);
    const out = { sites: {}, tests: null, version: await browser.version() };
    try {
        await wait(extPath ? 5000 : 1000);
        if (extPath) {
            // Ready when a request to an ad server is blocked or redirected
            // to a stand-in (uBO compiles its lists on first run).
            const t0 = Date.now();
            let ready = false;
            const page = await newPage(browser);
            page.on('requestfailed', q => {
                if (/doubleclick\.net/.test(q.url()) && (q.failure() || {}).errorText === 'net::ERR_BLOCKED_BY_CLIENT') { ready = true; }
            });
            page.on('request', q => {
                if (/doubleclick\.net/.test(q.url()) && q.redirectChain().length === 0) { return; }
                if (q.redirectChain().some(x => /doubleclick\.net/.test(x.url())) && /^(chrome-extension|data):/.test(q.url())) { ready = true; }
            });
            page.on('response', res => {
                if (/doubleclick\.net/.test(res.url()) && res.status() >= 300 && res.status() < 400 &&
                    /^(chrome-extension|data):/.test(res.headers().location || '')) { ready = true; }
            });
            await page.goto('https://example.com/', { waitUntil: 'domcontentloaded', timeout: 30000 }).catch(() => {});
            while (!ready && Date.now() - t0 < 90000) {
                await page.evaluate(() => {
                    const s = document.createElement('script');
                    s.src = `https://securepubads.g.doubleclick.net/tag/js/gpt.js?r=${Math.random()}`;
                    document.head.appendChild(s);
                }).catch(() => {});
                await wait(3000);
            }
            await page.close();
            console.log(`  [${label}] filtering ready after ${Math.round((Date.now() - t0) / 1000)} s${ready ? '' : ' (NOT READY)'}`);
        }
        out.tests = await testPages(browser, label);
        for (const site of args.includes('--tests-only') ? [] : SITES) {
            const page = await newPage(browser);
            const r = { blocked: 0, trackers: 0, adFrames: 0, adContainers: 0, ok: false };
            page.on('requestfailed', q => {
                const f = q.failure();
                if (f && f.errorText === 'net::ERR_BLOCKED_BY_CLIENT') { r.blocked += 1; }
            });
            page.on('response', res => {
                if (isTracker(res.url()) === false) { return; }
                const ip = res.remoteAddress() && res.remoteAddress().ip;
                if (ip && res.status() < 300) { r.trackers += 1; }
            });
            try {
                const resp = await page.goto(site, { waitUntil: 'domcontentloaded', timeout: 45000 });
                r.ok = resp !== null && resp.status() < 400;
                await wait(SECS * 1000 / 2);
                await page.evaluate(() => window.scrollBy(0, 2000)).catch(() => {});
                await wait(SECS * 1000 / 2);
                const v = await page.evaluate(VISIBLE_ADS).catch(() => ({ frames: -1, containers: -1 }));
                r.adFrames = v.frames;
                r.adContainers = v.containers;
            } catch (e) {
                r.error = e.message.slice(0, 60);
            }
            out.sites[site] = r;
            await page.close();
        }
    } finally {
        await browser.close();
    }
    return out;
}

const results = {};
for (const [label, p, chrome] of configs) {
    if (only && only.includes(label) === false) { continue; }
    console.log(`${label}:`);
    results[label] = await runConfig(label, p, chrome);
    console.log(`  (${results[label].version})`);
}

const labels = Object.keys(results);
console.log('\nPer site (trackers reached / ad frames / ad containers):');
console.log(`  ${'site'.padEnd(30)} ${labels.map(l => l.padEnd(14)).join(' ')}`);
for (const site of SITES) {
    const cells = labels.map(l => {
        const r = results[l].sites[site];
        return (r ? `${r.trackers}/${r.adFrames}/${r.adContainers}${r.ok ? '' : '!'}` : '-').padEnd(14);
    });
    console.log(`  ${site.replace(/^https:\/\/(www\.)?/, '').slice(0, 30).padEnd(30)} ${cells.join(' ')}`);
}
console.log('\nTotals:');
for (const l of labels) {
    const sites = Object.values(results[l].sites);
    const sum = k => sites.reduce((n, r) => n + Math.max(0, r[k]), 0);
    const t = results[l].tests;
    console.log(`  ${l.padEnd(10)} trackers reached ${String(sum('trackers')).padStart(5)}  blocked ${String(sum('blocked')).padStart(5)}  ad frames ${String(sum('adFrames')).padStart(3)} (${sites.filter(r => r.adFrames > 0).length} sites)  ad containers ${String(sum('adContainers')).padStart(3)} (${sites.filter(r => r.adContainers > 0).length} sites)  | adblock-tester ${t.adblockTester}  turtlecute ${t.turtlecute}  extreme-test ${JSON.stringify(t.extremeTest)}`);
}
