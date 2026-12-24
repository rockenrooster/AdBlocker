// The optional Twitch proxy: only playlist requests go through it, with
// authentication, and a dead proxy falls back to direct connections.
// A local CONNECT proxy logs the hosts it sees (it does not change the
// country, so it can't show the ad-free effect itself).
//   node tools/e2e/twitch-proxy.mjs [--dist=dist] [--channel=name]
import { launch } from './chrome.mjs';
import http from 'node:http';
import net from 'node:net';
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

// Local proxies (the second one requires Basic auth). A new proxy address
// forces new connections: Chrome keeps using established tunnels.
const seen = new Map();
async function makeProxy(requireAuth) {
    const proxy = http.createServer((req, res) => { res.writeHead(405); res.end(); });
    proxy.slow = 0;   // ms to hold each chunk from upstream (a slow proxy)
    proxy.on('connect', (req, socket, head) => {
        const [host, port] = req.url.split(':');
        if (requireAuth && req.headers['proxy-authorization'] !== `Basic ${Buffer.from('tester:secret').toString('base64')}`) {
            socket.end('HTTP/1.1 407 Proxy Authentication Required\r\nProxy-Authenticate: Basic realm="test"\r\nContent-Length: 0\r\n\r\n');
            return;
        }
        seen.set(host, (seen.get(host) || 0) + 1);
        const upstream = net.connect(Number(port) || 443, host, () => {
            socket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
            if (head.length) { upstream.write(head); }
            upstream.on('data', c => {
                if (proxy.slow) { setTimeout(() => socket.writable && socket.write(c), proxy.slow); } else { socket.write(c); }
            });
            upstream.on('end', () => setTimeout(() => socket.end(), proxy.slow));
            socket.pipe(upstream);
        });
        upstream.on('error', () => socket.destroy());
        socket.on('error', () => upstream.destroy());
    });
    await new Promise(r => proxy.listen(0, '127.0.0.1', r));
    return proxy;
}
const proxy = await makeProxy(false);
const authProxy = await makeProxy(true);
const PORT = proxy.address().port;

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
});
try {
    const swT = await browser.waitForTarget(t => t.type() === 'service_worker' && t.url().endsWith('background/sw.js'));
    const extId = new URL(swT.url()).host;
    await wait(3000);
    const send = async msg => {
        const p = await browser.newPage();
        await p.goto(`chrome-extension://${extId}/ui/dashboard.html`);
        const r = await p.evaluate(m => chrome.runtime.sendMessage(m), msg);
        await p.close();
        return r;
    };
    const watch = async (secs, simulate = 0, onSample = null) => {
        const page = await browser.newPage();
        await page.setUserAgent((await browser.userAgent()).replace('HeadlessChrome', 'Chrome'));
        await page.goto('https://www.twitch.tv/', { waitUntil: 'domcontentloaded', timeout: 60000 });
        await page.evaluate(sim => {
            if (sim) {
                localStorage.setItem('adblockerTwitchSimulate', String(sim));
                localStorage.setItem('adblockerTwitchSimulateBackup', 'proxy');
            } else {
                localStorage.removeItem('adblockerTwitchSimulate');
                localStorage.removeItem('adblockerTwitchSimulateBackup');
            }
        }, simulate);
        await page.goto(`https://www.twitch.tv/${channel}`, { waitUntil: 'domcontentloaded', timeout: 60000 });
        let t = 0;
        for (let i = 0; i < secs; i += 2) {
            await wait(2000);
            const st = await page.evaluate(() => {
                const v = document.querySelector('video');
                if (v && v.paused) { v.muted = true; v.play().catch(() => {}); }
                return { t: v ? v.currentTime : 0, w: v ? v.videoWidth : 0 };
            }).catch(() => ({ t, w: 0 }));
            t = st.t;
            if (onSample) { await onSample(i, st); }
        }
        await page.close();
        return t;
    };
    console.log(`Channel: ${channel}`);
    const fresh = await send({ type: 'dashboard:getTwitchProxy' });
    check('default: no proxy (commercial breaks use the recording)', fresh.active === false && fresh.source === 'off', JSON.stringify(fresh));
    await send({ type: 'dashboard:setSetting', name: 'twitchPublicProxy', value: false });

    const bad = await send({ type: 'dashboard:setTwitchProxy', value: 'ftp://nope' });
    check('invalid proxy address rejected', bad.ok === false);

    const on = await send({ type: 'dashboard:setTwitchProxy', value: `http://127.0.0.1:${PORT}` });
    check('proxy set and active', on.ok && on.status.active, JSON.stringify(on));
    seen.clear();
    const t1 = await watch(30);
    const hosts = Array.from(seen.keys());
    const isPlaylistHost = h => /\.playlist\.(ttvnw|live-video)\.net$/.test(h) || /^video-weaver\..*\.hls\.ttvnw\.net$/.test(h);
    const playlistOnly = hosts.length !== 0 && hosts.every(isPlaylistHost);
    check('only Twitch media playlist hosts went through the proxy', playlistOnly, hosts.join(', '));
    check('media playlists used the proxy', hosts.some(isPlaylistHost), hosts.join(', '));
    check('stream plays through the proxy', t1 > 5, `t=${t1}`);

    await send({ type: 'dashboard:setTwitchProxy', value: `http://tester:secret@127.0.0.1:${authProxy.address().port}` });
    seen.clear();
    const t2 = await watch(20);
    check('proxy authentication', Array.from(seen.keys()).some(h => /playlist|video-weaver/.test(h)) && t2 > 5, `hosts ${Array.from(seen.keys()).join(',')} t=${t2}`);

    // A dead proxy: requests go direct
    const dead = net.createServer();
    await new Promise(r => dead.listen(0, '127.0.0.1', r));
    const deadPort = dead.address().port;
    await new Promise(r => dead.close(r));
    await send({ type: 'dashboard:setTwitchProxy', value: `http://127.0.0.1:${deadPort}` });
    const t3 = await watch(24);
    check('unreachable proxy: falls back to direct, stream plays', t3 > 5, `t=${t3}`);

    // A proxy which turns slow (every response held 8 s) or hangs (held
    // 2 minutes) mid-stream: the stream must keep playing; a hung proxy
    // gets paused (playlists go direct).
    const degrade = async (delay, label) => {
        const bad = await makeProxy(false);
        await send({ type: 'dashboard:setTwitchProxy', value: `http://127.0.0.1:${bad.address().port}` });
        const samples = [];
        let badAt = null, pausedAt = null;
        await watch(100, 0, async (i, st) => {
            samples.push({ i, t: st.t });
            if (i >= 20 && badAt === null) { bad.slow = delay; badAt = i; }
            if (badAt !== null && pausedAt === null && i % 4 === 0) {
                const s = await send({ type: 'dashboard:getTwitchProxy' });
                if (s.source === 'paused') { pausedAt = i; }
            }
        });
        bad.slow = 0;
        bad.close();
        let stall = 0, run = 0, played = 0, restarts = 0;
        for (let k = 1; k < samples.length; k += 1) {
            if (samples[k].i < badAt) { continue; }
            const d = samples[k].t - samples[k - 1].t;
            if (d < -5) { restarts += 1; run = 0; continue; }   // the player started over
            if (d > 0.2) { run = 0; played += d; } else { run += 2; stall = Math.max(stall, run); }
        }
        const tail = samples.slice(-5);
        const playingAtEnd = tail.length > 1 && tail[tail.length - 1].t > tail[0].t + 4;
        const span = samples[samples.length - 1].i - badAt;
        played = Math.round(played);
        console.log(`        ${label} from ${badAt} s: paused ${pausedAt === null ? 'no' : `after ${pausedAt - badAt} s`}, longest stall ${stall} s, played ${played} of ${span} s, player restarts ${restarts}, playing at the end ${playingAtEnd}`);
        await send({ type: 'dashboard:setTwitchProxy', value: '' });   // also lifts a pause
        return { stall, played, span, restarts, playingAtEnd, paused: pausedAt !== null };
    };
    const slow = await degrade(8000, 'slow proxy (8 s)');
    // Playlists 8 s late make any low-latency player stutter: what matters
    // is that it doesn't freeze or restart.
    check('slow proxy (8 s per answer): paused by the extension', slow.paused, JSON.stringify(slow));
    check('slow proxy: the stream recovers (longest stall < 20 s, at most one player restart, playing at the end)', slow.stall < 20 && slow.restarts <= 1 && slow.playingAtEnd && slow.played > slow.span / 2, JSON.stringify(slow));
    const hang = await degrade(120000, 'hung proxy');
    check('hung proxy: paused by the extension', hang.paused, JSON.stringify(hang));
    // Going direct mid-session may make the player start over once (the
    // playlists' route changes): a recovery, not a freeze.
    check('hung proxy: the stream recovers (longest stall < 20 s, at most one player restart, playing at the end)', hang.stall < 20 && hang.restarts <= 1 && hang.playingAtEnd && hang.played > hang.span / 2, JSON.stringify(hang));

    const off = await send({ type: 'dashboard:setTwitchProxy', value: '' });
    check('proxy removed', off.ok && off.status.active === false && off.status.configured === false, JSON.stringify(off));
    await send({ type: 'dashboard:setSetting', name: 'twitchPublicProxy', value: true });
    const pub = await send({ type: 'dashboard:getTwitchProxy' });
    check('opt-in: TTV LOL PRO public proxy in use (no system proxy here)', pub.active === true && pub.source === 'public', JSON.stringify(pub));
} finally {
    await browser.close();
}

