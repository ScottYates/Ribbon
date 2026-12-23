"""Maintenance commands used by the YunoHost package.

  python3 -m ribbon.cli dump DB FILE        write a consistent copy of the database
  python3 -m ribbon.cli new-epoch DB        make every browser merge again after a restore
"""
import contextlib
import sqlite3
import sys

from .db import Database, new_epoch


def dump(db, target):
    with contextlib.closing(sqlite3.connect(db)) as src, contextlib.closing(sqlite3.connect(target)) as dst:
        src.backup(dst)


def renew(db):
    with Database(db).write() as con:
        for (name,) in con.execute("SELECT name FROM users").fetchall():
            con.execute("UPDATE users SET epoch=? WHERE name=?", (new_epoch(), name))


def main(argv):
    if argv[:1] == ["dump"] and len(argv) == 3:
        dump(*argv[1:])
    elif argv[:1] == ["new-epoch"] and len(argv) == 2:
        renew(argv[1])
    else:
        sys.exit(__doc__)


if __name__ == "__main__":
    main(sys.argv[1:])
