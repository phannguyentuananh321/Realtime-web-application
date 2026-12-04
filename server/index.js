try { process.loadEnvFile('.env'); } catch {}
import express from 'express';
import http from 'http';
import { randomUUID } from 'crypto';
import cors from 'cors';
import cookieParser from 'cookie-parser';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import multer from 'multer';
import sharp from 'sharp';
import { fileTypeFromBuffer } from 'file-type';
import cron from 'node-cron';
import { Server } from 'socket.io';
import { PrismaClient } from '@prisma/client';
import { S3Client, PutObjectCommand, GetObjectCommand, DeleteObjectCommand, HeadBucketCommand, CreateBucketCommand } from '@aws-sdk/client-s3';
import { validateAndSanitizeMessage } from './lib/richContent.js';

const prisma = new PrismaClient();
const app = express();
const server = http.createServer(app);

const PORT = process.env.PORT || 4000;
const JWT_SECRET = process.env.JWT_SECRET || 'dev-secret';
const S3_BUCKET = process.env.S3_BUCKET || 'chat-images';

const s3 = new S3Client({
  endpoint: process.env.S3_ENDPOINT || 'http://localhost:18333',
  region: 'us-east-1',
  forcePathStyle: true,
  credentials: { accessKeyId: 'any', secretAccessKey: 'any' },
});

async function ensureBucket() {
  try {
    await s3.send(new HeadBucketCommand({ Bucket: S3_BUCKET }));
  } catch {
    await s3.send(new CreateBucketCommand({ Bucket: S3_BUCKET }));
  }
}

ensureBucket().catch((err) => {
  console.warn('⚠️ Chưa kết nối được SeaweedFS (port 18333). Hãy chạy "docker compose up -d" nếu cần upload ảnh:', err.code || err.message);
});

app.use(cors({ origin: true, credentials: true }));
app.use(express.json({ limit: '64kb' }));
app.use(cookieParser());

function signToken(user) {
  return jwt.sign({ id: user.id, username: user.username, displayName: user.displayName }, JWT_SECRET, { expiresIn: '7d' });
}

function authMiddleware(req, res, next) {
  const token = req.cookies?.token || req.headers.authorization?.replace('Bearer ', '');
  if (!token) return res.status(401).json({ error: 'Chưa đăng nhập' });
  try {
    req.user = jwt.verify(token, JWT_SECRET);
    next();
  } catch {
    res.status(401).json({ error: 'Phiên đăng nhập không hợp lệ' });
  }
}

// --- Auth Routes ---
app.post('/auth/register', async (req, res) => {
  const { username, displayName, password } = req.body || {};
  if (!username || !displayName || !password || password.length < 6) {
    return res.status(400).json({ error: 'Thiếu thông tin hoặc mật khẩu < 6 ký tự' });
  }
  const cleanUser = String(username).trim().toLowerCase();
  const cleanName = String(displayName).trim();
  const exists = await prisma.user.findUnique({ where: { username: cleanUser } });
  if (exists) return res.status(409).json({ error: 'Username đã tồn tại' });

  const passwordHash = await bcrypt.hash(password, 10);
  const user = await prisma.user.create({
    data: { username: cleanUser, displayName: cleanName, passwordHash },
    select: { id: true, username: true, displayName: true },
  });
  const token = signToken(user);
  res.cookie('token', token, { httpOnly: true, sameSite: 'lax', maxAge: 7 * 86400 * 1000 });
  res.json({ user, token });
});

app.post('/auth/login', async (req, res) => {
  const { username, password } = req.body || {};
  const user = await prisma.user.findUnique({ where: { username: String(username || '').trim().toLowerCase() } });
  if (!user || !(await bcrypt.compare(String(password || ''), user.passwordHash))) {
    return res.status(401).json({ error: 'Sai tài khoản hoặc mật khẩu' });
  }
  const safeUser = { id: user.id, username: user.username, displayName: user.displayName };
  const token = signToken(safeUser);
  res.cookie('token', token, { httpOnly: true, sameSite: 'lax', maxAge: 7 * 86400 * 1000 });
  res.json({ user: safeUser, token });
});

app.post('/auth/logout', (_req, res) => {
  res.clearCookie('token');
  res.json({ ok: true });
});

app.get('/auth/me', authMiddleware, async (req, res) => {
  const user = await prisma.user.findUnique({
    where: { id: req.user.id },
    select: { id: true, username: true, displayName: true },
  });
  if (!user) return res.status(401).json({ error: 'Tài khoản không còn tồn tại' });
  res.json({ user });
});

// --- Room & History Routes ---
app.get('/rooms', authMiddleware, async (_req, res) => {
  const rooms = await prisma.room.findMany({ orderBy: { createdAt: 'asc' } });
  res.json(rooms);
});

