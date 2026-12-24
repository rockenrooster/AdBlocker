// Twitch worker code: playlist rewriting and filler segments.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const src = readFileSync(path.join(ROOT, 'src/platform/twitch.js'), 'utf8');
const body = src.slice(src.indexOf('function workerMain(initialConfig) {'), src.indexOf('const NativeWorker = window.Worker;'));
const filler = readFileSync(path.join(ROOT, 'assets/twitch-filler.ts')).toString('base64');
const fillerMp4 = readFileSync(path.join(ROOT, 'assets/twitch-filler.mp4')).toString('base64');

globalThis.self = { addEventListener() {}, fetch: async () => new Response('') };
new Function(`return ${body}`)()({ filler, fillerMp4, candidates: [], __test: true });
const T = globalThis.self.__adblockerTwitchTest;

const playlist = [
    '#EXTM3U', '#EXT-X-VERSION:3', '#EXT-X-TARGETDURATION:6', '#EXT-X-MEDIA-SEQUENCE:100',
    '#EXT-X-DATERANGE:ID="maf-ad-1",CLASS="twitch-maf-ad",START-DATE="2026-12-18T04:13:30.482Z",PLANNED-DURATION=60.000',
    '#EXT-X-DATERANGE:ID="stitched-ad-1",CLASS="twitch-stitched-ad",START-DATE="2026-12-18T04:14:12.000Z",DURATION=30.000,X-TV-TWITCH-AD-POD-LENGTH="3",X-TV-TWITCH-AD-POD-POSITION="0"',
    '#EXTINF:2.000,live', 'https://cdn/l1.ts',
    '#EXTINF:2.000,live', 'https://cdn/l2.ts',
    '#EXT-X-DISCONTINUITY', '#EXTINF:2.000,3358228536', 'https://cdn/a1.ts',
    '#EXTINF:2.000,3358228536', 'https://cdn/a2.ts',
    '#EXTINF:2.000,3358228536', 'https://cdn/a3.ts',
    '#EXT-X-TWITCH-PREFETCH:https://cdn/p1.ts', '',
].join('\n');

test('twitch: ad segments are counted, announcements are not', () => {
    assert.equal(T.countAdSegments(playlist), 3);
    const announced = playlist.split('\n').filter(l => /a\d\.ts|,3358228536|DISCONTINUITY/.test(l) === false).join('\n');
    assert.equal(T.countAdSegments(announced), 0);
    assert.equal(/maf-ad|stitched-ad/.test(T.cleanMetadata(announced)), false);
});

test('twitch: break end from the pod', () => {
    // 3 ads of 30 s from 04:14:12
    assert.equal(T.adBreakEnd(playlist), Date.parse('2026-12-18T04:14:12.000Z') + 90000);
});

