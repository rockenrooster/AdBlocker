// Smoke test: load the built extension and inspect the service worker state.
import { launch } from './chrome.mjs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const DIST = path.join(ROOT, 'dist');

const browser = await launch({
    headless: true,
    pipe: true,
    enableExtensions: [DIST],
    args: ['--no-first-run', '--no-default-browser-check'],
});
try {
    const swTarget = await browser.waitForTarget(t => t.type() === 'service_worker' && t.url().endsWith('background/sw.js'), { timeout: 20000 });
    const worker = await swTarget.worker();
    worker.on('console', m => console.log('[sw]', m.type(), m.text()));
    await new Promise(r => setTimeout(r, 3000));
    const info = await worker.evaluate(async () => {
        const rulesets = await chrome.declarativeNetRequest.getEnabledRulesets();
        const dyn = await chrome.declarativeNetRequest.getDynamicRules();
        const scripts = await chrome.scripting.getRegisteredContentScripts();
        const avail = await chrome.declarativeNetRequest.getAvailableStaticRuleCount();
        return { rulesets, dynamic: dyn.length, scripts: scripts.map(s => `${s.id} (${s.matches.length} matches)`), avail };
    });
    console.log(JSON.stringify(info, null, 1));
} finally {
    await browser.close();
}
