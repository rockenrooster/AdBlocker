// Derived from uBlock Origin (https://github.com/gorhill/uBlock),
// Copyright (C) 2014-present Raymond Hill; modified for AdBlocker, 2026.
// SPDX-License-Identifier: GPL-3.0-or-later
(function() {
    'use strict';
    // Google Analytics (analytics.js) + gtag.js surrogate: no tracking, but
    // the callbacks sites wait for are invoked.
    const noopfn = function() {};
    const runCallback = function(cb) {
        if (typeof cb === 'function') {
            setTimeout(() => { try { cb(); } catch { } }, 1);
        }
    };
    const Tracker = function() {};
    Tracker.prototype.get = noopfn;
    Tracker.prototype.set = noopfn;
    Tracker.prototype.send = noopfn;
    const w = window;
    const gaName = w.GoogleAnalyticsObject || 'ga';
    const gaQueue = w[gaName];
    const ga = function() {
        const len = arguments.length;
        if (len === 0) { return; }
        const args = Array.from(arguments);
        let fn;
        let a = args[len - 1];
        if (a instanceof Object && a.hitCallback instanceof Function) {
            fn = a.hitCallback;
        } else if (a instanceof Function) {
            fn = () => { a(ga.create()); };
        } else {
            const pos = args.indexOf('hitCallback');
            if (pos !== -1 && args[pos + 1] instanceof Function) {
                fn = args[pos + 1];
            }
        }
        runCallback(fn);
    };
    ga.create = function() { return new Tracker(); };
    ga.getByName = function() { return new Tracker(); };
    ga.getAll = function() { return [new Tracker()]; };
    ga.remove = noopfn;
    ga.loaded = true;
    w[gaName] = ga;
    if (gaQueue instanceof Function && Array.isArray(gaQueue.q)) {
        const q = gaQueue.q.slice();
        gaQueue.q.length = 0;
        for (const entry of q) { ga(...entry); }
    }
    // gtag
    const dl = w.dataLayer;
    if (dl instanceof Object) {
        if (dl.hide instanceof Object && typeof dl.hide.end === 'function') {
            dl.hide.end();
            dl.hide.end = noopfn;
        }
        if (typeof dl.push === 'function') {
            const doCallback = function(item) {
                if (item instanceof Object === false) { return; }
                if (typeof item.eventCallback === 'function') {
                    runCallback(item.eventCallback);
                    item.eventCallback = noopfn;
                }
                if (item[2] instanceof Object && typeof item[2].event_callback === 'function') {
                    runCallback(item[2].event_callback);
                    item[2].event_callback = noopfn;
                }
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
        }
    }
    if (typeof w.gtag !== 'function') {
        w.gtag = function() {
            const args = Array.from(arguments);
            const last = args[args.length - 1];
            if (last instanceof Object && typeof last.event_callback === 'function') {
                runCallback(last.event_callback);
            }
        };
    }
})();
