import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import { Client, Killed, serverTree, settle, startServer } from "./harness.mjs";

let server, n = 0, user;
before(async () => { server = await startServer(); });
after(() => server.stop());
beforeEach(() => { user = `s${n++}`; });

const client = (kind) => new Client(server, kind, user).pair();
/** Two connected browsers that already share the same bookmarks. */
async function two(kindA = "chrome", kindB = "firefox", fill = async () => {}) {
  const a = await client(kindA), b = await client(kindB);
  await fill(a);
  await a.engine.merge();
  await b.engine.merge();
  return [a, b];
}
async function same(...clients) {
  const want = await serverTree(server, user);
  for (const c of clients) assert.deepEqual(c.tree(), want, c.kind);
}

test("first merge combines both browsers without duplicates", async () => {
  const a = await client("chrome"), b = await client("firefox");
  const news = await a.folder("News");
  await a.add("Paper", "https://paper.test", news);
  await a.add("Only A");
  const news2 = await b.folder("News");
  await b.add("Paper (old title)", "https://paper.test/", news2);
  await b.add("Radio", "https://radio.test/", news2);
  await b.add("Only B");
  await a.engine.merge();
  await b.engine.merge();
  await a.engine.sync();
  await same(a, b);
  assert.deepEqual(a.titles(), ["Only A", "Only B", "Paper", "Radio"]);
});

test("merging again changes nothing", async () => {
  const [a, b] = await two("chrome", "firefox", async (c) => { const f = await c.folder("F"); await c.add("X", undefined, f); await c.add("Y"); });
  const t = a.tree(), rev = (await server.web(user, "overview")).rev;
  for (const c of [a, b, a]) await c.engine.merge();
  assert.deepEqual(a.tree(), t);
  await same(a, b);
  assert.equal((await server.web(user, "overview")).rev, rev);
});

test("upload replaces the server, and other browsers follow", async () => {
  const [a, b] = await two("chrome", "firefox", async (c) => { await c.add("Old 1"); await c.add("Old 2"); });
  const c = await client("chrome");
  const f = await c.folder("Mine");
  await c.add("New", undefined, f);
  await c.add("Old 2 renamed", "https://old-2.test/");
  const p = await c.engine.preview();
  assert.deepEqual([p.onlyHere, p.onlyServer, p.differ], [1, 1, 1]);
  await c.engine.upload();
  await settle(a, b);
  await same(a, b, c);
  assert.deepEqual(b.titles(), ["New", "Old 2 renamed"]);
  assert.ok((await server.web(user, "overview")).snapshots.some((s) => s.kind === "before" && s.bookmarks === 2));
});

test("download replaces this browser and leaves the server alone", async () => {
  const [a] = await two("chrome", "firefox", async (c) => { const f = await c.folder("F"); await c.add("One", undefined, f); await c.add("Two"); });
  const want = await serverTree(server, user);
  const c = await client("firefox");
  const g = await c.folder("Junk");
  await c.add("Junk 1", undefined, g);
  await c.add("Two mine", "https://two.test/");
  await c.engine.download();
  assert.deepEqual(c.tree(), want);
  assert.deepEqual(await serverTree(server, user), want);
  await settle(c, a);
  await same(a, c);
});

test("download discards local edits that were not sent", async () => {
  const [a] = await two("chrome", "firefox", async (c) => { await c.add("One"); const f = await c.folder("F"); await c.add("Two", undefined, f); });
  await a.browser.update(a.find("One"), { title: "Changed" });
  a.browser.drop(a.find("F"));
  await a.add("Extra");
  await a.engine.download();
  assert.deepEqual(a.titles(), ["One", "Two"]);
  assert.equal(await a.engine.pending(), 0);
});

