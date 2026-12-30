"""Trợ lý Karaoke: chương trình nhỏ trên máy người dùng, làm hai việc trang web không được phép làm:
tải nhạc từ YouTube và đọc các trang lời. Trang web tự mở trợ lý qua link karaoke-vn:// khi cần;
khi không còn trang nào hỏi tới, trợ lý tự tắt.

Chỉ nghe ở 127.0.0.1. Trang lạ muốn dùng phải được người dùng bấm Cho phép trong hộp thoại.
Nhạc chỉ nằm tạm ở đây cho tới khi trang cất vào thư mục Karaoke, rồi bị xoá.
"""
import json
import mimetypes
import os
import re
import shutil
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlparse

import findlyrics
import platform_vn
import trang_nha
import tools
import youtube

PORT = int(os.environ.get("KARAOKE_PORT", 8411))
HOME = platform_vn.data_dir()
TEMP = os.path.join(HOME, "tam")
SITES = os.path.join(HOME, "trang-duoc-phep.json")
IDLE = float(os.environ.get("KARAOKE_IDLE", 180))  # giây không ai hỏi tới thì tắt
OWN = re.compile(r"http://(?:localhost|127\.0\.0\.1):\d+$")  # trang chạy thử ngay trên máy này

TOOLS = tools.Tools(HOME)
jobs, guard, pending, refused = {}, threading.Lock(), set(), set()
seen = [time.time()]


def load_sites():
    try:
        with open(SITES, encoding="utf-8") as f:
            return set(json.load(f))
    except (OSError, ValueError):
        return set()


allowed = load_sites()


def allow(site):
    allowed.add(site)
    os.makedirs(HOME, exist_ok=True)
    with open(SITES, "w", encoding="utf-8") as f:
        json.dump(sorted(allowed), f)


def ask_site(site):
    ok = platform_vn.ask(f"Trang {site} muốn dùng Trợ lý Karaoke để tải nhạc YouTube và tìm lời trên máy này.\n\nCho phép trang này?")
    (allow if ok else refused.add)(site)
    pending.discard(site)


def start(key, work):
    """Mỗi việc chạy một lần ở luồng riêng; trang hỏi lại cho tới khi xong."""
    with guard:
        job = jobs.get(key)
        if job is None:
            job = jobs[key] = {"state": "working", "progress": None}

            def run():
                try:
                    res = work(lambda p: job.update(progress=p))
                    job.update(res, state="done")
                except ValueError as e:
                    job.update(state="error", error=str(e))
                except Exception as e:
                    log(f"Lỗi {type(e).__name__}: {str(e)[:300]}")
                    job.update(state="error", error="Trợ lý gặp lỗi khi làm việc này. Hãy thử lại.")

            threading.Thread(target=run, daemon=True).start()
        elif job["state"] == "error":
            del jobs[key]  # báo lỗi một lần, lần hỏi sau thì thử lại
        out = dict(job)
    if out["state"] == "working" and tools.state["doing"]:
        out["note"] = tools.state["doing"]
    return out


def tools_ready():
    TOOLS.ensure()
    findlyrics.EXTRA.update(TOOLS.options())


def get_song(vid, progress):
    d = youtube.saved(vid, TEMP)
    if not d:
        tools_ready()
        d = youtube.fetch(vid, TEMP, progress, TOOLS.options())
    log("Đã tải: " + d["title"])
    return d


def get_lyrics(vid, title, artist, progress):
    tools_ready()
    found, failed = findlyrics.search(vid, title, artist, progress)
    # LRCLIB do trang web tự đọc
    return {"found": [{"source": f.source, "text": f.text, "weight": f.weight, "url": f.url} for f in found if f.source != "LRCLIB"],
            "failed": [x for x in failed if x != "LRCLIB"]}


def log(text):
    try:
        os.makedirs(HOME, exist_ok=True)
        with open(os.path.join(HOME, "nhat-ky.txt"), "a", encoding="utf-8") as f:
            f.write(time.strftime("%Y-%m-%d %H:%M:%S ") + text + "\n")
    except OSError:
        pass
    if sys.stdout:
        print(text, flush=True)


