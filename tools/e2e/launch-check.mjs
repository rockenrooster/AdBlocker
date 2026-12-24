// One test browser, to check that launching Chrome for the tests has no side
// effects (see chrome.mjs): no blank-password sign-in attempt, no Start Menu
// shortcut. Run it alone, and look at the Windows Security log (event 4625,
// failed sign-in) for the time it runs.
//   node tools/e2e/launch-check.mjs [--secs=120]
import { launch } from './chrome.mjs';
import { readFileSync, statSync, rmSync } from 'node:fs';
import path from 'node:path';

const secs = Number(process.argv.find(a => a.startsWith('--secs='))?.slice(7) || 120);
const shortcut = path.join(process.env.APPDATA || '', 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Search with Chromium.lnk');
const stamp = () => { try { return statSync(shortcut).mtime.toISOString(); } catch { return 'absent'; } };
const fromChrome = v => new Date(Number(BigInt(v) / 1000n - 11644473600000n)).toISOString();

const shortcutBefore = stamp();
const started = new Date();
console.log(`Started ${started.toLocaleTimeString()}; one headless test browser for ${secs} s.`);
const browser = await launch({ headless: true, pipe: true, args: ['--no-first-run'], keepProfile: true });
const dir = browser.profileDir;
const seeded = JSON.parse(readFileSync(path.join(dir, 'Local State'), 'utf8')).password_manager;
try {
    const page = await browser.newPage();
    await page.goto('about:blank');
    await new Promise(r => setTimeout(r, secs * 1000));
} finally {
    await browser.close();
}
const after = JSON.parse(readFileSync(path.join(dir, 'Local State'), 'utf8')).password_manager || {};
rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
console.log(`Ended ${new Date().toLocaleTimeString()}.`);
console.log(`Seeded check result: blank=${seeded.os_password_blank}, last changed ${fromChrome(seeded.os_password_last_changed)}`);
// Chrome writes the password's real change time + 1 s back after every
// check, whether it signed in or not (CheckBlankPassword in
// password_manager_util_win.cc); it signs in only when that time is later
// than the stored one.
if (after.os_password_last_changed && after.os_password_last_changed !== seeded.os_password_last_changed) {
    const real = BigInt(after.os_password_last_changed) - 1000000n;   // Chrome stores the change time + 1 s
    console.log(`Chrome ran its check: password last changed ${fromChrome(String(real))}; ${real <= BigInt(seeded.os_password_last_changed) ? 'not after the seeded time, so it skipped the sign-in attempt' : 'AFTER the seeded time: it signed in (failed sign-in logged)'}`);
} else {
    console.log('Chrome did not run its check during this launch (no sign-in attempt).');
}
const shortcutAfter = stamp();
console.log(`Start Menu shortcut: before ${shortcutBefore}, after ${shortcutAfter}${shortcutAfter !== shortcutBefore ? ' (CHANGED)' : ' (untouched)'}`);
