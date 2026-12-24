// Unit tests for the shared core modules: node --test tools/test/
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { preprocess, evaluateCondition, DEFAULT_ENV } from '../../src/core/preprocessor.js';
import { parseFilter, parseScriptletArgs } from '../../src/core/filter-parser.js';
import { compileNetworkFilter, assembleRuleset, validateRule, toRE2, PRIORITY } from '../../src/core/network-compiler.js';
import { compileCosmeticSelector, genericKeyOf } from '../../src/core/selector.js';
import { PublicSuffixList, hostnameLookupKeys, keyLabelOf } from '../../src/core/hostname.js';
import { SCRIPTLETS, resolveScriptletName } from '../../src/core/scriptlet-names.js';
import { REGISTRY, SYMBOLS } from '../../src/scriptlets/library.js';
import { JSONPath } from '../../src/scriptlets/lib/jsonpath.js';
import { patternToRegExp, hostnameMatchesDomain } from '../../src/core/url-pattern.js';

const psl = new PublicSuffixList(PublicSuffixList.parse('com\nnet\norg\nuk\nco.uk\n*.ck\n!www.ck\ngithub.io\n'));

const net = (line, ctx) => compileNetworkFilter(parseFilter(line), ctx);

test('preprocessor conditions', () => {
    assert.equal(evaluateCondition('ext_ublock', DEFAULT_ENV), true);
    assert.equal(evaluateCondition('!env_firefox', DEFAULT_ENV), true);
    assert.equal(evaluateCondition('(ext_ublock && !env_mobile)', DEFAULT_ENV), true);
    assert.equal(evaluateCondition('env_safari || cap_html_filtering', DEFAULT_ENV), false);
});

test('preprocessor blocks and includes', async () => {
    const text = 'a\n!#if env_firefox\nb\n!#else\nc\n!#endif\n!#include sub.txt\nd';
    const out = await preprocess(text, { include: async name => (name === 'sub.txt' ? 'x\n!#if false\ny\n!#endif' : null) });
    assert.deepEqual(out.split('\n').filter(Boolean), ['a', 'c', 'x', 'd']);
});

test('scriptlet argument parsing (uBO rules)', () => {
    assert.deepEqual(parseScriptletArgs('set, a.b, true'), ['set', 'a.b', 'true']);
    assert.deepEqual(parseScriptletArgs(`trusted-rpfr, '"adPlacements"', '"no_ads"', player?`), ['trusted-rpfr', '"adPlacements"', '"no_ads"', 'player?']);
    assert.deepEqual(parseScriptletArgs('rmnt, script, \'window,"fetch"\''), ['rmnt', 'script', 'window,"fetch"']);
    assert.deepEqual(parseScriptletArgs('nostif, ()\\,a\\,b);, 5000'), ['nostif', '(),a,b);', '5000']);
    assert.deepEqual(parseScriptletArgs('a, , b'), ['a', '', 'b']);
});

test('network filter: hostname filters merge into requestDomains', () => {
    const r1 = net('||ads.example.com^');
    const r2 = net('||tracker.example.net^');
    assert.equal(r1.rules.length, 1);
    assert.deepEqual(r1.rules[0].condition.requestDomains, ['ads.example.com']);
    // pure hostname filters also block documents (strict blocking)
    assert.ok(r1.rules[0].condition.resourceTypes.includes('main_frame'));
    const set = assembleRuleset([...r1.rules, ...r2.rules]);
    assert.equal(set.rules.length, 1);
    assert.deepEqual(set.rules[0].condition.requestDomains, ['ads.example.com', 'tracker.example.net']);
});

test('network filter: options', () => {
    const r = net('/ads/banner.$script,third-party,domain=a.com|~b.a.com');
    const c = r.rules[0].condition;
    assert.equal(c.urlFilter, '/ads/banner.');
    assert.deepEqual(c.resourceTypes, ['script']);
    assert.equal(c.domainType, 'thirdParty');
    assert.deepEqual(c.initiatorDomains, ['a.com']);
    assert.deepEqual(c.excludedInitiatorDomains, ['b.a.com']);
    assert.equal(r.rules[0].priority, PRIORITY.block);
});

