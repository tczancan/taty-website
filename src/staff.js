// Taty staff app: an installable mobile web app served only on the staff host
// (staff.taty.com.au). Cloudflare Access sits in front of that host and signs
// every request; this file checks that signature again, so the app and its data
// can never be reached through taty.com.au or the workers.dev address.
//
// Settings (wrangler vars):
//   STAFF_HOST           e.g. "staff.taty.com.au"
//   ACCESS_TEAM_DOMAIN   e.g. "taty.cloudflareaccess.com"
//   ACCESS_AUD           the Access application's audience tag
// Until all three are set, the staff host answers "not switched on yet".
//
// KV keys (namespace MESSAGES, shared with the website):
//   staff:people         { "<email>": { "name": "...", "role": "office" | "team" } }
//                        Anyone Access lets in but not listed here gets "team".
//   staff:feed           written daily by Claude: { updated, followups: [...], reviews: [...] }
//   staff:notices        [{ id, text, by, at }] posted from the app by office staff
//   st:<msg key>         enquiry progress: { status, note, by, at }
//   msg:* / job:*        website enquiries and job applications (read only here)
import APP_HTML from './staff/index.html';

const STATUSES = ['new', 'contacted', 'walkthrough', 'quoted', 'won', 'lost'];
const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'X-Robots-Tag': 'noindex, nofollow',
  'X-Frame-Options': 'DENY',
  'Cache-Control': 'no-store',
  'Content-Security-Policy': "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
};

export function isStaffHost(env, url) {
  return !!env.STAFF_HOST && url.hostname === env.STAFF_HOST;
}

function respond(body, init = {}) {
  const res = new Response(body, init);
  for (const [k, v] of Object.entries(SECURITY_HEADERS)) if (!res.headers.has(k)) res.headers.set(k, v);
  return res;
}
const json = (data, status = 200) => respond(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json; charset=utf-8' } });
const clean = (v, max) => String(v ?? '').replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, ' ').trim().slice(0, max);

// ---------- Cloudflare Access token check ----------
let certCache = { at: 0, keys: null };
function b64urlBytes(s) {
  s = s.replace(/-/g, '+').replace(/_/g, '/');
  while (s.length % 4) s += '=';
  return Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
}
const b64urlJson = (s) => JSON.parse(new TextDecoder().decode(b64urlBytes(s)));
async function accessKeys(env, force) {
  if (!force && certCache.keys && Date.now() - certCache.at < 3600_000) return certCache.keys;
  const r = await fetch(`https://${env.ACCESS_TEAM_DOMAIN}/cdn-cgi/access/certs`);
  if (!r.ok) throw new Error('certs ' + r.status);
  const { keys } = await r.json();
  certCache = { at: Date.now(), keys };
  return keys;
}
export async function verifyAccess(request, env) {
  const token = request.headers.get('Cf-Access-Jwt-Assertion');
  if (!token) return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  let header, payload;
  try { header = b64urlJson(parts[0]); payload = b64urlJson(parts[1]); } catch { return null; }
  if (header.alg !== 'RS256') return null;
  let keys = await accessKeys(env, false);
  let jwk = keys.find((k) => k.kid === header.kid);
  if (!jwk) { keys = await accessKeys(env, true); jwk = keys.find((k) => k.kid === header.kid); }
  if (!jwk) return null;
  const key = await crypto.subtle.importKey('jwk', jwk, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
  const ok = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, b64urlBytes(parts[2]), new TextEncoder().encode(parts[0] + '.' + parts[1]));
  if (!ok) return null;
  const now = Math.floor(Date.now() / 1000);
  const aud = Array.isArray(payload.aud) ? payload.aud : [payload.aud];
  if (!aud.includes(env.ACCESS_AUD)) return null;
  if (payload.iss !== `https://${env.ACCESS_TEAM_DOMAIN}`) return null;
  if (!payload.exp || payload.exp < now || (payload.nbf && payload.nbf > now + 60)) return null;
  if (!payload.email) return null;
  return String(payload.email).toLowerCase();
}

async function readJson(env, key, fallback) {
  try { const v = await env.MESSAGES.get(key); return v ? JSON.parse(v) : fallback; } catch { return fallback; }
}
async function whoIs(env, email) {
  const people = await readJson(env, 'staff:people', {});
  const p = people[email] || {};
  return { email, name: clean(p.name, 80) || email.split('@')[0], role: p.role === 'office' ? 'office' : 'team' };
}

// Newest first: keys hold the ISO time after the prefix.
async function listNewest(env, prefix, limit) {
  const names = [];
  let cursor;
  do {
    const page = await env.MESSAGES.list({ prefix, cursor, limit: 1000 });
    names.push(...page.keys.map((k) => k.name));
    cursor = page.list_complete ? null : page.cursor;
  } while (cursor && names.length < 5000);
  names.sort().reverse();
  return names.slice(0, limit);
}

