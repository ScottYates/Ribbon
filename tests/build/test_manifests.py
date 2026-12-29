"""The built extension manifests must enable updates the right way per browser."""
import hashlib
import importlib.util
import json
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]


def build_module():
    spec = importlib.util.spec_from_file_location("ribbon_build", ROOT / "extension/build.py")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


M = build_module().MANIFESTS


def test_chrome_can_be_notified_and_keeps_its_id():
    c = M["chrome"]
    # A fixed key pins the id, so reloading a new build keeps stored data (pairing).
    assert isinstance(c.get("key"), str) and len(c["key"]) > 100
    # Chrome cannot self-host updates, so there must be no root update_url (it would just fail).
    assert "update_url" not in c
    # The daily check reads the repo, so that origin is granted at install.
    assert any("raw.githubusercontent.com/ScottYates/Ribbon" in h for h in c.get("host_permissions", []))


def test_firefox_dev_build_is_lint_clean_signer_adds_update_url():
    mod = build_module()
    g = M["firefox"]["browser_specific_settings"]["gecko"]
    assert g["id"] == "ribbon@bookmarks.selfhosted"
    # The dev build must not carry update_url (web-ext lint rejects it); the
    # signer injects it into the released copy.
    assert "update_url" not in g
    assert "key" not in M["firefox"]
    assert mod.UPDATES_URL.startswith("https://raw.githubusercontent.com/ScottYates/Ribbon/")
    assert mod.UPDATES_URL.endswith("/catalog/v3/updates.json")
    sign = (ROOT / "extension/sign-firefox.sh").read_text()
    assert 'gecko"]["update_url"] = mod.UPDATES_URL' in sign, "signer must add update_url"


def test_updates_json_matches_the_committed_xpi():
    data = json.loads((ROOT / "catalog/v3/updates.json").read_text())
    g = M["firefox"]["browser_specific_settings"]["gecko"]
    entry = data["addons"][g["id"]]["updates"][-1]
    assert entry["update_link"].startswith("https://") and entry["update_link"].endswith(".xpi")
    assert entry["applications"]["gecko"]["strict_min_version"] == g["strict_min_version"]
    xpi = (ROOT / "server/extensions/ribbon-firefox.xpi").read_bytes()
    assert entry["update_hash"] == "sha256:" + hashlib.sha256(xpi).hexdigest(), "run python3 catalog/build.py"


def test_webstore_build_is_clean_for_review():
    w = build_module().WEBSTORE
    # The store assigns the id and updates the extension, so neither belongs here.
    assert "key" not in w
    assert "host_permissions" not in w
    assert w["manifest_version"] == 3
    assert {"bookmarks", "storage", "alarms"}.issubset(set(w["permissions"]))
    # It must still be able to reach the user's chosen server.
    assert "https://*/*" in w["optional_host_permissions"]
    assert w.get("action") and w.get("options_ui") and w.get("content_security_policy")