test("download keeps the chosen folders and syncs them up", async () => {
  const [a, b] = await two("chrome", "firefox", async (c) => { await c.add("Shared 1"); await c.add("Shared 2"); });
  const c = await client("chrome");
  const work = await c.folder("Work");
  await c.add("Report", undefined, work);
  const deep = await c.folder("2026", work);
  await c.add("Taxes", undefined, deep);
  const junk = await c.folder("Junk");
  await c.add("Ad", undefined, junk);
  await c.add("Shared 1 mine", "https://shared-1.test/");   // a differing copy of a server page

  const p = await c.engine.preview();
  const work2 = p.localFolders.find((f) => f.title === "Work");
  assert.ok(work2 && work2.count === 2, "preview counts bookmarks in the subtree");
  assert.ok(p.localFolders.some((f) => f.title === "2026" && f.parent === c.find("Work")));

  await c.engine.download([c.find("Work")]);
  // server content arrived, Junk and the stray copy are gone, Work is kept whole
  assert.deepEqual(c.titles(), ["Report", "Shared 1", "Shared 2", "Taxes"]);
  assert.equal([...c.browser.nodes.values()].filter((n) => n.title === "Work").length, 1);
  assert.equal(c.tree().bar.find((x) => x.f === "Work").c.find((x) => x.f === "2026").c.length, 1);

  // the kept folder rides up to the server and reaches the other browser
  await settle(c, a, b);
  await same(a, b, c);
  assert.ok(a.titles().includes("Report") && a.titles().includes("Taxes"));
});

test("download with nothing kept still replaces everything (unchanged behaviour)", async () => {
  const [a] = await two("chrome", "firefox", async (c) => { await c.add("Server one"); });
  const c = await client("chrome");
  await c.add("Local one");
  await c.engine.download([]);
  assert.deepEqual(c.titles(), ["Server one"]);
  await settle(c, a);
  await same(a, c);
});

test("keeping a nested folder does not keep its unticked siblings", async () => {
  const [a] = await two("chrome", "firefox", async (c) => { await c.add("Server"); });
  const c = await client("chrome");
  const box = await c.folder("Box");
  const keep = await c.folder("Keep", box);
  await c.add("Inside keep", undefined, keep);
  const drop = await c.folder("Drop", box);
  await c.add("Inside drop", undefined, drop);
  await c.engine.download([c.find("Keep")]);
  assert.deepEqual(c.titles().sort(), ["Inside keep", "Server"]);
  assert.ok(!c.titles().includes("Inside drop"));
});

test("add, edit, move, reorder and delete all arrive", async () => {
  const [a, b] = await two("chrome", "firefox", async (c) => { await c.folder("F"); for (const t of ["1", "2", "3", "4", "5"]) await c.add(t); });
  await a.add("6", undefined, a.browser.bar, 1);
  await a.browser.update(a.find("2"), { title: "2b", url: "https://changed.test/" });
  await a.browser.move(a.find("3"), { parentId: a.find("F") });
  await a.browser.move(a.find("1"), { parentId: a.browser.bar, index: a.browser.need(a.browser.bar).children.length });
  await a.browser.remove(a.find("4"));
  await a.engine.sync();
  await b.engine.sync();
  await same(a, b);
  await b.browser.move(b.find("5"), { index: 0 });
  await b.engine.sync();
  await a.engine.sync();
  await same(a, b);
});

test("a one-item edit sends one change", async () => {
  const [a] = await two("chrome", "firefox", async (c) => { for (let i = 0; i < 40; i++) await c.add(`b${i}`); });
  await a.browser.move(a.find("b7"), { index: 0 });
  assert.equal((await a.engine.sync()).sent, 1);
  await a.add("new", undefined, a.browser.bar, 5);
  assert.equal((await a.engine.sync()).sent, 1);
  assert.equal((await a.engine.sync()).sent, 0);
});

test("a URL the browser rewrites causes no endless updates", async () => {
  const [a, b] = await two("firefox", "chrome", async (c) => { await c.add("Raw", "HTTPS://Example.TEST/a b?q=é"); });
  await settle(a, b);
  const rev = (await server.web(user, "overview")).rev;
  for (let i = 0; i < 4; i++) for (const c of [a, b]) assert.equal((await c.engine.sync()).sent, 0);
  assert.equal((await server.web(user, "overview")).rev, rev);
});

