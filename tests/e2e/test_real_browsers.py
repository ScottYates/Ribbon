"""End-to-end: real Chrome and real Firefox, the built extensions, the real server.

  FIREFOX=/path/to/firefox GECKODRIVER=/path/to/geckodriver pytest tests/e2e
"""
import os
import time

import pytest
from browsers import Chrome, Firefox, Server
from playwright.sync_api import sync_playwright

if not os.environ.get("FIREFOX"):
    pytest.skip("set FIREFOX and GECKODRIVER to run", allow_module_level=True)


def until(check, seconds=15, what="condition"):
    end = time.time() + seconds
    while True:
        value = check()
        if value:
            return value
        assert time.time() < end, f"timed out waiting for {what}: {value}"
        time.sleep(.3)


@pytest.fixture(scope="module")
def world():
    s = Server()
    with sync_playwright() as p:
        c, f = Chrome(p), Firefox()
        yield s, c, f
        assert c.errors == []
        c.close()
        f.close()
    s.stop()


def connect(s, b, name):
    """Pair through the page a person sees. The permission prompt itself cannot be clicked by a test."""
    code = s.web("pair", {})["code"]
    b.js("void ((globalThis.browser ?? chrome).permissions.request = async () => true)")
    b.fill("input[type=text]", f"{s.url}/#pair={code}")
    b.fill("input[maxlength]", name)
    b.click("Connect")
    until(lambda: "Choose how to start" in b.text(), what="the start page")


def order(b):
    return b.tree()["bar"]


def test_1_connect_and_merge(world):
    s, c, f = world
    news = c.folder("News")
    c.add("Paper", news)
    c.add("Chrome only")
    news2 = f.folder("News")
    f.add("Paper", news2)
    f.add("Radio", news2)
    f.bm("create", {"parentId": f.bar, "type": "separator"})
    f.add("Firefox only")
    f.add("In the menu", "menu________")
    for b, name in ((c, "Test Chrome"), (f, "Test Firefox")):
        connect(s, b, name)
        b.shot(f"start-{name[5:]}")
        b.js("[...document.querySelectorAll('.choice button')][0].click()")
        until(lambda: b.ask("view")["ready"], what="merge")
        until(lambda: "Merged" in b.text(), what="merge message")
    c.run("merge")
    want = s.tree()
    assert f.tree() == want
    assert c.tree() == {k: [x for x in v if x != "---"] for k, v in want.items()}
    assert sorted(str(want).count(t) for t in ("Paper", "Radio", "Chrome only", "Firefox only", "In the menu")) == [1] * 5
    names = {d["name"]: d["browser"] for d in s.web("overview")["devices"]}
    assert names == {"Test Chrome": "chrome", "Test Firefox": "firefox"}


def test_2_change_is_sent_without_being_asked(world):
    s, c, f = world
    for b, t in ((c, "Typed in Chrome"), (f, "Typed in Firefox")):
        b.add(t)
        until(lambda: t in str(s.tree()), 12, f"{t} on the server")


def test_3_regular_check_brings_changes_in(world):
    s, c, f = world
    for b in (c, f):
        b.ask("prefs", change={"minutes": 1})
    c.add("For Firefox")
    f.add("For Chrome")
    until(lambda: "For Firefox" in str(f.tree()), 100, "the timer in Firefox")
    until(lambda: "For Chrome" in str(c.tree()), 100, "the timer in Chrome")
    for b in (c, f):
        b.ask("prefs", change={"minutes": 5})


def test_4_order_is_exact_in_both_directions(world):
    """Chrome and Firefox count positions differently when moving within a folder."""
    s, c, f = world
    for b, other in ((c, f), (f, c)):
        ids = [b.add(f"n{i}") for i in range(6)]
        b.run("merge")
        other.run("merge")
        first = next(i for i, x in enumerate(order(b)) if x == "n0")
        for item, to in ((0, 4), (5, 1), (2, 5)):
            b.bm("move", ids[item], {"parentId": b.bar, "index": first + to})
        b.run("merge")
        other.run("merge")
        plain = lambda x: [t for t in order(x) if t != "---"]  # noqa: E731
        assert plain(b) == plain(other) == [t for t in s.tree()["bar"] if t != "---"]
        until(lambda: b.ask("pending") == 0 and other.ask("pending") == 0)
        for i in ids:
            b.bm("remove", i)
        r = b.run("merge")
        if r.get("hold"):
            b.run("hold", yes=True)
        if other.run("merge").get("hold"):
            other.run("hold", yes=True)


