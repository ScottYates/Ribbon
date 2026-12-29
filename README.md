# Ribbon for YunoHost

Bookmark sync for Chrome and Firefox through your own server, with backups and undo. This repository holds the server, both browser extensions and the YunoHost package. Requires YunoHost 12.1.17 or later.

## Install

On the server, run this, or paste the same address into the web admin under *Applications > Install > Install custom app*:

```
sudo yunohost app install https://github.com/ScottYates/Ribbon/tree/main_ynh
```

### Updates in the web admin

YunoHost shows updates only for apps in a catalog it knows. This repository has its own small catalog. Add it once:

```
sudo bash -c 'F=/etc/yunohost/apps_catalog.yml
[ -s $F ] || printf "%s\n" "- id: default" "  url: https://apps.yunohost.org/default" > $F
grep -q "id: ribbon" $F || printf "%s\n" "- id: ribbon" "  url: https://raw.githubusercontent.com/ScottYates/Ribbon/main_ynh/catalog" >> $F
yunohost tools update apps'
```

From then on, new versions appear under *Update* in the web admin, next to your other apps. This lets the repository offer code that runs as root on your server, as any YunoHost app does, so add it only if you trust the repository. To undo it, remove the two `ribbon` lines from that file.

Without the catalog, upgrade from the command line:

```
sudo yunohost app upgrade ribbon -u https://github.com/ScottYates/Ribbon/tree/main_ynh
```

Updating the server does not update the extension in your browsers. When a release changes the extension, download it again from the **Browsers** page.

YunoHost only accepts addresses that end in `_ynh`, so use the full address with the branch. `main_ynh` is a copy of `main` that servers install from (see Releases below).

Open the app from the YunoHost portal, go to **Browsers** and choose **Connect a browser**. The page has the extension files and a pairing link that works once, for ten minutes.

**Chrome, Edge, Brave:** once the extension is published to the Chrome Web Store (unlisted), the Browsers page shows an **Add to Chrome** button for a one-click install that also auto-updates. See `extension/store/SUBMIT.md` for publishing, then put the store link in `server/ribbon/store.json` and run `./release.sh`. Until then, unzip the file into a folder you will keep, open `chrome://extensions`, turn on Developer mode, choose *Load unpacked* and select the folder.

**Firefox:** regular Firefox only keeps extensions signed by Mozilla. Signing is free and does not list the extension publicly. Do it once per version:

1. Create a key at <https://addons.mozilla.org/developers/addon/api/key/>.
2. Run `WEB_EXT_API_KEY=... WEB_EXT_API_SECRET=... extension/sign-firefox.sh` on any computer with Node.js and Python.
3. Commit the changed file in `server/extensions`, then run `./release.sh`. Signed Firefox installs update themselves after that (see Extension updates).

To try it without signing, open `about:debugging`, choose *This Firefox*, then *Load Temporary Add-on*. It is removed when Firefox closes.

Turn off bookmark sync in your Google or Mozilla account in browsers that use Ribbon. Two sync services on the same bookmarks can create duplicates.

## Extension updates

The two browsers update very differently, because of their own rules.

**Firefox** updates itself from the repo, once the extension is signed. The signed build carries an update manifest URL (`catalog/updates.json` in the repo); Firefox checks it on its own schedule and installs any newer signed version. You do nothing after signing and running `./release.sh`.

**Chrome, Edge and Brave** cannot install a self-hosted update. Chrome only auto-installs off-store extensions through enterprise policy on managed machines; everything else must come from the Web Store. So the extension instead checks the repo once a day and, when a newer version is there, shows a notice with a one-click download. You unzip it and load the new folder on your extensions page. A fixed key in the build keeps the same extension id, so your pairing and settings survive the reload. (This daily check contacts `raw.githubusercontent.com`; it sends no cookies and runs only on Chromium browsers.)

If you manage Chrome with enterprise policy, you can get true silent updates by force-installing with an `update_url` pointing at your own update manifest. That is outside this package; the notice path above needs no policy.

## Actions

| Action | Result |
|---|---|
| Merge | Both sides keep everything new. Deletions made since the last sync are applied. |
| Upload | The server becomes a copy of this browser. A preview shows what would go to the trash. |
| Download | This browser becomes a copy of the server. A preview shows what would be removed, and you can tick local folders to keep. |
| Send my changes | Automatic, within seconds of an edit. Can be paused. |
| Check for new entries | Automatic, every 5 minutes (1 to 60). Can be paused. |
| Pause everything | Stops both. The buttons still work. |

## Recovery

| Problem | Where to go |
|---|---|
| Unwanted bookmarks arrived in this browser | *Undo last sync* in the extension. It goes back, pauses syncing and offers to undo it on the server too. |
| One sync was wrong | Admin page, **Activity**, *Undo this change*. Later changes stay. |
| Everything is wrong | Admin page, **Backups**. Compare, then restore. A restore can be undone. |
| Something was deleted | Admin page, **Trash**. Kept for 90 days by default. |
| A sync would remove a lot | It stops by itself and asks (25 items, or 30% of the collection). |

## Sync rules

The full table is in [the design](docs/superpowers/specs/2026-12-23-ribbon-design.md). In short: the same page in the same folder is one bookmark, edits to different fields are combined, the latest edit of the same field wins, and an edit beats a deletion.

## Limits

- Bookmarks are readable by whoever administers the server. They are not end-to-end encrypted.
- Tags, keywords and icons are not synced. Chrome cannot show separators; they stay on the server and in Firefox.
- On download, folders you tick to keep stay on that computer and then sync up to the server and your other browsers.
- If Chrome shows two sets of bookmark folders (account and device), Ribbon syncs one of them: the account set when it is present at the first connection.
- After changing the app's address, connect each browser again.

## Development

```
python3 extension/build.py                      # build both extensions
python3 -m pytest tests/server                  # server rules, recovery, access control
node --test tests/sync/*.test.mjs               # sync engine against simulated browsers
SEEDS=500 node --test tests/sync/fuzz.test.mjs  # longer random run
FIREFOX=... GECKODRIVER=... python3 -m pytest tests/e2e     # real Chrome and Firefox
python3 -m pytest tests/package                 # service sandbox (root, pyseccomp); use each Debian's gunicorn
RIBBON_DISPOSABLE=1 tests/package/lifecycle.sh YUNOHOST_SRC # package scripts, throwaway container only
```

Run the server alone with `cd server && RIBBON_DB=/tmp/r.db RIBBON_DEV_USER=me RIBBON_ADMIN=me python3 -m flask --app ribbon.app run`. `RIBBON_DEV_USER` turns off sign-in; never set it on a real server.

The version is in `extension/package.json`, `server/ribbon/__init__.py` and `manifest.toml`. Keep them in step.

## Releases

Raise the version in `manifest.toml` and `extension/package.json`, commit, then run `./release.sh`. It refreshes the YunoHost catalog and the Firefox update manifest, then pushes `main` and `main_ynh` together. Servers and signed Firefox copies only update when the version is higher. If you changed the extension, sign it first (`extension/sign-firefox.sh`) so the published Firefox build is the signed one.
