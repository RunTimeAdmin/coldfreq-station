# Browser extension

The extension carries its own copy of the page, so the station only supplies data and can't swap in altered code.

```
npm run build:extension                                    # for http://localhost:5195
STATION=https://station.example npm run build:extension    # for a hosted station (Git Bash or Linux)
npm run build:store                                        # a zip for the Chrome Web Store, for coldfreq.com
```

The first two make `dist/extension`. In Chrome, Edge or Brave, open `chrome://extensions`, turn on Developer mode, choose "Load unpacked" and pick that folder. Firefox isn't supported.

- The toolbar button opens the extension's page. Opening the station's address or an invite link opens it too, without asking the station for a page. To see the website itself on this PC, use `http://127.0.0.1:5195`.
- It can only reach the station it was built for. It asks for one permission, `declarativeNetRequestWithHostAccess`, plus access to the station's address, to stop the station's own page and open its copy. The browser may show a "blocked" page for a moment first.
- The website and the extension keep separate data. To move a call sign with its contacts and messages, save a backup file in one and restore it in the other. Save the file before you install, because the station's address opens the extension from then on. Don't keep using both, because they won't stay in step.
- Removing the extension deletes everything it saved, so save a backup file first.
- The station can still see addresses and times, drop or delay messages, and lie about which broadcasts exist. If it hides a name, someone who keeps trying again gives it a hint. Anyone who watches a full key list can see a dropped call sign come back, which shows its owner just unlocked. It can't read messages or swap someone's key.
- You're trusting whoever publishes the extension, since an update could carry harmful code. It isn't in any store yet, so nothing signs it or updates it.
- The store gives the extension its own ID, so the zip has no key in it. Until that ID is in `EXTENSIONS` in `server.js`, the station refuses to take anything from the store's copy. Put the store's public key in `extension/key.txt` at the same time, so your own builds get the same ID.
- The store refuses a version it has seen before, so raise `version` in `package.json` for each upload.
