"""Trash, snapshots, undo, import and export."""
import json

import pytest
from conftest import Web, bm, folder, rm


def test_overwrite_takes_a_snapshot_that_restores(pair2, web):
    a, b = pair2
    a.sync(folder("faaaaa", "Keep"), bm("aaaaaa", "One", parent="faaaaa"), bm("bbbbbb", "Two"))
    b.sync()
    b.sync(rm("aaaaaa"), rm("faaaaa"), rm("bbbbbb"), bm("cccccc", "Three"), mode="overwrite", expect_rev=b.cursor)
    assert web.titles() == ["Three"]
    snap = web.get("overview")["snapshots"][0]
    assert snap["kind"] == "before" and snap["bookmarks"] == 2
    d = web.get(f"snapshots/{snap['id']}/compare")
    assert (d["added"]["total"], d["removed"]["total"]) == (3, 1)
    web.post(f"snapshots/{snap['id']}/restore")
    assert web.titles() == ["Keep", "One", "Two"]
    got = {i["id"]: i["deleted"] for i in a.sync()["items"]}
    assert got["aaaaaa"] is False and got["cccccc"] is True


def test_restore_can_itself_be_undone(pair2, web):
    a, _ = pair2
    a.sync(bm("aaaaaa", "Old"))
    web.post("snapshots", {"label": "mine"})
    a.sync(bm("bbbbbb", "New"))
    web.post(f"snapshots/{web.get('overview')['snapshots'][0]['id']}/restore")
    assert web.titles() == ["Old"]
    web.post(f"ops/{web.get('ops')['ops'][0]['id']}/undo")
    assert web.titles() == ["New", "Old"]


def test_undo_unwanted_sync_removes_only_that_sync(pair2, web):
    a, b = pair2
    a.sync(bm("aaaaaa", "Mine"))
    b.sync()
    b.sync(*[bm(f"junk{i:04}", f"Junk {i}") for i in range(30)])
    unwanted = web.get("ops")["ops"][0]
    assert unwanted["added"] == 30
    a.sync(bm("bbbbbb", "Mine too"))
    web.post(f"ops/{unwanted['id']}/undo")
    assert web.titles() == ["Mine", "Mine too"]
    web.post(f"ops/{unwanted['id']}/undo", status=404)


def test_undo_keeps_later_edits(pair2, web):
    a, _ = pair2
    a.sync(bm("aaaaaa", "v1"))
    a.sync({**bm("aaaaaa", "v2", new=False), "fields": ["title"]})
    op = web.get("ops")["ops"][0]["id"]
    a.sync({**bm("aaaaaa", "v3", new=False), "fields": ["title"]})
    web.post(f"ops/{op}/undo")
    assert web.titles() == ["v3"]


def test_undo_add_of_folder_keeps_newer_content(pair2, web):
    a, _ = pair2
    a.sync(folder("faaaaa", "Folder"), bm("aaaaaa", "Inside", parent="faaaaa"))
    op = web.get("ops")["ops"][0]["id"]
    a.sync(bm("bbbbbb", "Later", parent="faaaaa"))
    web.post(f"ops/{op}/undo")
    assert web.titles() == ["Folder", "Later"]


def test_trash_groups_folder_and_restores_with_contents(pair2, web):
    a, _ = pair2
    a.sync(folder("faaaaa", "Trip"), bm("aaaaaa", "Hotel", parent="faaaaa"), bm("bbbbbb", "Train", parent="faaaaa"))
    a.sync(rm("aaaaaa"), rm("bbbbbb"), rm("faaaaa"))
    t = web.get("trash")["items"]
    assert [(i["title"], i["contains"], i["path"]) for i in t] == [("Trip", 2, ["Bookmarks bar"])]
    web.post("trash/restore", {"ids": ["faaaaa"]})
    assert web.titles() == ["Hotel", "Train", "Trip"]


def test_restoring_one_item_brings_back_its_folder(pair2, web, clock):
    a, _ = pair2
    a.sync(folder("faaaaa", "Trip"), bm("aaaaaa", "Hotel", parent="faaaaa"), bm("bbbbbb", "Train", parent="faaaaa"))
    a.sync(rm("aaaaaa"))
    clock.forward(seconds=60)
    a.sync(rm("bbbbbb"), rm("faaaaa"))
    web.post("trash/restore", {"ids": ["aaaaaa"]})
    assert web.titles() == ["Hotel", "Trip"]


def test_delete_from_page_reaches_browsers(pair2, web):
    a, _ = pair2
    a.sync(folder("faaaaa"), bm("aaaaaa", parent="faaaaa"))
    web.post("items/trash", {"ids": ["faaaaa"]})
    assert all(i["deleted"] for i in a.sync()["items"])