test("something a browser cannot store stays on the server and in the others", async () => {
  const [a, b] = await two("firefox", "chrome", async (c) => {
    const f = await c.folder("F");
    await c.add("Odd", "not a url", f);
    await c.add("Fine", undefined, f);
    await c.browser.create({ parentId: f, type: "separator" });
  });
  assert.deepEqual(b.titles(), ["Fine"]);
  await b.add("More", undefined, b.find("F"));
  await settle(b, a);
  assert.deepEqual(a.titles(), ["Fine", "More", "Odd"]);
  assert.equal(a.tree({ separators: true }).bar[0].c.filter((x) => x === "---").length, 1);
  await b.engine.upload();
  await settle(a);
  assert.deepEqual(a.titles(), ["Fine", "More", "Odd"], "uploading from Chrome keeps what Chrome cannot show");
  b.browser.drop(b.find("F"));
  await settle(b, a);
  assert.deepEqual(a.tree({ separators: true }).bar, [], "deleting the folder takes everything in it");
});

test("Firefox menu and mobile folders appear in Chrome and come back", async () => {
  const [a, b] = await two("firefox", "chrome", async (c) => { await c.add("In menu", undefined, "menu________"); await c.add("On phone", undefined, "mobile______"); });
  await same(a, b);
  await b.add("From Chrome", undefined, b.find("Bookmarks menu (Firefox)"));
  await settle(b, a);
  await same(a, b);
  assert.equal(a.browser.need("menu________").children.length, 2);
  // Reinstalling the extension must not turn the stand-in into an ordinary folder.
  b.data.clear();
  await b.engine.merge();
  await settle(a, b);
  await same(a, b);
  assert.equal(a.browser.need("unfiled_____").children.length, 0);
});

test("Firefox place: queries are ignored", async () => {
  const [a, b] = await two("firefox", "chrome", async (c) => { await c.add("Most visited", "place:sort=8"); await c.add("Real"); });
  assert.deepEqual(b.titles(), ["Real"]);
  await a.engine.download();
  assert.deepEqual(a.titles(), ["Most visited", "Real"]);
});

test("receive only: local changes wait, incoming ones arrive", async () => {
  const [a, b] = await two("chrome", "firefox", async (c) => { await c.add("Shared"); await c.add("Shared 2"); });
  await b.add("From B");
  await b.browser.update(b.find("Shared 2"), { title: "B's title" });
  await b.engine.sync();
  await a.add("Local");
  await a.browser.update(a.find("Shared"), { title: "Mine" });
  await a.engine.sync({ send: false });
  assert.deepEqual(a.titles(), ["B's title", "From B", "Local", "Mine"]);
  assert.equal(await a.engine.pending(), 2);
  assert.ok(!JSON.stringify(await serverTree(server, user)).includes("Local"));
  await settle(a, b);
  await same(a, b);
  assert.deepEqual(b.titles(), ["B's title", "From B", "Local", "Mine"]);
});

test("receive only: a pending delete is not undone and later wins", async () => {
  const [a, b] = await two("chrome", "firefox", async (c) => { for (const t of ["A", "B", "C"]) await c.add(t); });
  await a.browser.remove(a.find("B"));
  await b.add("D");
  await b.engine.sync();
  await a.engine.sync({ send: false });
  assert.deepEqual(a.titles(), ["A", "C", "D"]);
  await settle(a, b);
  assert.deepEqual(b.titles(), ["A", "C", "D"]);
});

