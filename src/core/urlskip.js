// `urlskip=` (uBO): extract the real destination from a tracking or
// redirection URL, so that navigation can go there directly.
//
// Steps (space separated): `?name` query parameter value, `&i` name of the
// i-th query parameter, `#` hash, `/regex/` first capture group, `+https`,
// `-base64`, `-safebase64`, `-uricomponent`, `-blocked` (also applies to
// otherwise blocked pages).

export function parseUrlskipSteps(value) {
    const steps = value.trim().split(/\s+/).filter(s => s !== '');
    if (steps.length === 0) { return null; }
    for (const step of steps) {
        if (/^\?.+/.test(step) || /^&[1-9]\d*$/.test(step) || step === '#') { continue; }
        if (['+https', '-base64', '-safebase64', '-uricomponent', '-blocked'].includes(step)) { continue; }
        if (step.length > 2 && step.startsWith('/') && step.endsWith('/')) {
            try { new RegExp(step.slice(1, -1)); } catch { return null; }
            continue;
        }
        return null;
    }
    // At least one extraction step is required.
    if (steps.every(s => s.startsWith('-') || s.startsWith('+'))) { return null; }
    return steps;
}

function base64Decode(s) {
    let t = s.replace(/\s+/g, '');
    while (t.length % 4 !== 0) { t += '='; }
    const bin = atob(t);
    const bytes = Uint8Array.from(bin, c => c.charCodeAt(0));
    return new TextDecoder().decode(bytes);
}

// Returns the destination URL, or '' if a step can't be fulfilled.
export function applyUrlskip(url, steps) {
    let s = url;
    try {
        for (const step of steps) {
            if (step === '-blocked') { continue; }
            if (step.startsWith('?')) {
                const v = new URL(s).searchParams.get(step.slice(1));
                if (v === null || v === '') { return ''; }
                s = v;
            } else if (step.startsWith('&')) {
                const names = Array.from(new URL(s).searchParams.keys());
                const i = parseInt(step.slice(1), 10);
                if (i > names.length) { return ''; }
                s = names[i - 1];
            } else if (step === '#') {
                const h = new URL(s).hash.slice(1);
                if (h === '') { return ''; }
                s = h;
            } else if (step.startsWith('/')) {
                const m = new RegExp(step.slice(1, -1)).exec(s);
                if (m === null || m[1] === undefined) { return ''; }
                s = m[1];
            } else if (step === '+https') {
                s = /^[a-z][a-z0-9+.-]*:\/\//i.test(s) ? s.replace(/^http:\/\//i, 'https://') : `https://${s}`;
            } else if (step === '-base64') {
                s = base64Decode(s);
            } else if (step === '-safebase64') {
                s = base64Decode(s.replace(/-/g, '+').replace(/_/g, '/'));
            } else if (step === '-uricomponent') {
                s = decodeURIComponent(s);
            } else {
                return '';
            }
        }
        const u = new URL(s);
        if (u.protocol !== 'http:' && u.protocol !== 'https:') { return ''; }
        return u.href;
    } catch {
        return '';
    }
}

// entries: [{ re, flags, steps, ... }] -> destination of the first entry
// which matches and can be applied.
export function urlskipTarget(entries, url) {
    for (const e of entries) {
        if (e.regexp === undefined) {
            try { e.regexp = new RegExp(e.re, e.flags); } catch { e.regexp = null; }
        }
        if (e.regexp === null || e.regexp.test(url) === false) { continue; }
        const target = applyUrlskip(url, e.steps);
        if (target !== '' && target !== url) { return { target, entry: e }; }
    }
    return null;
}
