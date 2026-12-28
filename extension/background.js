const page = chrome.runtime.getURL('index.html');
const station = chrome.runtime.getManifest().host_permissions;

// Our page in this tab, keeping the call sign from an invite link.
function takeOver(tabId, hash) {
  const url = new URL(page);
  url.hash = hash;
  chrome.tabs.update(tabId, { url: url.href });
}

chrome.action.onClicked.addListener(() => chrome.tabs.create({ url: page }));

// rules.json stops the station's page before it's requested, so the station can't redirect anyone elsewhere.
// This also runs when the station is down.
chrome.webRequest.onErrorOccurred.addListener(({ tabId, url, documentLifecycle }) => {
  if (tabId >= 0 && documentLifecycle !== 'prerender') takeOver(tabId, new URL(url).hash);
}, { urls: station, types: ['main_frame'] });

// Backup from takeover.js, for a page that loaded before the rule was ready.
chrome.runtime.onMessage.addListener((hash, { tab }) => takeOver(tab.id, String(hash)));
