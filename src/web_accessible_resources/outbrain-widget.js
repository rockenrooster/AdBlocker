// Derived from uBlock Origin (https://github.com/gorhill/uBlock),
// Copyright (C) 2014-present Raymond Hill; modified for AdBlocker, 2026.
// SPDX-License-Identifier: GPL-3.0-or-later
(function() {
    'use strict';
    const noopfn = function() {};
    const obr = {};
    const methods = [
        'callClick', 'callLoadMore', 'callRecs', 'callUserZapping', 'callWhatIs',
        'cancelRecommendation', 'cancelRecs', 'closeCard', 'closeModal', 'closeTbx',
        'errorInjectionHandler', 'getCountOfRecs', 'getStat', 'imageError',
        'manualVideoClicked', 'onOdbReturn', 'onVideoClick', 'pagerLoad', 'recClicked',
        'refreshSpecificWidget', 'renderSpaWidgets', 'refreshWidget', 'reloadWidget',
        'researchWidget', 'returnedError', 'returnedHtmlData', 'returnedIrdData',
        'returnedJsonData', 'scrollLoad', 'showDescription', 'showRecInIframe',
        'userZappingMessage', 'zappingFormAction',
    ];
    obr.extern = {
        video: {
            getVideoRecs: noopfn,
            videoClicked: noopfn,
        },
    };
    for (const name of methods) { obr.extern[name] = noopfn; }
    window.OBR = window.OBR || obr;
})();
