import { ago, api, confirm, dialog, h, icon, n, plural, run, toast, when } from "./ui.js";

const BROWSERS = { chrome: "Chrome", firefox: "Firefox", edge: "Edge", brave: "Brave", opera: "Opera", other: "Browser" };
const page = document.querySelector("#page"), spine = document.querySelector("#spine");
let info, view;

// ---- shared pieces ---------------------------------------------------------

const header = (title, text, ...actions) => h("header", {}, h("div", {}, h("h2", {}, title), text && h("p", {}, text)), actions.length > 0 && h("div", { class: "row" }, actions));
const empty = (title, text, action) => h("div", { class: "empty" }, h("h3", {}, title), h("p", {}, text), action);
const device = (id) => [...info.devices, ...info.past_devices].find((d) => d.id === id);
const parse = (s) => { try { return JSON.parse(s); } catch { return {}; } };
const go = (name) => { location.hash = name; };

function link(url) {
  return /^https?:/i.test(url || "")
    ? h("a", { class: "clip muted small plain", href: url, target: "_blank", rel: "noreferrer noopener", style: { display: "block" } }, url)
    : h("span", { class: "clip muted small", style: { display: "block" } }, url || "");
}

function glyph(i) {
  if (i.type === "folder") return h("span", { class: "glyph", style: { "--c": "var(--ink)" } }, icon("folder"));
  let host = i.url || "";
  try { host = new URL(i.url).hostname.replace(/^www\./, "") || i.url; } catch { /* keep the text */ }
  let c = 0;
  for (const x of host) c = (c * 31 + x.charCodeAt(0)) % 6;
  return h("span", { class: "glyph", "aria-hidden": "true", style: { "--c": `var(--d${c})` } }, (host[0] || "?").toUpperCase());
}

function opText(o) {
  const d = device(o.device), l = parse(o.label);
  switch (o.kind) {
    case "sync": return `Sync from ${d?.name || "a browser"}`;
    case "upload": return `${d?.name || "A browser"} replaced the server's bookmarks`;
    case "restore": return `Restored the backup from ${when(l.at)}`;
    case "undo": return "Undid an earlier change";
    case "import": return `Imported ${o.label || "a file"}`;
    case "trash_restore": return "Restored from the trash";
    case "web_delete": return "Deleted on this page";
    default: return o.kind;
  }
}
const tags = (o) => [
  o.added > 0 && h("span", { class: "tag add num" }, `${n(o.added)} added`),
  o.changed > 0 && h("span", { class: "tag mod num" }, `${n(o.changed)} changed`),
  o.removed > 0 && h("span", { class: "tag del num" }, `${n(o.removed)} removed`),
];

function opRow(o) {
  const d = device(o.device);
  return h("li", {},
    h("span", { class: "tail", style: { "--c": d ? `var(--d${d.color})` : "var(--soft)" } }),
    h("div", { class: "grow" }, h("div", { class: "title" }, opText(o)),
      h("div", { class: "muted small", title: when(o.at) }, ago(o.at), o.conflicts > 0 && `, ${plural(o.conflicts, "conflict")} settled`, o.undone_by && ", undone")),
    tags(o),
    h("button", { class: "btn bare", onclick: () => showOp(o) }, "Details"));
}

function changeRow({ before, after }) {
  const i = after || before;
  const kind = !before ? ["add", "Added"] : !after ? ["del", "Removed"] : ["mod", "Changed"];
  const was = before && after ? [
    before.title !== after.title && `Was titled “${before.title}”`, before.url !== after.url && `Was ${before.url}`,
    before.parent !== after.parent && "Moved to another folder",
  ].filter(Boolean).join(". ") || "Moved within its folder" : i.type === "folder" ? "Folder" : i.url;
  return h("li", {}, h("span", { class: `tag ${kind[0]}` }, kind[1]),
    h("div", { class: "grow" }, h("div", { class: "clip title" }, i.title || i.url || "Separator"), h("div", { class: "clip muted small" }, was)));
}

async function undo(id, button) {
  if (await run(button, () => api(`ops/${id}/undo`, {}))) {
    toast("Change undone. Browsers will follow at their next sync.");
    refresh();
    return true;
  }
}

