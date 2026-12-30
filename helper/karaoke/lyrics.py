"""Đọc lời bài hát tiếng Việt: lời thường, LRC, hoặc LRC có thời gian từng chữ."""
import re
import unicodedata
from dataclasses import dataclass, field
from typing import List, Optional


@dataclass
class Word:
    text: str
    start: Optional[float] = None
    end: Optional[float] = None
    score: float = 1.0


@dataclass
class Line:
    words: List[Word] = field(default_factory=list)
    start: Optional[float] = None   # mốc có sẵn trong LRC
    limit: Optional[float] = None   # mốc cuối (chỉ dùng khi tự nhận lời)

    @property
    def text(self):
        return " ".join(w.text for w in self.words)

    @property
    def timed(self):
        return bool(self.words) and all(w.start is not None for w in self.words)


_T = r"(\d{1,3}):(\d{1,2}(?:[.:]\d{1,3})?)"
_LINE_TAG = re.compile(r"\s*\[" + _T + r"\]")
_WORD_TAG = re.compile(r"<" + _T + r">")
_META = re.compile(r"^\s*\[[a-zA-Z#]+\s*:.*\]\s*$")
_NAME = (r"(?:(?:guitar|piano|sax|drum|violin)\s+solo|verse|chorus|pre[- ]?chorus|post[- ]?chorus|bridge|intro|outro|hook|"
         r"refrain|coda|ending|instrumental|break(?:down)?|rap|drop|interlude|solo|tiền điệp khúc|tiền đk|điệp khúc|"
         r"đk|ver|lời|đoạn|phiên khúc|pk|nhạc dạo|dạo nhạc|dạo đầu|dạo giữa|dạo|gian tấu|kết)")
# tên đoạn đứng một mình: "Verse 1", "ĐK 2:", "Chorus (x2)", "Verse 2 - Nữ", "[Đoạn A]"
_SECTION = re.compile(r"^\W*" + _NAME + r"\s*(?:\d+|[A-D]|[IVX]+)?\s*\W*(?:(?:x\s*\d|\d\s*x|\d\s*lần|nam|nữ|song ca|cả hai)\W*)?$", re.I)
# ghi chú của trang hợp âm và trang lời; phải khớp trọn dòng để không xoá nhầm câu hát
_NOTE = re.compile(r"^\W*(?:" + "|".join((
    # đổi tông
    r"(?:(?:lên|xuống|tăng|hạ|giảm|nâng|chuyển|đổi|up|down)\s+)(?:(?:thêm\s+)?(?:nửa|nữa|một|hai|rưỡi|\d+(?:[.,/]\d+)?|½)\s+)?"
    r"(?:tones?|tông|cung|semitones?|key)(?:\s+\S{1,5})?",
    r"[+-]\s*(?:\d+(?:[.,/]\d+)?|½)\s*(?:tones?|tông|cung)",
    r"(?:tones?|tông|key|capo|giọng)(?:\s+(?:nam|nữ|gốc|chuẩn))?\s*:?\s*(?:ngăn\s*)?(?:\d+|[A-G][#b]?m?)",
    r"(?:tones?|tông)\s+[A-G][#b]?m?\b.*", r"điệu\s+(?:ballad|slow|bolero|boston|valse|disco|rumba|bossa|blues|pop|rock|rap|fox|chachacha|tango|surf)\b.*",
    r"(?:điệu|nhịp|tempo|bpm|thể loại|ca sĩ|sáng tác|nhạc sĩ|tác giả|trình bày|thể hiện|nhạc và lời|lời|nhạc|album)\s*:.*",
    # nhắc hát lại
    r"(?:lặp|lập|quay|hát|trở)\s+lại(?:\s+(?:từ\s+)?(?:" + _NAME + r"|từ đầu|cả bài)\s*\d*)?(?:\W*(?:x\s*\d|\d\s*lần))?",
    r"repeat(?:\s+\w+)?(?:\s+\d)?", r"x\s*\d|\d\s*(?:x|lần)",
    # chỉ dẫn trong ngoặc hoặc đứng riêng
    r"\(\s*(?:nhạc|hết|nói|rap|vỗ tay|im lặng|nam|nữ|song ca|cả hai|all)\s*\)", r"(?:nam|nữ|song ca|cả hai|tất cả|all)\s*:", r"hết bài|the end",
    # chữ trên giao diện trang
    r"danh sách hợp âm.*", r"(?:các\s+)?phiên bản(?:\s+khác)?\s*(?:\(\d*\)|:.*)?", r"(?:xem|ẩn|hiện|tắt|bật)\s+(?:tất cả\s+)?hợp âm.*",
    r".*\((?:click|bấm|nhấn)\b[^)]*\)", r"hợp âm(?:\s+(?:chuẩn|cơ bản|nâng cao|liên quan|mới|dễ))?",
    r"(?:bài hát|bài)\s+(?:liên quan|cùng (?:ca sĩ|tác giả|thể loại|điệu).*|tương tự)", r"bài hát khác", r"bình luận(?:\s*\(\d*\))?", r"xem thêm.*", r"chia sẻ(?:\s+(?:bài hát|bài này|lên|qua)\b.*)?", r"guitar tabs?.*", r"playlist.*",
    r"(?:lời bài hát|lyrics?)(?:\s*:.*)?", r"(?:in|sửa|lưu|thêm|báo lỗi)\s+(?:bài hát|hợp âm|lời|vào .*)",
)) + r")\W*$", re.I)
_CHORD = r"[A-G][#b♯♭]?(?:m|maj|min|dim|aug|sus|add|M)?\d{0,2}(?:(?:sus|add|maj|b|#)\d{1,2})?(?:/[A-G][#b♯♭]?)?"
_IN_CHORD = re.compile(r"\[\s*" + _CHORD + r"\s*\]|\(\s*(?!Em\s*\))" + _CHORD + r"\s*\)")
_CHORD_LINE = re.compile(r"^[\s|\-–.,/:]*" + _CHORD + r"(?:[\s|\-–.,/:]+" + _CHORD + r")*[\s|\-–.,/:]*$")


