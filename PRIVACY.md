# Ribbon privacy policy

_Last updated: 2026-12-29_

Ribbon is a browser extension that synchronizes your bookmarks with a server that **you** choose and run. It is designed so that your data stays on infrastructure you control.

## What Ribbon handles

- **Your bookmarks:** their titles, URLs, folders and order. Ribbon reads them from the browser and sends them to the server you connect to, and writes bookmarks that the server sends back. Ribbon does **not** read or collect your browsing history, open tabs, or the content of pages you visit.
- **A pairing key:** a random token the server gives your browser when you connect it, stored in the browser so it can talk to your server. You can revoke it at any time from the server's page.
- **Sync state and local backups:** kept in the browser's own storage so changes can be undone.

## Where your data goes

Your bookmarks are sent **only** to the server you pair with, at the address you provide. Ribbon does not send your bookmarks or any personal data to the extension's authors, to Google, or to any other third party. Ribbon contacts no other site to perform a sync.

A browser's own built-in update service may fetch new versions of the extension; that is handled by the browser, not by Ribbon, and carries no bookmark data.

## What the authors receive

Nothing. Ribbon has no analytics, no tracking, and no server operated by its authors. The server that holds your bookmarks is the one you run.

## Your control

- You decide which server to connect to, and you can disconnect at any time.
- You can pause syncing, undo any sync, and restore from the server's backups or trash.
- Deleting the extension removes its local copy of your data from that browser. Removing your data from the server is done from the server's own page.

## Contact

Ribbon is open source at https://github.com/ScottYates/Ribbon. Questions and issues can be raised there.
