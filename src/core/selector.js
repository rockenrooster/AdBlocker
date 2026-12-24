// Cosmetic selector compiler: plain CSS vs. procedural (uBO syntax).
// Output is consumed by the cosmetic content script.

const PROCEDURAL_OPS = new Map([
    ['has', 'has'],
    ['-abp-has', 'has'],
    ['if', 'has'],
    ['not', 'not'],
    ['if-not', 'not'],
    ['has-text', 'has-text'],
    ['-abp-contains', 'has-text'],
    ['contains', 'has-text'],
    ['matches-attr', 'matches-attr'],
    ['matches-css', 'matches-css'],
    ['matches-css-before', 'matches-css-before'],
    ['matches-css-after', 'matches-css-after'],
    ['matches-media', 'matches-media'],
    ['matches-path', 'matches-path'],
    ['matches-prop', 'matches-prop'],
    ['min-text-length', 'min-text-length'],
    ['others', 'others'],
    ['upward', 'upward'],
    ['nth-ancestor', 'upward'],
    ['watch-attr', 'watch-attr'],
    ['xpath', 'xpath'],
]);

const ACTION_OPS = new Set(['remove', 'remove-attr', 'remove-class', 'style']);

// Operators which are only procedural (the others, `has` and `not`, may be
// native CSS when their argument is plain CSS).
const ALWAYS_PROCEDURAL = new Set([
    'has-text', 'matches-attr', 'matches-css', 'matches-css-before',
    'matches-css-after', 'matches-media', 'matches-path', 'matches-prop',
    'min-text-length', 'others', 'upward', 'watch-attr', 'xpath',
]);

// Scan `s` from `i` (which must be an opening paren) to the matching close
// paren, honoring quotes and nested brackets. Returns the index of `)` or -1.
function findClosingParen(s, i) {
    let depth = 0;
    let quote = '';
    for (let j = i; j < s.length; j++) {
        const c = s[j];
        if (quote !== '') {
            if (c === '\\') { j += 1; continue; }
            if (c === quote) { quote = ''; }
            continue;
        }
        if (c === '\\') { j += 1; continue; }
        if (c === '"' || c === "'") {
            // Quotes only matter inside attribute selectors or when they
            // start an argument; uBO-style regex args are unquoted.
            quote = c;
            continue;
        }
        if (c === '(') { depth += 1; continue; }
        if (c === ')') {
            depth -= 1;
            if (depth === 0) { return j; }
        }
    }
    return -1;
}

// Some operator arguments are regex literals which can contain unbalanced
// parens/quotes; find the close paren of `name(` taking that into account.
function findArgEnd(s, open, opName) {
    const argStart = open + 1;
    if (s[argStart] === '/' && (opName === 'has-text' || opName === 'matches-path' ||
        opName === 'remove-attr' || opName === 'remove-class')) {
        // Regex literal: find the closing `/flags)`
        let j = argStart + 1;
        let inClass = false;
        for (; j < s.length; j++) {
            const c = s[j];
            if (c === '\\') { j += 1; continue; }
            if (c === '[') { inClass = true; continue; }
            if (c === ']') { inClass = false; continue; }
            if (c === '/' && inClass === false) {
                const m = /^\/[a-z]*\)/.exec(s.slice(j));
                if (m !== null) { return j + m[0].length - 1; }
            }
        }
    }
    if (opName === 'has-text' || opName === 'matches-css' ||
        opName === 'matches-css-before' || opName === 'matches-css-after' ||
        opName === 'matches-attr' || opName === 'matches-prop' || opName === 'style' ||
        opName === 'xpath') {
        // These args may contain regex literals with special chars: count
        // parens but ignore quotes.
        let depth = 0;
        for (let j = open; j < s.length; j++) {
            const c = s[j];
            if (c === '\\') { j += 1; continue; }
            if (c === '(') { depth += 1; continue; }
            if (c === ')') {
                depth -= 1;
                if (depth === 0) { return j; }
            }
        }
        return -1;
    }
    return findClosingParen(s, open);
}

