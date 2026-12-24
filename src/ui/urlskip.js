// urlskip: navigation to a tracking/redirection URL lands here (DNR
// redirect, the original URL in the hash); go straight to the destination.
const original = location.hash.slice(1);

async function go() {
    let r = null;
    try {
        r = await chrome.runtime.sendMessage({ type: 'urlskip:resolve', url: original });
    } catch {
    }
    const target = r && r.target ? r.target : original;
    document.getElementById('target').textContent = target;
    if (/^https?:\/\//i.test(target)) { location.replace(target); }
}

go();