class Handler(BaseHTTPRequestHandler):
    server_version, sys_version = "TroLyKaraoke", ""

    def log_message(self, *_):
        pass

    def reply(self, code, body, kind="application/json; charset=utf-8"):
        data = body if isinstance(body, bytes) else json.dumps(body, ensure_ascii=False).encode()
        self.send_response(code)
        self.send_header("Content-Type", kind)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Vary", "Origin")
        if self.headers.get("Origin"):  # để trang đọc được cả lời báo lỗi; dữ liệu chỉ có khi đã được cho phép
            self.send_header("Access-Control-Allow-Origin", self.headers["Origin"])
        self.end_headers()
        self.wfile.write(data)

    def permitted(self):
        # tên máy phải đúng là máy này, để trang lạ không mượn tên miền của nó mà gọi vào
        if self.headers.get("Host") not in (f"127.0.0.1:{PORT}", f"localhost:{PORT}"):
            return self.reply(403, {"error": "Địa chỉ không hợp lệ."})
        site = self.headers.get("Origin") or ""
        if site in allowed or site in trang_nha.TRANG or OWN.match(site):
            return True
        if not re.fullmatch(r"https://[A-Za-z0-9.-]+(?::\d+)?", site):
            return self.reply(403, {"error": "Trợ lý chỉ trả lời trang Karaoke tiếng Việt."})
        if site in refused:
            return self.reply(403, {"error": "Bạn đã từ chối trang này. Đóng hẳn trang rồi mở lại để được hỏi lại."})
        with guard:
            if site not in pending:
                pending.add(site)
                threading.Thread(target=ask_site, args=(site,), daemon=True).start()
        return self.reply(403, {"error": "Đang chờ bạn bấm Cho phép trong hộp thoại của Trợ lý Karaoke.", "waiting": True})

    def do_OPTIONS(self):
        self.send_response(204)
        self.send_header("Access-Control-Allow-Origin", self.headers.get("Origin") or "")
        self.send_header("Access-Control-Allow-Methods", "GET")
        self.send_header("Access-Control-Allow-Private-Network", "true")
        self.send_header("Vary", "Origin")
        self.end_headers()

    def do_GET(self):
        seen[0] = time.time()
        if not self.permitted():
            return
        u = urlparse(self.path)
        q = {k: v[0] for k, v in parse_qs(u.query).items()}
        vid = q.get("v", "")
        if vid and not re.fullmatch(r"[\w-]{11}", vid, re.A):
            return self.reply(400, {"error": "Mã video không hợp lệ."})
        if u.path == "/hello":
            return self.reply(200, {"ok": True, "version": 2})
        if u.path == "/song" and vid:
            d = start(("song", vid), lambda p: get_song(vid, p))
            if d["state"] == "done":
                d = {"state": "done", "title": d["title"], "artist": d["artist"], "image": bool(d["image"])}
            return self.reply(200, d)
        if u.path == "/lyrics":
            title, artist = q.get("title", "")[:200], q.get("artist", "")[:200]
            return self.reply(200, start(("lyrics", vid, title, artist), lambda p: get_lyrics(vid or None, title, artist, p)))
        if u.path == "/file" and vid:
            d = youtube.saved(vid, TEMP)
            path = d and {"audio": d["song"], "image": d["image"]}.get(q.get("kind"))
            if path:
                with open(path, "rb") as f:
                    return self.reply(200, f.read(), mimetypes.guess_type(path)[0] or "application/octet-stream")
        if u.path == "/done" and vid:  # trang đã cất vào thư mục Karaoke: xoá bản tạm
            shutil.rmtree(os.path.join(TEMP, vid), ignore_errors=True)
            with guard:
                jobs.pop(("song", vid), None)
            return self.reply(200, {"ok": True})
        self.reply(404, {"error": "Không có mục này."})


def prepare():
    try:
        TOOLS.ensure()
    except ValueError as e:
        log(str(e))


def idle_watch():
    while True:
        time.sleep(5)
        with guard:
            working = any(j["state"] == "working" for j in jobs.values())
        if not working and not pending and time.time() - seen[0] > IDLE:
            log("Không còn trang nào dùng, trợ lý tắt.")
            os._exit(0)


def main():
    try:
        server = ThreadingHTTPServer(("127.0.0.1", PORT), Handler)
    except OSError:
        return  # trợ lý đang chạy rồi (trang vừa mở thêm một lần)
    if not platform_vn.install():
        return
    shutil.rmtree(TEMP, ignore_errors=True)  # bài tạm còn sót từ lần trước
    first = not os.path.exists(os.path.join(HOME, "cong-cu"))
    threading.Thread(target=idle_watch, daemon=True).start()
    if first:  # chuẩn bị sẵn công cụ ngay lần đầu, để lúc dán link không phải chờ
        threading.Thread(target=prepare, daemon=True).start()
    log(f"Trợ lý Karaoke đang chạy ở cổng {PORT}.")
    if first and platform_vn.FROZEN and not any(a.startswith(platform_vn.SCHEME + ":") for a in sys.argv[1:]):
        threading.Thread(target=platform_vn.tell, args=("Đã cài xong Trợ lý Karaoke.\n\nTừ giờ trang Karaoke tự mở trợ lý khi cần, bạn không phải mở nó nữa. Hãy quay lại trang web.",), daemon=True).start()
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
