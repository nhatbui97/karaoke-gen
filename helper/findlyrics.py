"""Tự tìm lời bài hát: mô tả, phụ đề, bình luận của video; video khác cùng bài; các trang lời."""
import html
import json
import os
import re
import threading
import unicodedata
from concurrent.futures import ThreadPoolExecutor, as_completed
from dataclasses import dataclass
from functools import lru_cache
from html.parser import HTMLParser
from urllib.parse import quote, urljoin, urlparse
from urllib.robotparser import RobotFileParser

from karaoke import lyrics

AGENT = "KaraokeTiengViet/1.0 (personal karaoke tool)"
TIMEOUT = 12


@dataclass
class Found:
    source: str
    text: str
    weight: float = 1.0   # độ tin của nguồn, chỉ dùng khi chưa có giọng hát để đối chiếu
    url: str = ""

    @property
    def lines(self):
        return [l for l in self.text.splitlines() if l.strip()]


# ---------------------------------------------------------------- lọc phần lời ra khỏi một đoạn văn bản

_CHORD = re.compile(r"\[\s*[A-G][#b♯♭]?[a-zA-Z0-9#b♯♭+°/()]{0,8}\s*\]")
# qua những dòng này là hết phần lời, sau đó chỉ còn chữ của trang web
_END = re.compile(r"^\W*(?:danh sách hợp âm|(?:các\s+)?phiên bản khác|bình luận\s*(?:\(|$)|bài (?:hát )?(?:liên quan|cùng|tương tự))", re.I)
_STAMP = re.compile(r"^\W*(?:\[?\(?\d{1,2}:\d{2}(?:[:.]\d{1,3})?\)?\]?\s*[-–:|]*\s*)+")
_LINK = re.compile(r"https?://|www\.|\.(?:com|vn|net|fm|ly|gl|be)\b|@|#\w|©|℗|\d{6,}", re.I)
_CREDIT = re.compile(
    r"đăng ký|subscribe|theo dõi|follow|facebook|tiktok|instagram|spotify|apple music|zing|copyright|bản quyền|"
    r"all rights|liên hệ|contact|booking|email|hotline|producer|produced|executive|director|đạo diễn|quay phim|"
    r"hoà âm|hòa âm|phối khí|sáng tác|nhạc sĩ|tác giả|trình bày|thể hiện|composer|composed|lyricist|arrang|mixing|"
    r"mastering|mix\s*&|stylist|make ?up|nhà tài trợ|sponsor|click|nghe nhạc|tải về|download|đăng nhập|bình luận|"
    r"lượt xem|chia sẻ|hợp âm|capo|điệu|playlist|album|official|karaoke|trả lời|xem thêm", re.I)


def _clean(line):
    line = html.unescape(unicodedata.normalize("NFC", line)).replace("\u200b", "").replace("\ufeff", "")
    line = _CHORD.sub("", line)
    line = _STAMP.sub("", line)
    line = re.sub(r"[♪♫♬♩🎵🎶*•►▶➤→~]+", " ", line)
    return re.sub(r"\s+", " ", line).strip(" -–—|\"“”")


def _is_lyric(line):
    words = line.split()
    if not 1 <= len(words) <= 16 or line.endswith(":") or _LINK.search(line):
        return False
    if _CREDIT.search(line) and (":" in line or len(words) <= 5 or line.count("|")):
        return False
    body = re.sub(r"[\s,.!?'’…()\-–]", "", line)
    return bool(body) and sum(c.isalpha() for c in body) / len(body) > 0.85


def _split_paragraph(text):
    """Lời viết liền một mạch (hay gặp ở bình luận): xuống dòng ở dấu câu hoặc trước chữ viết hoa."""
    out = []
    for part in re.split(r"[\n/|;.,]+", text):
        cur = []
        for w in part.split():
            if len(cur) >= 4 and w[:1].isupper() and cur[-1][:1].islower():
                out.append(" ".join(cur))
                cur = []
            cur.append(w)
        if cur:
            out.append(" ".join(cur))
    return "\n".join(out)


