# Chrome Web Store listing for Ribbon

Upload file: `extension/store/ribbon-chrome-webstore.zip` (run `python3 extension/build.py` to refresh).
Set **Visibility** to **Unlisted** so only people with the link can install it.

## Store listing fields

**Name**
Ribbon — bookmark sync

**Summary** (132 characters max)
Keep your bookmarks the same in every browser, through a server you run yourself.

**Category**
Workflow & Planning

**Language**
English

**Detailed description**
Ribbon keeps your bookmarks in sync across Chrome, Edge, Brave and Firefox through a server you host yourself, so your bookmarks stay on hardware you control.

- Changes are sent within seconds, and each browser checks for new ones every few minutes.
- One-time upload, one-time download, and merge — each shows what will change before it runs, and you can keep chosen local folders on a download.
- Pause sending, receiving, or everything, whenever you want.
- Every sync can be undone. Deleted bookmarks go to a trash on the server, and the server keeps backups by itself.

Ribbon needs its own server. It is packaged for YunoHost; the code and setup instructions are at https://github.com/ScottYates/Ribbon. Your bookmarks are sent only to the server you connect to, and nowhere else.

## Privacy practices (store review form)

**Single purpose**
Ribbon synchronizes the browser's bookmarks with a self-hosted server that the user chooses, so the same bookmarks appear in all of the user's browsers.

**Permission justifications**
- bookmarks: Ribbon reads and writes the browser's bookmarks because syncing them is its only function.
- storage, unlimitedStorage: stores the sync state, the pairing key for the user's server, and local pre-sync backups so changes can be undone. unlimitedStorage covers large bookmark collections and their backups.
- alarms: schedules the periodic check for new bookmarks from the server.
- Host permission (optional, "on all sites"): requested only for the address of the server the user pairs with, at the moment they paste their pairing link. Ribbon never contacts any site other than the server the user chooses. The broad pattern is required because the server address is chosen by the user and is not known in advance.

**Are you using remote code?** No. All code is in the package; nothing is loaded or executed from a remote source.

**Data usage disclosures**
- Collected: the user's bookmarks (web history is NOT collected; only saved bookmarks). 
- Bookmarks are transmitted only to the self-hosted server the user connects to, to provide the sync feature.
- Not sold to third parties. Not used or transferred for any purpose unrelated to the single purpose. Not used for creditworthiness or lending.

**Privacy policy URL**
https://github.com/ScottYates/Ribbon/blob/main/PRIVACY.md
(or host PRIVACY.md on your own domain and use that URL instead)
