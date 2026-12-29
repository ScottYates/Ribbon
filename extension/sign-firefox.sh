#!/bin/bash
# Have Mozilla sign the Firefox extension (free, not listed publicly).
# Get the two values at https://addons.mozilla.org/developers/addon/api/key/
#   WEB_EXT_API_KEY=... WEB_EXT_API_SECRET=... extension/sign-firefox.sh
set -euo pipefail
cd "$(dirname "$0")/.."
: "${WEB_EXT_API_KEY:?set WEB_EXT_API_KEY}" "${WEB_EXT_API_SECRET:?set WEB_EXT_API_SECRET}"
python3 extension/build.py

# Add the self-update manifest URL to the signed copy only. AMO allows this for
# self-distributed (unlisted) add-ons; the plain linter rejects it, so it is not
# in the dev build. Firefox then updates installed copies from the repo.
python3 - <<'PY'
import json
from pathlib import Path
import importlib.util
spec = importlib.util.spec_from_file_location("b", "extension/build.py")
mod = importlib.util.module_from_spec(spec); spec.loader.exec_module(mod)
p = Path("build/firefox/manifest.json")
m = json.loads(p.read_text())
m["browser_specific_settings"]["gecko"]["update_url"] = mod.UPDATES_URL
p.write_text(json.dumps(m, indent=2) + "\n")
print("added update_url:", mod.UPDATES_URL)
PY

rm -rf build/signed
npx --yes web-ext sign --channel=unlisted --source-dir=build/firefox --artifacts-dir=build/signed
cp build/signed/*.xpi server/extensions/ribbon-firefox.xpi
echo
echo "Signed XPI saved to server/extensions/ribbon-firefox.xpi."
echo "Now run ./release.sh to publish it and refresh the update manifest."
