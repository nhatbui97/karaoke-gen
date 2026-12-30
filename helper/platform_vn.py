"""Phần riêng của từng hệ điều hành: nơi để dữ liệu, hộp thoại hỏi ý kiến, đăng ký link karaoke-vn:// để trang web mở được trợ lý."""
import os
import shutil
import subprocess
import sys

SCHEME = "karaoke-vn"
NAME = "Trợ lý Karaoke"
FROZEN = getattr(sys, "frozen", False)


def data_dir():
    if os.environ.get("KARAOKE_HOME"):
        return os.environ["KARAOKE_HOME"]
    if sys.platform == "darwin":
        return os.path.expanduser("~/Library/Application Support/Tro ly Karaoke")
    if sys.platform == "win32":
        return os.path.join(os.environ.get("LOCALAPPDATA", os.path.expanduser("~")), "TroLyKaraoke")
    return os.path.join(os.environ.get("XDG_DATA_HOME", os.path.expanduser("~/.local/share")), "tro-ly-karaoke")


def ask(text):
    """Hộp thoại Có/Không. Không hiện được hộp thoại thì coi là Không."""
    if os.environ.get("KARAOKE_AUTO_ALLOW"):  # chỉ dùng trong bài thử
        return os.environ["KARAOKE_AUTO_ALLOW"] == "1"
    try:
        if sys.platform == "darwin":
            q = text.replace("\\", "\\\\").replace('"', '\\"')
            r = subprocess.run(["osascript", "-e", "tell me to activate", "-e",
                                f'display dialog "{q}" with title "{NAME}" buttons {{"Không", "Cho phép"}} default button "Cho phép" with icon note'],
                               capture_output=True, text=True, timeout=300)
            return "Cho phép" in r.stdout
        if sys.platform == "win32":
            import ctypes
            return ctypes.windll.user32.MessageBoxW(0, text, NAME, 0x4 | 0x20 | 0x10000 | 0x40000) == 6
        if shutil.which("zenity"):
            return subprocess.run(["zenity", "--question", "--title", NAME, "--text", text, "--ok-label", "Cho phép", "--cancel-label", "Không"], timeout=300).returncode == 0
    except (OSError, subprocess.SubprocessError):
        pass
    return False


def tell(text):
    """Thông báo một chiều."""
    if os.environ.get("KARAOKE_AUTO_ALLOW"):
        return print(text)
    try:
        if sys.platform == "darwin":
            q = text.replace("\\", "\\\\").replace('"', '\\"')
            subprocess.run(["osascript", "-e", "tell me to activate", "-e", f'display dialog "{q}" with title "{NAME}" buttons {{"OK"}} default button "OK" with icon note'], timeout=300, capture_output=True)
        elif sys.platform == "win32":
            import ctypes
            ctypes.windll.user32.MessageBoxW(0, text, NAME, 0x40 | 0x10000 | 0x40000)
        else:
            print(text)
    except (OSError, subprocess.SubprocessError):
        print(text)


def _mac_app():
    """Đường dẫn Tro ly Karaoke.app khi đang chạy từ bản đóng gói."""
    p = os.path.abspath(sys.executable)
    while p != "/" and not p.endswith(".app"):
        p = os.path.dirname(p)
    return p if p.endswith(".app") else None


def install():
    """Đăng ký karaoke-vn:// trỏ về trợ lý này. Trả về False nếu phải dừng (người dùng cần làm thêm một bước)."""
    if sys.platform == "darwin":
        app = _mac_app()
        if not app:
            return True  # chạy từ mã nguồn: không đăng ký
        if "/AppTranslocation/" in app:
            # macOS chạy app ở chỗ tạm khi app chưa được chuyển khỏi thư mục tải về: đăng ký ở đó sẽ mất
            tell("Hãy kéo Trợ lý Karaoke vào thư mục Applications (Ứng dụng), rồi mở lại từ đó một lần.")
            return False
        lsregister = "/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister"
        if os.path.exists(lsregister):
            subprocess.run([lsregister, "-f", app], capture_output=True)
        return True
    if sys.platform == "win32":
        if not FROZEN:
            return True
        import winreg
        home = os.path.join(os.environ["LOCALAPPDATA"], "Programs", "TroLyKaraoke")
        target = os.path.join(home, "Tro ly Karaoke.exe")
        if os.path.normcase(os.path.abspath(sys.executable)) != os.path.normcase(target):
            # lần đầu: chép mình vào chỗ cố định, để file tải về có xoá đi thì trang vẫn mở được
            os.makedirs(home, exist_ok=True)
            shutil.copy2(sys.executable, target)
        key = winreg.CreateKey(winreg.HKEY_CURRENT_USER, rf"Software\Classes\{SCHEME}")
        winreg.SetValueEx(key, None, 0, winreg.REG_SZ, f"URL:{NAME}")
        winreg.SetValueEx(key, "URL Protocol", 0, winreg.REG_SZ, "")
        cmd = winreg.CreateKey(key, r"shell\open\command")
        winreg.SetValueEx(cmd, None, 0, winreg.REG_SZ, f'"{target}" "%1"')
        if os.path.normcase(os.path.abspath(sys.executable)) != os.path.normcase(target):
            subprocess.Popen([target], close_fds=True, creationflags=0x00000008)  # chạy bản đã chép, bản này thoát
            return False
        return True
    # Linux (chạy thử): đăng ký qua tệp .desktop
    apps = os.path.expanduser("~/.local/share/applications")
    exe = f'"{sys.executable}"' if FROZEN else f'"{sys.executable}" "{os.path.abspath(sys.argv[0])}"'
    if shutil.which("xdg-mime"):
        os.makedirs(apps, exist_ok=True)
        with open(os.path.join(apps, "tro-ly-karaoke.desktop"), "w", encoding="utf-8") as f:
            f.write(f"[Desktop Entry]\nType=Application\nName={NAME}\nExec={exe} %u\nNoDisplay=true\nMimeType=x-scheme-handler/{SCHEME};\n")
        subprocess.run(["xdg-mime", "default", "tro-ly-karaoke.desktop", f"x-scheme-handler/{SCHEME}"], capture_output=True)
    return True
