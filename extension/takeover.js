// Backup for rules.json, which may not be ready just after the browser starts.
// Runs on the station's own address before any of its code, and opens the extension's copy there instead.
window.stop();
const go = () => chrome.runtime.sendMessage(location.hash);
if (document.prerendering) document.addEventListener('prerenderingchange', go, { once: true });
else go();
