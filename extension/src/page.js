import { ago, ask, clock, describe, ext, folderPicker, h, plural, summary, updateBanner } from "./common.js";

const app = document.querySelector("#app");
let v, message = null, busy = "", step = null, relink = location.hash === "#connect";

const button = (label, onclick, cls = "", props = {}) => h("button", { class: `btn ${cls}`, type: "button", onclick, disabled: !!busy, ...props }, label);
const NAMES = { chrome: "Chrome", firefox: "Firefox", edge: "Edge", brave: "Brave", opera: "Opera" };

async function act(label, fn, done) {
  busy = label;
  message = null;
  draw();
  try { const r = await fn(); message = done && { text: typeof done === "function" ? done(r) : done, good: true }; }
  catch (e) { message = { text: e.message }; }
  busy = "";
  step = null;
  await load();
}
const run = (action, extra) => ask("run", { action, ...extra });
const band = (title, text) => h("div", { class: "band", style: { "--c": `var(--d${v.config?.color ?? 0})` } }, h("div", {}, h("h1", {}, title), h("p", {}, text)));
const notice = () => busy ? h("div", { class: "note", role: "status" }, busy) : message && h("div", { class: `note ${message.good ? "good" : "bad"}`, role: "status" }, message.text);

let typed = { link: "", name: "" };
function connectForm() {
  const link = h("input", { type: "text", placeholder: "https://example.org/ribbon/#pair=ABCD-EFGH", value: typed.link, required: true, autocomplete: "off", spellcheck: "false", oninput: () => { typed.link = link.value; } });
  const name = h("input", { type: "text", maxlength: "60", value: typed.name || `${NAMES[v.kind] || "Browser"} on this computer`, required: true, oninput: () => { typed.name = name.value; } });
  return h("form", { class: "sheet pad", onsubmit: async (e) => {
    e.preventDefault();
    // Asked here because browsers only allow it right after a click. It lets the
    // extension reach a server on the home network; syncing works without it elsewhere.
    try { await ext.permissions.request({ origins: [`${new URL(link.value).origin}/*`] }); } catch { /* optional */ }
    await act("Connecting", async () => { await ask("connect", { link: link.value, name: name.value.trim() }); relink = false; typed = { link: "", name: "" }; });
  } },
  h("p", {}, "On your server's Ribbon page, open Browsers, choose “Connect a browser” and copy the pairing link."),
  h("label", { class: "field" }, h("span", {}, "Pairing link"), link),
  h("label", { class: "field" }, h("span", {}, "Name for this browser"), name),
  h("div", { class: "row" }, h("button", { class: "btn main", disabled: !!busy }, "Connect"), v.config && button("Cancel", () => { relink = false; draw(); })));
}

const prepare = async (action) => {
  busy = "Comparing with the server";
  message = null;
  draw();
  try { step = { action, preview: await ask("preview") }; } catch (e) { message = { text: e.message }; }
  busy = "";
  draw();
};

function confirmation() {
  const d = describe(step.action, step.preview), a = step.action;
  const keep = step.keep || (step.keep = new Set());
  const picker = a === "download" ? folderPicker(step.preview.localFolders, keep) : null;
  return h("div", { class: "sheet pad confirm" }, h("h2", {}, d.title), ...d.body,
    picker && h("div", { class: "field" }, h("span", {}, "Keep these folders on this computer"), picker),
    h("div", { class: "row" },
      button("Cancel", () => { step = null; draw(); }),
      button(d.yes, () => act(a === "upload" ? "Uploading" : "Downloading",
        () => run(a, a === "download" ? { keep: [...keep] } : undefined),
        "Done. This browser and the server now match."), "main")));
}

function start() {
  const pick = (title, text, onclick, tag) => h("button", { type: "button", onclick, disabled: !!busy }, h("strong", {}, title), h("span", {}, text), tag && h("em", {}, tag));
  return [
    band("Choose how to start", `Connected as ${v.config.user}. The server holds ${plural(v.config.bookmarks ?? 0, "bookmark")}.`),
    h("div", { class: "wrap" }, notice(), step ? confirmation() : h("div", { class: "choice" },
      pick("Merge", "Keep everything from both sides. The same page in the same folder becomes one bookmark.", () => act("Merging", () => run("merge"), (r) => `Merged: ${summary(r)}.`), "Recommended"),
      pick("Upload", "Make the server match this browser.", () => prepare("upload")),
      pick("Download", "Make this browser match the server.", () => prepare("download"))),
    h("p", { class: "muted" }, "If this browser already syncs bookmarks through a Google or Mozilla account, turn that off for bookmarks first. Two sync services working on the same bookmarks can create duplicates.")),
  ];
}

