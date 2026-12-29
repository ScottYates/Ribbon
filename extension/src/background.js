import { BrowserBookmarks } from "./core/adapter.js";
import { Api, ApiError } from "./core/api.js";
import { Engine } from "./core/engine.js";
import { isNewer, latestVersion } from "./core/update.js";

const ext = globalThis.browser ?? globalThis.chrome;
const isFirefox = typeof ext.runtime.getBrowserInfo === "function";
const QUIET_MS = 1500, MAX_WAIT_MS = 10_000;
const ADDON_ID = "ribbon@bookmarks.selfhosted";
const UPDATES_URL = "https://raw.githubusercontent.com/ScottYates/Ribbon/main_ynh/catalog/v3/updates.json";
const CHROME_ZIP = "https://github.com/ScottYates/Ribbon/raw/main_ynh/server/extensions/ribbon-chrome.zip";

const store = {
  get: async (k) => (await ext.storage.local.get(k))[k],
  set: (k, v) => ext.storage.local.set({ [k]: v }),
  remove: (k) => ext.storage.local.remove(k),
};
const DEFAULTS = { paused: false, sendPaused: false, receivePaused: false, minutes: 5, undone: null };
const prefs = async () => ({ ...DEFAULTS, ...(await store.get("prefs")) });

const api = new Api(null, null);
const engine = new Engine({ browser: new BrowserBookmarks(ext.bookmarks, isFirefox), store, api });

async function config() {
  const c = await store.get("config");
  api.server = c?.server;
  api.token = c?.token;
  return c;
}

// ---- status shown in the popup, on the badge and on the server ---------------

async function setStatus(change) {
  const s = { ...(await store.get("status")), ...change };
  await store.set("status", s);
  await badge(s);
  return s;
}

async function badge(status) {
  const [p, S, c] = [await prefs(), await engine.load(), await store.get("config")];
  status ??= (await store.get("status")) || {};
  let text = "", color = "#8a5200", title = "Ribbon";
  if (!c) title = "Ribbon: not connected";
  else if (S.hold) { text = "?"; title = "Ribbon: a large removal needs your answer"; }
  else if (status.error && status.code !== "offline") { text = "!"; color = "#c8134f"; title = `Ribbon: ${status.error}`; }
  else if (p.paused) { text = "II"; color = "#4a665f"; title = "Ribbon: paused"; }
  else if (status.update) { text = "\u2191"; color = "#19704f"; title = `Ribbon ${status.update.version} is available`; }
  await ext.action.setBadgeText({ text });
  await ext.action.setBadgeBackgroundColor({ color });
  await ext.action.setTitle({ title });
}

async function report() {
  const [p, S] = [await prefs(), await engine.load()];
  return {
    paused: p.paused, sendPaused: p.sendPaused, receivePaused: p.receivePaused,
    hold: S.hold && { way: S.hold.way, count: S.hold.count }, version: ext.runtime.getManifest().version,
  };
}

async function note(action, result) {
  if (result.hold || action === "hold") report().then((x) => api.status(x)).catch(() => {});
  const r = result.received || {};
  if (!result.sent && !r.added && !r.changed && !r.removed && !["upload", "download", "merge", "undo"].includes(action)) return;
  const log = (await store.get("log")) || [];
  log.unshift({ at: Date.now(), action, sent: result.sent || 0, ...r });
  await store.set("log", log.slice(0, 40));
}

// ---- running actions ------------------------------------------------------------

/** Every action goes through here: status, errors and the log are handled once. */
async function perform(action, fn) {
  if (!(await config())) throw new ApiError("unpaired", "Connect this browser to your server first.");
  const quiet = action === "change" || action === "timer";
  if (!quiet) await setStatus({ busy: action });
  try {
    const result = await fn();
    await setStatus({ busy: null, error: null, code: null, lastSync: Date.now() });
    await note(action, result);
    return result;
  } catch (e) {
    const code = e.code || "failed";
    await setStatus({ busy: null, error: e.message || String(e), code, failedAt: Date.now() });
    if (code !== "offline") console.error("Ribbon:", e);
    throw e;
  }
}

