// Scriptlet names, aliases and trust requirements (uBO-compatible).
// The implementations live in /scriptlets/library.js under the canonical name.

const TABLE = [
    // canonical, trusted, ...aliases
    ['abort-current-script', false, 'acs', 'abort-current-inline-script', 'acis'],
    ['abort-on-property-read', false, 'aopr'],
    ['abort-on-property-write', false, 'aopw'],
    ['abort-on-stack-trace', false, 'aost'],
    ['addEventListener-defuser', false, 'aeld', 'prevent-addEventListener'],
    ['adjust-setInterval', false, 'nano-setInterval-booster', 'nano-sib'],
    ['adjust-setTimeout', false, 'nano-setTimeout-booster', 'nano-stb'],
    ['alert-buster', false],
    ['call-nothrow', false],
    ['close-window', false, 'window-close-if'],
    ['disable-newtab-links', false],
    ['edit-inbound-object', false],
    ['edit-outbound-object', false],
    ['edit-this-object', false],
    ['edit-element-object', false],
    ['edit-object-on-setter', false],
    ['evaldata-prune', false],
    ['href-sanitizer', false],
    ['json-edit', false],
    ['json-edit-fetch-request', false],
    ['json-edit-fetch-response', false],
    ['json-edit-xhr-request', false],
    ['json-edit-xhr-response', false],
    ['jsonl-edit-fetch-response', false],
    ['jsonl-edit-xhr-response', false],
    ['json-prune', false],
    ['json-prune-fetch-response', false],
    ['json-prune-xhr-response', false],
    ['m3u-prune', false],
    ['mpegdash-prune', false],
    ['noeval', false],
    ['noeval-silent', false, 'silent-noeval'],
    ['noeval-if', false, 'prevent-eval-if'],
    ['nowebrtc', false],
    ['overlay-buster', false],
    ['prevent-canvas', false],
    ['prevent-clipboard-write', false],
    ['prevent-dialog', false],
    ['prevent-fetch', false, 'no-fetch-if'],
    ['prevent-innerHTML', false],
    ['prevent-navigation', false],
    ['prevent-refresh', false, 'refresh-defuser'],
    ['prevent-requestAnimationFrame', false, 'no-requestAnimationFrame-if', 'norafif'],
    ['prevent-setInterval', false, 'no-setInterval-if', 'nosiif', 'setInterval-defuser'],
    ['prevent-setTimeout', false, 'no-setTimeout-if', 'nostif', 'setTimeout-defuser'],
    ['prevent-window-open', false, 'nowoif', 'no-window-open-if', 'window.open-defuser'],
    ['prevent-xhr', false, 'no-xhr-if'],
    ['proxy-apply-config', false],
    ['remove-attr', false, 'ra'],
    ['remove-class', false, 'rc'],
    ['remove-cookie', false, 'cookie-remover'],
    ['remove-node-text', false, 'rmnt'],
    ['set-attr', false],
    ['set-constant', false, 'set'],
    ['set-cookie', false],
    ['set-cookie-reload', false],
    ['set-local-storage-item', false],
    ['set-session-storage-item', false],
    ['spoof-css', false],
    ['webrtc-if', false],
    ['window.name-defuser', false],
    ['xml-prune', false],
    // Defuser resources which can be injected as scriptlets
    ['nobab', false, 'bab-defuser'],
    ['nobab2', false],
    ['nofab', false, 'fuckadblock.js-3.2.0'],
    ['popads-dummy', false],
    ['popads', false, 'popads.net'],
    ['fingerprint2', false],
    ['fingerprint3', false],
    ['ampproject_v0', false, 'ampproject.org/v0'],
    ['prebid-ads', false],
    ['golem.de', false],
    ['google-ima', false, 'google-ima3'],
    // Trusted
    ['trusted-click-element', true],
    ['trusted-create-html', true, 'trusted-create-HTML'],
    ['trusted-edit-inbound-object', true],
    ['trusted-edit-outbound-object', true],
    ['trusted-edit-this-object', true],
    ['trusted-edit-element-object', true],
    ['trusted-edit-object-on-setter', true],
    ['trusted-json-edit', true],
    ['trusted-json-edit-fetch-request', true],
    ['trusted-json-edit-fetch-response', true],
    ['trusted-json-edit-xhr-request', true],
    ['trusted-json-edit-xhr-response', true],
    ['trusted-jsonl-edit-fetch-response', true],
    ['trusted-jsonl-edit-xhr-response', true],
    ['trusted-override-element-method', true],
    ['trusted-prevent-dom-bypass', true],
    ['trusted-prevent-fetch', true],
    ['trusted-prevent-xhr', true],
    ['trusted-prune-inbound-object', true],
    ['trusted-prune-outbound-object', true],
    ['trusted-replace-argument', true],
    ['trusted-replace-fetch-response', true, 'trusted-rpfr'],
    ['trusted-replace-node-text', true, 'trusted-rpnt', 'replace-node-text', 'rpnt'],
    ['trusted-replace-outbound-text', true, 'trusted-rpot'],
    ['trusted-replace-xhr-response', true],
    ['trusted-set-attr', true],
    ['trusted-set-constant', true, 'trusted-set'],
    ['trusted-set-cookie', true],
    ['trusted-set-cookie-reload', true],
    ['trusted-set-local-storage-item', true],
    ['trusted-set-session-storage-item', true],
    ['trusted-suppress-native-method', true],
];

export const SCRIPTLETS = new Map();     // canonical -> { trusted }
export const SCRIPTLET_ALIASES = new Map(); // any name -> canonical

for (const [canonical, trusted, ...aliases] of TABLE) {
    SCRIPTLETS.set(canonical, { trusted });
    SCRIPTLET_ALIASES.set(canonical, canonical);
    for (const a of aliases) { SCRIPTLET_ALIASES.set(a, canonical); }
}

// AdGuard names which differ from uBO's.
const ADGUARD_NAMES = new Map([
    ['abort-current-inline-script', 'abort-current-script'],
    ['prevent-setTimeout', 'prevent-setTimeout'],
    ['prevent-setInterval', 'prevent-setInterval'],
    ['prevent-addEventListener', 'addEventListener-defuser'],
    ['prevent-window-open', 'prevent-window-open'],
    ['prevent-eval-if', 'noeval-if'],
    ['adjust-setTimeout', 'adjust-setTimeout'],
    ['adjust-setInterval', 'adjust-setInterval'],
    ['set-local-storage-item', 'set-local-storage-item'],
    ['set-session-storage-item', 'set-session-storage-item'],
    ['log-addEventListener', ''],
]);

export function resolveScriptletName(name, adguard = false) {
    if (typeof name !== 'string') { return ''; }
    let n = name.trim();
    if (n.endsWith('.js')) { n = n.slice(0, -3); }
    if (adguard) {
        if (n.startsWith('ubo-')) { n = n.slice(4); }
        else if (ADGUARD_NAMES.has(n)) { n = ADGUARD_NAMES.get(n); }
    }
    return SCRIPTLET_ALIASES.get(n) || '';
}
