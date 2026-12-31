// The background page for Firefox, which can't do several of the things background.js relies on.
// The build fills in STATION, the station's address.
import { check, stopWatch } from '../src/watch.js';
import './firefox-fetch.js';

const page = chrome.runtime.getURL('index.html');
const home = chrome.runtime.getURL('');
const { host, hostname, origin } = new URL(STATION);
const urls = [`*://${hostname}/*`];
const ours = (url) => new URL(url).host === host; // Firefox leaves the port out of the filter above

// Catches a link to the station before it's requested, and opens our page there with the call sign from the link.
chrome.webRequest.onBeforeRequest.addListener(({ url, tabId }) => {
  if (!ours(url)) return {};
  if (tabId >= 0) chrome.tabs.update(tabId, { url: page + new URL(url).hash });
  return { cancel: true };
}, { urls, types: ['main_frame'] }, ['blocking']);

// Firefox puts this install's permanent ID in Origin, and the station could use it to link everything one browser sends.
// So it never leaves. server.js takes X-ColdFreq in its place, which a website can't send.
chrome.webRequest.onBeforeSendHeaders.addListener(({ url, originUrl, requestHeaders }) => {
  if (!ours(url) || !originUrl?.startsWith(home)) return {};
  return { requestHeaders: [...requestHeaders.filter(({ name }) => name.toLowerCase() !== 'origin'), { name: 'X-ColdFreq', value: '1' }] };
}, { urls }, ['blocking', 'requestHeaders']);

// firefox-start.js asks this before the page contacts the station. An answer means the listeners above are running.
const allowed = () => chrome.permissions.contains({ origins: urls });
chrome.runtime.onMessage.addListener(allowed);

// Go back to the page if it's open, since call signs only work in one tab at a time.
async function openPage() {
  const open = (await chrome.tabs.query({ url: `${home}*` })).find(({ url }) => url?.split('#')[0] === page);
  if (!open) return chrome.tabs.create({ url: page });
  await chrome.tabs.update(open.id, { active: true });
  await chrome.windows.update(open.windowId, { focused: true });
}
chrome.action.onClicked.addListener(openPage);

// Alerts while the page is closed, see src/watch.js. Firefox keeps this page running until the check is done.
const show = (title, { body, tag }) => chrome.notifications.create(tag, { type: 'basic', title, message: body });
chrome.alarms.onAlarm.addListener(async () => { await (await allowed() ? check(origin, show) : stopWatch()); });
chrome.notifications.onClicked.addListener(async (id) => {
  await chrome.notifications.clear(id);
  await openPage();
});
