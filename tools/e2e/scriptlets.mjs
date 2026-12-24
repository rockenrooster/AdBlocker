// Browser tests for the scriptlet library (no extension needed).
//   node tools/e2e/scriptlets.mjs [filter]
import { launch } from './chrome.mjs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const { scriptletRuntime } = await import(pathToFileURL(path.join(ROOT, 'dist', 'scriptlets', 'runtime.js')).href);

const PLAYER_JSON = JSON.stringify({
    playabilityStatus: { status: 'OK' },
    adPlacements: [{ adPlacementRenderer: { config: {} } }],
    playerAds: [{ playerLegacyDesktopWatchAdsRenderer: {} }],
    adSlots: [{ adSlotRenderer: {} }],
    videoDetails: { videoId: 'abc', title: 'Video' },
});

let hits = {};
const server = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x');
    hits[u.pathname] = (hits[u.pathname] || 0) + 1;
    if (u.pathname === '/page') {
        const t = tests.find(t => t.name === u.searchParams.get('t'));
        res.writeHead(200, { 'content-type': 'text/html' });
        res.end(`<!DOCTYPE html><html><head><meta charset="utf-8"></head><body>${t ? t.html || '' : ''}</body></html>`);
        return;
    }
    if (u.pathname === '/youtubei/v1/player' || u.pathname === '/other.json') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(PLAYER_JSON);
        return;
    }
    if (u.pathname === '/feed.json') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ items: [{ id: 1 }, { id: 2, isAd: true }, { id: 3 }] }));
        return;
    }
    if (u.pathname === '/vast.xml') {
        res.writeHead(200, { 'content-type': 'text/xml' });
        res.end('<VAST version="3.0"><Ad id="1"><InLine/></Ad><Other/></VAST>');
        return;
    }
    if (u.pathname === '/list.m3u8') {
        res.writeHead(200, { 'content-type': 'application/vnd.apple.mpegurl' });
        res.end('#EXTM3U\n#EXT-X-VERSION:3\n#EXTINF:5,\nhttps://cdn.example/content1.ts\n#EXTINF:5,\nhttps://ads.example/ad1.ts\n#EXTINF:5,\nhttps://cdn.example/content2.ts\n');
        return;
    }
    res.writeHead(200, { 'content-type': 'text/javascript' });
    res.end('window.__served = true;');
});
await new Promise(r => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;

const wait = ms => new Promise(r => setTimeout(r, ms));
const script = code => `<script>${code}</script>`;

const tests = [
    {
        name: 'set-constant: chain on later-defined object',
        entries: [['set-constant', 'foo.bar', 'true']],
        html: script('window.foo = { bar: false, baz: 1 }; window.__r = [foo.bar, foo.baz];'),
        expect: [true, 1],
    },
    {
        name: 'set-constant: var declaration (ytInitialPlayerResponse)',
        entries: [['set-constant', 'ytInitialPlayerResponse.adPlacements', 'undefined'], ['set-constant', 'ytInitialPlayerResponse.playerAds', 'undefined']],
        html: script('var ytInitialPlayerResponse = {"adPlacements":[1],"playerAds":[2],"videoDetails":{"id":"x"}}; window.__r = [ytInitialPlayerResponse.adPlacements === undefined, ytInitialPlayerResponse.playerAds === undefined, ytInitialPlayerResponse.videoDetails.id];'),
        expect: [true, true, 'x'],
    },
    {
        name: 'set-constant: noopFunc / falseFunc / number',
        entries: [['set-constant', 'adsCheck', 'falseFunc'], ['set-constant', 'adCount', '0'], ['set-constant', 'navigator.getBattery', 'noopPromiseResolve']],
        html: script('window.adsCheck = function() { return true; }; window.adCount = 5; window.__r = [adsCheck(), adCount, typeof navigator.getBattery().then];'),
        expect: [false, 0, 'function'],
    },
    {
        name: 'json-prune: JSON.parse',
        entries: [['json-prune', 'playerResponse.adPlacements playerResponse.playerAds adPlacements playerAds adSlots']],
        html: script(`const o = JSON.parse('{"adPlacements":[1],"playerAds":[2],"adSlots":[],"x":1,"playerResponse":{"adPlacements":[3],"y":2}}'); window.__r = Object.keys(o).concat(Object.keys(o.playerResponse));`),
        expect: ['x', 'playerResponse', 'y'],
    },
    {
        name: 'json-prune: [-] array element removal',
        entries: [['json-prune', 'entries.[-].command.reelWatchEndpoint.adClientParams.isAd']],
        html: script(`const o = JSON.parse('{"entries":[{"command":{"reelWatchEndpoint":{"adClientParams":{"isAd":true}}}},{"command":{"reelWatchEndpoint":{"videoId":"v"}}}]}'); window.__r = o.entries.length;`),
        expect: 1,
    },
    {
        name: 'json-prune: Response.json',
        entries: [['json-prune', 'adPlacements']],
        html: script(`fetch('/other.json').then(r => r.json()).then(o => { window.__r = 'adPlacements' in o; });`),
        expect: false,
        delay: 300,
    },
    {
        name: 'json-prune-fetch-response: propsToMatch',
        entries: [['json-prune-fetch-response', 'adPlacements adSlots playerAds', '', 'propsToMatch', '/\\/player(\\?|$)/']],
        html: script(`Promise.all([
            fetch('/youtubei/v1/player?key=1', { method: 'POST', body: '{}' }).then(r => r.json()),
            fetch('/other.json').then(r => r.text()),
        ]).then(([a, b]) => { window.__r = ['adPlacements' in a, 'playerAds' in a, a.videoDetails.videoId, JSON.parse(b).adPlacements !== undefined]; });`),
        expect: [false, false, 'abc', true],
        delay: 400,
    },
    {
        name: 'json-prune-fetch-response: Request object',
        entries: [['json-prune-fetch-response', 'adPlacements', '', 'propsToMatch', 'url:/player']],
        html: script(`fetch(new Request('/youtubei/v1/player?x', { method: 'POST', body: '{}' })).then(r => r.json()).then(o => { window.__r = 'adPlacements' in o; });`),
        expect: false,
        delay: 300,
    },
    {
        name: 'trusted-replace-fetch-response',
        entries: [['trusted-replace-fetch-response', '"adPlacements"', '"no_ads"', 'player?']],
        html: script(`fetch('/youtubei/v1/player?key=1').then(r => r.text()).then(t => { window.__r = [t.includes('"no_ads"'), t.includes('"adPlacements"')]; });`),
        expect: [true, false],
        delay: 300,
    },
    {
        name: 'trusted-replace-fetch-response: regex',
        entries: [['trusted-replace-fetch-response', '/"adPlacements.*?("adSlots"|"adBreakHeartbeatParams")/gms', '$1', 'youtubei/v1/player']],
        html: script(`fetch('/youtubei/v1/player').then(r => r.json()).then(o => { window.__r = ['adPlacements' in o, 'playerAds' in o, 'adSlots' in o]; });`),
        expect: [false, false, true],
        delay: 300,
    },
    {
        name: 'json-prune-xhr-response',
        entries: [['json-prune-xhr-response', 'adPlacements adSlots', '', 'propsToMatch', '/\\/player(?:\\?.+)?$/']],
        html: script(`const x = new XMLHttpRequest(); x.open('GET', '/youtubei/v1/player?a=1'); x.onload = () => { const o = JSON.parse(x.responseText); window.__r = ['adPlacements' in o, 'adSlots' in o, 'playerAds' in o]; }; x.send();`),
        expect: [false, false, true],
        delay: 300,
    },
    {
        name: 'trusted-replace-xhr-response',
        entries: [['trusted-replace-xhr-response', '"adPlacements"', '"no_ads"', '/\\/player(?:\\?.+)?$/']],
        html: script(`const x = new XMLHttpRequest(); x.open('GET', '/youtubei/v1/player?a=1'); x.onload = () => { window.__r = x.responseText.includes('"no_ads"'); }; x.send();`),
        expect: true,
        delay: 300,
    },
    {
        name: 'trusted-edit-inbound-object: JSON.stringify (YouTube)',
        entries: [['trusted-edit-inbound-object', 'JSON.stringify', '0', '[?.attestationRequest][?.context.client.userAgent*="channel"].context.client[?.clientName=="WEB"]+={"clientScreen":"CHANNEL"}']],
        html: script(`const body = { attestationRequest: {}, context: { client: { clientName: 'WEB', userAgent: 'Mozilla/5.0 (X; channel)' } } };
            const s = JSON.stringify(body); window.__r = [JSON.parse(s).context.client.clientScreen, body.context.client.clientScreen === undefined, JSON.stringify({a:1})];`),
        expect: ['CHANNEL', true, '{"a":1}'],
    },
    {
        name: 'trusted-replace-outbound-text: JSON.stringify',
        entries: [['trusted-replace-outbound-text', 'JSON.stringify', 'contentPlaybackContext":{', 'contentPlaybackContext":{"isInlinePlaybackNoAd":true,', 'condition', 'contentPlaybackContext']],
        html: script(`window.__r = JSON.parse(JSON.stringify({ playbackContext: { contentPlaybackContext: { a: 1 } } })).playbackContext.contentPlaybackContext.isInlinePlaybackNoAd;`),
        expect: true,
    },
    {
        name: 'trusted-replace-node-text (rpnt): YouTube serverContract injection',
        entries: [['trusted-replace-node-text', 'script', '/(\\(function serverContract\\(\\)|^if \\(window\\.ytcsi|^writeEmbed)/', 'window.__injected=true;$1', 'sedCount', '1', 'excludes', '__injected']],
        html: script('(function serverContract() { window.__sc = 1; })();') + script('window.__r = [window.__injected === true, window.__sc];'),
        expect: [true, 1],
    },
    {
        name: 'remove-node-text (rmnt)',
        entries: [['remove-node-text', 'script', 'window,"fetch"']],
        html: script('window.__bad = [window,"fetch"];') + script('window.__r = window.__bad === undefined;'),
        expect: true,
    },
    {
        name: 'abort-on-property-read',
        entries: [['abort-on-property-read', 'adsChecker.run']],
        html: script(`window.adsChecker = { run: () => 1 }; try { adsChecker.run(); window.__r = 'no-throw'; } catch (e) { window.__r = e.name; }`),
        expect: 'ReferenceError',
    },
    {
        name: 'abort-on-property-write',
        entries: [['abort-on-property-write', 'popns']],
        html: script(`try { window.popns = 1; window.__r = 'no-throw'; } catch (e) { window.__r = e.name; }`),
        expect: 'ReferenceError',
    },
    {
        name: 'abort-current-script',
        entries: [['abort-current-script', 'document.createElement', 'adblock'], ['abort-current-script', 'document.createElement', 'popunder']],
        html: script(`window.__a = 1; var t = 'adblock'; document.createElement('div'); window.__b = 2;`) +
              script(`var u = 'popunder'; document.createElement('div'); window.__c = 3;`) +
              script(`document.createElement('div'); window.__r = [window.__a, window.__b, window.__c, 'ok'];`),
        expect: [1, null, null, 'ok'],
    },
    {
        name: 'prevent-setTimeout / adjust-setTimeout',
        entries: [['prevent-setTimeout', 'adblock'], ['adjust-setTimeout', '[native code]', '17000', '0.001']],
        html: script(`setTimeout(function() { /* adblock */ window.__x = 1; }, 10);
            setTimeout(function() { window.__y = 1; }, 10);
            setTimeout((function() { window.__z = 1; }).bind(null), 17000);
            setTimeout(() => { window.__r = [window.__x, window.__y, window.__z]; }, 200);`),
        expect: [null, 1, 1],
        delay: 400,
    },
    {
        name: 'prevent-setInterval with delay range',
        entries: [['prevent-setInterval', 'check', '1000-']],
        html: script(`let n = 0; const a = setInterval(function() { /* check */ n++; }, 1000); const b = setInterval(function() { /* check */ window.__ok = 1; clearInterval(b); }, 10);
            setTimeout(() => { window.__r = [n, window.__ok]; clearInterval(a); }, 1300);`),
        expect: [0, 1],
        delay: 1600,
    },
    {
        name: 'addEventListener-defuser',
        entries: [['addEventListener-defuser', 'click', 'adblock']],
        html: script(`document.addEventListener('click', function() { /* adblock */ window.__a = 1; });
            document.addEventListener('click', function() { window.__b = 1; });
            document.dispatchEvent(new Event('click')); window.__r = [window.__a, window.__b];`),
        expect: [null, 1],
    },
    {
        name: 'prevent-fetch',
        entries: [['prevent-fetch', 'ads.js']],
        html: script(`fetch('/ads.js').then(r => r.text()).then(t => { window.__r = [t, r_ok = true]; }).catch(e => { window.__r = 'error'; });`),
        expect: ['', true],
        delay: 300,
        after: () => hits['/ads.js'] === undefined,
    },
    {
        name: 'prevent-xhr',
        entries: [['prevent-xhr', 'pagead method:GET']],
        html: script(`const x = new XMLHttpRequest(); x.open('GET', '/pagead/x.js'); x.onload = () => { window.__r = [x.status, x.responseText]; }; x.send();`),
        expect: [200, ''],
        delay: 300,
        after: () => hits['/pagead/x.js'] === undefined,
    },
    {
        name: 'trusted-prevent-dom-bypass',
        entries: [['trusted-prevent-dom-bypass', 'Node.prototype.appendChild', 'fetch']],
        html: script(`const f = document.createElement('iframe'); document.body.appendChild(f); window.__r = f.contentWindow.fetch === window.fetch;`),
        expect: true,
    },
    {
        name: 'remove-attr / remove-class / set-attr',
        entries: [['remove-attr', 'onclick', '#a'], ['remove-class', 'blur', 'body'], ['set-attr', '#c', 'data-x', '1']],
        html: '<div id="a" onclick="x()"></div><div id="c"></div>' + script('document.body.className = "blur keep";'),
        check: () => [document.getElementById('a').hasAttribute('onclick'), document.body.className, document.getElementById('c').getAttribute('data-x')],
        expect: [false, 'keep', '1'],
        delay: 1200,
    },
    {
        name: 'set-cookie / set-local-storage-item / remove-cookie',
        entries: [['set-cookie', 'consent', 'accept'], ['set-local-storage-item', 'adShown', 'true'], ['remove-cookie', 'tracker']],
        html: script(`document.cookie = 'tracker=1; path=/';`),
        check: () => [document.cookie.includes('consent=accept'), localStorage.getItem('adShown'), document.cookie.includes('tracker=')],
        expect: [true, 'true', true],
    },
    {
        name: 'prevent-window-open',
        entries: [['prevent-window-open', 'ads']],
        html: script(`window.__r = window.open('https://ads.example/promo') === null;`),
        expect: true,
    },
    {
        name: 'json-edit (legacy JSONPath)',
        entries: [['json-edit', '..searchResults.*[?.isAd==true]']],
        html: script(`const o = JSON.parse('{"data":{"searchResults":[{"id":1},{"id":2,"isAd":true}]}}'); window.__r = o.data.searchResults.map(r => r.id);`),
        expect: [1],
    },
    {
        name: 'json-edit-fetch-response',
        entries: [['json-edit-fetch-response', '.items.*[?.isAd==true]', 'propsToMatch', '/feed.json']],
        html: script(`fetch('/feed.json').then(r => r.json()).then(o => { window.__r = o.items.map(i => i.id); });`),
        expect: [1, 3],
        delay: 300,
    },
    {
        name: 'trusted-json-edit assignment',
        entries: [['trusted-json-edit', '..showAds=false']],
        html: script(`window.__r = JSON.parse('{"config":{"showAds":true}}').config.showAds;`),
        expect: false,
    },
    {
        name: 'xml-prune',
        entries: [['xml-prune', 'Ad', '', 'vast.xml']],
        html: script(`fetch('/vast.xml').then(r => r.text()).then(t => { window.__r = [t.includes('<Ad'), t.includes('Other')]; });`),
        expect: [false, true],
        delay: 300,
    },
    {
        name: 'm3u-prune',
        entries: [['m3u-prune', 'ads.example', '.m3u8']],
        html: script(`fetch('/list.m3u8').then(r => r.text()).then(t => { window.__r = [t.includes('ad1.ts'), t.includes('content2.ts')]; });`),
        expect: [false, true],
        delay: 300,
    },
    {
        name: 'noeval-if',
        entries: [['noeval-if', 'adblock']],
        html: script(`window.__r = [eval('1+1'), eval('"adblock"; 3')];`),
        expect: [2, null],
    },
    {
        name: 'trusted-replace-argument (this, repl)',
        entries: [['trusted-replace-argument', 'String.prototype.split', 'this', 'repl:/&ads=1/&ads=0/', 'condition', 'ads_enabled']],
        html: script(`window.__r = "ads_enabled=true&ads=1".split("&");`),
        expect: ['ads_enabled=true', 'ads=0'],
    },
    {
        name: 'trusted-suppress-native-method',
        entries: [['trusted-suppress-native-method', 'localStorage.setItem', '"adb"', 'prevent']],
        html: script(`localStorage.setItem('adb', '1'); localStorage.setItem('ok', '1'); window.__r = [localStorage.getItem('adb'), localStorage.getItem('ok')];`),
        expect: [null, '1'],
    },
    {
        name: 'spoof-css',
        entries: [['spoof-css', '.ad', 'display', 'block']],
        html: '<div class="ad" style="display:none"></div>',
        check: () => getComputedStyle(document.querySelector('.ad')).display,
        expect: 'block',
    },
    {
        name: 'href-sanitizer',
        entries: [['href-sanitizer', 'a[href*="/redirect?"]', '?url']],
        html: '<a id="l" href="https://tracker.example/redirect?url=https%3A%2F%2Fexample.org%2Fpage">x</a>',
        check: () => document.getElementById('l').href,
        expect: 'https://example.org/page',
        delay: 400,
    },
    {
        name: 'prevent-requestAnimationFrame',
        entries: [['prevent-requestAnimationFrame', 'adcheck']],
        html: script(`requestAnimationFrame(function() { /* adcheck */ window.__a = 1; }); requestAnimationFrame(function() { window.__b = 1; });
            setTimeout(() => { window.__r = [window.__a, window.__b]; }, 200);`),
        expect: [null, 1],
        delay: 400,
    },
    {
        name: 'trusted-create-html',
        entries: [['trusted-create-html', 'body', '<div id="made">ok</div>']],
        html: '',
        check: () => document.getElementById('made') && document.getElementById('made').textContent,
        expect: 'ok',
        delay: 300,
    },
    {
        name: 'nofab / nobab resource scriptlets',
        entries: [['nofab']],
        html: script(`let ok = false; window.fuckAdBlock.onNotDetected(() => { ok = true; }); window.__r = ok;`),
        expect: true,
    },
    {
        name: 'wrapped functions look native',
        entries: [['prevent-setTimeout', 'zzz'], ['json-prune', 'x']],
        html: script(`window.__r = [setTimeout.toString().includes('[native code]'), Function.prototype.toString.call(JSON.parse).includes('[native code]'), Function.prototype.toString.toString().includes('[native code]')];`),
        expect: [true, true, true],
    },
];

const filter = process.argv[2] || '';
const browser = await launch({ headless: true, args: ['--no-first-run'] });
let failed = 0, passed = 0;
try {
    for (const t of tests) {
        if (filter && t.name.includes(filter) === false) { continue; }
        hits = {};
        const page = await browser.newPage();
        const errors = [];
        page.on('pageerror', e => errors.push(e.message));
        await page.evaluateOnNewDocument(`(${scriptletRuntime.toString()})(${JSON.stringify(t.entries)}, { logLevel: 0 });`);
        await page.goto(`${base}/page?t=${encodeURIComponent(t.name)}`, { waitUntil: 'load' });
        await wait(t.delay || 100);
        let actual;
        if (t.check) {
            actual = await page.evaluate(t.check);
        } else {
            actual = await page.evaluate(() => window.__r === undefined ? '__undefined__' : window.__r);
        }
        const normalize = v => JSON.parse(JSON.stringify(v === undefined ? null : v));
        let ok = JSON.stringify(normalize(actual)) === JSON.stringify(normalize(t.expect));
        if (ok && t.after) { ok = t.after(); }
        if (ok) {
            passed += 1;
            console.log(`  ok    ${t.name}`);
        } else {
            failed += 1;
            console.log(`  FAIL  ${t.name}\n        expected ${JSON.stringify(t.expect)}\n        actual   ${JSON.stringify(actual)}${errors.length ? `\n        errors: ${errors.join(' | ')}` : ''}`);
        }
        await page.close();
    }
} finally {
    await browser.close();
    server.close();
}
console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