def test_daily_snapshots_and_thinning(pair2, web, clock):
    a, _ = pair2
    for day in range(400):
        a.sync(bm(f"day{day:05}", pos="V"))
        clock.forward(days=1)
    snaps = web.get("overview")["snapshots"]
    age = [(clock() - s["at"]) / 86400 for s in snaps]
    recent = [x for x in age if x <= 30]
    assert 28 <= len(recent) <= 31
    assert 24 <= len([x for x in age if x > 30]) <= 28
    assert max(age) < 30 + 26 * 7 + 2


def test_manual_backups_are_never_thinned(pair2, web, clock):
    a, _ = pair2
    a.sync(bm("aaaaaa"))
    web.post("snapshots", {"label": "before cleanup"})
    clock.forward(days=2000)
    a.sync(bm("bbbbbb"))
    assert "before cleanup" in [s["label"] for s in web.get("overview")["snapshots"]]


def test_unchanged_tree_is_not_snapshotted_twice(pair2, web):
    a, _ = pair2
    a.sync(bm("aaaaaa"))
    for _ in range(3):
        a.sync(bm("bbbbbb"), mode="overwrite", expect_rev=a.cursor)
        a.sync(rm("bbbbbb"), mode="overwrite", expect_rev=a.cursor)
    hashes = web.get("overview")["snapshots"]
    assert len(hashes) <= 6


def test_html_round_trip(pair2, web):
    a, _ = pair2
    a.sync(folder("faaaaa", 'A & <b> "q"', pos="A"), bm("aaaaaa", "Zoë’s page", "https://x.test/?a=1&b=2", "faaaaa"),
           {**folder("sepaaa", "", pos="B"), "type": "separator"}, bm("bbbbbb", "Last", pos="C"))
    text = web.get("export")
    assert text.startswith("<!DOCTYPE NETSCAPE-Bookmark-file-1>")
    r = web.post("import", {"text": text, "name": "b.html"})
    assert r["bookmarks"] == 2
    items = web.get("items")["items"]
    zoe = [i for i in items if i["title"] == "Zoë’s page"]
    assert len(zoe) == 2 and len({i["url"] for i in zoe}) == 1
    assert sum(i["title"] == 'A & <b> "q"' for i in items) == 2
    assert sum(i["type"] == "separator" for i in items) == 2


def test_json_round_trip(pair2, web):
    a, _ = pair2
    a.sync(folder("faaaaa", "F"), bm("aaaaaa", "One", parent="faaaaa"))
    text = json.dumps(web.get("export?format=json"))
    assert web.post("import", {"text": text})["bookmarks"] == 1
    assert web.titles().count("One") == 2


@pytest.mark.parametrize("text", ["", "hello", "{}", '{"items": 3}', "<html></html>", '{"items":[{"id":"x"}]}'])
def test_bad_import_is_refused(web, text):
    web.post("import", {"text": text}, status=400)
    assert web.titles() == []


def test_browser_export_format_imports(web):
    # The shape Chrome and Firefox write: unclosed tags, attributes, nested lists.
    r = web.post("import", {"text": """<!DOCTYPE NETSCAPE-Bookmark-file-1>
<TITLE>Bookmarks</TITLE><H1>Bookmarks</H1>
<DL><p>
    <DT><H3 ADD_DATE="1" PERSONAL_TOOLBAR_FOLDER="true">Bookmarks bar</H3>
    <DL><p>
        <DT><A HREF="https://a.test/" ICON="data:image/png;base64,AA==">A</A>
        <DT><H3>Sub</H3>
        <DL><p>
            <DT><A HREF="https://b.test/">B</A>
        </DL><p>
        <DT><A HREF="https://c.test/">C</A>
    </DL><p>
    <DT><A HREF="https://d.test/">D</A>
</DL><p>"""})
    assert r["bookmarks"] == 4
    items = web.get("items")["items"]
    by = {i["title"]: i for i in items}
    assert by["B"]["parent"] == by["Sub"]["id"]
    assert by["C"]["parent"] == by["A"]["parent"] == by["Bookmarks bar"]["id"]
    assert by["D"]["parent"] == by["Bookmarks bar"]["parent"]


def test_only_owner_sees_and_restores(pair2, app, web):
    a, _ = pair2
    a.sync(bm("aaaaaa"))
    web.post("snapshots")
    sid = web.get("overview")["snapshots"][0]["id"]
    op = web.get("ops")["ops"][0]["id"]
    other = Web(app, "frances")
    other.post(f"snapshots/{sid}/restore", status=404)
    other.get(f"snapshots/{sid}/compare", status=404)
    other.get(f"export?snapshot={sid}", status=404)
    other.get(f"ops/{op}", status=404)
    other.post(f"ops/{op}/undo", status=404)
    other.delete(f"snapshots/{sid}", status=404)
