#!/bin/bash
# Have Mozilla sign the Firefox extension (free, not listed publicly).
# Get the two values at https://addons.mozilla.org/developers/addon/api/key/
#   WEB_EXT_API_KEY=... WEB_EXT_API_SECRET=... extension/sign-firefox.sh
set -euo pipefail
cd "$(dirname "$0")/.."
: "${WEB_EXT_API_KEY:?set WEB_EXT_API_KEY}" "${WEB_EXT_API_SECRET:?set WEB_EXT_API_SECRET}"
python3 extension/build.py
rm -rf build/signed
npx --yes web-ext sign --channel=unlisted --source-dir=build/firefox --artifacts-dir=build/signed
cp build/signed/*.xpi server/extensions/ribbon-firefox.xpi
echo "Signed file saved as server/extensions/ribbon-firefox.xpi. Commit it, then upgrade the app on the server."
