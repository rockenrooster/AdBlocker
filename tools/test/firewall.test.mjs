import test from 'node:test';
import assert from 'node:assert/strict';
import { parseFwRules, Firewall, compileFirewall } from '../../src/core/firewall.js';

// Minimal DNR matcher for the conditions the firewall compiler emits.
const under = (h, d) => h === d || h.endsWith(`.${d}`);
function dnrDecision(rules, req) {
    let best = null;
    for (const r of rules) {
        const c = r.condition;
        if (c.topDomains && !c.topDomains.some(d => under(req.top, d))) { continue; }
        if (c.excludedTopDomains && c.excludedTopDomains.some(d => under(req.top, d))) { continue; }
        if (c.requestDomains && !c.requestDomains.some(d => under(req.host, d))) { continue; }
        if (c.excludedRequestDomains && c.excludedRequestDomains.some(d => under(req.host, d))) { continue; }
        if (c.domainType === 'thirdParty' && !req.third) { continue; }
        if (c.domainType === 'firstParty' && req.third) { continue; }
        if (c.resourceTypes && !c.resourceTypes.includes(req.type)) { continue; }
        if (c.excludedResourceTypes && c.excludedResourceTypes.includes(req.type)) { continue; }
        if (best === null || r.priority > best.priority ||
            (r.priority === best.priority && r.action.type === 'allow')) { best = r; }
    }
    return best ? best.action.type : '';
}

test('firewall: parse', () => {
    const { rules, errors } = parseFwRules('* * 3p-script block\nexample.com * 3p noop\n* ads.com * block\nbad rule\n* x.com image block\nno-popups: a.com true');
    assert.equal(rules.length, 3);
    assert.equal(errors.length, 2);
});

test('firewall: evaluation precedence like uBO', () => {
    const fw = new Firewall(parseFwRules(`
* * 3p-script block
* * 3p-frame block
example.com * 3p-script noop
* cdn.example.net * allow
news.example.com * * block
* tracker.com * block
example.com tracker.com * noop
`).rules);
    assert.equal(fw.evaluate('www.site.org', 'js.other.com', 'script', true).action, 'block');
    assert.equal(fw.evaluate('www.example.com', 'js.other.com', 'script', true).action, 'noop');
    assert.equal(fw.evaluate('www.site.org', 'a.cdn.example.net', 'script', true).action, 'allow');
    assert.equal(fw.evaluate('news.example.com', 'img.other.com', 'image', true).action, 'block');
    assert.equal(fw.evaluate('www.site.org', 'img.other.com', 'image', true), null);
    assert.equal(fw.evaluate('www.example.com', 'x.tracker.com', 'image', true).action, 'noop');
    assert.equal(fw.evaluate('www.site.org', 'x.tracker.com', 'image', true).action, 'block');
});

test('firewall: DNR compilation agrees with evaluation', () => {
    const text = `
* * 3p block
* * 3p-script block
* * 3p-frame block
* * image allow
example.com * 3p noop
example.com * 3p-script noop
sub.example.com * * block
* cdn.net * allow
* bad.cdn.net * block
example.com bad.cdn.net * noop
site.org * 1p-script block
site.org good.org * noop
* tracker.io * block
shop.site.org tracker.io * allow
`;
    const { rules } = parseFwRules(text);
    const fw = new Firewall(rules);
    const dnr = compileFirewall(rules);
    const tops = ['example.com', 'www.example.com', 'sub.example.com', 'a.sub.example.com', 'site.org', 'shop.site.org', 'other.com'];
    const hosts = ['cdn.net', 'bad.cdn.net', 'x.bad.cdn.net', 'tracker.io', 'good.org', 'site.org', 'example.com', 'img.other.com', 'www.example.com'];
    const types = ['script', 'sub_frame', 'image', 'xmlhttprequest', 'stylesheet'];
    let n = 0;
    for (const top of tops) {
        for (const host of hosts) {
            for (const type of types) {
                const site = h => h.split('.').slice(-2).join('.');
                const third = site(top) !== site(host);
                const ev = fw.evaluate(top, host, type, third);
                const want = ev === null || ev.action === 'noop' ? '' : ev.action;
                const got = dnrDecision(dnr, { top, host, type, third });
                assert.equal(got, want, `${top} -> ${host} (${type}, ${third ? '3p' : '1p'}): expected '${want}' got '${got}' (${ev ? JSON.stringify(ev.rule) : 'none'})`);
                n += 1;
            }
        }
    }
    assert.ok(n > 300);
});

test('firewall: URL rules (dynamic URL filtering)', () => {
    const { rules, errors } = parseFwRules([
        '* * 3p-script block',
        'site.org https://cdn.example.net/lib/ script allow',
        '* https://cdn.example.net/ads/ * block',
        'site.org https://cdn.example.net/ads/ok.js * allow',
        '* https://x.example/ * noop',
    ].join('\n'));
    assert.equal(rules.length, 4);
    assert.equal(errors.length, 1);   // noop URL rules are not supported
    const fw = new Firewall(rules);
    // URL allow beats the 3p-script block on site.org only
    assert.equal(fw.evaluate('site.org', 'cdn.example.net', 'script', true, 'https://cdn.example.net/lib/a.js').action, 'allow');
    assert.equal(fw.evaluate('other.org', 'cdn.example.net', 'script', true, 'https://cdn.example.net/lib/a.js').action, 'block');
    // longest URL, most specific source
    assert.equal(fw.evaluate('site.org', 'cdn.example.net', 'image', true, 'https://cdn.example.net/ads/ok.js').action, 'allow');
    assert.equal(fw.evaluate('site.org', 'cdn.example.net', 'image', true, 'https://cdn.example.net/ads/b.png').action, 'block');
    const dnr = compileFirewall(rules);
    const urlRules = dnr.filter(r => r.condition.regexFilter);
    assert.equal(urlRules.length, 3);
    const maxHostRule = Math.max(...dnr.filter(r => !r.condition.regexFilter).map(r => r.priority));
    assert.ok(urlRules.every(r => r.priority > maxHostRule));
    const allowLib = urlRules.find(r => r.action.type === 'allow' && r.condition.regexFilter.includes('lib'));
    assert.deepEqual(allowLib.condition.resourceTypes, ['script']);
    assert.deepEqual(allowLib.condition.topDomains, ['site.org']);
    assert.ok(new RegExp(allowLib.condition.regexFilter).test('https://cdn.example.net/lib/a.js'));
});
