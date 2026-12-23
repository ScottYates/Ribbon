"""Import and export: the bookmark HTML format every browser reads, and JSON."""
import html
import secrets
from html.parser import HTMLParser

from .db import ROOTS

ALPHABET = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz"


def pos_at(n):
    """Evenly spaced position keys for a freshly written folder."""
    out = ""
    for _ in range(4):
        out = ALPHABET[n % 62] + out
        n //= 62
    return out + "V"


def new_id():
    return secrets.token_urlsafe(12)


def group(items):
    index = {}
    for i in items:
        index.setdefault(i["parent"], []).append(i)
    for g in index.values():
        g.sort(key=lambda i: (i["pos"], i["id"]))
    return index


def to_html(items):
    index = group(items)
    out = ["<!DOCTYPE NETSCAPE-Bookmark-file-1>",
           '<META HTTP-EQUIV="Content-Type" CONTENT="text/html; charset=UTF-8">',
           "<TITLE>Bookmarks</TITLE>", "<H1>Bookmarks</H1>", "<DL><p>"]

    def walk(parent, depth):
        pad = "    " * depth
        for i in index.get(parent, ()):
            title = html.escape(i["title"])
            if i["type"] == "bookmark":
                out.append(f'{pad}<DT><A HREF="{html.escape(i["url"])}">{title}</A>')
            elif i["type"] == "separator":
                out.append(f"{pad}<HR>")
            else:
                out.append(f"{pad}<DT><H3>{title}</H3>\n{pad}<DL><p>")
                walk(i["id"], depth + 1)
                out.append(f"{pad}</DL><p>")

    for root, title in ROOTS.items():
        if index.get(root):
            attr = ' PERSONAL_TOOLBAR_FOLDER="true"' if root == "bar" else ""
            out.append(f"    <DT><H3{attr}>{title}</H3>\n    <DL><p>")
            walk(root, 2)
            out.append("    </DL><p>")
    out.append("</DL><p>")
    return "\n".join(out) + "\n"


class _Reader(HTMLParser):
    def __init__(self, root):
        super().__init__(convert_charrefs=True)
        self.items, self.count = [], {}
        self.stack = [root]
        self.pending = None     # folder waiting for its <DL>
        self.text = None
        self.href = None
        self.opened = 0

    def add(self, type_, title, url=None):
        parent = self.stack[-1]
        n = self.count.get(parent, 0)
        self.count[parent] = n + 1
        item = {"id": new_id(), "type": type_, "parent": parent, "title": title, "url": url,
                "pos": pos_at(n), "deleted": False}
        self.items.append(item)
        return item

    def handle_starttag(self, tag, attrs):
        if tag == "a":
            self.href, self.text = dict(attrs).get("href"), []
        elif tag == "h3":
            self.text = []
        elif tag == "hr":
            self.add("separator", "")
        elif tag == "dl":
            self.stack.append(self.pending or self.stack[-1])
            self.pending = None

    def handle_endtag(self, tag):
        if tag == "a" and self.text is not None:
            if self.href:
                self.add("bookmark", "".join(self.text).strip(), self.href)
            self.text = self.href = None
        elif tag == "h3" and self.text is not None:
            self.pending = self.add("folder", "".join(self.text).strip())["id"]
            self.text = None
        elif tag == "dl" and len(self.stack) > 1:
            self.stack.pop()
            self.pending = None

    def handle_data(self, data):
        if self.text is not None:
            self.text.append(data)


def from_html(text, root):
    reader = _Reader(root)
    reader.feed(text)
    reader.close()
    return reader.items
