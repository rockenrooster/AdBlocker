// Real commercial breaks without a browser: the Twitch module's worker code
// (src/platform/twitch.js) runs in Node, fed like Twitch's player (master
// playlist, then the media playlist every 2 s, then every new segment). For
// each break it reports what the player would get: ad slots filled from the
// broadcast's recording or with filler, ads let through, and whether the
// recording chunks decode and follow each other. No Chrome is started.
//   node tools/e2e/twitch-breaks-node.mjs [--channels=a,b] [--minutes=30] [--out=dir]
//                                          [--simulate=N [--simulate-length=segments]]   (a simulated break, to check the harness)
// (needs ffprobe/ffmpeg; one child process per channel)
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { execFileSync, spawn } from 'node:child_process';
import { MessageChannel } from 'node:worker_threads';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const args = process.argv.slice(2);
const opt = (name, def) => args.find(a => a.startsWith(`--${name}=`))?.slice(name.length + 3) ?? def;
const minutes = Number(opt('minutes', 30));
const outDir = path.resolve(opt('out', path.join(os.tmpdir(), 'twitch-breaks-node')));
const CID = 'kimne78kx3ncx6brgo4mv6wki5h1ko';
const wait = ms => new Promise(r => setTimeout(r, ms));
const rnd = (n, chars = 'abcdefghijklmnopqrstuvwxyz0123456789') => Array.from({ length: n }, () => chars[Math.floor(Math.random() * chars.length)]).join('');

const child = opt('child', '');
if (child === '') {
    // Parent: one child process per channel (the worker code replaces the
    // global fetch, so each channel needs its own process).
    const channels = opt('channels', '').split(',').filter(Boolean);
    if (channels.length === 0) { console.error("Name live channels: --channels=a,b"); process.exit(1); }
    mkdirSync(outDir, { recursive: true });
    console.log(`Watching ${channels.join(', ')} for ${minutes} min (no browser); files in ${outDir}`);
    const results = await Promise.all(channels.map(ch => new Promise(resolve => {
        const p = spawn(process.execPath, [fileURLToPath(import.meta.url), `--child=${ch}`, `--minutes=${minutes}`, `--out=${outDir}`, ...args.filter(a => a.startsWith('--simulate'))], { stdio: ['ignore', 'pipe', 'inherit'] });
        let out = '';
        p.stdout.on('data', d => { out += d; for (const line of String(d).split('\n')) { if (line.startsWith('  ')) { process.stdout.write(`${line}\n`); } } });
        p.on('close', () => {
            const m = /^RESULT (.*)$/m.exec(out);
            resolve(m ? JSON.parse(m[1]) : { channel: ch, error: 'no result' });
        });
    })));
    console.log('\nPer break (a break = the playlist edge showing ads):');
    let breaks = 0, leaked = 0, failed = 0, notContinuous = 0, recSlots = 0, fillerSlots = 0;
    for (const r of results) {
        if (r.error) { console.log(`  ${r.channel}: ${r.error}`); continue; }
        if (r.breaks.length === 0) { console.log(`  ${r.channel}: no break in ${minutes} min`); }
        for (const b of r.breaks) {
            breaks += 1;
            leaked += b.adSegmentsServed;
            failed += b.recordingFailed;
            notContinuous += b.gaps;
            recSlots += b.recording;
            fillerSlots += b.filler;
            console.log(`  ${r.channel} at ${b.start}: ${b.slots} ad slots -> ${b.recording} from the recording (${b.recordingOk} decoded, ${b.recordingFailed} failed), ${b.filler} filler, ${b.backup} other session, ${b.adSegmentsServed} ads let through; recording ${b.delay ? `${Math.round(b.delay / 1000)} s behind live` : 'not used'}${b.recordingNote ? ` (${b.recordingNote})` : ''}; chunk continuity ${b.gaps === 0 ? 'ok' : `${b.gaps} gap(s)`}`);
        }
    }
    console.log(`\n${breaks} break(s): ${recSlots} slots from the recording, ${fillerSlots} filler, ${leaked} ad segments let through, ${failed} recording chunks failed, ${notContinuous} continuity gaps`);
    process.exit(0);
}

// --- Child: one channel ---
const src = readFileSync(path.join(ROOT, 'src/platform/twitch.js'), 'utf8');
const body = src.slice(src.indexOf('function workerMain(initialConfig) {'), src.indexOf('const NativeWorker = window.Worker;'));
const candidates = new Function(`return ${/const CANDIDATES = (\[[\s\S]*?\n\]);/.exec(src)[1]}`)();
const filler = readFileSync(path.join(ROOT, 'assets/twitch-filler.ts')).toString('base64');
const t0 = Date.now();
const el = () => `${Math.round((Date.now() - t0) / 1000)}s`;
const say = text => console.log(`  ${child} ${el()} ${text}`);

