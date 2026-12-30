"""Lấy nhạc, ảnh bìa và tên bài từ một link YouTube. Nhạc giữ nguyên như YouTube trả về, trình duyệt tự giải mã."""
import json
import os
import re
from urllib.parse import parse_qs, urlparse

MAX_MINUTES = 20
_HOSTS = {"youtube.com", "www.youtube.com", "m.youtube.com", "music.youtube.com", "youtu.be", "www.youtu.be"}


def video_id(link):
    """Mã video 11 ký tự, hoặc None nếu không phải link YouTube."""
    link = (link or "").strip()
    if link and "://" not in link:
        link = "https://" + link
    try:
        u = urlparse(link)
    except ValueError:
        return None
    if u.scheme not in ("http", "https") or (u.hostname or "").lower() not in _HOSTS:
        return None
    parts = [p for p in u.path.split("/") if p]
    if u.hostname.lower().endswith("youtu.be"):
        vid = parts[0] if parts else ""
    elif parts and parts[0] in ("shorts", "live", "embed", "v"):
        vid = parts[1] if len(parts) > 1 else ""
    else:
        vid = parse_qs(u.query).get("v", [""])[0]
    return vid if re.fullmatch(r"[\w-]{11}", vid) else None


_NOISE = re.compile(
    r"\b(?:official|music\s*video|lyrics?|video\s*lyrics?|m/?v|audio|visuali[sz]er|full\s*hd|hd|4k|live(?:\s+session)?|"
    r"video\s*nhạc|bản\s*chuẩn|ca\s*nhạc)\b", re.I)


def _norm(s):
    return re.sub(r"[\W_]+", "", (s or "").lower())


def guess_names(info):
    """Đoán (tên bài, ca sĩ). YouTube Music ghi sẵn; video thường thì tách từ tiêu đề."""
    artist = info.get("artist") or ", ".join(info.get("artists") or [])
    if info.get("track"):
        return info["track"].strip(), artist.strip()
    title = info.get("title") or ""
    title = re.sub(r"[\(\[【][^\)\]】]*[\)\]】]", lambda m: "" if _NOISE.search(m.group()) else m.group(), title)
    channel = re.sub(r"\s*(?:-\s*topic|official|vevo)\b.*$", "", info.get("channel") or info.get("uploader") or "", flags=re.I)
    parts = []
    for p in re.split(r"\s+[-–—]\s+|\s*[|｜]\s*|\s+//\s+", title):
        p = _NOISE.sub(" ", p) if _NOISE.search(p) else p
        p = re.sub(r"\s+", " ", p).strip(" -–—|.,:")
        if _norm(p):
            parts.append(p)
    if not parts:
        return (info.get("title") or "").strip(), artist
    who = _norm(artist or channel)
    for i, p in enumerate(parts):
        if len(parts) > 1 and who and (_norm(p) in who or who in _norm(p)):
            rest = parts[:i] + parts[i + 1:]
            return rest[0], p
    return parts[0], artist or (parts[1] if len(parts) > 1 else channel)


def _explain(msg):
    m = msg.lower()
    for keys, text in (
        (("private video",), "Video này để riêng tư nên không tải được."),
        (("confirm your age", "age-restricted"), "Video này giới hạn độ tuổi nên không tải được."),
        (("not a bot",), "YouTube đang tạm chặn tải từ mạng của bạn. Hãy thử lại sau ít phút, hoặc tự chọn file nhạc."),
        (("available in your country", "geo"), "Video này không xem được ở Việt Nam."),
        (("members-only", "join this channel"), "Video này chỉ dành cho hội viên của kênh."),
        (("video unavailable", "removed"), "Video không còn trên YouTube."),
        (("urlopen", "getaddrinfo", "timed out", "resolve", "connection"), "Không kết nối được tới YouTube. Hãy kiểm tra mạng."),
    ):
        if any(k in m for k in keys):
            return text
    return ("Không tải được từ YouTube. YouTube hay đổi cách hoạt động: hãy đóng cửa sổ trợ lý rồi mở lại để nó tự cập nhật. "
            "Nếu vẫn lỗi, hãy tự chọn file nhạc.\nLỗi gốc: " + re.sub(r"\x1b\[[\d;]*m", "", msg)[:300])


def _find(folder, stem):
    for f in sorted(os.listdir(folder)) if os.path.isdir(folder) else ():
        path = os.path.join(folder, f)
        if f.startswith(stem + ".") and not f.endswith((".part", ".ytdl", ".tmp")) and os.path.getsize(path) > 0:
            return path
    return None


def saved(vid, base):
    """Bài vừa tải mà trang chưa lấy đi (ví dụ trang bị tải lại giữa chừng)."""
    folder = os.path.join(base, vid)
    try:
        with open(os.path.join(folder, "info.json"), encoding="utf-8") as f:
            info = json.load(f)
        song = _find(folder, "nhac")
        if song:
            return {"title": info["title"], "artist": info["artist"], "song": song, "image": _find(folder, "bia"), "reused": True}
    except (OSError, ValueError, KeyError, TypeError):
        pass
    return None


def fetch(vid, base, progress, extra=None):
    import yt_dlp

    folder = os.path.join(base, vid)
    os.makedirs(folder, exist_ok=True)

    def hook(d):
        total = d.get("total_bytes") or d.get("total_bytes_estimate")
        if d.get("status") == "downloading" and total:
            progress(min(1.0, d.get("downloaded_bytes", 0) / total))

    opts = {
        "format": "bestaudio/best",  # luồng tiếng tốt nhất, lấy nguyên bản, không nén lại
        "outtmpl": {"default": os.path.join(folder, "nhac.%(ext)s"), "thumbnail": os.path.join(folder, "bia.%(ext)s")},
        "writethumbnail": True, "noplaylist": True, "quiet": True, "no_warnings": True, "noprogress": True,
        "overwrites": True, "cachedir": False, "progress_hooks": [hook], "retries": 5, "socket_timeout": 20,
        **(extra or {}),
    }
    try:
        with yt_dlp.YoutubeDL(opts) as ydl:
            info = ydl.extract_info(os.environ.get("KARAOKE_TEST_URL") or f"https://www.youtube.com/watch?v={vid}", download=False)
            if info.get("is_live") or info.get("live_status") in ("is_live", "is_upcoming"):
                raise ValueError("Đây là video đang phát trực tiếp, chưa tải được.")
            if (info.get("duration") or 0) > MAX_MINUTES * 60:
                raise ValueError(f"Video dài hơn {MAX_MINUTES} phút. Hãy chọn video chỉ có một bài hát.")
            info = ydl.process_ie_result(info, download=True)
    except yt_dlp.utils.YoutubeDLError as e:
        raise ValueError(_explain(str(e))) from e
    song = _find(folder, "nhac")
    if not song:
        raise ValueError("YouTube không trả về file nhạc. Hãy thử lại.")
    title, artist = guess_names(info)
    meta = os.path.join(folder, "info.json")
    with open(meta + ".tmp", "w", encoding="utf-8") as f:
        json.dump({"title": title, "artist": artist}, f, ensure_ascii=False)
    os.replace(meta + ".tmp", meta)  # ghi sau cùng: có file này nghĩa là đã tải trọn vẹn
    return {"title": title, "artist": artist, "song": song, "image": _find(folder, "bia"), "reused": False}
