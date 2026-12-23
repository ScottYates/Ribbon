// The only module that calls the browser's bookmarks API. It hides the
// differences between Chrome and Firefox from the sync engine.

const FIREFOX_ROOTS = { toolbar_____: "bar", menu________: "menu", unfiled_____: "other", mobile______: "mobile" };
const CHROME_ROOTS = { "bookmarks-bar": "bar", other: "other", mobile: "mobile" };
const CHROME_IDS = { 1: "bar", 2: "other", 3: "mobile" };

export class BrowserBookmarks {
  constructor(api, isFirefox) {
    this.api = api;
    this.firefox = isFirefox;
    this.separators = isFirefox;
  }

  /** All nodes plus the browser's own top-level folders. `saved` holds the root ids used last time. */
  async read(saved = {}) {
    const [top] = await this.api.getTree();
    const nodes = new Map(), roots = {}, choice = {};
    for (const n of top.children || []) {
      const name = this.firefox ? FIREFOX_ROOTS[n.id] : CHROME_ROOTS[n.folderType] || (!n.folderType && CHROME_IDS[n.id]);
      if (!name) continue;
      // Chrome can show two sets of folders (account and this device). Keep the one already in use.
      const rank = (saved[name] === n.id ? 4 : 0) + (n.syncing ? 1 : 0);
      if (!(name in choice) || rank > choice[name]) { choice[name] = rank; roots[name] = n.id; }
    }
    const walk = (n, parentId, index) => {
      const type = n.type || (n.url !== undefined ? "bookmark" : "folder");
      nodes.set(n.id, {
        id: n.id, parentId, index, type, title: n.title || "",
        url: type === "bookmark" ? n.url : null, children: (n.children || []).map((c) => c.id),
      });
      (n.children || []).forEach((c, i) => walk(c, n.id, i));
    };
    for (const n of top.children || []) if (Object.values(roots).includes(n.id)) walk(n, top.id, 0);
    return { nodes, roots };
  }

  async create({ parentId, type, title, url }) {
    const spec = { parentId, title };
    if (type === "bookmark") spec.url = url;
    if (this.firefox) spec.type = type;
    if (type === "separator") delete spec.title;
    const n = await this.api.create(spec);
    return { id: n.id, title: n.title || "", url: type === "bookmark" ? n.url : null };
  }

  async update(id, changes) {
    const n = await this.api.update(id, changes);
    return { title: n.title || "", url: n.url ?? null };
  }

  /** Move to a final index. Chrome counts the gap the node leaves behind; Firefox does not. */
  async move(id, parentId, index, from) {
    const spec = { parentId };
    if (index !== undefined) spec.index = !this.firefox && from && from.parentId === parentId && index > from.index ? index + 1 : index;
    await this.api.move(id, spec);
  }

  /** Only ever removes a bookmark or an empty folder. */
  remove(id) {
    return this.api.remove(id);
  }
}