test("receive only: a pending reorder survives", async () => {
  const [a, b] = await two("chrome", "firefox", async (c) => { for (const t of ["A", "B", "C", "D"]) await c.add(t); });
  await a.browser.move(a.find("D"), { index: 0 });
  await b.add("E");
  await b.engine.sync();
  await a.engine.sync({ send: false });
  assert.deepEqual(a.tree().bar.map((x) => x[0]), ["D", "A", "B", "C", "E"]);
  await settle(a, b);
  await same(a, b);
});

test("receive only: an unsent title is not overwritten and wins when sent", async () => {
  const [a, b] = await two("chrome", "firefox", async (c) => { await c.add("Old"); });
  await b.browser.update(b.find("Old"), { title: "Theirs" });
  await b.engine.sync();
  await a.browser.update(a.find("Old"), { title: "Mine" });
  await a.engine.sync({ send: false });
  assert.deepEqual(a.titles(), ["Mine"]);
  await settle(a, b);
  assert.deepEqual(b.titles(), ["Mine"]);
});

test("send only: nothing arrives until receiving is on again", async () => {
  const [a, b] = await two("chrome", "firefox", async (c) => { await c.add("Shared"); });
  await b.add("From B");
  await b.engine.sync();
  await a.add("Sent");
  await a.engine.sync({ receive: false });
  await a.browser.update(a.find("Sent"), { title: "Sent twice" });
  await a.engine.sync({ receive: false });
  assert.deepEqual(a.titles(), ["Sent twice", "Shared"]);
  await settle(a, b);
  await same(a, b);
  assert.deepEqual(b.titles(), ["From B", "Sent twice", "Shared"]);
});

test("send only: both sides added the same page", async () => {
  const [a, b] = await two();
  await b.add("Page", "https://same.test/");
  await b.engine.sync();
  await a.add("Page!", "https://same.test");
  await a.engine.sync({ receive: false });
  await a.engine.sync({ receive: false });
  await settle(a, b);
  await same(a, b);
  assert.deepEqual(a.titles(), ["Page"]);
});

test("undo puts this browser back, and can be pushed to the server", async () => {
  const [a, b] = await two("chrome", "firefox", async (c) => { const f = await c.folder("Mine"); for (const t of ["1", "2", "3"]) await c.add(t, undefined, f); });
  const before = a.tree();
  const junk = await b.folder("Junk", b.browser.bar, 0);
  for (let i = 0; i < 15; i++) await b.add(`junk ${i}`, undefined, junk);
  await b.browser.update(b.find("1"), { title: "vandalised" });
  await b.browser.move(b.find("2"), { parentId: junk });
  await b.engine.sync();
  await a.engine.sync();
  assert.equal(a.titles().length, 18);
  const [last] = await a.engine.backups();
  await a.engine.restoreBackup(last.id);
  assert.deepEqual(a.tree(), before);
  assert.equal(await a.engine.pending(), 0);
  await a.engine.upload();
  await settle(b);
  assert.deepEqual(b.tree(), before);
});

test("undo then resume brings the changes back", async () => {
  const [a, b] = await two("chrome", "firefox", async (c) => { await c.add("1"); });
  await b.add("2");
  await b.browser.remove(b.find("1"));
  await b.engine.sync();
  await a.engine.sync();
  await a.engine.restoreBackup((await a.engine.backups())[0].id);
  assert.deepEqual(a.titles(), ["1"]);
  await settle(a, b);
  await same(a, b);
  assert.deepEqual(a.titles(), ["2"]);
});

test("undo a first merge: the browser is exactly as it was before", async () => {
  const [a] = await two("chrome", "firefox", async (c) => { await c.add("Server side"); });
  const c = await client("chrome");
  await c.add("Own");
  const before = c.tree();
  await c.engine.merge();
  assert.equal(c.titles().length, 2);
  await c.engine.restoreBackup((await c.engine.backups())[0].id);
  assert.deepEqual(c.tree(), before);
  assert.equal((await c.engine.load()).ready, false);
  await a.engine.sync();
});