async function showOp(o) {
  const d = await run(null, () => api(`ops/${o.id}`));
  if (!d) return;
  dialog((close) => [
    h("h2", {}, opText(o)),
    h("p", { class: "muted" }, `${when(o.at)}. ${plural(d.total, "change")}.`),
    h("ul", { class: "list diff", tabindex: "0" }, d.changes.map(changeRow), d.total > d.changes.length && h("li", { class: "muted" }, `And ${n(d.total - d.changes.length)} more`)),
    d.conflicts.length > 0 && h("div", { class: "note" }, h("strong", {}, "Conflicts settled"),
      h("ul", { class: "small" }, d.conflicts.slice(0, 20).map((c) => h("li", {}, `“${c.title || "Untitled"}”: ${c.why}. Kept “${c.kept}”, dropped “${c.lost}”.`)))),
    h("div", { class: "foot" }, h("button", { class: "btn", type: "button", onclick: () => close() }, "Close"),
      !o.undone_by && h("button", { class: "btn main", type: "button", onclick: async (e) => { if (await undo(o.id, e.currentTarget)) close(); } }, icon("undo"), "Undo this change")),
  ]);
}

// ---- overview ----------------------------------------------------------------

const views = {};

views.overview = {
  title: "Overview",
  render() {
    const { devices, totals, ops, snapshots } = info;
    const held = devices.filter((d) => d.status.hold);
    const last = snapshots[0];
    if (!devices.length) return [
      header("Connect your first browser", "Install the extension, then pair it with this server. You choose which bookmarks to start from."),
      h("div", { class: "sheet", style: { padding: "28px" } }, pairing()),
    ];
    return [
      header(totals.bookmarks ? `${plural(totals.bookmarks, "bookmark")} on ${plural(devices.length, "browser")}` : "No bookmarks yet",
        totals.bookmarks ? `In ${plural(totals.folders, "folder")}. ${last ? `Last backup ${ago(last.at)}.` : "The first backup is made with the next change."}` : "Open Ribbon in a connected browser and choose Merge or Upload."),
      held.map((d) => h("div", { class: "note", style: { "margin-bottom": "18px" } }, h("div", {}, h("strong", {}, `${d.name} is waiting for your answer. `),
        `A sync would remove ${plural(d.status.hold.count, "item")}. Open Ribbon in that browser to allow it or keep them.`))),
      h("div", { class: "rail" }, devices.map(strand),
        h("div", { class: "strand idle", style: { "--c": "var(--soft)" } }, h("span", { class: "silk" }), h("div", { style: { "padding-top": "12px" } }, h("button", { class: "btn", onclick: pairDialog }, "Connect a browser")))),
      h("div", { class: "split" },
        h("section", {}, h("div", { class: "head" }, h("h3", {}, "Recent activity"), h("a", { href: "#activity" }, "See all")),
          ops.length ? h("ul", { class: "list sheet" }, ops.map(opRow)) : h("div", { class: "sheet" }, empty("Nothing has happened yet", "Changes from your browsers appear here, and each one can be undone."))),
        h("section", {}, h("h3", {}, "If something goes wrong"),
          h("ul", { class: "list sheet" },
            safety("Bookmarks you did not want arrived", "Find the sync that brought them and undo it.", "Activity", "activity"),
            safety("Everything changed", `Go back to any of ${plural(snapshots.length, "backup")}.`, "Backups", "backups"),
            safety("Something is missing", `${plural(totals.trash, "deleted item")} can still be restored.`, "Trash", "trash")))),
    ];
  },
};
const safety = (title, text, label, to) => h("li", {}, h("div", { class: "grow" }, h("div", { class: "title" }, title), h("div", { class: "muted small" }, text)), h("button", { class: "btn", onclick: () => go(to) }, label));

function deviceState(d) {
  const s = d.status;
  if (s.hold) return "Waiting for your answer";
  if (s.paused || (s.sendPaused && s.receivePaused)) return "Syncing paused";
  if (s.sendPaused) return "Receives only";
  if (s.receivePaused) return "Sends only";
  if (!d.last_sync) return "Connected, not synced yet";
  return `Synced ${ago(d.last_sync)}`;
}
const strand = (d) => {
  const idle = d.status.paused || !d.last_sync || Date.now() / 1000 - d.last_sync > 86400 * 3;
  return h("div", { class: `strand${idle ? " idle" : ""}`, style: { "--c": `var(--d${d.color})` } },
    h("span", { class: "silk" }), h("strong", { class: "clip" }, d.name),
    h("span", { class: "muted small" }, BROWSERS[d.browser], h("br"), deviceState(d)));
};

