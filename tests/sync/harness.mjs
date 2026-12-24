import { spawn } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BrowserBookmarks } from "../../extension/src/core/adapter.js";
import { Api, ApiError } from "../../extension/src/core/api.js";
import { Engine, STAND_INS, normUrl } from "../../extension/src/core/engine.js";

export async function startServer() {
  const dir = mkdtempSync(join(tmpdir(), "ribbon-"));
  const db = join(dir, "ribbon.db");
  const proc = spawn(process.env.PYTHON || "python3", [new URL("serve.py", import.meta.url).pathname, db], { stdio: ["ignore", "pipe", "inherit"] });
  const port = await new Promise((ok, bad) => { proc.stdout.once("data", (d) => ok(String(d).trim())); proc.once("exit", bad); });
  const url = `http://127.0.0.1:${port}`;
  return {
    url, db, stop: () => proc.kill(),
    web: async (user, path, body, method) => {
      const r = await fetch(`${url}/web/${path}`, { method: method || (body ? "POST" : "GET"),
        headers: { "Ynh-User": user, "X-Ribbon-Web": "1", "Content-Type": "application/json" }, body: body && JSON.stringify(body) });
      if (!r.ok) throw new Error(`${path}: ${r.status} ${await r.text()}`);
      return r.json();
    },
  };
}

/** In-memory copy of the browser.bookmarks API with each browser's quirks. */
export class FakeBrowser {
  constructor(kind) {
    this.kind = kind;
    this.n = 100;
    this.nodes = new Map();
    this.top = this.put({ id: kind === "firefox" ? "root________" : "0", children: [] });
    const roots = kind === "firefox"
      ? [["menu________"], ["toolbar_____"], ["unfiled_____"], ["mobile______"]]
      : [["1", "bookmarks-bar"], ["2", "other"], ...(kind === "chrome-mobile" ? [["3", "mobile"]] : [])];
    for (const [id, folderType] of roots) {
      this.put({ id, parentId: this.top.id, title: id, children: [], type: "folder", ...(folderType && { folderType, syncing: false }) });
      this.top.children.push(id);
    }
    [this.bar, this.other] = kind === "firefox" ? ["toolbar_____", "unfiled_____"] : ["1", "2"];
  }
  put(n) { this.nodes.set(n.id, n); return n; }
  need(id) { const n = this.nodes.get(id); if (!n) throw new Error(`Can't find bookmark for id ${id}`); return n; }
  out(n, deep) {
    const r = { id: n.id, parentId: n.parentId, title: n.title };
    if (n.parentId) r.index = this.need(n.parentId).children.indexOf(n.id);
    if (n.url !== undefined) r.url = n.url;
    if (this.kind === "firefox") { r.type = n.type; if (n.type === "separator") r.url = "data:"; }
    if (n.folderType) { r.folderType = n.folderType; r.syncing = n.syncing; }
    if (deep && n.children) r.children = n.children.map((c) => this.out(this.need(c), true));
    return r;
  }
  url(u) {
    if (this.kind === "firefox") return String(u);
    return new URL(u).href;     // Chrome refuses invalid URLs and rewrites valid ones
  }
  async getTree() { return [this.out(this.top, true)]; }
  async create({ parentId, index, title, url, type }) {
    const p = this.need(parentId);
    if (!p.children || p === this.top) throw new Error("Can't modify the root bookmark folders.");
    const t = type || (url ? "bookmark" : "folder");
    if (this.kind !== "firefox" && t === "separator") throw new Error("Unexpected property: 'type'.");
    const n = { id: this.kind === "firefox" ? `ff${this.n++}`.padEnd(12, "_") : String(this.n++), parentId, title: title || "", type: t };
    if (t === "bookmark") n.url = this.url(url);
    if (t === "folder") n.children = [];
    this.put(n);
    p.children.splice(index ?? p.children.length, 0, n.id);
    return this.out(n);
  }
  async update(id, { title, url }) {
    const n = this.need(id);
    if (n.parentId === this.top.id) throw new Error("Can't modify the root bookmark folders.");
    if (url !== undefined) n.url = this.url(url);
    if (title !== undefined) n.title = title;
    return this.out(n);
  }
  async move(id, { parentId, index }) {
    const n = this.need(id), from = this.need(n.parentId), to = this.need(parentId ?? n.parentId);
    if (!to.children) throw new Error("Parameter 'parentId' does not specify a folder.");
    for (let c = to; c; c = this.nodes.get(c.parentId)) if (c === n) throw new Error("Can't move a folder to itself or its descendant.");
    const old = from.children.indexOf(id);
    if (index !== undefined && (index < 0 || index > to.children.length)) throw new Error("Index out of bounds.");
    let at = index ?? to.children.length;
    if (from === to && this.kind !== "firefox" && at > old) at--;      // Chrome counts the old slot
    from.children.splice(old, 1);
    to.children.splice(Math.min(at, to.children.length), 0, id);
    n.parentId = to.id;
    return this.out(n);
  }
  async remove(id) {
    const n = this.need(id);
    if (n.children?.length) throw new Error("Can't remove non-empty folder (use recursive to force).");
    this.drop(id);
  }
  drop(id) {
    const n = this.need(id);
    for (const c of [...(n.children || [])]) this.drop(c);
    const p = this.need(n.parentId);
    p.children.splice(p.children.indexOf(id), 1);
    this.nodes.delete(id);
  }
}

