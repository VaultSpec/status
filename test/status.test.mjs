import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createApp } from '../src/app.mjs';
import { componentsForGroups, wants } from '../src/components.mjs';
import { incidentMail } from '../src/mail.mjs';
import { buildModel } from '../src/model.mjs';
import { EMAIL_CAP, step } from '../src/monitor.mjs';
import { statusPage } from '../src/page.mjs';
import { memoryStore } from '../src/store.mjs';
import { makeTokens } from '../src/tokens.mjs';

const SITE = 'https://status.example.test';
const ok = { ok: true, ms: 50 };
const bad = { ok: false, ms: 8000, detail: 'timed out' };

function setup({ results = {} } = {}) {
  const store = memoryStore();
  const sent = [], batches = [], alerts = [];
  let clock = Date.parse('2026-12-23T10:00:00Z');
  const tokens = makeTokens('x'.repeat(40));
  const app = createApp({
    store,
    tokens,
    siteUrl: SITE,
    now: () => clock,
    mailer: { send: async (m) => { sent.push(m); }, sendBatch: async (ms) => { batches.push(ms); } },
    teamAlert: async (s, t) => { alerts.push(s); },
    check: async (c) => results[c.id] ?? ok,
  });
  return { app, store, sent, batches, alerts, tokens, results, tick: (ms = 60_000) => { clock += ms; }, now: () => clock };
}

const req = (method, path, { query = {}, form = null, ip = '203.0.113.9' } = {}) => ({
  rawPath: path,
  queryStringParameters: query,
  body: form ? Buffer.from(new URLSearchParams(form).toString()).toString('base64') : undefined,
  isBase64Encoded: Boolean(form),
  requestContext: { http: { method, path, sourceIp: ip } },
});
const linkParts = (text) => {
  const url = new URL(text.match(/https:\/\/status\.example\.test\/confirm\?\S+/)[0]);
  return { e: url.searchParams.get('e'), t: url.searchParams.get('t') };
};

test('one failed check is not an outage; three are; two good checks end it', () => {
  let s, ev;
  ({ state: s, events: ev } = step(undefined, ok, 1));
  assert.equal(s.status, 'up');
  assert.deepEqual(ev, []);
  ({ state: s, events: ev } = step(s, bad, 2));
  ({ state: s, events: ev } = step(s, ok, 3));
  assert.equal(s.status, 'up');
  ({ state: s } = step(s, bad, 4));
  ({ state: s } = step(s, bad, 5));
  ({ state: s, events: ev } = step(s, bad, 6));
  assert.equal(s.status, 'down');
  assert.equal(ev[0].type, 'down');
  assert.equal(ev[0].downSince, 4);
  ({ state: s, events: ev } = step(s, ok, 7));
  assert.equal(s.status, 'down');
  ({ state: s, events: ev } = step(s, ok, 8));
  assert.equal(s.status, 'up');
  assert.equal(ev[0].type, 'recovered');
});

test('subscription choices', () => {
  assert.deepEqual(componentsForGroups(['accounts', 'pass', 'mail']), ['*']);
  assert.deepEqual(componentsForGroups(['mail']), ['group:mail']);
  assert.deepEqual(componentsForGroups(['nope']), []);
  assert.ok(wants(['group:mail'], ['mail-delivery']));
  assert.ok(!wants(['group:mail'], ['pass-sync']));
  assert.ok(wants(['*'], ['pass-sync']));
});