const REASONS = { sync: "Before a sync", merge: "Before a merge", download: "Before a download", undo: "Before an undo", "server restored": "Before merging with a restored server" };
const ACTIONS = { merge: "Merge", upload: "Upload", download: "Download", undo: "Undo", hold: "Large removal answered", change: "Sent your change", timer: "Regular check" };

function settings() {
  const { config, prefs, backups, log, status } = v;
  const set = (change) => ask("prefs", { change }).then(load);
  const toggle = (title, text, key, invert) => h("label", {}, h("div", { class: "grow" }, h("strong", {}, title), h("div", { class: "muted small" }, text)),
    h("input", { type: "checkbox", class: "switch", role: "switch", checked: invert ? !prefs[key] : prefs[key], disabled: key !== "paused" && prefs.paused, onchange: (e) => set({ [key]: invert ? !e.target.checked : e.target.checked }) }));
  const every = h("select", { "aria-label": "How often to check", onchange: () => set({ minutes: Number(every.value) }) },
    [1, 5, 15, 30, 60].map((m) => h("option", { value: String(m), selected: m === prefs.minutes }, plural(m, "minute"))));
  return [
    band(config.name, `Connected to ${new URL(config.server).host} as ${config.user}. ${status.lastSync ? `Last synced ${ago(status.lastSync)}.` : ""}`),
    h("div", { class: "wrap" }, notice(), updateBanner(status.update), step && confirmation(),
      h("section", {}, h("h2", {}, "Sync now"), h("div", { class: "row" },
        button("Merge now", () => act("Merging", () => run("merge"), (r) => `${summary(r)}.`), "main"),
        button("Upload to server", () => prepare("upload")), button("Download from server", () => prepare("download")))),
      h("section", {}, h("h2", {}, "Automatic syncing"), h("div", { class: "sheet lines" },
        toggle("Send my changes", "Within seconds of editing a bookmark", "sendPaused", true),
        toggle("Receive changes", "New entries from the server are merged into this browser", "receivePaused", true),
        h("label", {}, h("div", { class: "grow" }, h("strong", {}, "Check the server every")), every),
        toggle("Pause everything", "The buttons above still work while paused", "paused"))),
      h("section", {}, h("h2", {}, "Copies kept in this browser"),
        h("p", { class: "muted", style: { "margin-bottom": "12px" } }, "Made before every sync that changes something here. Going back pauses syncing, so you can decide what the server should do."),
        backups.length ? h("div", { class: "sheet lines" }, backups.map((b) => h("div", {},
          h("div", { class: "grow" }, h("strong", {}, clock(b.at)), h("div", { class: "muted small" }, `${REASONS[b.reason] || b.reason}, ${plural(b.bookmarks, "bookmark")}`)),
          button("Go back to this", () => act("Going back", () => run("undo", { id: b.id }), "Done. Syncing is paused. Open the Ribbon button in the toolbar to undo it on the server too, or to resume.")))))
          : h("div", { class: "sheet pad muted" }, "None yet. The first is made with the next sync that changes this browser.")),
      h("section", {}, h("h2", {}, "Recent syncs"), log.length ? h("div", { class: "sheet lines" }, log.slice(0, 12).map((l) => h("div", {},
        h("div", { class: "grow" }, h("strong", {}, ACTIONS[l.action] || l.action), h("div", { class: "muted small" }, summary({ sent: l.sent, received: l }))),
        h("span", { class: "muted small" }, ago(l.at))))) : h("div", { class: "sheet pad muted" }, "Nothing yet.")),
      h("section", {}, h("h2", {}, "Connection"), h("div", { class: "row" },
        h("a", { class: "btn", href: `${config.server}/`, target: "_blank", rel: "noreferrer" }, "Open server page"),
        button("Connect to another server", () => { relink = true; draw(); }),
        button("Disconnect", () => act("Disconnecting", () => ask("disconnect"), "Disconnected. Your bookmarks stay in this browser and on the server."))),
        h("p", { class: "muted small", style: { "margin-top": "14px" } }, `Ribbon ${v.version}`))),
  ];
}

function draw() {
  if (!v) return;
  const parts = !v.config || relink
    ? [band("Connect to your server", "Ribbon keeps bookmarks the same in all your browsers, through a server you run."), h("div", { class: "wrap" }, notice(), connectForm())]
    : v.ready ? settings() : start();
  app.replaceChildren(...parts.filter(Boolean));
}
async function load() { v = await ask("view"); draw(); }
ext.storage.onChanged.addListener(() => { if (!busy && !step && !(relink || !v?.config)) load(); });
load().catch((e) => app.replaceChildren(h("p", { class: "wrap" }, e.message)));
