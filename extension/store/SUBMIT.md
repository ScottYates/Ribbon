# Publishing Ribbon to the Chrome Web Store (unlisted) — step by step

This gives a one-click **Add to Chrome** button and silent auto-updates. The code stays in this repo; only distribution goes through the store. Unlisted means it is installable only via its link and does not appear in store search.

Everything you paste below is also in `listing.md`. Upload file: `extension/store/ribbon-chrome-webstore.zip`.

## 1. Developer account (one time)

1. Open the dashboard: https://chrome.google.com/webstore/devconsole
2. Sign in with the Google account you want to own the extension.
3. Accept the developer agreement and pay the one-time US$5 registration fee.
4. Set up the account: verify your email, and set a publisher display name (for example "Scott Yates"). Two-step verification on the Google account is recommended.
   - Note: a new publisher can have at most two published items, which is plenty here.

## 2. Create the item and upload

1. Click **Add new item**.
2. **Choose file** → `extension/store/ribbon-chrome-webstore.zip` → **Upload**.
3. The item opens with four tabs in the left menu: **Package**, **Store listing**, **Privacy practices**, **Distribution**. Package is read-only; fill the other three.

## 3. Store listing tab

- **Product name:** `Ribbon — bookmark sync`
- **Summary** (short, max 132 chars):
  `Keep your bookmarks the same in every browser, through a server you run yourself.`
- **Description** (paste):

  > Ribbon keeps your bookmarks in sync across Chrome, Edge, Brave and Firefox through a server you host yourself, so your bookmarks stay on hardware you control.
  >
  > • Changes are sent within seconds, and each browser checks for new ones every few minutes.
  > • One-time upload, one-time download, and merge — each shows what will change before it runs, and you can keep chosen local folders on a download.
  > • Pause sending, receiving, or everything, whenever you want.
  > • Every sync can be undone. Deleted bookmarks go to a trash on the server, and the server keeps backups by itself.
  >
  > Ribbon needs its own server. It is packaged for YunoHost; the code and setup instructions are at https://github.com/ScottYates/Ribbon. Your bookmarks are sent only to the server you connect to, and nowhere else.

- **Category:** Productivity → Workflow & Planning (pick the closest if the names differ).
- **Language:** English.
- **Graphics:**
  - **Store icon** 128×128: `extension/src/icons/128.png`
  - **Screenshots** 1280×800 (at least one): `extension/store/screenshots/1-settings.png`, `2-popup.png`
  - **Small promo tile** 440×280 (optional): `extension/store/screenshots/promo-tile-440x280.png`
- **Support / homepage URL:** `https://github.com/ScottYates/Ribbon`

## 4. Privacy practices tab

- **Single purpose** (paste):
  `Ribbon synchronizes the browser's bookmarks with a self-hosted server that the user chooses, so the same bookmarks appear in all of the user's browsers.`

- **Permission justifications** — one box per permission the manifest declares:
  - `bookmarks`: `Reads and writes the browser's bookmarks, which is the extension's only function (syncing them).`
  - `storage` / `unlimitedStorage`: `Stores the sync state, the pairing key for the user's server, and local pre-sync backups so changes can be undone. unlimitedStorage covers large bookmark collections and their backups.`
  - `alarms`: `Schedules the periodic check for new bookmarks from the server.`
  - **Host permission** ("on all sites" / broad match): `Requested only for the address of the server the user pairs with, at the moment they paste their pairing link. The extension never contacts any site other than the server the user chooses. The broad pattern is required because the server address is chosen by the user and is not known in advance.`

- **Remote code:** select **No, I am not using remote code.** (All code ships in the package.)

- **Data use — first group (what you collect):** Ribbon handles the user's saved bookmarks. These do not map to a single Google category; bookmarks aren't browsing history, so **do not** tick "Web history." The closest fit is **Website content** (the saved page addresses and titles). Tick that one. Leave the rest unticked. Do **not** select "I do not collect any user data" (Ribbon does transmit bookmarks to the user's server).

- **Data use — second group (certifications):** tick all three:
  - I do not sell or transfer user data to third parties, outside of the approved use cases.
  - I do not use or transfer user data for purposes unrelated to my item's single purpose.
  - I do not use or transfer user data to determine creditworthiness or for lending purposes.

- **Privacy policy URL:** `https://github.com/ScottYates/Ribbon/blob/main/PRIVACY.md`
  (or host `PRIVACY.md` on your own domain and use that URL.)

## 5. Distribution tab

- **Visibility:** **Unlisted.**
- **Regions:** all (or your choice).
- **Pricing:** free.

## 6. Submit

1. Click **Submit for review** (top right). If prompted "publish automatically after review," you can leave it on, or turn it off to publish manually once approved.
2. Review usually takes a few days. You'll get an email on approval or if changes are requested.

## 7. After approval — wire up the button

1. Copy the item's public link (looks like `https://chromewebstore.google.com/detail/<name>/<id>`).
2. Put it in `server/ribbon/store.json` under `"chrome"`, commit, and run `./release.sh`.
3. Upgrade the app on your server. The Browsers page then shows **Add to Chrome** instead of the zip download.

## Each later version

1. `python3 extension/build.py` → upload the new `extension/store/ribbon-chrome-webstore.zip`.
2. Bump the version in `extension/package.json` (and the app version in `manifest.toml`) first, or the upload is rejected as a duplicate version.
3. Re-submit. Installed copies auto-update once approved.

## If a reviewer pushes back

The only likely question is the broad host permission. It is optional and requested only for the one server address the user enters at pairing; the extension runs no remote code and sends bookmarks only to that server. The justification above states this; repeat it if asked.
