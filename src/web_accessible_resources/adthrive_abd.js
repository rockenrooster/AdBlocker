(function() {
    'use strict';
    window.adthrive = window.adthrive || { cmd: [] };
    window.adthrive.cmd.push = function(fn) {
        try { if (typeof fn === 'function') { fn(); } } catch { }
        return 1;
    };
})();
