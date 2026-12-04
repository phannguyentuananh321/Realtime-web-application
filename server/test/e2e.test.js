import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import sharp from 'sharp';
import { io } from 'socket.io-client';
import { PrismaClient } from '@prisma/client';

const API = 'http://localhost:4000';
const prisma = new PrismaClient();
const UPLOAD_DIR = path.resolve('./uploads');

async function registerUser(prefix) {
  const username = `${prefix}_${Date.now()}_${Math.floor(Math.random() * 1000)}`;
  const res = await fetch(`${API}/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, displayName: prefix.toUpperCase(), password: 'password123' }),
  });
  assert.equal(res.status, 200);
  return res.json();
}

function connectSocket(token) {
  return new Promise((resolve, reject) => {
    const s = io(API, { auth: { token }, reconnection: false });
    s.on('connect', () => resolve(s));
    s.on('connect_error', reject);
  });
}

test('Full E2E: multi-room, XSS sanitize, idempotency, fake/real image, edit/delete, reconnect sync', async () => {
  const alice = await registerUser('alice');
  const bob = await registerUser('bob');
  const charlie = await registerUser('charlie');

  const roomsRes = await fetch(`${API}/rooms`, { headers: { Authorization: `Bearer ${alice.token}` } });
  const rooms = await roomsRes.json();
  assert.ok(rooms.length >= 2);
  const general = rooms[0];
  const randomRoom = rooms[1];

  const sockAlice = await connectSocket(alice.token);
  const sockBob = await connectSocket(bob.token);
  const sockCharlie = await connectSocket(charlie.token);

  sockAlice.emit('room:join', general.id);
  sockBob.emit('room:join', general.id);
  sockCharlie.emit('room:join', randomRoom.id);
  await new Promise((r) => setTimeout(r, 150));

  // 1. Multi-tab + XSS sanitization + room isolation
  let charlieReceived = false;
  sockCharlie.on('message:new', () => { charlieReceived = true; });

  const bobMsgPromise = new Promise((resolve) => sockBob.once('message:new', resolve));
  const cid1 = randomUUID();
  const xssPayload = '<p>Hi <b>all</b> <script>alert(1)</script><img src=x onerror=alert(2)><a href="javascript:alert(3)">x</a> <a href="https://example.com">ok</a></p>';

  const ack1 = await new Promise((resolve) =>
    sockAlice.emit('message:send', { roomId: general.id, clientMessageId: cid1, content: xssPayload }, resolve)
  );
  assert.equal(ack1.ok, true);

  const bobMsg = await bobMsgPromise;
  assert.equal(bobMsg.id, ack1.message.id);
  assert.equal(bobMsg.content.includes('<script>'), false);
  assert.equal(bobMsg.content.includes('onerror'), false);
  assert.equal(bobMsg.content.includes('javascript:'), false);
  assert.equal(bobMsg.content.includes('https://example.com'), true);
  assert.equal(charlieReceived, false);

  // Verify DB record matches UI
  const dbMsg1 = await prisma.message.findUnique({ where: { id: ack1.message.id } });
  assert.ok(dbMsg1);
  assert.equal(dbMsg1.content, bobMsg.content);

  // 2. Reject empty <p></p> and inappropriate language
  const ackEmpty = await new Promise((resolve) =>
    sockAlice.emit('message:send', { roomId: general.id, clientMessageId: randomUUID(), content: '<p>   </p>' }, resolve)
  );
  assert.equal(ackEmpty.ok, false);

  const ackBad = await new Promise((resolve) =>
    sockAlice.emit('message:send', { roomId: general.id, clientMessageId: randomUUID(), content: '<p>you bitch</p>' }, resolve)
  );
  assert.equal(ackBad.ok, false);

  // 3. Idempotency (retry same clientMessageId)
  const ackRetry = await new Promise((resolve) =>
    sockAlice.emit('message:send', { roomId: general.id, clientMessageId: cid1, content: xssPayload }, resolve)
  );
  assert.equal(ackRetry.ok, true);
  assert.equal(ackRetry.message.id, ack1.message.id);
  const countSameCid = await prisma.message.count({ where: { clientMessageId: cid1 } });
  assert.equal(countSameCid, 1);

  // 4. Reject fake image (.png containing plain text)
  const fakeFd = new FormData();
  fakeFd.append('image', new Blob(['not an image'], { type: 'image/png' }), 'fake.png');
  const fakeRes = await fetch(`${API}/images`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${alice.token}` },
    body: fakeFd,
  });
  assert.equal(fakeRes.status, 400);

  // 5. Upload valid PNG -> attach to message -> verify DB & uploads/
  const pngBuf = await sharp({
    create: { width: 16, height: 16, channels: 3, background: { r: 88, g: 101, b: 242 } },
  }).png().toBuffer();
  const realFd = new FormData();
  realFd.append('image', new Blob([pngBuf], { type: 'image/png' }), 'valid.png');
  const imgRes = await fetch(`${API}/images`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${alice.token}` },
    body: realFd,
  });
  assert.equal(imgRes.status, 201);
  const imgData = await imgRes.json();
  assert.equal(imgData.status, 'unattached');

  const cidImg = randomUUID();
  const ackImg = await new Promise((resolve) =>
    sockAlice.emit('message:send', { roomId: general.id, clientMessageId: cidImg, content: '<p></p>', imageId: imgData.id }, resolve)
  );
  assert.equal(ackImg.ok, true);

  const dbImg = await prisma.image.findUnique({ where: { id: imgData.id } });
  assert.equal(dbImg.status, 'attached');
  const getImgRes = await fetch(`${API}/images/${imgData.id}`);
  assert.equal(getImgRes.status, 200);
  assert.equal(getImgRes.headers.get('content-type'), 'image/png');

  // 6. Edit & Delete permissions + realtime broadcast + file cleanup
  const bobEditRes = await fetch(`${API}/messages/${ackImg.message.id}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${bob.token}` },
    body: JSON.stringify({ content: '<p>hacked</p>' }),
  });
  assert.equal(bobEditRes.status, 403);

  const updatedPromise = new Promise((resolve) => sockBob.once('message:updated', resolve));
  const aliceEditRes = await fetch(`${API}/messages/${ackImg.message.id}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${alice.token}` },
    body: JSON.stringify({ content: '<p>edited caption</p>' }),
  });
  assert.equal(aliceEditRes.status, 200);
  const updatedMsg = await updatedPromise;
  assert.equal(updatedMsg.content, '<p>edited caption</p>');
  assert.ok(updatedMsg.editedAt);

  const deletedPromise = new Promise((resolve) => sockBob.once('message:deleted', resolve));
  const delRes = await fetch(`${API}/messages/${ackImg.message.id}`, {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${alice.token}` },
  });
  assert.equal(delRes.status, 200);
  const delEvt = await deletedPromise;
  assert.equal(delEvt.id, ackImg.message.id);

  const getDeletedImgRes = await fetch(`${API}/images/${imgData.id}`);
  assert.equal(getDeletedImgRes.status, 404);

  // 7. Disconnect & Reconnect sync (?after=lastMessageId)
  sockBob.disconnect();
  const cidMissed = randomUUID();
  const ackMissed = await new Promise((resolve) =>
    sockAlice.emit('message:send', { roomId: general.id, clientMessageId: cidMissed, content: '<p>missed while offline</p>' }, resolve)
  );
  assert.equal(ackMissed.ok, true);

  const missedRes = await fetch(`${API}/rooms/${general.id}/messages?after=${ack1.message.id}`, {
    headers: { Authorization: `Bearer ${bob.token}` },
  });
  const missedList = await missedRes.json();
  assert.ok(missedList.some((m) => m.id === ackMissed.message.id));

  sockAlice.disconnect();
  sockCharlie.disconnect();
  await prisma.$disconnect();
});
