// The whole service behind one Lambda: the web pages and form (HTTP API events), the once-a-minute monitor
// (scheduler events), and incident updates posted by the team (direct invocations, see scripts/incident.mjs).

import { readFileSync } from 'node:fs';
import { componentById, componentsForGroups, describeChoice, GROUPS, scopeText } from './components.mjs';
import { confirmMail, makeNotify } from './mail.mjs';
import { buildModel } from './model.mjs';
import { runMonitor } from './monitor.mjs';
import { messagePage, statusPage, alertsForm } from './page.mjs';

const asset = (name) => readFileSync(new URL(`./assets/${name}`, import.meta.url));
const ASSETS = {
  '/assets/status.css': ['text/css; charset=utf-8', asset('status.css')],
  '/assets/status.js': ['text/javascript; charset=utf-8', asset('status.js')],
  '/assets/logo.svg': ['image/svg+xml', asset('logo.svg')],
  '/assets/wave.svg': ['image/svg+xml', asset('wave.svg')],
  '/favicon.svg': ['image/svg+xml', asset('logo.svg')],
  '/assets/schibsted-grotesk-latin.woff2': ['font/woff2', asset('schibsted-grotesk-latin.woff2')],
  '/robots.txt': ['text/plain; charset=utf-8', Buffer.from('User-agent: *\nAllow: /\nDisallow: /confirm\nDisallow: /unsubscribe\n')],
};

const SECURITY_HEADERS = {
  'content-security-policy': "default-src 'none'; style-src 'self'; script-src 'self'; img-src 'self'; font-src 'self'; connect-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
  'strict-transport-security': 'max-age=63072000; includeSubDomains',
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'permissions-policy': 'camera=(), microphone=(), geolocation=(), interest-cohort=()',
  'cross-origin-opener-policy': 'same-origin',
};

