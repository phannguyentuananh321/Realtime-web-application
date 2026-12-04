# Record — Ứng dụng Chat Real-time (Rich Content + Ảnh đính kèm)

Ứng dụng chat nhiều phòng theo thời gian thực phong cách Discord, hỗ trợ soạn thảo Rich Text (Tiptap), đính kèm ảnh lưu trên Object Storage (SeaweedFS S3), xác thực tài khoản JWT, sửa/xóa tin nhắn và đồng bộ lại khi mất mạng.

---

## 1. Yêu cầu môi trường
- **Node.js** `>= 20.12` (đã test trên `v24.12.0`)
- **Docker & Docker Compose** (để chạy PostgreSQL 16 và SeaweedFS)

---

## 2. Cài đặt & Khởi chạy

### Bước 1: Khởi động PostgreSQL và SeaweedFS (Docker)
Tại thư mục gốc (`src/`):
```powershell
docker compose up -d
```
- PostgreSQL chạy ở cổng `15432`
- SeaweedFS S3 chạy ở cổng `18333`, giao diện web Filer ở `http://localhost:18888`

### Bước 2: Cài đặt & chạy Backend (`server/`)
```powershell
cd server
npm install
npx prisma db push
node prisma/seed.js
npm run dev
```
> Server chạy tại `http://localhost:4000` (mở cho cả mạng LAN `0.0.0.0:4000`).  
> Lệnh `seed.js` tạo sẵn 2 phòng (`general`, `random`) và tài khoản demo: **`demo`** / **`123456`**.

### Bước 3: Cài đặt & chạy Frontend (`client/`)
Mở một terminal mới:
```powershell
cd client
npm install
npm run dev
```
- Truy cập trên máy hiện tại: **`http://localhost:5173`**
- Truy cập từ thiết bị khác cùng mạng Wi-Fi/LAN: **`http://<IP-máy-chủ>:5173`** *(nhớ mở port `5173` và `4000` trong Firewall nếu máy khác không vào được)*.

---

## 3. Chạy kiểm thử (Tests)
Đảm bảo Docker và Backend (`server`) đang chạy, sau đó chạy tại `server/`:
```powershell
# Unit test validate & sanitize HTML
npm test

# Full E2E test (đa phòng, XSS, gửi lặp, ảnh thật/giả, sửa/xóa, reconnect sync)
node --test test/e2e.test.js
```

---

## 4. Kiểm tra dữ liệu Database & Object Storage
- **Xem Database (Prisma Studio):**
  ```powershell
  cd server
  npx prisma studio
  ```
  Mở `http://localhost:5555` để xem bảng `User`, `Room`, `Message`, `Image`.
- **Xem file ảnh trong Object Storage (SeaweedFS):**
  Mở trình duyệt vào `http://localhost:18888/buckets/chat-images/`.

---

## 5. Tài liệu liên quan
- [SYSTEM_DESIGN.md](./SYSTEM_DESIGN.md) — Kiến trúc, đặc tả HTTP/WebSocket và lược đồ DB
- [RICH_CONTENT_DECISIONS.md](./RICH_CONTENT_DECISIONS.md) — Các quyết định thiết kế và lý do lựa chọn
- [USE_CASES.md](./USE_CASES.md) — Danh sách Use Case
- [CHECKLIST_REPORT.md](./CHECKLIST_REPORT.md) — Bảng kiểm tra yêu cầu hệ thống
- [TEST_EVIDENCE_REPORT.md](./TEST_EVIDENCE_REPORT.md) — Kết quả kiểm thử, bug reports và giới hạn còn lại
