// The sync engine. It knows nothing about chrome.* or the page around it.
//
// `state.base` is what this browser and the server agreed on last time, one
// entry per item, keyed by server id:
//   y type, p parent, t title, u url, k position   as the server has them
//   l local id, lt title, lu url                   as this browser stored them
//   n  not sent yet      x  this browser cannot store it
//   d  deleted on the server but kept here, to be sent back
// Local changes are the differences between the browser and lt/lu/p/k.
// A URL that the browser rewrites on saving is therefore never seen as an edit.

import { assignKeys, counter, longestIncreasing } from "./keys.js";

export const ROOTS = ["bar", "menu", "other", "mobile"];
/** Folder names used where a browser lacks one of the top-level folders. */
export const STAND_INS = { menu: "Bookmarks menu (Firefox)", mobile: "Mobile bookmarks" };
export const DEFAULT_GUARD = { guard_on: true, guard_count: 25, guard_percent: 30 };
const RECENT_BACKUPS = 10, DAILY_BACKUPS = 7, SAVE_EVERY = 100;

export function normUrl(url) {
  const m = /^([a-z][a-z0-9+.-]*:\/\/)([^/?#]*)([^]*)$/i.exec(url || "");
  if (!m) return url || "";
  return m[1].toLowerCase() + m[2].toLowerCase() + (m[3] === "" ? "/" : m[3]);
}

const isRoot = (id) => ROOTS.includes(id);
const isForeign = (n) => n.type === "bookmark" && /^place:/i.test(n.url);
const freshState = () => ({ base: {}, roots: {}, cursor: 0, epoch: null, ready: false, journal: null, hold: null });

export class Engine {
  /**
   * browser: BrowserBookmarks or a stand-in
   * store:   {get(key), set(key, value), remove(key)}, all async
   * api:     Api or a stand-in
   */
  constructor({ browser, store, api, now = () => Date.now(), newId = () => crypto.randomUUID() }) {
    Object.assign(this, { browser, store, api, now, newId });
    this.times = new Map();
    this.queue = Promise.resolve();
  }

  /** Runs one operation at a time. */
  exclusive(fn) {
    const run = this.queue.then(fn);
    this.queue = run.catch(() => {});
    return run;
  }

  noteChange(localId) { this.times.set(localId, this.now()); }

  async load() { return { ...freshState(), ...(await this.store.get("state")) }; }
  save(S) { return this.store.set("state", S); }

  // ---- reading the browser ------------------------------------------------

  async read(S) {
    const L = await this.browser.read(S.roots);
    for (const r of ["bar", "other"]) {
      if (!L.roots[r]) throw new Error("The browser did not return its bookmark folders.");
      if (S.roots[r] && S.roots[r] !== L.roots[r]) L.replaced = true;     // only saved once a merge has run
    }
    L.standIns = new Set();
    for (const r of ["menu", "mobile"]) {
      if (L.roots[r]) continue;
      if (S.roots[r] && L.nodes.has(S.roots[r])) {
        L.roots[r] = S.roots[r];
        L.standIns.add(S.roots[r]);
      }
    }
    S.roots = { ...L.roots };
    return L;
  }

  /** Describe the local tree by server id. New nodes get an id and an `n` entry in the base. */
  scan(S, L) {
    const known = new Map();
    for (const [id, b] of Object.entries(S.base)) {
      if (b.l == null) continue;
      if (L.nodes.has(b.l)) known.set(b.l, id);
      else if (b.n || b.d) delete S.base[id];     // the server does not have it either
    }
    const items = new Map(), order = new Map();
    const walk = (localId, id) => {
      const list = [];
      order.set(id, list);
      for (const childId of L.nodes.get(localId).children) {
        const c = L.nodes.get(childId);
        if (!c || isForeign(c) || L.standIns.has(childId)) continue;
        let cid = known.get(childId);
        if (!cid) {
          cid = this.newId();
          known.set(childId, cid);
          S.base[cid] = { y: c.type, p: id, t: c.title, u: c.url, k: null, l: childId, lt: c.title, lu: c.url, n: 1 };
        }
        items.set(cid, { l: childId, y: c.type, p: id, t: c.title, u: c.url });
        list.push(cid);
        if (c.type === "folder") walk(childId, cid);
      }
    };
    for (const r of ROOTS) if (L.roots[r] && L.nodes.has(L.roots[r])) walk(L.roots[r], r);
    return { items, order };
  }

  // ---- finding local changes ----------------------------------------------

  diff(S, loc) {
    const changes = [], keys = new Map(), moved = new Set();
    for (const [folder, list] of loc.order) {
      const r = assignKeys(list.map((id) => {
        const b = S.base[id];
        return { id, key: !b.n && !b.d && b.p === folder ? b.k : null };
      }));
      for (const [id, k] of r.keys) keys.set(id, k);
      for (const id of r.fresh) moved.add(id);
    }
    const now = this.now();
    for (const [id, i] of loc.items) {
      const b = S.base[id];
      const fields = [];
      if (!b.n && !b.d) {
        if (i.t !== b.lt) fields.push("title");
        if (i.u !== b.lu) fields.push("url");
        if (i.p !== b.p) fields.push("parent");
        if (moved.has(id)) fields.push("pos");
        if (!fields.length) continue;
      }
      changes.push({
        op: "put", id, type: b.y, parent: i.p, pos: keys.get(id),
        title: i.t !== b.lt ? i.t : b.t, url: i.u !== b.lu ? i.u : b.u,
        new: !!b.n, restore: !!b.d, fields, at: this.times.get(i.l) ?? now,
      });
    }
    const gone = new Set();
    for (const [id, b] of Object.entries(S.base)) {
      if (b.l != null && !b.n && !b.d && !loc.items.has(id)) gone.add(id);
    }
    // Items this browser cannot show go with the folder that held them.
    for (const [id, b] of Object.entries(S.base)) {
      if (!b.x) continue;
      for (let p = b.p, n = 0; p && !isRoot(p) && n < 1000; p = S.base[p]?.p, n++) {
        if (gone.has(p)) { gone.add(id); break; }
      }
    }
    for (const id of gone) changes.push({ op: "del", id, at: now });
    return { changes, moved };
  }

  /** Record that the server now has these changes. */
  settleSent(S, loc, changes, aliases) {
    for (const c of changes) {
      if (c.op === "del") { delete S.base[c.id]; continue; }
      const b = S.base[c.id], i = loc.items.get(c.id);
      Object.assign(b, { p: c.parent, t: c.title, u: c.url, k: c.pos, lt: i.t, lu: i.u });
      delete b.n;
      delete b.d;
      this.times.delete(i.l);
    }
    for (const [mine, theirs] of Object.entries(aliases)) {
      if (!S.base[mine]) continue;
      if (!S.base[theirs]) S.base[theirs] = S.base[mine];
      delete S.base[mine];
    }
    for (const b of Object.values(S.base)) if (aliases[b.p]) b.p = aliases[b.p];
  }

  // ---- changing the browser -----------------------------------------------

  /**
   * Bring the browser in line with items from the server.
   * Anything the user changed since the last sync is left alone and stays pending.
   * opts.exact   ignore pending changes (used by download and local restore)
   * opts.remove  local ids to delete as well (exact mode)
   * opts.order   "server" to sort every folder as the server does
   * opts.keep    do not delete; mark items to be sent back instead
   */
  async apply(S, items, opts = {}) {
    const { exact = false, keep = false } = opts;
    const L = await this.read(S);
    const { nodes } = L;
    const loc = this.scan(S, L);
    const pendingOrder = exact || opts.order === "server" ? new Set() : this.diff(S, loc).moved;
    const sidOf = new Map([...loc.items].map(([id, i]) => [i.l, id]));
    for (const r of ROOTS) if (L.roots[r]) sidOf.set(L.roots[r], r);
    const dirty = new Set(exact || opts.order === "server" ? loc.order.keys() : []);
    const stats = { added: 0, changed: 0, removed: 0 };
    let writes = 0;
    const made = (await this.store.get("made")) || [];
    const checkpoint = async () => {
      if (++writes % SAVE_EVERY) return;
      await this.save(S);
      made.length = 0;
    };

    const localRoot = async (r) => {
      if (L.roots[r]) return L.roots[r];
      const other = L.roots.other;
      const found = nodes.get(other).children.map((c) => nodes.get(c))
        .find((c) => c?.type === "folder" && c.title === STAND_INS[r] && !(S.base[sidOf.get(c.id)] && !S.base[sidOf.get(c.id)].n));
      let id = found?.id;
      if (found) { delete S.base[sidOf.get(id)]; }
      else {
        id = (await this.browser.create({ parentId: other, type: "folder", title: STAND_INS[r] })).id;
        nodes.set(id, { id, parentId: other, type: "folder", title: STAND_INS[r], url: null, children: [] });
        nodes.get(other).children.push(id);
      }
      L.roots[r] = S.roots[r] = id;
      sidOf.set(id, r);
      await this.save(S);
      return id;
    };

    const make = async (id, b) => {
      const parentId = await localFolder(b.p);
      if (b.y === "separator" && !this.browser.separators) { b.x = 1; b.l = null; return; }
      if (b.y === "folder") {
        // Said before it happens: after a crash, a folder that is neither synced
        // nor listed here must be this one, whatever it is called by then.
        const others = [...nodes.values()].filter((x) => x.type === "folder" && !(S.base[sidOf.get(x.id)] && !S.base[sidOf.get(x.id)].n));
        await this.store.set("making", { id, others: others.map((x) => x.id) });
      }
      let node;
      try {
        node = await this.browser.create({ parentId, type: b.y, title: b.t, url: b.u });
      } catch (e) {
        if (b.y === "folder") throw e;
        b.x = 1;
        b.l = null;
        return;
      }
      Object.assign(b, { l: node.id, lt: b.y === "separator" ? "" : node.title, lu: node.url });
      delete b.x;
      delete b.miss;
      // A short note after every new node; the full state is written less often.
      made.push([id, node.id, b.lt, b.lu]);
      await this.store.set("made", made);
      nodes.set(node.id, { id: node.id, parentId, type: b.y, title: b.lt, url: b.lu, children: [] });
      nodes.get(parentId).children.push(node.id);
      sidOf.set(node.id, id);
      dirty.add(b.p);
      stats.added++;
      await checkpoint();
    };

    /** Local id of a folder, creating it again if it is missing here. */
    const localFolder = async (id) => {
      if (isRoot(id)) return localRoot(id);
      const b = S.base[id];
      if (!b) return localRoot("other");
      if (b.l == null || !nodes.has(b.l)) await make(id, b);
      return b.l;
    };

    const byId = new Map(items.map((i) => [i.id, i]));
    const live = [], placed = new Set();
    for (const i of items) {
      if (i.deleted) continue;
      const chain = [];
      for (let c = i; c && !c.deleted && !placed.has(c.id); c = byId.get(c.parent)) { placed.add(c.id); chain.push(c); }
      live.push(...chain.reverse());
    }

    for (const r of live) {
      const b = S.base[r.id];
      if (!b) {
        S.base[r.id] = { y: r.type, p: r.parent, t: r.title, u: r.url, k: r.pos, l: null };
        await make(r.id, S.base[r.id]);
        continue;
      }
      const server = { t: r.title, u: r.url, p: r.parent, k: r.pos };
      if (b.x) { Object.assign(b, server); continue; }
      const node = nodes.get(b.l);
      if (!node) {
        Object.assign(b, server);
        if (exact || b.miss || b.d || b.l == null) { delete b.d; await make(r.id, b); }
        continue;       // deleted here and not sent yet: stays pending
      }
      delete b.n;
      delete b.d;
      const update = {};
      if (r.title !== b.t && (exact || node.title === b.lt) && node.title !== r.title) update.title = r.title;
      if (r.url !== b.u && (exact || node.url === b.lu) && node.url !== r.url) update.url = r.url;
      // The other browser arrived at the value that is already here.
      if (r.title !== b.t && node.title === r.title) b.lt = node.title;
      if (r.url !== b.u && node.url === r.url) b.lu = node.url;
      if (Object.keys(update).length) {
        let done = null;
        try { done = await this.browser.update(b.l, update); } catch (e) { if (!nodes.has(b.l)) throw e; }
        if (done) {
          if ("title" in update) node.title = b.lt = done.title;
          if ("url" in update) node.url = b.lu = done.url;
          stats.changed++;
          await checkpoint();
        }
      }
      const here = sidOf.get(node.parentId);
      if (r.parent !== here && (exact || here === b.p)) {
        const parentId = await localFolder(r.parent);
        try {
          await this.browser.move(b.l, parentId);
          const old = nodes.get(node.parentId);
          if (old) old.children = old.children.filter((c) => c !== b.l);
          nodes.get(parentId).children.push(b.l);
          node.parentId = parentId;
          dirty.add(r.parent);
          stats.changed++;
          await checkpoint();
        } catch (e) {
          if (exact) throw e;   // otherwise a pending local move is in the way; the server decides
        }
      }
      if (r.pos !== b.k) dirty.add(r.parent);
      Object.assign(b, server);
    }

    const depth = (id) => { let n = 0; for (let c = nodes.get(id); c; c = nodes.get(c.parentId)) n++; return n; };
    const drop = async (localId) => {
      const n = nodes.get(localId);
      try { await this.browser.remove(localId); } catch { return false; }
      nodes.delete(localId);
      const p = nodes.get(n.parentId);
      if (p) p.children = p.children.filter((c) => c !== localId);
      stats.removed++;
      await checkpoint();
      return true;
    };
    const doomed = items.filter((i) => i.deleted && S.base[i.id])
      .map((i) => ({ id: i.id, l: S.base[i.id].l }))
      .map((i) => ({ ...i, depth: i.l != null && nodes.has(i.l) ? depth(i.l) : 0 }))
      .sort((a, b) => b.depth - a.depth);
    for (const { id, l } of doomed) {
      const b = S.base[id], node = l != null && nodes.get(l);
      if (!node) { delete S.base[id]; continue; }
      const edited = b.y !== "folder" && (node.title !== b.lt || node.url !== b.lu || sidOf.get(node.parentId) !== b.p);
      if (keep || (!exact && (edited || node.children.length)) || !(await drop(l))) b.d = 1;
      else delete S.base[id];
    }
    if (opts.remove) {
      const mapped = new Set(live.map((r) => S.base[r.id]?.l));
      const extra = opts.remove.filter((l) => nodes.has(l) && !mapped.has(l)).sort((a, b) => depth(b) - depth(a));
      for (const l of extra) {
        if (await drop(l)) delete S.base[sidOf.get(l)];
      }
    }

    if (dirty.size) await this.reorder(S, dirty, pendingOrder);
    return stats;
  }

  /** Sort folders by server position. Items not synced yet stay next to their neighbour. */
  async reorder(S, folders, pendingOrder) {
    const L = await this.read(S);
    const sidOf = new Map(Object.entries(S.base).filter(([, b]) => b.l != null).map(([id, b]) => [b.l, id]));
    for (const f of folders) {
      const parentId = isRoot(f) ? L.roots[f] : S.base[f]?.l;
      const now = L.nodes.get(parentId)?.children;
      if (!now || now.length < 2) continue;
      const placed = new Set(now.filter((l) => {
        const id = sidOf.get(l), b = S.base[id];
        return b && !b.n && !b.d && b.p === f && b.k && !pendingOrder.has(id);
      }));
      const want = [...placed].sort((x, y) => {
        const a = S.base[sidOf.get(x)].k, b = S.base[sidOf.get(y)].k;
        return a < b ? -1 : a > b ? 1 : sidOf.get(x) < sidOf.get(y) ? -1 : 1;
      });
      now.forEach((l, i) => { if (!placed.has(l)) want.splice(i ? want.indexOf(now[i - 1]) + 1 : 0, 0, l); });
      const at = new Map(now.map((l, i) => [l, i]));
      const stay = longestIncreasing(want.map((l) => at.get(l)), (a, b) => a < b);
      const list = [...now];
      for (let i = 0; i < want.length; i++) {
        if (stay.has(i)) continue;
        const from = list.indexOf(want[i]);
        list.splice(from, 1);
        const to = i ? list.indexOf(want[i - 1]) + 1 : 0;
        list.splice(to, 0, want[i]);
        if (from !== to) await this.browser.move(want[i], parentId, to, { parentId, index: from });
      }
    }
  }

  // ---- backups in this browser --------------------------------------------

  async backup(S, reason) {
    const loc = this.scan(S, await this.read(S));
    const items = [];
    for (const [parent, list] of loc.order) {
      list.forEach((id, n) => {
        const i = loc.items.get(id);
        items.push({ id, l: i.l, type: i.y, parent, title: i.t, url: i.u, pos: counter(n) });
      });
    }
    const id = `backup:${this.newId()}`;
    const meta = { id, at: this.now(), reason, bookmarks: items.filter((i) => i.type === "bookmark").length };
    await this.store.set(id, { items, base: S.base, cursor: S.cursor, epoch: S.epoch, ready: S.ready });
    const all = [meta, ...((await this.store.get("backups")) || [])];
    const days = new Set(), keep = all.filter((b, n) => {
      const day = new Date(b.at).toDateString();
      const first = !days.has(day) && days.size < DAILY_BACKUPS;
      days.add(day);
      return n < RECENT_BACKUPS || first;
    });
    await this.store.set("backups", keep);
    for (const b of all) if (!keep.includes(b)) await this.store.remove(b.id);
    return meta;
  }

  async backups() { return (await this.store.get("backups")) || []; }

  /** Put this browser back to a backup. The caller pauses syncing afterwards. */
  restoreBackup(id) {
    return this.exclusive(async () => {
      const B = await this.store.get(id);
      if (!B) throw new Error("That backup no longer exists.");
      let S = await this.load();
      await this.recover(S);
      await this.backup(S, "undo");
      const L = await this.read(S);
      const loc = this.scan(S, L);
      const usable = (l) => l != null && L.nodes.has(l);
      const base = {}, used = new Set();
      for (const i of B.items) {
        const l = [i.l, S.base[i.id]?.l].find((x) => usable(x) && !used.has(x));
        if (l === undefined) continue;
        used.add(l);
        const n = L.nodes.get(l);
        base[i.id] = { y: i.type, p: null, t: n.title, u: n.url, k: "", l, lt: n.title, lu: n.url };
      }
      const remove = [...loc.items.values()].map((i) => i.l).filter((l) => !used.has(l));
      const items = B.items.map((i) => ({ ...i, deleted: false }));
      S.base = base;
      const stats = await this.applyJournaled(S, items, B.cursor, { exact: true, remove }, { ...B, items: undefined });
      return stats;
    });
  }

  // ---- crash safety ---------------------------------------------------------

  /** Apply with a journal, so that a stopped browser finishes the job next time. */
  async applyJournaled(S, items, rev, opts = {}, then = null) {
    await this.store.set("made", []);
    await this.store.remove("making");
    S.journal = { items, rev, opts, then };
    await this.save(S);
    return this.finish(S);
  }

  async finish(S) {
    const { items, rev, opts, then } = S.journal;
    const stats = await this.apply(S, items, opts);
    if (then) {
      // Local restore: go back to what was agreed when the backup was taken.
      const base = then.base;
      for (const [id, b] of Object.entries(S.base)) if (base[id]) base[id].l = b.l;
      S.base = base;
      S.epoch = then.epoch;
      S.ready = then.ready;
      S.hold = null;
    }
    S.cursor = rev;
    S.journal = null;
    await this.save(S);
    return stats;
  }

  /** If the last run stopped halfway, recognise what it already created and finish it. */
  async recover(S) {
    if (!S.journal) return;
    const L = await this.read(S);
    const byId = new Map(S.journal.items.map((i) => [i.id, i]));
    for (const [id, l, lt, lu] of (await this.store.get("made")) || []) {
      const i = byId.get(id), b = S.base[id];
      if (!L.nodes.has(l) || (!b && !i) || L.nodes.has(b?.l)) continue;
      S.base[id] = { ...(b || { y: i.type, p: i.parent, t: i.title, u: i.url, k: i.pos }), l, lt, lu };
      delete S.base[id].x;
      delete S.base[id].miss;
    }
    const mapped = new Set(Object.values(S.base).map((b) => b.l));
    const making = await this.store.get("making");
    if (making && !L.nodes.has(S.base[making.id]?.l) && (S.base[making.id] || byId.has(making.id))) {
      const tops = new Set(Object.values(L.roots));
      const c = [...L.nodes.values()].find((x) => x.type === "folder" && !tops.has(x.id) && !mapped.has(x.id) && !making.others.includes(x.id));
      if (c) {
        const i = byId.get(making.id), b = S.base[making.id] || { y: i.type, p: i.parent, t: i.title, u: null, k: i.pos };
        S.base[making.id] = { ...b, l: c.id, lt: b.t, lu: null };
        delete S.base[making.id].miss;
        mapped.add(c.id);
      }
    }
    const waiting = new Map();
    for (const i of S.journal.items) {
      const b = S.base[i.id];
      if (i.deleted || b?.x || (b?.l != null && L.nodes.has(b.l))) continue;
      if (!waiting.has(i.parent)) waiting.set(i.parent, []);
      waiting.get(i.parent).push(i);
    }
    const remove = new Set(S.journal.opts?.remove || []);
    const walk = (localId, id) => {
      const list = waiting.get(id) || [];
      for (const childId of L.nodes.get(localId)?.children || []) {
        const c = L.nodes.get(childId);
        if (!mapped.has(childId) && !remove.has(childId)) {
          const n = list.findIndex((i) => i.type === c.type && (c.type === "separator" || i.title.trim() === c.title.trim())
            && normUrl(i.url) === normUrl(c.url));
          if (n >= 0) {
            const [i] = list.splice(n, 1);
            S.base[i.id] = { y: i.type, p: i.parent, t: i.title, u: i.url, k: "", l: childId, lt: c.title, lu: c.url };
            mapped.add(childId);
          }
        }
      }
      for (const [cid, b] of Object.entries(S.base)) {
        if (b.y === "folder" && b.l != null && L.nodes.get(b.l)?.parentId === localId) walk(b.l, cid);
      }
    };
    for (const r of ROOTS) if (L.roots[r]) walk(L.roots[r], r);
    // The very last bookmark created may have been renamed or moved since.
    const left = [...waiting.values()].flat().filter((i) => i.type === "bookmark");
    for (const c of L.nodes.values()) {
      if (c.type !== "bookmark" || mapped.has(c.id) || remove.has(c.id) || isForeign(c)) continue;
      const n = left.findIndex((i) => normUrl(i.url) === normUrl(c.url));
      if (n < 0) continue;
      const [i] = left.splice(n, 1);
      S.base[i.id] = { y: i.type, p: i.parent, t: i.title, u: i.url, k: i.pos, l: c.id, lt: i.title, lu: c.url };
    }
    await this.finish(S);
  }

  // ---- matching two unrelated trees -----------------------------------------

  /** Pair up local and server items. Returns the local ids and server ids left over. */
  async bind(S, items, prefer, protect = new Set()) {
    S.base = {};
    let L = await this.read(S);
    for (const r of ["menu", "mobile"]) {
      if (L.roots[r] || !items.some((i) => i.parent === r)) continue;
      const found = L.nodes.get(L.roots.other).children.map((c) => L.nodes.get(c))
        .find((c) => c.type === "folder" && c.title === STAND_INS[r]);
      if (found) S.roots[r] = found.id;
    }
    L = await this.read(S);
    const children = new Map();
    for (const i of items) {
      if (!children.has(i.parent)) children.set(i.parent, []);
      children.get(i.parent).push(i);
    }
    for (const g of children.values()) g.sort((a, b) => (a.pos < b.pos ? -1 : a.pos > b.pos ? 1 : a.id < b.id ? -1 : 1));
    const matched = new Set();
    const pair = (localId, id) => {
      const mine = L.nodes.get(localId).children.map((c) => L.nodes.get(c)).filter((c) => !isForeign(c) && !L.standIns.has(c.id) && !protect.has(c.id));
      const theirs = [...(children.get(id) || [])];
      const take = (same) => {
        for (const m of [...mine]) {
          const n = theirs.findIndex((t) => t.type === m.type && same(m, t));
          if (n < 0) continue;
          const [t] = theirs.splice(n, 1);
          mine.splice(mine.indexOf(m), 1);
          matched.add(t.id);
          const v = prefer === "server" ? { t: m.title, u: m.url } : { t: t.title, u: t.url };
          S.base[t.id] = { y: t.type, p: id, ...v, k: t.pos, l: m.id, lt: v.t, lu: v.u };
          if (t.type === "folder") pair(m.id, t.id);
        }
      };
      take((m, t) => m.title === t.title && normUrl(m.url) === normUrl(t.url));
      take((m, t) => m.type === "bookmark" && normUrl(m.url) === normUrl(t.url));
    };
    for (const r of ROOTS) if (L.roots[r]) pair(L.roots[r], r);
    const loc = this.scan(S, L);
    return {
      loc,
      extraLocal: [...loc.items].filter(([id]) => S.base[id].n).map(([, i]) => i),
      missing: items.filter((i) => !matched.has(i.id)),
    };
  }

  /** Local node ids of the given folders and everything inside them. */
  subtreeOf(L, keep) {
    const out = new Set();
    const add = (id) => {
      if (out.has(id) || !L.nodes.has(id)) return;
      out.add(id);
      for (const c of L.nodes.get(id).children) add(c);
    };
    for (const id of keep || []) add(id);
    return out;
  }

  // ---- operations -------------------------------------------------------------

  /** What an action would do, without doing it. */
  preview() {
    return this.exclusive(async () => {
      const S = structuredClone(await this.load());
      const server = await this.api.state();
      const { loc, extraLocal, missing } = await this.bind(S, server.items, "local");
      const count = (list) => list.filter((i) => (i.y || i.type) === "bookmark").length;
      const titles = (list) => list.filter((i) => (i.y || i.type) === "bookmark").slice(0, 5).map((i) => i.t || i.title || i.u || i.url);
      let differ = 0;
      for (const [id, i] of loc.items) {
        const b = S.base[id];
        if (!b.n && (i.t !== b.lt || normUrl(i.u) !== normUrl(b.lu))) differ++;
      }
      const folders = [];
      const under = (id) => (loc.order.get(id) || []).reduce(
        (s, cid) => s + (loc.items.get(cid).y === "bookmark" ? 1 : loc.items.get(cid).y === "folder" ? under(cid) : 0), 0);
      const walk = (id, depth, parent) => {
        for (const cid of loc.order.get(id) || []) {
          const i = loc.items.get(cid);
          if (i.y !== "folder") continue;
          folders.push({ id: i.l, title: i.t, depth, count: under(cid), parent });
          walk(cid, depth + 1, i.l);
        }
      };
      for (const r of ROOTS) walk(r, 0, null);
      return {
        onlyHere: count(extraLocal), onlyServer: count(missing), differ,
        hereTotal: count([...loc.items.values()]), serverTotal: count(server.items),
        onlyHereTitles: titles(extraLocal), onlyServerTitles: titles(missing), localFolders: folders,
      };
    });
  }

  merge() { return this.exclusive(() => this._merge()); }

  async _merge(reason = "merge") {
    const S = await this.load();
    await this.recover(S);
    if (S.ready) await this.backup(S, reason);
    const server = await this.api.state();
    if (!S.ready) this.scan(S, await this.read(S)), await this.backup(S, reason);
    await this.bind(S, server.items, "server");
    S.epoch = server.epoch;
    S.ready = true;
    S.hold = null;
    const got = await this.applyJournaled(S, server.items, server.rev, { order: "server" });
    const rest = await this._sync({ backup: false });
    return { sent: rest.sent, received: got, hold: rest.hold };
  }

  /**
   * One-time download: this browser becomes a copy of the server.
   * keep: local folder ids to protect. They and their contents stay here and,
   * because syncing resumes, ride the next sync up to the server and the others.
   */
  download(keep = []) {
    return this.exclusive(async () => {
      const S = await this.load();
      await this.recover(S);
      const server = await this.api.state();
      const L = await this.read(S);
      this.scan(S, L);
      await this.backup(S, "download");
      const protect = this.subtreeOf(L, keep);
      const { extraLocal } = await this.bind(S, server.items, "server", protect);
      S.epoch = server.epoch;
      S.ready = true;
      S.hold = null;
      const remove = extraLocal.map((i) => i.l).filter((l) => !protect.has(l));
      const received = await this.applyJournaled(S, server.items, server.rev, { exact: true, remove });
      return { sent: 0, received };
    });
  }

  /** One-time upload: the server becomes a copy of this browser. */
  upload() {
    return this.exclusive(async () => {
      const S = await this.load();
      await this.recover(S);
      const unsupported = new Set(Object.entries(S.base).filter(([, b]) => b.x).map(([id]) => id));
      for (let attempt = 0; ; attempt++) {
        const server = await this.api.state();
        const { loc, missing } = await this.bind(S, server.items, "local");
        const { changes } = this.diff(S, loc);
        // Leave alone what this browser cannot store, as long as its folder is still there.
        const cannotShow = (i) => (i.type === "separator" && !this.browser.separators) || unsupported.has(i.id);
        for (const i of missing) {
          if (cannotShow(i) && (isRoot(i.parent) || S.base[i.parent])) {
            S.base[i.id] = { y: i.type, p: i.parent, t: i.title, u: i.url, k: i.pos, l: null, x: 1 };
          } else changes.push({ op: "del", id: i.id });
        }
        try {
          const r = await this.api.sync({ epoch: server.epoch, cursor: server.rev, changes, receive: false,
            mode: "overwrite", expect_rev: server.rev, now: this.now() });
          this.settleSent(S, loc, changes, r.aliases);
          Object.assign(S, { epoch: r.epoch, cursor: r.rev, ready: true, hold: null });
          await this.save(S);
          return { sent: changes.length, received: { added: 0, changed: 0, removed: 0 } };
        } catch (e) {
          if (e.code !== "moved" || attempt >= 4) throw e;
        }
      }
    });
  }

  /**
   * The regular sync: send local changes, then apply what others changed.
   * opts.send / opts.receive   either direction can be off (paused)
   * opts.confirm               the user agreed to a large removal: "out" or "in"
   * opts.keep                  the user refused an incoming removal
   * opts.onlyIfChanged         skip the request when nothing changed here
   */
  sync(opts = {}) { return this.exclusive(() => this._sync(opts)); }

  async _sync(opts = {}) {
    const { send = true, receive = true, confirm, keep = false, status } = opts;
    const nothing = { sent: 0, received: { added: 0, changed: 0, removed: 0 } };
    const S = await this.load();
    if (!S.ready || (!send && !receive)) return nothing;
    await this.recover(S);
    const L = await this.read(S);
    // Starting over needs both directions, so it must not override a pause.
    const startOver = (reason) => {
      if (send && receive) return this._merge(reason);
      throw Object.assign(new Error("The server or this browser was reset, so both have to be merged again. Choose “Merge now” when you are ready."), { code: "needs_merge" });
    };
    if (L.replaced) return startOver("merge");
    const loc = this.scan(S, L);
    const changes = send ? this.diff(S, loc).changes : [];
    if (opts.onlyIfChanged && !changes.length) return nothing;
    // New ids are saved first: if the answer is lost, the retry uses the same ones.
    await this.save(S);
    let r;
    try {
      r = await this.api.sync({ epoch: S.epoch, cursor: S.cursor, changes, receive, confirm: confirm === "out", now: this.now(), status });
    } catch (e) {
      if (e.code === "epoch") return startOver("server restored");
      if (e.code === "mass_delete") {
        S.hold = { way: "out", count: e.data.count, total: e.data.total, sample: e.data.sample, at: this.now() };
        await this.save(S);
        return { ...nothing, hold: S.hold };
      }
      throw e;
    }
    this.settleSent(S, loc, changes, r.aliases);
    S.guard = r.guard;
    S.hold = null;
    const out = { ...nothing, sent: changes.length };
    if (receive) {
      const items = r.items;
      if (r.full) {
        const there = new Set(items.map((i) => i.id));
        for (const id of Object.keys(S.base)) if (!there.has(id) && !S.base[id].n) items.push({ id, deleted: true });
      }
      const gone = items.filter((i) => i.deleted && S.base[i.id] && L.nodes.has(S.base[i.id].l));
      const g = { ...DEFAULT_GUARD, ...S.guard };
      if (g.guard_on && confirm !== "in" && !keep
        && (gone.length >= g.guard_count || (gone.length >= 5 && gone.length * 100 >= g.guard_percent * loc.items.size))) {
        S.hold = { way: "in", count: gone.length, total: loc.items.size, at: this.now(),
          sample: gone.map((i) => S.base[i.id]).filter((b) => b.y === "bookmark").slice(0, 5).map((b) => b.t || b.u) };
        await this.save(S);
        return { ...out, hold: S.hold };
      }
      const matters = items.some((i) => {
        const b = S.base[i.id];
        if (i.deleted) return !!b;
        return !b || i.title !== b.t || i.url !== b.u || i.parent !== b.p || i.pos !== b.k;
      });
      if (matters) {
        if (opts.backup !== false) await this.backup(S, "sync");
        out.received = await this.applyJournaled(S, items, r.rev, { keep });
      } else S.cursor = r.rev;
    }
    await this.save(S);
    return out;
  }

  /** Answer a paused large removal. yes = remove everywhere, no = keep the bookmarks. */
  answerHold(yes) {
    return this.exclusive(async () => {
      const S = await this.load();
      const way = S.hold?.way;
      if (!way) return this._sync();
      if (yes) return this._sync({ confirm: way });
      if (way === "in") {
        await this._sync({ keep: true });
        return this._sync();
      }
      // Bring back what was deleted here.
      const L = await this.read(S);
      const lost = new Set();
      for (const [id, b] of Object.entries(S.base)) {
        if (b.l != null && !L.nodes.has(b.l) && !b.n) { b.miss = 1; lost.add(id); }
      }
      const server = await this.api.state();
      S.hold = null;
      await this.applyJournaled(S, server.items.filter((i) => lost.has(i.id)), S.cursor);
      return this._sync();
    });
  }

  /** Number of local changes waiting to be sent. */
  pending() {
    return this.exclusive(async () => {
      const S = await this.load();
      if (!S.ready || S.journal) return 0;
      return this.diff(S, this.scan(S, await this.read(S))).changes.length;
    });
  }
}
