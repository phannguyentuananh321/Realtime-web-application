# Đặc Tả Kiến Trúc & Giao Tiếp Hệ Thống (Record)

## 1. Kiến trúc tổng thể
- **Frontend:** React + Vite + Tiptap (`StarterKit`, `Link`, `Underline`, MIT) + `DOMPurify` + `socket.io-client`.
- **Backend:** Node.js + Express + Socket.IO + Prisma ORM + `sanitize-html` + `sharp` + `file-type` + `node-cron`.
- **Database & Storage:** PostgreSQL 16 (Docker port `15432`) + Local file storage (`server/uploads/`).

## 2. Lược đồ Cơ sở dữ liệu (`server/prisma/schema.prisma`)
- **`User`:** `id` (UUID), `username` (unique), `displayName`, `passwordHash` (bcrypt), `createdAt`.
- **`Room`:** `id` (UUID), `name` (unique), `createdAt`.
- **`Image`:** `id` (UUID), `storageKey` (unique), `mimeType`, `width`, `height`, `status` (`unattached` | `attached`), `createdAt`.
- **`Message`:** `id` (UUID), `roomId`, `userId`, `clientMessageId` (unique), `content`, `contentFormat` (`"html"`), `contentVersion` (`1`), `imageId` (unique, nullable), `createdAt`, `editedAt` (nullable). Index: `(roomId, createdAt, id)`.

## 3. Đặc tả HTTP API
- `POST /auth/register` — Đăng ký (`username`, `displayName`, `password >= 6`), trả `{ user, token }` + `HttpOnly` cookie.
- `POST /auth/login` — Đăng nhập, trả `{ user, token }`.
- `GET /auth/me` — Lấy thông tin phiên hiện tại (Bearer token / cookie).
- `GET /rooms` — Danh sách phòng chat.
- `POST /rooms` — Tạo phòng chat mới, phát `room:created`.
- `GET /rooms/:id/messages?before=<id>&after=<id>&limit=30` — Tải lịch sử cũ (`before`) hoặc đồng bộ tin bị lỡ (`after`).
- `POST /images` — Upload `multipart/form-data` (`image` <= 5 MB), kiểm tra magic bytes, chuẩn hóa bằng `sharp`, lưu metadata `unattached`.
- `GET /images/:id` — Trả file ảnh với `Content-Type` chuẩn và header cache.
- `PATCH /messages/:id` — Sửa tin nhắn của chính mình (validate + sanitize lại, cập nhật `editedAt`), phát `message:updated`.
- `DELETE /messages/:id` — Xóa tin nhắn của chính mình (xóa DB + file ảnh nếu có), phát `message:deleted`.

## 4. Đặc tả WebSocket (Socket.IO)
- **Handshake Auth:** Kiểm tra `socket.handshake.auth.token` (JWT).
- `room:join` `(roomId)` — Rời các phòng cũ, tham gia `roomId`.
- `room:leave` `(roomId)` — Rời `roomId`.
- `message:send` `({ roomId, clientMessageId, content, imageId }, ack)` — Kiểm tra idempotency, validate + sanitize, transaction gắn `imageId` → `attached` & lưu `Message`, phát `message:new` tới phòng, trả `ack`.
- `typing:start` / `typing:stop` `(roomId)` — Phát `typing:update` tới các socket khác trong phòng.