// ---- pairing -------------------------------------------------------------------

function pairing(done) {
  const base = location.href.split("#")[0];
  const box = h("ol", { class: "steps", style: { "list-style": "none", margin: 0, padding: 0 } });
  const code = h("div", {}, h("button", { class: "btn main", type: "button", onclick: make }, "Create a pairing link"));
  const files = h("div", { class: "row", style: { "margin-top": "10px" } });
  box.append(
    h("li", {}, h("div", {}, h("strong", {}, "Install the extension"), h("p", { class: "muted small" }, "Chrome: use Add to Chrome if it is shown. Otherwise, in Chrome, Edge or Brave, unzip the file, open the extensions page, turn on Developer mode and choose “Load unpacked”. Firefox: open the .xpi file."), files)),
    h("li", {}, h("div", {}, h("strong", {}, "Create a pairing link and paste it into the extension"), h("p", { class: "muted small", style: { "margin-bottom": "10px" } }, "It works once, for ten minutes."), code)));
  api("extensions").then((x) => {
    const button = (b) => {
      if (b === "chrome" && x.store.chrome)
        return h("a", { class: "btn main", href: x.store.chrome, target: "_blank", rel: "noreferrer" }, icon("down"), "Add to Chrome");
      return x.files[b]
        ? h("a", { class: "btn", href: `extensions/${x.files[b]}`, download: true }, icon("down"), `${BROWSERS[b]} extension`)
        : h("span", { class: "muted small" }, `The ${BROWSERS[b]} file is not on this server.`);
    };
    files.append(button("chrome"), button("firefox"));
  }).catch(() => {});
  async function make(e) {
    const known = new Set(info.devices.map((d) => d.id));
    const p = await run(e?.currentTarget, () => api("pair", {}));
    if (!p) return;
    const url = `${base}#pair=${p.code}`;
    const left = h("span", { class: "muted small num" });
    const field = h("input", { type: "text", readonly: true, value: url, "aria-label": "Pairing link", onfocus: (ev) => ev.target.select() });
    code.replaceChildren(h("div", { style: { display: "grid", gap: "10px" } }, h("div", { class: "code" }, p.code), h("div", { class: "row", style: { "flex-wrap": "nowrap" } }, field,
      h("button", { class: "btn main", type: "button", onclick: async () => { try { await navigator.clipboard.writeText(url); } catch { field.focus(); document.execCommand("copy"); } toast("Pairing link copied."); } }, "Copy link")), left));
    const timer = setInterval(async () => {
      if (!code.isConnected) return clearInterval(timer);
      const s = Math.max(0, Math.round(p.expires_at - Date.now() / 1000));
      left.textContent = s ? `Waiting for the browser. Expires in ${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}.` : "This link has expired.";
      if (!s) { clearInterval(timer); code.append(h("button", { class: "btn", type: "button", onclick: make }, "Create a new link")); }
      if (s % 3 === 0) {
        const o = await api("overview").catch(() => null);
        const fresh = o?.devices.find((d) => !known.has(d.id));
        if (fresh && code.isConnected) { clearInterval(timer); toast(`${fresh.name} is connected.`); done?.(); refresh(); }
      }
    }, 1000);
  }
  return box;
}
const pairDialog = () => dialog((close) => [h("h2", {}, "Connect a browser"), pairing(() => close()), h("div", { class: "foot" }, h("button", { class: "btn", type: "button", onclick: () => close() }, "Close"))]);

// ---- bookmarks -----------------------------------------------------------------

