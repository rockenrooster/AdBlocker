// Derived from uBlock Origin (https://github.com/gorhill/uBlock),
// Copyright (C) 2014-present Raymond Hill; modified for AdBlocker, 2026.
// SPDX-License-Identifier: GPL-3.0-or-later
(function() {
    'use strict';
    // Google Publisher Tag surrogate: the API exists, no ad is ever served.
    const noopfn = function() {};
    const noopthisfn = function() { return this; };
    const noopnullfn = function() { return null; };
    const nooparrayfn = function() { return []; };
    const noopstrfn = function() { return ''; };
    const companionAdsService = {
        addEventListener: noopthisfn,
        enableSyncLoading: noopfn,
        setRefreshUnfilledSlots: noopfn,
    };
    const contentService = {
        addEventListener: noopthisfn,
        setContent: noopfn,
    };
    const PassbackSlot = function() {};
    PassbackSlot.prototype = {
        display: noopfn,
        get: noopnullfn,
        set: noopthisfn,
        setClickUrl: noopthisfn,
        setTagForChildDirectedTreatment: noopthisfn,
        setTargeting: noopthisfn,
        updateTargetingFromMap: noopthisfn,
    };
    const listeners = new Map();
    const pubAdsService = {
        addEventListener: function(type, fn) {
            if (typeof fn === 'function') {
                let l = listeners.get(type);
                if (l === undefined) { listeners.set(type, l = []); }
                l.push(fn);
            }
            return this;
        },
        removeEventListener: function() { return true; },
        clear: noopfn,
        clearCategoryExclusions: noopthisfn,
        clearTagForChildDirectedTreatment: noopthisfn,
        clearTargeting: noopthisfn,
        collapseEmptyDivs: noopfn,
        defineOutOfPagePassback: function() { return new PassbackSlot(); },
        definePassback: function() { return new PassbackSlot(); },
        disableInitialLoad: noopfn,
        display: noopfn,
        enableAsyncRendering: noopfn,
        enableLazyLoad: noopfn,
        enableSingleRequest: noopfn,
        enableSyncRendering: noopfn,
        enableVideoAds: noopfn,
        get: noopnullfn,
        getAttributeKeys: nooparrayfn,
        getConfig: noopnullfn,
        getTargeting: nooparrayfn,
        getTargetingKeys: nooparrayfn,
        getSlots: nooparrayfn,
        isInitialLoadDisabled: function() { return false; },
        refresh: noopfn,
        set: noopthisfn,
        setCategoryExclusion: noopthisfn,
        setCentering: noopfn,
        setConfig: noopthisfn,
        setCookieOptions: noopthisfn,
        setForceSafeFrame: noopthisfn,
        setLocation: noopthisfn,
        setPrivacySettings: noopthisfn,
        setPublisherProvidedId: noopthisfn,
        setRequestNonPersonalizedAds: noopthisfn,
        setSafeFrameConfig: noopthisfn,
        setTagForChildDirectedTreatment: noopthisfn,
        setTargeting: noopthisfn,
        setVideoContent: noopthisfn,
        updateCorrelator: noopfn,
    };
    const SizeMappingBuilder = function() { this._mapping = []; };
    SizeMappingBuilder.prototype = {
        addSize: function() { return this; },
        build: noopnullfn,
    };
    const Slot = function(adUnitPath, sizes, elementId) {
        this._adUnitPath = adUnitPath || '';
        this._elementId = elementId || '';
    };
    Slot.prototype = {
        addService: noopthisfn,
        clearCategoryExclusions: noopthisfn,
        clearTargeting: noopthisfn,
        defineSizeMapping: noopthisfn,
        get: noopnullfn,
        getAdUnitPath: function() { return this._adUnitPath; },
        getAttributeKeys: nooparrayfn,
        getCategoryExclusions: nooparrayfn,
        getConfig: noopnullfn,
        getDomId: function() { return this._elementId; },
        getHtml: noopstrfn,
        getResponseInformation: noopnullfn,
        getSlotElementId: function() { return this._elementId; },
        getSlotId: noopthisfn,
        getTargeting: nooparrayfn,
        getTargetingKeys: nooparrayfn,
        set: noopthisfn,
        setCategoryExclusion: noopthisfn,
        setClickUrl: noopthisfn,
        setCollapseEmptyDiv: noopthisfn,
        setConfig: noopthisfn,
        setForceSafeFrame: noopthisfn,
        setSafeFrameConfig: noopthisfn,
        setTagForChildDirectedTreatment: noopthisfn,
        setTargeting: noopthisfn,
        updateTargetingFromMap: noopthisfn,
    };
    const gpt = window.googletag || {};
    const cmd = gpt.cmd || [];
    gpt.apiReady = true;
    gpt.cmd = [];
    gpt.cmd.push = function(a) {
        try {
            if (typeof a === 'function') { a(); }
        } catch {
        }
        return 1;
    };
    gpt.companionAds = function() { return companionAdsService; };
    gpt.content = function() { return contentService; };
    gpt.defineOutOfPageSlot = function(a, b) { return new Slot(a, [], b); };
    gpt.defineSlot = function(a, b, c) { return new Slot(a, b, c); };
    gpt.destroySlots = function() { return true; };
    gpt.disablePublisherConsole = noopfn;
    gpt.display = noopfn;
    gpt.enableServices = noopfn;
    gpt.enums = { OutOfPageFormat: { BOTTOM_ANCHOR: 3, INTERSTITIAL: 5, REWARDED: 4, TOP_ANCHOR: 2 } };
    gpt.getConfig = noopnullfn;
    gpt.getVersion = noopstrfn;
    gpt.openConsole = noopfn;
    gpt.pubads = function() { return pubAdsService; };
    gpt.pubadsReady = true;
    gpt.setAdIframeTitle = noopfn;
    gpt.setConfig = noopfn;
    gpt.sizeMapping = function() { return new SizeMappingBuilder(); };
    gpt.secureSignalProviders = { push: noopfn, clearAllCache: noopfn };
    window.googletag = gpt;
    while (cmd.length !== 0) {
        gpt.cmd.push(cmd.shift());
    }
})();
