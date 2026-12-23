"""Sync rules: applying a browser's changes, restoring, undoing, purging."""
import json

from . import snapshots
from .db import ROOTS
from .tree import FIELDS, ID_RE, POS_RE, Tree, live, norm_url, public, unpack

TYPES = ("folder", "bookmark", "separator")
MAX_TEXT = 200_000


class BadRequest(Exception):
    pass


class MassDelete(Exception):
    def __init__(self, count, total, sample):
        super().__init__(count)
        self.count, self.total, self.sample = count, total, sample


class Moved(Exception):
    """The server changed after the browser prepared an overwrite."""


def check_change(c):
    if not isinstance(c, dict) or not isinstance(c.get("id"), str) or not ID_RE.match(c["id"]):
        raise BadRequest("invalid item id")
    if c.get("op") == "del":
        return
    if c.get("op") != "put" or c.get("type") not in TYPES:
        raise BadRequest("invalid change")
    if not isinstance(c.get("title"), str) or len(c["title"]) > MAX_TEXT:
        raise BadRequest("invalid title")
    if not isinstance(c.get("pos"), str) or not POS_RE.match(c["pos"]):
        raise BadRequest("invalid position")
    if not isinstance(c.get("parent"), str):
        raise BadRequest("invalid parent")
    url = c.get("url")
    if c["type"] == "bookmark":
        if not isinstance(url, str) or not url or len(url) > MAX_TEXT:
            raise BadRequest("invalid url")
    elif url is not None:
        raise BadRequest("only bookmarks have a url")
    fields = c.get("fields", [])
    if not isinstance(fields, list) or any(f not in FIELDS for f in fields):
        raise BadRequest("invalid fields")


def _parents_first(puts):
    by_id = {c["id"]: c for c in puts}
    done, out = set(), []
    for c in puts:
        chain = []
        while c and c["id"] not in done:
            done.add(c["id"])
            chain.append(c)
            c = by_id.get(c["parent"])
        out.extend(reversed(chain))
    return out


def apply_changes(tree, changes, cursor, device, offset=0.0, force=False):
    """Apply a browser's changes to the tree. Returns {client id: server id}."""
    con, user = tree.con, tree.user
    aliases, claimed = {}, set()
    known = {}
    for r in con.execute("SELECT alias, id, device FROM aliases WHERE user=?", (user,)):
        known[r["alias"]] = r["id"]
        if r["device"] == device:
            claimed.add(r["id"])

    def resolve(item_id):
        return known.get(item_id, item_id)

    def stamp(c):
        at = c.get("at")
        return min(at / 1000 + offset, tree.now) if isinstance(at, (int, float)) else tree.now

    def unseen(item, field):
        """Did another browser change this field after this one last looked?"""
        m = item["meta"].get(field)
        return bool(m and m[0] > cursor and m[2] != device)

    def note(item, field, kept, lost, why):
        tree.conflicts.append({"id": item["id"], "title": item["title"], "field": field,
                               "kept": kept, "lost": lost, "why": why})

    siblings = {}
    for i in tree.items.values():
        if live(i) and i["parent"] is not None:
            siblings.setdefault(i["parent"], []).append(i)

    def twin(c, parent):
        for s in siblings.get(parent, ()):
            if (s["type"] == c["type"] and s["id"] not in claimed and live(s) and unseen(s, "parent")
                    and s["parent"] == parent
                    and (norm_url(s["url"]) == norm_url(c["url"]) if c["type"] == "bookmark"
                         else s["title"] == c["title"])):
                return s
        return None

    puts = _parents_first([c for c in changes if c["op"] == "put"])
    for c in puts:
        parent = resolve(c["parent"])
        folder = tree.items.get(parent)
        if folder is None or folder["type"] != "folder":
            parent = "other"
        if c["id"] in ROOTS:
            continue
        if c.get("new") and c["id"] in known:
            aliases[c["id"]] = known[c["id"]]
            tree.touch(known[c["id"]])
            continue
        item_id, at = resolve(c["id"]), stamp(c)
        item = tree.items.get(item_id)

        if item is None:
            same = None if force or c["type"] == "separator" else twin(c, parent)
            if same:
                aliases[c["id"]] = known[c["id"]] = same["id"]
                claimed.add(same["id"])
                con.execute("INSERT OR REPLACE INTO aliases VALUES (?,?,?,?)", (user, c["id"], same["id"], device))
                tree.touch(same["id"])
                continue
            tree.add(item_id, c["type"], parent, c["title"], c["url"], c["pos"], at, device)
            continue

        fields = set(c.get("fields") or ())
        if not live(item):
            if c.get("new") and not force:
                tree.touch(item_id)     # a retry of something since deleted elsewhere
                continue
            if not (force or c.get("restore") or fields & {"title", "url", "parent"}):
                tree.touch(item_id)     # only its position shifted: stay deleted
                continue
            tree.revive(item_id)
            note(item, None, "kept", "deleted", "edited here, deleted elsewhere")
        tree.touch(item_id)
        if c.get("new") or force or c.get("restore"):
            fields = set(FIELDS)
        if item["type"] != "bookmark":
            fields.discard("url")

        def wins(field, value):
            if item[field] == value:
                return False
            if force or not unseen(item, field):
                return True
            theirs = item["meta"][field]
            if at > theirs[1]:
                note(item, field, value, item[field], "edited in two browsers")
                return True
            note(item, field, item[field], value, "edited in two browsers")
            return False

        for f in ("title", "url"):
            if f in fields and wins(f, c[f]):
                tree.set_field(item_id, f, c[f], at, device)
        if "parent" in fields and item["parent"] != parent:
            if tree.is_inside(parent, item_id):
                if not force:
                    note(item, "parent", item["parent"], parent, "folders would contain each other")
                    continue
                tree.set_field(parent, "parent", "other", at, device)
            if not wins("parent", parent):
                continue
            tree.set_field(item_id, "parent", parent, at, device)
            tree.set_field(item_id, "pos", c["pos"], at, device)
        elif "pos" in fields and wins("pos", c["pos"]):
            tree.set_field(item_id, "pos", c["pos"], at, device)

    for c in changes:
        if c["op"] != "del" or c["id"] in ROOTS:
            continue
        item = tree.items.get(resolve(c["id"]))
        if not live(item):
            continue
        if not force and item["type"] != "folder" and any(unseen(item, f) for f in ("title", "url", "parent")):
            note(item, None, "kept", "deleted", "deleted here, edited elsewhere")
            tree.touch(item["id"])
            continue
        tree.remove(item["id"], device)
        tree.touch(item["id"])
    return aliases


