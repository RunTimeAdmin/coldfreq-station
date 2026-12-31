# Browser extension

The extension carries its own copy of the page, so the station only supplies data and can't swap in altered code.

For coldfreq.com, install it from the [Chrome Web Store](https://chromewebstore.google.com/detail/coldfreq/afjjdciciammnefpenoomhkgakecphob). To build it yourself, or for another station:

```
npm run build:extension                                    # for http://localhost:5195
STATION=https://station.example npm run build:extension    # for a hosted station (Git Bash or Linux)
npm run build:store                                        # a zip for the Chrome Web Store, for coldfreq.com
npm run build:firefox                                      # Firefox, also for coldfreq.com unless you set STATION
```

The first two make `dist/extension`. In Chrome, Edge or Brave, open `chrome://extensions`, turn on Developer mode, choose "Load unpacked" and pick that folder.

The Firefox one goes in `dist/firefox`, with a zip in `dist`. It isn't in Mozilla's add-on store yet. To try it, open `about:debugging#/runtime/this-firefox`, choose "Load Temporary Add-on" and pick `manifest.json` in that folder. Firefox removes it, and what it saved may go too, when you quit. It needs Firefox 140 or newer on a computer.

- The toolbar button opens the extension's page, or goes back to it if it's already open. Opening the station's address or an invite link opens it too, without asking the station for a page. To see the website itself on this PC, use `http://127.0.0.1:5195`.
- It can only reach the station it was built for. It uses the `declarativeNetRequestWithHostAccess` permission, plus access to the station's address, to stop the station's own page and open its copy. The browser may show a "blocked" page for a moment first. In Firefox it uses `webRequest` and `webRequestBlocking` for this.
- Firefox gives every install a permanent ID and puts it on what the extension sends. The extension takes it off and sends an `X-ColdFreq` header instead, so the station never sees the ID. If you take away its access to the station, it stops and asks for it back, because it can't remove the ID without it.
- It can give alerts with its page closed, if you turn that on. It then checks for broadcasts once a minute while the browser is running. Your private key stays in the browser's memory for that, never on disk, until you press Lock now, turn it off or quit the browser. The `alarms` and `storage` permissions are for this.
- Vanity names work in it, but it leaves out the payment steps, because the store limits what an extension can sell. People get a name on the website, and can claim it in either place.
- The website and the extension keep separate data. To move a call sign with its contacts and messages, save a backup file in one and restore it in the other. Save the file before you install, because the station's address opens the extension from then on. Don't keep using both, because they won't stay in step.
- Removing the extension deletes everything it saved, so save a backup file first.
- The station can still see addresses and times, drop or delay messages, and lie about which broadcasts exist. If it hides a name, someone who keeps trying again gives it a hint. Anyone who watches a full key list can see a dropped call sign come back, which shows its owner just unlocked. It can't read messages or swap someone's key.
- You're trusting whoever publishes the extension, since an update could carry harmful code. Chrome installs updates to the store version by itself. A copy you build yourself changes only when you rebuild it.
- `extension/key.txt` holds the public key the Chrome Web Store gave ColdFreq, so your own builds get the same ID as the store's. The station only takes messages from the IDs in `EXTENSIONS` in `server.js`. If you publish your own, put your key and ID in those two places.
- The stores refuse a version they've seen before, so raise `version` in `package.json` for each upload.
- The Firefox one doesn't run in private windows.

## Check a published copy against this source

The same source gives the same files on Windows and Linux. You need Node 22.13 or newer, with npm. In a copy of the source for that version, run:

```
npm ci --ignore-scripts
npm run build:firefox    # makes dist/firefox
npm run build:store      # makes dist/store, for Chrome
```

Then compare the folder with the unzipped extension. The stores add files of their own: `META-INF` from Mozilla, `_metadata` from Google, plus a `key` and an `update_url` in Chrome's `manifest.json`. Chrome versions up to 0.1.9 were built with Windows line endings, so ignore those when you compare. esbuild joins and shortens the code. The code it starts from is in `src` and `extension`, and the libraries come from npm at the versions in `package-lock.json`.