/** Syncs that nobody asked for: they respect the pause switches and never throw. */
async function automatic(why) {
  const p = await prefs();
  if (p.paused || !(await store.get("config"))) return;
  const send = !p.sendPaused, receive = !p.receivePaused;
  if (!send && !receive) return;
  if (why === "change" && !send) return;
  if (!(await engine.load()).ready) return;
  try {
    const status = await report();
    if (why === "change") {
      await config();
      const r = await engine.sync({ send, receive, onlyIfChanged: true, status });
      if (r.sent || r.hold) { await setStatus({ error: null, code: null, lastSync: Date.now() }); await note("change", r); }
    } else await perform("timer", () => engine.sync({ send, receive, status }));
  } catch (e) {
    await setStatus({ error: e.message || String(e), code: e.code || "failed", failedAt: Date.now() });
  }
}

/**
 * Firefox updates signed copies by itself from the manifest's update_url.
 * Chrome and the other Chromium browsers cannot install a self-hosted update,
 * so here we only check the repo and let the popup offer the download.
 */
async function checkForExtensionUpdate() {
  if (isFirefox) return;
  try {
    // A Web Store install updates itself; only an unpacked (developer) load needs this.
    const self = await ext.management?.getSelf?.();
    if (self && self.installType !== "development") { await setStatus({ update: null }); return; }
    const r = await fetch(UPDATES_URL, { cache: "no-cache", credentials: "omit", signal: AbortSignal.timeout(20_000) });
    if (!r.ok) return;
    const latest = latestVersion(await r.json(), ADDON_ID);
    const current = ext.runtime.getManifest().version;
    await setStatus({ update: latest && isNewer(latest, current) ? { version: latest, url: CHROME_ZIP } : null });
  } catch { /* offline or GitHub unreachable: try again next time */ }
}

const actions = {
  /** Merge on demand. After the first time, deletions are remembered and respected. */
  async merge() {
    return perform("merge", async () => ((await engine.load()).ready ? engine.sync({ status: await report() }) : engine.merge()));
  },
  upload: () => perform("upload", () => engine.upload()),
  download: ({ keep }) => perform("download", () => engine.download(keep || [])),
  hold: ({ yes }) => perform("hold", () => engine.answerHold(yes)),
  async undo({ id }) {
    await setPrefs({ paused: true });
    const at = (await engine.backups()).find((b) => b.id === id)?.at;
    const r = await perform("undo", () => engine.restoreBackup(id));
    await setPrefs({ undone: (await engine.load()).ready ? { at } : null });
    if (!(await engine.load()).ready) await setPrefs({ paused: false });
    return r;
  },
};

async function setPrefs(change) {
  const p = { ...(await prefs()), ...change };
  await store.set("prefs", p);
  await schedule();
  await badge();
  if (await config()) report().then((s) => api.status(s)).catch(() => {});
  return p;
}

// ---- connecting -------------------------------------------------------------------

export function parseLink(text) {
  let url;
  try { url = new URL(text.trim()); } catch { throw new Error("Paste the whole pairing link from the server page. It starts with https://."); }
  const code = new URLSearchParams(url.hash.slice(1)).get("pair");
  if (!code) throw new Error("This link has no pairing code. Create a pairing link on the server page.");
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (url.protocol !== "https:" && !(url.protocol === "http:" && local)) throw new Error("The server address must start with https://.");
  return { server: url.origin + url.pathname.replace(/\/+$/, ""), code };
}

async function browserKind() {
  if (isFirefox) return "firefox";
  const ua = navigator.userAgent;
  if (navigator.brave) return "brave";
  return /Edg\//.test(ua) ? "edge" : /OPR\//.test(ua) ? "opera" : "chrome";
}