test('twitch: ads replaced with fillers, metadata and ad prefetch removed', () => {
    const info = { id: 1, breakStartSeq: null };
    const out = T.fillAds(playlist, info, extinf => /,live\s*$/.test(extinf) === false);
    assert.equal(out.includes('cdn/a1.ts') || out.includes('cdn/a2.ts') || out.includes('cdn/a3.ts'), false);
    assert.equal(out.includes('https://adblocker-filler.invalid/1/102/0.ts'), true);
    assert.equal(out.includes('https://adblocker-filler.invalid/1/104/2.ts'), true);
    assert.equal(out.includes('PREFETCH'), false);
    assert.equal(/DATERANGE/.test(out), false);
    assert.equal((out.match(/#EXT-X-DISCONTINUITY/g) || []).length, 1);
    assert.equal(/,3358228536/.test(out), false);
    assert.equal(info.breakStartSeq, 102);
    assert.equal(T.countAdSegments(out), 0);
});

test('twitch: ad slots filled from another session by program date time', () => {
    const pdt = n => `#EXT-X-PROGRAM-DATE-TIME:2026-12-18T04:14:${String(n).padStart(2, '0')}.481Z`;
    const orig = [
        '#EXTM3U', '#EXT-X-MEDIA-SEQUENCE:500',
        pdt(10), '#EXTINF:2.000,live', 'https://cdn/o-live1.ts',
        '#EXT-X-DISCONTINUITY', pdt(12), '#EXTINF:2.000,999', 'https://cdn/o-ad1.ts',
        pdt(14), '#EXTINF:2.000,999', 'https://cdn/o-ad2.ts',
        pdt(16), '#EXTINF:2.000,999', 'https://cdn/o-ad3.ts', '',
    ].join('\n');
    // The other session has live segments up to :14.9 only.
    const backupLive = [10, 12, 14].map((n, i) => ({ pdt: Date.parse(`2026-12-18T04:14:${n}.900Z`), uri: `https://cdn/b${i}.ts`, extinf: '#EXTINF:2.000,live' }));
    const info = { id: 3, breakStartSeq: null };
    const out = T.fillAds(orig, info, e => /,live\s*$/.test(e) === false, backupLive);
    assert.equal(out.includes('https://cdn/b1.ts'), true);   // :12 slot
    assert.equal(out.includes('https://cdn/b2.ts'), true);   // :14 slot
    assert.equal(out.includes('https://adblocker-filler.invalid/3/503/0.ts'), true);   // :16 slot: filler
    assert.equal(out.includes('https://cdn/b0.ts'), false);
    assert.equal(info.edgeSource, 'filler');
    assert.match(out, /#EXT-X-MEDIA-SEQUENCE:500/);
});

test('twitch: simulated break gets discontinuities at both ends', () => {
    const live = [
        '#EXTM3U', '#EXT-X-MEDIA-SEQUENCE:10',
        ...[10, 11, 12, 13, 14].flatMap(n => ['#EXTINF:2.000,live', `https://cdn/s${n}.ts`]), '',
    ].join('\n');
    const out = T.fillAds(live, { id: 2, breakStartSeq: null }, (extinf, seq) => seq >= 11 && seq < 13);
    const lines = out.split('\n');
    const idx = u => lines.indexOf(u);
    assert.equal(lines[idx('https://adblocker-filler.invalid/2/11/0.ts') - 2], '#EXT-X-DISCONTINUITY');
    assert.equal(lines[idx('https://cdn/s13.ts') - 2], '#EXT-X-DISCONTINUITY');
    assert.equal((out.match(/#EXT-X-DISCONTINUITY/g) || []).length, 2);
});

test('twitch: filler segments play as one continuous stream', { skip: (() => { try { execFileSync('ffprobe', ['-version']); return false; } catch { return 'ffprobe not available'; } })() }, () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'filler-'));
    const parts = [0, 1, 2].map(k => Buffer.from(T.fillerSegment(90000 * 10 + k * 180000)));
    const starts = parts.map((b, k) => {
        const f = path.join(dir, `f${k}.ts`);
        writeFileSync(f, b);
        return parseFloat(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=start_time', '-of', 'csv=p=0', f]).toString());
    });
    assert.ok(Math.abs(starts[1] - starts[0] - 2) < 0.01 && Math.abs(starts[2] - starts[1] - 2) < 0.01, starts.join(','));
    const all = path.join(dir, 'all.ts');
    writeFileSync(all, Buffer.concat(parts));
    const dur = parseFloat(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', all]).toString());
    assert.ok(Math.abs(dur - 6) < 0.1, `duration ${dur}`);
    // decodes without errors
    const err = execFileSync('ffmpeg', ['-v', 'error', '-i', all, '-f', 'null', '-'], { encoding: 'utf8' });
    assert.equal(err.trim(), '');
});

const hasFfmpeg = (() => { try { execFileSync('ffmpeg', ['-version']); execFileSync('ffprobe', ['-version']); return true; } catch { return false; } })();

test('twitch: recording pieces split into self-contained 2 s chunks', { skip: hasFfmpeg ? false : 'ffmpeg not available' }, () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'abrec-'));
    // A Twitch-like 10 s piece: five 2 s segments (tables + keyframe each), joined
    const parts = [0, 1, 2, 3, 4].map(k => {
        const f = path.join(dir, `part${k}.ts`);
        execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc=size=320x180:rate=30:duration=10', '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=10',
            '-ss', String(k * 2), '-t', '2', '-c:v', 'libx264', '-g', '60', '-c:a', 'aac', '-muxdelay', '0', '-muxpreload', '0',
            '-output_ts_offset', String(k * 2), '-pat_period', '30', '-sdt_period', '30', '-f', 'mpegts', f]);
        return readFileSync(f);
    });
    const piece = new Uint8Array(Buffer.concat(parts));
    const chunks = T.splitChunks(piece);
    assert.ok(chunks, 'piece accepted');
    assert.equal(chunks.length, 5);
    let prevEnd = null;
    chunks.forEach((c, k) => {
        assert.deepEqual(Buffer.from(c), parts[k], `chunk ${k} is the original segment`);
        const f = path.join(dir, `chunk${k}.ts`);
        writeFileSync(f, c);
        const [start, dur] = execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=start_time,duration', '-of', 'csv=p=0', f]).toString().trim().split(',').map(Number);
        const first = execFileSync('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-read_intervals', '%+#1', '-show_entries', 'frame=key_frame', '-of', 'csv=p=0', f]).toString().trim().split('\n')[0];
        assert.equal(first.startsWith('1'), true, `chunk ${k} starts with a keyframe`);
        assert.ok(Math.abs(dur - 2) < 0.1, `chunk ${k} lasts 2 s (${dur})`);
        if (prevEnd !== null) { assert.ok(Math.abs(start - prevEnd) < 0.15, `chunk ${k} continues the previous one (${start} vs ${prevEnd})`); }
        prevEnd = start + dur;
    });
    // An ordinary file (tables repeated every 0.1 s, PES across them): refused
    const plain = path.join(dir, 'plain.ts');
    execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc=size=320x180:rate=30', '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000',
        '-t', '4', '-c:v', 'libx264', '-g', '60', '-c:a', 'aac', '-f', 'mpegts', plain]);
    assert.equal(T.splitChunks(new Uint8Array(readFileSync(plain))), null);
    assert.equal(T.splitChunks(new Uint8Array(0)), null);
});

