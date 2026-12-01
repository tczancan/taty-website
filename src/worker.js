// Taty Premium Services website: static pages plus the contact form.
const LIVE_HOSTS = ['taty.com.au', 'www.taty.com.au'];
const SERVICES = ['homes', 'offices', 'medical', 'schools', 'other'];

function clean(v, max) {
  return String(v || '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max);
}

async function handleContact(request, env) {
  if (request.method !== 'POST') return new Response('Method not allowed', { status: 405, headers: { Allow: 'POST' } });
  let form;
  try { form = await request.formData(); } catch { return Response.redirect(new URL('/contact/', request.url), 303); }
  // Honeypot: real people never fill this hidden field.
  if (clean(form.get('website'), 200)) return Response.redirect(new URL('/contact/thanks/', request.url), 303);
  const msg = {
    service: SERVICES.includes(clean(form.get('service'), 20)) ? clean(form.get('service'), 20) : 'other',
    name: clean(form.get('name'), 120),
    email: clean(form.get('email'), 200),
    suburb: clean(form.get('suburb'), 120),
    organisation: clean(form.get('organisation'), 160),
    message: String(form.get('message') || '').trim().slice(0, 4000),
    news_consent: form.get('news') ? true : false,
    received: new Date().toISOString(),
    country: request.cf && request.cf.country || '',
  };
  const emailOk = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(msg.email);
  if (!msg.name || !emailOk || !msg.message) {
    return Response.redirect(new URL('/contact/?error=1&service=' + msg.service, request.url), 303);
  }
  const key = 'msg:' + msg.received + ':' + crypto.randomUUID().slice(0, 8);
  await env.MESSAGES.put(key, JSON.stringify(msg));
  return Response.redirect(new URL('/contact/thanks/', request.url), 303);
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    let res = url.pathname === '/api/contact' ? await handleContact(request, env) : await env.ASSETS.fetch(request);
    res = new Response(res.body, res);
    res.headers.set('X-Content-Type-Options', 'nosniff');
    res.headers.set('Referrer-Policy', 'strict-origin-when-cross-origin');
    // Keep test addresses out of Google until taty.com.au points here.
    if (!LIVE_HOSTS.includes(url.hostname)) res.headers.set('X-Robots-Tag', 'noindex, nofollow');
    return res;
  },
};
