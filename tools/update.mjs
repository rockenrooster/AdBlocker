#!/usr/bin/env node
// Refresh the filter lists and update dist/ in place, without disturbing a
// Chrome which has the extension loaded from dist/: the new build is made in
// a staging folder, then copied over; the build marker is written last, and
// the extension reloads itself once it sees the new marker.
//
//   node tools/update.mjs [--offline] [--background] [--target=<folder>]
// --target: the folder to update (default: release/AdBlocker, the installed
// copy, when it exists; else dist/).
import { spawnSync } from 'node:child_process';
import { cp, readdir, rm, stat, mkdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const INSTALLED = path.join(ROOT, 'release', 'AdBlocker');
const targetArg = args.find(a => a.startsWith('--target='))?.slice(9);
const DIST = targetArg ? path.resolve(ROOT, targetArg) : (existsSync(INSTALLED) ? INSTALLED : path.join(ROOT, 'dist'));
const STAGING = path.join(ROOT, '.cache', 'dist-staging');
const background = args.includes('--background');
if (background) {
    try { os.setPriority(0, os.constants.priority.PRIORITY_LOW); } catch { }
}

const build = spawnSync(process.execPath, [
    path.join(ROOT, 'tools', 'build.mjs'),
    args.includes('--offline') ? '--offline' : '--refresh',
    '--quiet', `--out=${STAGING}`, ...(background ? ['--background'] : []),
], { stdio: 'inherit' });
if (build.status !== 0) {
    console.error(`Build failed: ${DIST} left unchanged.`);
    process.exit(1);
}

async function files(dir, base = dir) {
    const out = [];
    for (const e of await readdir(dir, { withFileTypes: true })) {
        const p = path.join(dir, e.name);
        if (e.isDirectory()) { out.push(...await files(p, base)); } else { out.push(path.relative(base, p)); }
    }
    return out;
}

await mkdir(DIST, { recursive: true });
const fresh = await files(STAGING);
// Copy everything but the marker, then remove files which are gone, then
// the marker.
for (const f of fresh) {
    if (f === 'build-info.json') { continue; }
    await mkdir(path.dirname(path.join(DIST, f)), { recursive: true });
    await cp(path.join(STAGING, f), path.join(DIST, f), { force: true });
}
const keep = new Set(fresh);
for (const f of await files(DIST).catch(() => [])) {
    if (f.startsWith('_metadata') || keep.has(f)) { continue; }
    await rm(path.join(DIST, f), { force: true });
}
await cp(path.join(STAGING, 'build-info.json'), path.join(DIST, 'build-info.json'), { force: true });
await rm(STAGING, { recursive: true, force: true });
const info = await stat(path.join(DIST, 'build-info.json'));
console.log(`${path.relative(ROOT, DIST) || DIST} updated (${fresh.length} files, ${info.mtime.toISOString()}). The extension reloads itself within 30 minutes, when the browser is idle.`);
