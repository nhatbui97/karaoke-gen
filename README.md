# Karaoke tiếng Việt, bản web

Đưa vào một bài hát, nhận về video karaoke có chữ chạy đúng nhịp trên một ảnh cố định, kèm beat WAV 24-bit và file lời LRC.

Mọi việc nặng (tách beat, căn chữ, xuất video) chạy bằng GPU của người mở trang. Vercel chỉ gửi file tĩnh, dự án không có hàm server nào.

## Đưa lên Vercel

Repo: <https://github.com/nhatbui97/karaoke-gen>

1. Vào [vercel.com/new](https://vercel.com/new), chọn **Import** repo `karaoke-gen`.
2. Để nguyên mọi ô (Framework Preset: Other). `vercel.json` đã ghi sẵn cách dựng: chạy `node scripts/repo.mjs` rồi phục vụ thư mục `public`.
3. Bấm **Deploy**. Từ đó mỗi lần push lên `main` là trang tự cập nhật.

Nút tải Trợ lý Karaoke trỏ tới mục Releases của repo, do GitHub Actions tự tạo sau mỗi lần đổi thư mục `helper` (xem mục Actions).

Chạy ngay trên máy, không cần Vercel: bấm đúp `Chay thu tren may.command`, hoặc `npm run dev` rồi mở <http://localhost:8420>.

## Máy người dùng cần gì

- Chrome hoặc Edge bản mới trên máy tính, có GPU và nên có từ 16 GB RAM. Trang tự báo nếu trình duyệt không dùng được WebGPU.
- Khoảng 4 GB trống. Lần đầu trang tải 1,7 GB model từ Hugging Face rồi giữ lại.

## Tính năng

| Việc | Cách làm |
|---|---|
| Tách beat | Beat là bản gốc trừ giọng hát, giữ tần số lấy mẫu của file gốc |
| Căn chữ | Dán lời thường, LRC, hoặc LRC có giờ từng chữ |
| Lời ghi thiếu điệp khúc | Tự nhận ra đoạn hát lặp lại và điền câu tương ứng |
| Ô lời trống | Tìm ở LRCLIB, chấm từng bản theo tiếng hát, chọn bản khớp nhất. Không có bản nào khớp thì tự nghe ra lời nháp |
| Quảng cáo đầu, cuối | Tự cắt khoảng lặng, lời đọc không có nhạc, đoạn giống hệt bài khác đã làm. Có thể đặt tay trên sóng âm |
| Làm lại | Mở lại bài đã làm kèm lời và kiểu chữ cũ; đổi lời hay màu không phải tách lại |
| Kiểu chữ | Sáu bộ màu, năm phông hoặc phông của bạn, so le hoặc giữa màn hình, xem trước ngay trên màn hình |
| Xuất | MP4 (AAC 320 kbps) hoặc MOV (tiếng 24-bit không nén), tới 4K, ngang hoặc dọc |
| Link YouTube, tìm lời ở YouTube và trang hợp âm | Trợ lý Karaoke, cài một lần, trang tự mở khi cần |

## Nơi lưu trên máy người dùng

Lần đầu vào, trang hỏi lưu ở đâu. Mặc định là thư mục `Karaoke` trong Tải xuống (`C:\Users\<tên>\Downloads\Karaoke` trên Windows, `~/Downloads/Karaoke` trên Mac), hoặc người dùng chọn chỗ khác. Mọi thứ nằm gọn trong đó:

```
Karaoke/
  Bài hát/<tên bài>/   Bản gốc, Ảnh nền, video, beat WAV, lời LRC, Báo cáo.txt, cai dat.json
  Model/               hai model, 1,7 GB
  Dữ liệu tạm/         kết quả tách của 10 bài gần nhất, xoá được
  karaoke.json         để trang nhận ra thư mục của mình
```

- Trang web không được phép tự tạo thư mục, và Chrome không cho chọn chính thư mục Tải xuống. Vì vậy hộp chọn mở sẵn ở Tải xuống, người dùng bấm Thư mục mới một lần. `Chay thu tren may.command` tạo sẵn thư mục này.
- Thư mục đã có thứ khác thì trang tạo thư mục con `Karaoke` trong đó. Video làm lại được thêm số, không đè bản cũ.
- Mở trang ở địa chỉ khác (máy này, Vercel) hoặc bằng Edge rồi chọn lại thư mục đó là dùng lại được model và các bài đã làm. Chép cả thư mục sang máy khác cũng được.
- Mở lại trình duyệt, người dùng có thể phải bấm cho phép lại. Đây là quy định của trình duyệt.
- Trình duyệt không hỗ trợ (Safari, Firefox) hoặc người dùng không chọn: model và bài đã tách nằm trong bộ nhớ của trình duyệt, video làm xong tự tải về Tải xuống.

## Trợ lý Karaoke: tải nhạc YouTube

Trình duyệt không cho trang web đọc nhạc từ YouTube, còn máy chủ của Vercel thì hay bị YouTube chặn. Vì vậy việc này do một chương trình nhỏ trên máy người dùng làm.

- **Người dùng cài một lần:** lần đầu dán link, trang hiện nút tải bản Mac hoặc Windows kèm ba bước. Trang tự nhận khi cài xong.
- **Sau đó trang tự mở trợ lý:** trợ lý đăng ký link `karaoke-vn://` với máy. Dán link YouTube là trang mở nó; lần đầu trình duyệt hỏi, chọn luôn cho phép. Không chạy khi bật máy, và tự tắt khoảng 3 phút sau khi đóng trang.
- **Nhạc vào thẳng thư mục Karaoke:** trợ lý chỉ giữ bản tạm cho tới khi trang cất xong. Link đã tải rồi thì mở từ Sổ bài hát, không tải lại.
- **Tự cập nhật:** trợ lý tải yt-dlp và deno bản chính thức từ GitHub, kiểm tra mã SHA-256, và xem bản mới mỗi ngày.
- **An toàn:** chỉ nghe ở `127.0.0.1`. Trang lạ muốn dùng phải được người dùng bấm Cho phép trong hộp thoại.

**Đóng gói:** mỗi lần đẩy thay đổi trong `helper/` lên nhánh `main`, GitHub Actions (`.github/workflows/tro-ly.yml`) tự build bản Mac chip Apple, Mac Intel và Windows, rồi đăng vào Releases. Nút tải trên trang tự trỏ tới bản mới nhất của chính repo này. Lần đầu đẩy lên, hãy chờ mục Actions chạy xong (khoảng 10 phút).

**Cảnh báo lần đầu mở:** bản build chưa được ký nên macOS và Windows sẽ cảnh báo. Muốn bỏ cảnh báo cần chứng chỉ ký mã (Apple Developer 99 USD/năm; Windows cần chứng chỉ của nhà cung cấp).

## Vì sao chắc chắn không có gì gửi lên máy chủ

- Không có thư mục `api`, không có biến môi trường. Bước build duy nhất (`scripts/repo.mjs`) chỉ ghi tên repo để nút tải trợ lý trỏ đúng chỗ.
- Dòng `Content-Security-Policy` trong `vercel.json` bắt trình duyệt chặn mọi kết nối tới nơi khác ngoài: chính trang này, Hugging Face (tải model), LRCLIB (gửi tên bài khi tìm lời) và `127.0.0.1:8411` (trợ lý).
- Tự kiểm tra: mở DevTools, tab Network, rồi tạo một video.

## Cấu trúc

```
public/            những gì Vercel phục vụ
  js/main.js         điều khiển trang
  js/ai.worker.js    tải và chạy hai model trên GPU
  js/audio.js        đổi tần số, phổ, beat, WAV
  js/align.js        căn chữ, bù điệp khúc, chấm độ khớp
  js/trim.js         tìm quảng cáo và khoảng lặng
  js/arrange.js      ghép các bước trên thành kết quả
  js/render.js       vẽ chữ và xuất video
  js/folder.js       thư mục người dùng chọn
  js/store.js        kết quả tách, trong thư mục hoặc trong trình duyệt
  js/config.js       địa chỉ model, mã kiểm tra file
  vendor/            ONNX Runtime Web, Mediabunny (bản cố định, kèm giấy phép)
helper/            Trợ lý Karaoke (Python, đóng gói bằng PyInstaller)
tests/             npm test, và python3 tests/tro-ly.test.py
scripts/serve.py   chạy thử với đúng tiêu đề bảo mật của vercel.json
```

## Trước khi mở cho nhiều người

- **Thương mại:** model căn chữ theo CC BY-NC 4.0 nên không được dùng để kiếm tiền, kể cả đặt quảng cáo. Gói miễn phí của Vercel cũng chỉ dành cho dùng cá nhân, phi thương mại.
- **Model:** đang tải từ tài khoản Hugging Face của người khác, đã khoá đúng phiên bản và mã kiểm tra. Để chủ động, sao chép hai repo đó sang tài khoản của bạn rồi sửa `HF` trong `public/js/config.js`.
- **Mã nguồn của dự án** chưa kèm giấy phép. Nếu để repo công khai và muốn người khác dùng lại, hãy thêm file `LICENSE`.
- Chỉ dùng với nhạc bạn có quyền sử dụng.
