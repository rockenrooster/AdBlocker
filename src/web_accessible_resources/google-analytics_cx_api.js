// Derived from uBlock Origin (https://github.com/gorhill/uBlock),
// Copyright (C) 2014-present Raymond Hill; modified for AdBlocker, 2026.
// SPDX-License-Identifier: GPL-3.0-or-later
(function() {
    'use strict';
    const noopfn = function() {};
    window.cxApi = {
        chooseVariation: function() {
            return 0;
        },
        getChosenVariation: noopfn,
        setAllowHash: noopfn,
        setChosenVariation: noopfn,
        setCookiePath: noopfn,
        setDomainName: noopfn,
    };
})();
