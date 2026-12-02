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


const WORK = ['day-homes', 'evening-commercial', 'weekends'];
async function handleApply(request, env) {
  if (request.method !== 'POST') return new Response('Method not allowed', { status: 405, headers: { Allow: 'POST' } });
  let form;
  try { form = await request.formData(); } catch { return Response.redirect(new URL('/careers/', request.url), 303); }
  if (clean(form.get('website'), 200)) return Response.redirect(new URL('/careers/thanks/', request.url), 303);
  const pick = (k, allowed) => { const v = clean(form.get(k), 30); return allowed.includes(v) ? v : ''; };
  const app = {
    name: clean(form.get('name'), 120),
    email: clean(form.get('email'), 200),
    phone: clean(form.get('phone'), 40),
    suburb: clean(form.get('suburb'), 120),
    work: form.getAll('work').map(v => clean(v, 30)).filter(v => WORK.includes(v)),
    hours: pick('hours', ['under-15', '15-30', '30-plus']),
    right_to_work: pick('rtw', ['yes', 'no']),
    wwcc: pick('wwcc', ['yes', 'willing', 'no']),
    car: pick('car', ['yes', 'no']),
    experience: String(form.get('experience') || '').trim().slice(0, 3000),
    start: clean(form.get('start'), 120),
    consent: form.get('consent') ? true : false,
    received: new Date().toISOString(),
  };
  const emailOk = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(app.email);
  if (!app.name || !emailOk || !app.phone || !app.suburb || !app.hours || !app.right_to_work || !app.consent) {
    return Response.redirect(new URL('/careers/?error=1', request.url), 303);
  }
  const key = 'job:' + app.received + ':' + crypto.randomUUID().slice(0, 8);
  // Applications are kept for 12 months, as the form promises.
  await env.MESSAGES.put(key, JSON.stringify(app), { expirationTtl: 60 * 60 * 24 * 365 });
  return Response.redirect(new URL('/careers/thanks/', request.url), 303);
}


// Old Squarespace addresses, sent to the closest new page (permanent redirects).
const OLD_PATHS = {
  '/home': '/', '/cleaning': '/homes/', '/regular-cleaning': '/homes/', '/regular-cleaning-1': '/homes/',
  '/spring-cleaning': '/homes/', '/spring-cleaning-1': '/homes/', '/moving-inout': '/homes/', '/packunpack-moving': '/homes/',
  '/packing-unpacking': '/homes/', '/organising': '/homes/', '/organising-1': '/homes/', '/new-products-2': '/homes/',
  '/new-page-3-1-1': '/', '/large-image-1': '/', '/corporate-clients': '/offices/',
  '/join-our-team-1': '/careers/', '/join-our-cleaning-team': '/careers/', '/join-our-render-team': '/careers/',
  '/bookings': '/contact/', '/rendering-enquire': '/contact/', '/gift-vouchers': '/contact/', '/terms-and-conditions': '/contact/',
};
function oldRedirect(url) {
  const p = url.pathname.replace(/\/+$/, '').toLowerCase();
  if (OLD_PATHS[p]) return OLD_PATHS[p];
  const top = '/' + p.split('/')[1];
  if (p.split('/').length > 2 && OLD_PATHS[top]) return OLD_PATHS[top];
  return null;
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.hostname === 'www.taty.com.au') {
      url.hostname = 'taty.com.au';
      return Response.redirect(url.toString(), 301);
    }
    const moved = oldRedirect(url);
    if (moved) return Response.redirect(new URL(moved, url).toString(), 301);
    let res = url.pathname === '/api/contact' ? await handleContact(request, env)
      : url.pathname === '/api/apply' ? await handleApply(request, env)
      : await env.ASSETS.fetch(request);
    res = new Response(res.body, res);
    res.headers.set('X-Content-Type-Options', 'nosniff');
    res.headers.set('Referrer-Policy', 'strict-origin-when-cross-origin');
    // Keep test addresses out of Google until taty.com.au points here.
    if (!LIVE_HOSTS.includes(url.hostname)) res.headers.set('X-Robots-Tag', 'noindex, nofollow');
    return res;
  },
};
