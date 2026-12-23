"""SQLite storage: schema, connections and small helpers."""
import contextlib
import json
import secrets
import sqlite3
import time

ROOTS = {
    "bar": "Bookmarks bar",
    "menu": "Bookmarks menu",
    "other": "Other bookmarks",
    "mobile": "Mobile bookmarks",
}

DEFAULT_SETTINGS = {
    "trash_days": 90,
    "daily_days": 30,
    "weekly_weeks": 26,
    "guard_on": True,
    "guard_count": 25,
    "guard_percent": 30,
}

SCHEMA = """
CREATE TABLE IF NOT EXISTS users (
  name TEXT PRIMARY KEY, epoch TEXT NOT NULL, rev INTEGER NOT NULL DEFAULT 0,
  min_rev INTEGER NOT NULL DEFAULT 0, settings TEXT NOT NULL DEFAULT '{}',
  created_at REAL NOT NULL, pruned_at REAL NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS items (
  user TEXT NOT NULL, id TEXT NOT NULL, parent TEXT, type TEXT NOT NULL,
  title TEXT NOT NULL DEFAULT '', url TEXT, pos TEXT NOT NULL DEFAULT '',
  rev INTEGER NOT NULL, meta TEXT NOT NULL DEFAULT '{}',
  created_at REAL NOT NULL, updated_at REAL NOT NULL,
  deleted_at REAL, deleted_by TEXT,
  PRIMARY KEY (user, id)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS items_rev ON items (user, rev);
CREATE TABLE IF NOT EXISTS aliases (
  user TEXT NOT NULL, alias TEXT NOT NULL, id TEXT NOT NULL, device TEXT,
  PRIMARY KEY (user, alias)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS devices (
  id TEXT PRIMARY KEY, user TEXT NOT NULL, name TEXT NOT NULL, browser TEXT NOT NULL,
  color INTEGER NOT NULL DEFAULT 0, token_hash TEXT UNIQUE, created_at REAL NOT NULL,
  last_seen REAL, last_sync REAL, cursor INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT '{}', revoked_at REAL
);
CREATE INDEX IF NOT EXISTS devices_user ON devices (user);
CREATE TABLE IF NOT EXISTS pair_codes (
  code_hash TEXT PRIMARY KEY, user TEXT NOT NULL, expires_at REAL NOT NULL
);
CREATE TABLE IF NOT EXISTS ops (
  id INTEGER PRIMARY KEY AUTOINCREMENT, user TEXT NOT NULL, rev INTEGER NOT NULL,
  at REAL NOT NULL, device TEXT, kind TEXT NOT NULL, label TEXT NOT NULL DEFAULT '',
  added INTEGER NOT NULL, changed INTEGER NOT NULL, removed INTEGER NOT NULL,
  conflicts INTEGER NOT NULL DEFAULT 0, detail BLOB NOT NULL, undone_by INTEGER
);
CREATE INDEX IF NOT EXISTS ops_user ON ops (user, id);
CREATE TABLE IF NOT EXISTS snapshots (
  id INTEGER PRIMARY KEY AUTOINCREMENT, user TEXT NOT NULL, at REAL NOT NULL,
  kind TEXT NOT NULL, label TEXT NOT NULL DEFAULT '', device TEXT,
  bookmarks INTEGER NOT NULL, folders INTEGER NOT NULL, hash TEXT NOT NULL,
  data BLOB NOT NULL, pinned INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS snapshots_user ON snapshots (user, at);
"""


def now():
    """Current time. Tests replace this to move the clock."""
    return time.time()


def new_epoch():
    return secrets.token_hex(8)


class Database:
    def __init__(self, path):
        self.path = str(path)
        with contextlib.closing(self.connect()) as con:
            con.execute("PRAGMA journal_mode=WAL")
            con.executescript(SCHEMA)
            con.execute("PRAGMA user_version=1")

    def connect(self):
        con = sqlite3.connect(self.path, timeout=30, isolation_level=None)
        con.row_factory = sqlite3.Row
        con.execute("PRAGMA synchronous=NORMAL")
        return con

    @contextlib.contextmanager
    def write(self):
        """One serialised write transaction, rolled back on any exception."""
        con = self.connect()
        try:
            con.execute("BEGIN IMMEDIATE")
            yield con
            con.execute("COMMIT")
        except BaseException:
            if con.in_transaction:
                con.execute("ROLLBACK")
            raise
        finally:
            con.close()

    @contextlib.contextmanager
    def read(self):
        con = self.connect()
        try:
            con.execute("BEGIN")
            yield con
        finally:
            if con.in_transaction:
                con.execute("ROLLBACK")
            con.close()

    def ensure_user(self, name):
        with self.read() as con:
            if con.execute("SELECT 1 FROM users WHERE name=?", (name,)).fetchone():
                return
        with self.write() as con:
            t = now()
            cur = con.execute(
                "INSERT OR IGNORE INTO users (name, epoch, created_at) VALUES (?,?,?)",
                (name, new_epoch(), t),
            )
            if cur.rowcount:
                con.executemany(
                    "INSERT INTO items (user,id,parent,type,title,pos,rev,created_at,updated_at)"
                    " VALUES (?,?,NULL,'folder',?,?,0,?,?)",
                    [(name, rid, title, str(i), t, t) for i, (rid, title) in enumerate(ROOTS.items())],
                )


def get_user(con, name):
    return con.execute("SELECT * FROM users WHERE name=?", (name,)).fetchone()


def user_settings(row):
    return {**DEFAULT_SETTINGS, **json.loads(row["settings"])}