views.bookmarks = {
  title: "Bookmarks",
  async load() { return api("items"); },
  render({ roots, items }) {
    const kids = new Map(), byId = new Map(items.map((i) => [i.id, i]));
    for (const i of items) (kids.get(i.parent) || kids.set(i.parent, []).get(i.parent)).push(i);
    for (const g of kids.values()) g.sort((a, b) => (a.pos < b.pos ? -1 : a.pos > b.pos ? 1 : a.id < b.id ? -1 : 1));
    const count = (id) => (kids.get(id) || []).reduce((s, i) => s + (i.type === "bookmark" ? 1 : i.type === "folder" ? count(i.id) : 0), 0);
    const name = (id) => roots[id] || byId.get(id)?.title || "Untitled folder";
    const path = (i) => { const out = []; for (let p = i.parent; p; p = byId.get(p)?.parent) out.unshift(name(p)); return out.join(" / "); };
    let open = view.folder && (roots[view.folder] || byId.has(view.folder)) ? view.folder : Object.keys(roots).find((r) => kids.has(r)) || "bar";
    let limit = 300;
    const left = h("div", { class: "folders", role: "group", "aria-label": "Folders" }), right = h("div", { class: "marks" });
    const search = h("input", { type: "search", placeholder: "Search titles and addresses", "aria-label": "Search bookmarks", value: view.query || "", oninput: () => { view.query = search.value; limit = 300; fill(); } });

    const drawFolders = () => {
      const walk = (id, depth) => [
        h("button", { "aria-current": id === open && "true", style: { "--in": depth }, onclick: () => { view.folder = open = id; search.value = view.query = ""; limit = 300; drawFolders(); fill(); } },
          h("span", { class: "clip" }, name(id)), h("span", { class: "n num" }, n(count(id)))),
        ...(kids.get(id) || []).filter((i) => i.type === "folder").flatMap((i) => walk(i.id, depth + 1)),
      ];
      left.replaceChildren(...Object.keys(roots).filter((r) => kids.has(r) || r === "bar" || r === "other").flatMap((r) => walk(r, 0)));
    };
    const row = (i, showPath) => i.type === "separator" ? h("li", {}, h("hr")) : h("li", {}, glyph(i),
      h("div", { class: "grow" }, i.type === "folder"
        ? h("button", { class: "clip title", style: { border: 0, background: "none", padding: 0, cursor: "pointer", "max-width": "100%" }, onclick: () => { view.folder = open = i.id; search.value = view.query = ""; drawFolders(); fill(); } }, name(i.id))
        : h("div", { class: "clip title" }, i.title || i.url),
      i.type === "folder" ? h("div", { class: "muted small" }, plural(count(i.id), "bookmark")) : link(i.url),
      showPath && h("div", { class: "muted small clip" }, path(i))),
      h("button", { class: "btn bare", title: "Move to trash", "aria-label": `Move ${i.title || i.url} to trash`, onclick: (e) => remove(i, e.currentTarget) }, icon("trash")));
    const fill = () => {
      const q = search.value.trim().toLowerCase();
      const list = q ? items.filter((i) => i.type !== "separator" && `${i.title}\n${i.url || ""}`.toLowerCase().includes(q)) : kids.get(open) || [];
      right.replaceChildren(list.length
        ? h("ul", { class: "list" }, list.slice(0, limit).map((i) => row(i, q)), list.length > limit && h("li", {}, h("button", { class: "btn", onclick: () => { limit += 700; fill(); } }, `Show more of ${n(list.length)}`)))
        : q ? empty("No matches", "Try part of the title or the site's address.") : empty("This folder is empty", "Bookmarks you add to it in any connected browser appear here."));
    };
    const remove = async (i, button) => {
      if (i.type === "folder" && count(i.id) && !(await confirm({ title: `Move “${name(i.id)}” to the trash?`, text: `It holds ${plural(count(i.id), "bookmark")}. They are removed from every connected browser and can be restored for ${plural(info.settings.trash_days, "day")}.`, yes: "Move to trash" }))) return;
      const r = await run(button, () => api("items/trash", { ids: [i.id] }));
      if (r) { toast("Moved to the trash.", { label: "Undo", action: () => undo(r.op) }); refresh(); }
    };
    drawFolders();
    fill();
    return [
      header("Bookmarks", "What the server holds now. Edits are made in your browsers.",
        h("button", { class: "btn", onclick: importFile }, icon("up"), "Import"),
        h("a", { class: "btn", href: "web/export", download: true }, icon("down"), "Export")),
      items.length || view.query
        ? [h("div", { style: { "margin-bottom": "14px" } }, search), h("div", { class: "sheet shelf" }, left, right)]
        : h("div", { class: "sheet" }, empty("No bookmarks yet", "Merge or upload from a connected browser, or import a bookmarks file.", h("button", { class: "btn main", onclick: importFile }, "Import a file"))),
    ];
  },
};

