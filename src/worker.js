// Taty Premium Services website: static pages plus the contact form.
const LIVE_HOSTS = ['taty.com.au', 'www.taty.com.au'];
const SERVICES = ['homes', 'offices', 'medical', 'schools', 'other'];

function clean(v, max) {
  return String(v || '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max);
}

async function handleContact(request, env, ctx) {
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
  ctx.waitUntil(emailsForContact(env, msg));
  return Response.redirect(new URL('/contact/thanks/', request.url), 303);
}


// ---------- Email (Cloudflare Email Sending) ----------
const FROM = { email: 'tatiana@taty.com.au', name: 'Taty Premium Services' };
const SERVICE_NAMES = { homes: 'Home cleaning', offices: 'Office cleaning', medical: 'Medical practice cleaning', schools: 'School and childcare cleaning', other: 'Other' };
const WORK_NAMES = { 'day-homes': 'Daytime home cleaning', 'evening-commercial': 'Evening commercial cleaning', weekends: 'Weekends' };
const esc = (v) => String(v ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
function shell(title, inner) {
  return `<!doctype html><html><body style="margin:0;background:#EFE6DA;font-family:Arial,sans-serif;color:#5A4F49">
<div style="max-width:560px;margin:0 auto;padding:32px 20px"><div style="background:#FFFDF9;border-radius:16px;padding:32px">
<p style="margin:0 0 4px;font-family:Georgia,serif;font-size:28px;color:#5A4F49">taty</p>
<p style="margin:0 0 24px;font-size:11px;letter-spacing:2px;text-transform:uppercase;color:#6B605A">premium services</p>
<h1 style="margin:0 0 16px;font-family:Georgia,serif;font-weight:normal;font-size:24px;color:#5A4F49">${esc(title)}</h1>
${inner}
</div><p style="margin:16px 0 0;font-size:12px;line-height:1.5;color:#6B605A;text-align:center">Taty Premium Services · ABN 51 616 723 481 · tatiana@taty.com.au · taty.com.au</p></div></body></html>`;
}
function rows(pairs) {
  return '<table style="width:100%;border-collapse:collapse;font-size:15px">' + pairs.filter(([, v]) => v !== '' && v != null).map(([k, v]) =>
    `<tr><td style="padding:8px 12px 8px 0;color:#6B605A;vertical-align:top;white-space:nowrap">${esc(k)}</td><td style="padding:8px 0;white-space:pre-wrap">${esc(v)}</td></tr>`).join('') + '</table>';
}
function alertTo(env) {
  return String(env.ALERT_TO || 'tatiana@taty.com.au').split(',').map((s) => s.trim()).filter(Boolean);
}
async function sendSafe(env, msg) {
  if (!env.EMAIL) return;
  try { await env.EMAIL.send(msg); } catch (e) { console.log('email failed', e && e.message); }
}
async function emailsForContact(env, m) {
  const service = SERVICE_NAMES[m.service] || 'Other';
  const pairs = [['Service', service], ['Name', m.name], ['Email', m.email], ['Suburb', m.suburb], ['Organisation', m.organisation], ['Message', m.message], ['News consent', m.news_consent ? 'Yes' : 'No'], ['Received', m.received]];
  const text = pairs.filter(([, v]) => v).map(([k, v]) => `${k}: ${v}`).join('\n');
  await sendSafe(env, { from: FROM, to: alertTo(env), replyTo: { email: m.email, name: m.name }, subject: `New enquiry: ${service} – ${m.name}`,
    html: shell('New website enquiry', '<p style="margin:0 0 16px;font-size:15px">Reply to this email to answer them directly.</p>' + rows(pairs)), text: 'New website enquiry. Reply to this email to answer them directly.\n\n' + text });
  const first = m.name.split(' ')[0];
  const ackText = `Hi ${first},\n\nThank you for contacting Taty Premium Services. We have received your message about ${service.toLowerCase()} and will reply by email within one business day.\n\nKind regards,\nTatiana Cardoso\nFounder, Taty Premium Services\ntaty.com.au`;
  await sendSafe(env, { from: FROM, to: { email: m.email, name: m.name }, replyTo: FROM, subject: 'Thanks for contacting Taty',
    html: shell(`Thank you, ${first}.`, `<p style="margin:0 0 14px;font-size:16px;line-height:1.6">We have received your message about ${esc(service.toLowerCase())} and will reply by email within one business day.</p><p style="margin:0 0 14px;font-size:16px;line-height:1.6">If anything is urgent, simply reply to this email.</p><p style="margin:24px 0 0;font-size:16px;line-height:1.6">Kind regards,<br>Tatiana Cardoso<br><span style="color:#6B605A">Founder, Taty Premium Services</span></p>`), text: ackText });
}
async function emailsForApply(env, a) {
  const work = a.work.map((w) => WORK_NAMES[w] || w).join(', ');
  const pairs = [['Name', a.name], ['Email', a.email], ['Mobile', a.phone], ['Suburb', a.suburb], ['Work wanted', work], ['Hours a week', a.hours], ['Right to work', a.right_to_work], ['WWCC', a.wwcc], ['Licence and car', a.car], ['Start', a.start], ['Experience', a.experience], ['Received', a.received]];
  const text = pairs.filter(([, v]) => v).map(([k, v]) => `${k}: ${v}`).join('\n');
  await sendSafe(env, { from: FROM, to: alertTo(env), replyTo: { email: a.email, name: a.name }, subject: `New job application: ${a.name} (${a.suburb})`,
    html: shell('New job application', '<p style="margin:0 0 16px;font-size:15px">Reply to this email to contact the applicant.</p>' + rows(pairs)), text: 'New job application.\n\n' + text });
  const first = a.name.split(' ')[0];
  await sendSafe(env, { from: FROM, to: { email: a.email, name: a.name }, replyTo: FROM, subject: 'Thanks for applying to Taty',
    html: shell(`Thank you, ${first}.`, `<p style="margin:0 0 14px;font-size:16px;line-height:1.6">We have received your application to work with Taty Premium Services. If your availability matches what we need, we will be in touch by phone or email.</p><p style="margin:24px 0 0;font-size:16px;line-height:1.6">Kind regards,<br>Taty Premium Services</p>`),
    text: `Hi ${first},\n\nWe have received your application to work with Taty Premium Services. If your availability matches what we need, we will be in touch by phone or email.\n\nKind regards,\nTaty Premium Services\ntaty.com.au` });
}

const WORK = ['day-homes', 'evening-commercial', 'weekends'];
async function handleApply(request, env, ctx) {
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
  ctx.waitUntil(emailsForApply(env, app));
  return Response.redirect(new URL('/careers/thanks/', request.url), 303);
}


// Old Squarespace addresses, sent to the closest new page (permanent redirects).
const OLD_PATHS = {
  '/home': '/', '/cleaning': '/homes/', '/regular-cleaning': '/homes/', '/regular-cleaning-1': '/homes/',
  '/spring-cleaning': '/homes/', '/spring-cleaning-1': '/homes/', '/moving-inout': '/homes/', '/packunpack-moving': '/homes/',
  '/packing-unpacking': '/homes/', '/organising': '/homes/', '/organising-1': '/homes/', '/new-products-2': '/homes/',
  '/new-page-3-1-1': '/', '/large-image-1': '/', '/corporate-clients': '/offices/',
  '/join-our-team-1': '/careers/', '/join-our-cleaning-team': '/careers/', '/join-our-render-team': '/careers/',
  '/bookings': '/contact/', '/rendering-enquire': '/contact/', '/gift-vouchers': '/contact/', '/terms-and-conditions': '/terms/',
};
function oldRedirect(url) {
  const p = url.pathname.replace(/\/+$/, '').toLowerCase();
  if (OLD_PATHS[p]) return OLD_PATHS[p];
  const top = '/' + p.split('/')[1];
  if (p.split('/').length > 2 && OLD_PATHS[top]) return OLD_PATHS[top];
  return null;
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (url.hostname === 'www.taty.com.au') {
      url.hostname = 'taty.com.au';
      return Response.redirect(url.toString(), 301);
    }
    const moved = oldRedirect(url);
    if (moved) return Response.redirect(new URL(moved, url).toString(), 301);
    let res = url.pathname === '/api/contact' ? await handleContact(request, env, ctx)
      : url.pathname === '/api/apply' ? await handleApply(request, env, ctx)
      : await env.ASSETS.fetch(request);
    res = new Response(res.body, res);
    res.headers.set('X-Content-Type-Options', 'nosniff');
    res.headers.set('Referrer-Policy', 'strict-origin-when-cross-origin');
    // Keep test addresses out of Google until taty.com.au points here.
    if (!LIVE_HOSTS.includes(url.hostname)) res.headers.set('X-Robots-Tag', 'noindex, nofollow');
    return res;
  },
};
