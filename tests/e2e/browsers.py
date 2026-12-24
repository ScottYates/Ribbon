"""Drives the built extensions in real Chrome and Firefox."""
import json
import os
import subprocess
import tempfile
import time
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
OUT = Path(__file__).parent / "out"
UUID = "2f1c0f3e-6b0a-4c55-9d7e-0123456789ab"


class Server:
    def __init__(self):
        self.dir = tempfile.mkdtemp(prefix="ribbon-e2e-")
        self.proc = subprocess.Popen(["python3", ROOT / "tests/sync/serve.py", f"{self.dir}/ribbon.db"], stdout=subprocess.PIPE, text=True)
        self.url = f"http://127.0.0.1:{self.proc.stdout.readline().strip()}"

    def web(self, path, body=None, user="u0"):
        r = urllib.request.Request(f"{self.url}/web/{path}", data=None if body is None else json.dumps(body).encode(),
                                   headers={"Ynh-User": user, "X-Ribbon-Web": "1", "Content-Type": "application/json"})
        return json.load(urllib.request.urlopen(r))

    def tree(self):
        items, out = self.web("items")["items"], {}

        def kids(p):
            return [[i["title"], kids(i["id"])] if i["type"] == "folder" else "---" if i["type"] == "separator" else i["title"]
                    for i in sorted((i for i in items if i["parent"] == p), key=lambda i: (i["pos"], i["id"]))]
        for r in ("bar", "menu", "other", "mobile"):
            out[r] = kids(r)
        return out

    def stop(self):
        self.proc.terminate()


TREE_JS = """(async () => {
  const [t] = await (globalThis.browser ?? chrome).bookmarks.getTree();
  const names = {toolbar_____: 'bar', menu________: 'menu', unfiled_____: 'other', mobile______: 'mobile', 1: 'bar', 2: 'other', 3: 'mobile'};
  const walk = (n) => (n.children || []).map((c) => c.type === 'separator' ? '---' : c.url === undefined ? [c.title, walk(c)] : c.title);
  const out = {bar: [], menu: [], other: [], mobile: []};
  for (const r of t.children) out[names[r.id]] = walk(r);
  const i = out.other.findIndex((x) => x[0] === 'Bookmarks menu (Firefox)');
  if (i >= 0 && !out.menu.length) out.menu = out.other.splice(i, 1)[0][1];
  return out;
})()"""


class Base:
    def tree(self):
        return self.js(TREE_JS)

    def ask(self, cmd, **data):
        r = self.js(f"(globalThis.browser ?? chrome).runtime.sendMessage({json.dumps({'cmd': cmd, **data})})")
        assert r and "error" not in r, r
        return r["value"]

    def run(self, action, **data):
        return self.ask("run", action=action, **data)

    def bm(self, method, *args):
        return self.js(f"(globalThis.browser ?? chrome).bookmarks.{method}(...{json.dumps(args)})")

    def add(self, title, parent=None, **kw):
        return self.bm("create", {"parentId": parent or self.bar, "title": title, "url": f"https://{title.lower().replace(' ', '-')}.test/", **kw})["id"]

    def folder(self, title, parent=None):
        return self.bm("create", {"parentId": parent or self.bar, "title": title})["id"]


class Chrome(Base):
    bar, other = "1", "2"

    def __init__(self, play, dark=False):
        ext = ROOT / "build/chrome"
        self.ctx = play.chromium.launch_persistent_context(
            tempfile.mkdtemp(prefix="ribbon-chrome-"), channel="chromium", headless=True, color_scheme="dark" if dark else "light",
            viewport={"width": 1100, "height": 900},
            args=[f"--disable-extensions-except={ext}", f"--load-extension={ext}"])
        worker = self.ctx.service_workers[0] if self.ctx.service_workers else self.ctx.wait_for_event("serviceworker")
        self.base = f"chrome-extension://{worker.url.split('/')[2]}"
        self.page = self.ctx.new_page()
        self.errors = []
        self.page.on("pageerror", lambda e: self.errors.append(str(e)))
        self.page.on("console", lambda m: m.type == "error" and self.errors.append(m.text))
        self.open("page.html")

    def open(self, name):
        self.page.goto(f"{self.base}/{name}")
        self.page.wait_for_selector("h1")

    def js(self, code):
        return self.page.evaluate(code)

    def fill(self, selector, text):
        self.page.fill(selector, text)

    def click(self, text):
        self.page.get_by_role("button", name=text, exact=True).first.click()

    def text(self):
        return self.page.inner_text("body")

    def shot(self, name, width=1100, height=900):
        OUT.mkdir(exist_ok=True)
        self.page.set_viewport_size({"width": width, "height": height})
        self.page.wait_for_timeout(500)
        self.page.screenshot(path=OUT / f"{name}.png")

    def close(self):
        self.ctx.close()


class Firefox(Base):
    bar, other = "toolbar_____", "unfiled_____"

    def __init__(self):
        from selenium import webdriver
        from selenium.webdriver.firefox.service import Service
        o = webdriver.FirefoxOptions()
        o.add_argument("-headless")
        o.binary_location = os.environ["FIREFOX"]
        o.set_preference("extensions.webextensions.uuids", json.dumps({"ribbon@bookmarks.selfhosted": UUID}))
        self.d = webdriver.Firefox(options=o, service=Service(os.environ["GECKODRIVER"]))
        self.d.set_script_timeout(120)
        self.d.install_addon(str(ROOT / "server/extensions/ribbon-firefox.xpi"), temporary=True)
        self.base, self.errors = f"moz-extension://{UUID}", []
        time.sleep(1)
        self.open("page.html")

    def open(self, name):
        self.d.get(f"{self.base}/{name}")
        for _ in range(50):
            if self.d.execute_script("return !!document.querySelector('h1')"):
                return
            time.sleep(.1)
        raise AssertionError("page did not load")

    def js(self, code):
        r = self.d.execute_async_script(
            f"const done = arguments[arguments.length-1]; Promise.resolve({code}).then((v) => done({{v}}), (e) => done({{e: String(e)}}));")
        assert "e" not in r, r
        return r.get("v")

    def fill(self, selector, text):
        e = self.d.find_element("css selector", selector)
        e.clear()
        e.send_keys(text)

    def click(self, text):
        self.d.find_element("xpath", f"//button[normalize-space(.)='{text}']").click()

    def text(self):
        return self.d.execute_script("return document.body.innerText")

    def shot(self, name, width=1100, height=900):
        OUT.mkdir(exist_ok=True)
        self.d.set_window_size(width, height)
        time.sleep(.5)
        self.d.save_screenshot(str(OUT / f"{name}.png"))

    def close(self):
        self.d.quit()