test('network filter: exceptions, important, redirect, removeparam, csp', () => {
    assert.equal(net('@@||example.com/ads.js$script').rules[0].action.type, 'allow');
    assert.equal(net('||example.com/ads.js$script,important').rules[0].priority, PRIORITY.important);
    const red = net('||googletagservices.com/tag/js/gpt.js$script,redirect=googletagservices_gpt.js');
    assert.equal(red.rules[0].action.redirect.extensionPath, '/web_accessible_resources/googletagservices_gpt.js');
    const rp = net('$removeparam=utm_source');
    assert.deepEqual(rp.rules[0].action.redirect.transform.queryTransform.removeParams, ['utm_source']);
    const csp = net('||example.com^$csp=script-src \'self\'');
    assert.equal(csp.rules[0].action.type, 'modifyHeaders');
    assert.equal(net('*$script,redirect-rule=noopjs,domain=example.com').error, 'generic redirect-rule');
});

test('network filter: regex and RE2 compatibility', () => {
    assert.equal(net('/^https?:\\/\\/[a-z]{8}\\.com\\/ads\\.js$/$script').rules[0].condition.regexFilter, '^https?:\\/\\/[a-z]{8}\\.com\\/ads\\.js$');
    assert.equal(toRE2('foo(?=bar)'), null);
    assert.equal(toRE2('(a)\\1'), null);
});

test('network filter: hosts file and plain hostname syntax', () => {
    const f = parseFilter('0.0.0.0 ads.example.org');
    assert.equal(f.hostnameOnly, 'ads.example.org');
    assert.equal(parseFilter('example.com$image').hostnameOnly, 'example.com');
    assert.equal(parseFilter('_prebid.js$script').hostnameOnly, '');
});

test('network filter: cosmetic exceptions', () => {
    const r = net('@@||example.com^$generichide');
    assert.deepEqual(r.cosmeticExceptions, [{ type: 'generichide', hostnames: ['example.com'] }]);
});

test('rule validation', () => {
    for (const line of ['||a.com^', '@@||b.com^$document', '||c.com^$removeparam=x', '||d.com^$csp=default-src \'self\'']) {
        const set = assembleRuleset(net(line).rules);
        for (const rule of set.rules) { assert.equal(validateRule(rule), '', line); }
    }
    assert.notEqual(validateRule({ id: 1, action: { type: 'block' }, condition: { urlFilter: '' } }), '');
});

test('cosmetic filter parsing', () => {
    const f = parseFilter('example.com,~sub.example.com##.ad');
    assert.equal(f.kind, 'cosmetic');
    assert.deepEqual(f.hostnames.include, ['example.com']);
    assert.deepEqual(f.hostnames.exclude, ['sub.example.com']);
    const s = parseFilter('youtube.com##+js(json-prune, playerResponse.adPlacements adPlacements)');
    assert.equal(s.type, 'scriptlet');
    assert.equal(s.scriptlet.name, 'json-prune');
    const r = parseFilter('/(\\d{0,1})?tamilprint(\\d{1,2})?\\.[a-z]{3,7}/##+js(nostif, countdown)');
    assert.equal(r.kind, 'cosmetic');
    assert.equal(parseFilter('example.com#@#+js()').scriptlet.name, '');
});

test('selector compiler', () => {
    assert.deepEqual(compileCosmeticSelector('.ad-banner'), { type: 'css', selector: '.ad-banner' });
    assert.equal(compileCosmeticSelector('div:has(> a.ad)').type, 'css');
    const p = compileCosmeticSelector('div.post:has-text(/Sponsored/i)');
    assert.equal(p.type, 'procedural');
    assert.equal(p.data.selector, 'div.post');
    assert.deepEqual(p.data.tasks[0], ['has-text', '/Sponsored/i']);
    const st = compileCosmeticSelector('body:style(overflow: auto !important)');
    assert.deepEqual(st, { type: 'style', selector: 'body', style: 'overflow: auto !important' });
    const rm = compileCosmeticSelector('.x:upward(2):remove()');
    assert.deepEqual(rm.data.action, ['remove', '']);
    assert.deepEqual(rm.data.tasks[0], ['upward', 2]);
    assert.equal(compileCosmeticSelector('a:style(background: url(x))').type, 'invalid');
    assert.equal(genericKeyOf('.ad-banner > div'), '.ad-banner');
    assert.equal(genericKeyOf('ins.adsbygoogle'), '.adsbygoogle');
    assert.equal(genericKeyOf('[id^="div-gpt"]'), '');
});

