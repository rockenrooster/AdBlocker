// ABP/uBO network filter pattern -> RegExp (used for popup filters at
// runtime, where DNR is not involved).

export function patternToRegExp(pattern, matchCase = false) {
    if (pattern.length > 2 && pattern.startsWith('/') && pattern.endsWith('/')) {
        try {
            return new RegExp(pattern.slice(1, -1), matchCase ? '' : 'i');
        } catch {
            return null;
        }
    }
    let p = pattern;
    let prefix = '';
    let suffix = '';
    if (p.startsWith('||')) {
        prefix = '^[a-z][a-z0-9+.-]*:\\/\\/(?:[^\\/?#]*\\.)?';
        p = p.slice(2);
    } else if (p.startsWith('|')) {
        prefix = '^';
        p = p.slice(1);
    }
    if (p.endsWith('|')) {
        suffix = '$';
        p = p.slice(0, -1);
    }
    let re = '';
    for (const c of p) {
        if (c === '*') { re += '.*'; }
        else if (c === '^') { re += '(?:[^\\w.%-]|$)'; }
        else { re += c.replace(/[.+?${}()|[\]\\/]/g, '\\$&'); }
    }
    try {
        return new RegExp(prefix + re + suffix, matchCase ? '' : 'i');
    } catch {
        return null;
    }
}

// Does `hostname` match an entry of a domain list (with entity support)?
export function hostnameMatchesDomain(hostname, domain) {
    if (domain.endsWith('.*')) {
        const base = domain.slice(0, -2);
        // `base.` followed by 1-2 labels (approximate public suffix)
        const pos = hostname.indexOf(`${base}.`);
        if (pos === -1) { return false; }
        if (pos !== 0 && hostname.charAt(pos - 1) !== '.') { return false; }
        const rest = hostname.slice(pos + base.length + 1);
        return /^[a-z0-9-]+(?:\.[a-z0-9-]+)?$/.test(rest);
    }
    return hostname === domain || hostname.endsWith(`.${domain}`);
}
