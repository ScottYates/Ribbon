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
    body: [h("p", {}, `This browser will hold exactly what is on the server: ${plural(p.serverTotal, "bookmark")}.`),
      p.onlyHere > 0 ? h("div", { class: "note bad" }, h("strong", {}, `${plural(p.onlyHere, "bookmark")} only in this browser will be removed`), some(p.onlyHereTitles, p.onlyHere))
        : h("div", { class: "note good" }, "Nothing in this browser will be removed."),
      h("p", { class: "small muted" }, "A copy is kept in this browser first, so you can undo this.")],
  };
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
