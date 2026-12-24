// Derived from uBlock Origin (https://github.com/gorhill/uBlock),
// Copyright (C) 2014-present Raymond Hill; modified for AdBlocker, 2026.
// SPDX-License-Identifier: GPL-3.0-or-later
// Defuser resources, usable both as scriptlets (`+js(nobab)`) and as
// redirect resources (web_accessible_resources/*.js are generated from
// these functions). They must be fully self-contained (no helpers).

export function nobab() {
    const signatures = [
        ['blockadblock'],
        ['babasbm'],
        [/getItem\('babn'\)/],
        [
            'getElementById', 'String.fromCharCode',
            'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789',
            'charAt', 'DOMContentLoaded', 'AdBlock', 'addEventListener',
            'doScroll', 'fromCharCode', '<<2|r>>4', 'sessionStorage',
            'clientWidth', 'localStorage', 'Math', 'random',
        ],
    ];
    const check = function(s) {
        for (const tokens of signatures) {
            let match = 0;
            for (const token of tokens) {
                const pos = token instanceof RegExp ? s.search(token) : s.indexOf(token);
                if (pos !== -1) { match += 1; }
            }
            if ((match / tokens.length) >= 0.8) { return true; }
        }
        return false;
    };
    window.eval = new Proxy(window.eval, {
        apply: function(target, thisArg, args) {
            const a = args[0];
            if (typeof a !== 'string' || !check(a)) {
                return Reflect.apply(target, thisArg, args);
            }
            if (document.body) {
                document.body.style.removeProperty('visibility');
            }
            const el = document.getElementById('babasbmsgx');
            if (el) { el.remove(); }
        },
    });
    window.setTimeout = new Proxy(window.setTimeout, {
        apply: function(target, thisArg, args) {
            const a = args[0];
            if (typeof a !== 'string' || /\.bab_elementid.$/.test(a) === false) {
                return Reflect.apply(target, thisArg, args);
            }
        },
    });
}

export function nobab2() {
    const script = document.currentScript;
    if (script === null) { return; }
    const src = script.src;
    if (typeof src !== 'string') { return; }
    const regex = /^https?:\/\/[\w.-]+\/[\w.-]+\/blockadblock(?:\.min)?\.js/i;
    if (regex.test(src) === false) { return; }
    window.blockAdBlock = { on() { return this; }, check() {}, onDetected() { return this; }, onNotDetected(fn) { try { fn(); } catch { } return this; } };
}

export function nofab() {
    const noopfn = function() {};
    const Fab = function() {};
    Fab.prototype.check = noopfn;
    Fab.prototype.clearEvent = noopfn;
    Fab.prototype.emitEvent = noopfn;
    Fab.prototype.on = function(a, b) {
        if (!a) { b(); }
        return this;
    };
    Fab.prototype.onDetected = function() {
        return this;
    };
    Fab.prototype.onNotDetected = function(a) {
        a();
        return this;
    };
    Fab.prototype.setOption = noopfn;
    Fab.prototype.options = { set: noopfn, get: noopfn };
    const fab = new Fab();
    const getSetFab = { get: function() { return Fab; }, set: function() {} };
    const getsetfab = { get: function() { return fab; }, set: function() {} };
    const define = (name, desc, value) => {
        if (Object.hasOwn(window, name)) {
            window[name] = value;
        } else {
            Object.defineProperty(window, name, desc);
        }
    };
    define('FuckAdBlock', getSetFab, Fab);
    define('BlockAdBlock', getSetFab, Fab);
    define('SniffAdBlock', getSetFab, Fab);
    define('fuckAdBlock', getsetfab, fab);
    define('blockAdBlock', getsetfab, fab);
    define('sniffAdBlock', getsetfab, fab);
}

export function popadsDummy() {
    delete window.PopAds;
    delete window.popns;
    Object.defineProperties(window, {
        PopAds: { value: {} },
        popns: { value: {} },
    });
}

export function popads() {
    const magic = String.fromCharCode(Date.now() % 26 + 97) +
        Math.floor(Math.random() * 982451653 + 982451653).toString(36);
    const oe = window.onerror;
    window.onerror = function(msg, src, line, col, error) {
        if (typeof msg === 'string' && msg.indexOf(magic) !== -1) { return true; }
        if (oe instanceof Function) { return oe(msg, src, line, col, error); }
    }.bind();
    const throwMagic = function() { throw magic; };
    delete window.PopAds;
    delete window.popns;
    Object.defineProperties(window, {
        PopAds: { set: throwMagic },
        popns: { set: throwMagic },
    });
}

