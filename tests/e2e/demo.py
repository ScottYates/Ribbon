"""Fill a database with example data, for looking at the admin page: demo.py DB"""
import sys
import time
from pathlib import Path

sys.path[:0] = [str(Path(__file__).parents[1] / "server"), str(Path(__file__).parents[2] / "server")]
from conftest import Device, Web, bm, folder, rm  # noqa: E402
from ribbon import db as database  # noqa: E402
from ribbon.app import create_app  # noqa: E402

SHELF = {
    "Reading": ["Ars Technica|https://arstechnica.com/", "LWN.net|https://lwn.net/", "Hacker News|https://news.ycombinator.com/", "The Marginalian|https://www.themarginalian.org/", "Quanta Magazine|https://www.quantamagazine.org/"],
    "Self-hosting": ["YunoHost documentation|https://doc.yunohost.org/", "nginx documentation|https://nginx.org/en/docs/", "SQLite file format|https://www.sqlite.org/fileformat2.html", "Let's Encrypt status|https://letsencrypt.status.io/", "Debian packages|https://packages.debian.org/"],
    "Rust": ["The Rust Book|https://doc.rust-lang.org/book/", "docs.rs|https://docs.rs/", "This Week in Rust|https://this-week-in-rust.org/", "Rust by Example|https://doc.rust-lang.org/rust-by-example/"],
    "Kitchen": ["Serious Eats|https://www.seriouseats.com/", "King Arthur Baking|https://www.kingarthurbaking.com/", "Smitten Kitchen|https://smittenkitchen.com/"],
}


def main(path):
    real, clock = time.time(), [0.0]
    database.now = lambda: real + clock[0]
    app = create_app(path, admin="scott")
    web = Web(app)
    days = lambda d: clock.__setitem__(0, -d * 86400)  # noqa: E731
    days(74)
    a = Device(app, web, "Desktop Chrome")
    first = []
    for f, (name, marks) in enumerate(SHELF.items()):
        first.append(folder(f"folder{f}", name, pos=f"{f}V"))
        for i, m in enumerate(marks):
            t, u = m.split("|")
            first.append(bm(f"mark{f}x{i}", t, u, f"folder{f}", f"{i}V"))
    first += [bm("mailmail", "Webmail", "https://mail.example.org/", "bar", "0V"), bm("calendar", "Calendar", "https://calendar.example.org/", "bar", "00V")]
    first += [bm(f"bulk{i:04}", f"Reference note {i}", f"https://notes.example.org/{i}", "other", f"{i // 62 % 10}{i % 10}V") for i in range(140)]
    a.sync(*first)
    days(70)
    b = Device(app, web, "ThinkPad Firefox")
    b.sync()
    for d in [66, 61, 55, 49, 44, 38, 33, 29, 27, 24, 21, 20, 17, 14, 12, 9, 8, 6, 5, 3, 2]:
        days(d)
        who = a if d % 3 else b
        who.sync(bm(f"daily{d:03}", f"Found on day {74 - d}", f"https://found.example.org/{d}", f"folder{d % 4}", f"{d % 60 + 10}V"))
    days(4)
    web.post("snapshots", {"label": "Before tidying up"})
    days(3)
    a.sync(rm("mark3x2"), rm("mark3x1"), rm("mark3x0"), confirm=True)
    days(1.2)
    a.sync(*[bm(f"junk{i:04}", f"Imported toolbar link {i}", f"https://toolbar.example.com/{i}", "bar", f"{i + 10}V") for i in range(52)])
    days(0.02)
    b.sync({**bm("mark0x1", "LWN (weekly edition)", "https://lwn.net/", "folder0", "1V", new=False), "fields": ["title"]})
    days(0.002)
    a.sync()
    c = Device(app, web, "Office laptop")
    c.sync(status={"hold": {"way": "out", "count": 38}})


main(sys.argv[1])
