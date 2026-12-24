"""The sync rules in the design, one test per rule."""
import pytest
from conftest import Device, bm, folder, rm


def state(dev):
    r = dev.c.get("/api/v1/state", headers=dev.h).get_json()
    return {i["id"]: i for i in r["items"]}


def edit(item_id, field, value, at=None, **kw):
    c = bm(item_id, new=False, fields=[field], **kw)
    c[field] = value
    return {**c, "at": at} if at else c


def test_change_reaches_other_browser(pair2):
    a, b = pair2
    a.sync(bm("aaaaaa", "Hello"))
    got = b.sync()["items"]
    assert [(i["title"], i["deleted"]) for i in got] == [("Hello", False)]
    assert b.sync()["items"] == []


def test_same_url_same_folder_is_one_bookmark(pair2):
    a, b = pair2
    a.sync(bm("aaaaaa", "One", "https://Example.com"))
    out = b.sync(bm("bbbbbb", "Two", "https://example.com/"))
    assert out["aliases"] == {"bbbbbb": "aaaaaa"}
    assert list(state(a)) == ["aaaaaa"]


def test_same_url_in_two_folders_is_two_bookmarks(pair2):
    a, b = pair2
    a.sync(bm("aaaaaa", url="https://x.test/"))
    b.sync(bm("bbbbbb", url="https://x.test/", parent="other"))
    assert len(state(a)) == 2


def test_duplicates_made_on_purpose_are_kept(pair2):
    a, _ = pair2
    a.sync(bm("aaaaaa", url="https://x.test/"))
    a.sync(bm("bbbbbb", url="https://x.test/"))
    assert len(state(a)) == 2


def test_two_identical_adds_do_not_share_one_id(pair2):
    a, b = pair2
    a.sync(bm("aaaaaa", url="https://x.test/"))
    out = b.sync(bm("bbbbbb", url="https://x.test/"), bm("cccccc", url="https://x.test/"))
    assert len(out["aliases"]) == 1 and len(state(a)) == 2


def test_same_folder_combines_contents(pair2):
    a, b = pair2
    a.sync(folder("faaaaa", "News"), bm("aaaaaa", parent="faaaaa"))
    out = b.sync(folder("fbbbbb", "News"), bm("bbbbbb", parent="fbbbbb"))
    assert out["aliases"] == {"fbbbbb": "faaaaa"}
    assert {i["parent"] for i in state(a).values() if i["type"] == "bookmark"} == {"faaaaa"}


def test_different_fields_both_kept(pair2):
    a, b = pair2
    a.sync(bm("aaaaaa"))
    b.sync()
    a.sync(edit("aaaaaa", "title", "New title"))
    b.sync(edit("aaaaaa", "url", "https://new.test/"))
    i = state(a)["aaaaaa"]
    assert (i["title"], i["url"]) == ("New title", "https://new.test/")


@pytest.mark.parametrize("a_at,b_at,winner", [(1000, 2000, "from B"), (2000, 1000, "from A")])
def test_same_field_latest_edit_wins(pair2, web, clock, a_at, b_at, winner):
    a, b = pair2
    a.sync(bm("aaaaaa"))
    b.sync()
    clock.forward(seconds=100)
    ms = (clock() - 10) * 1000
    a.sync(edit("aaaaaa", "title", "from A", at=ms + a_at), now=clock() * 1000)
    b.sync(edit("aaaaaa", "title", "from B", at=ms + b_at), now=clock() * 1000)
    assert state(a)["aaaaaa"]["title"] == winner
    c = web.get(f"ops/{web.get('ops')['ops'][0]['id']}")["conflicts"] if winner == "from B" else None
    if c:
        assert c[0]["lost"] == "from A"


def test_wrong_clock_does_not_decide_conflicts(pair2, clock):
    a, b = pair2
    a.sync(bm("aaaaaa"))
    b.sync()
    clock.forward(seconds=100)
    # A's clock runs a year ahead, but its edit happened 20 s ago and B's 5 s ago.
    ahead = clock() * 1000 + 365 * 86400_000
    a.sync(edit("aaaaaa", "title", "older", at=ahead - 20_000), now=ahead)
    b.sync(edit("aaaaaa", "title", "newer", at=clock() * 1000 - 5_000), now=clock() * 1000)
    assert state(a)["aaaaaa"]["title"] == "newer"