export function fingerprint2() {
    let browserId = '';
    for (let i = 0; i < 8; i++) {
        browserId += (Math.random() * 0x10000 + 0x1000 | 0).toString(16).slice(-4);
    }
    const fp2 = function() {};
    fp2.get = function(opts, cb) {
        if (!cb) { cb = opts; }
        setTimeout(() => { cb(browserId, []); }, 1);
    };
    fp2.getPromise = function() {
        return Promise.resolve([]);
    };
    fp2.getV18 = fp2.get;
    fp2.x64hash128 = function() { return browserId; };
    fp2.prototype = { get: fp2.get };
    window.Fingerprint2 = fp2;
}

export function fingerprint3() {
    const visitorId = (() => {
        let id = '';
        for (let i = 0; i < 8; i++) {
            id += (Math.random() * 0x10000 + 0x1000 | 0).toString(16).slice(-4);
        }
        return id;
    })();
    const FingerprintJS = class {
        static hashComponents() { return visitorId; }
        static load() {
            return Promise.resolve(new FingerprintJS());
        }
        get() {
            return Promise.resolve({ visitorId, components: {}, confidence: { score: 0.5 }, version: '3.4.2' });
        }
    };
    window.FingerprintJS = FingerprintJS;
}

export function ampprojectV0() {
    const head = document.head;
    if (!head) { return; }
    const style = document.createElement('style');
    style.textContent = 'body { animation: none !important; overflow: unset !important; }';
    head.appendChild(style);
}

export function prebidAds() {
    window.canRunAds = true;
    window.isAdBlockActive = false;
}

export function golemDe() {
    const rael = window.addEventListener;
    window.addEventListener = function(a, b) {
        rael(...arguments);
        let haystack;
        try { haystack = b.toString(); } catch { }
        if (typeof haystack === 'string' &&
            /^\s*function\s*\(\)\s*\{\s*window\.clearTimeout\(r\)\s*\}\s*$/.test(haystack)) {
            b();
        }
    }.bind(window);
}