test('hostname helpers', () => {
    assert.equal(psl.getDomain('www.example.co.uk'), 'example.co.uk');
    assert.equal(psl.getDomain('a.b.foo.ck'), 'b.foo.ck');
    assert.equal(psl.getDomain('www.ck'), 'www.ck');
    assert.equal(psl.getDomain('user.github.io'), 'user.github.io');
    assert.equal(keyLabelOf('www.example.co.uk', psl), 'example');
    assert.equal(keyLabelOf('example.*', psl), 'example');
    const keys = hostnameLookupKeys('www.google.co.uk', psl);
    assert.ok(keys.includes('google.co.uk'));
    assert.ok(keys.includes('google.*'));
    assert.ok(keys.includes('www.google.*'));
});

test('every scriptlet name has an implementation', () => {
    for (const name of SCRIPTLETS.keys()) {
        assert.ok(REGISTRY[name], `missing implementation for ${name}`);
        assert.equal(typeof SYMBOLS[REGISTRY[name]], 'function', name);
    }
    assert.equal(resolveScriptletName('nostif'), 'prevent-setTimeout');
    assert.equal(resolveScriptletName('trusted-rpfr.js'), 'trusted-replace-fetch-response');
});

test('JSONPath legacy syntax: removal', () => {
    const obj = { a: { contents: [{ adSlotRenderer: {} }, { video: 1 }, { adSlotRenderer: {} }] } };
    const jp = JSONPath.create('..contents.*[?.adSlotRenderer]');
    assert.ok(jp.valid);
    assert.ok(jp.apply(obj));
    assert.deepEqual(obj.a.contents, [{ video: 1 }]);
});

test('JSONPath legacy syntax: YouTube inbound edits', () => {
    const body = { attestationRequest: {}, context: { client: { clientName: 'WEB', userAgent: 'Mozilla/5.0 (X; channel)' } }, playbackContext: { contentPlaybackContext: { referer: 'https://www.youtube.com/watch?v=x' } } };
    const jp1 = JSONPath.create('[?.attestationRequest][?.context.client.userAgent*="channel"].context.client[?.clientName=="WEB"]+={"clientScreen":"CHANNEL"}');
    assert.ok(jp1.valid);
    assert.ok(jp1.apply(body));
    assert.equal(body.context.client.clientScreen, 'CHANNEL');
    const jp2 = JSONPath.create('[?.attestationRequest][?.context.client.userAgent=/channel|oaeb|eafg|yaf4/].playbackContext.contentPlaybackContext.referer=repl({"regex":"(?:#reloadxhr)?$","replacement":"#reloadxhr"})');
    assert.ok(jp2.valid);
    jp2.apply(body);
    jp2.apply(body);
    assert.equal(body.playbackContext.contentPlaybackContext.referer, 'https://www.youtube.com/watch?v=x#reloadxhr');
    const noMatch = { context: { client: { clientName: 'WEB' } } };
    assert.equal(jp1.apply(noMatch), undefined);
});

test('JSONPath legacy syntax: assignment and negation', () => {
    const o = { features: [{ slug: 'adblock-detection', enabled: true }, { slug: 'x', enabled: true }] };
    JSONPath.create('.features.*[?.slug=="adblock-detection"].enabled=false').apply(o);
    assert.equal(o.features[0].enabled, false);
    assert.equal(o.features[1].enabled, true);
    const p = { a: 1, b: { c: 2 } };
    JSONPath.create('..c=5').apply(p);
    assert.equal(p.b.c, 5);
    const q = [{ id: 1 }, { id: 2, ad: true }];
    JSONPath.create('.*[?!.ad]').apply(q);
    assert.deepEqual(q, [{ id: 2, ad: true }]);
});

test('JSONPath v2 syntax', () => {
    const o = { store: { book: [{ price: 5 }, { price: 15 }], bicycle: {} } };
    JSONPath.create('v2:$..book[?@.price>10]').apply(o);
    assert.deepEqual(o.store.book, [{ price: 5 }]);
    const f = { adv_x: 1, adv_y: 2, keep: 3 };
    JSONPath.create('v2:$./^adv_/').apply(f);
    assert.deepEqual(f, { keep: 3 });
    const g = { store: { bicycle: 1, x: [{ price: 1 }] } };
    assert.ok(JSONPath.create('v2:$.store.bicycle{0};$..x').apply(g) === undefined);
});

test('url patterns', () => {
    const re = patternToRegExp('||ads.example.com^');
    assert.ok(re.test('https://ads.example.com/x'));
    assert.ok(re.test('https://sub.ads.example.com/'));
    assert.ok(re.test('https://ads.example.com.evil.net/') === false);
    assert.ok(hostnameMatchesDomain('www.google.co.uk', 'google.*'));
    assert.ok(hostnameMatchesDomain('google.evil.biz.com', 'google.*') === false);
});
