// Karaoke room server. Needs Node 18+. No packages to install.
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PORT = process.env.PORT || 3000;
const API_KEY = process.env.YT_API_KEY || '';
const MAX_PEOPLE = 5;
const AWAY_MS = 2 * 60 * 1000; // a seat is held this long after a phone disconnects
const rooms = new Map();

const newId = () => crypto.randomBytes(8).toString('hex');
function newCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let code;
  do code = Array.from({ length: 5 }, () => chars[crypto.randomInt(chars.length)]).join('');
  while (rooms.has(code));
  return code;
}
const cleanName = n => String(n || '').trim().slice(0, 20) || 'Singer';

function snapshot(room) {
  return {
    code: room.code, host: room.host, current: room.current, queue: room.queue,
    paused: room.paused, position: room.position,
    age: (Date.now() - room.positionAt) / 1000,
    people: [...room.people].map(([id, p]) => ({ id: p.publicId, name: p.name, online: !!p.stream, host: id === room.host }))
  };
}
function broadcast(room) {
  const state = snapshot(room);
  for (const [id, p] of room.people) {
    if (!p.stream) continue;
    const mine = { ...state, host: undefined, isHost: id === room.host, me: p.publicId };
    p.stream.write(`data: ${JSON.stringify(mine)}\n\n`);
  }
}
function addPerson(room, name) {
  const id = newId(); // private key, never shown to other people
  room.people.set(id, { publicId: newId(), name: cleanName(name), stream: null, lastSeen: Date.now() });
  return id;
}
function removePerson(room, id) {
  room.people.delete(id);
  if (!room.people.size) return rooms.delete(room.code);
  if (room.host === id) room.host = room.people.keys().next().value;
  broadcast(room);
}
function playNext(room) {
  room.current = room.queue.shift() || null;
  room.paused = false; room.position = 0; room.positionAt = Date.now();
}

function send(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
}
function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', c => { data += c; if (data.length > 5000) req.destroy(); });
    req.on('end', () => { try { resolve(JSON.parse(data || '{}')); } catch (e) { reject(e); } });
  });
}
const decode = s => s.replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, '&');

async function search(q) {
  const url = 'https://www.googleapis.com/youtube/v3/search?' + new URLSearchParams({
    part: 'snippet', type: 'video', videoEmbeddable: 'true', maxResults: '8',
    q: q + ' karaoke', key: API_KEY
  });
  const r = await fetch(url);
  if (!r.ok) throw new Error('YouTube search failed (check the API key or daily limit)');
  return (await r.json()).items.map(i => ({
    videoId: i.id.videoId, title: decode(i.snippet.title), thumb: i.snippet.thumbnails.default.url
  }));
}
async function titleFor(videoId) {
  try {
    const r = await fetch('https://www.youtube.com/oembed?format=json&url=https://youtu.be/' + videoId,
      { signal: AbortSignal.timeout(4000) });
    if (r.ok) return (await r.json()).title;
  } catch {}
  return 'YouTube video ' + videoId;
}

const FILES = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/manifest.json': ['manifest.json', 'application/manifest+json']
};

async function handle(req, res) {
  const url = new URL(req.url, 'http://x');

  if (req.method === 'GET' && FILES[url.pathname]) {
    const [file, type] = FILES[url.pathname];
    res.writeHead(200, { 'Content-Type': type, 'Referrer-Policy': 'strict-origin-when-cross-origin' });
    return res.end(fs.readFileSync(path.join(__dirname, 'public', file)));
  }

  if (req.method === 'GET' && url.pathname === '/api/events') {
    const room = rooms.get(url.searchParams.get('code'));
    const person = room?.people.get(url.searchParams.get('id'));
    if (!person) return send(res, 404, { error: 'Room not found' });
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', 'X-Accel-Buffering': 'no' });
    person.stream?.end();
    person.stream = res;
    req.on('close', () => {
      if (person.stream === res) { person.stream = null; person.lastSeen = Date.now(); broadcast(room); }
    });
    return broadcast(room);
  }

  if (req.method === 'GET' && url.pathname === '/api/search') {
    const room = rooms.get(url.searchParams.get('code'));
    if (!room?.people.has(url.searchParams.get('id'))) return send(res, 403, { error: 'Join a room first' });
    if (!API_KEY) return send(res, 400, { error: 'Search is off (no API key). Paste a YouTube link instead.' });
    return send(res, 200, { results: await search(url.searchParams.get('q') || '') });
  }

  if (req.method !== 'POST') return send(res, 404, { error: 'Not found' });
  const b = await readBody(req);

  if (url.pathname === '/api/create') {
    const code = newCode();
    const room = { code, people: new Map(), queue: [], current: null, paused: false, position: 0, positionAt: Date.now() };
    rooms.set(code, room);
    room.host = addPerson(room, b.name);
    return send(res, 200, { code, id: room.host });
  }
  if (url.pathname === '/api/join') {
    const room = rooms.get(String(b.code || '').toUpperCase().trim());
    if (!room) return send(res, 404, { error: 'No room with that code' });
    if (room.people.size >= MAX_PEOPLE) return send(res, 409, { error: 'Room is full (5 people)' });
    const id = addPerson(room, b.name);
    broadcast(room);
    return send(res, 200, { code: room.code, id });
  }

  if (url.pathname === '/api/action') {
    const room = rooms.get(b.code);
    const person = room?.people.get(b.id);
    if (!person) return send(res, 404, { error: 'Room not found' });
    const isHost = room.host === b.id;

    if (b.type === 'add') {
      if (!/^[\w-]{11}$/.test(b.videoId)) return send(res, 400, { error: 'That is not a YouTube video' });
      if (room.queue.length >= 50) return send(res, 409, { error: 'Queue is full' });
      const title = b.title ? String(b.title).slice(0, 150) : await titleFor(b.videoId);
      room.queue.push({ key: newId(), videoId: b.videoId, title, singer: person.name });
      if (!room.current) playNext(room);
    } else if (b.type === 'remove') {
      room.queue = room.queue.filter(s => s.key !== b.key);
    } else if (b.type === 'next') {
      // the key check stops a double tap from skipping two songs
      if (room.current?.key === b.key) playNext(room);
    } else if (b.type === 'sync' && isHost) {
      if (room.current?.key !== b.key) return send(res, 200, {});
      room.position = Number(b.position) || 0; room.paused = !!b.paused; room.positionAt = Date.now();
    } else if (b.type === 'leave') {
      person.stream?.end(); person.stream = null;
      removePerson(room, b.id);
      return send(res, 200, {});
    }
    broadcast(room);
    return send(res, 200, {});
  }
  send(res, 404, { error: 'Not found' });
}

http.createServer((req, res) => {
  handle(req, res).catch(e => {
    console.error(e.message);
    if (!res.headersSent) send(res, 500, { error: e.message });
  });
}).listen(PORT, () => console.log(`Karaoke running on http://localhost:${PORT}`));

setInterval(() => {
  for (const room of rooms.values()) {
    for (const [id, p] of room.people) {
      if (!p.stream && Date.now() - p.lastSeen > AWAY_MS) removePerson(room, id);
      else p.stream?.write(': ping\n\n');
    }
  }
}, 20000);
