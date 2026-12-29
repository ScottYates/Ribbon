# Publishing Ribbon to the Chrome Web Store (unlisted)

This gives you a real one-click "Add to Chrome" button and silent auto-updates. The code stays in this repo; only distribution goes through the store.

## One time

1. Go to the Chrome Web Store Developer Dashboard: https://chrome.google.com/webstore/devconsole
2. Register as a developer (a one-time US$5 fee) and verify your account.
3. Host the privacy policy: the default URL is this repo's `PRIVACY.md`
   (https://github.com/ScottYates/Ribbon/blob/main/PRIVACY.md). Use your own domain if you prefer.

## Each submission

1. Build the upload package:

   ```
   python3 extension/build.py
   ```

   Upload `extension/store/ribbon-chrome-webstore.zip` (this build has no id key and no
   GitHub update permission — the store assigns the id and handles updates).

2. In the dashboard, create a new item and upload the zip.
3. Fill in the store listing from `extension/store/listing.md`: name, summary, description,
   category, one or more screenshots (`extension/store/screenshots/`), and the 128px icon.
4. Fill in the Privacy tab: single purpose, the permission justifications, "no remote code",
   the data-usage answers, and the privacy policy URL — all in `listing.md`.
5. Set **Visibility: Unlisted**. Submit for review. Review usually takes a few days.

## After it is approved

1. Copy the item's public URL (looks like
   `https://chromewebstore.google.com/detail/<name>/<id>`).
2. Put it in `server/ribbon/store.json` under `"chrome"`, commit, and run `./release.sh`.
   The server's Browsers page then shows an **Add to Chrome** button instead of the zip download.

## Notes for review

- The extension asks for a broad host permission so it can reach the self-hosted server the
  user names. It is optional and requested only for that one address at pairing time. The
  justification in `listing.md` explains this; be ready to repeat it if a reviewer asks.
- Ribbon runs no remote code and sends bookmarks only to the user's own server.