def test_edit_beats_delete_both_orders(pair2):
    a, b = pair2
    a.sync(bm("aaaaaa"), bm("bbbbbb"))
    b.sync()
    a.sync(edit("aaaaaa", "title", "edited"))
    b.sync(rm("aaaaaa"))
    a.sync(rm("bbbbbb"))
    b.cursor -= 1
    b.sync(edit("bbbbbb", "title", "edited too"))
    assert sorted(i["title"] for i in state(a).values()) == ["edited", "edited too"]


def test_own_edit_does_not_block_own_delete(pair2):
    a, _ = pair2
    a.sync(bm("aaaaaa"))
    a.sync(edit("aaaaaa", "title", "edited"), receive=False)
    a.sync(rm("aaaaaa"), receive=False)
    assert state(a) == {}


def test_reorder_does_not_bring_back_deleted(pair2):
    a, b = pair2
    a.sync(bm("aaaaaa"))
    b.sync()
    a.sync(rm("aaaaaa"))
    out = b.sync(edit("aaaaaa", "pos", "X"))
    assert state(a) == {} and out["items"][0]["deleted"]


def test_add_to_deleted_folder_brings_folder_back(pair2):
    a, b = pair2
    a.sync(folder("faaaaa", "Outer"), folder("fbbbbb", "Inner", "faaaaa"), bm("aaaaaa", parent="fbbbbb"))
    b.sync()
    a.sync(rm("aaaaaa"), rm("fbbbbb"), rm("faaaaa"))
    b.sync(bm("bbbbbb", parent="fbbbbb"))
    assert set(state(a)) == {"faaaaa", "fbbbbb", "bbbbbb"}


def test_delete_folder_with_unseen_content_keeps_it(pair2):
    a, b = pair2
    a.sync(folder("faaaaa"), bm("aaaaaa", parent="faaaaa"))
    b.sync()
    a.sync(bm("bbbbbb", parent="faaaaa"))
    out = b.sync(rm("aaaaaa"), rm("faaaaa"))
    assert set(state(a)) == {"faaaaa", "bbbbbb"}
    assert {i["id"] for i in out["items"] if not i["deleted"]} == {"faaaaa", "bbbbbb"}


def test_moved_out_survives_folder_delete(pair2):
    a, b = pair2
    a.sync(folder("faaaaa"), bm("aaaaaa", parent="faaaaa"))
    b.sync()
    a.sync(edit("aaaaaa", "parent", "other"))
    b.sync(rm("aaaaaa"), rm("faaaaa"))
    assert state(a)["aaaaaa"]["parent"] == "other" and "faaaaa" not in state(a)


def test_folders_cannot_contain_each_other(pair2):
    a, b = pair2
    a.sync(folder("faaaaa", "1"), folder("fbbbbb", "2"))
    b.sync()
    a.sync({**folder("faaaaa", "1", "fbbbbb", new=False), "fields": ["parent", "pos"]})
    out = b.sync({**folder("fbbbbb", "2", "faaaaa", new=False), "fields": ["parent", "pos"]})
    s = state(a)
    assert s["faaaaa"]["parent"] == "fbbbbb" and s["fbbbbb"]["parent"] == "bar"
    assert "fbbbbb" in {i["id"] for i in out["items"]}, "the refusing browser must be told"


def test_retry_after_lost_response_adds_nothing(pair2):
    a, _ = pair2
    changes = [folder("faaaaa"), bm("aaaaaa", parent="faaaaa"), bm("bbbbbb")]
    a.raw(changes)
    a.sync(*changes)
    assert set(state(a)) == {"faaaaa", "aaaaaa", "bbbbbb"}


