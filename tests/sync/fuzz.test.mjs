// Random edits in several browsers with outages, crashes, lost replies and pauses.
// Set SEEDS=500 for a longer run, or SEED=n to repeat one failure.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { Client, Killed, serverTree, startServer } from "./harness.mjs";
import { rng } from "./random.mjs";

let server;
before(async () => { server = await startServer(); });
after(() => server.stop());

const KINDS = ["chrome", "firefox", "chrome-mobile"];
const seeds = process.env.SEED ? [Number(process.env.SEED)] : Array.from({ length: Number(process.env.SEEDS || 40) }, (_, i) => i + 1);

async function run(seed, { wild }) {
  const r = rng(seed * (wild ? 7919 : 1));
  const user = `f${wild ? "w" : ""}${seed}`;
  const log = [], added = new Map(), deleted = new Set();
  let n = 0;
  const clients = [];
  for (let i = 0; i < 2 + r.int(2); i++) clients.push(await new Client(server, r.pick(KINDS), user).pair());
  const skew = new Map(clients.map((c) => [c, (r.int(3) - 1) * 86400_000 * 30]));
  for (const c of clients) { const s = skew.get(c); c.clock = () => Date.now() + s; c.boot(); }

  const standIn = (x) => /^(Bookmarks menu \(Firefox\)|Mobile bookmarks)$/.test(x.title);
  const nodes = (c, pred) => [...c.browser.nodes.values()].filter((x) => x.parentId && x.parentId !== c.browser.top.id && !standIn(x) && pred(x));
  const folders = (c) => [...c.browser.nodes.values()].filter((x) => x.children && x.id !== c.browser.top.id && !standIn(x));
  const under = (c, x) => (x.children ? x.children.flatMap((k) => under(c, c.browser.need(k))) : x.url ? [x.url] : []);

  const edit = async (c) => {
    const b = c.browser, kind = r.int(100);
    if (kind < 40) {
      const f = r.pick(folders(c));
      const shared = r.chance(0.15);
      const url = shared ? `https://shared.test/${r.int(5)}` : `https://u.test/${seed}/${n++}`;
      const m = await b.create({ parentId: f.id, title: r.pick(["Alpha", "Beta", "", "Zoë 🎈", `t${n}`]), url, index: r.int(f.children.length + 1) });
      if (!shared) added.set(url, true);
      c.engine.noteChange(m.id);
      log.push(`${c.kind} add ${url} in ${f.title}`);
    } else if (kind < 52) {
      const f = r.pick(folders(c));
      await b.create({ parentId: f.id, title: `F${r.int(8)}`, ...(c.kind === "firefox" && { type: "folder" }), index: r.int(f.children.length + 1) });
      log.push(`${c.kind} folder in ${f.title}`);
    } else if (kind < 55 && c.kind === "firefox") {
      await b.create({ parentId: r.pick(folders(c)).id, type: "separator" });
    } else if (kind < 70) {
      const x = r.pick(nodes(c, (y) => y.type !== "separator") );
      if (x) { await b.update(x.id, { title: `edit${r.int(1000)}` }); c.engine.noteChange(x.id); log.push(`${c.kind} rename ${x.url || "folder"}`); }
    } else if (kind < 88) {
      const x = r.pick(nodes(c, () => true)), f = r.pick(folders(c));
      if (x) try { await b.move(x.id, { parentId: f.id, index: r.int(f.children.length + 1) }); log.push(`${c.kind} move ${x.url || x.title} to ${f.title}`); } catch { /* into itself */ }
    } else {
      const x = r.pick(nodes(c, () => true));
      if (x) { for (const u of under(c, x)) deleted.add(u); b.drop(x.id); log.push(`${c.kind} delete ${x.url || x.title}`); }
    }
  };
  const quiet = async (p) => {
    try { return await p; } catch (e) {
      if (e instanceof Killed || e.code === "offline") return {};
      throw e;
    }
  };
  const act = async (c) => {
    const x = r.int(100);
    if (x < 8) c.net.down = !c.net.down;
    if (x >= 8 && x < 18) c.net.loseReply = true;
    if (x >= 18 && x < 28) c.boot(r.int(12));
    const ready = (await c.engine.load()).ready;
    if (!ready) await quiet(c.engine.merge());
    else if (wild && r.chance(0.12)) {
      const list = await c.engine.backups();
      const op = r.pick(["upload", "download", "merge", "restore"]);
      log.push(`${c.kind} ${op}`);
      if (op !== "restore") await quiet(c.engine[op]());
      else if (list.length) await quiet(c.engine.restoreBackup(r.pick(list).id));
    } else {
      const res = await quiet(c.engine.sync(r.pick([{}, {}, {}, { send: false }, { receive: false }])));
      log.push(`${c.kind} sync ${JSON.stringify(res)}`);
      if (res.hold) {
        const yes = r.chance(0.7);
        await quiet(c.engine.answerHold(yes));
      }
    }
    if (x >= 18 && x < 28) c.boot();
  };

  try {
    for (let round = 0; round < 14; round++) {
      for (const c of clients) for (let i = r.int(6); i > 0; i--) await edit(c);
      const order = clients.filter(() => r.chance(0.7));
      if (r.chance(0.4)) await Promise.all(order.map(act));      // at the same moment
      else for (const c of order) await act(c);
    }
    for (const c of clients) { c.net.down = false; c.net.loseReply = false; c.boot(); }
    for (let i = 0; i < 6; i++) for (const c of clients) {
      if (!(await c.engine.load()).ready) await c.engine.merge();
      const res = await c.engine.sync();
      if (res.hold) await c.engine.answerHold(!wild ? true : r.chance(0.8));
    }
    const want = await serverTree(server, user);
    for (const c of clients) assert.deepEqual(c.tree(), want, `${c.kind} differs from the server`);
    const rev = (await server.web(user, "overview")).rev;
    for (const c of clients) assert.equal((await c.engine.sync()).sent, 0, "still sending after settling");
    assert.equal((await server.web(user, "overview")).rev, rev);
    const urls = clients[0].titles && [...clients[0].browser.nodes.values()].filter((x) => x.url).map((x) => x.url);
    if (!wild) {
      for (const u of added.keys()) if (!deleted.has(u)) assert.ok(urls.includes(u), `lost ${u}`);
      const own = urls.filter((u) => added.has(u));
      assert.equal(new Set(own).size, own.length, `duplicates: ${own.filter((u, i) => own.indexOf(u) !== i)}`);
    }
  } catch (e) {
    e.message = `seed ${seed}${wild ? " (wild)" : ""}: ${e.message}\n${process.env.SEED ? log.join("\n") : ""}`;
    e.stack = e.message; throw e;
  }
}

test("browsers always agree, nothing is lost or duplicated", async () => {
  const bad = [];
  for (const s of seeds) try { await run(s, { wild: false }); } catch (e) { bad.push(e); }
  if (bad.length) throw new Error(`${bad.length} of ${seeds.length} failed\n${bad.slice(0, 4).map((e) => e.stack.slice(0, process.env.SEED ? 1e6 : 2500)).join("\n\n")}`);
});

test("browsers agree even with uploads, downloads and restores mixed in", async () => {
  const bad = [];
  for (const s of seeds) try { await run(s, { wild: true }); } catch (e) { bad.push(e); }
  if (bad.length) throw new Error(`${bad.length} of ${seeds.length} failed\n${bad.slice(0, 4).map((e) => e.stack.slice(0, process.env.SEED ? 1e6 : 2500)).join("\n\n")}`);
});
