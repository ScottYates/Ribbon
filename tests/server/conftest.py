import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).parents[2] / "server"))
from ribbon import db as database  # noqa: E402
from ribbon.app import create_app  # noqa: E402

DAY = 86400


class Clock:
    def __init__(self):
        self.t = 1_800_000_000.0

    def __call__(self):
        return self.t

    def forward(self, days=0, seconds=0):
        self.t += days * DAY + seconds


@pytest.fixture
def clock(monkeypatch):
    c = Clock()
    monkeypatch.setattr(database, "now", c)
    return c


@pytest.fixture
def app(tmp_path, clock):
    (tmp_path / "ext").mkdir()
    return create_app(tmp_path / "ribbon.db", admin="scott", ext_dir=tmp_path / "ext")


class Web:
    """The admin page as one signed-in YunoHost user."""

    def __init__(self, app, user="scott"):
        self.c, self.h = app.test_client(), {"Ynh-User": user, "X-Ribbon-Web": "1"}

    def get(self, path, status=200):
        r = self.c.get("/web/" + path, headers=self.h)
        assert r.status_code == status, r.get_data(as_text=True)
        return r.get_json() if r.is_json else r.get_data(as_text=True)

    def post(self, path, json=None, status=200):
        r = self.c.post("/web/" + path, json=json or {}, headers=self.h)
        assert r.status_code == status, r.get_data(as_text=True)
        return r.get_json()

    def delete(self, path, status=200):
        r = self.c.delete("/web/" + path, headers=self.h)
        assert r.status_code == status
        return r.get_json()

    def titles(self):
        return sorted(i["title"] for i in self.get("items")["items"])


class Device:
    """Raw API client: sends exactly the changes a test gives it."""

    def __init__(self, app, web, name="Laptop"):
        self.c = app.test_client()
        r = self.c.post("/api/v1/pair", json={"code": web.post("pair")["code"], "name": name, "browser": "chrome"})
        assert r.status_code == 200
        self.info = r.get_json()
        self.h = {"X-Ribbon-Token": self.info["token"]}
        self.epoch, self.cursor = self.info["epoch"], self.info["rev"]

    def raw(self, changes=(), **extra):
        return self.c.post("/api/v1/sync", headers=self.h,
                           json={"epoch": self.epoch, "cursor": self.cursor, "changes": list(changes), **extra})

    def sync(self, *changes, **extra):
        r = self.raw(changes, **extra)
        assert r.status_code == 200, r.get_data(as_text=True)
        out = r.get_json()
        if extra.get("receive", True):
            self.cursor = out["rev"]
        return out


def bm(id_, title="T", url=None, parent="bar", pos="V", new=True, **kw):
    return {"op": "put", "id": id_, "type": "bookmark", "title": title, "url": url or f"https://x.test/{id_}",
            "parent": parent, "pos": pos, "new": new, "fields": [], **kw}


def folder(id_, title="F", parent="bar", pos="V", new=True, **kw):
    return {"op": "put", "id": id_, "type": "folder", "title": title, "url": None, "parent": parent, "pos": pos,
            "new": new, "fields": [], **kw}


def rm(id_, **kw):
    return {"op": "del", "id": id_, **kw}


@pytest.fixture
def web(app):
    return Web(app)


@pytest.fixture
def pair2(app, web):
    return Device(app, web, "A"), Device(app, web, "B")