const listeners = [];
globalThis.self = { addEventListener: (type, fn) => listeners.push(fn), fetch: (input, init) => fetch(input, init) };
new Function(`return ${body}`)()({ candidates, filler, debug: true, recording: true, proxy: false,
    simulate: Number(opt('simulate', 0)), simulateLength: Number(opt('simulate-length', 15)), simulateBackup: '' });
const { port1, port2 } = new MessageChannel();
const deviceId = rnd(32);
const adStates = [];
port1.on('message', async m => {
    if (m.type === 'gql') {
        try {
            const r = await fetch('https://gql.twitch.tv/gql', { method: 'POST', body: JSON.stringify(m.body), headers: { 'Client-ID': CID, 'Content-Type': 'text/plain;charset=UTF-8', 'X-Device-Id': m.fresh ? rnd(32) : deviceId } });
            port1.postMessage({ type: 'gqlResponse', id: m.id, status: r.status, body: await r.text() });
        } catch (e) {
            port1.postMessage({ type: 'gqlResponse', id: m.id, status: 0, error: String(e) });
        }
    } else if (m.type === 'adState') {
        adStates.push({ at: el(), ...m });
        say(`ad state: ${m.active ? `${m.mode}${m.recSoon ? ' (recording soon)' : ''}${m.mode === 'recording' ? `, ${Math.round(m.delay / 1000)} s behind live` : ''}` : 'over'}`);
    } else if (m.type === 'log' && /recording|hung|failed|stream start moved|new broadcast/.test(m.args.join(' '))) {
        say(m.args.join(' '));
    }
});
for (const fn of listeners) { fn({ data: { __adblockerInit: true, config: {} }, ports: [port2], stopImmediatePropagation() {} }); }