def guard(tree):
    """Refuse a sync that would remove an unusually large share of the tree."""
    s = tree.settings
    if not s["guard_on"]:
        return
    gone = [b for _, b, a in tree.diff() if a is None]
    total = len(tree.original())
    if len(gone) >= s["guard_count"] or (len(gone) >= 5 and len(gone) * 100 >= s["guard_percent"] * total):
        titles = [b["title"] or b["url"] for b in gone if b["type"] == "bookmark"]
        raise MassDelete(len(gone), total, titles[:5])


def run_sync(con, user, device, body):
    """One sync request from a browser, inside a write transaction."""
    changes = body.get("changes") or []
    cursor = body.get("cursor")
    if not isinstance(changes, list) or not isinstance(cursor, int) or isinstance(cursor, bool):
        raise BadRequest("invalid request")
    for c in changes:
        check_change(c)
    from . import db as database
    row = database.get_user(con, user)
    out = {"aliases": {}, "op": None}
    overwrite = body.get("mode") == "overwrite"
    if overwrite and body.get("expect_rev") != row["rev"]:
        raise Moved()
    if changes:
        tree = Tree(con, user)
        sent = body.get("now")
        offset = tree.now - sent / 1000 if isinstance(sent, (int, float)) else 0.0
        out["aliases"] = apply_changes(tree, changes, cursor, device["id"], offset, force=overwrite)
        tree.settle()
        if not overwrite and not body.get("confirm"):
            guard(tree)
        label = f"Upload from {device['name']}" if overwrite else f"Sync from {device['name']}"
        out["op"] = tree.commit("upload" if overwrite else "sync", device["id"], label, snapshot=overwrite)
        row = database.get_user(con, user)
    full = cursor < row["min_rev"] or cursor == 0
    out.update(rev=row["rev"], epoch=row["epoch"], full=full, items=[])
    s = database.user_settings(row)
    out["guard"] = {k: s[k] for k in ("guard_on", "guard_count", "guard_percent")}
    if body.get("receive", True):
        out["items"] = state(con, user) if full else [
            public(r) for r in con.execute("SELECT * FROM items WHERE user=? AND rev>?", (user, cursor))
            if r["id"] not in ROOTS]
    return out


def state(con, user):
    return [public(r) for r in con.execute(
        "SELECT * FROM items WHERE user=? AND deleted_at IS NULL AND parent IS NOT NULL", (user,))]


