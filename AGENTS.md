# TimeFlow Workspace Guidelines

- **Ngôn ngữ giao tiếp:** Trả lời ngắn gọn bằng tiếng Việt; phân biệt rõ giữa **commit cục bộ** và **đã push lên GitHub**.
- **Hai đường dẫn repo trên VM:** Khi sửa code hoặc push, kiểm tra và đồng bộ rõ giữa `/home/antigravity/timeflow` (bản đang chạy dev server cục bộ) và `/home/antigravity/danht8644-cmyk/timeflow` (bản clone tự động của Project) để tránh sửa nhầm bản.
- **Stack & Express 5:** Frontend thuần HTML/CSS/JS SPA (`public/`), backend Express 5 + SQLite (`better-sqlite3`, schema tại `src/db.js`). Với route SPA fallback trên Express 5, dùng `app.use((req, res) => ...)` (không dùng wildcard `*`).
- **Bảo mật & Git:** Không bao giờ commit `node_modules/`, `.env`, `data/`, `*.db*`, hoặc `.jwt_secret`. Không dùng mật khẩu mặc định hay ghi cứng mật khẩu trong mã nguồn, giao diện, log hoặc tài liệu; nếu để trống `DEFAULT_ADMIN_PASSWORD`, hệ thống tự sinh mật khẩu ngẫu nhiên vào `data/.admin_init_password` khi khởi tạo DB chưa có người dùng.
- **Giao diện & Accessibility (WCAG AA):**
  - Trong `public/styles.css`, tách riêng token chữ trên nền nhạt (`--primary-text`, `--success-text`, `--warning-text`, `--danger-text`, `--cyan-text`) với token nền đặc (`--primary`, `--danger`) để giữ tương phản `>= 4.5:1` ở cả Light và Dark Mode.
  - Giữ `.skip-link`, `:focus-visible`, `@media (prefers-reduced-motion: reduce)`, vùng chạm `>= 44×44px` trên `@media (pointer: coarse)`, `aria-hidden="true"` cho icon trang trí và sparkline, cùng focus trap + phím `Escape` cho mọi modal.
