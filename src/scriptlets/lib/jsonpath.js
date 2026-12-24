// uBO-flavored JSONPath, legacy and v2 (RFC 9535-like) syntaxes.
// See scriptlets/lib/core.js for the constraints on these functions.

export class JSONPath {
    static create(query) {
        const jsonp = new JSONPath();
        jsonp.compile(query);
        return jsonp;
    }
    get valid() {
        return this.subqueries !== undefined;
    }
    // The assigned value, if any (undefined means: removal).
    get value() {
        if (this.subqueries === undefined) { return; }
        const last = this.subqueries.at(-1);
        return last.assign !== undefined ? last.assign : undefined;
    }
    compile(query) {
        this.subqueries = undefined;
        if (typeof query !== 'string') { return; }
        let q = query.trim();
        let v2 = false;
        if (q.startsWith('v2:')) { v2 = true; q = q.slice(3).trim(); }
        else if (q.startsWith('$')) { v2 = true; }
        if (q === '') { return; }
        const parts = JSONPath.splitTop(q, ';');
        const subqueries = [];
        for (let i = 0; i < parts.length; i++) {
            let p = parts[i].trim();
            let quant = null;
            const last = i === parts.length - 1;
            if (last === false) {
                quant = { min: 1, max: Infinity };
                const m = /\{(\d*)(?:(,)(\d*))?\}$/.exec(p);
                if (m !== null) {
                    p = p.slice(0, m.index);
                    const min = m[1] === '' ? 0 : parseInt(m[1], 10);
                    const max = m[2] === undefined ? min : (m[3] === '' ? Infinity : parseInt(m[3], 10));
                    quant = { min, max };
                }
            }
            const sq = JSONPath.parseQuery(p, v2, last);
            if (sq === null) { return; }
            sq.quant = quant;
            subqueries.push(sq);
        }
        this.subqueries = subqueries;
    }

    // Split on a separator which is not inside quotes, brackets or regexes.
    static splitTop(s, sep) {
        const out = [];
        let depth = 0, quote = '', cur = '';
        for (let i = 0; i < s.length; i++) {
            const c = s[i];
            if (quote !== '') {
                cur += c;
                if (c === '\\') { cur += s[i + 1] || ''; i += 1; continue; }
                if (c === quote) { quote = ''; }
                continue;
            }
            if (c === '"' || c === "'") { quote = c; cur += c; continue; }
            if (c === '[' || c === '(' || c === '{') { depth += 1; }
            if (c === ']' || c === ')' || c === '}') { depth -= 1; }
            if (c === sep && depth === 0) { out.push(cur); cur = ''; continue; }
            cur += c;
        }
        out.push(cur);
        return out;
    }

    static parseQuery(q, v2, allowAssign) {
        let i = 0;
        if (q.startsWith('$')) { i = 1; }
        const r = JSONPath.parseSteps(q, i, v2, false);
        if (r === null) { return null; }
        const sq = { steps: r.steps };
        i = r.i;
        while (i < q.length && q[i] === ' ') { i += 1; }
        if (i === q.length) { return sq; }
        if (allowAssign === false) { return null; }
        let rest;
        let op = '=';
        if (q.startsWith('+=', i)) { op = '+='; rest = q.slice(i + 2); }
        else if (q[i] === '=') { rest = q.slice(i + 1); }
        else { return null; }
        rest = rest.trim();
        try {
            if (op === '=' && /^repl\(.*\)$/s.test(rest)) {
                sq.assign = { op: 'repl', value: JSON.parse(rest.slice(5, -1)) };
            } else if (op === '=' && /^call\(.*\)$/s.test(rest)) {
                sq.assign = { op: 'call', value: JSON.parse(rest.slice(5, -1)) };
            } else {
                sq.assign = { op, value: JSON.parse(rest) };
            }
        } catch {
            return null;
        }
        return sq;
    }

    static parseRegex(s, i) {
        // s[i] === '/'
        let j = i + 1;
        let inClass = false;
        for (; j < s.length; j++) {
            const c = s[j];
            if (c === '\\') { j += 1; continue; }
            if (c === '[') { inClass = true; continue; }
            if (c === ']') { inClass = false; continue; }
            if (c === '/' && inClass === false) { break; }
        }
        if (j >= s.length) { return null; }
        const m = /^[a-z]*/.exec(s.slice(j + 1));
        try {
            return { re: new RegExp(s.slice(i + 1, j), m[0]), i: j + 1 + m[0].length };
        } catch {
            return null;
        }
    }

