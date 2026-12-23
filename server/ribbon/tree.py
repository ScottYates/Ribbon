"""One user's bookmark tree, loaded for a single write transaction.

Every change to bookmarks goes through Tree so that revisions, the activity
record, snapshots and structural rules are applied the same way for syncs,
restores, imports and undo.
"""
import gzip
import json
import re

from . import db as database
from . import snapshots
from .db import ROOTS

FIELDS = ("parent", "title", "url", "pos")
ID_RE = re.compile(r"^[A-Za-z0-9_-]{6,64}$")
POS_RE = re.compile(r"^[0-9A-Za-z]{1,1000}$")
URL_RE = re.compile(r"^([A-Za-z][A-Za-z0-9+.-]*://)([^/?#]*)(.*)$", re.S)

# A sync this large gets its own snapshot even if one was already taken today.
BIG_REMOVE = 10
BIG_CHANGE = 50


def norm_url(url):
    """URL form used to decide whether two bookmarks are the same."""
    m = URL_RE.match(url or "")
    if not m:
        return url or ""
    rest = m.group(3)
    return m.group(1).lower() + m.group(2).lower() + (rest if rest not in ("", "/") else "/")


def pack(value):
    return gzip.compress(json.dumps(value, ensure_ascii=False, separators=(",", ":")).encode(), 6, mtime=0)


def unpack(blob):
    return json.loads(gzip.decompress(blob))


def public(item):
    return {
        "id": item["id"], "type": item["type"], "parent": item["parent"], "title": item["title"],
        "url": item["url"], "pos": item["pos"], "deleted": item["deleted_at"] is not None,
    }


def live(item):
    return item is not None and item["deleted_at"] is None


