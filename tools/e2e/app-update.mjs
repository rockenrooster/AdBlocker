// The new-version check in a real browser: the daily alarm, the popup's
// notice and its button, the dashboard; also the installer's steps page.
//   node tools/e2e/app-update.mjs [--ext=<built extension>] [--shots=<folder>]
import { launch } from './chrome.mjs';
import path from 'node:path';
import { mkdirSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const opt = (name, def) => process.argv.find(a => a.startsWith(`--${name}=`))?.slice(name.length + 3) ?? def;
const EXT = path.resolve(opt('ext', path.join(ROOT, 'dist')));
const SHOTS = opt('shots', '');
if (SHOTS) { mkdirSync(SHOTS, { recursive: true }); }
const wait = ms => new Promise(r => setTimeout(r, ms));
let failures = 0;
const check = (name, ok, info = '') => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : `  ${info}`}`); if (!ok) { failures++; } };

const browser = await launch({ headless: true, pipe: true, enableExtensions: [EXT], args: ['--no-first-run'] });
try {
    const target = await browser.waitForTarget(t => t.type() === 'service_worker' && t.url().endsWith('background/sw.js'));
    const id = new URL(target.url()).host;
    const sw = await target.worker();
    await wait(3000);
    const open = async (url, scheme, width, height) => {
        const page = await browser.newPage();
        page.errors = [];
        page.on('pageerror', e => page.errors.push(e.message));
        await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: scheme }]);
        await page.setViewport({ width, height });
        await page.goto(url);
        await wait(1200);
        return page;
    };
    const shot = async (page, name) => { if (SHOTS) { await page.screenshot({ path: path.join(SHOTS, `${name}.png`), fullPage: true }); } };
    const popupUrl = `chrome-extension://${id}/ui/popup.html`;
    const notice = p => p.$eval('#appUpdate', e => (e.classList.contains('hidden') ? '' : e.innerText));

    // The alarm asks GitHub (the real latest release)
    await sw.evaluate(() => chrome.alarms.create('build-check', { when: Date.now() + 300 }));
    let stored;
    for (let i = 0; i < 20 && !stored?.tried; i++) { await wait(500); stored = (await sw.evaluate(() => chrome.storage.local.get('appUpdate'))).appUpdate; }
    check('the alarm asks GitHub', /^\d+\.\d+/.test(stored?.latest ?? '') && stored.failed === false, JSON.stringify(stored));

    const dash = await open(`chrome-extension://${id}/ui/dashboard.html#about`, 'light', 900, 700);
    check('dashboard: up to date', /up to date/.test(await dash.$eval('#appUpdateStatus', e => e.textContent)), await dash.$eval('#appUpdateStatus', e => e.textContent));
    let popup = await open(popupUrl, 'light', 300, 200);
    check('popup: no notice when up to date', await notice(popup) === '');
    await popup.close();

    // As if a newer release were out
    await sw.evaluate(() => chrome.storage.local.set({ appUpdate: { latest: '99.0.0', checked: Date.now(), tried: Date.now() } }));
    for (const scheme of ['dark', 'light']) {
        popup = await open(popupUrl, scheme, 300, 200);
        check(`popup (${scheme}): notice`, /99\.0\.0/.test(await notice(popup)) && popup.errors.length === 0, `${await notice(popup)} ${popup.errors}`);
        await shot(popup, `popup-update-${scheme}`);
        if (scheme === 'dark') { await popup.close(); }
    }
    const opened = browser.waitForTarget(t => t.url().startsWith('https://github.com/rockenrooster/AdBlocker/releases'), { timeout: 15000 }).then(() => true, () => false);
    await popup.click('#appUpdateBtn');
    check('popup: Download opens the releases page', await opened);
    await dash.bringToFront();
    await dash.reload(); await wait(1200);
    check('dashboard: update offered', await dash.$eval('#openAppUpdate', e => !e.classList.contains('hidden')));
    await shot(dash, 'dashboard-update');
    await dash.click('#checkAppUpdate');
    await wait(3000);
    check('dashboard: Check for updates asks again', /up to date/.test(await dash.$eval('#appUpdateStatus', e => e.textContent)) && dash.errors.length === 0, `${await dash.$eval('#appUpdateStatus', e => e.textContent)} ${dash.errors}`);

    // The installer's page (its clipboard call is recorded, not made)
    for (const scheme of ['light', 'dark']) {
        const steps = await open(pathToFileURL(path.join(ROOT, 'installer', 'add-to-chrome.html')).href, scheme, 900, 760);
        const folder = await steps.$eval('#folder', e => e.textContent);
        check(`steps page (${scheme}): folder`, folder === path.join(ROOT, 'installer', 'extension'), folder);
        const copied = await steps.evaluate(async () => {
            const got = [];
            Object.defineProperty(navigator, 'clipboard', { value: { writeText: async t => { got.push(t); } } });
            for (const b of document.querySelectorAll('button[data-copy]')) { b.click(); }
            await new Promise(r => setTimeout(r, 100));
            return [...got, document.querySelector('button').textContent];
        });
        check(`steps page (${scheme}): copy buttons`, copied[0] === 'chrome://extensions' && copied[1] === folder && copied[2] === 'Copied', JSON.stringify(copied));
        await shot(steps, `steps-${scheme}`);
    }
} finally {
    await browser.close();
}
console.log(failures ? `${failures} failed` : 'all passed');
process.exit(failures ? 1 : 0);