test("a mass delete here stops; 'remove' goes through", async () => {
  const [a, b] = await two("chrome", "firefox", async (c) => { for (let i = 0; i < 12; i++) await c.add(`b${i}`); });
  for (let i = 0; i < 6; i++) await a.browser.remove(a.find(`b${i}`));
  const r = await a.engine.sync();
  assert.deepEqual([r.hold.way, r.hold.count], ["out", 6]);
  await b.engine.sync();
  assert.equal(b.titles().length, 12);
  await a.engine.answerHold(true);
  const r2 = await b.engine.sync();
  assert.equal(r2.hold.way, "in");
  assert.equal(b.titles().length, 12);
  await b.engine.answerHold(true);
  await same(a, b);
  assert.equal(b.titles().length, 6);
});

test("a mass delete here stops; 'put them back' restores them", async () => {
  const [a, b] = await two("chrome", "firefox", async (c) => {
    const f = await c.folder("F"), g = await c.folder("G", f);
    for (let i = 0; i < 12; i++) await c.add(`b${i}`, undefined, i % 2 ? f : g);
  });
  const before = a.tree();
  a.browser.drop(a.find("F"));
  assert.equal((await a.engine.sync()).hold.way, "out");
  await a.engine.answerHold(false);
  assert.deepEqual(a.tree(), before);
  await settle(a, b);
  await same(a, b);
  assert.equal((await a.engine.load()).hold, null);
});

test("an incoming mass delete stops; 'keep' returns the bookmarks to everyone", async () => {
  const [a, b] = await two("chrome", "firefox", async (c) => { const f = await c.folder("F"); for (let i = 0; i < 12; i++) await c.add(`b${i}`, undefined, f); });
  const before = b.tree();
  a.browser.drop(a.find("F"));
  await a.engine.sync();
  await a.engine.answerHold(true);
  assert.equal((await b.engine.sync()).hold.way, "in");
  await b.engine.answerHold(false);
  assert.deepEqual(b.tree(), before);
  await settle(a, b);
  await same(a, b);
  assert.equal(a.titles().length, 12);
});

test("offline changes are kept and sent later", async () => {
  const [a, b] = await two();
  a.net.down = true;
  await a.add("Made offline");
  await assert.rejects(a.engine.sync(), { code: "offline" });
  a.net.down = false;
  a.boot();
  await settle(a, b);
  assert.deepEqual(b.titles(), ["Made offline"]);
});

test("a lost reply does not duplicate anything", async () => {
  const [a, b] = await two();
  const f = await a.folder("F");
  await a.add("X", undefined, f);
  a.net.loseReply = true;
  await assert.rejects(a.engine.sync());
  await a.add("Y", undefined, f);
  a.boot();
  await settle(a, b);
  await same(a, b);
  assert.deepEqual(b.titles(), ["X", "Y"]);
});

test("a lost reply to an upload can be retried", async () => {
  const [a, b] = await two("chrome", "firefox", async (c) => { await c.add("Old"); });
  a.browser.drop(a.find("Old"));
  await a.add("New");
  const send = a.api.sync.bind(a.api);
  a.api.sync = (body) => { a.net.loseReply = true; return send(body); };
  await assert.rejects(a.engine.upload());
  a.boot();
  await a.engine.upload();
  await settle(b);
  await same(a, b);
  assert.deepEqual(b.titles(), ["New"]);
});