app.post('/rooms', authMiddleware, async (req, res) => {
  const name = String(req.body?.name || '').trim();
  if (!name || name.length > 40) return res.status(400).json({ error: 'Tên phòng không hợp lệ' });
  try {
    const room = await prisma.room.create({ data: { name } });
    io.emit('room:created', room);
    res.status(201).json(room);
  } catch {
    res.status(409).json({ error: 'Phòng đã tồn tại' });
  }
});

app.get('/rooms/:id/messages', authMiddleware, async (req, res) => {
  const { id } = req.params;
  const { before, after, limit = '30' } = req.query;
  const take = Math.min(Math.max(parseInt(limit, 10) || 30, 1), 100);

  if (after) {
    const anchor = await prisma.message.findUnique({ where: { id: String(after) } });
    if (!anchor) return res.json([]);
    const missed = await prisma.message.findMany({
      where: {
        roomId: id,
        OR: [
          { createdAt: { gt: anchor.createdAt } },
          { createdAt: anchor.createdAt, id: { gt: anchor.id } },
        ],
      },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      include: { user: { select: { id: true, username: true, displayName: true } }, image: true },
    });
    return res.json(missed);
  }

  let where = { roomId: id };
  if (before) {
    const anchor = await prisma.message.findUnique({ where: { id: String(before) } });
    if (anchor) {
      where = {
        roomId: id,
        OR: [
          { createdAt: { lt: anchor.createdAt } },
          { createdAt: anchor.createdAt, id: { lt: anchor.id } },
        ],
      };
    }
  }

  const rows = await prisma.message.findMany({
    where,
    take,
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    include: { user: { select: { id: true, username: true, displayName: true } }, image: true },
  });
  res.json(rows.reverse());
});

app.delete('/messages/:id', authMiddleware, async (req, res) => {
  const msg = await prisma.message.findUnique({
    where: { id: req.params.id },
    include: { image: true },
  });
  if (!msg) return res.status(404).json({ error: 'Không tìm thấy tin nhắn' });
  if (msg.userId !== req.user.id) return res.status(403).json({ error: 'Không có quyền xóa tin nhắn này' });

  await prisma.$transaction(async (tx) => {
    await tx.message.delete({ where: { id: msg.id } });
    if (msg.image) {
      await tx.image.delete({ where: { id: msg.image.id } });
    }
  });
  if (msg.image) {
    await s3.send(new DeleteObjectCommand({ Bucket: S3_BUCKET, Key: msg.image.storageKey })).catch(() => {});
  }

  io.to(msg.roomId).emit('message:deleted', { id: msg.id, roomId: msg.roomId });
  res.json({ ok: true });
});

app.patch('/messages/:id', authMiddleware, async (req, res) => {
  try {
    const msg = await prisma.message.findUnique({ where: { id: req.params.id } });
    if (!msg) return res.status(404).json({ error: 'Không tìm thấy tin nhắn' });
    if (msg.userId !== req.user.id) return res.status(403).json({ error: 'Không có quyền sửa tin nhắn này' });

    const check = validateAndSanitizeMessage(req.body?.content, Boolean(msg.imageId));
    if (!check.ok) return res.status(400).json({ error: check.error });

    const updated = await prisma.message.update({
      where: { id: msg.id },
      data: { content: check.cleanHtml, editedAt: new Date() },
      include: { user: { select: { id: true, username: true, displayName: true } }, image: true },
    });

    io.to(msg.roomId).emit('message:updated', updated);
    res.json(updated);
  } catch (err) {
    res.status(500).json({ error: err.message || 'Lỗi cập nhật tin nhắn' });
  }
});

// --- Image Upload & Serve ---
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 5 * 1024 * 1024 } });
const ALLOWED_MIMES = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif']);

app.post('/images', authMiddleware, upload.single('image'), async (req, res) => {
  try {
    if (!req.file) return res.status(400).json({ error: 'Không có file ảnh' });
    const detected = await fileTypeFromBuffer(req.file.buffer);
    if (!detected || !ALLOWED_MIMES.has(detected.mime)) {
      return res.status(400).json({ error: 'Chỉ hỗ trợ ảnh JPEG, PNG, WEBP, GIF' });
    }

    const storageKey = `${randomUUID()}.${detected.ext === 'jpg' ? 'jpeg' : detected.ext}`;

    let width = 0;
    let height = 0;
    let outBuffer;
    if (detected.mime === 'image/gif') {
      const meta = await sharp(req.file.buffer).metadata();
      width = meta.width || 0;
      height = meta.height || 0;
      outBuffer = req.file.buffer;
    } else {
      const { data, info } = await sharp(req.file.buffer)
        .rotate()
        .resize({ width: 1920, withoutEnlargement: true })
        .toBuffer({ resolveWithObject: true });
      width = info.width;
      height = info.height;
      outBuffer = data;
    }

    await s3.send(new PutObjectCommand({
      Bucket: S3_BUCKET,
      Key: storageKey,
      Body: outBuffer,
      ContentType: detected.mime,
    }));

    const image = await prisma.image.create({
      data: { storageKey, mimeType: detected.mime, width, height, status: 'unattached' },
    });
    res.status(201).json(image);
  } catch (err) {
    res.status(500).json({ error: err.message || 'Lỗi xử lý ảnh' });
  }
});

