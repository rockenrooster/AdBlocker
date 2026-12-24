// Derived from uBlock Origin (https://github.com/gorhill/uBlock),
// Copyright (C) 2014-present Raymond Hill; modified for AdBlocker, 2026.
// SPDX-License-Identifier: GPL-3.0-or-later
(function() {
    'use strict';
    const init = function() {
        window.adsbygoogle = {
            loaded: true,
            push: function() {
            },
        };
        const phs = document.querySelectorAll('.adsbygoogle');
        const css = 'height:1px!important;max-height:1px!important;max-width:1px!important;width:1px!important;';
        for (let i = 0; i < phs.length; i++) {
            const id = `aswift_${i}`;
            if (document.getElementById(id) !== null) { continue; }
            const fr = document.createElement('iframe');
            fr.id = id;
            fr.style.cssText = css;
            const cfr = document.createElement('iframe');
            cfr.id = `google_ads_frame${i}`;
            fr.appendChild(cfr);
            phs[i].appendChild(fr);
            phs[i].setAttribute('data-adsbygoogle-status', 'done');
            phs[i].setAttribute('data-ad-status', 'unfilled');
        }
    };
    init();
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init, { once: true });
    }
})();
