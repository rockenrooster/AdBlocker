// Filter list pre-parsing directives: !#if / !#else / !#endif / !#include
// Shared by the build tool (Node) and the extension runtime (service worker).

// Environment tokens, as understood by uBO-style lists. Anything not listed
// here evaluates to false.
export const DEFAULT_ENV = Object.freeze({
    ext_ublock: true,
    ext_ubol: true,
    env_chromium: true,
    env_mv3: true,
    cap_user_stylesheet: true,
    adguard_ext_chromium: true,
    adguard_ext_opera: true,
    true: true,
});

// Tiny recursive-descent evaluator for expressions such as
// `(ext_ublock && !env_mobile) || env_firefox`.
export function evaluateCondition(expr, env = DEFAULT_ENV) {
    const tokens = expr.match(/&&|\|\||[()!]|[^\s()!&|]+/g) || [];
    let pos = 0;
    const peek = () => tokens[pos];
    const next = () => tokens[pos++];
    const parseOr = () => {
        let v = parseAnd();
        while (peek() === '||') { next(); const r = parseAnd(); v = v || r; }
        return v;
    };
    const parseAnd = () => {
        let v = parseNot();
        while (peek() === '&&') { next(); const r = parseNot(); v = v && r; }
        return v;
    };
    const parseNot = () => {
        if (peek() === '!') { next(); return !parseNot(); }
        return parsePrimary();
    };
    const parsePrimary = () => {
        const t = next();
        if (t === undefined) { return false; }
        if (t === '(') {
            const v = parseOr();
            if (peek() === ')') { next(); }
            return v;
        }
        return env[t] === true;
    };
    try {
        return parseOr();
    } catch {
        return false;
    }
}

// Expand a list's text. `include(name)` must return the text of a sub-list
// (or null); it is only called for includes in active branches.
export async function preprocess(text, options = {}) {
    const { env = DEFAULT_ENV, include = null, depth = 0 } = options;
    const lines = text.split(/\r?\n/);
    const out = [];
    // Stack of { active: bool, parentActive: bool, taken: bool }
    const stack = [];
    let active = true;
    for (const line of lines) {
        if (line.startsWith('!#') === false) {
            if (active) { out.push(line); }
            continue;
        }
        if (line.startsWith('!#if ')) {
            const cond = evaluateCondition(line.slice(5).trim(), env);
            stack.push({ parentActive: active, taken: cond });
            active = active && cond;
            continue;
        }
        if (line.startsWith('!#else')) {
            const top = stack.at(-1);
            if (top === undefined) { continue; }
            active = top.parentActive && top.taken === false;
            top.taken = true;
            continue;
        }
        if (line.startsWith('!#endif')) {
            const top = stack.pop();
            if (top === undefined) { continue; }
            active = top.parentActive;
            continue;
        }
        if (line.startsWith('!#include ')) {
            if (active === false || include === null || depth > 4) { continue; }
            const name = line.slice(10).trim();
            if (name === '' || name.includes('..') || /^[a-z]+:/i.test(name)) { continue; }
            const sub = await include(name);
            if (typeof sub !== 'string') { continue; }
            const expanded = await preprocess(sub, { env, include, depth: depth + 1 });
            out.push(expanded);
            continue;
        }
        // Other directives are comments for our purpose.
    }
    return out.join('\n');
}