def tidy(text):
    """Bỏ tên đoạn và ghi chú; chỉ để dòng trống ở chỗ sang đoạn mới."""
    rows = [lyrics.strip_chords(l.strip()) for l in text.splitlines()]
    sung = [l for l in rows if l and not lyrics.is_note(l)]
    gaps = sum(1 for a, b in zip(rows, rows[1:]) if a and not b and not lyrics.is_note(a))
    double = gaps > 0.6 * len(sung)  # trang để trống sau mọi câu: dòng trống không có ý nghĩa
    out, new = [], False
    for l in rows:
        if not l:
            new = new or not double
        elif lyrics.is_note(l):
            new = True
        else:
            if new and out:
                out.append("")
            out.append(lyrics._SECTION_PREFIX.sub("", l))
            new = False
    return "\n".join(out)


def blocks(text, min_lines=8):
    """Những đoạn trông giống lời bài hát, dài nhất trước."""
    res, cur, miss = [], [], 0

    def close():
        body = [l for l in cur if l and not lyrics.is_note(l)]
        n = sum(len(l.split()) for l in body)
        if len(body) >= min_lines and n >= 40 and 2.5 <= n / len(body) <= 13 and len(set(body)) > len(body) * 0.3:
            res.append(tidy("\n".join(cur)))

    for raw in (text or "").splitlines():
        line = _clean(raw)
        if cur and _END.match(line):
            close()
            cur, miss = [], 0
        elif not line:
            if cur and cur[-1]:
                cur.append("")
        elif lyrics.is_note(line) or lyrics._SECTION_PREFIX.match(line) or _is_lyric(line):
            cur.append(line)
            miss = 0
        else:
            miss += 1
            if miss >= 2 and cur:
                close()
                cur, miss = [], 0
    close()
    if not res and any(len(l.split()) > 25 for l in (text or "").splitlines()):
        flat = _split_paragraph(text)
        if flat != text:
            return blocks(flat, min_lines)
    return sorted(res, key=len, reverse=True)


# ---------------------------------------------------------------- YouTube

EXTRA = {}  # tham số thêm cho yt-dlp, trợ lý đặt khi khởi động


def _options(comments):
    return {**EXTRA, "quiet": True, "no_warnings": True, "noprogress": True, "skip_download": True, "noplaylist": True,
            "cachedir": False, "socket_timeout": TIMEOUT, "getcomments": comments, "ignore_no_formats_error": True,
            "extractor_args": {"youtube": {"max_comments": ["120", "120", "0", "0"], "comment_sort": ["top"]}}}


def _caption_text(ydl, tracks):
    for fmt in ("json3", "vtt"):
        t = next((t for t in tracks if t.get("ext") == fmt), None)
        if not t:
            continue
        raw = ydl.urlopen(t["url"]).read().decode("utf-8", "replace")
        if fmt == "json3":
            rows = ["".join(s.get("utf8", "") for s in e.get("segs") or []) for e in json.loads(raw).get("events", [])]
        else:
            rows = [re.sub(r"<[^>]+>", "", l) for l in raw.splitlines()
                    if l.strip() and "-->" not in l and not re.match(r"WEBVTT|Kind:|Language:|\d+$|NOTE", l)]
        out = []
        for r in rows:
            for l in r.splitlines():
                l = re.sub(r"[\[(][^\])]*[\])]", "", l).strip()  # [Âm nhạc], [Vỗ tay]
                l = _clean(l)
                if l and (not out or out[-1] != l):
                    out.append(l)
        return "\n".join(out)
    return ""


def from_video(vid, comments=True, label="video này"):
    import yt_dlp

    out = []
    with yt_dlp.YoutubeDL(_options(comments)) as ydl:
        info = ydl.extract_info(f"https://www.youtube.com/watch?v={vid}", download=False)
        url = f"https://youtu.be/{vid}"
        for b in blocks(info.get("description"))[:1]:
            out.append(Found(f"mô tả của {label}", b, 1.3, url))
        for k, tracks in (info.get("subtitles") or {}).items():
            if k.split("-")[0] == "vi":
                text = _caption_text(ydl, tracks)
                if len(text.split()) >= 40:
                    out.append(Found(f"phụ đề của {label}", text, 1.4, url))
                break
        auto = info.get("automatic_captions") or {}
        for k in ("vi-orig", "vi"):
            tracks = [t for t in auto.get(k, []) if "tlang=" not in t.get("url", "")]  # bỏ bản dịch máy
            if tracks:
                text = _caption_text(ydl, tracks)
                if len(text.split()) >= 40:
                    out.append(Found(f"phụ đề tự động của {label}", text, 0.5, url))
                break
        got = []
        for c in info.get("comments") or []:
            if c.get("parent") in (None, "root"):
                got += [(c.get("like_count") or 0, b) for b in blocks(c.get("text"))[:1]]
        got.sort(key=lambda x: -x[0])
        out += [Found(f"bình luận ở {label}", b, 1.0, url) for _, b in got[:4]]
    return out


