# Ribbon for YunoHost

Bookmark sync for Chrome and Firefox through your own server, with backups and undo. This repository holds the server, both browser extensions and the YunoHost package. Requires YunoHost 12.1.17 or later.

## Install

On the server:

```
git clone https://github.com/ScottYates/Ribbon ribbon_ynh
sudo yunohost app install ./ribbon_ynh
```

To upgrade later, run `git -C ribbon_ynh pull`, then `sudo yunohost app upgrade ribbon -f ./ribbon_ynh`.

YunoHost installs straight from a web address only when the repository name ends in `_ynh`, which is why these steps clone it first.

Open the app from the YunoHost portal, go to **Browsers** and choose **Connect a browser**. The page has the extension files and a pairing link that works once, for ten minutes.

**Chrome, Edge, Brave:** unzip the file into a folder you will keep, open `chrome://extensions`, turn on Developer mode, choose *Load unpacked* and select the folder.

**Firefox:** regular Firefox only keeps extensions signed by Mozilla. Signing is free and does not list the extension publicly. Do it once per version:

1. Create a key at <https://addons.mozilla.org/developers/addon/api/key/>.
2. Run `WEB_EXT_API_KEY=... WEB_EXT_API_SECRET=... extension/sign-firefox.sh` on any computer with Node.js and Python.
3. Commit the changed file in `server/extensions` and upgrade the app on the server.

To try it without signing, open `about:debugging`, choose *This Firefox*, then *Load Temporary Add-on*. It is removed when Firefox closes.

Turn off bookmark sync in your Google or Mozilla account in browsers that use Ribbon. Two sync services on the same bookmarks can create duplicates.

## Actions

| Action | Result |
|---|---|
| Merge | Both sides keep everything new. Deletions made since the last sync are applied. |
| Upload | The server becomes a copy of this browser. A preview shows what would go to the trash. |
| Download | This browser becomes a copy of the server. A preview shows what would be removed. |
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
- If Chrome shows two sets of bookmark folders (account and device), Ribbon syncs one of them: the account set when it is present at the first connection.
- After changing the app's address, connect each browser again.

## Development

```
python3 extension/build.py                      # build both extensions
python3 -m pytest tests/server                  # server rules, recovery, access control
node --test tests/sync/*.test.mjs               # sync engine against simulated browsers
SEEDS=500 node --test tests/sync/fuzz.test.mjs  # longer random run
FIREFOX=... GECKODRIVER=... python3 -m pytest tests/e2e     # real Chrome and Firefox
RIBBON_DISPOSABLE=1 tests/package/lifecycle.sh YUNOHOST_SRC # package scripts, throwaway container only
```

Run the server alone with `cd server && RIBBON_DB=/tmp/r.db RIBBON_DEV_USER=me RIBBON_ADMIN=me python3 -m flask --app ribbon.app run`. `RIBBON_DEV_USER` turns off sign-in; never set it on a real server.

The version is in `extension/package.json`, `server/ribbon/__init__.py` and `manifest.toml`.
