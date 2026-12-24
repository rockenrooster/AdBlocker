// Cloud storage (as in uBO): push/pull the user's filters, rules, trusted
// sites and settings through chrome.storage.sync (Chrome Sync), gzip-
// compressed and split into chunks (8 KB per item, 100 KB in all).

const CHUNK = 7000;
const MAX_CHUNKS = 12;

async function gzipBase64(text) {
    const stream = new Blob([text]).stream().pipeThrough(new CompressionStream('gzip'));
    const buf = new Uint8Array(await new Response(stream).arrayBuffer());
    let bin = '';
    for (let i = 0; i < buf.length; i += 0x8000) { bin += String.fromCharCode(...buf.subarray(i, i + 0x8000)); }
    return btoa(bin);
}

async function gunzipBase64(b64) {
    const bin = atob(b64);
    const bytes = Uint8Array.from(bin, c => c.charCodeAt(0));
    const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
    return new Response(stream).text();
}

export async function cloudInfo() {
    try {
        const r = await chrome.storage.sync.get('cloudMeta');
        return r.cloudMeta || null;
    } catch {
        return null;
    }
}

export async function cloudPush(data) {
    const b64 = await gzipBase64(JSON.stringify(data));
    const chunks = [];
    for (let i = 0; i < b64.length; i += CHUNK) { chunks.push(b64.slice(i, i + CHUNK)); }
    if (chunks.length > MAX_CHUNKS) {
        return { ok: false, error: `Too large for Chrome Sync (${Math.round(b64.length / 1024)} KB compressed)` };
    }
    const items = { cloudMeta: { time: Date.now(), chunks: chunks.length, size: b64.length } };
    chunks.forEach((c, i) => { items[`cloud${i}`] = c; });
    try {
        const stale = [];
        for (let i = chunks.length; i < MAX_CHUNKS; i++) { stale.push(`cloud${i}`); }
        await chrome.storage.sync.remove(stale);
        await chrome.storage.sync.set(items);
    } catch (e) {
        return { ok: false, error: e.message };
    }
    return { ok: true, meta: items.cloudMeta };
}

export async function cloudPull() {
    const meta = await cloudInfo();
    if (meta === null) { return { ok: false, error: 'Nothing in the cloud yet' }; }
    const keys = Array.from({ length: meta.chunks }, (_, i) => `cloud${i}`);
    const r = await chrome.storage.sync.get(keys);
    if (keys.some(k => typeof r[k] !== 'string')) { return { ok: false, error: 'Cloud data incomplete (still syncing?)' }; }
    try {
        return { ok: true, data: JSON.parse(await gunzipBase64(keys.map(k => r[k]).join(''))), meta };
    } catch (e) {
        return { ok: false, error: `Unreadable cloud data: ${e.message}` };
    }
}
