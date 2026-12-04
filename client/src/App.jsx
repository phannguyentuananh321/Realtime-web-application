import { useEffect, useRef, useState } from 'react';
import { io } from 'socket.io-client';
import DOMPurify from 'dompurify';
import { useEditor, EditorContent } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import Link from '@tiptap/extension-link';
import Underline from '@tiptap/extension-underline';

const API = `http://${window.location.hostname}:4000`;
const EMOJIS = ['😀', '😂', '❤️', '👍', '🔥', '🎉', '😢', '😮'];
const AVATAR_COLORS = ['#5865f2', '#23a55a', '#f0b232', '#f23f43', '#eb459e', '#00a8fc'];

function makeUuid() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    return (c === 'x' ? r : (r & 0x3) | 0x8).toString(16);
  });
}

function avatarColor(name = '') {
  let hash = 0;
  for (let i = 0; i < name.length; i++) hash = name.charCodeAt(i) + ((hash << 5) - hash);
  return AVATAR_COLORS[Math.abs(hash) % AVATAR_COLORS.length];
}

export default function App() {
  const [user, setUser] = useState(null);
  const [token, setToken] = useState(() => localStorage.getItem('token') || '');
  const [authMode, setAuthMode] = useState('login');
  const [form, setForm] = useState({ username: '', displayName: '', password: '' });
  const [authErr, setAuthErr] = useState('');

  const [rooms, setRooms] = useState([]);
  const [newRoom, setNewRoom] = useState('');
  const [currentRoom, setCurrentRoom] = useState(null);
  const [messages, setMessages] = useState([]);
  const [hasMore, setHasMore] = useState(true);
  const [connected, setConnected] = useState(false);

  const [pendingImage, setPendingImage] = useState(null);
  const [uploading, setUploading] = useState(false);
  const [uploadErr, setUploadErr] = useState('');
  const [sendErr, setSendErr] = useState('');
  const [showEmoji, setShowEmoji] = useState(false);
  const [lightboxSrc, setLightboxSrc] = useState(null);
  const [typingUsers, setTypingUsers] = useState({});
  const [editingId, setEditingId] = useState(null);
  const [editText, setEditText] = useState('');
  const [editErr, setEditErr] = useState('');
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [openMenuId, setOpenMenuId] = useState(null);

  const socketRef = useRef(null);
  const lastMsgIdRef = useRef(null);
  const fileInputRef = useRef(null);
  const bottomRef = useRef(null);
  const sendRef = useRef(null);
  const lastTypingEmitRef = useRef(0);

  const editor = useEditor({
    extensions: [StarterKit, Underline, Link.configure({ openOnClick: false })],
    content: '',
    editorProps: {
      handleKeyDown: (_view, event) => {
        if (event.key === 'Enter' && !event.shiftKey) {
          event.preventDefault();
          sendRef.current?.();
          return true;
        }
        return false;
      },
    },
    onUpdate: ({ editor: ed }) => {
      const socket = socketRef.current;
      if (!socket || !currentRoom) return;
      if (ed.getText().trim().length === 0) {
        socket.emit('typing:stop', currentRoom.id);
        lastTypingEmitRef.current = 0;
        return;
      }
      const now = Date.now();
      if (now - lastTypingEmitRef.current > 1500) {
        socket.emit('typing:start', currentRoom.id);
        lastTypingEmitRef.current = now;
      }
    },
  });

  useEffect(() => {
    const onEsc = (e) => { if (e.key === 'Escape') { setLightboxSrc(null); setOpenMenuId(null); } };
    const onOutsideClick = () => setOpenMenuId(null);
    window.addEventListener('keydown', onEsc);
    window.addEventListener('click', onOutsideClick);
    return () => {
      window.removeEventListener('keydown', onEsc);
      window.removeEventListener('click', onOutsideClick);
    };
  }, []);

  useEffect(() => {
    if (!token || user) return;
    fetch(`${API}/auth/me`, { headers: { Authorization: `Bearer ${token}` } })
      .then((r) => (r.ok ? r.json() : Promise.reject()))
      .then((d) => setUser(d.user))
      .catch(() => {
        localStorage.removeItem('token');
        setToken('');
      });
  }, [token, user]);

  useEffect(() => {
    if (!user?.id || !token) return;
    fetch(`${API}/rooms`, { headers: { Authorization: `Bearer ${token}` } })
      .then((r) => r.json())
      .then((list) => {
        setRooms(list);
        if (list.length && !currentRoom) setCurrentRoom(list[0]);
      });

    const socket = io(API, { auth: { token } });
    socketRef.current = socket;

    socket.on('connect', () => setConnected(true));
    socket.on('disconnect', () => setConnected(false));
    socket.on('room:created', (room) => {
      setRooms((prev) => (prev.some((r) => r.id === room.id) ? prev : [...prev, room]));
    });

    return () => {
      socket.disconnect();
      socketRef.current = null;
    };
  }, [user?.id, token]);

  useEffect(() => {
    const socket = socketRef.current;
    if (!socket || !currentRoom || !token) return;

    let cancelled = false;
    setTypingUsers({});
    socket.emit('room:join', currentRoom.id);

    fetch(`${API}/rooms/${currentRoom.id}/messages?limit=30`, {
      headers: { Authorization: `Bearer ${token}` },
    })
      .then((r) => r.json())
      .then((rows) => {
        if (cancelled) return;
        setMessages(rows);
        setHasMore(rows.length === 30);
        lastMsgIdRef.current = rows.length ? rows[rows.length - 1].id : null;
        setTimeout(() => bottomRef.current?.scrollIntoView({ behavior: 'auto' }), 50);
      });

    const onNewMessage = (msg) => {
      if (msg.roomId !== currentRoom.id) return;
      setMessages((prev) => {
        const idx = prev.findIndex((m) => m.clientMessageId === msg.clientMessageId);
        if (idx !== -1) {
          const next = [...prev];
          next[idx] = msg;
          return next;
        }
        return [...prev, msg];
      });
      lastMsgIdRef.current = msg.id;
      setTimeout(() => bottomRef.current?.scrollIntoView({ behavior: 'smooth' }), 30);
    };

    const onDeleted = ({ id, roomId }) => {
      if (roomId !== currentRoom.id) return;
      setMessages((prev) => prev.filter((m) => m.id !== id));
    };

    const onUpdated = (updated) => {
      if (updated.roomId !== currentRoom.id) return;
      setMessages((prev) => prev.map((m) => (m.id === updated.id ? updated : m)));
    };

    const onTyping = ({ roomId, userId, displayName, typing }) => {
      if (roomId !== currentRoom.id) return;
      setTypingUsers((prev) => {
        const next = { ...prev };
        if (typing) next[userId] = displayName;
        else delete next[userId];
        return next;
      });
    };

    const onReconnect = () => {
      socket.emit('room:join', currentRoom.id);
      if (!lastMsgIdRef.current) return;
      fetch(`${API}/rooms/${currentRoom.id}/messages?after=${lastMsgIdRef.current}`, {
        headers: { Authorization: `Bearer ${token}` },
      })
        .then((r) => r.json())
        .then((missed) => {
          if (!missed.length) return;
          setMessages((prev) => {
            const ids = new Set(prev.map((m) => m.id));
            return [...prev, ...missed.filter((m) => !ids.has(m.id))];
          });
          lastMsgIdRef.current = missed[missed.length - 1].id;
        });
    };

    socket.on('message:new', onNewMessage);
    socket.on('message:deleted', onDeleted);
    socket.on('message:updated', onUpdated);
    socket.on('typing:update', onTyping);
    socket.on('connect', onReconnect);

    return () => {
      cancelled = true;
      socket.off('message:new', onNewMessage);
      socket.off('message:deleted', onDeleted);
      socket.off('message:updated', onUpdated);
      socket.off('typing:update', onTyping);
      socket.off('connect', onReconnect);
      socket.emit('room:leave', currentRoom.id);
    };
  }, [currentRoom?.id, token]);

  async function handleAuth(e) {
    e.preventDefault();
    setAuthErr('');
    try {
      const endpoint = authMode === 'login' ? '/auth/login' : '/auth/register';
      const res = await fetch(`${API}${endpoint}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(form),
      });
      const data = await res.json();
      if (!res.ok) return setAuthErr(data.error || 'Lỗi xác thực');
      localStorage.setItem('token', data.token);
      setToken(data.token);
      setUser(data.user);
    } catch {
      setAuthErr('Không kết nối được tới máy chủ');
    }
  }

  async function handleCreateRoom(e) {
    e.preventDefault();
    if (!newRoom.trim()) return;
    const res = await fetch(`${API}/rooms`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ name: newRoom.trim() }),
    });
    if (res.ok) {
      const room = await res.json();
      setNewRoom('');
      setCurrentRoom(room);
    }
  }

  async function loadOlder() {
    if (!messages.length || !currentRoom) return;
    const res = await fetch(`${API}/rooms/${currentRoom.id}/messages?before=${messages[0].id}&limit=30`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    const older = await res.json();
    setHasMore(older.length === 30);
    if (older.length) setMessages((prev) => [...older, ...prev]);
  }

  async function handleFileSelect(e) {
    const file = e.target.files?.[0];
    if (!file) return;
    setUploadErr('');
    setUploading(true);
    try {
      const fd = new FormData();
      fd.append('image', file);
      const res = await fetch(`${API}/images`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
        body: fd,
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Upload thất bại');
      setPendingImage({ id: data.id, previewUrl: `${API}/images/${data.id}` });
    } catch (err) {
      setUploadErr(err.message);
    } finally {
      setUploading(false);
      e.target.value = '';
    }
  }

  function handleSend() {
    if (!editor || !currentRoom || !socketRef.current) return;
    setSendErr('');
    const html = editor.getHTML();
    const plain = editor.getText().trim();
    if (!plain && !pendingImage) {
      return setSendErr('Vui lòng nhập nội dung hoặc đính kèm ảnh');
    }

    const clientMessageId = makeUuid();
    const optimistic = {
      id: clientMessageId,
      clientMessageId,
      roomId: currentRoom.id,
      content: DOMPurify.sanitize(html),
      user,
      image: pendingImage ? { id: pendingImage.id } : null,
      createdAt: new Date().toISOString(),
      pending: true,
    };

    setMessages((prev) => [...prev, optimistic]);
    const imageIdToSend = pendingImage?.id || null;
    editor.commands.clearContent();
    setPendingImage(null);
    socketRef.current.emit('typing:stop', currentRoom.id);
    setTimeout(() => bottomRef.current?.scrollIntoView({ behavior: 'smooth' }), 30);

    socketRef.current.emit(
      'message:send',
      { roomId: currentRoom.id, clientMessageId, content: html, imageId: imageIdToSend },
      (ack) => {
        if (!ack?.ok) {
          setMessages((prev) =>
            prev.map((m) => (m.clientMessageId === clientMessageId ? { ...m, failed: true, pending: false, error: ack?.error } : m))
          );
        }
      }
    );
  }
  sendRef.current = handleSend;

  function startEdit(msg) {
    const tmp = document.createElement('div');
    tmp.innerHTML = msg.content || '';
    setEditingId(msg.id);
    setEditText(tmp.textContent || '');
    setEditErr('');
  }

  async function saveEdit(msgId) {
    setEditErr('');
    const html = `<p>${editText.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')}</p>`;
    const res = await fetch(`${API}/messages/${msgId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ content: html }),
    });
    const data = await res.json();
    if (!res.ok) return setEditErr(data.error || 'Lỗi cập nhật');
    setEditingId(null);
  }

  if (!user) {
    return (
      <div className="auth-wrap">
        <form className="auth-card" onSubmit={handleAuth}>
          <h2>{authMode === 'login' ? 'Chào mừng trở lại!' : 'Tạo tài khoản'}</h2>
          <input placeholder="Username (vd: demo)" value={form.username} onChange={(e) => setForm({ ...form, username: e.target.value })} required />
          {authMode === 'register' && (
            <input placeholder="Tên hiển thị" value={form.displayName} onChange={(e) => setForm({ ...form, displayName: e.target.value })} required />
          )}
          <input type="password" placeholder="Mật khẩu (demo: 123456)" value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} required />
          {authErr && <div className="error-bar">{authErr}</div>}
          <button className="btn" type="submit">{authMode === 'login' ? 'Đăng nhập' : 'Đăng ký'}</button>
          <button type="button" className="btn btn-ghost" onClick={() => setAuthMode(authMode === 'login' ? 'register' : 'login')}>
            {authMode === 'login' ? 'Chưa có tài khoản? Đăng ký' : 'Đã có tài khoản? Đăng nhập'}
          </button>
        </form>
      </div>
    );
  }

  const typingNames = Object.values(typingUsers);

  return (
    <div className="app-layout">
      {sidebarOpen && <div className="sidebar-backdrop" onClick={() => setSidebarOpen(false)} />}
      <aside className={`sidebar ${sidebarOpen ? 'open' : ''}`}>
        <div className="sidebar-header">Record</div>
        <div className="section-label">Kênh chat</div>
        <div className="room-list">
          {rooms.map((r) => (
            <button
              key={r.id}
              className={`room-item ${currentRoom?.id === r.id ? 'active' : ''}`}
              onClick={() => { setCurrentRoom(r); setSidebarOpen(false); }}
            >
              <span style={{ color: '#80848e' }}>#</span> {r.name}
            </button>
          ))}
        </div>
        <form className="room-create" onSubmit={handleCreateRoom}>
          <input placeholder="Tạo kênh mới..." value={newRoom} onChange={(e) => setNewRoom(e.target.value)} />
          <button className="btn" type="submit">+</button>
        </form>
        <div className="user-panel">
          <div className="avatar" style={{ background: avatarColor(user.displayName) }}>
            {user.displayName[0]?.toUpperCase()}
          </div>
          <div className="user-info">
            <strong>{user.displayName}</strong>
            <div className="user-status" style={{ color: connected ? '#23a55a' : '#f23f43' }}>
              <span className={`status-dot ${connected ? 'online' : 'offline'}`} />
              {connected ? 'Trực tuyến' : 'Mất kết nối'}
            </div>
          </div>
          <button className="btn btn-ghost" style={{ padding: '4px 8px', fontSize: 11 }} onClick={() => { localStorage.removeItem('token'); setToken(''); setUser(null); setCurrentRoom(null); setMessages([]); }}>
            Thoát
          </button>
        </div>
      </aside>

      <main className="chat-main">
        <header className="chat-header">
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <button type="button" className="menu-btn" onClick={() => setSidebarOpen((v) => !v)} aria-label="Mở danh sách kênh">☰</button>
            <h3><span style={{ color: '#80848e' }}>#</span> {currentRoom?.name || '...'}</h3>
          </div>
          {hasMore && <button className="btn btn-ghost" onClick={loadOlder}>Tải tin cũ hơn</button>}
        </header>

        <div className="messages">
          {messages.map((m) => {
            const name = m.user?.displayName || 'User';
            return (
              <div key={m.id} className="msg">
                <div className="avatar" style={{ background: avatarColor(name), marginTop: 2 }}>
                  {name[0]?.toUpperCase()}
                </div>
                <div className="msg-content">
                  <div className="msg-meta">
                    <strong>{name}</strong>
                    <span>{new Date(m.createdAt).toLocaleTimeString()}</span>
                    {m.editedAt && <span style={{ fontStyle: 'italic' }}>(đã chỉnh sửa)</span>}
                    {m.pending && <span style={{ color: '#f0b232' }}>Đang gửi...</span>}
                    {m.failed && <span style={{ color: '#f23f43' }}>Lỗi: {m.error}</span>}
                  </div>
                  {editingId === m.id ? (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginTop: 4 }}>
                      <input
                        autoFocus
                        value={editText}
                        onChange={(e) => setEditText(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') saveEdit(m.id);
                          if (e.key === 'Escape') setEditingId(null);
                        }}
                        style={{ padding: '7px 10px', borderRadius: 6, border: '1px solid #5865f2', background: '#1e1f22', color: '#f2f3f5', fontSize: 14, outline: 'none' }}
                      />
                      {editErr && <div className="error-bar">{editErr}</div>}
                      <div style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 11, color: '#949ba4' }}>
                        <span>Enter để lưu · Esc để hủy</span>
                        <button type="button" className="btn" style={{ padding: '3px 10px', fontSize: 12 }} onClick={() => saveEdit(m.id)}>Lưu</button>
                        <button type="button" className="btn btn-ghost" style={{ padding: '3px 10px', fontSize: 12 }} onClick={() => setEditingId(null)}>Hủy</button>
                      </div>
                    </div>
                  ) : (
                    m.content && <div className="msg-body" dangerouslySetInnerHTML={{ __html: DOMPurify.sanitize(m.content) }} />
                  )}
                  {m.image && (
                    <img
                      className="msg-img"
                      src={`${API}/images/${m.image.id}`}
                      alt="attachment"
                      onClick={() => setLightboxSrc(`${API}/images/${m.image.id}`)}
                    />
                  )}
                </div>
                {m.user?.id === user.id && !m.pending && !m.failed && (
                  <div className="msg-menu-wrap" onClick={(e) => e.stopPropagation()}>
                    <button
                      type="button"
                      className="msg-more-btn"
                      aria-label="Tùy chọn tin nhắn"
                      onClick={() => setOpenMenuId((cur) => (cur === m.id ? null : m.id))}
                    >
                      ⋯
                    </button>
                    {openMenuId === m.id && (
                      <div className="msg-menu">
                        <button type="button" onClick={() => { setOpenMenuId(null); startEdit(m); }}>
                          ✏️ Sửa
                        </button>
                        <button
                          type="button"
                          className="danger"
                          onClick={() => {
                            setOpenMenuId(null);
                            fetch(`${API}/messages/${m.id}`, { method: 'DELETE', headers: { Authorization: `Bearer ${token}` } });
                          }}
                        >
                          🗑️ Xóa
                        </button>
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })}
          <div ref={bottomRef} />
        </div>

        <div className="typing-bar">
          {typingNames.length > 0 && `${typingNames.join(', ')} đang soạn tin...`}
        </div>

        <div className="composer">
          {editor && (
            <div className="toolbar">
              <button type="button" className={editor.isActive('bold') ? 'active' : ''} onClick={() => editor.chain().focus().toggleBold().run()}><b>B</b></button>
              <button type="button" className={editor.isActive('italic') ? 'active' : ''} onClick={() => editor.chain().focus().toggleItalic().run()}><i>I</i></button>
              <button type="button" className={editor.isActive('underline') ? 'active' : ''} onClick={() => editor.chain().focus().toggleUnderline().run()}><u>U</u></button>
              <button type="button" className={editor.isActive('strike') ? 'active' : ''} onClick={() => editor.chain().focus().toggleStrike().run()}><s>S</s></button>
              <button type="button" className={editor.isActive('code') ? 'active' : ''} onClick={() => editor.chain().focus().toggleCode().run()}>Code</button>
              <button type="button" className={editor.isActive('bulletList') ? 'active' : ''} onClick={() => editor.chain().focus().toggleBulletList().run()}>List</button>
              <button type="button" onClick={() => { const url = prompt('Nhập URL (https://...)'); if (url) editor.chain().focus().setLink({ href: url }).run(); }}>Link</button>
              <button type="button" onClick={() => setShowEmoji((v) => !v)}>😊</button>
              <button type="button" disabled={uploading} onClick={() => fileInputRef.current?.click()}>{uploading ? 'Đang tải...' : '📷 Ảnh'}</button>
              <input ref={fileInputRef} type="file" accept="image/*" hidden onChange={handleFileSelect} />
            </div>
          )}

          {showEmoji && (
            <div className="emoji-pop">
              {EMOJIS.map((em) => (
                <button key={em} type="button" onClick={() => { editor?.chain().focus().insertContent(em).run(); setShowEmoji(false); }}>
                  {em}
                </button>
              ))}
            </div>
          )}

          {pendingImage && (
            <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
              <img src={pendingImage.previewUrl} alt="preview" style={{ height: 60, borderRadius: 6 }} />
              <button type="button" className="btn btn-ghost" onClick={() => setPendingImage(null)}>Xóa ảnh</button>
            </div>
          )}

          {uploadErr && <div className="error-bar">Lỗi upload: {uploadErr}</div>}
          {sendErr && <div className="error-bar">{sendErr}</div>}

          <EditorContent editor={editor} />
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span style={{ fontSize: 11, color: '#949ba4' }}>Enter để gửi · Shift+Enter xuống dòng</span>
            <button className="btn" type="button" onClick={handleSend} disabled={uploading}>Gửi</button>
          </div>
        </div>
      </main>

      {lightboxSrc && (
        <div className="lightbox" onClick={() => setLightboxSrc(null)}>
          <img src={lightboxSrc} alt="zoom" />
        </div>
      )}
    </div>
  );
}
