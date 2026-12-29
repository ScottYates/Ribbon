#!/bin/bash
# Publish the version in manifest.toml, so that servers offer it as an update.
# Raise the version first (1.0.0~ynh3 to 1.0.0~ynh4 for a package change), then:
#   ./release.sh
set -euo pipefail
cd "$(dirname "$0")"
stop() { echo "$1" >&2; exit 1; }

[ "$(git branch --show-current)" = main ] || stop "Switch to the main branch first."
[ -z "$(git status --porcelain)" ] || stop "Commit your changes first."
version="$(sed -n 's/^version = "\(.*\)"$/\1/p' manifest.toml)"
git fetch --quiet origin
if git show origin/main_ynh:catalog/v3/apps.json 2> /dev/null | grep -qF "\"version\": \"$version\""; then
    stop "$version is already published. Raise the version in manifest.toml."
fi

# Firefox only auto-updates a Mozilla-signed XPI. Warn, do not block.
if ! unzip -l server/extensions/ribbon-firefox.xpi 2>/dev/null | grep -q "META-INF/mozilla.rsa"; then
    echo "WARNING: server/extensions/ribbon-firefox.xpi is not signed by Mozilla." >&2
    echo "         Firefox installs will NOT auto-update until you run extension/sign-firefox.sh and commit the result." >&2
fi
# The catalog names the commit before its own, which holds the finished package.
python3 catalog/build.py "$(git rev-parse HEAD)"
git add catalog
git commit --quiet --message "Announce $version in the catalog"
# Both branches or neither: servers read the catalog from main_ynh.
git push --atomic origin main main:main_ynh
echo "Published $version. Servers see it at their next catalog update (daily, or with the refresh button)."