// The player: token, master playlist, a variant's media playlist every 2 s
const query = 'query PlaybackAccessToken_Template($login: String!, $isLive: Boolean!, $vodID: ID!, $isVod: Boolean!, $playerType: String!, $platform: String!) {  streamPlaybackAccessToken(channelName: $login, params: {platform: $platform, playerBackend: "mediaplayer", playerType: $playerType}) @include(if: $isLive) {    value    signature   __typename  }  videoPlaybackAccessToken(id: $vodID, params: {platform: $platform, playerBackend: "mediaplayer", playerType: $playerType}) @include(if: $isVod) {    value    signature   __typename  }}';
const result = { channel: child, breaks: [] };
try {
    const tr = await fetch('https://gql.twitch.tv/gql', { method: 'POST', headers: { 'Client-ID': CID, 'Content-Type': 'text/plain', 'X-Device-Id': deviceId },
        body: JSON.stringify({ operationName: 'PlaybackAccessToken_Template', query, variables: { isLive: true, login: child, isVod: false, vodID: '', playerType: 'site', platform: 'web' } }) });
    const tok = (await tr.json()).data.streamPlaybackAccessToken;
    const u = new URL(`https://usher.ttvnw.net/api/channel/hls/${child}.m3u8`);
    for (const [k, v] of Object.entries({ allow_source: 'true', fast_bread: 'true', p: String(1000000 + Math.floor(Math.random() * 8999999)), platform: 'web', play_session_id: rnd(32, '0123456789abcdef'),
        player_backend: 'mediaplayer', player_type: 'site', playlist_include_framerate: 'true', reassignments_supported: 'true', sig: tok.signature, supported_codecs: 'h264', token: tok.value })) { u.searchParams.set(k, v); }
    const master = await (await self.fetch(u.href)).text();
    const variants = [];
    const lines = master.split('\n');
    for (let i = 0; i < lines.length; i++) { if (lines[i].startsWith('#EXT-X-STREAM-INF')) { variants.push({ inf: lines[i], uri: lines[i + 1] }); } }
    const variant = variants.find(v => /VIDEO="720p60"/.test(v.inf)) || variants[0];
    say(`playing ${(/VIDEO="([^"]+)"/.exec(variant.inf) || [])[1]} (${variants.length} variants)`);

    const seen = new Map();   // seq -> { uri, source, extinf, discontinuity }
    let current = null;       // the break being recorded
    const closeBreak = () => {
        if (current === null) { return; }
        result.breaks.push(current);
        current = null;
    };
    const checkChunk = async (slot, bytes) => {
        const f = path.join(outDir, `${child}-${slot.seq}.ts`);
        writeFileSync(f, bytes);
        try {
            const [start, dur] = execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=start_time,duration', '-of', 'csv=p=0', f]).toString().trim().split(',').map(Number);
            const key = execFileSync('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-read_intervals', '%+#1', '-show_entries', 'frame=key_frame', '-of', 'csv=p=0', f]).toString().trim().startsWith('1');
            return { ok: Number.isFinite(start) && dur > 0.5 && key, start, dur };
        } catch {
            return { ok: false };
        }
    };
    while (Date.now() - t0 < minutes * 60000) {
        await wait(2000);
        let text;
        try { text = await (await self.fetch(variant.uri)).text(); } catch (e) { say(`playlist error ${e.message}`); continue; }
        let seq = parseInt((/#EXT-X-MEDIA-SEQUENCE:(\d+)/.exec(text) || [])[1] || '0', 10);
        let extinf = '', disc = false;
        for (const line of text.split('\n')) {
            if (line.startsWith('#EXTINF:')) { extinf = line; continue; }
            if (line.startsWith('#EXT-X-DISCONTINUITY')) { disc = true; continue; }
            if (line === '' || line.startsWith('#')) { continue; }
            const uri = line.trim();
            if (seen.has(seq) === false) {
                const source = uri.includes('adblocker-filler.invalid/rec/') ? 'recording' : uri.includes('adblocker-filler.invalid') ? 'filler' : 'live';
                const isAdUri = /,live\s*$/.test(extinf) === false;   // an ad segment as such
                const slot = { seq, uri, source, disc, adLeak: source === 'live' && isAdUri };
                seen.set(seq, slot);
                // A break: from the first slot the module replaced (or an ad
                // let through) to the next live slot.
                if (source !== 'live' || slot.adLeak) {
                    const lastState = adStates[adStates.length - 1];
                    if (!lastState || lastState.active === false) {
                        say(`slot replaced outside a break: seq ${seq} ${source} "${extinf.slice(8, 60)}" (playlist ${(/#EXT-X-MEDIA-SEQUENCE:(\d+)/.exec(text) || [])[1]}..${seq})`);
                    }
                    if (current === null) {
                        current = { start: el(), slots: 0, recording: 0, recordingOk: 0, recordingFailed: 0, filler: 0, backup: 0, adSegmentsServed: 0, delay: 0, gaps: 0, recordingNote: '', frameSaved: false, chunkResults: [] };
                    }
                    current.slots += 1;
                    if (slot.adLeak) { current.adSegmentsServed += 1; }
                    else if (source === 'filler') { current.filler += 1; }
                    else if (source === 'recording') { current.recording += 1; }
                } else if (current !== null) {
                    // a live slot from another session (backup) also counts as filled
                    if (/,live\s*$/.test(extinf) && uri.includes('ttvnw') && disc) { /* back to live */ }
                    const last = adStates[adStates.length - 1];
                    current.delay = (adStates.filter(s => s.mode === 'recording').pop() || {}).delay || 0;
                    if (!last || last.active === false) { closeBreak(); }
                }
                // Fetch the segment like the player (recording chunks: checked)
                if (source === 'recording' && current !== null) {
                    const b = current;
                    const order = b.chunkResults.length;
                    b.chunkResults.push(null);   // results checked at the end
                    (async () => {
                        let res;
                        try { res = await self.fetch(uri); } catch (e) { res = null; }
                        if (!res || res.status !== 200) {
                            b.chunkResults[order] = { ok: false, note: `HTTP ${res ? res.status : 'error'}` };
                            return;
                        }
                        const c = await checkChunk(slot, Buffer.from(await res.arrayBuffer()));
                        b.chunkResults[order] = c;
                        if (b.frameSaved === false && c.ok && order >= 3) {
                            b.frameSaved = true;
                            try { execFileSync('ffmpeg', ['-v', 'error', '-y', '-i', path.join(outDir, `${child}-${slot.seq}.ts`), '-frames:v', '1', '-vf', 'scale=480:-1', path.join(outDir, `${child}-break-${b.start}-recording.png`)]); } catch { }
                        }
                    })();
                } else if (source === 'filler') {
                    self.fetch(uri).catch(() => {});
                }
            }
            seq += 1;
            extinf = '';
            disc = false;
        }
        // Forget slots which left the playlist (after a long break, it still
        // lists the whole break: a fixed count would forget too early).
        const firstSeq = parseInt((/#EXT-X-MEDIA-SEQUENCE:(\d+)/.exec(text) || [])[1] || '0', 10);
        for (const k of seen.keys()) { if (k < firstSeq) { seen.delete(k); } }
    }
    await wait(20000);   // pending chunk checks
    closeBreak();
    for (const b of result.breaks) {
        const rs = b.chunkResults;
        b.recordingOk = rs.filter(c => c && c.ok).length;
        b.recordingFailed = rs.length - b.recordingOk;
        b.recordingNote = [...new Set(rs.filter(c => c && c.note).map(c => c.note))].join(', ');
        for (let k = 1; k < rs.length; k++) {
            const a = rs[k - 1], c = rs[k];
            if (a && c && a.ok && c.ok && Math.abs(c.start - (a.start + a.dur)) > 0.25) { b.gaps += 1; }
        }
        delete b.chunkResults;
        delete b.frameSaved;
    }
} catch (e) {
    result.error = e.message;
}
console.log(`RESULT ${JSON.stringify(result)}`);
process.exit(0);