def other_videos(title, artist, skip=None, n=4):
    """Video khác cùng bài (bản lyric video thường ghi đủ lời ở mô tả)."""
    import yt_dlp

    opts = {**_options(False), "extract_flat": True}
    with yt_dlp.YoutubeDL(opts) as ydl:
        res = ydl.extract_info(f"ytsearch12:{title} {artist} lyrics", download=False)
    key, out = plain(title), []
    for e in res.get("entries") or []:
        if e.get("id") and e["id"] != skip and key and key in plain(e.get("title")) and (e.get("duration") or 0) < 1200:
            out.append((e["id"], e.get("title") or ""))
    return out[:n]


# ---------------------------------------------------------------- các trang lời

def plain(s):
    """Chữ thường không dấu, chỉ còn chữ và số."""
    s = unicodedata.normalize("NFD", (s or "").lower().replace("đ", "d"))
    return re.sub(r"[^a-z0-9]", "", s)


class _Page(HTMLParser):
    BLOCK = {"p", "div", "br", "li", "tr", "h1", "h2", "h3", "h4", "h5", "section", "article", "pre", "td", "ul", "table"}
    DROP = {"script", "style", "nav", "header", "footer", "select", "button", "noscript", "form", "svg", "title"}

    def __init__(self, base):
        super().__init__(convert_charrefs=True)
        self.base, self.out, self.links = base, [], []
        self.drop = self.pre = 0
        self.href = None

    def handle_starttag(self, tag, attrs):
        if tag in self.DROP:
            self.drop += 1
        if tag == "pre":
            self.pre += 1
        if tag in self.BLOCK:
            self.out.append("\n")
        if tag == "a":
            self.href = [urljoin(self.base, dict(attrs).get("href") or ""), ""]

    def handle_endtag(self, tag):
        if tag in self.DROP and self.drop:
            self.drop -= 1
        if tag == "pre" and self.pre:
            self.pre -= 1
        if tag in self.BLOCK and tag != "br":
            self.out.append("\n")
        if tag == "a" and self.href:
            self.links.append(tuple(self.href))
            self.href = None

    def handle_data(self, data):
        if self.href:
            self.href[1] += data  # chữ nằm trong link là menu, không phải lời
        elif not self.drop:
            self.out.append(data if self.pre else re.sub(r"\s+", " ", data))

    @property
    def text(self):
        return "".join(self.out)


@lru_cache(maxsize=32)
def _robots(origin):
    import requests

    rp = RobotFileParser()
    try:
        r = requests.get(origin + "/robots.txt", headers={"User-Agent": AGENT}, timeout=TIMEOUT)
        rp.parse(r.text.splitlines() if r.ok else [])
    except requests.RequestException:
        rp.disallow_all = True
    return rp


def open_page(url):
    """Đọc một trang web; trang nào không cho đọc tự động (robots.txt) thì bỏ qua."""
    import requests

    u = urlparse(url)
    if not _robots(f"{u.scheme}://{u.netloc}").can_fetch(AGENT, url):
        raise PermissionError(url)
    r = requests.get(url, headers={"User-Agent": AGENT, "Accept-Language": "vi"}, timeout=TIMEOUT)
    r.raise_for_status()
    if "charset" not in r.headers.get("content-type", ""):
        r.encoding = "utf-8"
    page = _Page(r.url)
    page.feed(r.text[:3_000_000])
    page.close()
    return page


SITES = [
    ("Hợp Âm Chuẩn", "https://hopamchuan.com/search?q={}", re.compile(r"^https?://hopamchuan\.com/song/\d+/([^/?]+)")),
    ("TKaraoke", "https://lyric.tkaraoke.com/s.tim?q={}&t=1", re.compile(r"^https?://lyric\.tkaraoke\.com/\d+/([^/?]+)\.html")),
]


