// Starting Chrome for the tests without side effects on this computer. Every
// test script launches Chrome through launch() below, never puppeteer.launch().
//
// - Failed Windows sign-ins: Chrome checks whether the account's password is
//   blank by signing in with an empty one (LogonUser in
//   chrome/browser/password_manager/password_manager_util_win.cc), unless the
//   profile's Local State already holds a result at least as new as the
//   password's last change. Throwaway test profiles held none, so every test
//   browser logged a failed sign-in, and a run of tests locked the account.
//   Each test profile is seeded with "not blank, checked now" before Chrome
//   starts, so Chrome skips the sign-in attempt.
// - Start Menu shortcut: Chrome for Testing creates "Search with Chromium"
//   for its system-wide search box (feature OmniboxEverywhere): disabled.
import puppeteer from 'puppeteer';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync, readdirSync, statSync, existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const PREFIX = 'adblocker-test-profile-';
const live = new Set();   // profiles of this process, removed at exit at the latest
process.once('exit', () => {
    for (const dir of live) { try { rmSync(dir, { recursive: true, force: true }); } catch { } }
});

// base::Time's internal value: microseconds since 1601-01-01 UTC.
const chromeNow = () => String((BigInt(Date.now()) + 11644473600000n) * 1000n);

// The cached result of Chrome's blank-password check, in Local State.
export function seedProfile(dir) {
    mkdirSync(dir, { recursive: true });
    const file = path.join(dir, 'Local State');
    let state = {};
    try { state = JSON.parse(readFileSync(file, 'utf8')); } catch { }
    state.password_manager = {
        ...(state.password_manager || {}),
        os_password_blank: false,
        os_password_last_changed: chromeNow(),   // int64 prefs are strings
    };
    writeFileSync(file, JSON.stringify(state));
}

// Profiles left behind by interrupted runs.
function removeStaleProfiles() {
    const tmp = os.tmpdir();
    let names = [];
    try { names = readdirSync(tmp); } catch { }
    for (const name of names) {
        if (name.startsWith(PREFIX) === false) { continue; }
        const dir = path.join(tmp, name);
        try {
            // Not a profile in use: Chrome keeps a lockfile in it while running
            if (existsSync(path.join(dir, 'lockfile'))) { continue; }
            if (Date.now() - statSync(dir).mtimeMs > 6 * 3600 * 1000) { rmSync(dir, { recursive: true, force: true }); }
        } catch { }
    }
}

// options.keepProfile: leave the profile for the caller (browser.profileDir).
export async function launch(options = {}) {
    // Anything which would make Puppeteer or Chrome use another (unseeded)
    // profile is refused.
    if (options.userDataDir || options.ignoreDefaultArgs === true || (options.args || []).some(a => a.startsWith('--user-data-dir'))) {
        throw new Error('launch(): test profiles are made here (no userDataDir, --user-data-dir or ignoreDefaultArgs: true)');
    }
    const { keepProfile = false, ...launchOptions } = options;
    removeStaleProfiles();
    const dir = mkdtempSync(path.join(os.tmpdir(), PREFIX));
    seedProfile(dir);
    live.add(dir);
    const remove = () => {
        try { rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); live.delete(dir); } catch { }
    };
    let browser;
    try {
        browser = await puppeteer.launch({
            ...launchOptions,
            userDataDir: dir,
            args: [...(launchOptions.args || []), '--disable-features=OmniboxEverywhere'],
        });
    } catch (e) {
        remove();
        throw e;
    }
    browser.profileDir = dir;
    if (keepProfile) { return browser; }
    const close = browser.close.bind(browser);
    browser.close = async () => {
        try { await close(); } finally { remove(); }
    };
    browser.once('disconnected', () => setTimeout(remove, 1000));
    return browser;
}