export class Killed extends Error {}

/** A browser with the extension installed. */
export class Client {
  constructor(server, kind = "chrome", user = "u0") {
    Object.assign(this, { server, kind, user });
    this.browser = new FakeBrowser(kind);
    this.data = new Map();
    this.clock = () => Date.now();
    this.net = {};          // {down, loseReply}
    this.boot();
  }

  /** Start (or restart) the extension. Only the browser and stored data survive. */
  boot(killAfter = Infinity) {
    const life = { left: killAfter };
    const step = async (fn) => {
      if (life.left-- <= 0) { life.left = 0; throw new Killed(); }
      return fn();
    };
    const raw = {};
    for (const m of ["create", "update", "move", "remove"]) raw[m] = (...a) => step(() => this.browser[m](...a));
    raw.getTree = () => this.browser.getTree();
    const store = {
      get: async (k) => { const v = this.data.get(k); return v === undefined ? undefined : JSON.parse(v); },
      set: (k, v) => step(() => { this.data.set(k, JSON.stringify(v)); }),
      remove: (k) => step(() => { this.data.delete(k); }),
    };
    const fetcher = async (url, init) => {
      if (this.net.down) throw new TypeError("network");
      const r = await fetch(url, init);
      if (this.net.loseReply) { await r.text(); this.net.loseReply = false; throw new TypeError("connection reset"); }
      return r;
    };
    this.api = new Api(this.server.url, this.token, fetcher);
    this.engine = new Engine({ browser: new BrowserBookmarks(raw, this.kind === "firefox"), store, api: this.api, now: () => this.clock() });
    return this;
  }

  async pair() {
    const { code } = await this.server.web(this.user, "pair", {});
    const r = await this.api.pair(code, this.kind, this.kind === "firefox" ? "firefox" : "chrome");
    this.token = this.api.token = r.token;
    this.device = r.device;
    return this;
  }

  // Shorthand for the user editing bookmarks.
  add(title, url = `https://${title.toLowerCase().replace(/\W+/g, "-")}.test/`, parentId = this.browser.bar, index) {
    return this.browser.create({ parentId, title, url, index }).then((n) => n.id);
  }
  folder(title, parentId = this.browser.bar, index) {
    return this.browser.create({ parentId, title, index, ...(this.kind === "firefox" && { type: "folder" }) }).then((n) => n.id);
  }
  find(title) {
    const all = [...this.browser.nodes.values()].filter((n) => n.title === title && n.parentId !== this.browser.top.id);
    if (all.length !== 1) throw new Error(`${all.length} items titled ${title} in ${this.kind}`);
    return all[0].id;
  }
  titles() { return [...this.browser.nodes.values()].filter((n) => n.url).map((n) => n.title).sort(); }

  /** Tree as nested lists under neutral root names, for comparing browsers. */
  tree({ separators = false } = {}) {
    const B = this.browser, names = { toolbar_____: "bar", menu________: "menu", unfiled_____: "other", mobile______: "mobile", 1: "bar", 2: "other", 3: "mobile" };
    const out = { bar: [], menu: [], other: [], mobile: [] };
    const walk = (id) => B.need(id).children.map((c) => B.need(c)).filter((c) => (separators || c.type !== "separator") && !/^place:/.test(c.url || ""))
      .map((c) => (c.children ? { f: c.title, c: walk(c.id) } : c.type === "separator" ? "---" : `${c.title} <${normUrl(c.url)}>`));
    for (const id of B.top.children) out[names[id]] = walk(id);
    if (this.kind !== "firefox") for (const r of ["menu", "mobile"]) {
      if (r === "mobile" && this.kind === "chrome-mobile") continue;
      const i = out.other.findIndex((x) => x.f === STAND_INS[r]);
      if (i >= 0) [{ c: out[r] }] = out.other.splice(i, 1);
    }
    return out;
  }
}

/** The server's tree in the same shape. */
export async function serverTree(server, user = "u0", { separators = false } = {}) {
  const { items } = await server.web(user, "items");
  const kids = (p) => items.filter((i) => i.parent === p).sort((a, b) => (a.pos < b.pos ? -1 : a.pos > b.pos ? 1 : a.id < b.id ? -1 : 1))
    .filter((i) => separators || i.type !== "separator")
    .map((i) => (i.type === "folder" ? { f: i.title, c: kids(i.id) } : i.type === "separator" ? "---" : `${i.title} <${normUrl(i.url)}>`));
  return { bar: kids("bar"), menu: kids("menu"), other: kids("other"), mobile: kids("mobile") };
}

export async function settle(...clients) {
  for (let i = 0; i < 3; i++) for (const c of clients) {
    const r = await c.engine.sync();
    if (r.hold) await c.engine.answerHold(true);
  }
}
export { ApiError };
