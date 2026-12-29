const page = chrome.runtime.getURL('index.html');
const station = chrome.runtime.getManifest().host_permissions;

// Our page in this tab, keeping the call sign from an invite link.
function takeOver(tabId, hash) {
  const url = new URL(page);
  url.hash = hash;
  chrome.tabs.update(tabId, { url: url.href });
}

// Go back to the page if it's open, since call signs only work in one tab at a time.
async function openPage() {
  const open = (await chrome.runtime.getContexts({ contextTypes: ['TAB'] })).find(({ documentUrl }) => documentUrl?.split('#')[0] === page);
  if (!open) return chrome.tabs.create({ url: page });
  await chrome.tabs.update(open.tabId, { active: true });
  await chrome.windows.update(open.windowId, { focused: true });
}
chrome.action.onClicked.addListener(openPage);

// Alerts while the page is closed, see src/watch.js.
importScripts('watch.js');
chrome.alarms.onAlarm.addListener(() => watch.check(new URL(station[0]).origin));
addEventListener('notificationclick', (event) => {
  event.notification.close();
  event.waitUntil(openPage());
});

// rules.json stops the station's page before it's requested, so the station can't redirect anyone elsewhere.
// This also runs when the station is down. Chrome only tells us the address of tabs on the station.
const ours = (url) => station.some((pattern) => url?.startsWith(pattern.slice(0, -1)));
// Chrome's own "blocked" page is titled with the address. The website isn't.
const blocked = ({ url, title }) => ours(url) && title === new URL(url).hostname;
chrome.tabs.onUpdated.addListener((tabId, { status }, tab) => {
  if ((status === 'loading' && ours(tab.url)) || (status === 'complete' && blocked(tab))) takeOver(tabId, new URL(tab.url).hash);
});

// A tab can be stopped before this file has started, just after installing or opening the browser.
// A tab already using the website is left alone, since a message may be half written there.
chrome.tabs.query({ url: station }).then((tabs) => {
  for (const tab of tabs) if (blocked(tab)) takeOver(tab.id, new URL(tab.url).hash);
});

// Backup from takeover.js, for a page that loaded before the rule was ready.
chrome.runtime.onMessage.addListener((hash, { tab }) => takeOver(tab.id, String(hash)));