function importFile() {
  const pick = h("input", { type: "file", accept: ".html,.htm,.json", onchange: async () => {
    const f = pick.files[0];
    const r = f && await run(null, async () => api("import", { text: await f.text(), name: f.name }));
    if (r) { toast(`${plural(r.bookmarks, "bookmark")} imported into “${r.folder}”.`); refresh(); }
  } });
  pick.click();
}

// ---- activity --------------------------------------------------------------------

views.activity = {
  title: "Activity",
  async load() { return api("ops"); },
  render({ ops, more }) {
    const list = h("ul", { class: "list sheet" }, ops.map(opRow));
    const next = more && h("button", { class: "btn", style: { "margin-top": "16px" }, onclick: async (e) => {
      const r = await run(e.currentTarget, () => api(`ops?before=${ops.at(-1).id}`));
      if (r) { ops.push(...r.ops); list.append(...r.ops.map(opRow)); if (!r.more) next.remove(); }
    } }, "Show older activity");
    return [header("Activity", "Every change, where it came from, and a way to undo it. Undoing one change leaves later ones in place."),
      ops.length ? [list, next] : h("div", { class: "sheet" }, empty("Nothing has happened yet", "Changes from your browsers appear here."))];
  },
};

// ---- backups ----------------------------------------------------------------------

const KIND = { daily: "Daily backup", manual: "Your backup" };
const snapText = (s) => s.kind === "before" ? `Before: ${/^\{/.test(s.label) ? (parse(s.label).snapshot ? "restoring a backup" : "undoing a change") : (s.label || "a large change").replace(/^(Upload|Sync)/, (x) => x.toLowerCase())}` : s.label || KIND[s.kind];

views.backups = {
  title: "Backups",
  render() {
    const { snapshots, settings } = info;
    const add = h("button", { class: "btn main", onclick: backupNow }, icon("plus"), "Back up now");
    if (!snapshots.length) return [header("Backups", null, add), h("div", { class: "sheet" }, empty("No backups yet", "The server makes one each day something changes, and before every upload, restore or large change."))];
    const now = Date.now() / 1000, first = snapshots.at(-1).at, span = Math.max(now - first, 3600);
    // Recent days get more room than old ones.
    const x = (t) => 2 + 95 * (1 - Math.sqrt((now - t) / span));
    const tip = h("span", { class: "tip", hidden: true });
    const strip = h("div", { class: "time" }, h("div", { class: "band" }),
      snapshots.slice(0, 160).reverse().map((s) => {
        const show = () => { tip.hidden = false; tip.textContent = `${when(s.at)}, ${plural(s.bookmarks, "bookmark")}`; tip.style.left = `clamp(120px, ${x(s.at)}%, calc(100% - 120px))`; };
        return h("button", { class: s.kind, style: { left: `${x(s.at)}%` }, "aria-label": `Backup from ${when(s.at)}`, onmouseenter: show, onfocus: show, onmouseleave: () => { tip.hidden = true; }, onblur: () => { tip.hidden = true; }, onclick: () => compare(s) });
      }), h("span", { class: "label", style: { left: 0, bottom: 0 } }, when(first).replace(/,[^,]*$/, "")), h("span", { class: "label", style: { right: 0, bottom: 0 } }, "Now"), tip);
    return [
      header("Backups", `One each day something changes, and one before every upload, restore or large change. Daily backups are kept ${settings.daily_days} days, then weekly for ${settings.weekly_weeks} weeks. Pinned ones are kept until you delete them.`, add),
      strip,
      h("ul", { class: "list sheet" }, snapshots.map((s) => h("li", {},
        h("span", { class: "tail", style: { "--c": s.kind === "manual" ? "var(--d1)" : s.device && device(s.device) ? `var(--d${device(s.device).color})` : "var(--ink)" } }),
        h("div", { class: "grow" }, h("div", { class: "title" }, when(s.at)), h("div", { class: "muted small" }, snapText(s))),
        h("span", { class: "tag num" }, plural(s.bookmarks, "bookmark")),
        h("button", { class: "btn bare", "aria-pressed": String(!!s.pinned), onclick: (e) => run(e.currentTarget, async () => { await api(`snapshots/${s.id}`, { pinned: !s.pinned }); refresh(); }) }, s.pinned ? "Unpin" : "Pin"),
        h("button", { class: "btn", onclick: () => compare(s) }, "Compare and restore")))),
    ];
  },
};