for (const action of ["sync", "merge", "download", "restore"]) {
  test(`stopping the browser at any point during ${action} leaves no damage`, async () => {
    for (let at = 0; ; at++) {
      user = `crash-${action}-${at}`;
      const [a, b] = await two("chrome", "firefox", async (c) => {
        const f = await c.folder("F");
        for (const t of ["1", "2", "3"]) await c.add(t, undefined, f);
        await c.add("4");
      });
      const f = await b.folder("New folder");
      await b.add("5", undefined, f);
      await b.add("6", undefined, f);
      await b.browser.move(b.find("1"), { parentId: f });
      await b.browser.remove(b.find("2"));
      await b.browser.update(b.find("3"), { title: "3b" });
      await b.engine.sync();
      let want = b.titles();
      if (action === "restore") {
        await a.engine.sync();
        want = ["1", "2", "3", "4"];
      }
      if (action === "merge") a.data.clear();
      const [last] = await a.engine.backups();
      a.boot(at);
      let done = false;
      try {
        if (action === "restore") await a.engine.restoreBackup(last.id);
        else await a.engine[action]();
        done = true;
      } catch (e) {
        assert.ok(e instanceof Killed, e.stack);
      }
      a.boot();
      if (action === "restore") {
        if (!done) {
          // Whatever happened, the journal finishes or the user presses Undo again.
          const list = await a.engine.backups();
          await a.engine.restoreBackup(list.find((x) => x.id === last.id).id);
        }
        assert.deepEqual(a.titles(), want, `stopped after step ${at}`);
      } else {
        if (action === "merge" && !(await a.engine.load()).ready) {
          want = ["1", "1", "2", "3", "3b", "4", "5", "6"];     // unpaired browser: old copies are new bookmarks
          await a.engine.merge();
        } else if (action === "merge") want = null;
        await settle(a, b, a);
        await same(a, b);
        if (want && action !== "merge") assert.deepEqual(a.titles(), want, `stopped after step ${at}`);
        const all = a.titles();
        if (action === "merge") assert.deepEqual(all.filter((t) => ["4", "5", "6"].includes(t)), ["4", "5", "6"], `duplicates after step ${at}`);
      }
      if (done) { assert.ok(at > 8, "the action should have many steps"); break; }
    }
  });
}

test("a bookmark renamed right after a crash is not duplicated", async () => {
  for (let at = 0; at < 24; at++) {
    user = `rename-${at}`;
    const [a, b] = await two("chrome", "firefox", async (c) => { await c.add("0"); });
    for (const t of ["1", "2", "3"]) await b.add(t);
    const f = await b.folder("Folder");
    await b.add("4", undefined, f);
    await b.engine.sync();
    a.boot(at);
    await a.engine.sync().catch((e) => assert.ok(e instanceof Killed));
    a.boot();
    for (const id of [...a.browser.need("1").children]) await a.browser.update(id, { title: `${a.browser.need(id).title}x` });
    await settle(a, b);
    await same(a, b);
    assert.equal(b.titles().length, 5, `stopped after step ${at}: ${b.titles()}`);
    assert.equal([...b.browser.nodes.values()].filter((x) => /^Folder/.test(x.title)).length, 1, `folder doubled after step ${at}`);
  }
});

test("a crash while adding the first Firefox-only folder in Chrome recovers", async () => {
  for (let at = 0; at < 14; at++) {
    user = `standin-${at}`;
    const [a, b] = await two("chrome", "firefox", async (c) => { await c.add("0"); });
    await b.add("1", undefined, "menu________");
    await b.engine.sync();
    a.boot(at);
    await a.engine.sync().catch((e) => assert.ok(e instanceof Killed));
    a.boot();
    await settle(a, b);
    await same(a, b);
    assert.deepEqual(a.titles(), ["0", "1"]);
  }
});

test("edits made while changes are being applied survive", async () => {
  const [a, b] = await two("chrome", "firefox", async (c) => { for (let i = 0; i < 6; i++) await c.add(`b${i}`); });
  for (let i = 0; i < 20; i++) await b.add(`n${i}`);
  await b.engine.sync();
  const create = a.browser.create.bind(a.browser);
  let calls = 0;
  a.browser.create = async (x) => {
    if (++calls === 5) { await create({ parentId: "1", title: "typed meanwhile", url: "https://meanwhile.test/" }); a.browser.drop(a.find("b2")); }
    return create(x);
  };
  await a.engine.sync();
  a.browser.create = create;
  await settle(a, b);
  await same(a, b);
  assert.ok(b.titles().includes("typed meanwhile") && !b.titles().includes("b2"));
});

