// Starts the page in Firefox, where anyone can take away the extension's access to the station.
// Without it Firefox would send this install's permanent ID to the station, so nothing is requested until access is back.
import '/fetch.js';

const origins = chrome.runtime.getManifest().host_permissions;
chrome.permissions.onRemoved.addListener(() => location.reload());

if (await chrome.runtime.sendMessage('ready')) {
  await import('/app.js');
} else {
  const make = (tag, textContent) => Object.assign(document.createElement(tag), { textContent });
  const host = new URL(document.documentElement.dataset.station).host;
  const button = make('button', `Allow ${host}`);
  button.type = 'button';
  button.onclick = async () => { if (await chrome.permissions.request({ origins })) location.reload(); };
  const box = make('section', '');
  box.className = 'panel';
  box.append(make('h1', 'ColdFreq needs one permission'), make('p', `Firefox is blocking this extension from reaching ${host}, so it can't listen or send. Your call sign and messages are still here.`), button);
  document.getElementById('main').replaceChildren(box);
}
