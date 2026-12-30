"""Thử trợ lý mà không cần mạng. Chạy: python3 tests/tro-ly.test.py"""
import json
import os
import sys
import tempfile
import threading
import time
import types
import unittest
import urllib.error
import urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
TMP = tempfile.mkdtemp()
os.environ.update(KARAOKE_HOME=TMP, KARAOKE_PORT="8497", KARAOKE_OFFLINE_TOOLS="1")
sys.path.insert(0, os.path.join(ROOT, "helper"))
downloads = []


class FakeYDL:
    """Thay cho yt-dlp: ghi ra hai file như khi tải thật."""

    def __init__(self, opts):
        self.o = opts

    def __enter__(self):
        return self

    def __exit__(self, *_):
        pass

    def extract_info(self, url, download):
        return {"title": "Ca Sĩ A - Bài Hay (Official MV)", "channel": "Ca Sĩ A Official", "duration": 9999 if "dai" in url else 200}

    def process_ie_result(self, info, download):
        downloads.append(1)
        for k, ext in (("default", "webm"), ("thumbnail", "webp")):
            with open(self.o["outtmpl"][k].replace("%(ext)s", ext), "wb") as f:
                f.write(k.encode())
        return info


sys.modules["yt_dlp"] = types.SimpleNamespace(YoutubeDL=FakeYDL, utils=types.SimpleNamespace(YoutubeDLError=type("E", (Exception,), {})))
import findlyrics  # noqa: E402
import server  # noqa: E402


def call(path, origin="http://localhost:8410", host=None):
    r = urllib.request.Request("http://127.0.0.1:8497" + path, headers={k: v for k, v in (("Origin", origin), ("Host", host)) if v})
    try:
        with urllib.request.urlopen(r) as f:
            body = f.read()
            return f.status, json.loads(body) if "json" in f.headers["Content-Type"] else body
    except urllib.error.HTTPError as e:
        return e.code, json.loads(e.read())


def until_done(path):
    for _ in range(100):
        code, d = call(path)
        if d.get("state") != "working":
            return d
        time.sleep(0.02)


class Test(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.s = server.ThreadingHTTPServer(("127.0.0.1", 8497), server.Handler)
        threading.Thread(target=cls.s.serve_forever, daemon=True).start()

    @classmethod
    def tearDownClass(cls):
        cls.s.shutdown()
        cls.s.server_close()

    def test_tai_roi_xoa_ban_tam(self):
        d = until_done("/song?v=abcdefghijk")
        self.assertEqual((d["title"], d["artist"], d["image"]), ("Bài Hay", "Ca Sĩ A", True))
        self.assertEqual(call("/file?v=abcdefghijk&kind=audio"), (200, b"default"))
        self.assertEqual(call("/file?v=abcdefghijk&kind=image"), (200, b"thumbnail"))
        server.jobs.clear()
        until_done("/song?v=abcdefghijk")  # trang tải lại giữa chừng: dùng bản tạm, không tải lại
        self.assertEqual(len(downloads), 1)
        self.assertEqual(call("/done?v=abcdefghijk")[0], 200)
        self.assertFalse(os.path.exists(os.path.join(server.TEMP, "abcdefghijk")))
        self.assertEqual(call("/file?v=abcdefghijk&kind=audio")[0], 404)

    def test_video_qua_dai(self):
        self.assertIn("dài hơn", until_done("/song?v=daidaidaida")["error"])

    def test_chan_trang_la(self):
        self.assertEqual(call("/hello", None)[0], 403)
        self.assertEqual(call("/hello", "http://evil.com")[0], 403)
        self.assertEqual(call("/hello", host="evil.com")[0], 403)
        asked = []
        server.platform_vn.ask = lambda text: asked.append(text) or True  # người dùng bấm Cho phép
        code, d = call("/hello", "https://abc.vercel.app")
        self.assertEqual((code, d["waiting"]), (403, True))
        for _ in range(50):
            if "https://abc.vercel.app" in server.allowed:
                break
            time.sleep(0.02)
        self.assertIn("abc.vercel.app", asked[0])
        self.assertEqual(call("/hello", "https://abc.vercel.app")[0], 200)
        self.assertEqual(call("/file?v=../../../x&kind=audio")[0], 400)
        server.platform_vn.ask = lambda text: False
        self.assertEqual(call("/hello", "https://la.example")[1].get("waiting"), True)
        time.sleep(0.2)
        self.assertIn("từ chối", call("/hello", "https://la.example")[1]["error"])

    def test_tim_loi(self):
        findlyrics.search = lambda vid, title, artist, progress=None: ([findlyrics.Found("bình luận", "a b"), findlyrics.Found("LRCLIB", "c")], ["TKaraoke", "LRCLIB"])
        d = until_done("/lyrics?v=&title=B%C3%A0i&artist=")
        self.assertEqual(([f["source"] for f in d["found"]], d["failed"]), (["bình luận"], ["TKaraoke"]))


if __name__ == "__main__":
    unittest.main()