function backupNow() {
  dialog((close) => {
    const label = h("input", { type: "text", maxlength: "100", placeholder: "Before spring cleaning" });
    return [h("h2", {}, "Back up now"), h("label", { class: "field" }, h("span", {}, "Name (optional)"), label),
      h("div", { class: "foot" }, h("button", { class: "btn", type: "button", onclick: () => close() }, "Cancel"),
        h("button", { class: "btn main", onclick: async (e) => { if (await run(e.currentTarget, () => api("snapshots", { label: label.value }))) { close(); toast("Backup saved."); refresh(); } } }, "Save backup"))];
  });
}

async function compare(s) {
  const d = await run(null, () => api(`snapshots/${s.id}/compare`));
  if (!d) return;
  const total = d.added.total + d.removed.total + d.changed.total;
  const rows = [...d.removed.items.map((before) => ({ before })), ...d.added.items.map((after) => ({ after })), ...d.changed.items];
  dialog((close) => [
    h("h2", {}, `Backup from ${when(s.at)}`),
    h("p", { class: "muted" }, `${snapText(s)}. ${plural(s.bookmarks, "bookmark")} in ${plural(s.folders, "folder")}.`),
    total ? [h("p", {}, "Restoring it would make these changes, here and in every connected browser:"),
      h("div", { class: "row" }, tags({ added: d.added.total, changed: d.changed.total, removed: d.removed.total })),
      h("ul", { class: "list diff", tabindex: "0" }, rows.slice(0, 300).map(changeRow))]
      : h("div", { class: "note good" }, "Your bookmarks are the same as in this backup."),
    h("div", { class: "foot" },
      h("button", { class: "btn bare", type: "button", style: { "margin-right": "auto" }, onclick: async (e) => { if (await run(e.currentTarget, () => api(`snapshots/${s.id}`, null, "DELETE"))) { close(); toast("Backup deleted."); refresh(); } } }, "Delete backup"),
      h("a", { class: "btn", href: `web/export?snapshot=${s.id}`, download: true }, "Export"),
      total > 0 && h("button", { class: "btn main", type: "button", onclick: async (e) => {
        const r = await run(e.currentTarget, () => api(`snapshots/${s.id}/restore`, {}));
        if (r) { close(); toast("Backup restored.", { label: "Undo", action: () => undo(r.op) }); refresh(); }
      } }, "Restore this backup")),
  ]);
}

// ---- trash ----------------------------------------------------------------------------

views.trash = {
  title: "Trash",
  async load() { return api("trash"); },
  render({ items }) {
    const restore = async (ids, button) => { if (await run(button, () => api("trash/restore", { ids }))) { toast(ids.length === 1 ? "Restored." : "Everything restored."); refresh(); } };
    return [
      header("Trash", `Deleted bookmarks stay here for ${plural(info.settings.trash_days, "day")}, whichever browser deleted them.`,
        items.length > 0 && [h("button", { class: "btn", onclick: (e) => restore(items.map((i) => i.id), e.currentTarget) }, "Restore all"),
          h("button", { class: "btn", onclick: async () => {
            if (await confirm({ title: "Delete these for good?", text: `${plural(info.totals.trash, "item")} will be removed from the trash. Backups that contain them are not affected.`, yes: "Empty trash" })
              && await run(null, () => api("trash/empty", {}))) { toast("Trash emptied."); refresh(); }
          } }, "Empty trash")]),
      items.length ? h("ul", { class: "list sheet" }, items.slice(0, 500).map((i) => h("li", {}, glyph(i),
        h("div", { class: "grow" }, h("div", { class: "clip title" }, i.title || i.url || "Untitled folder"),
          h("div", { class: "clip muted small" }, i.type === "folder" ? `Folder with ${plural(i.contains, "bookmark")}` : i.url),
          h("div", { class: "clip muted small" }, `From ${i.path.join(" / ") || "Other bookmarks"}. Deleted ${ago(i.deleted_at)}${device(i.deleted_by) ? ` in ${device(i.deleted_by).name}` : ""}.`)),
        h("button", { class: "btn", onclick: (e) => restore([i.id], e.currentTarget) }, "Restore"))))
        : h("div", { class: "sheet" }, empty("The trash is empty", "Anything you delete in a connected browser can be restored from here.")),
    ];
  },
};