const recPlaylist = [
    '#EXTM3U', '#EXT-X-VERSION:3', '#EXT-X-TARGETDURATION:10', '#EXT-X-PLAYLIST-TYPE:EVENT', '#EXT-X-MEDIA-SEQUENCE:0',
    '#EXT-X-PROGRAM-DATE-TIME:2026-12-18T09:00:00.000Z', '#EXTINF:10.000,', '0.ts',
    '#EXT-X-PROGRAM-DATE-TIME:2026-12-18T09:00:10.000Z', '#EXTINF:10.000,', '1-muted.ts',
    '#EXTINF:10.000,', '2.ts',
    '#EXT-X-PROGRAM-DATE-TIME:2026-12-18T09:00:30.000Z', '#EXTINF:10.000,', '3.ts', '',
].join('\n');

test('twitch: recording playlist parsed (indexes, times, muted pieces); fMP4 refused', () => {
    const segs = T.parseRecPlaylist(recPlaylist, 'https://cdn.example/abc/chunked/index-dvr.m3u8');
    assert.equal(segs.length, 4);
    assert.deepEqual(segs.map(s => s.index), [0, 1, 2, 3]);
    assert.equal(segs[1].uri, 'https://cdn.example/abc/chunked/1-muted.ts');
    assert.equal(segs[2].pdt, Date.parse('2026-12-18T09:00:20.000Z'));   // from the previous piece
    assert.equal(T.parseRecPlaylist(recPlaylist.replace('#EXT-X-MEDIA-SEQUENCE:0', '#EXT-X-MEDIA-SEQUENCE:0\n#EXT-X-MAP:URI="init-0.mp4"'), 'https://cdn.example/x/y.m3u8'), null);
});

