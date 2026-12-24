// New versions of AdBlocker itself: once a day, asks GitHub for the latest
// release and, when it is newer, lets the popup offer it. Nothing is
// downloaded or installed here. (New filter lists come on their own: see
// checkForNewBuild in sw.js.)

import { getSettings } from './state.js';

const REPO = 'rockenrooster/AdBlocker';
const DAY = 24 * 3600 * 1000;
const RETRY = 3 * 3600 * 1000;   // after a failed check
const TIMEOUT = 15000;

/** The page of the latest release (never an address from the response). */
export const RELEASES_URL = `https://github.com/${REPO}/releases/latest`;

/** 'v1.2.0' -> [1, 2, 0]; null when it isn't a plain version. */
export function parseVersion(text) {
    const m = /^v?(\d{1,5}(?:\.\d{1,5}){0,3})$/.exec(String(text ?? '').trim());
    return m ? m[1].split('.').map(Number) : null;
}

export function isNewer(candidate, current) {
    const a = parseVersion(candidate), b = parseVersion(current);
    if (a === null || b === null) { return false; }
    for (let i = 0; i < 4; i++) {
        const d = (a[i] ?? 0) - (b[i] ?? 0);
        if (d !== 0) { return d > 0; }
    }
    return false;
}

const currentVersion = () => chrome.runtime.getManifest().version;

/**
 * Asks GitHub when a check is due (or `force`d, by the user). The request
 * carries no cookies and nothing about the user or this browser's settings.
 */
export async function checkAppUpdate({ force = false } = {}) {
    if (force === false && (await getSettings()).checkAppUpdates !== true) { return; }
    const { appUpdate = {} } = await chrome.storage.local.get('appUpdate');
    const now = Date.now();
    const age = now - (appUpdate.tried ?? 0);
    const due = appUpdate.failed ? RETRY : DAY;
    if (force === false && age >= 0 && age < due) { return; }
    const next = { ...appUpdate, tried: now, failed: false };
    try {
        const r = await fetch(`https://api.github.com/repos/${REPO}/releases/latest`, {
            cache: 'no-store',
            credentials: 'omit',
            headers: { Accept: 'application/vnd.github+json' },
            signal: AbortSignal.timeout(TIMEOUT),
        });
        if (r.ok === false) { throw new Error(`HTTP ${r.status}`); }
        const version = parseVersion((await r.json()).tag_name);
        if (version === null) { throw new Error('no version in the release'); }
        next.latest = version.join('.');
        next.checked = now;
    } catch (e) {
        console.warn('update check:', e.message);
        next.failed = true;
    }
    await chrome.storage.local.set({ appUpdate: next });
}

/** For the popup and the dashboard. `available`: the newer version, or ''. */
export async function appUpdateStatus() {
    const { appUpdate = {} } = await chrome.storage.local.get('appUpdate');
    const on = (await getSettings()).checkAppUpdates === true;
    return {
        available: isNewer(appUpdate.latest, currentVersion()) ? appUpdate.latest : '',
        checked: appUpdate.checked ?? 0,
        failed: appUpdate.failed === true,
        on,
        url: RELEASES_URL,
    };
}
