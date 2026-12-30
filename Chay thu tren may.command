#!/bin/bash
# Bấm đúp để mở trang ngay trên máy này, không cần Vercel. Đóng cửa sổ để tắt.
cd "$(dirname "$0")" || exit 1
PY="$HOME/.karaoke-vn/venv/bin/python"
[ -x "$PY" ] || PY="$(command -v python3)"
[ -n "$PY" ] || { echo "Máy chưa có Python 3."; read -r -p "Nhấn Enter để đóng."; exit 1; }
# chỗ lưu mặc định; trang web không được phép tự tạo thư mục này
[ -d "$HOME/Downloads" ] && mkdir -p "$HOME/Downloads/Karaoke" 2>/dev/null
"$PY" scripts/serve.py --open || read -r -p "Trang không chạy được. Chụp cửa sổ này gửi lại để được hỗ trợ. Nhấn Enter để đóng."
