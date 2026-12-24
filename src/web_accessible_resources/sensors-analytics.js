(function() {
    'use strict';
    const noopfn = function() {};
    const sensors = new Proxy({}, {
        get(target, prop) {
            if (prop === 'para') { return {}; }
            if (prop === 'readyState') { return { state: 3, setState: noopfn }; }
            return noopfn;
        },
    });
    window.sensorsDataAnalytic201505 = sensors;
    window.sensors = window.sensors || sensors;
})();
