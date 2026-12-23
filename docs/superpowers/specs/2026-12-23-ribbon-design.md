# Ribbon: design

Status: approved 2026-12-23.

## Intent
Self-hosted bookmark sync for Chrome and Firefox, packaged for YunoHost. The user owns the data and can undo any sync they did not want.

## Goals
- One-time upload (server becomes this browser), one-time download (this browser becomes the server), and merge.
- Local changes are sent as they happen. New entries are fetched every 5 minutes.
- Any action can be started by hand. Sending, receiving, or everything can be paused.
- Deletions sync, and deleted items go to a server trash.
- Snapshots before every overwrite or large change, plus daily ones, thinned over time.
- Each YunoHost user has private bookmarks. Each browser pairs with a code and can be revoked.

## Non-goals
End-to-end encryption, tags and favicons, mobile apps, sharing between users.

## Failure conditions (must never happen)
- A bookmark disappears that nobody deleted.
- Two paired browsers settle on different trees.
- A retry, crash or lost response creates duplicates.

## Approaches
1. Replay browser events on the server. Loses changes made while the background script is stopped. Rejected.
2. Whole-file sync, last writer wins. Simple, loses concurrent edits. Rejected.
3. Three-way state sync (chosen). The extension keeps the last synced state, compares it with the browser, sends the differences, and applies what the server returns. Events only trigger a sync.

## Sync rules
| Situation | Result |
|---|---|
| Same URL added in the same folder by two browsers | One bookmark |
| Same-named folder added in the same place by two browsers | One folder, contents combined |
| Different fields of one bookmark edited | Both edits kept |
| Same field edited | Latest edit wins; the other value is kept in the activity record |
| Edited in one browser, deleted in another | The bookmark is kept |
| Bookmark added to a folder deleted elsewhere | The folder returns, holding that bookmark |
| Two moves that would put folders inside each other | The second move is refused |
| Item a browser cannot store (separators in Chrome) | Ignored there, kept on the server |
| A sync would remove 25 items, or 30% of the collection (minimum 5) | Stops and asks |
| Browser offline longer than trash retention | Purged deletions still apply; nothing is resurrected |
| Server restored from an old backup | Browsers merge again; nothing is deleted |

## Architecture
- `server/ribbon`: Flask and SQLite, both from Debian packages. `/api/v1` uses device tokens; `/web` trusts the user header set by YunoHost SSO.
- `extension/src/core`: sync engine with no browser globals, so tests can run it against a simulated browser.
- Repository root: the YunoHost package.
