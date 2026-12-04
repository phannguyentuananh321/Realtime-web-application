# Báo cáo Kiểm thử & Bằng chứng Hệ thống

## 1. Kết quả chạy kiểm thử tự động (Unit + E2E thật trên Server & PostgreSQL)
Lệnh thực thi: `cd server; node --test test/validate.test.js test/e2e.test.js`  
Kết quả: **6/6 PASS (0 FAIL)**

| Nhóm kiểm thử | Kịch bản đã test thật | Kết quả |
| :--- | :--- | :--- |
| **Đa tab cùng phòng & khác phòng** | Alice & Bob ở `general`, Charlie ở `random`. Alice gửi tin → Bob nhận qua `message:new`, Charlie **không** nhận | **PASS** |
| **Chèn mã độc (XSS)** | Gửi `<script>alert(1)</script>`, `<img onerror=...>`, `<a href="javascript:...">` và `<a href="https://example.com">` | **PASS** (đã lọc sạch mã độc, giữ link `https`) |
| **Tin nhắn rỗng & từ ngữ không phù hợp** | Gửi `<p>   </p>` (không ảnh) và `<p>you bitch</p>` | **PASS** (Server từ chối `ok: false`) |
| **Gửi lặp / Retry (Idempotency)** | Gửi lại cùng `clientMessageId` 2 lần qua Socket.IO | **PASS** (DB chỉ có đúng `1` bản ghi) |
| **Giả mạo tệp ảnh** | Upload file `fake.png` chứa text `"not an image"` lên `POST /images` | **PASS** (Server từ chối HTTP `400` nhờ đọc magic bytes) |
| **Upload ảnh thật + Đối chiếu DB & Storage** | Upload PNG thật (`sharp`) → `status: unattached` → gắn vào `message:send` → `status: attached` trong DB và tồn tại file trong `server/uploads/` | **PASS** |
| **Sửa & Xóa tin nhắn + Phân quyền** | Bob sửa tin của Alice → HTTP `403`. Alice sửa (`PATCH /messages/:id`) → `editedAt` được lưu & Bob nhận `message:updated`. Alice xóa (`DELETE /messages/:id`) → Bob nhận `message:deleted`, DB & file ảnh trong `server/uploads/` bị xóa sạch | **PASS** |
| **Mất mạng & Đồng bộ sau Reconnect** | Bob disconnect, Alice gửi tin mới, Bob gọi `GET /rooms/:id/messages?after=<lastId>` | **PASS** (nhận đủ tin bị lỡ, không trùng) |
| **Frontend Build** | `cd client; npm run build` (`vite build`) | **PASS** (0 lỗi) |

---

## 2. Báo cáo lỗi (Bug Reports) phát hiện & đã sửa trong quá trình làm bài

1. **Bug-01: Crash khi khởi động `server/index.js` (`ERR_MODULE_NOT_FOUND: dotenv`)**
   * **Hiện tượng:** Chạy `npm run dev` báo `Cannot find package 'dotenv'`.
   * **Nguyên nhân:** Thiếu `dotenv` trong `package.json`, trong khi Node 24 đã hỗ trợ sẵn `process.loadEnvFile('.env')`.
   * **Cách sửa:** Thay `import 'dotenv/config'` bằng `try { process.loadEnvFile('.env'); } catch {}` trong `server/index.js`.
2. **Bug-02: Xung đột cổng PostgreSQL trên Windows (`P1000` / Hyper-V port range)**
   * **Hiện tượng:** Port `5432`/`5433` đã có tiến trình dùng, port `55432` bị Windows chặn quyền bind.
   * **Cách sửa:** Đổi port mapping trong `docker-compose.yml` và `server/.env` sang `15432:5432`.
3. **Bug-03: Đăng ký tài khoản mới xong không nhận được tin nhắn real-time**
   * **Hiện tượng:** Sau khi đăng ký/đăng nhập, socket bị ngắt và tạo lại nhưng listener phòng chat vẫn bám vào socket cũ.
   * **Nguyên nhân:** `useEffect` gọi `/auth/me` cập nhật object `user` mới làm `useEffect` Socket.IO chạy lại cleanup.
   * **Cách sửa:** Chỉ gọi `/auth/me` khi `!user`, và đổi dependency của Socket `useEffect` sang `user?.id`.
4. **Bug-04: `PATCH /messages/:id` gây `ECONNRESET` khi sửa tin nhắn**
   * **Hiện tượng:** Khi chạy `e2e.test.js` gọi `PATCH /messages/:id`, server ngắt kết nối đột ngột.
   * **Nguyên nhân:** Prisma Client đang chạy trong bộ nhớ chưa được generate lại sau khi thêm cột `editedAt` (do Windows khóa file `.dll.node` bởi tiến trình `node` đang chạy) và route thiếu `try/catch`.
   * **Cách sửa:** Thêm `try/catch` trả HTTP `500` an toàn, dừng tiến trình server cũ, chạy `npx prisma generate` và khởi động lại server.

---

## 3. Giới hạn còn tồn tại của hệ thống
1. **Lưu trữ ảnh:** Hiện lưu trên local filesystem (`server/uploads/`) thay vì container MinIO do lỗi pull image `minio/minio` từ Docker Hub.
2. **Bộ lọc từ ngữ không phù hợp:** Mới dùng regex danh sách từ khóa cơ bản, có thể bỏ sót biến thể viết lách/teencode.
3. **Typing indicator:** Đã bỏ timeout theo yêu cầu, nên nếu người dùng gõ dở rồi đóng tab đột ngột mà không xóa chữ/gửi tin, dòng `"đang soạn tin..."` ở tab khác sẽ còn hiện cho đến khi chuyển phòng hoặc tải lại trang.
4. **Phân quyền phòng:** Ai đăng nhập cũng có thể vào tất cả phòng công khai (chưa có phòng riêng tư/invite).

---

## 4. Phần bạn cần thao tác để lấy bằng chứng nộp bài
* Quay **video màn hình** mở 2 tab trình duyệt (1 tab thường + 1 tab ẩn danh, bật sẵn tab **Network** trong DevTools) thực hiện:
  1. Đăng nhập 2 tài khoản khác nhau, vào cùng phòng và khác phòng, gửi rich text + ảnh + sửa/xóa tin nhắn.
  2. Tải lại trang (`F5`) → tin nhắn & ảnh vẫn còn.
  3. Bật **Offline** trong DevTools Network ở Tab 2, gửi tin ở Tab 1, tắt **Offline** → Tab 2 tự đồng bộ tin bị lỡ.
  4. Dừng & bật lại server (`Ctrl+C` → `npm run dev`) → tải lại trang vẫn giữ nguyên dữ liệu.
* Chụp ảnh đối chiếu: giao diện chat ↔ bảng `Message`/`Image` trong Postgres ↔ file ảnh trong `server/uploads/`.