test('twitch: recording without time tags: times from the stream start and elapsed seconds', () => {
    const noPdt = recPlaylist.split('\n').filter(l => l.startsWith('#EXT-X-PROGRAM-DATE-TIME') === false).join('\n')
        .replace('#EXT-X-MEDIA-SEQUENCE:0', '#EXT-X-MEDIA-SEQUENCE:0\n#EXT-X-TWITCH-ELAPSED-SECS:0.000').replace('#EXTINF:10.000,\n2.ts', '#EXTINF:11.550,\n2.ts');
    const start = Date.parse('2026-12-18T09:00:00.000Z');
    const segs = T.parseRecPlaylist(noPdt, 'https://cdn.example/abc/chunked/index-dvr.m3u8', start);
    assert.deepEqual(segs.map(s => (s.pdt - start) / 1000), [0, 10, 20, 31.55]);
    assert.equal(T.parseRecPlaylist(noPdt, 'https://cdn.example/abc/chunked/index-dvr.m3u8'), null);   // no way to place it
});

test('twitch: chunks walked across pieces of any size', () => {
    const counts = new Map([[1, 5], [2, 6], [3, 5]]);   // piece 2 has an extra short chunk
    assert.deepEqual(T.walkChunks(counts, 1, 1, 0), { index: 1, chunk: 1 });
    assert.deepEqual(T.walkChunks(counts, 1, 1, 3), { index: 1, chunk: 4 });
    assert.deepEqual(T.walkChunks(counts, 1, 1, 4), { index: 2, chunk: 0 });
    assert.deepEqual(T.walkChunks(counts, 1, 1, 9), { index: 2, chunk: 5 });
    assert.deepEqual(T.walkChunks(counts, 1, 1, 10), { index: 3, chunk: 0 });
    assert.deepEqual(T.walkChunks(counts, 1, 1, 15), { need: 4 });
    assert.deepEqual(T.walkChunks(counts, 1, 7, 0), { index: 2, chunk: 2 });   // a start beyond a piece's end
});

