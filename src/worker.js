import { EmailMessage } from 'cloudflare:email';
import { isStaffHost, handleStaff } from './staff.js';
// Taty Premium Services website: static pages plus the contact form.
const LIVE_HOSTS = ['taty.com.au', 'www.taty.com.au'];
const DETAIL_LABELS = {
  phone: 'Phone', bedrooms: 'Bedrooms', bathrooms: 'Bathrooms', frequency: 'How often', days: 'Preferred days', pets: 'Pets', equipment: 'Own equipment set',
  practice_type: 'Type of practice', school_type: 'Type of site', rooms: 'Rooms', area: 'Floor area (m²)', desks: 'Desks', amenities: 'Kitchens and bathrooms',
  children: 'Children', nights: 'Cleans per week', current: 'Current cleaning', holiday: 'Holiday deep clean', start: 'Start',
};
const DETAIL_KEYS = Object.keys(DETAIL_LABELS);
const SERVICES = ['homes', 'offices', 'medical', 'schools', 'other'];

function clean(v, max) {
  return String(v || '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max);
}

// ---------- Spam protection ----------
// Cloudflare Turnstile: the form carries a token; we check it with Cloudflare.
// If the secret is not set (e.g. local dev), the check is skipped.
async function turnstileOk(request, env, form) {
  if (!env.TURNSTILE_SECRET) return true;
  const token = clean(form.get('cf-turnstile-response'), 2048);
  if (!token) return false;
  try {
    const body = new FormData();
    body.append('secret', env.TURNSTILE_SECRET);
    body.append('response', token);
    const ip = request.headers.get('CF-Connecting-IP');
    if (ip) body.append('remoteip', ip);
    const r = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', { method: 'POST', body });
    const j = await r.json();
    return !!j.success;
  } catch (e) {
    console.log('turnstile check failed', e && e.message);
    return true; // Never lose a real enquiry because the check itself is down.
  }
}
// Questions each service shows. The browser only sends the chosen service's
// questions, so answers for other services mean a bot filled in every field.
const SERVICE_DETAILS = {
  homes: ['phone', 'bedrooms', 'bathrooms', 'frequency', 'days', 'pets', 'equipment'],
  medical: ['phone', 'practice_type', 'rooms', 'area', 'nights', 'current', 'start'],
  schools: ['phone', 'school_type', 'rooms', 'children', 'nights', 'holiday', 'start'],
  offices: ['phone', 'area', 'desks', 'amenities', 'nights', 'start'],
};
function looksLikeBot(msg) {
  const allowed = SERVICE_DETAILS[msg.service];
  if (!allowed) return false;
  return Object.keys(msg.details).some((k) => !allowed.includes(k));
}
// Spam is kept for 30 days (no emails sent) so a false positive can still be found.
async function keepSpam(env, prefix, record, reason) {
  const key = 'spam:' + prefix + ':' + record.received + ':' + crypto.randomUUID().slice(0, 8);
  await env.MESSAGES.put(key, JSON.stringify({ ...record, spam_reason: reason }), { expirationTtl: 60 * 60 * 24 * 30 });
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
    details: Object.fromEntries(DETAIL_KEYS.map((k) => [k, clean(form.get('d_' + k), 120)]).filter(([, v]) => v)),
    news_consent: form.get('news') ? true : false,
    received: new Date().toISOString(),
    country: request.cf && request.cf.country || '',
  };
  const emailOk = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(msg.email);
  const phoneOk = /[0-9]{8,}/.test((msg.details.phone || '').replace(/\D/g, ''));
  if (!msg.name || !emailOk || !phoneOk) {
    return Response.redirect(new URL('/contact/?error=1&service=' + msg.service, request.url), 303);
  }
  if (looksLikeBot(msg)) {
    await keepSpam(env, 'msg', msg, 'answers for other services');
    return Response.redirect(new URL('/contact/thanks/', request.url), 303);
  }
  if (!(await turnstileOk(request, env, form))) {
    await keepSpam(env, 'msg', msg, 'failed security check');
    return Response.redirect(new URL('/contact/?error=verify&service=' + msg.service, request.url), 303);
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
  const pairs = [['Service', service], ['Name', m.name], ['Email', m.email], ['Suburb', m.suburb], ['Organisation', m.organisation],
    ...Object.entries(m.details || {}).map(([k, v]) => [DETAIL_LABELS[k] || k, v]), ['Message', m.message], ['News consent', m.news_consent ? 'Yes' : 'No'], ['Received', m.received]];
  const text = pairs.filter(([, v]) => v).map(([k, v]) => `${k}: ${v}`).join('\n');
  await sendSafe(env, { from: FROM, to: alertTo(env), replyTo: { email: m.email, name: m.name }, subject: `New enquiry: ${service} – ${m.name}`,
    html: shell('New website enquiry', '<p style="margin:0 0 16px;font-size:15px">Reply to this email to answer them directly.</p>' + rows(pairs)), text: 'New website enquiry. Reply to this email to answer them directly.\n\n' + text });
  const first = m.name.split(' ')[0];
  const R = REPLIES[m.service] || REPLIES.other;
  const hasDetails = Object.keys(m.details || {}).filter((k) => k !== 'phone').length > 0;
  const body = R.body.filter((p) => !(hasDetails && p.startsWith(R.askStart || '\u0000')));
  const paras = [`Thank you for getting in touch about ${R.topic}.`, ...(hasDetails ? ['Thank you for the details you have shared. They help us prepare properly.'] : []), ...body, 'If anything is urgent, simply reply to this email.'];
  const ackText = `Hi ${first},\n\n${paras.join('\n\n')}\n\nKind regards,\nTatiana Cardoso\nFounder, Taty Premium Services\ntaty.com.au`;
  const ackHtml = paras.map((p) => `<p style="margin:0 0 14px;font-size:16px;line-height:1.6">${esc(p)}</p>`).join('') +
    `<p style="margin:24px 0 0;font-size:16px;line-height:1.6">Kind regards,<br>Tatiana Cardoso<br><span style="color:#6B605A">Founder, Taty Premium Services</span></p>`;
  await sendSafe(env, { from: FROM, to: { email: m.email, name: m.name }, replyTo: FROM, subject: R.subject, html: shell(`Hi ${first},`, ackHtml), text: ackText });
  await sendReminder(env, m, service);
}

// Tailored first replies, sent instantly. Facts only; no prices or dates.
const REPLIES = {
  homes: { askStart: 'So we can prepare', topic: 'home cleaning', subject: 'Your home cleaning enquiry – Taty Premium Services', body: [
    'Our home cleaning is priced by the hour, by fully trained cleaners who follow a checklist that never skips the small things.',
    'So we can prepare your quote, could you reply with your suburb, the size of your home (bedrooms and bathrooms) and how often you would like us: weekly, fortnightly or a one-off clean?',
    'For the highest level of hygiene, we can also supply your own mops, cloths and Miele vacuum, kept only at your home and supplied at cost.',
    'We will be in touch within one business day to arrange a time to visit and agree your checklist.'] },
  medical: { askStart: 'Could you reply', topic: 'cleaning for your practice', subject: 'Your practice cleaning enquiry – Taty Premium Services', body: [
    'We clean medical practices in the evening, after your last patient leaves, following a documented infection-control process. After every clean you receive a time-stamped report with photos and a signed checklist, ready for your accreditation file.',
    'The next step is a free walkthrough of your practice. Afterwards we write your cleaning schedule and give you a fixed monthly price for the agreed scope.',
    'Could you reply with your practice suburb, roughly how many consulting and treatment rooms you have, and a couple of times that suit for a short walkthrough?',
    'We will be in touch within one business day.'] },
  schools: { askStart: 'Could you reply', topic: 'cleaning for your school or centre', subject: 'Your school and childcare cleaning enquiry – Taty Premium Services', body: [
    'We clean schools, preschools and childcare centres after hours, when children and staff have gone home. Every cleaner on site holds a Working With Children Check, and every visit is recorded, with reports available on request.',
    'The next step is a free walkthrough, after which we give you a fixed monthly price for an agreed scope.',
    'Could you reply with your suburb, roughly how many rooms you have, and a couple of times that suit for a short walkthrough?',
    'We will be in touch within one business day.'] },
  offices: { askStart: 'Could you reply', topic: 'office cleaning', subject: 'Your office cleaning enquiry – Taty Premium Services', body: [
    'We clean offices after hours by vetted, fully trained cleaners who follow your written scope, at a fixed monthly price for an agreed scope. Every visit is recorded, with reports available on request.',
    'Could you reply with your suburb, the approximate size of your office (floor area or number of desks and rooms) and a couple of times that suit for a free walkthrough?',
    'We will be in touch within one business day.'] },
  other: { topic: 'Taty Premium Services', subject: 'Thanks for contacting Taty Premium Services', body: [
    'We have received your message and Tatiana will reply personally within one business day.'] },
};

// ---------- Calendar reminder for Tatiana ----------
const REMIND_TO = 'tatiana@taty.com.au';
function sydneyParts(d) {
  const f = new Intl.DateTimeFormat('en-AU', { timeZone: 'Australia/Sydney', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hour12: false, weekday: 'short' });
  const p = Object.fromEntries(f.formatToParts(d).map((x) => [x.type, x.value]));
  return { y: +p.year, m: +p.month, d: +p.day, h: +p.hour % 24, wd: p.weekday };
}
function followUpDate(now) {
  const p = sydneyParts(now);
  let day = new Date(Date.UTC(p.y, p.m - 1, p.d));
  const weekend = (dt) => [0, 6].includes(dt.getUTCDay());
  if (weekend(day) || p.h >= 8) day = new Date(day.getTime() + 86400000);
  while (weekend(day)) day = new Date(day.getTime() + 86400000);
  return day.toISOString().slice(0, 10).replace(/-/g, '');
}
const icsText = (t) => String(t ?? '').replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');
function fold(line) {
  const out = []; let cur = '';
  for (const ch of line) { if (new TextEncoder().encode(cur + ch).length > 73) { out.push(cur); cur = ' ' + ch; } else cur += ch; }
  out.push(cur); return out.join('\r\n');
}
async function sendReminder(env, m, service) {
  if (!env.EMAIL) return;
  try {
    const date = followUpDate(new Date());
    const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');
    const uid = `${crypto.randomUUID()}@taty.com.au`;
    const title = `Follow up: ${m.name} – ${service}`;
    const desc = `Website enquiry received ${m.received}.\nAn automatic reply has already been sent.\n\nName: ${m.name}\nEmail: ${m.email}\nSuburb: ${m.suburb}${m.organisation ? `\nOrganisation: ${m.organisation}` : ''}${Object.entries(m.details || {}).map(([k, v]) => `\n${DETAIL_LABELS[k] || k}: ${v}`).join('')}\n\nMessage:\n${m.message}`;
    const ics = ['BEGIN:VCALENDAR', 'PRODID:-//Taty Premium Services//Website//EN', 'VERSION:2.0', 'CALSCALE:GREGORIAN', 'METHOD:REQUEST',
      'BEGIN:VEVENT', `UID:${uid}`, `DTSTAMP:${stamp}`, `DTSTART;TZID=Australia/Sydney:${date}T090000`, `DTEND;TZID=Australia/Sydney:${date}T091500`,
      fold(`SUMMARY:${icsText(title)}`), fold(`DESCRIPTION:${icsText(desc)}`),
      'ORGANIZER;CN=Taty website:mailto:website@taty.com.au', `ATTENDEE;CN=Tatiana Cardoso;ROLE=REQ-PARTICIPANT;PARTSTAT=NEEDS-ACTION;RSVP=FALSE:mailto:${REMIND_TO}`,
      'STATUS:CONFIRMED', 'SEQUENCE:0', 'BEGIN:VALARM', 'ACTION:DISPLAY', 'DESCRIPTION:Follow up website enquiry', 'TRIGGER:-PT15M', 'END:VALARM',
      'END:VEVENT', 'END:VCALENDAR'].join('\r\n');
    const b = 'taty-' + crypto.randomUUID();
    const subj = title.replace(/[^\x20-\x7E]/g, '-');
    const mime = [`From: Taty website <tatiana@taty.com.au>`, `To: ${REMIND_TO}`, `Subject: ${subj}`, `Date: ${new Date().toUTCString()}`,
      `Message-ID: <${crypto.randomUUID()}@taty.com.au>`, 'MIME-Version: 1.0', `Content-Type: multipart/alternative; boundary="${b}"`, '',
      `--${b}`, 'Content-Type: text/plain; charset=UTF-8', 'Content-Transfer-Encoding: 8bit', '', desc, '',
      `--${b}`, 'Content-Type: text/calendar; charset=UTF-8; method=REQUEST', 'Content-Transfer-Encoding: 8bit', '', ics, '', `--${b}--`, ''].join('\r\n');
    await env.EMAIL.send(new EmailMessage('tatiana@taty.com.au', REMIND_TO, mime));
  } catch (e) { console.log('reminder failed', e && e.message); }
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
  if (!(await turnstileOk(request, env, form))) {
    await keepSpam(env, 'job', app, 'failed security check');
    return Response.redirect(new URL('/careers/?error=verify', request.url), 303);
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

// ---------- Calendar to-dos from the daily email check ----------
// The daily check writes KV keys "todo:<id>" holding
// { title, notes, date: "YYYY-MM-DD", time: "HH:MM" (Sydney), minutes?: 15, reminders?: [minutes before, ...] }.
// Every 15 minutes this sends each one to Tatiana as a calendar invite, then moves it to "todosent:<id>".
async function sendTodo(env, id, t) {
  const date = String(t.date || '').replace(/-/g, '');
  const [hh, mm] = String(t.time || '09:00').split(':').map((x) => x.padStart(2, '0'));
  if (!/^\d{8}$/.test(date) || !/^\d\d$/.test(hh) || !/^\d\d$/.test(mm)) throw new Error('bad date/time');
  const mins = Math.min(Math.max(+t.minutes || 15, 5), 240);
  const end = new Date(Date.UTC(2000, 0, 1, +hh, +mm + mins));
  const endT = `${String(end.getUTCHours()).padStart(2, '0')}${String(end.getUTCMinutes()).padStart(2, '0')}00`;
  const reminders = (Array.isArray(t.reminders) && t.reminders.length ? t.reminders : [30, 0]).slice(0, 4).map((r) => Math.max(0, Math.round(+r) || 0));
  const title = clean(t.title, 150) || 'Taty to-do';
  const notes = String(t.notes || '').replace(/\r/g, '').replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, ' ').trim().slice(0, 4000);
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');
  const ics = ['BEGIN:VCALENDAR', 'PRODID:-//Taty Premium Services//Daily check//EN', 'VERSION:2.0', 'CALSCALE:GREGORIAN', 'METHOD:REQUEST',
    'BEGIN:VEVENT', `UID:${id}@taty.com.au`, `DTSTAMP:${stamp}`, `DTSTART;TZID=Australia/Sydney:${date}T${hh}${mm}00`, `DTEND;TZID=Australia/Sydney:${date}T${endT}`,
    fold(`SUMMARY:${icsText(title)}`), fold(`DESCRIPTION:${icsText(notes)}`),
    'ORGANIZER;CN=Taty assistant:mailto:website@taty.com.au', `ATTENDEE;CN=Tatiana Cardoso;ROLE=REQ-PARTICIPANT;PARTSTAT=NEEDS-ACTION;RSVP=FALSE:mailto:${REMIND_TO}`,
    'STATUS:CONFIRMED', 'SEQUENCE:0',
    ...reminders.flatMap((r) => ['BEGIN:VALARM', 'ACTION:DISPLAY', fold(`DESCRIPTION:${icsText(title)}`), `TRIGGER:-PT${r}M`, 'END:VALARM']),
    'END:VEVENT', 'END:VCALENDAR'].join('\r\n');
  const b = 'taty-' + crypto.randomUUID();
  const subj = ('To-do: ' + title).replace(/[^\x20-\x7E]/g, '-');
  const mime = [`From: Taty assistant <tatiana@taty.com.au>`, `To: ${REMIND_TO}`, `Subject: ${subj}`, `Date: ${new Date().toUTCString()}`,
    `Message-ID: <${crypto.randomUUID()}@taty.com.au>`, 'MIME-Version: 1.0', `Content-Type: multipart/alternative; boundary="${b}"`, '',
    `--${b}`, 'Content-Type: text/plain; charset=UTF-8', 'Content-Transfer-Encoding: 8bit', '', notes || title, '',
    `--${b}`, 'Content-Type: text/calendar; charset=UTF-8; method=REQUEST', 'Content-Transfer-Encoding: 8bit', '', ics, '', `--${b}--`, ''].join('\r\n');
  await env.EMAIL.send(new EmailMessage('tatiana@taty.com.au', REMIND_TO, mime));
}
async function runTodos(env) {
  if (!env.MESSAGES || !env.EMAIL) return;
  const list = await env.MESSAGES.list({ prefix: 'todo:', limit: 50 });
  for (const k of list.keys) {
    const id = k.name.slice(5);
    try {
      const t = JSON.parse(await env.MESSAGES.get(k.name) || '{}');
      await sendTodo(env, id, t);
      await env.MESSAGES.put('todosent:' + id, JSON.stringify({ ...t, sent: new Date().toISOString() }), { expirationTtl: 60 * 60 * 24 * 60 });
      await env.MESSAGES.delete(k.name);
    } catch (e) {
      console.log('todo failed', k.name, e && e.message);
      await env.MESSAGES.put('todofailed:' + id, JSON.stringify({ key: k.name, error: String(e && e.message), at: new Date().toISOString() }), { expirationTtl: 60 * 60 * 24 * 30 });
      await env.MESSAGES.delete(k.name);
    }
  }
}

export default {
  async scheduled(event, env, ctx) {
    ctx.waitUntil(runTodos(env));
  },
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    // Staff app: only on the staff host, behind Cloudflare Access (see src/staff.js).
    if (isStaffHost(env, url)) return handleStaff(request, env);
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
