# Đóng gói Trợ lý Karaoke bằng PyInstaller:  pyinstaller helper/tro-ly-karaoke.spec
# yt-dlp không nằm trong gói: trợ lý tự tải bản mới nhất khi chạy. Nó chỉ có mặt lúc đóng gói
# để PyInstaller biết cần kèm những phần nào của Python mà yt-dlp dùng.
import sys
from PyInstaller.utils.hooks import collect_submodules

a = Analysis(
    ["server.py"],
    pathex=["."],
    hiddenimports=collect_submodules("yt_dlp") + ["sqlite3", "xml.etree.ElementTree", "http.cookiejar", "ctypes", "hmac", "secrets", "uuid", "zipimport", "pyexpat", "unicodedata", "decimal", "fractions", "lzma", "bz2", "zlib", "asyncio", "ssl", "certifi"],
    excludes=["tkinter", "test", "unittest", "pydoc_data"],
)
a.pure = [m for m in a.pure if not m[0].startswith(("yt_dlp", "yt_dlp_ejs"))]
pyz = PYZ(a.pure)
mac = sys.platform == "darwin"
exe = EXE(pyz, a.scripts, [] if mac else a.binaries, [] if mac else a.datas, exclude_binaries=mac,
          name="Tro ly Karaoke", console=False, upx=False, icon=None, argv_emulation=False)
if mac:
    coll = COLLECT(exe, a.binaries, a.datas, name="Tro ly Karaoke", upx=False)
    app = BUNDLE(coll, name="Tro ly Karaoke.app", bundle_identifier="vn.karaoke.tro-ly",
                 info_plist={
                     "CFBundleDisplayName": "Trợ lý Karaoke",
                     "LSUIElement": True,  # chạy ngầm, không hiện ở Dock
                     "CFBundleURLTypes": [{"CFBundleURLName": "vn.karaoke.tro-ly", "CFBundleURLSchemes": ["karaoke-vn"]}],
                 })
