"""Server-side backups: storing, thinning, comparing and restoring."""
import datetime
import hashlib
import json

DAY = 86400


def digest(items):
    rows = sorted([i["id"], i["parent"], i["type"], i["title"], i["url"], i["pos"]] for i in items)
    return hashlib.sha256(json.dumps(rows).encode()).hexdigest()


def store(con, user, items, at, kind, label="", device=None, pinned=False):
    """Save a snapshot. An unchanged tree reuses the latest snapshot."""
    from .tree import pack
    h = digest(items)
    last = con.execute("SELECT id, hash, pinned FROM snapshots WHERE user=? ORDER BY at DESC, id DESC LIMIT 1",
                       (user,)).fetchone()
    if last and last["hash"] == h and kind != "manual":
        return last["id"]
    if not items and kind != "manual":
        return None
    return con.execute(
        "INSERT INTO snapshots (user,at,kind,label,device,bookmarks,folders,hash,data,pinned)"
        " VALUES (?,?,?,?,?,?,?,?,?,?)",
        (user, at, kind, label, device,
         sum(1 for i in items if i["type"] == "bookmark"),
         sum(1 for i in items if i["type"] == "folder"), h, pack(items), int(pinned)),
    ).lastrowid


def _day(at):
    return datetime.datetime.fromtimestamp(at).date()


def daily_due(con, user, at):
    """True if no snapshot was taken yet today."""
    last = con.execute("SELECT MAX(at) FROM snapshots WHERE user=?", (user,)).fetchone()[0]
    return last is None or _day(last) < _day(at)


def thin(con, user, at, settings):
    """Keep everything for 2 days, then one a day, then one a week."""
    keep_days, keep_weeks = settings["daily_days"], settings["weekly_weeks"]
    seen, drop = set(), []
    for s in con.execute("SELECT id, at FROM snapshots WHERE user=? AND pinned=0 AND kind!='manual'"
                         " ORDER BY at DESC, id DESC", (user,)):
        age = (at - s["at"]) / DAY
        if age <= 2:
            continue
        if age <= keep_days:
            bucket = ("day", _day(s["at"]))
        elif age <= keep_days + keep_weeks * 7:
            bucket = ("week", tuple(_day(s["at"]).isocalendar())[:2])
        else:
            bucket = None
        if bucket is None or bucket in seen:
            drop.append((s["id"],))
        seen.add(bucket)
    con.executemany("DELETE FROM snapshots WHERE id=?", drop)
    return len(drop)


def load(con, user, snap_id):
    from .tree import unpack
    row = con.execute("SELECT data FROM snapshots WHERE user=? AND id=?", (user, snap_id)).fetchone()
    return unpack(row["data"]) if row else None


def compare(old, new):
    """Changes needed to go from one list of items to another."""
    a, b = {i["id"]: i for i in old}, {i["id"]: i for i in new}
    return {
        "added": [b[i] for i in b if i not in a],
        "removed": [a[i] for i in a if i not in b],
        "changed": [{"before": a[i], "after": b[i]} for i in b if i in a
                    and any(a[i][f] != b[i][f] for f in ("title", "url", "parent"))],
    }