test('twitch: ad slots get the recording, chunk after chunk, after a catch-up', () => {
    const segs = T.parseRecPlaylist(recPlaylist, 'https://cdn.example/abc/chunked/index-dvr.m3u8');
    const rec = { variant: { video: 'chunked', uri: 'https://cdn.example/abc/chunked/index-dvr.m3u8' }, segs };
    const t0 = Date.parse('2026-12-18T09:00:12.000Z');   // the break starts
    const info = { id: 1, recSlots: new Map(), fillerSeqs: new Set(), recRun: null, breakStartPdt: t0, rec: { pieces: new Map(), counts: new Map() } };
    // The recording ends at 09:00:40; slot 0 is at 09:00:12: delay = 12 - 40 + 14 = clamp to 10 s
    const decide = k => T.recordingSlot(info, 100 + k, t0 + k * 2000, rec);
    const slots = [];
    for (let k = 0; k < 16; k++) { slots.push(decide(k)); }
    assert.equal(info.recRun.delay, 10000);
    // Slots 0-4 (break time 0-8 s): the recording would be before the break: filler
    assert.deepEqual(slots.slice(0, 5), [null, null, null, null, null]);
    // Slot 5 (09:00:22 - 10 s = 09:00:12): the run starts at piece 1 (09:00:10), chunk 1
    assert.equal(info.recRun.startIndex, 1);
    assert.equal(info.recRun.startChunk, 1);
    assert.deepEqual(slots.slice(5).map(x => x.k), [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    assert.ok(slots.slice(5).every(x => x.run === info.recRun), 'slots keep their run');
    // Decisions are stable
    assert.equal(decide(6).k, 1);
    assert.equal(decide(2), null);
    // Slots continue a started run even when the recording's playlist is late
    assert.equal(T.recordingSlot(info, 116, t0 + 32000, { variant: rec.variant, segs: null }).k, 11);
    // A run which failed gives filler to new slots
    info.recRun.failed = true;
    assert.equal(T.recordingSlot(info, 117, t0 + 34000, rec), null);
    info.recRun.failed = false;
    info.fillerSeqs.delete(117);
    // In the rewritten playlist: filler, then the recording, then live, with discontinuities
    const pdt = k => `#EXT-X-PROGRAM-DATE-TIME:${new Date(t0 + k * 2000).toISOString()}`;
    const lines = ['#EXTM3U', '#EXT-X-MEDIA-SEQUENCE:103'];
    for (let k = 3; k < 8; k++) { lines.push(pdt(k), '#EXTINF:2.000,ad123', `https://cdn/a${k}.ts`); }
    lines.push(pdt(8), '#EXTINF:2.000,live', 'https://cdn/l8.ts');
    const out = T.fillAds(lines.join('\n'), info, x => /,live\s*$/.test(x) === false, [], rec);
    const uris = out.split('\n').filter(l => l && !l.startsWith('#'));
    assert.deepEqual(uris, [
        'https://adblocker-filler.invalid/1/103/0.ts', 'https://adblocker-filler.invalid/1/104/1.ts',
        'https://adblocker-filler.invalid/rec/1/chunked/105.ts', 'https://adblocker-filler.invalid/rec/1/chunked/106.ts',
        'https://adblocker-filler.invalid/rec/1/chunked/107.ts', 'https://cdn/l8.ts',
    ]);
    assert.equal((out.match(/#EXT-X-DISCONTINUITY/g) || []).length, 2);
    assert.equal(info.edgeSource, 'live');
});

test('twitch: stand-in segments continue the timeline (timestamps moved, still valid)', { skip: hasFfmpeg ? false : 'ffmpeg not available' }, () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'abstand-'));
    const base = T.fillerSegment(0);
    const moved = T.shiftTimestamps(base, 3 * 180000);   // three slots later
    const probe = b => {
        const f = path.join(dir, `s${Math.random().toString(36).slice(2)}.ts`);
        writeFileSync(f, b);
        return execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=start_time,duration', '-of', 'csv=p=0', f]).toString().trim().split(',').map(Number);
    };
    const [s0, d0] = probe(base);
    const [s1, d1] = probe(moved);
    assert.ok(Math.abs(s1 - s0 - 6) < 0.01, `moved by 6 s (${s0} -> ${s1})`);
    assert.ok(Math.abs(d1 - d0) < 0.01, 'same duration');
    assert.notEqual(moved, base);   // a copy
    assert.deepEqual(T.fillerSegment(0), base);   // the template is unchanged
});

test('twitch: fMP4 fillers play as one continuous stream', { skip: hasFfmpeg ? false : 'ffmpeg not available' }, () => {
    const f = T.mp4Filler();
    assert.ok(f && f.init.length > 0 && f.frag.length > 0, 'fMP4 filler parsed');
    // Twitch's layout (its player keeps track numbers across an init change):
    // track 1 audio at 48 kHz, track 2 video in microseconds
    assert.equal(f.timescales.get(1), 48000);
    assert.equal(f.timescales.get(2), 1000000);
    const dir = mkdtempSync(path.join(os.tmpdir(), 'abmp4-'));
    const file = path.join(dir, 'joined.mp4');
    writeFileSync(file, Buffer.concat([f.init, T.mp4FillerSegment(0), T.mp4FillerSegment(1), T.mp4FillerSegment(2)]));
    const dur = Number(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', file]).toString().trim());
    assert.ok(Math.abs(dur - 6) < 0.2, `three fillers last 6 s (${dur})`);
    const frames = execFileSync('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-count_frames', '-show_entries', 'stream=nb_read_frames', '-of', 'csv=p=0', file]).toString().trim();
    assert.equal(Number(frames), 180, 'all 180 frames decode');
    const errors = execFileSync('ffmpeg', ['-v', 'error', '-i', file, '-f', 'null', '-'], { stdio: ['ignore', 'pipe', 'pipe'] }).toString().trim();
    assert.equal(errors, '');
});

test('twitch: fMP4 playlists: filler init declared for fillers, the stream init again after them', () => {
    const lines = ['#EXTM3U', '#EXT-X-VERSION:6', '#EXT-X-MEDIA-SEQUENCE:200', '#EXT-X-MAP:URI="init-live.mp4"',
        '#EXTINF:2.000,live', 'https://cdn/l1.mp4',
        '#EXT-X-DISCONTINUITY', '#EXT-X-MAP:URI="https://ads/init-ad.mp4"', '#EXTINF:2.000,ad1', 'https://ads/a1.mp4',
        '#EXTINF:2.000,ad1', 'https://ads/a2.mp4',
        '#EXT-X-DISCONTINUITY', '#EXT-X-MAP:URI="init-live.mp4"', '#EXTINF:2.000,live', 'https://cdn/l4.mp4', ''];
    const info = { id: 4, breakStartSeq: null };
    const out = T.fillAds(lines.join('\n'), info, extinf => /,live\s*$/.test(extinf) === false).split('\n').filter(Boolean);
    const at = u => out.indexOf(u);
    assert.equal(out.filter(l => l.includes('ads/')).length, 0, 'no ad segment or ad init left');
    // live segment, under the live init
    assert.ok(out.slice(0, at('https://cdn/l1.mp4')).includes('#EXT-X-MAP:URI="init-live.mp4"'));
    // fillers: discontinuity, then the filler init, then .m4s segments
    const f1 = at('https://adblocker-filler.invalid/4/201/0.m4s');
    assert.ok(f1 > 0, out.join(' | '));
    assert.ok(at('https://adblocker-filler.invalid/4/202/1.m4s') > f1);
    const between = out.slice(at('https://cdn/l1.mp4') + 1, f1);
    assert.ok(between.includes('#EXT-X-DISCONTINUITY') && between.includes('#EXT-X-MAP:URI="https://adblocker-filler.invalid/init.mp4"'), between.join(' | '));
    assert.ok(between.indexOf('#EXT-X-DISCONTINUITY') < between.indexOf('#EXT-X-MAP:URI="https://adblocker-filler.invalid/init.mp4"'));
    // back to live: discontinuity and the live init again
    const after = out.slice(at('https://adblocker-filler.invalid/4/202/1.m4s') + 1, at('https://cdn/l4.mp4'));
    assert.ok(after.includes('#EXT-X-DISCONTINUITY') && after.includes('#EXT-X-MAP:URI="init-live.mp4"'), after.join(' | '));
    assert.equal(out.filter(l => l.startsWith('#EXT-X-MAP')).length, 3);
    // TS playlists stay without MAP tags
    assert.equal(T.fillAds(playlist, { id: 1, breakStartSeq: null }, x => /,live\s*$/.test(x) === false).includes('#EXT-X-MAP'), false);
});

test('twitch: the recording is not wrongly "behind" when its pieces have 6 chunks', () => {
    // The recording grows by one 10 s piece (6 chunks) every 5 slots
    const base = Date.parse('2026-12-18T09:00:00Z');
    const pieces = n => {
        const lines = ['#EXTM3U', '#EXT-X-MEDIA-SEQUENCE:0'];
        for (let i = 0; i < n; i++) { lines.push(`#EXT-X-PROGRAM-DATE-TIME:${new Date(base + i * 10000).toISOString()}`, '#EXTINF:10.000,', `${i}.ts`); }
        return T.parseRecPlaylist(lines.join('\n'), 'https://cdn.example/x/chunked/index-dvr.m3u8');
    };
    const variant = { video: 'chunked', uri: 'https://cdn.example/x/chunked/index-dvr.m3u8' };
    const counts = new Map(Array.from({ length: 200 }, (_, i) => [i, 6]));
    const t0 = base + 100000;   // the break starts at piece 10's time
    const run = stallAfter => {
        const info = { id: 9, recSlots: new Map(), fillerSeqs: new Set(), recRun: null, breakStartPdt: t0, rec: { pieces: new Map(), counts } };
        let assigned = 0;
        for (let k = 0; k < 90; k++) {   // a 3 min break
            const listed = Math.min(10 + Math.floor((2 * k + 4) / 10), stallAfter);   // pieces listed when slot k appears
            if (T.recordingSlot(info, 500 + k, t0 + 2000 * k, { variant, segs: pieces(listed) }) !== null) { assigned += 1; }
        }
        return { assigned, failed: info.recRun !== null && info.recRun.failed };
    };
    const growing = run(Infinity);
    assert.equal(growing.failed, false, 'a growing recording never counts as behind');
    assert.ok(growing.assigned >= 75, `${growing.assigned} of 90 slots from the recording (the rest: catch-up)`);
    const stalled = run(16);   // the recording stops growing at piece 16
    assert.equal(stalled.failed, true, 'a recording which stops growing is detected');
    assert.ok(stalled.assigned < growing.assigned);
});
