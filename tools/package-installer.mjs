#!/usr/bin/env node
// Builds the Windows installer: release/AdBlocker-Setup-<version>.exe.
// The installer (installer/, Rust) embeds a zip with:
//   extension/      the extension, from release/AdBlocker (node tools/release.mjs first)
//   updater/        what tools/update.mjs needs to rebuild it with fresh lists
//   runtime/        node.exe (the Node.js running this script) and its license
//   licenses/       AdBlocker's license, and those of the lists and Rust libraries
//   add-to-chrome.html   the steps to add it in Chrome
//   AdBlocker.exe   the installed tool: the same program without the payload
//   node tools/package-installer.mjs
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync, copyFileSync, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const WORK = path.join(ROOT, '.cache', 'installer');
const STAGE = path.join(WORK, 'payload');
const CRATE = path.join(ROOT, 'installer');
const version = JSON.parse(readFileSync(path.join(ROOT, 'src', 'manifest.json'), 'utf8')).version;
const EXTENSION = path.join(ROOT, 'release', 'AdBlocker');
const run = (cmd, args, opts = {}) => {
    const r = spawnSync(cmd, args, { stdio: 'inherit', ...opts });
    if (r.status !== 0) { console.error(`${cmd} failed`); process.exit(1); }
};

/** The license texts of the Rust libraries in the exe. */
function rustLicenses() {
    const r = spawnSync('cargo', ['metadata', '--format-version=1', '--filter-platform=x86_64-pc-windows-msvc'], { cwd: CRATE, encoding: 'utf8', maxBuffer: 1 << 28 });
    if (r.status !== 0) { console.error(r.stderr); process.exit(1); }
    return JSON.parse(r.stdout).packages.filter(p => p.source).map(p => {
        const dir = path.dirname(p.manifest_path);
        const texts = readdirSync(dir).filter(f => /^(licen[sc]e|copying|copyright|notice)/i.test(f) && statSync(path.join(dir, f)).isFile())
            .map(f => `--- ${f}\n${readFileSync(path.join(dir, f), 'utf8').trim()}\n`);
        return `${'='.repeat(78)}\n${p.name} ${p.version} (${p.license}) ${p.repository ?? ''}\n${texts.join('\n')}`;
    }).join('\n');
}

if (!existsSync(path.join(EXTENSION, 'manifest.json'))) {
    console.error('release/AdBlocker is missing: run node tools/release.mjs first.');
    process.exit(1);
}

// 1. The payload folder
rmSync(WORK, { recursive: true, force: true });
mkdirSync(STAGE, { recursive: true });
cpSync(EXTENSION, path.join(STAGE, 'extension'), { recursive: true, filter: src => path.basename(src) !== '_metadata' });
const U = path.join(STAGE, 'updater');
cpSync(path.join(ROOT, 'src'), path.join(U, 'src'), { recursive: true });
cpSync(path.join(ROOT, 'assets'), path.join(U, 'assets'), { recursive: true });
cpSync(path.join(ROOT, 'tools', 'lib'), path.join(U, 'tools', 'lib'), { recursive: true });
for (const f of ['build.mjs', 'update.mjs', 'lists.config.mjs']) { copyFileSync(path.join(ROOT, 'tools', f), path.join(U, 'tools', f)); }
for (const f of ['package.json', 'LICENSE', 'THIRD-PARTY.md']) { copyFileSync(path.join(ROOT, f), path.join(U, f)); }
copyFileSync(path.join(CRATE, 'add-to-chrome.html'), path.join(STAGE, 'add-to-chrome.html'));
const LICENSES = path.join(STAGE, 'licenses');
mkdirSync(LICENSES, { recursive: true });
copyFileSync(path.join(ROOT, 'LICENSE'), path.join(LICENSES, 'LICENSE.txt'));
copyFileSync(path.join(ROOT, 'THIRD-PARTY.md'), path.join(LICENSES, 'THIRD-PARTY.md'));
writeFileSync(path.join(LICENSES, 'rust-libraries.txt'), rustLicenses());
mkdirSync(path.join(STAGE, 'runtime'), { recursive: true });
copyFileSync(process.execPath, path.join(STAGE, 'runtime', 'node.exe'));
// Node.js's license travels with node.exe: next to it, else Node's own
// repository for this version (cached).
let nodeLicense = path.join(path.dirname(process.execPath), 'LICENSE');
if (!existsSync(nodeLicense)) {
    nodeLicense = path.join(ROOT, '.cache', `node-LICENSE-${process.version}.txt`);
    if (!existsSync(nodeLicense)) {
        const r = await fetch(`https://raw.githubusercontent.com/nodejs/node/${process.version}/LICENSE`);
        if (!r.ok) { console.error(`Node.js license for ${process.version}: HTTP ${r.status}`); process.exit(1); }
        writeFileSync(nodeLicense, await r.text());
    }
}
copyFileSync(nodeLicense, path.join(STAGE, 'runtime', 'LICENSE'));

