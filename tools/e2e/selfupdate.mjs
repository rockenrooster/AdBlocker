// Automatic update: when dist/ is rebuilt (build-info.json changes), the
// extension reloads itself onto the new build. Uses a separate build folder.
//   node tools/e2e/selfupdate.mjs
// Note: Chrome disables an unpacked extension which reloads itself unless
// developer mode is on (it is, for anyone who used "Load unpacked"), so the
// test turns developer mode on first.
import { launch } from './chrome.mjs';
import { spawnSync } from 'node:child_process';
import { writeFileSync, rmSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const DIST = path.join(ROOT, '.cache', 'dist-selfupdate');
const wait = ms => new Promise(r => setTimeout(r, ms));

const b = spawnSync(process.execPath, [path.join(ROOT, 'tools', 'build.mjs'), '--offline', '--quiet', `--out=${DIST}`], { stdio: 'inherit' });
if (b.status !== 0) { process.exit(1); }
const marker = path.join(DIST, 'build-info.json');
writeFileSync(marker, JSON.stringify({ buildId: 'old01', built: new Date().toISOString() }));

const browser = await launch({
    headless: true, pipe: true,
    ignoreDefaultArgs: ['--disable-extensions'],
    args: [`--load-extension=${DIST}`, `--disable-extensions-except=${DIST}`],
});
let ok = false;
try {
    const p = await browser.newPage();
    await p.goto('chrome://extensions/');
    await wait(800);
    await p.evaluate(() => chrome.developerPrivate.updateProfileConfiguration({ inDeveloperMode: true }));
    await p.close();
    const swT = await browser.waitForTarget(t => t.type() === 'service_worker' && t.url().endsWith('background/sw.js'), { timeout: 15000 });
    const sw = await swT.worker();
    await wait(3000);
    const before = await sw.evaluate(async () => (await chrome.storage.session.get('runningBuild')).runningBuild);
    writeFileSync(marker, JSON.stringify({ buildId: 'new02', built: new Date().toISOString() }));
    // The extension reloads only while the computer is idle (never during
    // browsing): the test stands in "idle" for the person at this computer,
    // then runs the periodic check now.
    await sw.evaluate(() => { chrome.idle.queryState = async () => 'idle'; });
    await sw.evaluate(() => chrome.alarms.create('build-check', { when: Date.now() + 300 })).catch(() => {});
    const t0 = Date.now();
    let after = 'not reloaded';
    while (Date.now() - t0 < 30000) {
        await wait(2000);
        const t = browser.targets().find(t => t.type() === 'service_worker' && t.url().endsWith('background/sw.js') && t !== swT);
        if (t) {
            await wait(3000);
            after = await (await t.worker()).evaluate(async () => (await chrome.storage.session.get('runningBuild')).runningBuild).catch(e => `error ${e.message}`);
            break;
        }
    }
    ok = before === 'old01' && after === 'new02';
    console.log(`  ${ok ? 'ok   ' : 'FAIL '} self-reload onto a new build: before=${before} after=${after} (${Math.round((Date.now() - t0) / 1000)} s)`);
} finally {
    await browser.close();
    rmSync(DIST, { recursive: true, force: true });
}
process.exit(ok ? 0 : 1);
