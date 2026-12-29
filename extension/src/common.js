import { h, icon } from "./ui.js";
export { h, icon };

export const ext = globalThis.browser ?? globalThis.chrome;

export async function ask(cmd, data = {}) {
  const r = await ext.runtime.sendMessage({ cmd, ...data });
  if (!r) throw new Error("The extension did not answer. Close this and try again.");
  if (r.error) throw Object.assign(new Error(r.error), { code: r.code });
  return r.value;
}

export const n = (x) => x.toLocaleString();
export const plural = (x, one, many = `${one}s`) => `${n(x)} ${x === 1 ? one : many}`;
const rel = new Intl.RelativeTimeFormat(undefined, { numeric: "auto" });
export function ago(ms) {
  if (!ms) return "never";
  const s = (ms - Date.now()) / 1000;
  if (s > -45) return "just now";
  if (s > -3600) return rel.format(Math.round(s / 60), "minute");
  if (s > -86400) return rel.format(Math.round(s / 3600), "hour");
  return new Date(ms).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}
export const clock = (ms) => new Date(ms).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });

const some = (titles, total) => titles.length > 0 && h("p", { class: "small muted" }, titles.slice(0, 3).map((t) => `“${t.length > 40 ? `${t.slice(0, 39)}…` : t}”`).join(", ") + (total > 3 ? ` and ${n(total - 3)} more` : ""));

/** The question shown before anything is overwritten. */
export function describe(action, p) {
  if (action === "upload") return {
    title: "Replace the server's bookmarks?", yes: "Upload and replace",
    body: [h("p", {}, `The server will hold exactly what is in this browser: ${plural(p.hereTotal, "bookmark")}. Your other browsers follow at their next check.`),
      p.onlyServer > 0 ? h("div", { class: "note bad" }, h("strong", {}, `${plural(p.onlyServer, "bookmark")} on the server will go to its trash`), some(p.onlyServerTitles, p.onlyServer))
        : h("div", { class: "note good" }, "Nothing on the server will be removed."),
      h("p", { class: "small muted" }, "The server makes a backup first.")],
  };
  return {
    title: "Replace this browser's bookmarks?", yes: "Download and replace",
    body: [h("p", {}, `This browser will match the server (${plural(p.serverTotal, "bookmark")}), apart from any folders you keep below.`),
      p.onlyHere > 0 ? h("div", { class: "note bad" }, h("strong", {}, `${plural(p.onlyHere, "bookmark")} here are not on the server`),
        h("div", { class: "small" }, "They are removed unless they sit inside a folder you keep."), some(p.onlyHereTitles, p.onlyHere))
        : h("div", { class: "note good" }, "Nothing in this browser will be removed."),
      h("p", { class: "small muted" }, "Kept folders stay here and also sync up to the server. A copy is kept first, so you can undo this.")],
  };
}

/** Shown on Chromium when a newer build is in the repo (Firefox updates itself). */
export function updateBanner(update, onCheck) {
  if (!update) return null;
  return h("div", { class: "note" },
    h("strong", {}, `Ribbon ${update.version} is available`),
    h("p", { class: "small" }, "Download it, unzip it, then open your browser's extensions page and load the new folder (or replace the old folder and reload). Your bookmarks, pairing and settings are kept."),
    h("a", { class: "btn main", href: update.url, target: "_blank", rel: "noreferrer" }, "Download update"));
}

/**
 * Checkbox list of local folders for the download screen. Ticking a folder keeps
 * it and everything inside it; its subfolders show as kept and cannot be
 * unticked on their own. `selected` is a Set of folder ids the caller reads.
 */
export function folderPicker(folders, selected) {
  if (!folders || !folders.length) return null;
  const parentOf = new Map(folders.map((f) => [f.id, f.parent]));
  const byAncestor = (id) => { for (let x = parentOf.get(id); x != null; x = parentOf.get(x)) if (selected.has(x)) return true; return false; };
  const box = h("div", { class: "picker" });
  const draw = () => box.replaceChildren(...folders.map((f) => {
    const kept = byAncestor(f.id);
    return h("label", { class: "pick", style: { "--in": f.depth } },
      h("input", { type: "checkbox", checked: kept || selected.has(f.id), disabled: kept,
        onchange: (e) => { if (e.target.checked) selected.add(f.id); else selected.delete(f.id); draw(); } }),
      h("span", { class: "clip" }, f.title || "Untitled folder"),
      h("span", { class: "muted small num" }, plural(f.count, "bookmark")));
  }));
  draw();
  return box;
}

export function summary(r) {
  if (r?.hold) return "Waiting for your answer";
  const got = r?.received || {}, parts = [];
  if (got.added) parts.push(`${n(got.added)} added`);
  if (got.changed) parts.push(`${n(got.changed)} changed`);
  if (got.removed) parts.push(`${n(got.removed)} removed`);
  const here = parts.length ? `${parts.join(", ")} here` : "";
  const sent = r?.sent ? `${plural(r.sent, "change")} sent` : "";
  return [sent, here].filter(Boolean).join(", ") || "Everything was already up to date";
}
