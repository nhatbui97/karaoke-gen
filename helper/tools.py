"""yt-dlp và deno: tải bản chính thức từ GitHub về thư mục của trợ lý, kiểm tra mã SHA-256, tự cập nhật.

yt-dlp dùng bản dạng gói Python (đã kèm phần giải mã của YouTube), nạp thẳng vào trợ lý, nên cập nhật
không cần cài lại trợ lý. YouTube đổi cách chặn thường xuyên, vì vậy cứ 1 ngày trợ lý xem có bản mới không.
"""
import hashlib
import os
import platform
import re
import shutil
import stat
import sys
import threading
import time
import urllib.request
import zipfile

YT = "https://github.com/yt-dlp/yt-dlp/releases/latest/download/"
DENO = "https://github.com/denoland/deno/releases/latest/download/"
CHECK_EVERY = 24 * 3600
_lock = threading.Lock()
state = {"ready": False, "error": None, "doing": None}


def _get(url, timeout=60):
    req = urllib.request.Request(url, headers={"User-Agent": "TroLyKaraoke/1.0"})
    return urllib.request.urlopen(req, timeout=timeout)


def _download(url, dest, label):
    """Tải về file tạm rồi mới đổi tên, để file dở dang không bao giờ mang tên thật."""
    tmp = dest + ".part"
    with _get(url) as r, open(tmp, "wb") as f:
        total, got = int(r.headers.get("Content-Length") or 0), 0
        while chunk := r.read(1 << 20):
            f.write(chunk)
            got += len(chunk)
            if total:
                state["doing"] = f"{label} {got * 100 // total}%"
    return tmp


def _sha(path):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        while chunk := f.read(1 << 20):
            h.update(chunk)
    return h.hexdigest()


def _check(tmp, expected, dest, name):
    if not expected or _sha(tmp) != expected.lower():
        os.remove(tmp)
        raise ValueError(f"File {name} tải về không khớp mã kiểm tra nên đã bỏ. Hãy thử lại sau.")
    os.replace(tmp, dest)


def deno_asset():
    machine = platform.machine().lower()
    arm = machine in ("arm64", "aarch64")
    if sys.platform == "darwin":
        return f"deno-{'aarch64' if arm else 'x86_64'}-apple-darwin.zip"
    if sys.platform == "win32":
        return "deno-x86_64-pc-windows-msvc.zip"
    return f"deno-{'aarch64' if arm else 'x86_64'}-unknown-linux-gnu.zip"


class Tools:
    def __init__(self, home):
        self.dir = os.path.join(home, "cong-cu")
        self.ytdlp = os.path.join(self.dir, "yt-dlp.pyz")
        self.deno = os.path.join(self.dir, "deno.exe" if sys.platform == "win32" else "deno")
        self.stamp = os.path.join(self.dir, "da-kiem-tra")

    def _fetch_ytdlp(self):
        sums = _get(YT + "SHA2-256SUMS").read().decode()
        m = re.search(r"^([0-9a-f]{64})\s+yt-dlp$", sums, re.M)
        old = _sha(self.ytdlp) if os.path.exists(self.ytdlp) else None
        if m and old == m.group(1):
            return False
        tmp = _download(YT + "yt-dlp", self.ytdlp, "Đang tải yt-dlp")
        _check(tmp, m and m.group(1), self.ytdlp, "yt-dlp")
        return True

    def _fetch_deno(self):
        asset = deno_asset()
        expected = re.search(r"[0-9a-fA-F]{64}", _get(DENO + asset + ".sha256sum").read().decode())
        zpath = os.path.join(self.dir, asset)
        tmp = _download(DENO + asset, zpath, "Đang tải deno")
        _check(tmp, expected and expected.group(0), zpath, "deno")
        with zipfile.ZipFile(zpath) as z:
            name = next(n for n in z.namelist() if os.path.basename(n) in ("deno", "deno.exe"))
            with z.open(name) as src, open(self.deno + ".part", "wb") as dst:
                shutil.copyfileobj(src, dst)
        os.chmod(self.deno + ".part", os.stat(self.deno + ".part").st_mode | stat.S_IXUSR | stat.S_IXGRP | stat.S_IXOTH)
        os.replace(self.deno + ".part", self.deno)
        os.remove(zpath)

    def ensure(self, wait=True):
        """Có đủ công cụ thì trả về ngay; thiếu thì tải. Quá hạn thì cập nhật ở luồng nền."""
        have = os.path.exists(self.ytdlp) and os.path.exists(self.deno)
        due = not have or time.time() - (os.path.getmtime(self.stamp) if os.path.exists(self.stamp) else 0) > CHECK_EVERY
        if have:
            self._load()
            if due:
                threading.Thread(target=self._update, daemon=True).start()
            return
        if wait:
            self._update(raise_errors=True)

    def _update(self, raise_errors=False):
        with _lock:
            try:
                os.makedirs(self.dir, exist_ok=True)
                if os.environ.get("KARAOKE_OFFLINE_TOOLS"):  # bài thử: không ra mạng
                    return self._load()
                changed = self._fetch_ytdlp()
                if not os.path.exists(self.deno):
                    self._fetch_deno()
                with open(self.stamp, "w") as f:
                    f.write(time.strftime("%Y-%m-%d %H:%M"))
                self._load(reload=changed)
            except Exception as e:  # không có mạng: dùng tạm bản đang có
                state["error"] = str(e)
                if raise_errors:
                    raise ValueError(f"Trợ lý chưa tải được công cụ cần thiết ({e}). Hãy kiểm tra mạng rồi thử lại.") from e
            finally:
                state["doing"] = None

    def _load(self, reload=False):
        if self.ytdlp not in sys.path:
            sys.path.insert(0, self.ytdlp)
        os.environ["PATH"] = self.dir + os.pathsep + os.environ.get("PATH", "")
        if reload:  # bản mới tải về: lần dùng sau nạp lại
            for k in [k for k in sys.modules if k == "yt_dlp" or k.startswith(("yt_dlp.", "yt_dlp_ejs"))]:
                del sys.modules[k]
        state["ready"] = True

    def options(self):
        """Tham số chung cho yt-dlp: chỉ dùng deno của trợ lý để giải thử thách của YouTube."""
        return {"js_runtimes": {"deno": {"path": self.deno}}} if os.path.exists(self.deno) else {}