def replace_with(tree, items, device=None):
    """Make the live tree equal to a list of public items."""
    wanted = {i["id"]: i for i in items if i["id"] not in ROOTS}
    for item in tree.live_items():
        if item["id"] not in wanted:
            tree.remove(item["id"], device)
    for item_id, i in wanted.items():
        if item_id not in tree.items:
            tree.add(item_id, i["type"], i["parent"], i["title"], i["url"], i["pos"], device=device)
            continue
        tree.revive(item_id)
        for f in FIELDS:
            tree.set_field(item_id, f, i[f], device=device)


def restore_snapshot(con, user, snap_id):
    items = snapshots.load(con, user, snap_id)
    if items is None:
        return None
    tree = Tree(con, user)
    at = con.execute("SELECT at FROM snapshots WHERE id=?", (snap_id,)).fetchone()["at"]
    replace_with(tree, items)
    return {"op": tree.commit("restore", label=json.dumps({"snapshot": snap_id, "at": at}), snapshot=True)}


def undo_op(con, user, op_id):
    """Reverse one recorded change, leaving anything edited since alone."""
    row = con.execute("SELECT * FROM ops WHERE user=? AND id=?", (user, op_id)).fetchone()
    if row is None or row["undone_by"]:
        return None
    tree = Tree(con, user)
    for item_id, before, after in unpack(row["detail"])["changes"]:
        item = tree.items.get(item_id)
        if before is None:
            if live(item):
                tree.remove(item_id)
        elif item is None:
            tree.add(item_id, before["type"], before["parent"], before["title"], before["url"], before["pos"])
        elif after is None:
            tree.revive(item_id)
        else:
            for f in FIELDS:
                if item[f] == after[f]:
                    tree.set_field(item_id, f, before[f])
    new = tree.commit("undo", label=json.dumps({"op": op_id, "label": row["label"]}), snapshot=True)
    con.execute("UPDATE ops SET undone_by=? WHERE id=?", (new or op_id, op_id))
    return {"op": new}


def restore_from_trash(con, user, ids):
    """Bring items back. A folder returns with everything deleted alongside it."""
    tree = Tree(con, user)
    by_parent = {}
    for i in tree.items.values():
        by_parent.setdefault(i["parent"], []).append(i)
    stack = [i for i in ids if i in tree.items and not live(tree.items[i])]
    while stack:
        item = tree.items[stack.pop()]
        when = item["deleted_at"]
        if live(item):
            continue
        tree.revive(item["id"])
        if item["type"] == "folder":
            stack += [c["id"] for c in by_parent.get(item["id"], ())
                      if not live(c) and abs(c["deleted_at"] - when) < 1]
    return {"op": tree.commit("trash_restore", label="Restored from trash")}


def trash_items(con, user, ids):
    tree = Tree(con, user)
    index, stack = tree.children(), [i for i in ids if i in tree.items]
    while stack:
        item_id = stack.pop()
        tree.remove(item_id)
        stack += [c["id"] for c in index.get(item_id, ())]
    return {"op": tree.commit("web_delete", label="Deleted on the admin page")}


def purge(con, user, older_than):
    """Forget deleted items for good and remember how far that reaches."""
    top = con.execute("SELECT MAX(rev) FROM items WHERE user=? AND deleted_at IS NOT NULL AND deleted_at<=?",
                      (user, older_than)).fetchone()[0]
    if top is None:
        return 0
    n = con.execute("DELETE FROM items WHERE user=? AND deleted_at IS NOT NULL AND deleted_at<=?",
                    (user, older_than)).rowcount
    con.execute("DELETE FROM aliases WHERE user=? AND id NOT IN (SELECT id FROM items WHERE user=?)", (user, user))
    con.execute("UPDATE users SET min_rev=MAX(min_rev,?) WHERE name=?", (top, user))
    return n


def housekeeping(con, user, at, force=False):
    """Daily clean-up of old trash, activity and snapshots."""
    from . import db as database
    row = database.get_user(con, user)
    if not force and at - row["pruned_at"] < 86400:
        return
    s = database.user_settings(row)
    purge(con, user, at - s["trash_days"] * 86400)
    con.execute("DELETE FROM ops WHERE user=? AND at<?", (user, at - s["trash_days"] * 86400))
    con.execute("DELETE FROM pair_codes WHERE expires_at<?", (at,))
    snapshots.thin(con, user, at, s)
    con.execute("UPDATE users SET pruned_at=? WHERE name=?", (at, user))
