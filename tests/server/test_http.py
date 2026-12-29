"""Pairing, access control, settings, maintenance."""
import sqlite3

from conftest import Device, Web, bm
from ribbon import cli


def test_pairing_code_works_once_and_expires(app, web, clock):
    c = app.test_client()
    code = web.post("pair")["code"]
    assert c.post("/api/v1/pair", json={"code": code.lower().replace("-", " ")}).status_code == 200
    assert c.post("/api/v1/pair", json={"code": code}).status_code == 403
    code = web.post("pair")["code"]
    clock.forward(seconds=601)
    assert c.post("/api/v1/pair", json={"code": code}).status_code == 403


def test_guessing_codes_is_slowed(app, web):
    c = app.test_client()
    for _ in range(20):
        assert c.post("/api/v1/pair", json={"code": "WRONG"}).status_code == 403
    assert c.post("/api/v1/pair", json={"code": web.post("pair")["code"]}).status_code == 429


def test_revoked_browser_is_locked_out(app, web):
    a = Device(app, web)
    web.delete("devices/" + a.info["device"])
    assert a.raw().status_code == 401
    assert a.c.get("/api/v1/state", headers=a.h).status_code == 401


def test_token_is_not_stored_in_the_clear(app, web):
    a = Device(app, web)
    dump = "\n".join(sqlite3.connect(app.ribbon_db.path).iterdump())
    assert a.info["token"] not in dump


def test_sso_header_does_not_open_the_api(app):
    c = app.test_client()
    assert c.get("/api/v1/state", headers={"Ynh-User": "scott"}).status_code == 401
    assert c.post("/api/v1/sync", json={}).status_code == 401


def test_token_does_not_open_the_admin_page(app, web):
    a = Device(app, web)
    assert a.c.get("/web/overview", headers=a.h).status_code == 401


def test_forged_cross_site_request_is_refused(app):
    r = app.test_client().post("/web/trash/empty", json={}, headers={"Ynh-User": "scott"})
    assert r.status_code == 403


def test_server_page_is_admin_only(app, web):
    Device(app, web).sync(bm("aaaaaa"))
    Web(app, "frances").get("server", status=403)
    Web(app, "frances").delete("server/users/scott", status=403)
    s = web.get("server")
    assert {u["name"] for u in s["users"]} >= {"scott"} and s["db_bytes"] > 0
    assert "aaaaaa" not in str(s)
    web.delete("server/users/scott")
    assert web.titles() == []


def test_settings_are_checked(web):
    web.post("settings", {"trash_days": 0}, status=400)
    web.post("settings", {"guard_percent": "a"}, status=400)
    assert web.post("settings", {"trash_days": 7})["trash_days"] == 7


def test_cors_allows_extensions_but_not_on_admin(app):
    c = app.test_client()
    r = c.options("/api/v1/sync", headers={"Origin": "chrome-extension://x"})
    assert r.status_code == 200 and r.headers["Access-Control-Allow-Origin"] == "*"
    assert "Access-Control-Allow-Origin" not in c.get("/web/overview").headers


def test_dump_is_usable_and_new_epoch_forces_merge(app, web, tmp_path):
    a = Device(app, web)
    a.sync(bm("aaaaaa"))
    cli.main(["dump", app.ribbon_db.path, str(tmp_path / "copy.db")])
    con = sqlite3.connect(tmp_path / "copy.db")
    assert con.execute("SELECT COUNT(*) FROM items WHERE id='aaaaaa'").fetchone()[0] == 1
    cli.main(["new-epoch", app.ribbon_db.path])
    assert a.raw().get_json()["error"] == "epoch"


def test_bad_bodies(app, web):
    a = Device(app, web)
    for payload in ("nope", "[]", '{"cursor":"x"}'):
        r = a.c.post("/api/v1/sync", data=payload, headers={**a.h, "Content-Type": "application/json"})
        assert r.status_code in (400, 409)


def test_extensions_endpoint_reports_files_and_store(web):
    r = web.get("extensions")
    assert set(r) == {"files", "store"}
    # store.json ships with empty values, which are filtered out.
    assert r["store"] == {}