def is_note(line):
    """Dòng này là tên đoạn, hợp âm hay ghi chú, không phải câu hát."""
    line = line.strip()
    if _SECTION.match(line) or _NOTE.match(line):
        return True
    # dòng chỉ toàn hợp âm: "Am F C G". Riêng "Em" hay "A" đứng một mình thì có thể là lời.
    return bool(_CHORD_LINE.match(line)) and line.strip(" |-–.,/:") not in ("Em", "A")


def strip_chords(line):
    """Bỏ hợp âm chèn giữa lời: "[Am]Sáng nay [F]gió về"."""
    return re.sub(r"\s+", " ", _IN_CHORD.sub("", line)).strip() if _IN_CHORD.search(line) else line


_SECTION_PREFIX = re.compile(r"^\s*(?:đk|điệp khúc|ver|verse|chorus|hook|lời|nam|nữ|song ca|cả hai|all)\s*\d*\s*:\s*", re.I)
_REPEAT = re.compile(r"\s*[\(\[]?\s*(?:x\s*(\d)|(\d)\s*(?:x|lần))\s*[\)\]]?\s*$", re.I)


def _sec(m, s):
    return int(m) * 60 + float(s.replace(":", "."))


def parse(text) -> List[Line]:
    text = unicodedata.normalize("NFC", text or "").replace("\ufeff", "").replace("\u200b", "")
    out = []
    for raw in text.splitlines():
        if not raw.strip() or _META.match(raw):
            continue
        starts = []
        while True:
            m = _LINE_TAG.match(raw)
            if not m:
                break
            starts.append(_sec(*m.groups()))
            raw = raw[m.end():]
        if _WORD_TAG.search(raw):
            line = _parse_word_tags(raw)
            if line.words:
                line.start = starts[0] if starts else line.words[0].start
                out.append(line)
            continue
        raw = strip_chords(raw.strip())
        if is_note(raw) or re.fullmatch(r"\[[^\]]*\]", raw):
            continue
        raw = _SECTION_PREFIX.sub("", raw)
        times = 1
        m = _REPEAT.search(raw)
        if m and not starts and m.start() > 0:
            times = max(1, int(m.group(1) or m.group(2)))
            raw = raw[:m.start()]
        toks = _tokens(raw)
        if not toks:
            continue
        for s in (starts or [None] * times):
            out.append(Line([Word(t) for t in toks], s))
    if out and all(l.start is not None for l in out):
        out.sort(key=lambda l: l.start)
    return out