async function subscribeAndConfirm(t, email, groups = ['accounts', 'pass', 'mail'], ip) {
  const r1 = await t.app.http(req('POST', '/subscribe', { form: [['email', email], ...groups.map((g) => ['groups', g])], ip }));
  assert.equal(r1.statusCode, 200);
  const { e, t: token } = linkParts(t.sent.at(-1).text);
  const r2 = await t.app.http(req('GET', '/confirm', { query: { e, t: token } }));
  assert.equal(r2.statusCode, 200);
  assert.match(r2.body, /Confirm alerts/);
  // Opening the link alone (as a mail scanner would) must not confirm
  assert.equal((await t.store.getSub(e)).confirmed, false);
  const r3 = await t.app.http(req('POST', '/confirm', { form: { e, t: token } }));
  assert.equal(r3.statusCode, 200);
  assert.match(r3.body, /You&#39;re set|You're set/);
  return e;
}

test('subscribe, confirm with a button, then the link stops working', async () => {
  const t = setup();
  const id = await subscribeAndConfirm(t, 'Person@Example.com');
  const subs = await t.store.listConfirmed();
  assert.equal(subs.length, 1);
  assert.equal(subs[0].id, id);
  assert.deepEqual(subs[0].components, ['*']);
  assert.equal(t.sent[0].subject, 'Confirm your VaultSpec status alerts');
  const { t: token } = linkParts(t.sent[0].text);
  const again = await t.app.http(req('POST', '/confirm', { form: { e: id, t: token } }));
  assert.equal(again.statusCode, 400);
});

test('confirmation links expire after 48 hours and wrong tokens fail', async () => {
  const t = setup();
  await t.app.http(req('POST', '/subscribe', { form: [['email', 'a@example.com'], ['groups', 'pass']] }));
  const { e, t: token } = linkParts(t.sent[0].text);
  assert.equal((await t.app.http(req('POST', '/confirm', { form: { e, t: 'wrong' } }))).statusCode, 400);
  t.tick(49 * 3600_000);
  assert.equal((await t.app.http(req('POST', '/confirm', { form: { e, t: token } }))).statusCode, 400);
  assert.equal((await t.store.listConfirmed()).length, 0);
});

test('form checks: bad address, nothing chosen, honeypot, limits', async () => {
  const t = setup();
  assert.equal((await t.app.http(req('POST', '/subscribe', { form: { email: 'nope', groups: 'pass' } }))).statusCode, 400);
  assert.equal((await t.app.http(req('POST', '/subscribe', { form: { email: 'a@example.com' } }))).statusCode, 400);
  const hp = await t.app.http(req('POST', '/subscribe', { form: { email: 'a@example.com', groups: 'pass', website: 'spam' } }));
  assert.equal(hp.statusCode, 200);
  assert.equal(t.sent.length, 0);
  // Three confirmation emails per address per day, then the same answer without sending
  for (let i = 0; i < 4; i += 1) await t.app.http(req('POST', '/subscribe', { form: { email: 'b@example.com', groups: 'pass' }, ip: `198.51.100.${i}` }));
  assert.equal(t.sent.length, 3);
  // Five tries per network address per hour
  const codes = [];
  for (let i = 0; i < 6; i += 1) codes.push((await t.app.http(req('POST', '/subscribe', { form: { email: `c${i}@example.com`, groups: 'pass' }, ip: '192.0.2.1' }))).statusCode);
  assert.deepEqual(codes, [200, 200, 200, 200, 200, 429]);
});

test('unsubscribe needs the signed link, deletes the address, and supports one-click', async () => {
  const t = setup();
  const id = await subscribeAndConfirm(t, 'u@example.com');
  assert.equal((await t.app.http(req('POST', '/unsubscribe', { form: { e: id, t: 'forged' } }))).statusCode, 400);
  const url = new URL(t.tokens.unsubscribeUrl(SITE, id));
  const query = Object.fromEntries(url.searchParams);
  const view = await t.app.http(req('GET', '/unsubscribe', { query }));
  assert.match(view.body, /Stop status alerts/);
  assert.equal((await t.store.listConfirmed()).length, 1);
  // RFC 8058 one-click: POST to the same URL with List-Unsubscribe=One-Click
  const r = await t.app.http(req('POST', '/unsubscribe', { query, form: { 'List-Unsubscribe': 'One-Click' } }));
  assert.equal(r.statusCode, 200);
  assert.equal(await t.store.getSub(id), null);
});

test('an outage emails the people who chose it, once, and the recovery too', async () => {
  const t = setup();
  await subscribeAndConfirm(t, 'all@example.com', ['accounts', 'pass', 'mail'], '192.0.2.10');
  await subscribeAndConfirm(t, 'mail@example.com', ['mail'], '192.0.2.11');
  await subscribeAndConfirm(t, 'pass@example.com', ['pass'], '192.0.2.12');

  await t.app.monitor();
  t.results['mail-delivery'] = bad;
  for (let i = 0; i < 5; i += 1) { t.tick(); await t.app.monitor(); }
  assert.equal(t.batches.length, 1, 'one email for the outage');
  assert.deepEqual(t.batches[0].map((m) => m.to).sort(), ['all@example.com', 'mail@example.com']);
  assert.match(t.batches[0][0].subject, /Investigating: Mail delivery isn't working/);
  assert.deepEqual(t.alerts, ['DOWN: Mail delivery']);

  const page = await t.app.http(req('GET', '/'));
  assert.match(page.body, /Mail delivery isn&#39;t working\./);
  assert.match(page.body, /Happening now/);

  t.results['mail-delivery'] = ok;
  t.tick(); await t.app.monitor();
  t.tick(); await t.app.monitor();
  assert.equal(t.batches.length, 2);
  assert.match(t.batches[1][0].subject, /Resolved: Mail delivery is working again/);
  assert.match(t.batches[1][0].text, /unavailable for about/);
  assert.deepEqual(t.alerts, ['DOWN: Mail delivery', 'UP: Mail delivery']);
  const [inc] = await t.store.listIncidents();
  assert.equal(inc.status, 'resolved');
  assert.equal(inc.updates.length, 2);
});

test('a flapping service stops emailing after the cap', async () => {
  const t = setup();
  await subscribeAndConfirm(t, 'all@example.com');
  await t.app.monitor();
  for (let round = 0; round < 6; round += 1) {
    t.results['pass-sync'] = bad;
    for (let i = 0; i < 3; i += 1) { t.tick(); await t.app.monitor(); }
    t.results['pass-sync'] = ok;
    for (let i = 0; i < 2; i += 1) { t.tick(); await t.app.monitor(); }
  }
  assert.equal(t.batches.length, EMAIL_CAP);
  assert.equal((await t.store.listIncidents()).length, 6, 'the page still records every outage');
});

test('overlapping monitor runs are skipped', async () => {
  const t = setup();
  assert.ok(await t.store.acquireLock('monitor', t.now(), 55_000));
  assert.deepEqual(await t.app.monitor(), { skipped: true });
});

test('incidents posted by the team set the shown status and email subscribers', async () => {
  const t = setup();
  await subscribeAndConfirm(t, 'mail@example.com', ['mail']);
  await t.app.monitor();
  const { incident, emailed } = await t.app.incident({ job: 'incident', action: 'open', title: 'Slow mail delivery', components: ['mail-delivery'], impact: 'degraded', message: 'Some mail is arriving a few minutes late.' });
  assert.equal(emailed, 1);
  let model = await buildModel(t.store, t.now());
  assert.equal(model.components.find((c) => c.id === 'mail-delivery').status, 'degraded');
  assert.equal(model.overall.level, 'degraded');
  await t.app.incident({ job: 'incident', action: 'resolve', id: incident.id, message: 'Mail is arriving on time again.' });
  model = await buildModel(t.store, t.now());
  assert.equal(model.components.find((c) => c.id === 'mail-delivery').status, 'up');
  assert.equal(t.batches.length, 2);
  assert.match(t.batches[1][0].subject, /^Resolved: Slow mail delivery/);
  await assert.rejects(t.app.incident({ job: 'incident', action: 'open', title: 'x', components: ['nope'], message: 'y' }));
});

test('incident emails carry one-click unsubscribe headers and escape text', () => {
  const m = incidentMail({
    to: 'a@example.com',
    incident: { id: '2026-12-23-1000-abc', title: 'Pass <sync>', components: ['pass-sync'], updates: [] },
    update: { at: 0, status: 'investigating', body: '<script>alert(1)</script>' },
    siteUrl: SITE,
    unsubscribeUrl: `${SITE}/unsubscribe?e=x&t=y`,
  });
  assert.equal(m.headers['List-Unsubscribe-Post'], 'List-Unsubscribe=One-Click');
  assert.equal(m.headers['List-Unsubscribe'], `<${SITE}/unsubscribe?e=x&t=y>`);
  assert.ok(!m.html.includes('<script>'));
  assert.ok(m.html.includes('&lt;script&gt;'));
});

test('the page escapes incident text and serves security headers', async () => {
  const t = setup();
  await t.app.monitor();
  await t.app.incident({ job: 'incident', action: 'open', title: '<img src=x onerror=alert(1)>', components: ['web'], message: '"quoted" & <b>bold</b>', notify: false });
  const r = await t.app.http(req('GET', '/'));
  assert.equal(r.statusCode, 200);
  assert.ok(!r.body.includes('<img src=x'));
  assert.ok(!r.body.includes('<b>bold</b>'));
  assert.match(r.headers['content-security-policy'], /default-src 'none'/);
  assert.equal(r.headers['referrer-policy'], 'no-referrer');
  const api = JSON.parse((await t.app.http(req('GET', '/api/status'))).body);
  assert.equal(api.status, 'down');
  assert.equal(api.components.length, 5);
  assert.equal((await t.app.http(req('GET', '/assets/schibsted-grotesk-latin.woff2'))).isBase64Encoded, true);
  assert.equal((await t.app.http(req('GET', '/nope'))).statusCode, 404);
});

test('a page with no checks yet says so', async () => {
  const html = statusPage(await buildModel(memoryStore(), Date.now()), { siteUrl: SITE });
  assert.match(html, /Checks are starting/);
});