test("server restored from an old copy: browsers merge, nothing is lost", async () => {
  const { copyFileSync, rmSync } = await import("node:fs");
  const { execFileSync } = await import("node:child_process");
  const s = await startServer();
  try {
    const a = await new Client(s, "chrome", "u").pair(), b = await new Client(s, "firefox", "u").pair();
    await a.add("Before");
    await a.engine.merge();
    await b.engine.merge();
    const py = (...args) => execFileSync(process.env.PYTHON || "python3", ["-m", "ribbon.cli", ...args], { cwd: new URL("../../server", import.meta.url).pathname });
    py("dump", s.db, `${s.db}.copy`);
    await a.add("After");
    await settle(a, b);
    s.stop();
    await new Promise((r) => setTimeout(r, 300));
    for (const x of ["-wal", "-shm"]) rmSync(s.db + x, { force: true });
    copyFileSync(`${s.db}.copy`, s.db);
    py("new-epoch", s.db);
    const { spawn } = await import("node:child_process");
    const p = spawn(process.env.PYTHON || "python3", [new URL("serve.py", import.meta.url).pathname, s.db, new URL(s.url).port], { stdio: ["ignore", "pipe", "inherit"] });
    await new Promise((r) => p.stdout.once("data", r));
    try {
      await a.engine.sync();
      await b.engine.sync();
      assert.deepEqual(a.titles(), ["After", "Before"]);
      assert.deepEqual(b.titles(), ["After", "Before"]);
    } finally { p.kill(); }
  } finally { s.stop(); }
});

test("a reset server does not override a paused direction", async () => {
  const [a, b] = await two("chrome", "firefox", async (c) => { await c.add("Shared"); });
  await b.add("From B");
  await b.engine.sync();
  const S = JSON.parse(a.data.get("state"));
  a.data.set("state", JSON.stringify({ ...S, epoch: "older" }));
  for (const way of [{ send: false }, { receive: false }]) {
    await assert.rejects(a.engine.sync(way), { code: "needs_merge" });
    assert.deepEqual(a.titles(), ["Shared"]);
  }
  await a.engine.sync();
  await same(a, b);
});

test("Chrome replacing its bookmark folders triggers a merge, not a mass delete", async () => {
  const [a, b] = await two("chrome", "firefox", async (c) => { for (let i = 0; i < 9; i++) await c.add(`b${i}`); });
  for (const [old, id] of [["1", "901"], ["2", "902"]]) {
    const n = a.browser.nodes.get(old);
    a.browser.drop(old);
    a.browser.put({ ...n, id, children: [] });
    a.browser.top.children.push(id);
  }
  a.browser.bar = "901";
  await a.engine.sync();
  assert.equal((await a.browser.getTree())[0].children[0].children.length, 9);
  await settle(b);
  assert.equal(b.titles().length, 9);
});

test("backups in the browser are limited", async () => {
  const [a, b] = await two();
  for (let i = 0; i < 16; i++) { await b.add(`x${i}`); await b.engine.sync(); await a.engine.sync(); }
  const list = await a.engine.backups();
  assert.ok(list.length <= 11);
  assert.equal([...a.data.keys()].filter((k) => k.startsWith("backup:")).length, list.length);
});

test("5,000 bookmarks merge and sync in reasonable time", async () => {
  const a = await client("chrome"), b = await client("firefox");
  for (let f = 0; f < 50; f++) { const id = await a.folder(`F${f}`); for (let i = 0; i < 100; i++) await a.add(`${f}-${i}`, undefined, id); }
  const t = Date.now();
  await a.engine.merge();
  await b.engine.merge();
  await same(a, b);
  await a.add("one more");
  const t2 = Date.now();
  await a.engine.sync();
  assert.ok(Date.now() - t2 < 3000, "a small change on a large collection should be quick");
  assert.ok(t2 - t < 30000);
});