// A computer which uses a proxy of its own (stand-in: Chrome started with
// --proxy-server): the public proxy must not take over Chrome's settings.
{
    const b2 = await launch({
        headless: true, pipe: true, enableExtensions: [DIST],
        args: ['--no-first-run', `--proxy-server=http://127.0.0.1:${PORT}`],
    });
    try {
        const swT = await b2.waitForTarget(t => t.type() === 'service_worker' && t.url().endsWith('background/sw.js'));
        await wait(5000);
        const p = await b2.newPage();
        await p.goto(`chrome-extension://${new URL(swT.url()).host}/ui/dashboard.html`);
        await p.evaluate(() => chrome.runtime.sendMessage({ type: 'dashboard:setSetting', name: 'twitchPublicProxy', value: true }));
        const st = await p.evaluate(() => chrome.runtime.sendMessage({ type: 'dashboard:getTwitchProxy' }));
        check('computer with its own proxy: public proxy (turned on) not applied', st.active === false && (st.source === 'system-proxy' || st.conflict === true), JSON.stringify(st));
        const page = await b2.newPage();
        const resp = await page.goto('https://example.com/', { timeout: 30000 }).catch(() => null);
        check('computer with its own proxy: browsing still works', resp !== null && resp.status() === 200, String(resp && resp.status()));
    } finally {
        await b2.close();
        proxy.close();
        authProxy.close();
    }
}
console.log(failures === 0 ? '\nall passed' : `\n${failures} failure(s)`);
process.exit(failures === 0 ? 0 : 1);
