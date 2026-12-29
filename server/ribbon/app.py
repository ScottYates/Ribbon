"""HTTP layer: /api/v1 for browsers (device token), /web for the admin page (YunoHost SSO)."""
import functools
import gzip
import hashlib
import json
import os
import re
import secrets
import threading
import time
from pathlib import Path

from flask import Flask, Response, g, jsonify, request, send_from_directory
from werkzeug.exceptions import HTTPException

from . import __version__, exchange, snapshots, sync
from . import db as database
from .db import ROOTS, Database
from .tree import Tree, unpack

HERE = Path(__file__).parent
CODE_ALPHABET = "ABCDEFGHJKMNPQRSTVWXYZ23456789"
CODE_LIFETIME = 600
ACTIVE_FIELDS = ("paused", "sendPaused", "receivePaused", "hold", "error", "version", "count")


def sha(value):
    return hashlib.sha256(value.encode()).hexdigest()


def fail(status, code, message, **extra):
    r = jsonify(error=code, message=message, **extra)
    r.status_code = status
    return r


class Limiter:
    """Slows down guessing of pairing codes."""

    def __init__(self, limit, window):
        self.limit, self.window = limit, window
        self.hits, self.lock = [], threading.Lock()

    def blocked(self):
        with self.lock:
            t = time.monotonic()
            self.hits = [h for h in self.hits if t - h < self.window]
            return len(self.hits) >= self.limit

    def fail(self):
        with self.lock:
            self.hits.append(time.monotonic())