async function connect({ link, name }) {
  const { server, code } = parseLink(link);
  const r = await new Api(server, null).pair(code, name, await browserKind());
  // Another server or user means starting over; local backups stay.
  await store.remove("state");
  await store.set("config", { server, token: r.token, user: r.user, name, color: r.color, bookmarks: r.bookmarks });
  await store.set("status", {});
  await setPrefs({ paused: false, undone: null });
  return { bookmarks: r.bookmarks };
}

async function disconnect() {
  if (await config()) await api.unpair().catch(() => {});
  await engine.exclusive(async () => {
    for (const k of ["config", "state", "status"]) await store.remove(k);
  });
  await setPrefs({ paused: false, undone: null });
}

// ---- what the popup and settings page can ask for -----------------------------------

async function view() {
  const [c, p, status, S, backups, log] = await Promise.all([config(), prefs(), store.get("status"), engine.load(), engine.backups(), store.get("log")]);
  return {
    config: c && { server: c.server, user: c.user, name: c.name, color: c.color, bookmarks: c.bookmarks },
    prefs: p, status: status || {}, ready: S.ready, hold: S.hold, backups, log: log || [],
    version: ext.runtime.getManifest().version, kind: await browserKind(),
  };
}

const commands = {
  view,
  connect,
  disconnect,
  prefs: ({ change }) => setPrefs(change),
  preview: async () => { await config(); return engine.preview(); },
  pending: async () => engine.pending(),
  run: ({ action, ...rest }) => actions[action](rest),
  checkUpdate: () => checkForExtensionUpdate(),
  async resume() {
    await setPrefs({ paused: false, undone: null });
    return actions.merge();
  },
};

ext.runtime.onMessage.addListener((m, sender, reply) => {
  if (sender.id !== ext.runtime.id || !Object.hasOwn(commands, m?.cmd)) return false;
  Promise.resolve().then(() => commands[m.cmd](m)).then((value) => reply({ value: value ?? null }), (e) => reply({ error: e.message || String(e), code: e.code }));
  return true;
});

// ---- when to sync ---------------------------------------------------------------------

let timer, waitingSince = 0, importing = false;
function changed(id) {
  if (id) engine.noteChange(id);
  if (importing) return;
  const now = Date.now();
  waitingSince ||= now;
  clearTimeout(timer);
  timer = setTimeout(() => { waitingSince = 0; automatic("change"); }, Math.max(0, Math.min(QUIET_MS, waitingSince + MAX_WAIT_MS - now)));
}
ext.bookmarks.onCreated.addListener((id) => changed(id));
ext.bookmarks.onChanged.addListener((id) => changed(id));
ext.bookmarks.onMoved.addListener((id) => changed(id));
ext.bookmarks.onRemoved.addListener(() => changed());
ext.bookmarks.onChildrenReordered?.addListener(() => changed());
ext.bookmarks.onImportBegan?.addListener(() => { importing = true; });
ext.bookmarks.onImportEnded?.addListener(() => { importing = false; changed(); });

async function schedule() {
  const { minutes } = await prefs();
  const now = await ext.alarms.get("check");
  if (now?.periodInMinutes !== minutes) await ext.alarms.create("check", { periodInMinutes: minutes, delayInMinutes: Math.min(1, minutes) });
  if (!isFirefox && !(await ext.alarms.get("update"))) await ext.alarms.create("update", { periodInMinutes: 1440, delayInMinutes: 1 });
}
ext.alarms.onAlarm.addListener((a) => { if (a.name === "check") automatic("timer"); if (a.name === "update") checkForExtensionUpdate(); });
ext.runtime.onStartup.addListener(() => { schedule(); checkForExtensionUpdate(); setStatus({ busy: null }).then(() => automatic("timer")); });
ext.runtime.onInstalled.addListener(({ reason }) => {
  schedule();
  checkForExtensionUpdate();
  setStatus({ busy: null });
  if (reason === "install") ext.tabs.create({ url: ext.runtime.getURL("page.html") });
});
