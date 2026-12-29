#!/usr/bin/env python3
"""Write the YunoHost catalog that makes Ribbon updates appear in the web admin.

  python3 catalog/build.py COMMIT    announce the version in manifest.toml, to be
                                     installed from this commit (see release.sh)
"""
import hashlib
import importlib.util
import json
import sys
import tomllib
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "catalog/v3"
KEEP = ("description", "id", "integration", "maintainers", "name", "packaging_format", "upstream", "version")
MANIFEST = tomllib.loads((ROOT / "manifest.toml").read_text())


def catalog(revision, logo_hash):
    return {
        "apps": {"ribbon": {
            "id": "ribbon",
            "added_in_catalog": 1798092000,
            "alternative_branches": {},
            "antifeatures": [],
            "category": "synchronization",
            "featured": False,
            # One commit, so a server installs exactly the version announced here.
            "git": {"branch": "main_ynh", "revision": revision, "url": "https://github.com/ScottYates/Ribbon"},
            "high_quality": False,
            "lastUpdate": 1798092000,
            # YunoHost offers updates only from level 5. This is a self-declared
            # minimum, not a result of YunoHost's own quality tests.
            "level": 5,
            "logo_hash": logo_hash,
            "maintained": True,
            "manifest": {k: MANIFEST[k] for k in KEEP},
            "potential_alternative_to": [],
            "state": "working",
            "subtags": [],
        }},
        "categories": [],
        "antifeatures": [],
        "security": {"version": 1, "apps": {}, "system": {}},
    }


def firefox_gecko():
    spec = importlib.util.spec_from_file_location("ribbon_ext_build", ROOT / "extension/build.py")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod.MANIFESTS["firefox"]["browser_specific_settings"]["gecko"]


def write_updates():
    """Firefox self-update manifest: points at the signed XPI committed in the repo."""
    xpi = ROOT / "server/extensions/ribbon-firefox.xpi"
    gecko = firefox_gecko()
    version = json.loads((ROOT / "extension/package.json").read_text())["version"]
    data = {"addons": {gecko["id"]: {"updates": [{
        "version": version,
        "update_link": "https://github.com/ScottYates/Ribbon/raw/main_ynh/server/extensions/ribbon-firefox.xpi",
        "update_hash": "sha256:" + hashlib.sha256(xpi.read_bytes()).hexdigest(),
        "applications": {"gecko": {"strict_min_version": gecko["strict_min_version"]}},
    }]}}}
    (OUT / "updates.json").write_text(json.dumps(data, indent=1) + "\n")


def main():
    if len(sys.argv) != 2 or len(sys.argv[1]) != 40:
        sys.exit(__doc__)
    logo = (ROOT / "extension/src/icons/128.png").read_bytes()
    digest = hashlib.sha256(logo).hexdigest()
    (OUT / "logos").mkdir(parents=True, exist_ok=True)
    for old in (OUT / "logos").glob("*.png"):
        old.unlink()
    (OUT / f"logos/{digest}.png").write_bytes(logo)
    (OUT / "apps.json").write_text(json.dumps(catalog(sys.argv[1], digest), indent=1, ensure_ascii=False) + "\n")
    write_updates()


if __name__ == "__main__":
    main()