def _parse_word_tags(raw):
    line, tags = Line(), list(_WORD_TAG.finditer(raw))
    for i, m in enumerate(tags):
        t = _sec(*m.groups())
        chunk = raw[m.end():tags[i + 1].start() if i + 1 < len(tags) else len(raw)].strip()
        if line.words and line.words[-1].end is None:
            line.words[-1].end = t
        if chunk:
            line.words.append(Word(chunk, t))
    if line.words and line.words[-1].end is None:
        line.words[-1].end = line.words[-1].start + 0.6
    return line


def _tokens(raw):
    """Tách theo khoảng trắng; dấu câu đứng riêng thì dính vào chữ trước."""
    res = []
    for t in raw.split():
        if spoken(t) or not res:
            res.append(t)
        else:
            res[-1] += " " + t
    return res if any(spoken(t) for t in res) else []


# ---------------------------------------------------------------- cách đọc

_D = "không một hai ba bốn năm sáu bảy tám chín".split()


def _read3(n, full):
    h, t, u = n // 100, n // 10 % 10, n % 10
    r = []
    if h or full:
        r += [_D[h], "trăm"]
    if t == 0:
        if u:
            r += (["linh"] if r else []) + [_D[u]]
    else:
        r += ["mười"] if t == 1 else [_D[t], "mươi"]
        if u == 1 and t > 1:
            r.append("mốt")
        elif u == 5:
            r.append("lăm")
        elif u:
            r.append(_D[u])
    return r


def read_number(s):
    n = int(s)
    if len(s) > 9 or (len(s) > 1 and s[0] == "0"):
        return " ".join(_D[int(c)] for c in s)
    if n == 0:
        return _D[0]
    r, started = [], False
    for div, unit in ((10 ** 6, "triệu"), (1000, "nghìn"), (1, "")):
        p = n // div % 1000
        if p:
            r += _read3(p, started) + ([unit] if unit else [])
        started = started or p > 0
    return " ".join(r)


_WORDS = {"&": " và ", "%": " phần trăm ", "+": " cộng "}


def spoken(word):
    """Dạng đọc của một chữ: chữ thường, số đọc thành lời, bỏ dấu câu."""
    s = unicodedata.normalize("NFC", word).lower()
    for a, b in _WORDS.items():
        s = s.replace(a, b)
    s = re.sub(r"(?<=\d)[.,](?=\d{3}\b)", "", s)
    s = re.sub(r"\d+", lambda m: " " + read_number(m.group()) + " ", s)
    s = re.sub(r"['’`]", "", s)
    return " ".join(re.sub(r"[^\w]|_", " ", s).split())


# ---------------------------------------------------------------- xuất LRC

def _fmt(t):
    c = int(round(max(t, 0) * 100))
    return f"{c // 6000:02d}:{c // 100 % 60:02d}.{c % 100:02d}"


def to_lrc(lines):
    """LRC có thời gian từng chữ. Sửa số rồi dán lại vào ô lời là dùng được ngay."""
    out = []
    for l in lines:
        s = f"[{_fmt(l.words[0].start)}]"
        for i, w in enumerate(l.words):
            s += f"<{_fmt(w.start)}>{w.text} "
            nxt = l.words[i + 1].start if i + 1 < len(l.words) else None
            if nxt is None or nxt - w.end > 0.05:
                s += f"<{_fmt(w.end)}> "
        out.append(s.rstrip())
    return "\n".join(out)