def test_retry_does_not_resurrect_what_was_deleted_since(pair2):
    a, b = pair2
    b.sync(bm("bbbbbb"))
    a.sync()
    a.raw([bm("aaaaaa")])
    b.sync()
    b.sync(rm("aaaaaa"))
    out = a.sync(bm("aaaaaa"))
    assert "aaaaaa" not in state(a) and out["items"][0]["deleted"]


def test_retry_of_alias_is_stable(pair2):
    a, b = pair2
    a.sync(bm("aaaaaa", url="https://x.test/"))
    b.raw([bm("bbbbbb", url="https://x.test/")])
    assert b.sync(bm("bbbbbb", url="https://x.test/"))["aliases"] == {"bbbbbb": "aaaaaa"}
    assert len(state(a)) == 1


def test_guard_stops_mass_delete_until_confirmed(pair2):
    a, _ = pair2
    ids = [f"item{i:04}" for i in range(20)]
    a.sync(*[bm(i, title=i) for i in ids])
    r = a.raw([rm(i) for i in ids[:6]])
    assert r.status_code == 409 and r.get_json()["count"] == 6
    assert len(state(a)) == 20, "nothing may change while waiting for an answer"
    a.sync(*[rm(i) for i in ids[:6]], confirm=True)
    assert len(state(a)) == 14


def test_guard_lets_small_deletes_through_and_can_be_off(pair2, web):
    a, _ = pair2
    a.sync(*[bm(f"item{i:04}") for i in range(20)])
    a.sync(*[rm(f"item{i:04}") for i in range(4)])
    web.post("settings", {"guard_on": False})
    a.sync(*[rm(f"item{i:04}") for i in range(4, 20)])
    assert state(a) == {}


def test_overwrite_needs_current_revision(pair2):
    a, b = pair2
    a.sync(bm("aaaaaa"))
    r = b.raw([rm("aaaaaa")], mode="overwrite", expect_rev=0)
    assert r.status_code == 409 and r.get_json()["error"] == "moved"


def test_purged_trash_sends_full_state(pair2, web, clock):
    a, b = pair2
    a.sync(bm("aaaaaa"), bm("bbbbbb"))
    b.sync()
    a.sync(rm("aaaaaa"))
    clock.forward(days=100)
    a.sync()
    assert web.get("trash")["items"] == []
    out = b.sync()
    assert out["full"] and [i["id"] for i in out["items"]] == ["bbbbbb"]


def test_server_rollback_is_detected(pair2):
    a, _ = pair2
    a.cursor = 999
    assert a.raw().get_json()["error"] == "epoch"
    a.cursor, a.epoch = 0, "other"
    assert a.raw().get_json()["error"] == "epoch"


@pytest.mark.parametrize("bad", [
    bm("x"), bm("aaaaaa", pos=""), bm("aaaaaa", pos="!!"), {**bm("aaaaaa"), "type": "nope"},
    {**bm("aaaaaa"), "url": None}, {**folder("aaaaaa"), "url": "https://x.test"}, {**bm("aaaaaa"), "title": 5},
    {**bm("aaaaaa"), "fields": ["rev"]}, "text", {"op": "zap", "id": "aaaaaa"},
])
def test_malformed_changes_are_refused_whole(pair2, bad):
    a, _ = pair2
    assert a.raw([bm("gooood"), bad]).status_code == 400
    assert state(a) == {}


def test_roots_cannot_be_changed_or_deleted(pair2, app):
    a, _ = pair2
    a.sync(bm("aaaaaa"), confirm=True)
    a.raw([{"op": "del", "id": "menu"}])
    a.sync(bm("bbbbbb", parent="menu"))
    assert set(state(a)) == {"aaaaaa", "bbbbbb"}


def test_unknown_parent_goes_to_other(pair2):
    a, _ = pair2
    a.sync(bm("aaaaaa", parent="nothere"))
    assert state(a)["aaaaaa"]["parent"] == "other"


def test_users_are_separate(app, web):
    from conftest import Web
    a = Device(app, web)
    a.sync(bm("aaaaaa"))
    other = Device(app, Web(app, "frances"))
    assert state(other) == {}
    other.sync(rm("aaaaaa"))
    assert "aaaaaa" in state(a)
