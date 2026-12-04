# Các Quyết Định Thiết Kế (Rich Content, Ảnh Đính Kèm & WebSocket)

## A. Rich Content
1. **Chọn editor nào?** → **Tiptap** (MIT License, 100% open-source miễn phí, không cần API key hay đăng ký, dễ custom UI).
2. **HTML hay Editor JSON làm nguồn chuẩn?** → **HTML** (dễ sanitize bằng allowlist `sanitize-html` ở Backend, render nhẹ bằng `DOMPurify`).
3. **Có lưu `format` và `version` không?** → **Có** (`contentFormat: "html"`, `contentVersion: 1` trong bảng `Message`) để hỗ trợ nâng cấp định dạng sau này.
4. **Hỗ trợ những định dạng nào?** → Allowlist cơ bản: `p`, `br`, `strong`/`b`, `em`/`i`, `u`, `s`, `code`, `pre`, `ul`, `ol`, `li`, `blockquote`, `a` (`href` chỉ nhận `http://`, `https://`, tự gắn `rel="noopener noreferrer"` và `target="_blank"`).
5. **Validate và Sanitize ở đâu?** → **Cả Client và Server**, nhưng **Server là chốt chặn bắt buộc** (sanitize allowlist + kiểm tra kích thước tối đa 10 KB HTML / 5.000 ký tự text + lọc từ ngữ không phù hợp).
6. **Hiển thị message cũ thế nào?** → Render HTML đã làm sạch qua `DOMPurify` (nhanh, nhẹ hơn tạo nhiều instance Editor).
7. **Giới hạn kích thước bao nhiêu?** → Tối đa **10 KB** payload HTML và **5.000 ký tự** text thuần.
8. **Xử lý message rỗng thế nào?** → Strip HTML tags + `trim()`. Nếu rỗng và không có `imageId` hợp lệ → từ chối; nếu có `imageId` hợp lệ → chấp nhận.

## B. Ảnh Đính Kèm
1. **Cách truyền ảnh:** **Multipart (`POST /images`) + `message:send` mang `imageId`** (tách binary khỏi WebSocket).
2. **Nơi lưu tệp ảnh:** Mục tiêu thiết kế là Object Storage (MinIO Docker), hiện dùng **Local filesystem (`server/uploads/`)** làm phương án thay thế do lỗi pull image `minio/minio` từ Docker Hub.
3. **Giới hạn loại file và dung lượng:** Chỉ nhận `image/jpeg`, `image/png`, `image/webp`, `image/gif` (chặn SVG để tránh XSS), tối đa **5 MB**.
4. **Chuẩn hóa ảnh:** Dùng `sharp` tự xoay theo EXIF, resize max width `1920px`, xóa metadata EXIF (trừ GIF giữ nguyên để không mất animation).
5. **Storage key và URL:** **Server tự sinh 100%** bằng `UUID + đuôi theo mimeType thật` (đọc magic bytes bằng `file-type`, không tin tên/đuôi file từ client).
6. **Gắn ảnh vào message lúc nào?** → Upload xong ở trạng thái `unattached`; chuyển sang `attached` trong cùng DB transaction khi `message:send` thành công.
7. **Ảnh đã upload nhưng không được dùng:** Cron job định kỳ mỗi giờ xóa các ảnh `unattached` quá 1 giờ.
8. **Khi upload lỗi:** Giữ nguyên toàn bộ nội dung đang soạn trong Tiptap, hiển thị thông báo lỗi rõ ràng để người dùng thử lại hoặc gửi chữ.

## C. WebSocket & Đồng Bộ
1. **Room tạo sẵn hay tạo động?** → Seed sẵn 2 phòng mặc định (`general`, `random`) và vẫn cho phép tạo phòng mới (`POST /rooms`) bình thường trên web.
2. **Lịch sử qua HTTP hay WebSocket?** → **HTTP** (`GET /rooms/:id/messages`) để phân trang và tận dụng cache; **WebSocket** cho tin nhắn mới real-time.
3. **Hiển thị lạc quan hay chờ Ack?** → **Optimistic UI**: hiện ngay ở trạng thái *"Đang gửi..."*, cập nhật thành tin thật khi nhận Ack / `message:new`, báo lỗi nếu thất bại.
4. **Chống trùng khi retry:** **Idempotency** bằng `clientMessageId` (`UNIQUE` trong bảng `Message`).
5. **Đồng bộ sau reconnect:** Gọi HTTP `GET /rooms/:id/messages?after=<lastMessageId>` để tải bù các tin nhắn bị lỡ.
6. **Sắp xếp message:** Theo `createdAt ASC, id ASC` (dùng giờ server).
7. **Lưu room membership:** Trong bộ nhớ Socket.IO server (`socket.join` / `socket.leave`).
8. **Xử lý listener khi đổi room:** Rời room cũ (`room:leave`), dọn sạch listener cũ trong React `useEffect` cleanup (`socket.off`), và kiểm tra `msg.roomId === currentRoom.id`.