def test_5_pause_and_resume(world):
    s, c, f = world
    c.ask("prefs", change={"paused": True})
    c.add("While paused")
    time.sleep(4)
    assert "While paused" not in str(s.tree())
    assert next(d for d in s.web("overview")["devices"] if d["browser"] == "chrome")["status"]["paused"] is True
    c.ask("resume")
    assert "While paused" in str(s.tree())


def test_6_undo_unwanted_bookmarks(world):
    s, c, f = world
    c.run("merge")
    before = c.tree()
    junk = f.folder("Unwanted")
    for i in range(12):
        f.add(f"junk {i}", junk)
    f.run("merge")
    c.run("merge")
    assert "Unwanted" in str(c.tree())
    c.open("popup.html")
    c.shot("popup", 372, 520)
    c.click("Undo last sync")
    until(lambda: "Undone" in c.text(), what="undo in the popup")
    assert c.tree() == before
    c.shot("popup-undone", 372, 560)
    time.sleep(3)
    assert c.tree() == before and c.ask("view")["prefs"]["paused"]
    c.click("Undo on server")
    until(lambda: "Replace the server" in c.text(), what="the upload question")
    c.shot("popup-confirm", 372, 460)
    c.click("Upload and replace")
    until(lambda: "In sync" in c.text(), what="upload")
    r = f.run("merge")
    if r.get("hold"):
        f.open("popup.html")
        f.click("Remove them")
        until(lambda: "In sync" in f.text(), what="the answer")
    assert "Unwanted" not in str(f.tree()) and "Unwanted" not in str(s.tree())
    assert f.tree() == s.tree()


def test_7_download_keeps_chosen_folders(world):
    s, c, f = world
    c.open("page.html")
    c.ask("prefs", change={"paused": True})
    kept = c.folder("Keep me")
    c.add("Private note", kept)
    c.add("Only here")
    c.click("Download from server")
    until(lambda: "Replace this browser" in c.text())
    # tick the "Keep me" folder in the picker
    c.page.get_by_text("Keep me", exact=True).locator("xpath=ancestor::label").get_by_role("checkbox").check()
    c.shot("page-confirm")
    c.click("Download and replace")
    until(lambda: "now match" in c.text())
    assert "Only here" not in str(c.tree()), "unkept local bookmark is gone"
    assert "Private note" in str(c.tree()), "kept folder survived"
    c.ask("prefs", change={"paused": False})
    until(lambda: "Private note" in str(s.tree()), 15, "kept folder syncs up to the server")
    r = f.run("merge")
    if r.get("hold"):
        f.open("popup.html")
        f.click("Remove them")
        until(lambda: "In sync" in f.text())
    assert "Private note" in str(f.tree()), "kept folder reached the other browser"
    c.shot("page", 1100, 1500)
    f.open("page.html")
    f.shot("page-firefox", 1100, 1000)


def test_9_chrome_update_banner(world):
    s, c, f = world
    # Chrome cannot self-update; it shows a notice. Seed one and confirm it renders.
    c.js("chrome.alarms.clear('update')")
    c.js("chrome.storage.local.get('status').then((s) => chrome.storage.local.set("
         "{status: {...(s.status || {}), update: {version: '9.9.9', "
         "url: 'https://github.com/ScottYates/Ribbon/raw/main_ynh/server/extensions/ribbon-chrome.zip'}}}))")
    c.open("page.html")
    until(lambda: "9.9.9 is available" in c.text(), what="update banner")
    link = c.page.get_by_role("link", name="Download update").first.get_attribute("href")
    assert link.endswith("ribbon-chrome.zip"), link
    c.js("chrome.storage.local.get('status').then((s) => { const x = {...s.status}; delete x.update; "
         "return chrome.storage.local.set({status: x}); })")


def test_8_disconnected_on_the_server(world):
    s, c, f = world
    import urllib.request
    d = next(d for d in s.web("overview")["devices"] if d["browser"] == "firefox")
    urllib.request.urlopen(urllib.request.Request(f"{s.url}/web/devices/{d['id']}", method="DELETE",
                                                  headers={"Ynh-User": "u0", "X-Ribbon-Web": "1"}))
    before = f.tree()
    f.js("browser.runtime.sendMessage({cmd: 'run', action: 'merge'})")
    f.open("popup.html")
    until(lambda: "Connect again" in f.text(), what="reconnect button")
    f.shot("popup-firefox-disconnected", 500, 600)
    assert f.tree() == before
