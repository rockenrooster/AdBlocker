(function() {
    'use strict';
    const noopfn = function() {};
    window.nitroAds = window.nitroAds || {};
    Object.assign(window.nitroAds, {
        createAd: function() { return Promise.resolve(null); },
        addUserToken: noopfn,
        queue: [],
        loaded: true,
    });
})();
