// Strict-blocking warning page.
const url = decodeURIComponent(location.hash.slice(1));
document.getElementById('url').textContent = url;

document.getElementById('back').addEventListener('click', () => {
    if (history.length > 2) {
        history.go(-2);
    } else {
        window.close();
        location.replace('about:blank');
    }
});

document.getElementById('proceed').addEventListener('click', async () => {
    const ok = await chrome.runtime.sendMessage({ type: 'blocked:proceed', url });
    if (ok && /^https?:\/\//.test(url)) {
        location.replace(url);
    }
});

// If a urlskip filter knows where this tracking link leads, offer to go
// there directly (as uBO does).
chrome.runtime.sendMessage({ type: 'blocked:urlskip', url }).then(target => {
    if (typeof target !== 'string' || /^https?:\/\//.test(target) === false) { return; }
    const b = document.getElementById('skip');
    b.title = target;
    b.textContent = `Go to ${new URL(target).hostname}`;
    b.classList.remove('hidden');
    b.addEventListener('click', () => location.replace(target));
}).catch(() => {});