// 2. The exe icon, from the extension's PNG icons (an ICO holding PNGs)
{
    const pngs = [16, 32, 48, 128].map(s => readFileSync(path.join(ROOT, 'src', 'icons', `icon-${s}.png`)));
    const head = Buffer.alloc(6 + 16 * pngs.length);
    head.writeUInt16LE(0, 0); head.writeUInt16LE(1, 2); head.writeUInt16LE(pngs.length, 4);
    let offset = head.length;
    pngs.forEach((png, i) => {
        const w = png.readUInt32BE(16), h = png.readUInt32BE(20);
        const e = 6 + 16 * i;
        head.writeUInt8(w >= 256 ? 0 : w, e); head.writeUInt8(h >= 256 ? 0 : h, e + 1);
        head.writeUInt8(0, e + 2); head.writeUInt8(0, e + 3);
        head.writeUInt16LE(1, e + 4); head.writeUInt16LE(32, e + 6);
        head.writeUInt32LE(png.length, e + 8); head.writeUInt32LE(offset, e + 12);
        offset += png.length;
    });
    writeFileSync(path.join(CRATE, 'adblocker.ico'), Buffer.concat([head, ...pngs]));
}

// 3. The installed tool (no payload), then the payload zip
const empty = path.join(WORK, 'empty.bin');
writeFileSync(empty, Buffer.alloc(0));
// No folder names of this computer (such as the user name) in the exe.
const flags = [[os.homedir(), '~'], [ROOT, '.']].map(([from, to]) => `--remap-path-prefix=${from}=${to}`).join('\x1f');
const cargo = payload => run('cargo', ['build', '--release', '--quiet'], {
    cwd: CRATE, env: { ...process.env, ADBLOCKER_PAYLOAD: payload, ADBLOCKER_VERSION: version, CARGO_ENCODED_RUSTFLAGS: flags },
});
const built = path.join(CRATE, 'target', 'release', 'AdBlocker.exe');
cargo(empty);
copyFileSync(built, path.join(STAGE, 'AdBlocker.exe'));
const zip = path.join(WORK, 'payload.zip');
// PowerShell 7's Compress-Archive writes '/' separators (Windows PowerShell 5 does not)
run('pwsh', ['-NoProfile', '-Command', `Compress-Archive -Path '${STAGE}\\*' -DestinationPath '${zip}' -CompressionLevel Optimal -Force`]);

rmSync(STAGE, { recursive: true, force: true });   // the zip has it all

// 4. The installer
cargo(zip);
const out = path.join(ROOT, 'release', `AdBlocker-Setup-${version}.exe`);
copyFileSync(built, out);
console.log(`${path.relative(ROOT, out)}: ${(statSync(out).size / 1048576).toFixed(1)} MB (payload ${(statSync(zip).size / 1048576).toFixed(1)} MB)`);