// Split a selector into CSS chunks and pseudo-operators at the top level.
// Returns [{ css: '...' } | { op: name, arg: '...' }] or null if malformed.
function tokenize(s) {
    const out = [];
    let css = '';
    let i = 0;
    let bracket = 0;
    let quote = '';
    while (i < s.length) {
        const c = s[i];
        if (quote !== '') {
            css += c;
            if (c === '\\' && i + 1 < s.length) { css += s[i + 1]; i += 2; continue; }
            if (c === quote) { quote = ''; }
            i += 1;
            continue;
        }
        if (c === '\\') {
            css += c + (s[i + 1] || '');
            i += 2;
            continue;
        }
        if (bracket > 0) {
            if (c === '"' || c === "'") { quote = c; }
            if (c === ']') { bracket -= 1; }
            css += c;
            i += 1;
            continue;
        }
        if (c === '[') { bracket += 1; css += c; i += 1; continue; }
        if (c === '"' || c === "'") { return null; }
        if (c === ':' && s[i + 1] !== ':') {
            const m = /^:([a-z-]+)\(/i.exec(s.slice(i));
            if (m !== null) {
                const name = m[1].toLowerCase();
                const opName = PROCEDURAL_OPS.get(name) || (ACTION_OPS.has(name) ? name : undefined);
                if (opName !== undefined) {
                    const open = i + m[0].length - 1;
                    const close = findArgEnd(s, open, opName);
                    if (close === -1) { return null; }
                    const arg = s.slice(open + 1, close);
                    if (css !== '') { out.push({ css }); css = ''; }
                    out.push({ op: opName, name, arg });
                    i = close + 1;
                    continue;
                }
                // Other functional pseudo-classes (:nth-child, :is, ...):
                // keep as CSS, skipping over their argument.
                const open = i + m[0].length - 1;
                const close = findClosingParen(s, open);
                if (close === -1) { return null; }
                css += s.slice(i, close + 1);
                i = close + 1;
                continue;
            }
        }
        if (c === '(' || c === ')') { return null; }
        if (c === '{' || c === '}') { return null; }
        css += c;
        i += 1;
    }
    if (quote !== '' || bracket !== 0) { return null; }
    if (css !== '') { out.push({ css }); }
    return out;
}

function unquote(s) {
    s = s.trim();
    if (s.length >= 2 && (s[0] === '"' || s[0] === "'") && s.at(-1) === s[0]) {
        const q = s[0];
        return s.slice(1, -1).replace(new RegExp(`\\\\([\\\\${q}])`, 'g'), '$1');
    }
    return s;
}

function isRegexLiteral(s) {
    return /^\/.+\/[gimsu]*$/.test(s);
}

function validRegex(s) {
    if (isRegexLiteral(s) === false) { return true; }
    const m = /^\/(.+)\/([gimsu]*)$/.exec(s);
    try { new RegExp(m[1], m[2]); return true; } catch { return false; }
}

// Plain CSS sanity checks (we can't run a real CSS parser at build time).
export function isSaneCss(s) {
    if (s.trim() === '') { return false; }
    if (/[{}]/.test(s.replace(/"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'/g, ''))) { return false; }
    if (s.includes('/*') || s.includes('*/')) { return false; }
    let depth = 0, bracket = 0, quote = '';
    for (let i = 0; i < s.length; i++) {
        const c = s[i];
        if (quote) {
            if (c === '\\') { i += 1; continue; }
            if (c === quote) { quote = ''; }
            continue;
        }
        if (c === '\\') { i += 1; continue; }
        if (c === '"' || c === "'") { quote = c; continue; }
        if (c === '(') { depth += 1; }
        else if (c === ')') { depth -= 1; if (depth < 0) { return false; } }
        else if (c === '[') { bracket += 1; }
        else if (c === ']') { bracket -= 1; if (bracket < 0) { return false; } }
    }
    return depth === 0 && bracket === 0 && quote === '';
}

export function isSaneStyle(s) {
    if (s.trim() === '') { return false; }
    if (/url\(|image-set\(|\/\*|\*\/|\\|\/\/|[{}]|expression\(|@import/i.test(s)) { return false; }
    return true;
}

// Compile an argument which is itself a selector (`:has()`, `:not()`).
// Returns { css } when plain, or a procedural object.
function compileSub(s) {
    const r = compileChain(s.trim(), false);
    return r;
}

// Core: compile a selector chain. Returns
//   { css: '...' }                         for plain CSS
//   { selector, tasks, action? }           for procedural
//   null                                   when invalid
function compileChain(s, allowAction) {
    if (s === '') { return null; }
    const tokens = tokenize(s);
    if (tokens === null || tokens.length === 0) { return null; }
    // Pull a trailing action operator.
    let action;
    const last = tokens.at(-1);
    if (last.op && ACTION_OPS.has(last.op)) {
        if (allowAction === false) { return null; }
        tokens.pop();
        const arg = last.arg.trim();
        switch (last.op) {
        case 'remove':
            if (arg !== '') { return null; }
            action = ['remove', ''];
            break;
        case 'style':
            if (isSaneStyle(arg) === false) { return null; }
            action = ['style', arg];
            break;
        case 'remove-attr':
        case 'remove-class': {
            const a = unquote(arg);
            if (a === '' || validRegex(a) === false) { return null; }
            action = [last.op, a];
            break;
        }
        }
    }
    // Any other action operator in the chain is invalid.
    if (tokens.some(t => t.op && ACTION_OPS.has(t.op))) { return null; }
    // Resolve has/not with plain-CSS args into CSS text.
    const parts = [];
    for (const t of tokens) {
        if (t.css !== undefined) { parts.push(t); continue; }
        if (t.op === 'has' || t.op === 'not') {
            const sub = compileSub(t.arg);
            if (sub === null) { return null; }
            if (sub.css !== undefined && t.name !== '-abp-has' && t.name !== 'if' && t.name !== 'if-not') {
                parts.push({ css: `:${t.op}(${sub.css})` });
                continue;
            }
            if (sub.css !== undefined) {
                parts.push({ css: `:${t.op}(${sub.css})` });
                continue;
            }
            parts.push({ op: t.op, arg: sub });
            continue;
        }
        parts.push(t);
    }
    // Merge adjacent CSS chunks.
    const merged = [];
    for (const p of parts) {
        const prev = merged.at(-1);
        if (p.css !== undefined && prev && prev.css !== undefined) {
            prev.css += p.css;
        } else {
            merged.push({ ...p });
        }
    }
    const procedural = merged.some(p => p.op !== undefined);
    if (procedural === false && action === undefined) {
        const css = merged.map(p => p.css).join('').trim();
        if (isSaneCss(css) === false) { return null; }
        return { css };
    }
    if (procedural === false && action !== undefined && action[0] === 'style') {
        const css = merged.map(p => p.css).join('').trim();
        if (isSaneCss(css) === false) { return null; }
        return { css, style: action[1] };
    }
    // Build tasks
    const out = { selector: '', tasks: [] };
    let first = true;
    for (const p of merged) {
        if (p.css !== undefined) {
            const css = p.css;
            if (first) {
                const sel = css.trim();
                if (isSaneCss(sel) === false) { return null; }
                out.selector = sel;
            } else {
                if (css.trim() === '') { continue; }
                if (isSaneCss(css.trim().replace(/^[>+~]/, '')) === false) { return null; }
                out.tasks.push(['spath', css]);
            }
            first = false;
            continue;
        }
        first = false;
        const task = compileOperator(p.op, p.arg);
        if (task === null) { return null; }
        out.tasks.push(task);
    }
    if (action !== undefined) { out.action = action; }
    return out;
}

function compileOperator(op, arg) {
    switch (op) {
    case 'has':
    case 'not':
        // arg is already compiled
        if (arg.css !== undefined) {
            return [op, { selector: arg.css, tasks: [] }];
        }
        return [op, arg];
    case 'has-text': {
        let a = arg.trim();
        if (a.length >= 2 && (a[0] === '"' || a[0] === "'") && a.at(-1) === a[0]) {
            a = unquote(a);
            return ['has-text', a === '' ? { empty: true } : a];
        }
        if (a === '' || validRegex(a) === false) { return null; }
        return ['has-text', a];
    }
    case 'matches-attr':
    case 'matches-prop': {
        const a = arg.trim();
        // name="value" | "name"="value" | name | /re/="/re/"
        let name, value;
        const m = /^("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|\/(?:[^/\\]|\\.)+\/[a-z]*|[^=]+)(?:=(.*))?$/.exec(a);
        if (m === null) { return null; }
        name = unquote(m[1]);
        value = m[2] !== undefined ? unquote(m[2]) : undefined;
        if (name === '' || validRegex(name) === false) { return null; }
        if (value !== undefined && validRegex(value) === false) { return null; }
        return [op, { name, value }];
    }
    case 'matches-css':
    case 'matches-css-before':
    case 'matches-css-after': {
        const pos = arg.indexOf(':');
        if (pos === -1) { return null; }
        const name = arg.slice(0, pos).trim();
        const value = unquote(arg.slice(pos + 1).trim());
        if (name === '' || validRegex(value) === false) { return null; }
        return [op, { name, value }];
    }
    case 'matches-media': {
        const a = arg.trim();
        if (a === '') { return null; }
        return [op, a];
    }
    case 'matches-path': {
        const a = unquote(arg.trim());
        if (validRegex(a) === false) { return null; }
        return [op, a];
    }
    case 'min-text-length': {
        const n = parseInt(arg, 10);
        if (isNaN(n) || n < 0) { return null; }
        return [op, n];
    }
    case 'others':
        return [op, null];
    case 'upward': {
        const a = arg.trim();
        if (/^\d+$/.test(a)) {
            const n = parseInt(a, 10);
            if (n < 1 || n >= 256) { return null; }
            return ['upward', n];
        }
        if (isSaneCss(a) === false) { return null; }
        return ['upward', a];
    }
    case 'watch-attr': {
        const attrs = arg.split(',').map(s => s.trim()).filter(s => s !== '');
        return [op, attrs];
    }
    case 'xpath': {
        const a = unquote(arg.trim());
        if (a === '') { return null; }
        return [op, a];
    }
    }
    return null;
}

// Public entry point.
// Returns one of:
//   { type: 'css', selector }
//   { type: 'style', selector, style }
//   { type: 'procedural', data: { selector, tasks, action? } }
//   { type: 'invalid' }
export function compileCosmeticSelector(body) {
    const r = compileChain(body.trim(), true);
    if (r === null) { return { type: 'invalid' }; }
    if (r.css !== undefined) {
        if (r.style !== undefined) {
            return { type: 'style', selector: r.css, style: r.style };
        }
        return { type: 'css', selector: r.css };
    }
    return { type: 'procedural', data: r };
}

// Key used by the generic "DOM surveyor": a class or id which must be present
// in the document for the selector to possibly match.
const reKeyStart = /^([#.])((?:[\w-]|\\.)+)/;
const reKeyTagStart = /^[a-z*]+([#.])((?:[\w-]|\\.)+)/i;
const reKeyEnd = /([#.])((?:[\w-]|\\.)+)$/;

function unescapeCssIdent(s) {
    if (s.includes('\\') === false) { return s; }
    if (/\\[0-9a-f]/i.test(s)) { return ''; }
    return s.replace(/\\(.)/g, '$1');
}

export function genericKeyOf(selector) {
    if (/,/.test(selector.replace(/\([^)]*\)|\[[^\]]*\]/g, ''))) { return ''; }
    let m = reKeyStart.exec(selector) || reKeyTagStart.exec(selector);
    if (m === null) {
        // Trailing key only if the selector has no attribute/pseudo after it
        m = reKeyEnd.exec(selector);
        if (m === null) { return ''; }
    }
    const ident = unescapeCssIdent(m[2]);
    if (ident === '') { return ''; }
    return m[1] + ident;
}
