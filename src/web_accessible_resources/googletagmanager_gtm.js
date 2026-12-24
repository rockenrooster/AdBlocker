// Derived from uBlock Origin (https://github.com/gorhill/uBlock),
// Copyright (C) 2014-present Raymond Hill; modified for AdBlocker, 2026.
// SPDX-License-Identifier: GPL-3.0-or-later
(function() {
    'use strict';
    const noopfn = function() {};
    const w = window;
    w.ga = w.ga || noopfn;
    const dl = w.dataLayer;
    if (dl instanceof Object === false) { return; }
    if (dl.hide instanceof Object && typeof dl.hide.end === 'function') {
        dl.hide.end();
        dl.hide.end = noopfn;
    }
    if (typeof dl.push !== 'function') { return; }
    const doCallback = function(item) {
        if (item instanceof Object === false) { return; }
        if (typeof item.eventCallback !== 'function') { return; }
        setTimeout(item.eventCallback, 1);
        item.eventCallback = noopfn;
    };
    dl.push = new Proxy(dl.push, {
        apply: function(target, thisArg, args) {
            doCallback(args[0]);
            return Reflect.apply(target, thisArg, args);
        },
    });
    if (Array.isArray(dl)) {
        for (const item of dl.slice()) { doCallback(item); }
    }
})();
