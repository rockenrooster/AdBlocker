// Screenshots of the extension UI (for visual review).
import { launch } from './chrome.mjs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const OUT = process.argv[2] || path.join(ROOT, '.cache');
const wait = ms => new Promise(r => setTimeout(r, ms));
const browser = await launch({ headless: true, pipe: true, enableExtensions: [path.join(ROOT, 'dist')], args: ['--no-first-run'] });
try {
    const sw = await browser.waitForTarget(t => t.type() === 'service_worker' && t.url().endsWith('background/sw.js'));
    const extId = new URL(sw.url()).host;
    await wait(2000);
    const site = await browser.newPage();
    await site.goto('https://www.theguardian.com/international', { waitUntil: 'domcontentloaded', timeout: 60000 }).catch(() => {});
    await wait(8000);
    const tabId = await (await sw.worker()).evaluate(async () => (await chrome.tabs.query({})).find(t => t.url.includes('theguardian'))?.id);
    for (const scheme of ['light', 'dark']) {
        const popup = await browser.newPage();
        await popup.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: scheme }]);
        await popup.setViewport({ width: 300, height: 560 });
        await popup.goto(`chrome-extension://${extId}/ui/popup.html#tab=${tabId}`);
        await wait(1500);
        await popup.evaluate(() => { document.getElementById('domainsBox').open = true; });
        await popup.screenshot({ path: path.join(OUT, `popup-${scheme}.png`), fullPage: true });
        await popup.close();
    }
    const dash = await browser.newPage();
    await dash.setViewport({ width: 1100, height: 900 });
    await (await sw.worker()).evaluate(async () => {
        const s = (await chrome.storage.local.get('settings')).settings || {};
        await chrome.storage.local.set({ settings: { ...s, firewallRules: '* * 3p-frame block\n* * 3p-script block\nexample.com * 3p-script noop\n* doubleclick.net * block' } });
    });
    for (const pane of ['settings', 'lists', 'custom', 'rules']) {
        await dash.goto(`chrome-extension://${extId}/ui/dashboard.html#${pane}`);
        await wait(1200);
        await dash.screenshot({ path: path.join(OUT, `dashboard-${pane}.png`), fullPage: true });
    }
    const logger = await browser.newPage();
    await logger.setViewport({ width: 1200, height: 700 });
    await logger.goto(`chrome-extension://${extId}/ui/logger.html#tab=${tabId}`);
    await wait(500);
    await site.reload({ waitUntil: 'domcontentloaded' }).catch(() => {});
    await wait(6000);
    await logger.bringToFront();
    await logger.select('#statusFilter', 'blocked');
    await wait(500);
    await logger.screenshot({ path: path.join(OUT, 'logger.png') });
    await site.bringToFront();
    const picker = await (await sw.worker()).evaluate(async id => {
        await chrome.scripting.executeScript({ target: { tabId: id }, files: ['content/picker.js'] });
        return true;
    }, tabId);
    await site.setViewport({ width: 1200, height: 800 });
    await wait(500);
    await site.mouse.click(400, 300);
    await wait(800);
    await site.screenshot({ path: path.join(OUT, 'picker.png') });
    console.log('screenshots written to', OUT, picker);
} finally {
    await browser.close();
}
