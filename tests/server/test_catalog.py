"""The catalog must announce exactly what its commit contains."""
import hashlib
import json
import subprocess
import tomllib
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
APP = json.loads((ROOT / "catalog/v3/apps.json").read_text())["apps"]["ribbon"]


def test_catalog_matches_the_commit_it_names():
    r = subprocess.run(["git", "show", APP["git"]["revision"] + ":manifest.toml"], cwd=ROOT, capture_output=True, text=True)
    if r.returncode:
        pytest.skip("needs the full git history")
    manifest = tomllib.loads(r.stdout)
    assert APP["manifest"] == {k: manifest[k] for k in APP["manifest"]}


def test_logo_matches_its_hash():
    logo = ROOT / f"catalog/v3/logos/{APP['logo_hash']}.png"
    assert hashlib.sha256(logo.read_bytes()).hexdigest() == APP["logo_hash"]
