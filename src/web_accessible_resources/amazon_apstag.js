// Derived from uBlock Origin (https://github.com/gorhill/uBlock),
// Copyright (C) 2014-present Raymond Hill; modified for AdBlocker, 2026.
// SPDX-License-Identifier: GPL-3.0-or-later
(function() {
    'use strict';
    const w = window;
    const noopfn = function() {};
    const queue = w.apstag && w.apstag._Q || [];
    const apstag = {
        _getSlotIdToNameMapping: noopfn,
        _Q: [],
        debug: noopfn,
        deleteId: noopfn,
        disableDebug: noopfn,
        enableDebug: noopfn,
        fetchBids: function(a, b) {
            if (typeof b === 'function') {
                b([]);
            }
        },
        init: noopfn,
        punt: noopfn,
        renderImp: noopfn,
        renewId: noopfn,
        rpa: noopfn,
        setDisplayBids: noopfn,
        targetingKeys: function() { return []; },
        thirdPartyData: {},
        updateId: noopfn,
        upa: noopfn,
    };
    w.apstag = apstag;
    for (const cmd of queue) {
        if (Array.isArray(cmd) && cmd[0] === 'f' && typeof cmd[1] === 'object') {
            apstag.fetchBids(cmd[1][0], cmd[1][1]);
        }
    }
})();
