#!/usr/bin/env python3
"""Build the Chrome and Firefox extensions.

  python3 extension/build.py        writes build/chrome, build/firefox and
                                    server/extensions/ribbon-{chrome.zip,firefox.xpi}
"""
import json
import shutil
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SRC, OUT, DIST = ROOT / "extension/src", ROOT / "build", ROOT / "server/extensions"
STORE = ROOT / "extension/store"
STATIC = ROOT / "server/ribbon/static"
VERSION = json.loads((ROOT / "extension/package.json").read_text())["version"]
REPO = "ScottYates/Ribbon"
# Pins the Chrome extension id, so loading a new build keeps the pairing.
CHROME_KEY = "MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAkm7xfQfwgglpILuOFJ0fjCMUpPSo4+hmm5Q4XufVvchUzqIYl5rtuFlIL4piLxj88P/7BdYWAqCcbzY2Sx5ZIShU3uePr51jRiLvXOa3rUfCOQaFBpzKtLi4cjCWbOoFssIVr9n0qgNtTZotvfCUuEzftis9SLuCGPhshqYSQ7+qWCZXYQ0sNa9PehW1ufdZYKUPn7ZpBsD9DNFVCg119ar/sNoJB1fZGJZdNo1/GDAry80htmu/LkvDoxtyVYNBg0/5OnMlT3ficzXty05iZbCvXwq/vLNOiQH8g3U1TGT3/TfaE9/SXU/xD5gbmlRJ7IE2x6+98wSHDNToG/trfwIDAQAB"
UPDATES_URL = f"https://raw.githubusercontent.com/{REPO}/main_ynh/catalog/v3/updates.json"
ICONS = {str(s): f"icons/{s}.png" for s in (16, 32, 48, 128)}

COMMON = {
    "manifest_version": 3,
    "name": "Ribbon",
    "version": VERSION,
    "description": "Keeps your bookmarks the same in every browser, through your own server.",
    "icons": ICONS,
    "permissions": ["bookmarks", "storage", "unlimitedStorage", "alarms"],
    "optional_host_permissions": ["https://*/*", "http://localhost/*", "http://127.0.0.1/*"],
    "action": {"default_popup": "popup.html", "default_title": "Ribbon", "default_icon": ICONS},
    "options_ui": {"page": "page.html", "open_in_tab": True},
    "content_security_policy": {"extension_pages": "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src https: http://localhost:* http://127.0.0.1:*; object-src 'none'"},
}
MANIFESTS = {
    "chrome": {**COMMON, "minimum_chrome_version": "123", "key": CHROME_KEY,
               # Needed so the daily update check can read the manifest from the repo.
               "host_permissions": [f"https://raw.githubusercontent.com/{REPO}/*"],
               "background": {"service_worker": "background.js", "type": "module"}},
    "firefox": {**COMMON, "background": {"scripts": ["background.js"], "type": "module"},
                # update_url is added only to the signed build (see sign-firefox.sh), so
                # the linter stays clean and temporary dev loads don't try to self-update.
                "browser_specific_settings": {"gecko": {
                    "id": "ribbon@bookmarks.selfhosted", "strict_min_version": "140.0",
                    "data_collection_permissions": {"required": ["bookmarksInfo"]}}}},
}


# The Chrome Web Store assigns the id and updates the extension itself, so the
# store build drops the id-pinning key and the GitHub update-check permission.
WEBSTORE = {k: v for k, v in MANIFESTS["chrome"].items() if k not in ("key", "host_permissions")}


def zip_build(name, manifest, package):
    target = OUT / name
    shutil.rmtree(target, ignore_errors=True)
    shutil.copytree(SRC, target)
    for shared in ("theme.css", "ui.js"):
        shutil.copy(STATIC / shared, target / shared)
    shutil.copytree(STATIC / "fonts", target / "fonts")
    (target / "manifest.json").write_text(json.dumps(manifest, indent=2) + "\n")
    package.parent.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(package, "w", zipfile.ZIP_DEFLATED) as z:
        for f in sorted(p for p in target.rglob("*") if p.is_file()):
            info = zipfile.ZipInfo(str(f.relative_to(target)), (2026, 1, 1, 0, 0, 0))
            info.compress_type, info.external_attr = zipfile.ZIP_DEFLATED, 0o644 << 16
            z.writestr(info, f.read_bytes())
    print(package.relative_to(ROOT), package.stat().st_size)


def build():
    DIST.mkdir(parents=True, exist_ok=True)
    for name, manifest in MANIFESTS.items():
        zip_build(name, manifest, DIST / f"ribbon-{name}.{'xpi' if name == 'firefox' else 'zip'}")
    # Upload artifact for the Chrome Web Store (not served to users).
    zip_build("chrome-webstore", WEBSTORE, STORE / "ribbon-chrome-webstore.zip")


if __name__ == "__main__":
    build()