// ---- browsers ---------------------------------------------------------------------------

views.browsers = {
  title: "Browsers",
  render() {
    const { devices } = info;
    return [
      header("Browsers", "Each browser connects with its own key. Disconnecting one leaves its bookmarks in place.", devices.length > 0 && h("button", { class: "btn main", onclick: pairDialog }, icon("plus"), "Connect a browser")),
      devices.length ? h("ul", { class: "list sheet" }, devices.map((d) => h("li", {},
        h("span", { class: "tail", style: { "--c": `var(--d${d.color})` } }),
        h("div", { class: "grow" }, h("div", { class: "title" }, d.name), h("div", { class: "muted small" }, `${BROWSERS[d.browser]}. ${deviceState(d)}. Connected ${ago(d.created_at)}.`)),
        h("button", { class: "btn bare", onclick: () => rename(d) }, "Rename"),
        h("button", { class: "btn", onclick: async () => {
          if (await confirm({ title: `Disconnect ${d.name}?`, text: "It stops syncing at once. Its bookmarks and the server's stay as they are.", yes: "Disconnect" })
            && await run(null, () => api(`devices/${d.id}`, null, "DELETE"))) { toast(`${d.name} is disconnected.`); refresh(); }
        } }, "Disconnect"))))
        : h("div", { class: "sheet", style: { padding: "28px" } }, pairing()),
    ];
  },
};
function rename(d) {
  dialog((close) => {
    const name = h("input", { type: "text", maxlength: "60", value: d.name, required: true });
    return [h("h2", {}, "Rename browser"), h("label", { class: "field" }, h("span", {}, "Name"), name),
      h("div", { class: "foot" }, h("button", { class: "btn", type: "button", onclick: () => close() }, "Cancel"),
        h("button", { class: "btn main", onclick: async (e) => { if (await run(e.currentTarget, () => api(`devices/${d.id}`, { name: name.value }))) { close(); toast("Name saved."); refresh(); } } }, "Save name"))];
  });
}

// ---- settings ------------------------------------------------------------------------------

views.settings = {
  title: "Settings",
  render() {
    const s = { ...info.settings }, inputs = {};
    const number = (key, title, text, min, max) => h("label", { class: "line" }, h("span", {}, h("strong", {}, title), h("br"), h("span", { class: "muted small" }, text)),
      (inputs[key] = h("input", { type: "number", min: String(min), max: String(max), value: String(s[key]), required: true })));
    const guard = h("input", { type: "checkbox", class: "switch", checked: s.guard_on });
    return [header("Settings", "These apply to your account on this server."),
      h("form", { onsubmit: async (e) => {
        e.preventDefault();
        const body = { guard_on: guard.checked };
        for (const [k, i] of Object.entries(inputs)) body[k] = Number(i.value);
        if (await run(e.submitter, () => api("settings", body))) { toast("Settings saved."); refresh(); }
      } },
      h("section", { style: { "margin-top": 0 } }, h("h3", {}, "Backups and trash"), h("div", { class: "form sheet" },
        number("daily_days", "Daily backups", "Days to keep one backup per day", 2, 365),
        number("weekly_weeks", "Weekly backups", "Weeks to keep one backup per week after that", 0, 520),
        number("trash_days", "Trash and activity", "Days before deleted bookmarks are gone for good", 1, 3650))),
      h("section", {}, h("h3", {}, "Large removals"), h("div", { class: "form sheet" },
        h("label", { class: "line" }, h("span", {}, h("strong", {}, "Ask before a large removal"), h("br"), h("span", { class: "muted small" }, "The browser stops and asks when a sync would remove this much")), guard),
        number("guard_count", "Items", "Ask when at least this many would go", 1, 100000),
        number("guard_percent", "Share of the collection", "Or when this percentage would go, with five items or more", 1, 100))),
      h("div", { style: { "margin-top": "24px" } }, h("button", { class: "btn main" }, "Save settings")))];
  },
};

