// End-to-end tests for dynamic filtering and the less common filter options
// ($header, $urlskip, $popunder, $top, $ipaddress), with the built extension.
//   node tools/e2e/features.mjs [--headful]
// Fake hostnames (*.test) are mapped to a local server.
import { launch } from './chrome.mjs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const DIST = path.resolve(ROOT, process.argv.find(a => a.startsWith('--dist='))?.slice(7) || 'dist');
const args = process.argv.slice(2);
const wait = ms => new Promise(r => setTimeout(r, ms));

let failures = 0;
function check(name, ok, detail = '') {
    if (ok) {
        console.log(`  ok    ${name}`);
    } else {
        failures += 1;
        console.log(`  FAIL  ${name}${detail ? `\n        ${detail}` : ''}`);
    }
}

const hits = [];
const server = http.createServer((req, res) => {
    const u = new URL(req.url, `http://${req.headers.host}`);
    hits.push(`${u.hostname}${u.pathname}`);
    const P = server.address().port;
    if (u.pathname === '/fw.html') {
        res.writeHead(200, { 'content-type': 'text/html' });
        res.end(`<!DOCTYPE html><html><head><meta charset="utf-8"><title>fw</title></head><body>
<script>window.__inline = true;</script>
<script src="/loader.js"></script>
</body></html>`);
        return;
    }
    if (u.pathname === '/loader.js') {
        res.writeHead(200, { 'content-type': 'text/javascript' });
        res.end(`
window.__net = {};
const load = (k, tag, src) => {
    const e = document.createElement(tag);
    e.src = src;
    e.onload = () => { window.__net[k] = 'loaded'; };
    e.onerror = () => { window.__net[k] = 'error'; };
    (tag === 'iframe' ? document.body : document.head).appendChild(e);
};
load('p1', 'script', '/1p.js');
load('cdn', 'script', 'http://cdn.b.test:${P}/lib.js');
load('track', 'script', 'http://track.c.test:${P}/t.js');
load('img', 'img', 'http://img.d.test:${P}/i.png');
load('frame', 'iframe', 'http://frame.e.test:${P}/f.html');
load('hdr', 'script', '/hdr.js');
load('nohdr', 'script', '/nohdr.js');
load('toptest', 'script', 'http://cdn.b.test:${P}/top-test.js');
`);
        return;
    }
    if (u.pathname === '/popunder.html') {
        res.writeHead(200, { 'content-type': 'text/html' });
        res.end(`<!DOCTYPE html><html><body><button id="b">go</button><script>
document.getElementById('b').onclick = () => {
    window.open('/content.html');
    setTimeout(() => { location.href = 'http://ads.x.test:${P}/landing.html'; }, 100);
};</script></body></html>`);
        return;
    }
    if (u.pathname === '/lists/main.txt') {
        res.writeHead(200, { 'content-type': 'text/plain' });
        res.end('! Title: test list\n||imported.g.test^\nsite.a.test##.imported-ad\n!#include sub.txt\n');
        return;
    }
    if (u.pathname === '/lists/sub.txt') {
        res.writeHead(200, { 'content-type': 'text/plain' });
        res.end('||included.h.test^\n');
        return;
    }
    if (u.pathname === '/imported.html') {
        res.writeHead(200, { 'content-type': 'text/html' });
        res.end(`<!DOCTYPE html><html><body><div class="imported-ad" id="ia">ad</div><div id="ok">ok</div></body></html>`);
        return;
    }
    if (u.pathname.endsWith('.html')) {
        res.writeHead(200, { 'content-type': 'text/html' });
        res.end(`<!DOCTYPE html><html><head><title>${u.pathname}</title></head><body>${u.pathname}</body></html>`);
        return;
    }
    if (u.pathname.endsWith('.png')) {
        res.writeHead(200, { 'content-type': 'image/png' });
        res.end(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=', 'base64'));
        return;
    }
    const headers = { 'content-type': 'text/javascript' };
    if (u.pathname === '/hdr.js') { headers['x-ad-test'] = 'yes-ad'; }
    res.writeHead(200, headers);
    res.end(`/* ${u.pathname} */`);
});
await new Promise(r => server.listen(0, '127.0.0.1', r));
const P = server.address().port;
const A = `http://site.a.test:${P}`;

const browser = await launch({
    headless: args.includes('--headful') ? false : true,
    pipe: true,
    enableExtensions: [DIST],
    args: ['--no-first-run', '--no-default-browser-check', `--host-resolver-rules=MAP *.test 127.0.0.1`],
    defaultViewport: { width: 1280, height: 860 },
});

try {
    const swTarget = await browser.waitForTarget(t => t.type() === 'service_worker' && t.url().endsWith('background/sw.js'), { timeout: 20000 });
    const extId = new URL(swTarget.url()).host;
    const sw = await swTarget.worker();
    sw.on('console', m => { if (m.type() === 'error' || m.type() === 'warn') { console.log('  [sw]', m.type(), m.text()); } });
    await wait(2500);

    const extPage = async file => {
        const page = await browser.newPage();
        await page.goto(`chrome-extension://${extId}/${file}`);
        return page;
    };
    const send = async msg => {
        const page = await extPage('ui/dashboard.html');
        const r = await page.evaluate(m => chrome.runtime.sendMessage(m), msg);
        await page.close();
        return r;
    };
    // Blocked iframes still fire `load`: use the server's hits for them.
    const loadFw = async () => {
        hits.length = 0;
        const page = await browser.newPage();
        await page.goto(`${A}/fw.html`, { waitUntil: 'load' });
        await wait(800);
        const r = await page.evaluate(() => ({ ...window.__net, inline: window.__inline === true }));
        r.frame = hits.includes('frame.e.test/f.html') ? 'loaded' : 'error';
        return { page, r };
    };

    // --- Dynamic filtering ------------------------------------------------
    console.log('Dynamic filtering');
    let { page, r } = await loadFw();
    check('baseline: everything loads', r.p1 === 'loaded' && r.cdn === 'loaded' && r.track === 'loaded' && r.img === 'loaded' && r.frame === 'loaded' && r.inline, JSON.stringify(r));
    await page.close();

    await send({ type: 'dashboard:setRules', text: '* * 3p-script block\n* * 3p-frame block' });
    ({ page, r } = await loadFw());
    check('3p-script/3p-frame block: 3p scripts and frames blocked', r.cdn === 'error' && r.track === 'error' && r.frame === 'error', JSON.stringify(r));
    check('3p-script/3p-frame block: 1p script and 3p image still load', r.p1 === 'loaded' && r.img === 'loaded', JSON.stringify(r));
    await page.close();

    await send({ type: 'dashboard:setRules', text: '* * 3p-script block\n* * 3p-frame block\nsite.a.test * 3p-script noop\n* track.c.test * block' });
    ({ page, r } = await loadFw());
    check('local noop re-allows 3p scripts on the site', r.cdn === 'loaded', JSON.stringify(r));
    check('hostname rule beats the local noop', r.track === 'error', JSON.stringify(r));
    check('3p frames still blocked', r.frame === 'error', JSON.stringify(r));
    await page.close();

    await send({ type: 'dashboard:setRules', text: 'site.a.test * inline-script block\n* * image block\nsite.a.test img.d.test * allow' });
    ({ page, r } = await loadFw());
    check('inline-script block (external scripts unaffected)', r.inline === false && r.p1 === 'loaded', JSON.stringify(r));
    check('local hostname allow beats global image block', r.img === 'loaded', JSON.stringify(r));
    await page.close();

    // Dynamic URL rules (as created from the logger)
    await send({ type: 'dashboard:setRules', text: '* * 3p-script block' });
    const urlRule = await send({ type: 'logger:urlRule', src: 'site.a.test', url: `http://cdn.b.test:${P}/lib.js`, fwType: 'script', action: 'allow' });
    const urlRule2 = await send({ type: 'logger:urlRule', src: '*', url: `http://site.a.test:${P}/1p.js`, fwType: '*', action: 'block' });
    ({ page, r } = await loadFw());
    check('URL rules: allow one 3p script over the 3p-script block, block one 1p script',
        urlRule.ok && urlRule2.ok && r.cdn === 'loaded' && r.track === 'error' && r.p1 === 'error', JSON.stringify(r));
    await page.close();
    await send({ type: 'dashboard:setRules', text: '' });

    // allow overrides filters (even $important), noop doesn't
    await send({ type: 'dashboard:setRules', text: '' });
    await send({ type: 'dashboard:setCustomFilters', trusted: false, text: '||adhost.f.test^$important' });
    await wait(800);
    const adhost = async () => {
        const p = await browser.newPage();
        await p.goto(`${A}/x.html`);
        const v = await p.evaluate(src => new Promise(res => {
            const s = document.createElement('script');
            s.src = src;
            s.onload = () => res('loaded');
            s.onerror = () => res('error');
            document.head.appendChild(s);
        }), `http://adhost.f.test:${P}/ad.js`);
        await p.close();
        return v;
    };
    const before = await adhost();
    await send({ type: 'dashboard:setRules', text: 'site.a.test adhost.f.test * allow' });
    const after = await adhost();
    await send({ type: 'dashboard:setRules', text: '* * 3p block\nsite.a.test adhost.f.test * noop' });
    const noop = await adhost();
    check('dynamic allow overrides filters (even $important); noop leaves them in charge', before === 'error' && after === 'loaded' && noop === 'error', `${before} / ${after} / ${noop}`);
    await send({ type: 'dashboard:setCustomFilters', trusted: false, text: '' });

    // Popup matrix: temporary rule, then save
    await send({ type: 'dashboard:setRules', text: '' });
    await send({ type: 'dashboard:setSetting', name: 'advancedUser', value: true });
    ({ page, r } = await loadFw());
    const tabId = await sw.evaluate(async () => (await chrome.tabs.query({})).find(t => t.url.includes('/fw.html'))?.id);
    const popup = await browser.newPage();
    await popup.setViewport({ width: 300, height: 900 });
    await popup.goto(`chrome-extension://${extId}/ui/popup.html#tab=${tabId}`);
    await wait(1500);
    const rows = await popup.evaluate(() => Array.from(document.querySelectorAll('#fwBody tr td.name')).map(td => td.textContent));
    check('popup matrix lists contacted hostnames', ['cdn.b.test', 'track.c.test', 'img.d.test', 'frame.e.test'].every(h => rows.includes(h)), rows.join(','));
    // Block track.c.test for all sites from the matrix
    await popup.evaluate(() => {
        const tr = Array.from(document.querySelectorAll('#fwBody tr')).find(t => t.querySelector('td.name').textContent === 'track.c.test');
        tr.querySelectorAll('.cell')[0].click();
    });
    await wait(200);
    await popup.click('#fwMenu button[data-action="block"]');
    await wait(1200);
    const cell = await popup.evaluate(() => {
        const tr = Array.from(document.querySelectorAll('#fwBody tr')).find(t => t.querySelector('td.name').textContent === 'track.c.test');
        return { cls: tr.querySelectorAll('.cell')[0].className, pending: document.getElementById('fwPending').textContent, save: document.getElementById('fwSave').disabled };
    });
    check('popup: cell shows the new rule, unsaved', cell.cls.includes('o-block') && cell.pending.startsWith('1') && cell.save === false, JSON.stringify(cell));
    await page.reload({ waitUntil: 'load' });
    await wait(800);
    r = await page.evaluate(() => ({ ...window.__net }));
    check('popup rule applies after reload', r.track === 'error' && r.cdn === 'loaded', JSON.stringify(r));
    await popup.click('#fwSave');
    await wait(800);
    const rules = await send({ type: 'dashboard:getRules' });
    check('popup: Save makes the rule permanent', rules.permanent.includes('* track.c.test * block') && rules.pending === 0, JSON.stringify(rules));
    await popup.screenshot({ path: path.join(ROOT, '.cache', 'popup-firewall.png'), fullPage: true });
    await popup.close();
    await page.close();
    await send({ type: 'dashboard:setRules', text: '' });

    // --- Filter options ----------------------------------------------------
    console.log('Filter options');
    await send({ type: 'dashboard:setCustomFilters', trusted: true, text: [
        '||site.a.test^$script,header=x-ad-test:yes-ad',
        '||cdn.b.test^$script,header=x-ad-test:/^yes-/',
        '/top-test.js$script,top=site.a.test',
        `||skip.test^$doc,urlskip=?to`,
        '*$popunder,domain=site.a.test',
    ].join('\n') });
    await wait(1000);
    ({ page, r } = await loadFw());
    check('$header: script with matching response header blocked', r.hdr === 'error' && r.nohdr === 'loaded', JSON.stringify(r));
    check('$top: blocked when the top-level site matches', r.toptest === 'error', JSON.stringify(r));
    await page.close();
    // $top must not apply on another site
    const other = await browser.newPage();
    await other.goto(`http://site.z.test:${P}/x.html`);
    const otherTop = await other.evaluate(src => new Promise(res => {
        const s = document.createElement('script');
        s.src = src;
        s.onload = () => res('loaded');
        s.onerror = () => res('error');
        document.head.appendChild(s);
    }), `http://cdn.b.test:${P}/top-test.js`);
    check('$top: not applied on other sites', otherTop === 'loaded', otherTop);
    await other.close();

    // urlskip
    hits.length = 0;
    const nav = await browser.newPage();
    await nav.goto(`http://skip.test:${P}/out?id=1&to=${encodeURIComponent(`${A}/dest.html?x=1`)}`, { waitUntil: 'load' }).catch(() => {});
    await wait(1500);
    check('$urlskip: lands on the destination without visiting the tracker', nav.url() === `${A}/dest.html?x=1` && hits.some(h => h.startsWith('skip.test')) === false, `${nav.url()} hits=${hits.join(',')}`);
    await nav.goto(`http://skip.test:${P}/out?nothing=1`, { waitUntil: 'load' }).catch(() => {});
    await wait(1500);
    check('$urlskip: no destination -> the original page loads', nav.url() === `http://skip.test:${P}/out?nothing=1`, nav.url());
    await nav.close();

    // popunder
    const pu = await browser.newPage();
    await pu.goto(`${A}/popunder.html`, { waitUntil: 'load' });
    hits.length = 0;
    await pu.click('#b');
    await wait(2500);
    const urls = await sw.evaluate(async () => (await chrome.tabs.query({})).map(t => t.url));
    check('$popunder: ad tab closed, content tab kept', urls.some(u => u.includes('/content.html')) && urls.some(u => u.includes('ads.x.test')) === false, urls.join(' | '));
    for (const p of await browser.pages()) { if (p.url().includes('content.html')) { await p.close(); } }

    // ipaddress (only with an IP address as hostname, as in uBO on Chromium)
    await send({ type: 'dashboard:setCustomFilters', trusted: true, text: '*$script,ipaddress=127.0.0.1' });
    await wait(800);
    const ip = await browser.newPage();
    await ip.goto(`http://127.0.0.1:${P}/x.html`);
    const ipRes = await ip.evaluate(src => Promise.all(src.map(s => new Promise(res => {
        const e = document.createElement('script');
        e.src = s;
        e.onload = () => res('loaded');
        e.onerror = () => res('error');
        document.head.appendChild(e);
    }))), [`http://127.0.0.1:${P}/ip.js`, `http://site.a.test:${P}/name.js`]);
    check('$ipaddress: IP-address URLs blocked, hostnames not', ipRes[0] === 'error' && ipRes[1] === 'loaded', ipRes.join(','));
    await ip.close();
    await send({ type: 'dashboard:setCustomFilters', trusted: false, text: '' });

    // --- Imported filter lists --------------------------------------------
    console.log('Imported filter lists');
    const status = await send({ type: 'dashboard:setImportedLists', text: `http://lists.test:${P}/lists/main.txt` });
    check('imported list downloaded', status.length === 1 && status[0].error === '' && status[0].filters >= 2, JSON.stringify(status));
    await wait(1000);
    const imp = await browser.newPage();
    await imp.goto(`${A}/imported.html`, { waitUntil: 'load' });
    await wait(800);
    const impRes = await imp.evaluate(srcs => Promise.all(srcs.map(s => new Promise(res => {
        const e = document.createElement('script');
        e.src = s;
        e.onload = () => res('loaded');
        e.onerror = () => res('error');
        document.head.appendChild(e);
    }))).then(r => ({ net: r, hidden: getComputedStyle(document.getElementById('ia')).display, ok: getComputedStyle(document.getElementById('ok')).display })),
    [`http://imported.g.test:${P}/a.js`, `http://included.h.test:${P}/b.js`, `http://cdn.b.test:${P}/c.js`]);
    check('imported list: network filter (and !#include) applied', impRes.net[0] === 'error' && impRes.net[1] === 'error' && impRes.net[2] === 'loaded', JSON.stringify(impRes));
    check('imported list: cosmetic filter applied', impRes.hidden === 'none' && impRes.ok !== 'none', JSON.stringify(impRes));
    await imp.close();
    await send({ type: 'dashboard:setImportedLists', text: '' });

    // --- Cloud storage -----------------------------------------------------
    console.log('Cloud storage');
    await send({ type: 'dashboard:setCustomFilters', trusted: false, text: '||cloud-test.example^' });
    await send({ type: 'dashboard:setRules', text: '* cloud-test.example * block' });
    const pushed = await send({ type: 'dashboard:cloudPush' });
    await send({ type: 'dashboard:setCustomFilters', trusted: false, text: '' });
    await send({ type: 'dashboard:setRules', text: '' });
    const pulled = await send({ type: 'dashboard:cloudPull' });
    const stateAfter = await send({ type: 'dashboard:getState' });
    const rulesAfter = await send({ type: 'dashboard:getRules' });
    check('cloud push/pull restores filters and rules', pushed.ok && pulled.ok &&
        stateAfter.settings.customFilters.includes('||cloud-test.example^') && rulesAfter.permanent.includes('* cloud-test.example * block'),
        JSON.stringify({ pushed, pulled }));
    await send({ type: 'dashboard:setCustomFilters', trusted: false, text: '' });
    await send({ type: 'dashboard:setRules', text: '' });
} finally {
    await browser.close();
    server.close();
}
console.log(failures === 0 ? '\nall passed' : `\n${failures} failure(s)`);
process.exit(failures === 0 ? 0 : 1);