async function enquiries(env) {
  const keys = await listNewest(env, 'msg:', 60);
  return Promise.all(keys.map(async (key) => {
    const [m, st] = await Promise.all([readJson(env, key, {}), readJson(env, 'st:' + key, null)]);
    return {
      key, received: m.received, service: m.service, name: m.name, email: m.email, phone: (m.details || {}).phone || '',
      suburb: m.suburb, organisation: m.organisation, details: m.details || {}, message: m.message,
      status: st && STATUSES.includes(st.status) ? st.status : 'new', note: st ? st.note || '' : '', updatedBy: st ? st.by : '', updatedAt: st ? st.at : '',
    };
  }));
}
async function applications(env) {
  const keys = await listNewest(env, 'job:', 40);
  return Promise.all(keys.map(async (key) => {
    const a = await readJson(env, key, {});
    return { key, received: a.received, name: a.name, email: a.email, phone: a.phone, suburb: a.suburb, work: a.work || [], hours: a.hours,
      right_to_work: a.right_to_work, wwcc: a.wwcc, car: a.car, start: a.start, experience: a.experience };
  }));
}

function sameOrigin(request, url) {
  const origin = request.headers.get('Origin');
  return origin === url.origin && (request.headers.get('Content-Type') || '').startsWith('application/json');
}

const MANIFEST = {
  name: 'Taty Staff', short_name: 'Taty Staff', start_url: '/', scope: '/', display: 'standalone',
  background_color: '#FFFDF9', theme_color: '#5A4F49',
  icons: [{ src: '/assets/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' }],
};
const SERVICE_WORKER = `// Taty Staff: keeps the app shell for a quick start; data always comes fresh.
const SHELL = 'taty-staff-v1';
self.addEventListener('install', (e) => { self.skipWaiting(); });
self.addEventListener('activate', (e) => { e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== SHELL).map((k) => caches.delete(k)))).then(() => self.clients.claim())); });
self.addEventListener('fetch', (e) => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== location.origin || u.pathname.startsWith('/api/')) return;
  e.respondWith(fetch(e.request).then((r) => { if (r.ok && r.type === 'basic') { const c = r.clone(); caches.open(SHELL).then((s) => s.put(e.request, c)); } return r; })
    .catch(() => caches.match(e.request)));
});`;

export async function handleStaff(request, env) {
  const url = new URL(request.url);
  if (!env.ACCESS_TEAM_DOMAIN || !env.ACCESS_AUD) {
    return respond('The Taty staff app is not switched on yet.', { status: 503, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
  }
  let email = null;
  try { email = await verifyAccess(request, env); } catch (e) { console.log('access check failed', e && e.message); }
  if (!email) return respond('Please sign in through the Taty staff login.', { status: 403, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });

  const p = url.pathname;
  // Shared files the app needs (logo, icon). Only these, nothing else from the website.
  if (p === '/assets/logo.png' || p === '/assets/icon-192.png') {
    const r = await env.ASSETS.fetch(new Request(new URL(p, 'https://assets.local'), request));
    const res = respond(r.body, r);
    res.headers.set('Cache-Control', 'private, max-age=86400');
    return res;
  }
  if (p === '/manifest.webmanifest') return respond(JSON.stringify(MANIFEST), { headers: { 'Content-Type': 'application/manifest+json' } });
  if (p === '/sw.js') return respond(SERVICE_WORKER, { headers: { 'Content-Type': 'text/javascript; charset=utf-8' } });

  if (p.startsWith('/api/')) {
    const me = await whoIs(env, email);
    const office = me.role === 'office';
    if (request.method === 'GET') {
      if (p === '/api/me') return json(me);
      if (p === '/api/notices') return json(await readJson(env, 'staff:notices', []));
      if (!office) return json({ error: 'Not available for your role' }, 403);
      if (p === '/api/enquiries') return json(await enquiries(env));
      if (p === '/api/applications') return json(await applications(env));
      if (p === '/api/feed') return json(await readJson(env, 'staff:feed', { updated: null, followups: [], reviews: [] }));
      return json({ error: 'Not found' }, 404);
    }
    if (request.method === 'POST') {
      if (!sameOrigin(request, url)) return json({ error: 'Bad request' }, 400);
      if (!office) return json({ error: 'Not available for your role' }, 403);
      let body;
      try { body = await request.json(); } catch { return json({ error: 'Bad request' }, 400); }
      if (p === '/api/enquiries/status') {
        const key = clean(body.key, 120);
        if (!/^msg:[0-9T:.\-Z]+:[0-9a-f]{8}$/.test(key) || !STATUSES.includes(body.status)) return json({ error: 'Bad request' }, 400);
        if (!(await env.MESSAGES.get(key))) return json({ error: 'Not found' }, 404);
        const st = { status: body.status, note: clean(body.note, 1000), by: me.name, at: new Date().toISOString() };
        await env.MESSAGES.put('st:' + key, JSON.stringify(st));
        return json(st);
      }
      if (p === '/api/notices') {
        const list = await readJson(env, 'staff:notices', []);
        if (body.remove) {
          const next = list.filter((n) => n.id !== body.remove);
          await env.MESSAGES.put('staff:notices', JSON.stringify(next));
          return json(next);
        }
        const text = clean(body.text, 600);
        if (!text) return json({ error: 'Empty notice' }, 400);
        const next = [{ id: crypto.randomUUID().slice(0, 8), text, by: me.name, at: new Date().toISOString() }, ...list].slice(0, 20);
        await env.MESSAGES.put('staff:notices', JSON.stringify(next));
        return json(next);
      }
      return json({ error: 'Not found' }, 404);
    }
    return json({ error: 'Method not allowed' }, 405);
  }
  if (request.method !== 'GET') return respond('Method not allowed', { status: 405 });
  return respond(APP_HTML, { headers: { 'Content-Type': 'text/html; charset=utf-8' } });
}
