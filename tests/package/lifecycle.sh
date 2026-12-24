#!/bin/bash
# Runs the package scripts with YunoHost's own helper code, real nginx and real
# gunicorn. For a disposable Debian container or chroot only: it writes to /etc.
#
#   tests/package/lifecycle.sh /path/to/yunohost-source
#
# Stand-ins replace systemctl, journalctl and the yunohost command. Resources
# that YunoHost's core creates (user, folders, port, settings) are made here.
set -euo pipefail
[ "${RIBBON_DISPOSABLE:-}" = 1 ] || { echo "Set RIBBON_DISPOSABLE=1 inside a throwaway container."; exit 1; }
YNH="$1"
PKG="$(cd "$(dirname "$0")/../.." && pwd)"
export app=ribbon domain=example.test path=/ribbon admin=scott port=8765
export install_dir=/var/www/ribbon data_dir=/home/yunohost.app/ribbon
export YNH_HELPERS_VERSION=2.1 YNH_APP_ID=ribbon YNH_APP_INSTANCE_NAME=ribbon YNH_ARCH=amd64 YNH_DEBIAN_VERSION=trixie
export YNH_STDINFO=1 YNH_STDRETURN=/dev/null PACKAGE_CHECK_EXEC=0 LC_ALL=C.UTF-8
STUB=/tmp/stubs; RUN=/tmp/run-ribbon
mkdir -p $STUB $RUN /usr/share/yunohost /etc/yunohost/apps/ribbon /etc/nginx/conf.d/$domain.d /var/cache/yunohost /etc/systemd/system
cp -r "$YNH"/helpers/* /usr/share/yunohost/

cat > $STUB/yunohost <<'S'
#!/bin/bash
echo "yunohost $*" >> /tmp/run-ribbon/calls
S
cat > $STUB/journalctl <<'S'
#!/bin/bash
[[ "$*" == *--follow* ]] && exec tail -n +1 -F /tmp/run-ribbon/log
cat /tmp/run-ribbon/log
S
# Runs ExecStart with the unit's own user, folder and environment.
cat > $STUB/systemctl <<'S'
#!/bin/bash
R=/tmp/run-ribbon; U=/etc/systemd/system/ribbon.service
args=(); for a in "$@"; do [[ $a == --* ]] || args+=("$a"); done
stop() { [ -f $R/pid ] && pkill -P "$(cat $R/pid)" 2>/dev/null; [ -f $R/pid ] && kill "$(cat $R/pid)" 2>/dev/null; rm -f $R/pid; sleep 1; }
case "${args[0]}:${args[1]:-}" in
  *:nginx) [ -f /run/nginx.pid ] && nginx -t -q && nginx -s reload; sleep 1; exit 0 ;;
  start:*|restart:*) stop; : > $R/log; chmod 644 $R/log
    python3 - "$U" > $R/start.sh <<'P'
import re, shlex, sys
t = open(sys.argv[1]).read()
get = lambda k: re.findall(rf"^{k}=(.*)$", t, re.M)
assert "__" not in re.sub(r"__name__", "", t), "placeholder left in the unit"
print("cd", get("WorkingDirectory")[0]); print("umask", get("UMask")[0])
for e in get("Environment"): print("export", e)
print("exec", get("ExecStart")[0])
P
    chmod 644 $R/start.sh
    setsid setpriv --reuid ribbon --regid ribbon --clear-groups bash $R/start.sh >> $R/log 2>&1 < /dev/null & echo $! > $R/pid ;;
  stop:*) stop ;;
  is-active:*|status:*) [ -f $R/pid ] && kill -0 "$(cat $R/pid)" ;;
esac
S
chmod +x $STUB/*; export PATH=$STUB:$PATH

ok() { echo "ok - $1"; }
die() { echo "FAILED - $1"; cat $RUN/log 2>/dev/null; exit 1; }
settings() { printf 'id: ribbon\ndomain: %s\npath: %s\n' "$domain" "$path" > /etc/yunohost/apps/ribbon/settings.yml; }
resources() {
    id ribbon > /dev/null 2>&1 || useradd --system --no-create-home ribbon
    install -d -o ribbon -g www-data -m 750 $install_dir
    install -d -o ribbon -g ribbon -m 750 $data_dir
    settings
}
script() { rm -rf /tmp/work; cp -r "$PKG" /tmp/work; (cd /tmp/work/scripts && YNH_APP_ACTION=$1 bash -eu "./$1") > "$RUN/$1.out" 2>&1 || { cat "$RUN/$1.out"; die "$1 script"; }; ok "$1 script"; }
front() { curl -s -H "Host: $domain" "$@"; }

# nginx front with the headers SSOwat would set after sign-in.
cat > /etc/nginx/nginx.conf <<N
user www-data; pid /run/nginx.pid; events {}
http { include mime.types; access_log off; server { listen 8080; server_name $domain other.test; include conf.d/$domain.d/*.conf; } }
N
resources
script install
nginx -t -q && nginx; ok "nginx accepts the configuration"

[ "$(front -o /dev/null -w '%{http_code}' localhost:8080/ribbon)" = 301 ] || die "redirect"
front localhost:8080/ribbon/ | grep -q "static/app.js" || die "admin page"
front localhost:8080/ribbon/static/app.js | grep -q "views.overview" || die "static files"
front -H "ynh_user: scott" localhost:8080/ribbon/web/overview | grep -q signed_out || die "no identity must mean signed out"
W() { front -H "Ynh-User: scott" -H "X-Ribbon-Web: 1" -H "Content-Type: application/json" "$@"; }
W localhost:8080/ribbon/web/overview | grep -q '"admin": *true' || die "sign-in header"
front -H "Ynh-User: scott" localhost:8080/ribbon/api/v1/state | grep -q unpaired || die "api must ignore the portal user"
front -H "Ynh-User: scott" localhost:8080/ribbon/extensions/ribbon-firefox.xpi -o /tmp/x.xpi -w '%{content_type}\n' | grep -q xpinstall || die "extension download"
python3 -c "import zipfile; zipfile.ZipFile('/tmp/x.xpi').testzip()"
ok "pages, sign-in, api and downloads work through nginx"

CODE=$(W -d '{}' localhost:8080/ribbon/web/pair | python3 -c "import json,sys; print(json.load(sys.stdin)['code'])")
PAIR=$(front -H "Content-Type: application/json" -d "{\"code\":\"$CODE\",\"name\":\"X\"}" localhost:8080/ribbon/api/v1/pair)
val() { python3 -c "import json,sys; print(json.loads(sys.argv[1])[sys.argv[2]])" "$PAIR" "$1"; }
TOKEN=$(val token); EPOCH=$(val epoch)
sync() { front -H "X-Ribbon-Token: $TOKEN" -H "Content-Type: application/json" -d "{\"epoch\":\"$EPOCH\",\"cursor\":0,\"changes\":[{\"op\":\"put\",\"id\":\"$1\",\"type\":\"bookmark\",\"title\":\"$1\",\"url\":\"https://x.test/$1\",\"parent\":\"bar\",\"pos\":\"V\",\"new\":true}]}" localhost:8080$path/api/v1/sync; }
titles() { W localhost:8080$path/web/items | python3 -c "import json,sys; print(*sorted(i['title'] for i in json.load(sys.stdin)['items']))"; }
sync before | grep -q '"rev"' || die "sync through nginx"
[ "$(stat -c '%U %a' $data_dir/ribbon.db)" = "ribbon 600" ] || die "database permissions: $(stat -c '%U %a' $data_dir/ribbon.db)"
ok "pairing and syncing work; the database is private"

# A server where the app never started: the safety backup left an empty database owned by root.
systemctl stop ribbon; cp -a $data_dir/ribbon.db /tmp/keep.db; rm -f $data_dir/ribbon.db*
: > $data_dir/ribbon.db
script upgrade
W localhost:8080/ribbon/web/overview | grep -q '"admin": *true' || die "upgrade must repair an unstarted install"
CODE=$(W -d '{}' localhost:8080/ribbon/web/pair); [[ $CODE == *code* ]] || die "database must be writable: $CODE"
ok "an install that never started is repaired by an upgrade"
systemctl stop ribbon; rm -f $data_dir/ribbon.db*; cp -a /tmp/keep.db $data_dir/ribbon.db
script upgrade
[ "$(titles)" = before ] || die "data after upgrade"
ok "data survives an upgrade"

# Backup runs from <archive>/apps/ribbon/backup, with the settings beside it.
export YNH_BACKUP_DIR=/tmp/archive YNH_CWD=/tmp/archive/apps/ribbon/backup YNH_BACKUP_CSV=/tmp/archive/list.csv
rm -rf /tmp/archive; mkdir -p $YNH_CWD /tmp/archive/apps/ribbon/settings; : > $YNH_BACKUP_CSV
cp -r "$PKG"/{scripts,conf,manifest.toml} /tmp/archive/apps/ribbon/settings/
(cd $YNH_CWD && bash -eu ../settings/scripts/backup) > $RUN/backup.out 2>&1 || { cat $RUN/backup.out; die backup; }
python3 - <<'P'
import csv, os, shutil
for src, dst in csv.reader(open(os.environ["YNH_BACKUP_CSV"])):
    dst = f"{os.environ['YNH_BACKUP_DIR']}/{dst}"
    os.makedirs(os.path.dirname(dst), exist_ok=True)
    (shutil.copytree if os.path.isdir(src) else shutil.copy2)(src, dst)
P
ok "backup script"
sync second | grep -q '"rev"' || die "server must keep working after a backup"
[ "$(titles)" = "before second" ] || die "titles"

script remove
rm -rf $install_dir $data_dir /etc/yunohost/apps/ribbon/settings.yml
[ ! -e /etc/nginx/conf.d/$domain.d/ribbon.conf ] && [ ! -e /etc/systemd/system/ribbon.service ] || die "leftovers"
ok "nothing left behind"

resources
(cd $YNH_CWD && bash -eu ../settings/scripts/restore) > $RUN/restore.out 2>&1 || { cat $RUN/restore.out; die restore; }
ok "restore script"
[ "$(titles)" = before ] || die "data after restore: $(titles)"
sync x | grep -q '"epoch"' || die "browsers must be told to merge after a restore"
ok "data is back, and browsers are told to merge"

export old_domain=$domain old_path=$path new_domain=$domain new_path=/ path=/ YNH_APP_OLD_PATH=/ribbon
settings; script change_url
front -H "Ynh-User: scott" localhost:8080/web/overview | grep -q '"admin": *true' || die "app at the root of a domain"
front localhost:8080/ | grep -q "static/app.js" || die "page at the root"
[ "$(front -o /dev/null -w '%{http_code}' localhost:8080/api/v1/state)" = 401 ] || die "api at the root"
ok "works at the root of a domain"
systemctl stop ribbon; nginx -s quit
echo "All package checks passed"