def create_app(db_path=None, admin=None, dev_user=None, ext_dir=None):
    app = Flask(__name__, static_folder=None)
    app.config["MAX_CONTENT_LENGTH"] = 64 * 1024 * 1024
    data = Database(db_path or os.environ["RIBBON_DB"])
    admin = admin or os.environ.get("RIBBON_ADMIN", "")
    dev_user = dev_user or os.environ.get("RIBBON_DEV_USER", "")
    ext_dir = Path(ext_dir or os.environ.get("RIBBON_EXTENSIONS", HERE.parent / "extensions"))
    limiter = Limiter(20, 300)
    app.ribbon_db, app.pair_limiter = data, limiter

    @app.errorhandler(HTTPException)
    def http_error(e):
        return fail(e.code, "http", e.description)

    @app.errorhandler(sync.BadRequest)
    def bad_request(e):
        return fail(400, "bad_request", str(e))

    @app.after_request
    def headers(r):
        r.headers.setdefault("X-Content-Type-Options", "nosniff")
        r.headers.setdefault("Referrer-Policy", "same-origin")
        if request.path.startswith("/api/v1/"):
            r.headers["Access-Control-Allow-Origin"] = "*"
            r.headers["Access-Control-Allow-Headers"] = "Content-Type, X-Ribbon-Token"
            r.headers["Access-Control-Allow-Methods"] = "GET, POST, OPTIONS"
            r.headers["Access-Control-Max-Age"] = "86400"
        if request.path.startswith(("/api/", "/web/")):
            r.headers["Cache-Control"] = "no-store"
            if (r.mimetype == "application/json" and "gzip" in request.headers.get("Accept-Encoding", "")
                    and (r.content_length or 0) > 2000 and not r.direct_passthrough):
                r.set_data(gzip.compress(r.get_data(), 5))
                r.headers["Content-Encoding"] = "gzip"
                r.headers["Vary"] = "Accept-Encoding"
        return r

    def body():
        b = request.get_json(silent=True)
        if not isinstance(b, dict):
            raise sync.BadRequest("expected a JSON object")
        return b

    # ---- browsers ---------------------------------------------------------

    def device_route(fn):
        @functools.wraps(fn)
        def inner(*a, **k):
            token = request.headers.get("X-Ribbon-Token", "")
            with data.read() as con:
                row = con.execute("SELECT * FROM devices WHERE token_hash=? AND revoked_at IS NULL",
                                  (sha(token),)).fetchone() if token else None
            if row is None:
                return fail(401, "unpaired", "This browser is not connected to the server any more.")
            g.device = dict(row)
            return fn(*a, **k)
        return inner

    @app.post("/api/v1/pair")
    def pair():
        if limiter.blocked():
            return fail(429, "slow_down", "Too many wrong codes. Wait five minutes and try again.")
        b = body()
        code = re.sub(r"[^A-Z0-9]", "", str(b.get("code", "")).upper())
        name = str(b.get("name") or "Browser").strip()[:60] or "Browser"
        browser = b.get("browser") if b.get("browser") in ("chrome", "firefox", "edge", "brave", "opera") else "other"
        t = database.now()
        token = secrets.token_urlsafe(32)
        with data.write() as con:
            row = con.execute("SELECT * FROM pair_codes WHERE code_hash=? AND expires_at>?", (sha(code), t)).fetchone()
            if row is not None:
                con.execute("DELETE FROM pair_codes WHERE code_hash=?", (row["code_hash"],))
                used = [r[0] for r in con.execute(
                    "SELECT color FROM devices WHERE user=? AND revoked_at IS NULL", (row["user"],))]
                color = min(range(6), key=lambda c: (used.count(c), c))
                device_id = secrets.token_hex(8)
                con.execute("INSERT INTO devices (id,user,name,browser,color,token_hash,created_at,last_seen)"
                            " VALUES (?,?,?,?,?,?,?,?)",
                            (device_id, row["user"], name, browser, color, sha(token), t, t))
                user = database.get_user(con, row["user"])
                count = con.execute("SELECT COUNT(*) FROM items WHERE user=? AND type='bookmark' AND deleted_at IS NULL",
                                    (row["user"],)).fetchone()[0]
        if row is None:
            limiter.fail()
            return fail(403, "bad_code", "That code is wrong or has expired. Make a new one on the server page.")
        return jsonify(token=token, device=device_id, user=row["user"], color=color, epoch=user["epoch"],
                       rev=user["rev"], bookmarks=count)

    @app.post("/api/v1/unpair")
    @device_route
    def unpair():
        with data.write() as con:
            con.execute("UPDATE devices SET revoked_at=?, token_hash=NULL WHERE id=?",
                        (database.now(), g.device["id"]))
        return jsonify(ok=True)

    @app.get("/api/v1/state")
    @device_route
    def api_state():
        with data.read() as con:
            u = database.get_user(con, g.device["user"])
            return jsonify(epoch=u["epoch"], rev=u["rev"], items=sync.state(con, u["name"]))

    @app.post("/api/v1/sync")
    @device_route
    def api_sync():
        b, d, t = body(), g.device, database.now()
        with data.read() as con:
            u = database.get_user(con, d["user"])
        cursor = b.get("cursor")
        if b.get("epoch") != u["epoch"] or (isinstance(cursor, int) and cursor > u["rev"]):
            return fail(409, "epoch", "The server was restored from an older copy.", epoch=u["epoch"])
        status = {k: v for k, v in (b.get("status") or {}).items() if k in ACTIVE_FIELDS}
        try:
            with data.write() as con:
                out = sync.run_sync(con, d["user"], d, b)
                con.execute("UPDATE devices SET last_seen=?, last_sync=?, cursor=?, status=? WHERE id=?",
                            (t, t, cursor, json.dumps(status)[:2000], d["id"]))
                sync.housekeeping(con, d["user"], t)
        except sync.MassDelete as e:
            return fail(409, "mass_delete", "This would remove a lot of bookmarks.",
                        count=e.count, total=e.total, sample=e.sample)
        except sync.Moved:
            return fail(409, "moved", "The server changed while preparing the upload.")
        return jsonify(out)

    @app.post("/api/v1/status")
    @device_route
    def api_status():
        status = {k: v for k, v in body().items() if k in ACTIVE_FIELDS}
        with data.write() as con:
            con.execute("UPDATE devices SET last_seen=?, status=? WHERE id=?",
                        (database.now(), json.dumps(status)[:2000], g.device["id"]))
        return jsonify(ok=True)

    # ---- admin page -------------------------------------------------------

    def web_route(fn):
        @functools.wraps(fn)
        def inner(*a, **k):
            user = request.headers.get("Ynh-User") or dev_user
            if not user or user == "-":
                return fail(401, "signed_out", "Sign in to YunoHost to open this page.")
            # A header no other site can send without permission stops forged requests.
            if request.method != "GET" and request.headers.get("X-Ribbon-Web") != "1":
                return fail(403, "forged", "Request refused.")
            data.ensure_user(user)
            g.user, g.admin = user, user == admin
            return fn(*a, **k)
        return inner

    def admin_route(fn):
        @functools.wraps(fn)
        @web_route
        def inner(*a, **k):
            if not g.admin:
                return fail(403, "not_admin", "Only the server administrator can do this.")
            return fn(*a, **k)
        return inner

    def result(value):
        return jsonify(value) if value is not None else fail(404, "gone", "That no longer exists.")

    def device_json(r):
        return {k: r[k] for k in ("id", "name", "browser", "color", "created_at", "last_seen", "last_sync",
                                  "revoked_at")} | {"status": json.loads(r["status"])}

    def op_json(r):
        return {k: r[k] for k in ("id", "at", "device", "kind", "label", "added", "changed", "removed",
                                  "conflicts", "undone_by")}

    def snap_json(r):
        return {k: r[k] for k in ("id", "at", "kind", "label", "device", "bookmarks", "folders", "pinned")}

    def totals(con, user):
        c = {(r[0], r[1]): r[2] for r in con.execute(
            "SELECT type, deleted_at IS NULL, COUNT(*) FROM items WHERE user=? AND parent IS NOT NULL GROUP BY 1,2",
            (user,))}
        return {"bookmarks": c.get(("bookmark", 1), 0), "folders": c.get(("folder", 1), 0),
                "trash": sum(n for (t, alive), n in c.items() if not alive and t != "separator")}

    @app.get("/web/overview")
    @web_route
    def overview():
        with data.read() as con:
            u = database.get_user(con, g.user)
            return jsonify(
                user=g.user, admin=g.admin, version=__version__, now=database.now(), rev=u["rev"],
                totals=totals(con, g.user), settings=database.user_settings(u),
                devices=[device_json(r) for r in con.execute(
                    "SELECT * FROM devices WHERE user=? AND revoked_at IS NULL ORDER BY created_at", (g.user,))],
                past_devices=[device_json(r) for r in con.execute(
                    "SELECT * FROM devices WHERE user=? AND revoked_at IS NOT NULL", (g.user,))],
                ops=[op_json(r) for r in con.execute(
                    "SELECT * FROM ops WHERE user=? ORDER BY id DESC LIMIT 6", (g.user,))],
                snapshots=[snap_json(r) for r in con.execute(
                    "SELECT * FROM snapshots WHERE user=? ORDER BY at DESC, id DESC", (g.user,))])

    @app.get("/web/items")
    @web_route
    def web_items():
        with data.read() as con:
            return jsonify(roots=ROOTS, items=sync.state(con, g.user))

    @app.post("/web/items/trash")
    @web_route
    def web_trash_items():
        with data.write() as con:
            return jsonify(sync.trash_items(con, g.user, [str(i) for i in body().get("ids", [])]))

    @app.get("/web/trash")
    @web_route
    def web_trash():
        with data.read() as con:
            rows = [dict(r) for r in con.execute(
                "SELECT id,type,parent,title,url,deleted_at,deleted_by FROM items"
                " WHERE user=? AND deleted_at IS NOT NULL AND type!='separator'", (g.user,))]
            names = {r["id"]: (r["title"], r["parent"]) for r in con.execute(
                "SELECT id,title,parent FROM items WHERE user=? AND type='folder'", (g.user,))}
        gone = {r["id"]: r for r in rows}
        counts, tops = {}, []
        for r in rows:
            # Things deleted together with their folder are shown as part of that folder.
            top, seen = r, set()
            while (p := gone.get(top["parent"])) and abs(p["deleted_at"] - top["deleted_at"]) < 1 and p["id"] not in seen:
                seen.add(top["id"])
                top = p
            if top is r:
                tops.append(r)
            elif r["type"] == "bookmark":
                counts[top["id"]] = counts.get(top["id"], 0) + 1
        for r in tops:
            path, p, seen = [], r["parent"], set()
            while p in names and p not in seen:
                seen.add(p)
                path.append(names[p][0])
                p = names[p][1]
            r["path"], r["contains"] = path[::-1], counts.get(r["id"], 0)
        tops.sort(key=lambda r: (-r["deleted_at"], r["title"]))
        return jsonify(items=tops)

    @app.post("/web/trash/restore")
    @web_route
    def web_trash_restore():
        with data.write() as con:
            return jsonify(sync.restore_from_trash(con, g.user, [str(i) for i in body().get("ids", [])]))

    @app.post("/web/trash/empty")
    @web_route
    def web_trash_empty():
        with data.write() as con:
            return jsonify(purged=sync.purge(con, g.user, database.now()))

    @app.get("/web/ops")
    @web_route
    def web_ops():
        before = request.args.get("before", type=int) or 1 << 60
        with data.read() as con:
            rows = con.execute("SELECT * FROM ops WHERE user=? AND id<? ORDER BY id DESC LIMIT 50",
                               (g.user, before)).fetchall()
        return jsonify(ops=[op_json(r) for r in rows], more=len(rows) == 50)

    @app.get("/web/ops/<int:op_id>")
    @web_route
    def web_op(op_id):
        with data.read() as con:
            r = con.execute("SELECT * FROM ops WHERE user=? AND id=?", (g.user, op_id)).fetchone()
        if r is None:
            return result(None)
        d = unpack(r["detail"])
        return jsonify(op=op_json(r), changes=[{"before": b, "after": a} for _, b, a in d["changes"][:300]],
                       total=len(d["changes"]), conflicts=d["conflicts"][:100])

    @app.post("/web/ops/<int:op_id>/undo")
    @web_route
    def web_undo(op_id):
        with data.write() as con:
            return result(sync.undo_op(con, g.user, op_id))

    @app.post("/web/snapshots")
    @web_route
    def web_snapshot():
        with data.write() as con:
            sid = snapshots.store(con, g.user, sync.state(con, g.user), database.now(), "manual",
                                  label=str(body().get("label") or "").strip()[:100], pinned=True)
        return jsonify(id=sid)

    @app.get("/web/snapshots/<int:sid>/compare")
    @web_route
    def web_compare(sid):
        with data.read() as con:
            items = snapshots.load(con, g.user, sid)
            if items is None:
                return result(None)
            d = snapshots.compare(sync.state(con, g.user), items)
        return jsonify({k: {"total": len(v), "items": v[:200]} for k, v in d.items()})

    @app.post("/web/snapshots/<int:sid>/restore")
    @web_route
    def web_restore(sid):
        with data.write() as con:
            return result(sync.restore_snapshot(con, g.user, sid))

    @app.post("/web/snapshots/<int:sid>")
    @web_route
    def web_snapshot_edit(sid):
        with data.write() as con:
            n = con.execute("UPDATE snapshots SET pinned=? WHERE id=? AND user=?",
                            (int(bool(body().get("pinned"))), sid, g.user)).rowcount
        return result({"ok": True} if n else None)

    @app.delete("/web/snapshots/<int:sid>")
    @web_route
    def web_snapshot_delete(sid):
        with data.write() as con:
            n = con.execute("DELETE FROM snapshots WHERE id=? AND user=?", (sid, g.user)).rowcount
        return result({"ok": True} if n else None)

    @app.get("/web/export")
    @web_route
    def web_export():
        sid, kind = request.args.get("snapshot", type=int), request.args.get("format", "html")
        with data.read() as con:
            items = snapshots.load(con, g.user, sid) if sid else sync.state(con, g.user)
        if items is None:
            return result(None)
        if kind == "json":
            text, mime = json.dumps({"ribbon": 1, "items": items}, ensure_ascii=False, indent=1), "application/json"
        else:
            kind, text, mime = "html", exchange.to_html(items), "text/html"
        name = f"bookmarks-{time.strftime('%Y-%m-%d', time.localtime(database.now()))}.{kind}"
        return Response(text, mimetype=mime, headers={"Content-Disposition": f'attachment; filename="{name}"'})

    @app.post("/web/import")
    @web_route
    def web_import():
        b = body()
        text = b.get("text")
        if not isinstance(text, str):
            raise sync.BadRequest("no file received")
        folder = exchange.new_id()
        if text.lstrip().startswith("{"):
            try:
                items = json.loads(text)["items"]
                for i in items:
                    sync.check_change({**i, "op": "put"})
            except (ValueError, KeyError, TypeError):
                raise sync.BadRequest("This file is not a Ribbon export.")
            top = {r: exchange.new_id() for r in ROOTS}
            ids = {i["id"]: exchange.new_id() for i in items} | top
            items = [{**i, "id": ids[i["id"]], "parent": ids.get(i["parent"], folder)} for i in items]
            used = {i["parent"] for i in items}
            items = [{"id": top[r], "type": "folder", "parent": folder, "title": title, "url": None,
                      "pos": exchange.pos_at(n)} for n, (r, title) in enumerate(ROOTS.items()) if top[r] in used] + items
        else:
            items = exchange.from_html(text, folder)
        n = sum(1 for i in items if i["type"] == "bookmark")
        if not n:
            raise sync.BadRequest("No bookmarks were found in this file.")
        with data.write() as con:
            tree = Tree(con, g.user)
            title = "Imported " + time.strftime("%Y-%m-%d", time.localtime(tree.now))
            tree.add(folder, "folder", "other", title, None, (tree.last_pos("other") or "0") + "V")
            for i in items:
                tree.add(i["id"], i["type"], i["parent"], i["title"], i["url"], i["pos"])
            tree.commit("import", label=str(b.get("name") or "")[:100], snapshot=True)
        return jsonify(bookmarks=n, folder=title)

    @app.post("/web/pair")
    @web_route
    def web_pair():
        code = "".join(secrets.choice(CODE_ALPHABET) for _ in range(8))
        t = database.now()
        with data.write() as con:
            con.execute("DELETE FROM pair_codes WHERE user=? OR expires_at<?", (g.user, t))
            con.execute("INSERT INTO pair_codes VALUES (?,?,?)", (sha(code), g.user, t + CODE_LIFETIME))
        return jsonify(code=f"{code[:4]}-{code[4:]}", expires_at=t + CODE_LIFETIME)

    @app.post("/web/devices/<device_id>")
    @web_route
    def web_device(device_id):
        name = str(body().get("name") or "").strip()[:60]
        if not name:
            raise sync.BadRequest("Enter a name.")
        with data.write() as con:
            n = con.execute("UPDATE devices SET name=? WHERE id=? AND user=?", (name, device_id, g.user)).rowcount
        return result({"ok": True} if n else None)

    @app.delete("/web/devices/<device_id>")
    @web_route
    def web_revoke(device_id):
        with data.write() as con:
            n = con.execute("UPDATE devices SET revoked_at=?, token_hash=NULL"
                            " WHERE id=? AND user=? AND revoked_at IS NULL",
                            (database.now(), device_id, g.user)).rowcount
        return result({"ok": True} if n else None)

    @app.post("/web/settings")
    @web_route
    def web_settings():
        b, clean = body(), {}
        limits = {"trash_days": (1, 3650), "daily_days": (2, 365), "weekly_weeks": (0, 520),
                  "guard_count": (1, 100000), "guard_percent": (1, 100)}
        for k, (lo, hi) in limits.items():
            if k in b:
                if not isinstance(b[k], int) or isinstance(b[k], bool) or not lo <= b[k] <= hi:
                    raise sync.BadRequest(f"Enter a number from {lo} to {hi}.")
                clean[k] = b[k]
        if "guard_on" in b:
            clean["guard_on"] = bool(b["guard_on"])
        with data.write() as con:
            s = database.user_settings(database.get_user(con, g.user)) | clean
            con.execute("UPDATE users SET settings=? WHERE name=?", (json.dumps(s), g.user))
            sync.housekeeping(con, g.user, database.now(), force=True)
        return jsonify(s)

    @app.get("/web/server")
    @admin_route
    def web_server():
        with data.read() as con:
            users = []
            for u in con.execute("SELECT * FROM users ORDER BY name").fetchall():
                d = con.execute("SELECT COUNT(*), MAX(last_sync) FROM devices WHERE user=? AND revoked_at IS NULL",
                                (u["name"],)).fetchone()
                s = con.execute("SELECT COUNT(*), COALESCE(SUM(LENGTH(data)),0) FROM snapshots WHERE user=?",
                                (u["name"],)).fetchone()
                users.append({"name": u["name"], "created_at": u["created_at"], "devices": d[0], "last_sync": d[1],
                              "snapshots": s[0], "snapshot_bytes": s[1], **totals(con, u["name"])})
        size = sum(p.stat().st_size for p in (Path(data.path + s) for s in ("", "-wal")) if p.exists())
        return jsonify(users=users, db_bytes=size, version=__version__)

    @app.delete("/web/server/users/<name>")
    @admin_route
    def web_user_delete(name):
        with data.write() as con:
            for t in ("items", "aliases", "devices", "pair_codes", "ops", "snapshots"):
                con.execute(f"DELETE FROM {t} WHERE user=?", (name,))
            n = con.execute("DELETE FROM users WHERE name=?", (name,)).rowcount
        return result({"ok": True} if n else None)

    # ---- files ------------------------------------------------------------

    @app.get("/web/extensions")
    @web_route
    def web_extensions():
        files = {p.name.split(".")[0].split("-")[1]: p.name for p in sorted(ext_dir.glob("ribbon-*"))
                 if p.is_file() and "webstore" not in p.name}
        store = {}
        store_file = HERE / "store.json"
        if store_file.exists():
            try:
                store = {k: v for k, v in json.loads(store_file.read_text()).items()
                         if k in ("chrome", "firefox") and isinstance(v, str) and v.strip()}
            except ValueError:
                pass
        return jsonify(files=files, store=store)

    @app.get("/extensions/<name>")
    def extension_file(name):
        mime = "application/x-xpinstall" if name.endswith(".xpi") else None
        return send_from_directory(ext_dir, name, mimetype=mime, max_age=0)

    @app.get("/healthz")
    def healthz():
        with data.read() as con:
            con.execute("SELECT 1 FROM users LIMIT 1").fetchone()
        return jsonify(ok=True, version=__version__)

    @app.get("/")
    @app.get("/static/<path:name>")
    def page(name="index.html"):
        r = send_from_directory(HERE / "static", name, max_age=0)
        r.headers["Content-Security-Policy"] = (
            "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; "
            "font-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'self'")
        return r

    return app
