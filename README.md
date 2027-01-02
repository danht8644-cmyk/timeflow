# TimeFlow - Quản lý công việc & thời gian nhóm

Ứng dụng web fullstack quản lý công việc, lịch biểu, Pomodoro, thống kê và báo cáo thời gian với phân quyền **Admin / User**.

## Công nghệ sử dụng
- **Frontend:** HTML5, CSS3 (Light/Dark Mode, responsive, print CSS), Vanilla JavaScript (SPA, Canvas charts & custom Month/Week calendar).
- **Backend:** Node.js + Express 5 REST API.
- **Database:** SQLite (`better-sqlite3`, lưu tại `data/timeflow.db`).
- **Xác thực:** JWT lưu trong `httpOnly` cookie + `bcryptjs`.

## Cấu hình bảo mật lần đầu (`.env`)
Sao chép `.env.example` thành `.env`, sau đó:
1. Sinh khóa bí mật ngẫu nhiên cho `JWT_SECRET`:
   ```bash
   node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"
   ```
   *(Nếu để trống ở môi trường dev, hệ thống tự sinh khóa riêng tại `data/.jwt_secret`; ở `NODE_ENV=production` sẽ từ chối khóa mẫu hoặc khóa `< 32` ký tự.)*
2. Đặt `DEFAULT_ADMIN_PASSWORD` mạnh trước lần chạy đầu tiên (khi DB chưa có người dùng).
   *(Nếu để trống, hệ thống tự sinh mật khẩu ngẫu nhiên và lưu tại `data/.admin_init_password`.)*
3. Khi đưa lên máy chủ chạy giờ UTC, đặt `APP_TZ=Asia/Ho_Chi_Minh` (mặc định đã là `Asia/Ho_Chi_Minh`) và `NODE_ENV=production` sau HTTPS. Chỉ đặt `TRUST_PROXY=true` (hoặc `1`) khi thật sự chạy sau reverse proxy (Nginx/Cloudflare).

## Cài đặt & Chạy
```bash
npm install
npm start
```

Mở trình duyệt tại `http://localhost:3000`.

Chế độ phát triển (tự động reload):
```bash
npm run dev
```

## Cấu trúc thư mục
```text
timeflow/
├── data/                # SQLite database (tự tạo khi chạy)
├── public/
│   ├── index.html       # Giao diện SPA & các modal
│   ├── styles.css       # Hệ thống CSS Light/Dark + Print CSS
│   └── script.js        # Logic SPA, biểu đồ Canvas, Pomodoro, lịch Tháng/Tuần
├── src/
│   ├── config.js        # Cấu hình môi trường & JWT secret
│   ├── db.js            # Khởi tạo schema SQLite & seed Admin mặc định
│   ├── server.js        # Express entrypoint
│   ├── middleware/
│   │   └── auth.js      # Kiểm tra JWT cookie & phân quyền Admin
│   ├── utils/
│   │   └── helpers.js   # Kiểm tra quá hạn, nhắc việc, format
│   └── routes/          # auth, users, tasks, timeLogs, stats, notifications, settings, storage
├── .env.example
└── package.json
```

## Tính năng chính
- **Phân quyền Admin / User:** User tự đăng ký, chỉ xem/sửa việc của mình. Admin quản lý tất cả công việc, giao việc cho thành viên, quản trị tài khoản (tạo/sửa/khóa/đổi role), xem báo cáo tổng hợp cả nhóm, khôi phục JSON (Gộp / Ghi đè) và xóa dữ liệu.
- **Công việc & Subtask:** Thêm/sửa qua modal dùng chung, danh mục chọn sẵn hoặc nhập mới, kiểm tra hợp lệ `thời gian kết thúc >= bắt đầu`, tự tính **Quá hạn** theo ngày + giờ, đổi trạng thái nhanh, checklist subtask.
- **Lịch công việc:** Tự viết bằng JS thuần, chuyển đổi **Tháng / Tuần**, tô màu theo ưu tiên, bấm ngày để xem/thêm nhanh công việc.
- **Pomodoro & Đếm giờ nhanh:** Tùy chỉnh phút làm việc/nghỉ ngắn/nghỉ dài, tự động chuyển phiên, âm báo Web Audio API, gắn công việc tùy chọn, lưu lịch sử SQLite.
- **Thống kê & Báo cáo:** Biểu đồ thuần Canvas/CSS từ dữ liệu thật 7 ngày, công thức hiệu suất kèm tỉ lệ đúng hạn riêng, lọc khoảng ngày, xuất **CSV chuẩn UTF-8 cho Excel** và **In / Xuất PDF**.
- **Thông báo & Cài đặt:** Lưu thông báo vào SQLite, đánh dấu đã đọc, nhắc việc sắp đến hạn, hỗ trợ Web Notification API. Dark Mode & thu gọn sidebar lưu trong `localStorage`.
