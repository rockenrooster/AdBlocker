#!/usr/bin/env node
// Build the extension into dist/: download filter lists, compile them into
// DNR rulesets, cosmetic data and scriptlet bundles, copy the sources.
//
//   node tools/build.mjs [--refresh] [--offline] [--out=dist] [--quiet]

import { mkdir, readFile, writeFile, rm, cp, readdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { Fetcher } from './lib/fetch.mjs';
import { LISTS, PSL_URLS } from './lists.config.mjs';
import { bundleScriptlets } from './lib/scriptlet-bundler.mjs';
import { preprocess, DEFAULT_ENV } from '../src/core/preprocessor.js';
import { parseFilter } from '../src/core/filter-parser.js';
import { PublicSuffixList } from '../src/core/hostname.js';
import {
    compileNetworkFilter, assembleRuleset, applyModifierExceptions, validateRule,
} from '../src/core/network-compiler.js';
import { ExtendedCompiler } from '../src/core/extended-compiler.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SHARD_COUNT = 128;

const argv = process.argv.slice(2);
const opt = name => argv.includes(`--${name}`);
const optValue = (name, def) => {
    const a = argv.find(a => a.startsWith(`--${name}=`));
    return a ? a.slice(name.length + 3) : def;
};
const OUT = path.resolve(ROOT, optValue('out', 'dist'));
const quiet = opt('quiet');
if (opt('background')) {
    // Scheduled runs: lowest CPU priority.
    try { (await import('node:os')).setPriority(0, (await import('node:os')).constants.priority.PRIORITY_LOW); } catch { }
}
const log = (...a) => { if (!quiet) { console.log(...a); } };

const fetcher = new Fetcher({
    cacheDir: path.join(ROOT, '.cache', 'lists'),
    refresh: opt('refresh'),
    offline: opt('offline'),
    log,
});

// Canonical form of a network filter, used for $badfilter matching.
function badfilterKey(raw) {
    let s = raw.trim();
    const pos = s.lastIndexOf('$');
    if (pos === -1) { return s; }
    const opts = s.slice(pos + 1).split(',').map(o => o.trim().toLowerCase())
        .filter(o => o !== 'badfilter' && o !== '');
    opts.sort();
    return `${s.slice(0, pos)}$${opts.join(',')}`.replace(/\$$/, '');
}

async function loadListText(list) {
    if (list.local) {
        const file = path.join(ROOT, list.local);
        const text = await readFile(file, 'utf8');
        return { text, url: '', date: new Date() };
    }
    const r = await fetcher.get(list.urls);
    if (r === null) { return null; }
    const base = r.url.slice(0, r.url.lastIndexOf('/') + 1);
    const text = await preprocess(r.text, {
        env: DEFAULT_ENV,
        include: async name => {
            const sub = await fetcher.get([base + name]);
            return sub ? sub.text : null;
        },
    });
    return { text, url: r.url, date: r.date };
}

async function main() {
    const t0 = Date.now();
    log(`Building into ${OUT}`);

    // Public Suffix List
    const pslRaw = await fetcher.get(PSL_URLS);
    if (pslRaw === null) { throw new Error('Could not obtain the Public Suffix List'); }
    const pslData = PublicSuffixList.parse(pslRaw.text);
    const psl = new PublicSuffixList(pslData);

    // Load lists
    const loaded = [];
    for (const list of LISTS) {
        log(`- ${list.id}`);
        const r = await loadListText(list);
        if (r === null) {
            log(`  ! unavailable, skipped`);
            continue;
        }
        loaded.push({ list, ...r, lines: r.text.split(/\r?\n/) });
    }

    // Pass 1: parse + collect $badfilter
    const badfilters = new Set();
    for (const entry of loaded) {
        entry.filters = [];
        for (const line of entry.lines) {
            const f = parseFilter(line);
            if (f === null) { continue; }
            if (f.kind === 'network' && f.badfilter) {
                badfilters.add(badfilterKey(line.replace(/,badfilter|badfilter,?/, '')));
                continue;
            }
            entry.filters.push(f);
        }
    }

    // Pass 2: compile
    const extended = new ExtendedCompiler({ psl, shardCount: SHARD_COUNT });
    const allModifierExceptions = [];
    const popupFilters = [];
    const urlskipFilters = [];
    const listsMeta = [];
    for (const [listIndex, entry] of loaded.entries()) {
        const { list } = entry;
        const stats = { network: 0, rules: 0, cosmetic: 0, scriptlets: 0, dropped: 0, errors: {} };
        const rules = [];
        let urlFilterCount = 0;
        for (const f of entry.filters) {
            if (f.kind === 'network') {
                if (f.raw && badfilters.has(badfilterKey(f.raw))) { stats.dropped += 1; continue; }
                if (list.maxUrlFilters !== undefined && !f.hostnameOnly && !f.exception) {
                    if (++urlFilterCount > list.maxUrlFilters) { stats.dropped += 1; continue; }
                }
                const r = compileNetworkFilter(f, { trusted: list.trusted === true });
                if (r.error) {
                    stats.dropped += 1;
                    stats.errors[r.error] = (stats.errors[r.error] || 0) + 1;
                }
                for (const rule of r.rules) { rule._src = f.raw.trim(); rules.push(rule); }
                if (r.popup) { popupFilters.push({ ...r.popup, list: listIndex, raw: f.raw.trim() }); }
                if (r.popunder) { popupFilters.push({ ...r.popunder, list: listIndex, raw: f.raw.trim() }); }
                if (r.urlskip) { urlskipFilters.push({ ...r.urlskip, list: listIndex, raw: f.raw.trim() }); }
                for (const ce of r.cosmeticExceptions) {
                    extended.addCosmeticException(ce.type, ce.hostnames, listIndex);
                }
                allModifierExceptions.push(...r.modifierExceptions);
                stats.network += 1;
            } else {
                extended.addFilter(f, listIndex, { trusted: list.trusted === true });
                if (f.type === 'scriptlet') { stats.scriptlets += 1; } else { stats.cosmetic += 1; }
            }
        }
        entry.rules = rules;
        entry.stats = stats;
        listsMeta.push({
            id: list.id,
            name: list.name,
            group: list.group,
            enabled: list.enabled,
            trusted: list.trusted === true,
            homepage: list.homepage || '',
            source: entry.url || 'built-in',
            date: entry.date.toISOString(),
            index: listIndex,
        });
    }

    // Response header removal (`##^responseheader(name)`) -> DNR rules
    const allowedHeaders = new Set(['location', 'refresh', 'report-to', 'set-cookie']);
    for (const rh of extended.responseHeaders) {
        if (rh.exception || allowedHeaders.has(rh.header) === false) { continue; }
        loaded[rh.list].rules.push({
            _src: `${rh.host}##^responseheader(${rh.header})`,
            priority: 1,
            action: { type: 'modifyHeaders', responseHeaders: [{ header: rh.header, operation: 'remove' }] },
            condition: { requestDomains: rh.host.endsWith('.*') ? undefined : [rh.host], resourceTypes: ['main_frame', 'sub_frame'] },
        });
    }

    // Assemble + validate + write rulesets
    await rm(OUT, { recursive: true, force: true });
    await mkdir(path.join(OUT, 'rulesets'), { recursive: true });
    const ruleResources = [];
    let totalRules = 0;
    for (const entry of loaded) {
        const { list } = entry;
        let rules = entry.rules.map(r => {
            const c = { ...r.condition };
            for (const k of Object.keys(c)) { if (c[k] === undefined) { delete c[k]; } }
            return { ...r, condition: c };
        });
        rules = applyModifierExceptions(rules, allModifierExceptions);
        const assembled = assembleRuleset(rules, {});
        const valid = [];
        let invalid = 0;
        for (const rule of assembled.rules) {
            const err = validateRule(rule);
            if (err) {
                invalid += 1;
                entry.stats.errors[`invalid: ${err}`] = (entry.stats.errors[`invalid: ${err}`] || 0) + 1;
                continue;
            }
            valid.push(rule);
        }
        // Re-number after dropping invalid rules; build the logger map.
        const map = {};
        for (const [i, r] of valid.entries()) {
            r.id = i + 1;
            const srcs = r._srcs;
            delete r._srcs;
            if (srcs.length === 0) { continue; }
            if (srcs.every(s => s.includes('\t'))) {
                // Hostname-merged rule: store a template, the logger puts
                // back the matching domain.
                const [d, f] = srcs[0].split('\t');
                map[r.id] = { tpl: f.includes(d) ? f.replace(d, '%d') : `||%d^` };
                continue;
            }
            map[r.id] = srcs.length === 1 ? srcs[0] : srcs.slice(0, 20);
        }
        entry.stats.rules = valid.length;
        entry.stats.regex = assembled.regexCount;
        entry.stats.droppedRegex = assembled.droppedRegex;
        entry.stats.invalid = invalid;
        totalRules += valid.length;
        await writeFile(path.join(OUT, 'rulesets', `${list.id}.json`), JSON.stringify(valid));
        await writeFile(path.join(OUT, 'rulesets', `${list.id}.map.json`), JSON.stringify(map));
        ruleResources.push({ id: list.id, enabled: list.enabled, path: `rulesets/${list.id}.json` });
        const meta = listsMeta.find(m => m.id === list.id);
        meta.rules = valid.length;
        meta.filters = entry.filters.length;
        log(`  ${list.id.padEnd(22)} filters:${String(entry.filters.length).padStart(7)}  rules:${String(valid.length).padStart(6)}  regex:${assembled.regexCount}  dropped:${entry.stats.dropped}${invalid ? `  INVALID:${invalid}` : ''}`);
        if (opt('verbose')) {
            const errs = Object.entries(entry.stats.errors).sort((a, b) => b[1] - a[1]).slice(0, 12);
            for (const [e, n] of errs) { log(`      ${String(n).padStart(6)}  ${e}`); }
        }
    }

    // Cosmetic data
    const cosDir = path.join(OUT, 'data', 'cosmetic');
    await mkdir(cosDir, { recursive: true });
    const shards = extended.cosmeticShards();
    for (const [id, shard] of shards) {
        await writeFile(path.join(cosDir, `${id}.json`), JSON.stringify(shard));
    }
    await writeFile(path.join(cosDir, 'generic.json'), JSON.stringify(extended.genericData()));
    await writeFile(path.join(OUT, 'data', 'psl.json'), JSON.stringify(pslData));
    await writeFile(path.join(OUT, 'data', 'popup.json'), JSON.stringify(popupFilters));
    await writeFile(path.join(OUT, 'data', 'urlskip.json'), JSON.stringify(urlskipFilters));

    // Copy extension sources (scriptlet sources are only used at build time)
    const srcDir = path.join(ROOT, 'src');
    const skip = new Set(['manifest.json']);
    const scriptletSrc = path.join(srcDir, 'scriptlets');
    for (const name of await readdir(srcDir)) {
        if (skip.has(name)) { continue; }
        await cp(path.join(srcDir, name), path.join(OUT, name), {
            recursive: true,
            filter: src => src !== path.join(scriptletSrc, 'lib') && src !== path.join(scriptletSrc, 'library.js'),
        });
    }

    for (const name of ['LICENSE', 'THIRD-PARTY.md']) { await cp(path.join(ROOT, name), path.join(OUT, name)); }

    // Twitch: embed the filler segment used during unavoidable ad breaks.
    {
        const file = path.join(OUT, 'platform', 'twitch.js');
        const filler = (await readFile(path.join(ROOT, 'assets', 'twitch-filler.ts'))).toString('base64');
        const fillerMp4 = (await readFile(path.join(ROOT, 'assets', 'twitch-filler.mp4'))).toString('base64');   // for fMP4 streams
        const code = await readFile(file, 'utf8');
        if (code.includes("'__ADBLOCKER_TWITCH_FILLER__'") === false || code.includes("'__ADBLOCKER_TWITCH_FILLER_MP4__'") === false) {
            throw new Error('twitch.js: filler placeholder missing');
        }
        await writeFile(file, code.replace("'__ADBLOCKER_TWITCH_FILLER__'", JSON.stringify(filler)).replace("'__ADBLOCKER_TWITCH_FILLER_MP4__'", JSON.stringify(fillerMp4)));
    }

    // Scriptlets: data + bundles
    const buildId = Date.now().toString(36).slice(-5);
    const scriptletInfo = await bundleScriptlets({
        root: ROOT,
        out: OUT,
        lists: loaded.map((e, i) => ({ id: e.list.id, index: i, data: extended.scriptletData(i) })),
        exceptions: extended.scriptletExceptionData(),
        psl,
        log,
        logLevel: opt('debug-scriptlets') ? 2 : 0,
        buildId,
    });

    // lists.json
    await writeFile(path.join(OUT, 'data', 'lists.json'), JSON.stringify({
        built: new Date().toISOString(),
        lists: listsMeta,
        scriptlets: scriptletInfo,
        shardCount: SHARD_COUNT,
    }, null, 1));

    // Manifest
    const manifest = JSON.parse(await readFile(path.join(srcDir, 'manifest.json'), 'utf8'));
    manifest.declarative_net_request = { rule_resources: ruleResources };
    await writeFile(path.join(OUT, 'manifest.json'), JSON.stringify(manifest, null, 2));
    // Build marker: the extension reloads itself when it changes on disk.
    await writeFile(path.join(OUT, 'build-info.json'), JSON.stringify({ buildId, built: new Date().toISOString() }));

    const ex = extended.stats;
    log(`Cosmetic: css ${ex.css}, procedural ${ex.procedural}, style ${ex.style}, generic low ${ex.genericLow}, generic high ${ex.genericHigh}, exceptions ${ex.exceptions}, shards ${shards.size}`);
    log(`Scriptlet filters: ${ex.scriptlets}; popup/popunder filters: ${popupFilters.length}; urlskip filters: ${urlskipFilters.length}; badfilters: ${badfilters.size}`);
    if (opt('verbose')) {
        const d = Object.entries(ex.dropped).sort((a, b) => b[1] - a[1]).slice(0, 15);
        for (const [e, n] of d) { log(`      ${String(n).padStart(6)}  ${e}`); }
    }
    log(`Total DNR rules: ${totalRules} (default-enabled: ${loaded.filter(e => e.list.enabled).reduce((n, e) => n + e.stats.rules, 0)})`);
    log(`Done in ${((Date.now() - t0) / 1000).toFixed(1)}s`);
}

main().catch(e => {
    console.error(e);
    process.exit(1);
});
