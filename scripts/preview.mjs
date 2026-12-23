// Local preview: the real pages and form against an in-memory store with made-up history, and emails
// printed here instead of sent. `npm run preview` (PORT, default 8787). SCENARIO=down shows an outage.

import { createServer } from 'node:http';
import { createApp } from '../src/app.mjs';
import { COMPONENTS } from '../src/components.mjs';
import { dayList } from '../src/model.mjs';
import { memoryStore } from '../src/store.mjs';
import { makeTokens } from '../src/tokens.mjs';

const port = Number(process.env.PORT ?? 8787);
const siteUrl = `http://localhost:${port}`;
const store = memoryStore();
const now = Date.now();
const days = dayList(now);

// 70 days of history (monitoring "started" 70 days ago), with a few bad days
for (const [ci, c] of COMPONENTS.entries()) {
  for (const [di, day] of days.entries()) {
    if (di < 20) continue;
    const down = (di === 47 && ci === 1) ? 18 : (di === 63 && ci === 4) ? 52 : (di === 81 && ci === 0) ? 4 : 0;
    for (let m = 0; m < 1440; m += 1) await store.addDay(c.id, day, m < down);
  }
  await store.putState(c.id, { status: 'up', since: now - 86400_000 * 9, lastCheckAt: now - 40_000, fails: 0, passes: 30 });
}
const past = await store.createIncident({
  title: 'Mail delivery isn’t working', components: ['mail-delivery'], impact: 'outage', auto: true, startedAt: now - 86400_000 * 26,
  update: { at: now - 86400_000 * 26, status: 'investigating', body: "Our checks haven't been able to reach Mail delivery since 09:12 UTC. We're looking into it and will email again when it's working." },
});
await store.updateIncident(past.id, { status: 'resolved', resolvedAt: now - 86400_000 * 26 + 52 * 60000, update: { at: now - 86400_000 * 26 + 52 * 60000, status: 'resolved', body: 'Mail delivery is working again. It was unavailable for about 52 minutes, from 09:12 UTC to 10:04 UTC.' } });

if (process.env.SCENARIO === 'down') {
  await store.putState('pass-sync', { status: 'down', since: now - 14 * 60000, downSince: now - 14 * 60000, lastCheckAt: now - 30_000, fails: 14, passes: 0 });
  await store.createIncident({
    title: 'Pass sync isn’t working', components: ['pass-sync'], impact: 'outage', auto: true, startedAt: now - 14 * 60000,
    update: { at: now - 11 * 60000, status: 'investigating', body: "Our checks haven't been able to reach Pass sync since 11:02 UTC. We're looking into it and will email again when it's working." },
  });
}

const app = createApp({
  store,
  tokens: makeTokens('preview-secret-preview-secret-preview-secret'),
  siteUrl,
  mailer: {
    send: async (m) => console.log(`\n--- email to ${m.to}: ${m.subject}\n${m.text}\n---`),
    sendBatch: async (ms) => ms.forEach((m) => console.log(`\n--- email to ${m.to}: ${m.subject}\n${m.text}\n---`)),
  },
});

createServer(async (req, res) => {
  const url = new URL(req.url, siteUrl);
  const chunks = [];
  for await (const c of req) chunks.push(c);
  const out = await app.http({
    rawPath: url.pathname,
    queryStringParameters: Object.fromEntries(url.searchParams),
    body: Buffer.concat(chunks).toString('base64'),
    isBase64Encoded: true,
    requestContext: { http: { method: req.method, path: url.pathname, sourceIp: req.socket.remoteAddress } },
  });
  res.writeHead(out.statusCode, out.headers);
  res.end(out.isBase64Encoded ? Buffer.from(out.body, 'base64') : out.body);
}).listen(port, () => console.log(`status preview on ${siteUrl}`));
