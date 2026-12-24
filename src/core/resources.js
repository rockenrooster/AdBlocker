// Redirect resources ("neutered" surrogates), keyed by every name/alias used
// in filter lists. Values are file names under /web_accessible_resources/.

const RESOURCES = [
    // file, aliases...
    ['1x1.gif', '1x1-transparent.gif'],
    ['2x2.png', '2x2-transparent.png'],
    ['3x2.png', '3x2-transparent.png'],
    ['32x32.png', '32x32-transparent.png'],
    ['noop.css'],
    ['noop.html', 'noopframe'],
    ['noop.js', 'noopjs', 'abp-resource:blank-js'],
    ['noop.json', 'noopjson'],
    ['noop.txt', 'nooptext', 'empty', 'noop-empty.txt'],
    ['noop-0.1s.mp3', 'noopmp3-0.1s', 'abp-resource:blank-mp3'],
    ['noop-0.5s.mp3'],
    ['noop-1s.mp4', 'noopmp4-1s', 'abp-resource:blank-mp4'],
    ['noop-vast2.xml', 'noopvast-2.0'],
    ['noop-vast3.xml', 'noopvast-3.0'],
    ['noop-vast4.xml', 'noopvast-4.0'],
    ['noop-vmap1.xml', 'noopvmap-1.0', 'noop-vmap1.0.xml'],
    ['click2load.html'],
    ['amazon_ads.js', 'amazon-adsystem.com/aax2/amzn_ads.js'],
    ['amazon_apstag.js'],
    ['ampproject_v0.js', 'ampproject.org/v0.js'],
    ['chartbeat.js', 'static.chartbeat.com/chartbeat.js'],
    ['doubleclick_instream_ad_status.js', 'doubleclick.net/instream/ad_status.js'],
    ['fingerprint2.js'],
    ['fingerprint3.js'],
    ['google-analytics_analytics.js', 'google-analytics.com/analytics.js', 'googletagmanager_gtag.js', 'googletagmanager.com/gtag/js'],
    ['google-analytics_cx_api.js', 'google-analytics.com/cx/api.js'],
    ['google-analytics_ga.js', 'google-analytics.com/ga.js'],
    ['google-analytics_inpage_linkid.js', 'google-analytics.com/inpage_linkid.js'],
    ['google-ima.js', 'google-ima3'],
    ['googlesyndication_adsbygoogle.js', 'googlesyndication.com/adsbygoogle.js', 'googlesyndication-adsbygoogle'],
    ['googletagmanager_gtm.js', 'googletagmanager.com/gtm.js'],
    ['googletagservices_gpt.js', 'googletagservices.com/gpt.js', 'googletagservices-gpt'],
    ['hd-main.js'],
    ['nobab.js', 'bab-defuser.js', 'prevent-bab'],
    ['nobab2.js'],
    ['noeval.js'],
    ['noeval-silent.js', 'silent-noeval.js'],
    ['nofab.js', 'fuckadblock.js-3.2.0', 'prevent-fab-3.2.0'],
    ['outbrain-widget.js', 'widgets.outbrain.com/outbrain.js'],
    ['popads.js', 'popads.net.js', 'prevent-popads-net'],
    ['popads-dummy.js'],
    ['prebid-ads.js'],
    ['scorecardresearch_beacon.js', 'scorecardresearch.com/beacon.js'],
    ['sensors-analytics.js'],
    ['adthrive_abd.js'],
    ['nitropay_ads.js'],
];

export const RESOURCE_DIR = '/web_accessible_resources';

export const REDIRECT_RESOURCES = new Map();
for (const [file, ...aliases] of RESOURCES) {
    REDIRECT_RESOURCES.set(file, file);
    const base = file.replace(/\.[a-z0-9]+$/, '');
    if (base !== file && REDIRECT_RESOURCES.has(base) === false) {
        REDIRECT_RESOURCES.set(base, file);
    }
    for (const alias of aliases) {
        REDIRECT_RESOURCES.set(alias, file);
    }
}

export function resolveRedirectResource(name) {
    if (typeof name !== 'string') { return null; }
    return REDIRECT_RESOURCES.get(name) || REDIRECT_RESOURCES.get(name.replace(/\.js$/, '')) || null;
}

export const RESOURCE_FILES = RESOURCES.map(r => r[0]);