const CONFIRM_HOURS = 48;
const EMAIL_RE = /^[^\s@<>()[\]",;:\\]+@[^\s@<>()[\]",;:\\]+\.[^\s@<>()[\]",;:\\]{2,}$/;
const OVERRIDE_FOR_IMPACT = { outage: 'down', degraded: 'degraded', maintenance: 'maintenance' };
const CLOSED = ['resolved', 'completed'];

function respond(status, body, type = 'text/html; charset=utf-8', extra = {}) {
  const isBinary = Buffer.isBuffer(body) && !type.startsWith('text') && !type.includes('svg');
  return {
    statusCode: status,
    headers: { 'content-type': type, ...SECURITY_HEADERS, ...extra },
    body: isBinary ? body.toString('base64') : String(body),
    isBase64Encoded: isBinary,
  };
}

function readForm(event) {
  const raw = event.body ? (event.isBase64Encoded ? Buffer.from(event.body, 'base64').toString('utf8') : event.body) : '';
  const params = new URLSearchParams(raw.slice(0, 8192));
  return { get: (k) => params.get(k) ?? '', all: (k) => params.getAll(k) };
}

export function createApp(deps) {
  const { store, mailer, tokens, siteUrl, teamAlert = async () => {} } = deps;
  const now = () => deps.now?.() ?? Date.now();
  const notify = deps.notify ?? makeNotify({ store, mailer, siteUrl, tokens });
  let cached = null;

  async function model() {
    if (cached && now() - cached.at < 20_000) return cached.model;
    const m = await buildModel(store, now());
    cached = { at: now(), model: m };
    return m;
  }

  const page = (status, html, extra) => respond(status, html, 'text/html; charset=utf-8', { 'cache-control': 'no-store', ...extra });

  async function subscribe(event) {
    const form = readForm(event);
    const email = form.get('email').trim();
    const groups = form.all('groups');
    const values = { email, groups };
    const again = (error, status = 400) =>
      page(status, messagePage({ siteUrl, title: 'Check your details', paragraphs: [], form: alertsForm({ groups: GROUPS, values, error }), status: 'error' }));

    if (form.get('website')) return page(200, messagePage({ siteUrl, title: 'Check your inbox', paragraphs: ['If the address is right, a link to confirm your alerts is on its way.'] }));
    if (!email || email.length > 254 || !EMAIL_RE.test(email)) return again('Enter an email address like you@example.com.');
    const components = componentsForGroups(groups);
    if (components.length === 0) return again('Choose at least one service to get alerts for.');

    const ip = event.requestContext?.http?.sourceIp ?? 'unknown';
    if ((await store.rateHit(`ip:${ip}`, 3600, now())) > 5) {
      return page(429, messagePage({ siteUrl, title: 'Too many tries', paragraphs: ['Please wait an hour and try again.'], status: 'error' }));
    }
    const id = tokens.subscriberId(email);
    const sent = `We sent a link to ${email}. Open it to start your alerts; it works for ${CONFIRM_HOURS} hours.`;
    const ok = page(200, messagePage({ siteUrl, title: 'Check your inbox', paragraphs: [sent, "Can't find it? Look in spam, or send the form again in a few minutes."] }));
    // The same answer either way, so the form doesn't tell anyone whether an address is already subscribed
    if ((await store.rateHit(`email:${id}`, 86400, now())) > 3) return ok;

    const token = tokens.newConfirmToken();
    await store.putPending(id, { email, tokenHash: tokens.hash(token), expiresAt: now() + CONFIRM_HOURS * 3600_000, components, now: now() });
    const link = `${siteUrl}/confirm?e=${encodeURIComponent(id)}&t=${encodeURIComponent(token)}`;
    try {
      await mailer.send(confirmMail({ to: email, link, components }));
    } catch (err) {
      console.error('confirm mail failed', err.message);
      return page(502, messagePage({ siteUrl, title: "We couldn't send the email", paragraphs: ['Please try again in a few minutes.'], status: 'error' }));
    }
    return ok;
  }

  async function confirm(event, method) {
    const q = event.queryStringParameters ?? {};
    const form = method === 'POST' ? readForm(event) : null;
    const id = form ? form.get('e') : q.e ?? '';
    const token = form ? form.get('t') : q.t ?? '';
    const sub = id ? await store.getSub(id) : null;
    const valid = sub?.pending && sub.pending.expiresAt > now() && tokens.same(sub.pending.tokenHash, tokens.hash(token));
    if (!valid) {
      return page(400, messagePage({ siteUrl, title: 'This link has expired', paragraphs: ['It may have been used already, or it’s more than 48 hours old. Ask for a new one below.'], form: alertsForm({ groups: GROUPS }), status: 'error' }));
    }
    if (method === 'GET') {
      // A button, so mail scanners that open links can't confirm on someone's behalf
      return page(200, messagePage({ siteUrl, title: 'Confirm your alerts', paragraphs: [`Alerts for ${describeChoice(sub.pending.components)}, sent to ${sub.email}.`], action: { path: '/confirm', fields: { e: id, t: token }, label: 'Confirm alerts' } }));
    }
    await store.confirmSub(id, sub.pending.components, now());
    return page(200, messagePage({
      siteUrl,
      title: "You're set",
      paragraphs: [`We'll email ${sub.email} when something stops working in ${scopeText(sub.pending.components)}, and again when it's fixed.`, 'Every alert has a link to unsubscribe.'],
      status: 'ok',
    }));
  }

  async function unsubscribe(event, method) {
    const q = event.queryStringParameters ?? {};
    const form = method === 'POST' ? readForm(event) : null;
    const id = (form && form.get('e')) || q.e || '';
    const token = (form && form.get('t')) || q.t || '';
    if (!id || !tokens.checkUnsubscribe(id, token)) {
      return page(400, messagePage({ siteUrl, title: "This link doesn't work", paragraphs: ['Use the unsubscribe link from the latest alert email.'], status: 'error' }));
    }
    if (method === 'GET') {
      const sub = await store.getSub(id);
      if (!sub) return page(200, messagePage({ siteUrl, title: "You're unsubscribed", paragraphs: ["This address doesn't get status alerts."], status: 'ok' }));
      return page(200, messagePage({ siteUrl, title: 'Stop status alerts?', paragraphs: [`We'll stop emailing ${sub.email} and delete the address.`], action: { path: '/unsubscribe', fields: { e: id, t: token }, label: 'Unsubscribe' } }));
    }
    await store.deleteSub(id);
    return page(200, messagePage({ siteUrl, title: "You're unsubscribed", paragraphs: ["We've deleted your address and won't email you again. You can sign up again any time."], status: 'ok' }));
  }

  async function http(event) {
    const method = event.requestContext.http.method;
    const path = event.rawPath ?? event.requestContext.http.path;
    try {
      if (method === 'GET' && ASSETS[path]) {
        const [type, body] = ASSETS[path];
        return respond(200, body, type, { 'cache-control': path.endsWith('.woff2') ? 'public, max-age=31536000, immutable' : 'public, max-age=300' });
      }
      if (method === 'GET' && path === '/') return page(200, statusPage(await model(), { siteUrl }), { 'cache-control': 'public, max-age=30' });
      if (method === 'GET' && path === '/api/status') {
        const m = await model();
        const json = {
          status: m.overall.level,
          summary: m.overall.title,
          checkedAt: m.lastCheckAt && new Date(m.lastCheckAt).toISOString(),
          components: m.components.map((c) => ({ id: c.id, name: c.name, status: c.status, uptime90d: c.uptime })),
          incidents: m.open.map((i) => ({ id: i.id, title: i.title, status: i.status, impact: i.impact, components: i.components, startedAt: new Date(i.startedAt).toISOString() })),
        };
        return respond(200, JSON.stringify(json), 'application/json; charset=utf-8', { 'cache-control': 'public, max-age=30', 'access-control-allow-origin': '*' });
      }
      if (method === 'GET' && path === '/healthz') return respond(200, 'ok', 'text/plain; charset=utf-8', { 'cache-control': 'no-store' });
      if (method === 'POST' && path === '/subscribe') return await subscribe(event);
      if ((method === 'GET' || method === 'POST') && path === '/confirm') return await confirm(event, method);
      if ((method === 'GET' || method === 'POST') && path === '/unsubscribe') return await unsubscribe(event, method);
      return page(404, messagePage({ siteUrl, title: 'Page not found', paragraphs: ["There's nothing at this address."], status: 'error' }));
    } catch (err) {
      console.error('request failed', path, err);
      return page(500, messagePage({ siteUrl, title: 'Something went wrong', paragraphs: ['Please try again in a minute.'], status: 'error' }));
    }
  }

  async function setOverrides(componentIds, override, incidentId) {
    const states = await store.getStates();
    for (const id of componentIds) {
      const s = states[id] ?? { status: 'unknown' };
      if (override) s.override = override;
      else if (s.override?.incidentId === incidentId) s.override = null;
      await store.putState(id, s);
    }
  }

  /** Incident updates from the team. event: { job: 'incident', action, ... } */
  async function incident(event) {
    const t = now();
    const send = event.notify !== false;
    if (event.action === 'list') return { incidents: await store.listIncidents(20) };
    if (event.action === 'open') {
      const comps = event.components ?? [];
      if (!event.title || !event.message || comps.length === 0 || comps.some((c) => !componentById[c])) {
        throw new Error(`open needs title, message and components from: ${Object.keys(componentById).join(', ')}`);
      }
      const impact = event.impact ?? 'outage';
      const status = event.status ?? (impact === 'maintenance' ? 'scheduled' : 'investigating');
      const inc = await store.createIncident({ title: event.title, components: comps, impact, auto: false, startedAt: event.startsAt ? Date.parse(event.startsAt) : t, update: { at: t, status, body: event.message } });
      if (status !== 'scheduled') await setOverrides(comps, { status: OVERRIDE_FOR_IMPACT[impact], incidentId: inc.id }, inc.id);
      const sent = send ? await notify(inc, inc.updates.at(-1)) : 0;
      cached = null;
      return { incident: inc, emailed: sent };
    }
    if (event.action === 'update' || event.action === 'resolve') {
      const cur = await store.getIncident(event.id);
      if (!cur) throw new Error(`no incident ${event.id}`);
      if (!event.message) throw new Error('message is required');
      const status = event.action === 'resolve' ? (cur.impact === 'maintenance' ? 'completed' : 'resolved') : event.status;
      if (!status) throw new Error('status is required');
      const closing = CLOSED.includes(status);
      const inc = await store.updateIncident(event.id, { status, resolvedAt: closing ? t : undefined, update: { at: t, status, body: event.message } });
      if (closing) await setOverrides(inc.components, null, inc.id);
      else if (status === 'in-progress' || cur.status === 'scheduled') await setOverrides(inc.components, { status: OVERRIDE_FOR_IMPACT[inc.impact], incidentId: inc.id }, inc.id);
      const sent = send ? await notify(inc, inc.updates.at(-1)) : 0;
      cached = null;
      return { incident: inc, emailed: sent };
    }
    throw new Error(`unknown action ${event.action}`);
  }

  const monitor = () => runMonitor({ store, notify, teamAlert, now, check: deps.check, probeDeps: deps.probeDeps });

  return { http, monitor, incident, notify };
}