// Google IMA SDK surrogate: lets video players proceed to content as if
// there was no ad to show.
export function googleIma() {
    if (window.google && window.google.ima && window.google.ima.AdsLoader) { return; }
    const VERSION = '3.517.2';
    const noop = function() {};
    class EventDispatcher {
        constructor() { this._listeners = new Map(); }
        addEventListener(types, cb, capture, scope) {
            for (const type of [].concat(types)) {
                let l = this._listeners.get(type);
                if (l === undefined) { this._listeners.set(type, l = []); }
                l.push({ cb, scope });
            }
        }
        removeEventListener(types, cb) {
            for (const type of [].concat(types)) {
                const l = this._listeners.get(type);
                if (l === undefined) { continue; }
                const i = l.findIndex(e => e.cb === cb);
                if (i !== -1) { l.splice(i, 1); }
            }
        }
        _dispatch(ev) {
            const l = this._listeners.get(ev.type);
            if (l === undefined) { return; }
            for (const { cb, scope } of l.slice()) {
                try {
                    if (typeof cb === 'function') { cb.call(scope || this, ev); }
                    else if (cb && typeof cb.handleEvent === 'function') { cb.handleEvent(ev); }
                } catch (e) {
                    console.error(e);
                }
            }
        }
    }
    const AdEventType = {
        AD_BREAK_FETCH_ERROR: 'adBreakFetchError', AD_BREAK_READY: 'adBreakReady',
        AD_BUFFERING: 'adBuffering', AD_CAN_PLAY: 'adCanPlay', AD_METADATA: 'adMetadata',
        AD_PROGRESS: 'adProgress', ALL_ADS_COMPLETED: 'allAdsCompleted', CLICK: 'click',
        COMPLETE: 'complete', CONTENT_PAUSE_REQUESTED: 'contentPauseRequested',
        CONTENT_RESUME_REQUESTED: 'contentResumeRequested', DURATION_CHANGE: 'durationChange',
        FIRST_QUARTILE: 'firstQuartile', IMPRESSION: 'impression', INTERACTION: 'interaction',
        LINEAR_CHANGED: 'linearChanged', LOADED: 'loaded', LOG: 'log', MIDPOINT: 'midpoint',
        PAUSED: 'pause', RESUMED: 'resume', SKIPPABLE_STATE_CHANGED: 'skippableStateChanged',
        SKIPPED: 'skip', STARTED: 'start', THIRD_QUARTILE: 'thirdQuartile', USER_CLOSE: 'userClose',
        VIDEO_CLICKED: 'videoClicked', VIDEO_ICON_CLICKED: 'videoIconClicked',
        VIEWABLE_IMPRESSION: 'viewable_impression', VOLUME_CHANGED: 'volumeChange',
        VOLUME_MUTED: 'mute',
    };
    class AdEvent {
        constructor(type, ad = null, adData = null) { this.type = type; this._ad = ad; this._adData = adData; }
        getAd() { return this._ad; }
        getAdData() { return this._adData; }
    }
    AdEvent.Type = AdEventType;
    const ErrorCode = {
        ADS_REQUEST_NETWORK_ERROR: 1012, ASSET_FALLBACK_FAILED: 1021, AUTOPLAY_DISALLOWED: 1205,
        FAILED_TO_REQUEST_ADS: 1005, INVALID_ADX_EXTENSION: 1105, INVALID_ARGUMENTS: 1101,
        NONLINEAR_DIMENSIONS_ERROR: 501, OVERLAY_AD_LOADING_FAILED: 502, OVERLAY_AD_PLAYING_FAILED: 500,
        STREAM_INITIALIZATION_FAILED: 1020, UNKNOWN_AD_RESPONSE: 1010, UNKNOWN_ERROR: 900,
        UNSUPPORTED_LOCALE: 1011, VAST_ASSET_NOT_FOUND: 1007, VAST_EMPTY_RESPONSE: 1009,
        VAST_LINEAR_ASSET_MISMATCH: 403, VAST_LOAD_TIMEOUT: 301, VAST_MALFORMED_RESPONSE: 100,
        VAST_MEDIA_LOAD_TIMEOUT: 402, VAST_NONLINEAR_ASSET_MISMATCH: 503, VAST_NO_ADS_AFTER_WRAPPER: 303,
        VAST_SCHEMA_VALIDATION_ERROR: 101, VAST_TOO_MANY_REDIRECTS: 302, VAST_TRAFFICKING_ERROR: 200,
        VAST_UNEXPECTED_DURATION_ERROR: 202, VAST_UNEXPECTED_LINEARITY: 201, VAST_UNSUPPORTED_VERSION: 102,
        VAST_WRAPPER_ERROR: 300, VIDEO_PLAY_ERROR: 400, VPAID_ERROR: 901,
    };
    class AdError {
        constructor(type, code, vast, message) { this._type = type; this._code = code; this._vast = vast; this._message = message; }
        getErrorCode() { return this._code; }
        getInnerError() { return null; }
        getMessage() { return this._message; }
        getType() { return this._type; }
        getVastErrorCode() { return this._vast; }
        toString() { return `AdError ${this._code}: ${this._message}`; }
    }
    AdError.ErrorCode = ErrorCode;
    AdError.Type = { AD_LOAD: 'adLoadError', AD_PLAY: 'adPlayError' };
    class AdErrorEvent {
        constructor(error, ctx) { this.type = AdErrorEvent.Type.AD_ERROR; this._error = error; this._ctx = ctx; }
        getError() { return this._error; }
        getUserRequestContext() { return this._ctx || {}; }
    }
    AdErrorEvent.Type = { AD_ERROR: 'adError' };
    class AdsManager extends EventDispatcher {
        constructor() { super(); this.volume = 1; this._started = false; }
        collapse() {}
        configureAdsManager() {}
        destroy() {}
        discardAdBreak() {}
        expand() {}
        focus() {}
        getAdSkippableState() { return false; }
        getCuePoints() { return [0]; }
        getCurrentAd() { return null; }
        getCurrentAdCuePoints() { return []; }
        getRemainingTime() { return 0; }
        getVolume() { return this.volume; }
        init() {}
        isCustomClickTrackingUsed() { return false; }
        isCustomPlaybackUsed() { return false; }
        pause() {}
        requestNextAdBreak() {}
        resize() {}
        resume() {}
        setVolume(v) { this.volume = v; }
        skip() {}
        start() {
            if (this._started) { return; }
            this._started = true;
            setTimeout(() => {
                this._dispatch(new AdEvent(AdEventType.LOADED));
                this._dispatch(new AdEvent(AdEventType.CONTENT_RESUME_REQUESTED));
                this._dispatch(new AdEvent(AdEventType.ALL_ADS_COMPLETED));
            }, 5);
        }
        stop() {
            this._dispatch(new AdEvent(AdEventType.CONTENT_RESUME_REQUESTED));
        }
        updateAdsRenderingSettings() {}
        clicked() {}
    }
    class AdsManagerLoadedEvent {
        constructor(type, request, ctx) { this.type = type; this._request = request; this._ctx = ctx; }
        getAdsManager() { return new AdsManager(); }
        getUserRequestContext() { return this._ctx || {}; }
    }
    AdsManagerLoadedEvent.Type = { ADS_MANAGER_LOADED: 'adsManagerLoaded' };
    class ImaSdkSettings {
        constructor() {
            this.c = true; this.f = {}; this.i = false; this.l = ''; this.p = ''; this.r = 0;
            this.t = ''; this.v = '';
        }
        getCompanionBackfill() {}
        getDisableCustomPlaybackForIOS10Plus() { return this.i; }
        getFeatureFlags() { return this.f; }
        getLocale() { return this.l; }
        getNumRedirects() { return this.r; }
        getPlayerType() { return this.t; }
        getPlayerVersion() { return this.v; }
        getPpid() { return this.p; }
        isCookiesEnabled() { return this.c; }
        setAutoPlayAdBreaks() {}
        setCompanionBackfill() {}
        setCookiesEnabled(c) { this.c = !!c; }
        setDisableCustomPlaybackForIOS10Plus(i) { this.i = !!i; }
        setFeatureFlags(f) { this.f = f; }
        setLocale(l) { this.l = l; }
        setNumRedirects(r) { this.r = r; }
        setPlayerType(t) { this.t = t; }
        setPlayerVersion(v) { this.v = v; }
        setPpid(p) { this.p = p; }
        setSessionId() {}
        setVpaidAllowed() {}
        setVpaidMode() {}
    }
    ImaSdkSettings.CompanionBackfillMode = { ALWAYS: 'always', ON_MASTER_AD: 'on_master_ad' };
    ImaSdkSettings.VpaidMode = { DISABLED: 0, ENABLED: 1, INSECURE: 2 };
    const settings = new ImaSdkSettings();
    class AdsLoader extends EventDispatcher {
        constructor() { super(); this._settings = settings; }
        contentComplete() {}
        destroy() {}
        getSettings() { return this._settings; }
        getVersion() { return VERSION; }
        requestAds(request, ctx) {
            setTimeout(() => {
                this._dispatch(new AdsManagerLoadedEvent(AdsManagerLoadedEvent.Type.ADS_MANAGER_LOADED, request, ctx));
            }, 0);
        }
    }
    class AdDisplayContainer {
        constructor() {}
        destroy() {}
        initialize() {}
    }
    class AdsRequest {
        constructor() {
            this.adTagUrl = ''; this.adsResponse = null; this.contentDuration = -1;
            this.linearAdSlotWidth = 0; this.linearAdSlotHeight = 0;
            this.nonLinearAdSlotWidth = 0; this.nonLinearAdSlotHeight = 0;
            this.forceNonLinearFullSlot = false; this.vastLoadTimeout = 5000;
        }
        setAdWillAutoPlay() {}
        setAdWillPlayMuted() {}
        setContinuousPlayback() {}
    }
    class AdsRenderingSettings {
        constructor() {
            this.autoAlign = true; this.bitrate = -1; this.enablePreloading = false;
            this.loadVideoTimeout = 8000; this.mimeTypes = null; this.playAdsAfterTime = -1;
            this.restoreCustomPlaybackStateOnAdBreakComplete = false; this.uiElements = null;
            this.useStyledLinearAds = false; this.useStyledNonLinearAds = false;
        }
    }
    class CompanionAdSelectionSettings {}
    CompanionAdSelectionSettings.CreativeType = { ALL: 'All', FLASH: 'Flash', IMAGE: 'Image' };
    CompanionAdSelectionSettings.ResourceType = { ALL: 'All', HTML: 'Html', IFRAME: 'IFrame', STATIC: 'Static' };
    CompanionAdSelectionSettings.SizeCriteria = { IGNORE: 'IgnoreSize', SELECT_EXACT_MATCH: 'SelectExactMatch', SELECT_NEAR_MATCH: 'SelectNearMatch' };
    class AdCuePoints { constructor() {} getCuePoints() { return []; } }
    window.google = window.google || {};
    window.google.ima = {
        AdCuePoints,
        AdDisplayContainer,
        AdError,
        AdErrorEvent,
        AdEvent,
        AdsLoader,
        AdsManager,
        AdsManagerLoadedEvent,
        AdsRenderingSettings,
        AdsRequest,
        CompanionAdSelectionSettings,
        ImaSdkSettings,
        OmidAccessMode: { DOMAIN: 'domain', FULL: 'full', LIMITED: 'limited' },
        OmidVerificationVendor: { COMSCORE: 7, DOUBLEVERIFY: 3, GOOGLE: 9, INTEGRAL_AD_SCIENCE: 4, MOAT: 2, OTHER: 1 },
        UiElements: { AD_ATTRIBUTION: 'adAttribution', COUNTDOWN: 'countdown' },
        UniversalAdIdInfo: class { getAdIdRegistry() { return ''; } getAdIdValue() { return ''; } },
        VERSION,
        ViewMode: { FULLSCREEN: 'fullscreen', NORMAL: 'normal' },
        settings,
        dai: { api: {} },
        noop,
    };
}
