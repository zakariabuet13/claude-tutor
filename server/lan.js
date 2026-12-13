// LAN mode (--lan): which Host names are accepted and the access key for non-loopback clients.
import fs from 'node:fs';
import os from 'node:os';
import crypto from 'node:crypto';

const COOKIE_MAX_AGE = 30 * 24 * 60 * 60;

export function lanAddresses() {
  return Object.values(os.networkInterfaces())
    .flat()
    .filter((a) => a && !a.internal && a.family === 'IPv4')
    .map((a) => a.address);
}

// Checking Host keeps DNS-rebinding protection: only names that mean this machine pass.
export function allowedHost(host, lan = false) {
  const name = String(host || '').replace(/:\d+$/, '').toLowerCase();
  if (name === 'localhost' || name === '127.0.0.1') return true;
  if (!lan) return false;
  const own = os.hostname().toLowerCase();
  return name === own || name === `${own}.local` || lanAddresses().includes(name);
}

export function isLocal(req) {
  const addr = String(req.socket.remoteAddress || '').replace(/^::ffff:/, '');
  return addr === '::1' || addr.startsWith('127.');
}

const matches = (given, key) => {
  const a = Buffer.from(String(given));
  const b = Buffer.from(String(key || ''));
  return b.length > 0 && a.length === b.length && crypto.timingSafeEqual(a, b);
};

// Named per port: browsers share cookies across ports of one host.
const cookieName = (port) => `tutor_key_${port}`;

export function hasKey(req, key, port) {
  const prefix = `${cookieName(port)}=`;
  return String(req.headers.cookie || '')
    .split(';')
    .map((c) => c.trim())
    .some((c) => c.startsWith(prefix) && matches(c.slice(prefix.length), key));
}

// HTTP access decision: { action: 'allow' | 'deny' } or { action: 'set-cookie', cookie, location }.
export function gate(req, { key, port }) {
  if (isLocal(req)) return { action: 'allow' };
  const url = new URL(`http://tutor${req.url}`);
  if (matches(url.searchParams.get('key') ?? '', key)) {
    url.searchParams.delete('key');
    return {
      action: 'set-cookie',
      cookie: `${cookieName(port)}=${key}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${COOKIE_MAX_AGE}`,
      // A leading "//" would redirect to another host.
      location: url.pathname.replace(/^\/+/, '/') + url.search,
    };
  }
  return { action: hasKey(req, key, port) ? 'allow' : 'deny' };
}

// Persisted so bookmarks survive restarts; deleting the file revokes them.
export function loadKey(store) {
  const file = store.file('lan-key');
  try {
    const key = fs.readFileSync(file, 'utf8').trim();
    if (/^[A-Za-z0-9_-]{32,}$/.test(key)) return key;
  } catch {}
  const key = crypto.randomBytes(24).toString('base64url');
  store.ensure();
  fs.writeFileSync(file, `${key}\n`, { encoding: 'utf8', mode: 0o600 });
  return key;
}