app.get('/images/:id', async (req, res) => {
  const img = await prisma.image.findUnique({ where: { id: req.params.id } });
  if (!img) return res.status(404).end();
  try {
    const obj = await s3.send(new GetObjectCommand({ Bucket: S3_BUCKET, Key: img.storageKey }));
    res.setHeader('Content-Type', img.mimeType);
    res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    obj.Body.pipe(res);
  } catch {
    res.status(404).end();
  }
});

// --- Socket.IO ---
const io = new Server(server, { cors: { origin: true, credentials: true } });

io.use(async (socket, next) => {
  const token = socket.handshake.auth?.token;
  if (!token) return next(new Error('Unauthorized'));
  try {
    const payload = jwt.verify(token, JWT_SECRET);
    const user = await prisma.user.findUnique({
      where: { id: payload.id },
      select: { id: true, username: true, displayName: true },
    });
    if (!user) return next(new Error('Unauthorized'));
    socket.user = user;
    next();
  } catch {
    next(new Error('Unauthorized'));
  }
});

io.on('connection', (socket) => {
  socket.on('room:join', (roomId) => {
    for (const r of socket.rooms) {
      if (r !== socket.id) socket.leave(r);
    }
    socket.join(roomId);
  });

  socket.on('room:leave', (roomId) => {
    socket.leave(roomId);
  });

  socket.on('typing:start', (roomId) => {
    if (roomId) socket.to(roomId).emit('typing:update', { roomId, userId: socket.user.id, displayName: socket.user.displayName, typing: true });
  });

  socket.on('typing:stop', (roomId) => {
    if (roomId) socket.to(roomId).emit('typing:update', { roomId, userId: socket.user.id, displayName: socket.user.displayName, typing: false });
  });

  socket.on('message:send', async (payload, ack) => {
    try {
      const { roomId, clientMessageId, content, imageId } = payload || {};
      if (!roomId || !clientMessageId) {
        return ack?.({ ok: false, error: 'Thiếu roomId hoặc clientMessageId' });
      }

      // Idempotency check
      const existing = await prisma.message.findUnique({
        where: { clientMessageId },
        include: { user: { select: { id: true, username: true, displayName: true } }, image: true },
      });
      if (existing) return ack?.({ ok: true, message: existing });

      const check = validateAndSanitizeMessage(content, Boolean(imageId));
      if (!check.ok) return ack?.({ ok: false, error: check.error });

      const message = await prisma.$transaction(async (tx) => {
        if (imageId) {
          const img = await tx.image.findUnique({ where: { id: imageId } });
          if (!img || img.status !== 'unattached') {
            throw new Error('Ảnh không hợp lệ hoặc đã được sử dụng');
          }
          await tx.image.update({ where: { id: imageId }, data: { status: 'attached' } });
        }
        return tx.message.create({
          data: {
            roomId,
            userId: socket.user.id,
            clientMessageId,
            content: check.cleanHtml,
            contentFormat: 'html',
            contentVersion: 1,
            imageId: imageId || null,
          },
          include: { user: { select: { id: true, username: true, displayName: true } }, image: true },
        });
      });

      io.to(roomId).emit('message:new', message);
      ack?.({ ok: true, message });
    } catch (err) {
      ack?.({ ok: false, error: err.message || 'Gửi tin nhắn thất bại' });
    }
  });
});

// Cron: cleanup unattached images older than 1 hour
cron.schedule('0 * * * *', async () => {
  const cutoff = new Date(Date.now() - 60 * 60 * 1000);
  const stale = await prisma.image.findMany({
    where: { status: 'unattached', createdAt: { lt: cutoff } },
  });
  for (const img of stale) {
    await s3.send(new DeleteObjectCommand({ Bucket: S3_BUCKET, Key: img.storageKey })).catch(() => {});
    await prisma.image.delete({ where: { id: img.id } }).catch(() => {});
  }
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`Server running on http://0.0.0.0:${PORT}`);
});
