const express = require('express');
const http = require('http');
const path = require('path');
const { Server } = require('socket.io');
const QRCode = require('qrcode');

const app = express();
const server = http.createServer(app);
const io = new Server(server, { cors: { origin: '*' } });

const PORT = process.env.PORT || 3000;
const API_KEY = process.env.YOUTUBE_API_KEY;

app.get('/', (req, res) => res.sendFile(path.join(__dirname, 'public', 'tv.html')));
app.use(express.static(path.join(__dirname, 'public')));

const rooms = {};
function getRoom(id) {
  if (!rooms[id]) rooms[id] = { queue: [], current: null, volume: 80, paused: false };
  return rooms[id];
}
function broadcast(id) {
  const r = getRoom(id);
  io.to(id).emit('state', { queue: r.queue, current: r.current, volume: r.volume, paused: r.paused });
}
function nextSong(id) {
  const r = getRoom(id);
  r.current = r.queue.shift() || null;
  r.paused = false;
  broadcast(id);
}

const cache = new Map();

async function ytSearch(q, max) {
  const key = q + '|' + max;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.t < 6 * 3600 * 1000) return hit.data;

  const params = new URLSearchParams({
    part: 'snippet', type: 'video', videoEmbeddable: 'true',
    maxResults: String(max), q, regionCode: 'TH', relevanceLanguage: 'th', key: API_KEY
  });
  const res = await fetch('https://www.googleapis.com/youtube/v3/search?' + params);
  if (!res.ok) throw new Error('YouTube API error ' + res.status);
  const json = await res.json();
  const data = (json.items || []).map(it => ({
    videoId: it.id.videoId,
    title: it.snippet.title.replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>'),
    channel: it.snippet.channelTitle,
    thumb: it.snippet.thumbnails.medium.url
  }));
  cache.set(key, { t: Date.now(), data });
  return data;
}

app.get('/api/search', async (req, res) => {
  if (!API_KEY) return res.status(500).json({ error: 'ยังไม่ได้ตั้งค่า YOUTUBE_API_KEY' });
  const q = String(req.query.q || '').trim().slice(0, 100);
  if (!q) return res.json([]);
  try {
    res.json(await ytSearch(q, 20));
  } catch (e) {
    res.status(500).json({ error: 'ค้นหาไม่สำเร็จ: ' + e.message });
  }
});

app.get('/api/qr', async (req, res) => {
  const room = String(req.query.room || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  const base = process.env.PUBLIC_URL ||
    `${req.headers['x-forwarded-proto'] || req.protocol}://${req.get('host')}`;
  const url = `${base}/remote.html?room=${room}`;
  const qr = await QRCode.toDataURL(url, { width: 400, margin: 1 });
  res.json({ url, qr });
});

io.on('connection', socket => {
  let roomId = null;
  const room = () => (roomId ? getRoom(roomId) : null);

  socket.on('join', data => {
    roomId = String((data && data.room) || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8);
    if (!roomId) return;
    socket.join(roomId);
    if (data.role === 'tv') socket.join(roomId + ':tv');
    broadcast(roomId);
  });

  socket.on('add', song => {
    const r = room();
    if (!r || !song || !song.videoId || r.queue.length >= 100) return;
    r.queue.push({
      id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
      videoId: String(song.videoId),
      title: String(song.title || '').slice(0, 200),
      thumb: String(song.thumb || ''),
      by: String(song.by || '').slice(0, 30)
    });
    if (!r.current) nextSong(roomId); else broadcast(roomId);
  });

  socket.on('remove', id => {
    const r = room(); if (!r) return;
    r.queue = r.queue.filter(s => s.id !== id);
    broadcast(roomId);
  });

  socket.on('top', id => {
    const r = room(); if (!r) return;
    const i = r.queue.findIndex(s => s.id === id);
    if (i > 0) r.queue.unshift(r.queue.splice(i, 1)[0]);
    broadcast(roomId);
  });

  socket.on('skip', () => { if (room()) nextSong(roomId); });

  socket.on('ended', songId => {
    const r = room();
    if (r && r.current && r.current.id === songId) nextSong(roomId);
  });

  socket.on('pause', () => {
    const r = room(); if (!r) return;
    r.paused = !r.paused; broadcast(roomId);
  });

  socket.on('volume', delta => {
    const r = room(); if (!r) return;
    r.volume = Math.max(0, Math.min(100, r.volume + (Number(delta) || 0)));
    broadcast(roomId);
  });

  socket.on('restart', () => { if (roomId) io.to(roomId + ':tv').emit('restart'); });

  socket.on('videoError', songId => {
    const r = room();
    if (!r || !r.current || r.current.id !== songId) return;
    io.to(roomId).emit('toast', 'คลิปนี้เล่นไม่ได้ ข้ามไปเพลงถัดไป');
    nextSong(roomId);
  });
});

server.listen(PORT, () => console.log('คาราโอเกะพร้อมใช้งานที่พอร์ต ' + PORT));