def from_site(name, search, pattern, title, artist):
    key, who, picks = plain(title), plain(artist), {}
    for href, text in open_page(search.format(quote(title))).links:
        m = pattern.match(href)
        if m and key and (key == plain(m.group(1)) or key in plain(text)):
            href = href.split("?")[0]
            exact = unicodedata.normalize("NFC", title).lower() in unicodedata.normalize("NFC", text).lower()
            picks[href] = max(picks.get(href, 0), 2 * exact + (key == plain(m.group(1))))
    out = []
    for href, _ in sorted(picks.items(), key=lambda x: -x[1])[:4]:
        try:
            page = open_page(href)
        except Exception:
            continue
        mine = bool(who) and who in plain(page.text[:6000])
        for b in blocks(page.text)[:1]:
            out.append(Found(name, b, 1.6 if mine else 1.0, href))
    return out


def from_lrclib(title, artist):
    import requests

    seen, out = set(), []
    for params in ({"track_name": title, "artist_name": artist}, {"track_name": title}):
        if "artist_name" in params and not artist:
            continue
        r = requests.get("https://lrclib.net/api/search", params=params, headers={"User-Agent": AGENT}, timeout=TIMEOUT)
        for d in r.json() if r.ok else []:
            text = d.get("plainLyrics") or re.sub(r"^\[[^\]]*\]\s*", "", d.get("syncedLyrics") or "", flags=re.M)
            if d.get("id") in seen or len(text.split()) < 30 or plain(title) not in plain(d.get("trackName")):
                continue
            seen.add(d.get("id"))
            mine = bool(artist) and plain(artist) in plain(d.get("artistName"))
            out.append(Found("LRCLIB", text, 1.6 if mine else 1.0, "https://lrclib.net"))
    return out[:5]


# ---------------------------------------------------------------- gộp

def _grams(text):
    w = [x for l in lyrics.parse(text) for x in " ".join(lyrics.spoken(t.text) for t in l.words).split()]
    return {tuple(w[i:i + 3]) for i in range(len(w) - 2)}


def likeness(a, b):
    ga, gb = _grams(a), _grams(b)
    return len(ga & gb) / max(1, min(len(ga), len(gb)))


_memo, _guard = {}, threading.Lock()


def search(vid, title, artist, progress=None):
    """Trả về (các bản lời, những nguồn bị lỗi). Các bản gần như giống nhau thì gộp lại."""
    title, artist = (title or "").strip(), (artist or "").strip()
    key = (vid, plain(title), plain(artist))
    with _guard:
        if key in _memo:
            return _memo[key]
    found, failed, done, total = [], [], 0, 0
    with ThreadPoolExecutor(6) as pool:
        jobs = {}
        if vid:
            jobs[pool.submit(from_video, vid)] = "video YouTube này"
        if title:
            jobs[pool.submit(from_lrclib, title, artist)] = "LRCLIB"
            for name, url, pat in SITES:
                jobs[pool.submit(from_site, name, url, pat, title, artist)] = name
            jobs[pool.submit(other_videos, title, artist, vid)] = "tìm video cùng bài"
        waiting = set(jobs)
        while waiting:
            for j in as_completed(waiting):
                waiting.discard(j)
                done += 1
                try:
                    res = j.result()
                    if jobs[j] == "tìm video cùng bài":
                        for k, (v, name) in enumerate(res):
                            n = pool.submit(from_video, v, k < 2, f"video “{name[:40]}”")
                            jobs[n] = "video cùng bài"
                            waiting.add(n)
                    else:
                        found += res
                except Exception as e:
                    failed.append(jobs[j])
                    print(f"[Tìm lời] {jobs[j]}: {type(e).__name__}: {str(e)[:160]}")
                if progress:
                    progress(done / len(jobs))
                break
    for f in found:
        f.text = tidy(f.text)
    uniq = []
    for f in sorted(found, key=lambda f: (-f.weight, -len(f.text))):
        if all(likeness(f.text, u.text) < 0.97 or len(f.lines) > 1.15 * len(u.lines) for u in uniq):
            uniq.append(f)
    res = (by_agreement(uniq), sorted(set(failed)))
    if uniq:
        with _guard:
            _memo[key] = res
    return res


def by_agreement(found):
    """Chưa có giọng hát để đối chiếu: ưu tiên bản được nhiều nguồn khác xác nhận."""
    def score(f):
        agree = sum(likeness(f.text, o.text) > 0.5 for o in found if o is not f)
        return f.weight + 0.7 * min(agree, 3) + 0.4 * min(len(f.lines), 40) / 40
    return sorted(found, key=score, reverse=True)
