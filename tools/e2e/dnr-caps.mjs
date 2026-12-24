// Probe which DNR rule conditions this Chrome accepts.
//   node tools/e2e/dnr-caps.mjs [dist folder]
import { launch } from './chrome.mjs';
const DIST = process.argv[2] || new URL('../../dist', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');
const browser = await launch({ headless: true, pipe: true, enableExtensions: [DIST] });
try {
    const sw = await browser.waitForTarget(t => t.type() === 'service_worker' && t.url().endsWith('background/sw.js'));
    const w = await sw.worker();
    console.log('chrome', await browser.version());
    const tests = {
        topDomains: { topDomains: ['example.com'], resourceTypes: ['script'] },
        excludedTopDomains: { excludedTopDomains: ['example.com'], resourceTypes: ['script'] },
        responseHeaders: { urlFilter: '||example.org^', responseHeaders: [{ header: 'via', values: ['1.1 google'] }] },
        responseHeadersPresence: { urlFilter: '||example.org^', responseHeaders: [{ header: 'set-cookie' }] },
        responseHeadersGlob: { urlFilter: '||example.org^', responseHeaders: [{ header: 'via', values: ['*google*'] }] },
        excludedResponseHeaders: { urlFilter: '||example.org^', excludedResponseHeaders: [{ header: 'via', values: ['1.1 google'] }] },
        requestDomainsIP: { requestDomains: ['93.184.215.14'] },
    };
    let id = 9000;
    for (const [name, condition] of Object.entries(tests)) {
        const r = await w.evaluate(async (id, condition) => {
            try {
                await chrome.declarativeNetRequest.updateSessionRules({ addRules: [{ id, priority: 1, action: { type: 'block' }, condition }] });
                await chrome.declarativeNetRequest.updateSessionRules({ removeRuleIds: [id] });
                return 'ok';
            } catch (e) { return 'ERR ' + e.message; }
        }, id++, condition);
        console.log(name.padEnd(26), r);
    }
    const consts = await w.evaluate(() => ({
        dyn: chrome.declarativeNetRequest.MAX_NUMBER_OF_DYNAMIC_RULES,
        unsafeDyn: chrome.declarativeNetRequest.MAX_NUMBER_OF_UNSAFE_DYNAMIC_RULES,
        session: chrome.declarativeNetRequest.MAX_NUMBER_OF_SESSION_RULES,
        unsafeSession: chrome.declarativeNetRequest.MAX_NUMBER_OF_UNSAFE_SESSION_RULES,
        disabledStatic: chrome.declarativeNetRequest.MAX_NUMBER_OF_DISABLED_STATIC_RULES,
        regex: chrome.declarativeNetRequest.MAX_NUMBER_OF_REGEX_RULES,
        userScripts: typeof chrome.userScripts,
    }));
    console.log(JSON.stringify(consts));
} finally {
    await browser.close();
}
