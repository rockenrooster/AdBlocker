#!/usr/bin/env node
// A release: fresh filter lists, built into release/AdBlocker (the copy to
// load in Chrome; updated in place, so an installed copy keeps working and
// reloads itself), and a zip of it: release/AdBlocker-<version>.zip.
//   node tools/release.mjs [--offline]
// The extension ID is fixed by the "key" in src/manifest.json (its private
// key: keys/adblocker-release.pem, never to be regenerated).
import { spawnSync } from 'node:child_process';
import { readFileSync, existsSync, rmSync, mkdirSync, cpSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, 'release', 'AdBlocker');
const manifest = JSON.parse(readFileSync(path.join(ROOT, 'src', 'manifest.json'), 'utf8'));
if (!manifest.key) { console.error('src/manifest.json has no "key": the extension ID would not be stable.'); process.exit(1); }

const up = spawnSync(process.execPath, [path.join(ROOT, 'tools', 'update.mjs'), `--target=${OUT}`,
    ...(process.argv.includes('--offline') ? ['--offline'] : [])], { stdio: 'inherit' });
if (up.status !== 0) { process.exit(1); }

// The zip: the release folder without Chrome's _metadata.
const zip = path.join(ROOT, 'release', `AdBlocker-${manifest.version}.zip`);
const tmp = path.join(ROOT, '.cache', 'release-zip', 'AdBlocker');
rmSync(path.dirname(tmp), { recursive: true, force: true });
mkdirSync(tmp, { recursive: true });
cpSync(OUT, tmp, { recursive: true, filter: src => path.basename(src) !== '_metadata' });
rmSync(zip, { force: true });
// PowerShell 7: Windows PowerShell 5 writes '\\' separators, which unpack wrongly on Mac and Linux.
const z = spawnSync('pwsh', ['-NoProfile', '-Command', `Compress-Archive -Path '${tmp}\\*' -DestinationPath '${zip}' -Force`], { stdio: 'inherit' });
rmSync(path.dirname(tmp), { recursive: true, force: true });
if (z.status !== 0 || !existsSync(zip)) { console.error('zip failed'); process.exit(1); }
console.log(`Release ${manifest.version}: ${path.relative(ROOT, OUT)} (load it in chrome://extensions) and ${path.relative(ROOT, zip)}`);
