// Small DOM helpers shared by the admin page. Text is always set as text,
// never as HTML, because titles and URLs come from outside.

export function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else if (k === "style") for (const [p, x] of Object.entries(v)) el.style.setProperty(p, x);
    else if (k in el && typeof v !== "string") el[k] = v;
    else el.setAttribute(k, v === true ? "" : v);
  }
  el.append(...children.flat(3).filter((c) => c !== null && c !== undefined && c !== false));
  return el;
}

const PATHS = {
  folder: "M3 6.5A1.5 1.5 0 0 1 4.5 5H9l2 2.5h8.5A1.5 1.5 0 0 1 21 9v9a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 18z",
  trash: "M4 7h16M9 7V4.5h6V7M6.5 7l1 12.5h9l1-12.5M10 11v5M14 11v5",
  down: "M12 4v11m-4.5-4L12 15.5 16.5 11M5 19.5h14",
  up: "M12 15.5V4.5M7.5 9 12 4.5 16.5 9M5 19.5h14",
  undo: "M8 5 4 9l4 4M4 9h10a5.5 5.5 0 0 1 0 11h-3",
  plus: "M12 5v14M5 12h14",
  gear: "M4 7h9m5 0h2M4 17h2m5 0h9M15.5 4.5a2.5 2.5 0 1 1 0 5 2.5 2.5 0 0 1 0-5M8.5 14.5a2.5 2.5 0 1 1 0 5 2.5 2.5 0 0 1 0-5",
};
export function icon(name) {
  const NS = "http://www.w3.org/2000/svg";
  const s = document.createElementNS(NS, "svg");
  s.setAttribute("viewBox", "0 0 24 24");
  s.setAttribute("aria-hidden", "true");
  const p = document.createElementNS(NS, "path");
  for (const [k, v] of Object.entries({ d: PATHS[name], fill: "none", stroke: "currentColor", "stroke-width": "1.9", "stroke-linecap": "round", "stroke-linejoin": "round" })) p.setAttribute(k, v);
  s.append(p);
  return s;
}

export const n = (x) => x.toLocaleString();
export const plural = (x, one, many = `${one}s`) => `${n(x)} ${x === 1 ? one : many}`;

const rel = new Intl.RelativeTimeFormat(undefined, { numeric: "auto" });
export function ago(t, now = Date.now() / 1000) {
  if (!t) return "never";
  const s = t - now;
  if (Math.abs(s) < 45) return "just now";
  for (const [unit, size] of [["minute", 60], ["hour", 3600], ["day", 86400]]) {
    if (Math.abs(s) < size * { minute: 60, hour: 24, day: 45 }[unit]) return rel.format(Math.round(s / size), unit);
  }
  return new Date(t * 1000).toLocaleDateString(undefined, { dateStyle: "medium" });
}
export const when = (t) => new Date(t * 1000).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });

export function toast(text, { bad, action, label } = {}) {
  const el = h("div", { class: `toast${bad ? " bad" : ""}` }, h("span", {}, text),
    action && h("button", { onclick: () => { el.remove(); action(); } }, label));
  document.querySelector("#toasts").replaceChildren(el);
  setTimeout(() => el.remove(), action ? 9000 : 4500);
}

export async function api(path, body, method) {
  const r = await fetch(`web/${path}`, {
    method: method || (body ? "POST" : "GET"),
    headers: { "X-Ribbon-Web": "1", ...(body && { "Content-Type": "application/json" }) },
    body: body && JSON.stringify(body),
    redirect: "manual",
  }).catch(() => { throw new Error("The server could not be reached. Check that Ribbon is running."); });
  if (r.type === "opaqueredirect" || r.status === 401) { location.reload(); return new Promise(() => {}); }
  const data = await r.json().catch(() => null);
  if (!r.ok || !data) throw new Error(data?.message || `The server answered with an error (${r.status}).`);
  return data;
}

/** Modal. Resolves with the value given to close(), or undefined when dismissed. */
export function dialog(build) {
  return new Promise((done) => {
    let value;
    const d = h("dialog", { onclose: () => { d.remove(); done(value); }, onclick: (e) => { if (e.target === d) d.close(); } });
    const close = (v) => { value = v; d.close(); };
    const form = h("form", { method: "dialog", onsubmit: (e) => e.preventDefault() });
    form.append(...[build(close, form)].flat(3).filter(Boolean));
    d.append(form);
    document.body.append(d);
    const title = form.querySelector("h2");
    if (title) { title.id = "dialog-title"; d.setAttribute("aria-labelledby", title.id); }
    d.showModal();
  });
}

export const confirm = ({ title, text, extra, yes, no = "Cancel" }) => dialog((close) => [
  h("h2", {}, title), text && h("p", {}, text), extra,
  h("div", { class: "foot" }, h("button", { class: "btn", type: "button", onclick: () => close(false) }, no),
    h("button", { class: "btn main", type: "button", autofocus: true, onclick: () => close(true) }, yes)),
]);

/** Runs an action with its button disabled, and reports errors. */
export async function run(button, fn) {
  if (button) button.disabled = true;
  try { return await fn(); }
  catch (e) { toast(e.message, { bad: true }); return undefined; }
  finally { if (button) button.disabled = false; }
}
