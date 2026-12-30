"""Chạy thử trang trên máy, với đúng các tiêu đề bảo mật trong vercel.json.

Dùng: python3 scripts/serve.py [cổng] [--open]. Cổng đang bận thì tự thử cổng kế tiếp.
"""
import functools
import json
import os
import re
import subprocess
import sys
import threading
import urllib.request
import webbrowser
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
with open(os.path.join(ROOT, "vercel.json"), encoding="utf-8") as f:
    RULES = [(re.compile(r["source"] + "$"), r["headers"]) for r in json.load(f)["headers"]]


class Handler(SimpleHTTPRequestHandler):
    extensions_map = {**SimpleHTTPRequestHandler.extensions_map, ".js": "text/javascript", ".mjs": "text/javascript", ".wasm": "application/wasm"}

    def end_headers(self):
        for pattern, headers in RULES:
            if pattern.match(self.path.split("?")[0]):
                for h in headers:
                    if h["key"] != "Cache-Control":
                        self.send_header(h["key"], h["value"])
        self.send_header("Cache-Control", "no-cache")
        self.send_header("X-Karaoke", str(os.stat(ROOT).st_ino))
        super().end_headers()

    def log_message(self, *_):
        pass


def ours(port):
    """Cổng này đang chạy đúng thư mục này (mở từ cửa sổ khác) hay là chương trình khác?"""
    try:
        with urllib.request.urlopen(f"http://127.0.0.1:{port}/?thu", timeout=2) as r:
            return r.headers.get("X-Karaoke") == str(os.stat(ROOT).st_ino)
    except OSError:
        return False


def show(port):
    url = f"http://localhost:{port}"
    print(f"Mở {url} bằng Chrome hoặc Edge. Đóng cửa sổ này hoặc nhấn Ctrl+C để tắt.", flush=True)
    if "--open" in sys.argv:
        chrome = sys.platform == "darwin" and subprocess.run(["open", "-a", "Google Chrome", url], stderr=subprocess.DEVNULL).returncode == 0
        if not chrome:
            webbrowser.open(url)


def repo_file():
    """Như scripts/repo.mjs trên Vercel: lấy tên repo GitHub từ git để nút tải Trợ lý trỏ đúng chỗ."""
    try:
        url = subprocess.run(["git", "-C", ROOT, "remote", "get-url", "origin"], capture_output=True, text=True).stdout
    except OSError:
        return
    m = re.search(r"github\.com[:/]([\w.-]+/[\w.-]+?)(?:\.git)?\s*$", url)
    if m:
        with open(os.path.join(ROOT, "public", "js", "repo.js"), "w", encoding="utf-8") as f:
            f.write(f"// Tự sinh bởi scripts/serve.py\nexport const REPO = \"{m.group(1)}\";\n")


def main():
    repo_file()
    first = next((int(a) for a in sys.argv[1:] if a.isdigit()), 8420)
    for port in range(first, first + 10):
        if ours(port):
            return show(port)
        try:
            server = ThreadingHTTPServer(("127.0.0.1", port), functools.partial(Handler, directory=os.path.join(ROOT, "public")))
            break
        except OSError:
            continue
    else:
        sys.exit("Không có cổng nào trống để chạy trang.")
    threading.Timer(0.5, show, [port]).start()
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
