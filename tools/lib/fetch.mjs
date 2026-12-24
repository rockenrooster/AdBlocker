// Download helper with an on-disk cache (filter lists, PSL).
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile, stat } from 'node:fs/promises';
import path from 'node:path';

const DAY = 24 * 60 * 60 * 1000;

export class Fetcher {
    constructor({ cacheDir, maxAgeMs = DAY, refresh = false, offline = false, log = console.log }) {
        this.cacheDir = cacheDir;
        this.maxAgeMs = maxAgeMs;
        this.refresh = refresh;
        this.offline = offline;
        this.log = log;
    }

    cachePath(url) {
        const h = createHash('sha1').update(url).digest('hex').slice(0, 16);
        const name = url.replace(/^https?:\/\//, '').replace(/[^a-z0-9._-]+/gi, '_').slice(-60);
        return path.join(this.cacheDir, `${name}.${h}.txt`);
    }

    async fromCache(url, ignoreAge = false) {
        const file = this.cachePath(url);
        try {
            const st = await stat(file);
            if (ignoreAge === false && this.refresh) { return null; }
            if (ignoreAge === false && Date.now() - st.mtimeMs > this.maxAgeMs) { return null; }
            return { text: await readFile(file, 'utf8'), mtime: st.mtime };
        } catch {
            return null;
        }
    }

    async download(url) {
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), 60000);
        try {
            const res = await fetch(url, {
                signal: ctrl.signal,
                headers: { 'User-Agent': 'Mozilla/5.0 (filter-list-build)', 'Cache-Control': 'no-cache' },
            });
            if (res.ok === false) { throw new Error(`HTTP ${res.status}`); }
            const text = await res.text();
            if (text.length < 32) { throw new Error('response too small'); }
            if (/^\s*<!doctype html|^\s*<html/i.test(text)) { throw new Error('got HTML instead of a list'); }
            return text;
        } finally {
            clearTimeout(timer);
        }
    }

    // Try each URL in turn. Returns { text, url, fromCache, date }.
    async get(urls) {
        for (const url of urls) {
            const cached = await this.fromCache(url);
            if (cached !== null) {
                return { text: cached.text, url, fromCache: true, date: cached.mtime };
            }
        }
        if (this.offline === false) {
            for (const url of urls) {
                try {
                    const text = await this.download(url);
                    const file = this.cachePath(url);
                    await mkdir(path.dirname(file), { recursive: true });
                    await writeFile(file, text);
                    return { text, url, fromCache: false, date: new Date() };
                } catch (e) {
                    this.log(`  ! ${url}: ${e.message}`);
                }
            }
        }
        // Fall back to a stale cache entry rather than nothing.
        for (const url of urls) {
            const cached = await this.fromCache(url, true);
            if (cached !== null) {
                this.log(`  ! using stale cache for ${url}`);
                return { text: cached.text, url, fromCache: true, date: cached.mtime };
            }
        }
        return null;
    }
}