class Tree:
    def __init__(self, con, user):
        self.con = con
        self.user = user
        self.row = database.get_user(con, user)
        self.settings = database.user_settings(self.row)
        self.items = {}
        for r in con.execute("SELECT * FROM items WHERE user=?", (user,)):
            item = dict(r)
            item["meta"] = json.loads(item["meta"])
            self.items[item["id"]] = item
        self.rev = self.row["rev"] + 1
        self.before = {}
        self.touched = set()
        self.conflicts = []
        self.now = database.now()

    # reading

    def children(self):
        index = {}
        for item in self.items.values():
            if item["parent"] is not None and live(item):
                index.setdefault(item["parent"], []).append(item)
        for group in index.values():
            group.sort(key=lambda i: (i["pos"], i["id"]))
        return index

    def live_items(self):
        return [i for i in self.items.values() if live(i) and i["id"] not in ROOTS]

    def is_inside(self, item_id, folder_id):
        """True if item_id is folder_id or sits anywhere below it."""
        seen = set()
        while item_id is not None and item_id not in seen:
            if item_id == folder_id:
                return True
            seen.add(item_id)
            item = self.items.get(item_id)
            item_id = item["parent"] if item else None
        return False

    def last_pos(self, parent):
        group = [i["pos"] for i in self.items.values() if i["parent"] == parent and live(i)]
        return max(group, default="")

    # writing

    def touch(self, item_id):
        """Send this item to every browser again, changed or not."""
        if item_id not in ROOTS:
            self.touched.add(item_id)

    def _edit(self, item_id):
        if item_id not in self.before:
            item = self.items.get(item_id)
            self.before[item_id] = {**item, "meta": dict(item["meta"])} if item else None
        self.touched.add(item_id)

    def set_field(self, item_id, field, value, at=None, device=None):
        item = self.items[item_id]
        if item[field] == value:
            return
        self._edit(item_id)
        item[field] = value
        item["meta"][field] = [self.rev, at or self.now, device]

    def add(self, item_id, type_, parent, title, url, pos, at=None, device=None):
        self._edit(item_id)
        stamp = [self.rev, at or self.now, device]
        self.items[item_id] = {
            "user": self.user, "id": item_id, "parent": parent, "type": type_, "title": title,
            "url": url, "pos": pos, "rev": self.rev, "meta": {f: list(stamp) for f in FIELDS},
            "created_at": self.now, "updated_at": self.now, "deleted_at": None, "deleted_by": None,
        }

    def remove(self, item_id, device=None):
        item = self.items[item_id]
        if live(item) and item_id not in ROOTS:
            self._edit(item_id)
            item["deleted_at"], item["deleted_by"] = self.now, device

    def revive(self, item_id):
        item = self.items[item_id]
        if not live(item):
            self._edit(item_id)
            item["deleted_at"] = item["deleted_by"] = None

    def settle(self):
        """Repair structure: every live item ends up inside a live folder."""
        safe = set(ROOTS)
        for item_id in list(self.items):
            chain, seen = [], set()
            cur = item_id
            while cur not in safe:
                if cur in seen or cur not in self.items or (chain and self.items[cur]["type"] != "folder"):
                    self.set_field(chain[-1], "parent", "other")
                    break
                seen.add(cur)
                chain.append(cur)
                cur = self.items[cur]["parent"]
            safe.update(chain)
        for item in list(self.items.values()):
            if live(item):
                parent = item["parent"]
                while parent is not None and not live(self.items[parent]):
                    self.revive(parent)
                    parent = self.items[parent]["parent"]

    def diff(self):
        """What this transaction did: [(id, before, after)] with public items."""
        out = []
        for item_id, old in self.before.items():
            new = self.items[item_id]
            was, is_ = live(old), live(new)
            if not was and not is_:
                continue
            if was and is_ and all(old[f] == new[f] for f in FIELDS):
                continue
            out.append((item_id, public(old) if was else None, public(new) if is_ else None))
        return out

    def original(self):
        """Public form of the live tree as it was before this transaction."""
        out = []
        for item_id, item in self.items.items():
            old = self.before.get(item_id, item)
            if live(old) and item_id not in ROOTS:
                out.append(public(old))
        return out

    def commit(self, kind, device=None, label="", snapshot=False):
        """Write everything. Returns the op id, or None if nothing changed."""
        self.settle()
        changes = self.diff()
        added = sum(1 for _, b, _a in changes if b is None)
        removed = sum(1 for _, _b, a in changes if a is None)
        op_id = None
        if changes:
            big = removed >= BIG_REMOVE or len(changes) >= BIG_CHANGE
            if snapshot or big or snapshots.daily_due(self.con, self.user, self.now):
                snapshots.store(
                    self.con, self.user, self.original(), self.now,
                    kind="before" if (snapshot or big) else "daily",
                    label=label if (snapshot or big) else "", device=device,
                )
            op_id = self.con.execute(
                "INSERT INTO ops (user,rev,at,device,kind,label,added,changed,removed,conflicts,detail)"
                " VALUES (?,?,?,?,?,?,?,?,?,?,?)",
                (self.user, self.rev, self.now, device, kind, label, added,
                 len(changes) - added - removed, removed, len(self.conflicts),
                 pack({"changes": changes, "conflicts": self.conflicts})),
            ).lastrowid
        if self.touched:
            rows = []
            changed = {c[0] for c in changes}
            for item_id in self.touched:
                i = self.items[item_id]
                i["rev"] = self.rev
                if item_id in changed:
                    i["updated_at"] = self.now
                rows.append((self.user, i["id"], i["parent"], i["type"], i["title"], i["url"], i["pos"],
                             self.rev, json.dumps(i["meta"]), i["created_at"], i["updated_at"],
                             i["deleted_at"], i["deleted_by"]))
            self.con.executemany(
                "INSERT OR REPLACE INTO items (user,id,parent,type,title,url,pos,rev,meta,created_at,"
                "updated_at,deleted_at,deleted_by) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)", rows)
            self.con.execute("UPDATE users SET rev=? WHERE name=?", (self.rev, self.user))
        return op_id