// ---- server ---------------------------------------------------------------------------------

const bytes = (b) => b < 1e6 ? `${Math.max(1, Math.round(b / 1e3))} kB` : `${(b / 1e6).toFixed(1)} MB`;
views.server = {
  title: "Server",
  async load() { return api("server"); },
  render({ users, db_bytes, version }) {
    return [header("Server", `Ribbon ${version}. The database uses ${bytes(db_bytes)}. You can see how much each person stores, but not their bookmarks.`),
      h("ul", { class: "list sheet" }, users.map((u) => h("li", {},
        h("div", { class: "grow" }, h("div", { class: "title" }, u.name), h("div", { class: "muted small" }, `${plural(u.bookmarks, "bookmark")}, ${plural(u.devices, "browser")}, ${plural(u.snapshots, "backup")} (${bytes(u.snapshot_bytes)}). Last sync: ${ago(u.last_sync)}.`)),
        h("button", { class: "btn", onclick: async () => {
          if (await confirm({ title: `Delete all data for ${u.name}?`, text: "This removes their bookmarks, trash and backups from the server and disconnects their browsers. It cannot be undone. Bookmarks in their browsers stay.", yes: "Delete data" })
            && await run(null, () => api(`server/users/${encodeURIComponent(u.name)}`, null, "DELETE"))) { toast(`Data for ${u.name} deleted.`); refresh(); }
        } }, "Delete data"))))];
  },
};

// ---- navigation -----------------------------------------------------------------------------

const ORDER = ["overview", "bookmarks", "activity", "backups", "trash", "browsers", "settings", "server"];
function drawSpine(current) {
  const counts = { bookmarks: info.totals.bookmarks, trash: info.totals.trash, backups: info.snapshots.length, browsers: info.devices.length };
  if (!spine.firstChild) {
    spine.append(h("div", { class: "marker", "aria-hidden": "true" }), h("h1", {}, "Ribbon"),
      ...ORDER.filter((v) => v !== "server" || info.admin).map((v) => h("a", { href: `#${v}`, "data-v": v }, views[v].title, h("span", { class: "count num" }))),
      h("div", { class: "who" }, `Signed in as ${info.user}`));
  }
  for (const a of spine.querySelectorAll("a")) {
    a.toggleAttribute("aria-current", a.dataset.v === current);
    if (a.dataset.v === current) a.setAttribute("aria-current", "page");
    a.querySelector(".count").textContent = counts[a.dataset.v] ? n(counts[a.dataset.v]) : "";
    if (a.dataset.v === current) spine.style.setProperty("--len", `${a.offsetTop + a.offsetHeight - 6}px`);
  }
}

let turn = 0;
async function show(focus) {
  const name = views[location.hash.slice(1)] ? location.hash.slice(1) : "overview";
  const mine = ++turn;
  if (view?.name !== name) view = { name };
  try {
    info = await api("overview");
    const data = await views[name].load?.();
    if (mine !== turn) return;
    const top = scrollY;
    drawSpine(name);
    document.title = `${views[name].title} - Ribbon`;
    page.replaceChildren(...[views[name].render(data)].flat(3).filter(Boolean));
    if (focus) { page.focus({ preventScroll: true }); scrollTo(0, 0); } else scrollTo(0, top);
  } catch (e) {
    if (mine === turn) page.replaceChildren(empty("This page could not be loaded", e.message, h("button", { class: "btn main", onclick: () => show() }, "Try again")));
  }
}
const refresh = () => show();
addEventListener("hashchange", () => show(true));
// Keep the overview current while it is open, unless someone is in the middle of something.
setInterval(() => { if (view?.name === "overview" && !document.hidden && info?.devices.length && !document.querySelector("dialog")) show(); }, 30_000);
show();
