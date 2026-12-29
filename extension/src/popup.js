import { ago, ask, clock, describe, ext, folderPicker, h, icon, plural, summary, updateBanner } from "./common.js";

const app = document.querySelector("#app");
let v, step = null, flash = "", working = null;

const openPage = (hash = "") => { ext.tabs.create({ url: ext.runtime.getURL(`page.html${hash}`) }); window.close(); };
const button = (label, onclick, cls = "", props = {}) => h("button", { class: `btn ${cls}`, onclick, disabled: !!working, ...props }, label);

async function act(label, fn) {
  working = label;
  flash = "";
  step = null;
  draw();
  try { flash = summary(await fn()); } catch { /* the status holds the message */ }
  working = null;
  await load();
}
const run = (action, extra) => ask("run", { action, ...extra });

async function prepare(action) {
  working = "Comparing with the server";
  draw();
  try { step = { action, preview: await ask("preview") }; }
  catch (e) { v.status = { ...v.status, error: e.message, code: e.code }; }
  working = null;
  draw();
}

function top() {
  const { config, prefs, status, hold, ready } = v;
  let title = "In sync", text = `Checked ${ago(status.lastSync)}. ${flash}`;
  if (working) [title, text] = [working, "This can take a moment for a large collection."];
  else if (hold) [title, text] = ["Needs your answer", "Syncing is waiting."];
  else if (!ready) [title, text] = ["Almost ready", "Choose how to start."];
  else if (prefs.undone) [title, text] = ["Undone", `This browser is back to ${clock(prefs.undone.at)}.`];
  else if (status.error && status.code === "offline") [title, text] = ["Server not reachable", "Your changes are kept and sent later."];
  else if (status.code === "unpaired") [title, text] = ["Disconnected", "Your bookmarks here are untouched."];
  else if (status.error) [title, text] = ["Sync problem", "Nothing was lost. It is tried again at the next check."];
  else if (prefs.paused) [title, text] = ["Paused", `Last synced ${ago(status.lastSync)}.`];
  else if (prefs.sendPaused && prefs.receivePaused) [title, text] = ["Paused", "Sending and receiving are both off."];
  else if (prefs.sendPaused) title = "Receiving only";
  else if (prefs.receivePaused) title = "Sending only";
  const idle = !working && (prefs.paused || (prefs.sendPaused && prefs.receivePaused));
  return h("div", { class: `top${working ? " busy" : ""}${idle ? " paused" : ""}`, style: { "--c": `var(--d${config.color ?? 0})` } },
    h("h1", {}, title), h("p", {}, text),
    h("button", { class: "gear", title: "Settings", "aria-label": "Settings", onclick: () => openPage() }, icon("gear")));
}

function holdCard() {
  const { way, count, sample } = v.hold;
  return h("div", { class: "note" },
    h("strong", {}, way === "out" ? `${plural(count, "item")} were deleted in this browser` : `${plural(count, "item")} were deleted in another browser`),
    sample?.length > 0 && h("p", { class: "small" }, sample.slice(0, 3).map((t) => `“${t}”`).join(", ")),
    h("p", { class: "small" }, way === "out" ? "Remove them from your other browsers too?" : "Remove them from this browser too?"),
    h("div", { class: "pair" },
      button(way === "out" ? "Put them back" : "Keep them", () => act("Bringing them back", () => run("hold", { yes: false }))),
      button("Remove them", () => act("Removing", () => run("hold", { yes: true })), "main")));
}

function draw() {
  if (!v) return;
  if (!v.config) {
    app.replaceChildren(h("div", { class: "top paused", style: { "--c": "var(--d0)" } }, h("h1", {}, "Ribbon"), h("p", {}, "Your bookmarks, on your own server.")),
      h("div", { class: "body" }, h("p", {}, "This browser is not connected yet."), button("Connect to your server", () => openPage(), "main")));
    return;
  }
  if (step) {
    const d = describe(step.action, step.preview);
    const keep = step.keep || (step.keep = new Set());
    const picker = step.action === "download" ? folderPicker(step.preview.localFolders, keep) : null;
    app.replaceChildren(h("div", { class: "confirm" }, h("h2", {}, d.title), ...d.body,
      picker && h("div", { class: "field" }, h("span", {}, "Keep these folders on this computer"), picker),
      h("div", { class: "pair" }, button("Cancel", () => { step = null; draw(); }),
        button(d.yes, () => { const a = step.action; act(a === "upload" ? "Uploading" : "Downloading", async () => { const r = await run(a, a === "download" ? { keep: [...keep] } : undefined); if (v.prefs.undone) await ask("prefs", { change: { undone: null, paused: false } }); return r; }); }, "main"))));
    app.querySelector(".pair .btn").focus();
    return;
  }
  const { prefs, ready, hold, backups, config } = v;
  const flip = (key) => async (e) => { v.prefs = await ask("prefs", { change: { [key]: e.target.checked === (key === "paused") } }); draw(); };
  const line = (label, key, off) => h("label", { class: off ? "off" : "" }, h("span", {}, label),
    h("input", { type: "checkbox", class: "switch", role: "switch", checked: key === "paused" ? prefs.paused : !prefs[key], disabled: !!off || !!working, onchange: flip(key) }));
  const last = backups[0], lost = v.status.code === "unpaired";
  const canUndo = ready && last && ["sync", "merge", "download"].includes(last.reason) && !prefs.undone && !hold;

  app.replaceChildren(top(),
    h("div", { class: "body" },
      updateBanner(v.status.update),
      v.status.error && !working && !["offline"].includes(v.status.code) && h("div", { class: "note bad small" }, v.status.error,
        v.status.code === "unpaired" && h("div", { style: { "margin-top": "4px" } }, button("Connect again", () => openPage("#connect"), "main"))),
      hold && holdCard(),
      prefs.undone && h("div", { class: "note" }, h("strong", {}, "Syncing is paused so the changes do not come back"),
        h("p", { class: "small" }, "The server still has them. Undo them there too, or resume and let them return."),
        h("div", { class: "pair" }, button("Resume syncing", () => act("Syncing", () => ask("resume"))), button("Undo on server", () => prepare("upload"), "main"))),
      !ready && h("p", {}, `The server holds ${plural(config.bookmarks ?? 0, "bookmark")}. Merge keeps everything from both sides. Upload and download show what would be replaced first.`),
      !prefs.undone && !hold && !lost && h("div", { class: "go" },
        button("Merge now", () => act("Merging", () => run("merge")), "main"),
        button([icon("up"), "Upload"], () => prepare("upload"), "", { title: "Make the server match this browser" }),
        button([icon("down"), "Download"], () => prepare("download"), "", { title: "Make this browser match the server" })),
      ready && !prefs.undone && !lost && h("div", { class: "switches" },
        line("Send my changes", "sendPaused", prefs.paused),
        line(`Check for new ones every ${plural(prefs.minutes, "minute")}`, "receivePaused", prefs.paused),
        line("Pause everything", "paused"))),
    h("div", { class: "foot" },
      canUndo ? button([icon("undo"), "Undo last sync"], () => act("Undoing", () => run("undo", { id: last.id })), "bare", { title: `Back to ${clock(last.at)}, ${plural(last.bookmarks, "bookmark")}` }) : h("span"),
      button("Open server page", () => { ext.tabs.create({ url: `${config.server}/` }); window.close(); }, "bare")));
}

async function load() { v = await ask("view"); draw(); }
ext.storage.onChanged.addListener(() => { if (!working && !step) load(); });
load().catch((e) => app.replaceChildren(h("p", { class: "body" }, e.message)));

