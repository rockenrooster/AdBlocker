import test from 'node:test';
import assert from 'node:assert/strict';

const store = {};
let installed = '1.0.0';
globalThis.chrome = {
    runtime: { getManifest: () => ({ version: installed }), getURL: p => p },
    storage: {
        local: {
            get: async k => (k in store ? { [k]: structuredClone(store[k]) } : {}),
            set: async o => { Object.assign(store, structuredClone(o)); },
        },
        onChanged: { addListener() {} },
    },
};
const requests = [];
let answer = () => Response.json({ tag_name: 'v1.1.0', html_url: 'https://evil.example/' });
globalThis.fetch = async (url, init) => { requests.push({ url, init }); return answer(); };
console.warn = () => {};

const { parseVersion, isNewer, checkAppUpdate, appUpdateStatus, RELEASES_URL } = await import('../../src/background/app-update.js');
const { saveSettings, getSettings } = await import('../../src/background/state.js');
const reset = async () => { delete store.appUpdate; requests.length = 0; installed = '1.0.0'; await saveSettings({ checkAppUpdates: true }); };
const HOUR = 3600 * 1000;

test('app update: versions', () => {
    assert.deepEqual(parseVersion('v1.10.0'), [1, 10, 0]);
    for (const bad of ['', null, 'latest', 'v1.0-beta', '1.0.0.0.0', '<b>1</b>']) { assert.equal(parseVersion(bad), null); }
    assert.equal(isNewer('1.10.0', '1.9.9'), true);
    assert.equal(isNewer('1.1', '1.1.0'), false);
    assert.equal(isNewer('1.0.0', '1.1.0'), false);
    assert.equal(isNewer('nonsense', '1.0.0'), false);
});

test('app update: offered when newer, gone once installed', async () => {
    await reset();
    await checkAppUpdate();
    const s = await appUpdateStatus();
    assert.equal(s.available, '1.1.0');
    assert.equal(s.url, RELEASES_URL);   // not the address in the answer
    assert.equal(requests[0].url, 'https://api.github.com/repos/rockenrooster/AdBlocker/releases/latest');
    assert.equal(requests[0].init.credentials, 'omit');
    installed = '1.1.0';
    assert.equal((await appUpdateStatus()).available, '');
});

test('app update: once a day; sooner after a failure; at once when asked', async () => {
    await reset();
    await checkAppUpdate();
    await checkAppUpdate();
    assert.equal(requests.length, 1);
    store.appUpdate.tried -= 25 * HOUR;
    await checkAppUpdate();
    assert.equal(requests.length, 2);

    const good = answer;
    answer = () => new Response('', { status: 403 });
    await checkAppUpdate({ force: true });
    assert.equal(requests.length, 3);
    let s = await appUpdateStatus();
    assert.equal(s.failed, true);
    assert.equal(s.available, '1.1.0');  // what was known stays
    await checkAppUpdate();
    assert.equal(requests.length, 3);
    answer = good;
    store.appUpdate.tried -= 4 * HOUR;
    await checkAppUpdate();
    s = await appUpdateStatus();
    assert.equal(requests.length, 4);
    assert.equal(s.failed, false);
});

test('app update: off means no request, unless asked', async () => {
    assert.equal((await getSettings()).checkAppUpdates, true);   // on by default
    await reset();
    await saveSettings({ checkAppUpdates: false });
    await checkAppUpdate();
    assert.equal(requests.length, 0);
    await checkAppUpdate({ force: true });
    assert.equal(requests.length, 1);
});