    // Parse a value after a comparison operator; stops before `]`.
    static parseValue(s, i) {
        while (s[i] === ' ') { i += 1; }
        if (s[i] === '"' || s[i] === "'") {
            const q = s[i];
            let j = i + 1, out = '';
            for (; j < s.length; j++) {
                const c = s[j];
                if (c === '\\') {
                    const n = s[j + 1];
                    out += n === 'n' ? '\n' : n === 't' ? '\t' : n;
                    j += 1;
                    continue;
                }
                if (c === q) { break; }
                out += c;
            }
            return { value: out, i: j + 1 };
        }
        if (s[i] === '/') {
            const r = JSONPath.parseRegex(s, i);
            if (r === null) { return null; }
            return { value: r.re, i: r.i };
        }
        let j = i;
        while (j < s.length && s[j] !== ']') { j += 1; }
        const raw = s.slice(i, j).trim();
        let value;
        try { value = JSON.parse(raw); } catch { value = raw; }
        return { value, i: j };
    }

    // Steps: { mv: 'child'|'desc'|'self', sel }
    // sel: { k: 'name', name } | { k: 'all' } | { k: 're', re } | { k: 'index', n }
    //      | { k: 'names', names } | { k: 'filter', not, steps, op, value }
    static parseSteps(s, i, v2, inFilter) {
        const steps = [];
        const nameRe = /^(?:[\w\u00c0-\uffff-]|\$(?!=))+/;
        while (i < s.length) {
            const c = s[i];
            if (c === ' ') { i += 1; continue; }
            if (inFilter && (c === ']' || /^(?:==|!=|\^=|\$=|\*=|<=|>=|<|>|=)/.test(s.slice(i)))) { break; }
            if (inFilter === false && (c === '=' || s.startsWith('+=', i))) { break; }
            let mv = 'child';
            if (c === '.') {
                if (s[i + 1] === '.') { mv = 'desc'; i += 2; } else { i += 1; }
                const d = s[i];
                if (d === '*') { steps.push({ mv, sel: { k: 'all' } }); i += 1; continue; }
                if (d === '/') {
                    const r = JSONPath.parseRegex(s, i);
                    if (r === null) { return null; }
                    steps.push({ mv, sel: { k: 're', re: r.re } });
                    i = r.i;
                    continue;
                }
                if (d === '[') { continue; }
                const m = nameRe.exec(s.slice(i));
                if (m === null) { return null; }
                steps.push({ mv, sel: { k: 'name', name: m[0] } });
                i += m[0].length;
                continue;
            }
            if (c === '[') {
                // Was this bracket preceded by `..`?
                const prev = s.slice(Math.max(0, i - 2), i);
                if (prev === '..') { mv = 'desc'; }
                if (s[i + 1] === '?') {
                    let j = i + 2;
                    let not = false;
                    while (s[j] === ' ') { j += 1; }
                    if (s[j] === '!') { not = true; j += 1; }
                    if (s[j] === '@') { j += 1; }
                    const r = JSONPath.parseSteps(s, j, v2, true);
                    if (r === null) { return null; }
                    j = r.i;
                    let op = '', value;
                    const m = /^(==|!=|\^=|\$=|\*=|<=|>=|<|>|=)/.exec(s.slice(j));
                    if (m !== null) {
                        op = m[1];
                        const v = JSONPath.parseValue(s, j + op.length);
                        if (v === null) { return null; }
                        value = v.value;
                        j = v.i;
                        if (op === '=' && value instanceof RegExp === false) { return null; }
                    }
                    while (s[j] === ' ') { j += 1; }
                    if (s[j] !== ']') { return null; }
                    const sel = { k: 'filter', not, steps: r.steps, op, value };
                    steps.push({ mv: v2 ? mv : 'self', sel });
                    i = j + 1;
                    continue;
                }
                const close = JSONPath.findClose(s, i);
                if (close === -1) { return null; }
                const inner = s.slice(i + 1, close).trim();
                i = close + 1;
                if (inner === '*') { steps.push({ mv, sel: { k: 'all' } }); continue; }
                if (/^-?\d+$/.test(inner)) { steps.push({ mv, sel: { k: 'index', n: parseInt(inner, 10) } }); continue; }
                if (inner.startsWith('/')) {
                    const r = JSONPath.parseRegex(inner, 0);
                    if (r === null) { return null; }
                    steps.push({ mv, sel: { k: 're', re: r.re } });
                    continue;
                }
                const names = [];
                for (const part of JSONPath.splitTop(inner, ',')) {
                    const p = part.trim();
                    if (/^(["']).*\1$/s.test(p)) {
                        names.push(p.slice(1, -1).replace(/\\(.)/g, '$1'));
                    } else if (p !== '') {
                        names.push(p);
                    }
                }
                if (names.length === 0) { return null; }
                steps.push({ mv, sel: { k: 'names', names } });
                continue;
            }
            // Bare name at the start of a legacy query: `foo.bar`
            if (steps.length === 0 && inFilter === false) {
                const m = nameRe.exec(s.slice(i));
                if (m !== null) {
                    steps.push({ mv: 'child', sel: { k: 'name', name: m[0] } });
                    i += m[0].length;
                    continue;
                }
            }
            return null;
        }
        return { steps, i };
    }

    static findClose(s, i) {
        let quote = '';
        for (let j = i + 1; j < s.length; j++) {
            const c = s[j];
            if (quote) {
                if (c === '\\') { j += 1; continue; }
                if (c === quote) { quote = ''; }
                continue;
            }
            if (c === '"' || c === "'") { quote = c; continue; }
            if (c === ']') { return j; }
        }
        return -1;
    }

    // Evaluate steps from a list of { parent, key } references.
    static evalSteps(steps, refs) {
        let current = refs;
        for (const step of steps) {
            const next = [];
            const seen = new Map();
            const push = (parent, key) => {
                // Dedupe identical references
                let keys = seen.get(parent);
                if (keys === undefined) { seen.set(parent, keys = new Set()); }
                if (keys.has(key)) { return; }
                keys.add(key);
                next.push({ parent, key });
            };
            for (const ref of current) {
                const v = ref.parent[ref.key];
                JSONPath.applyStep(step, ref, v, push);
            }
            current = next;
        }
        return current;
    }

    static childKeys(v) {
        if (Array.isArray(v)) { return v.map((_, i) => i); }
        return Object.keys(v);
    }

    static selectorMatches(sel, v, key) {
        switch (sel.k) {
        case 'name': return key === sel.name || (Array.isArray(v) && `${key}` === sel.name);
        case 'names': return sel.names.includes(`${key}`);
        case 'all': return true;
        case 're': return sel.re.test(`${key}`);
        case 'index': {
            if (Array.isArray(v) === false) { return false; }
            const n = sel.n < 0 ? v.length + sel.n : sel.n;
            return key === n;
        }
        case 'filter': return JSONPath.filterMatches(sel, v[key]);
        }
        return false;
    }

    static applyStep(step, ref, v, push) {
        const { mv, sel } = step;
        if (mv === 'self') {
            if (JSONPath.filterMatches(sel, v)) { push(ref.parent, ref.key); }
            return;
        }
        if (v === null || typeof v !== 'object') { return; }
        const visit = (node, depth) => {
            if (node === null || typeof node !== 'object' || depth > 64) { return; }
            if (sel.k === 'name' && Array.isArray(node) === false) {
                if (Object.hasOwn(node, sel.name)) { push(node, sel.name); }
            } else if (sel.k === 'index' && Array.isArray(node)) {
                const n = sel.n < 0 ? node.length + sel.n : sel.n;
                if (n >= 0 && n < node.length) { push(node, n); }
            } else {
                for (const k of JSONPath.childKeys(node)) {
                    if (JSONPath.selectorMatches(sel, node, k)) { push(node, k); }
                }
            }
            if (mv === 'desc') {
                for (const k of JSONPath.childKeys(node)) {
                    visit(node[k], depth + 1);
                }
            }
        };
        visit(v, 0);
    }

    static filterMatches(sel, node) {
        const holder = { '@': node };
        const results = JSONPath.evalSteps(sel.steps, [{ parent: holder, key: '@' }]);
        let r;
        if (sel.op === '') {
            r = results.some(ref => ref.parent[ref.key] !== undefined);
        } else {
            r = results.some(ref => JSONPath.compare(ref.parent[ref.key], sel.op, sel.value));
        }
        return sel.not ? !r : r;
    }

    static compare(a, op, b) {
        switch (op) {
        case '==': return a === b || (typeof a === 'object' && JSON.stringify(a) === JSON.stringify(b));
        case '!=': return a !== b;
        case '<': return typeof a === typeof b && a < b;
        case '<=': return typeof a === typeof b && a <= b;
        case '>': return typeof a === typeof b && a > b;
        case '>=': return typeof a === typeof b && a >= b;
        case '^=': return typeof a === 'string' && a.startsWith(`${b}`);
        case '$=': return typeof a === 'string' && a.endsWith(`${b}`);
        case '*=': return typeof a === 'string' && a.includes(`${b}`);
        case '=': {
            if (b instanceof RegExp === false) { return false; }
            const s = typeof a === 'string' ? a : JSON.stringify(a);
            b.lastIndex = 0;
            return typeof s === 'string' && b.test(s);
        }
        }
        return false;
    }

    evaluate(root) {
        if (this.valid === false) { return []; }
        const holder = { '$': root };
        const start = [{ parent: holder, key: '$' }];
        for (const sq of this.subqueries.slice(0, -1)) {
            const n = JSONPath.evalSteps(sq.steps, start).length;
            if (n < sq.quant.min || n > sq.quant.max) { return []; }
        }
        const last = this.subqueries.at(-1);
        return JSONPath.evalSteps(last.steps, start).map(ref => ref.parent[ref.key]);
    }

    // Apply the query to `root`. Returns the resulting root object when
    // something was modified, undefined otherwise.
    apply(root) {
        if (this.valid === false) { return; }
        const holder = { '$': root };
        const start = [{ parent: holder, key: '$' }];
        for (const sq of this.subqueries.slice(0, -1)) {
            const n = JSONPath.evalSteps(sq.steps, start).length;
            if (n < sq.quant.min || n > sq.quant.max) { return; }
        }
        const last = this.subqueries.at(-1);
        const refs = JSONPath.evalSteps(last.steps, start);
        if (refs.length === 0) { return; }
        const assign = last.assign;
        let modified = 0;
        if (assign === undefined) {
            // Removal: array elements in reverse index order.
            const arrays = new Map();
            for (const ref of refs) {
                if (ref.parent === holder) { continue; }
                if (Array.isArray(ref.parent) && typeof ref.key === 'number') {
                    let list = arrays.get(ref.parent);
                    if (list === undefined) { arrays.set(ref.parent, list = []); }
                    list.push(ref.key);
                    continue;
                }
                delete ref.parent[ref.key];
                modified += 1;
            }
            for (const [arr, indices] of arrays) {
                indices.sort((a, b) => b - a);
                for (const i of indices) {
                    arr.splice(i, 1);
                    modified += 1;
                }
            }
        } else {
            for (const ref of refs) {
                if (JSONPath.modify(ref, assign)) { modified += 1; }
            }
        }
        if (modified === 0) { return; }
        return holder['$'];
    }

    static clone(v) {
        if (v === null || typeof v !== 'object') { return v; }
        return JSON.parse(JSON.stringify(v));
    }

    static modify(ref, assign) {
        const { parent, key } = ref;
        const before = parent[key];
        switch (assign.op) {
        case '=':
            parent[key] = JSONPath.clone(assign.value);
            return true;
        case '+=':
            if (before === null || typeof before !== 'object') { return false; }
            if (assign.value === null || typeof assign.value !== 'object') { return false; }
            Object.assign(before, JSONPath.clone(assign.value));
            return true;
        case 'repl': {
            if (typeof before !== 'string') { return false; }
            const v = assign.value || {};
            let after = before;
            if (typeof v.regex === 'string') {
                let re;
                const m = /^\/(.+)\/([a-z]*)$/s.exec(v.regex);
                try {
                    re = m ? new RegExp(m[1], m[2]) : new RegExp(v.regex);
                } catch {
                    return false;
                }
                after = before.replace(re, v.replacement ?? '');
            } else if (typeof v.pattern === 'string') {
                after = before.replace(v.pattern, v.replacement ?? '');
            }
            if (after === before) { return false; }
            parent[key] = after;
            return true;
        }
        case 'call': {
            const v = assign.value;
            if (Array.isArray(v) === false || v.length < 2) { return false; }
            const subst = a => a === '${obj}' ? parent : a === '${key}' ? key : a === '${val}' ? before : a;
            const ctx = subst(v[0]);
            const name = v[1];
            const args = v.slice(2).map(subst);
            try {
                const fn = ctx === null ? globalThis[name] : ctx[name];
                if (typeof fn !== 'function') { return false; }
                fn.apply(ctx, args);
                return true;
            } catch {
                return false;
            }
        }
        }
        return false;
    }
}
