// Emails: the confirmation link and incident updates. Same look as VaultSpec's other emails (light orange,
// Ember button), but nothing loads from the web: alerts go out in batches, which can't carry an inline logo.

import { componentById, describeChoice, scopeText, wants } from './components.mjs';

export const esc = (t) =>
  String(t).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

const FONT = "font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif";

export const STATUS_WORDS = {
  investigating: 'Investigating',
  identified: 'Cause found',
  monitoring: 'Fix in place, watching',
  resolved: 'Resolved',
  scheduled: 'Planned maintenance',
  'in-progress': 'Maintenance in progress',
  completed: 'Maintenance finished',
};

export function when(ms) {
  return new Date(ms).toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'UTC', hourCycle: 'h23' }) + ' UTC';
}

/** blocks: [{ p }, { button: [label, url] }, { meta }, { note }] */
export function layout(title, preview, blocks) {
  const rows = blocks.map((b) => {
    if (b.button) {
      const [label, url] = b.button;
      return `<table role="presentation" cellpadding="0" cellspacing="0" style="margin:24px 0"><tr>
<td bgcolor="#d83a16" style="background:#d83a16;border-radius:999px"><a href="${esc(url)}" style="display:inline-block;padding:14px 26px;${FONT};font-size:16px;font-weight:600;color:#ffffff;text-decoration:none">${esc(label)}</a></td></tr></table>`;
    }
    if (b.meta) return `<p style="margin:0 0 20px;font-size:13px;line-height:1.5;color:#4b5366;font-weight:600;letter-spacing:.02em">${esc(b.meta)}</p>`;
    if (b.note) return `<p style="margin:32px 0 0;padding-top:20px;border-top:1px solid #f5cdb5;font-size:13px;line-height:1.5;color:#4b5366;overflow-wrap:anywhere">${b.note}</p>`;
    return `<p style="margin:0 0 16px;font-size:16px;line-height:1.5;color:#131a2e;overflow-wrap:anywhere">${esc(b.p)}</p>`;
  });
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="light"><meta name="supported-color-schemes" content="light">
<title>${esc(title)}</title></head>
<body style="margin:0;padding:0;background:#ffeadd">
<div style="display:none;max-height:0;overflow:hidden">${esc(preview)}${'&#8199;&#65279;'.repeat(60)}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" bgcolor="#ffeadd" style="background:#ffeadd">
<tr><td align="center" style="padding:32px 24px 48px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:520px">
<tr><td align="left" style="padding-bottom:36px;${FONT};font-size:18px;font-weight:700;color:#131a2e">VaultSpec <span style="font-weight:500;color:#4b5366">Status</span></td></tr>
<tr><td align="left" style="${FONT};color:#131a2e">
<h1 style="margin:0 0 12px;font-size:26px;line-height:1.25;font-weight:700;overflow-wrap:anywhere">${esc(title)}</h1>
${rows.join('\n')}
</td></tr></table></td></tr></table></body></html>`;
}

export function confirmMail({ to, link, components }) {
  const what = describeChoice(components);
  const intro = `Someone, hopefully you, asked for an email at this address when something stops working in ${scopeText(components)}, and again when it's fixed.`;
  const ignore = "If you didn't ask, ignore this email and you won't hear from us. The link works for 48 hours.";
  return {
    to,
    subject: 'Confirm your VaultSpec status alerts',
    text: `${intro}\n\nConfirm alerts: ${link}\n\nAlerts for: ${what}.\n\n${ignore}`,
    html: layout('Confirm your status alerts', intro, [
      { p: intro },
      { button: ['Confirm alerts', link] },
      { p: `Alerts for: ${what}.` },
      { note: esc(ignore) },
    ]),
  };
}

export function incidentMail({ to, incident, update, siteUrl, unsubscribeUrl }) {
  const word = STATUS_WORDS[update.status] ?? update.status;
  const subject = update.subject ?? `${word}: ${incident.title}`;
  const affected = incident.components.map((id) => componentById[id]?.name ?? id).join(', ');
  const meta = `${word} · ${when(update.at)}`;
  const page = `${siteUrl}/#incident-${incident.id}`;
  const why = 'You get this email because you asked for VaultSpec status alerts.';
  return {
    to,
    subject,
    headers: {
      'List-Unsubscribe': `<${unsubscribeUrl}>`,
      'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
    },
    text: `${subject}\n\n${meta}\n\n${update.body}\n\nAffected: ${affected}\n\nStatus page: ${page}\n\n${why}\nUnsubscribe: ${unsubscribeUrl}`,
    html: layout(subject.replace(/^[^:]+: /, ''), update.body, [
      { meta },
      { p: update.body },
      { p: `Affected: ${affected}` },
      { button: ['See the status page', page] },
      { note: `${esc(why)} <a href="${esc(unsubscribeUrl)}" style="color:#b52f12">Unsubscribe</a>` },
    ]),
  };
}

/** Sends through Resend. One email, or up to 100 per batch call. */
export function resendMailer({ apiKey, from, replyTo, fetchImpl = fetch }) {
  const post = async (path, body, idempotencyKey) => {
    const res = await fetchImpl(`https://api.resend.com${path}`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
        ...(idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : {}),
      },
      body: JSON.stringify(body),
    });
    if (!res.ok) throw new Error(`Resend responded ${res.status}: ${(await res.text()).slice(0, 300)}`);
    return res.json();
  };
  const shape = (m) => ({ from, to: [m.to], reply_to: replyTo, subject: m.subject, text: m.text, html: m.html, ...(m.headers ? { headers: m.headers } : {}) });
  return {
    send: (m) => post('/emails', shape(m)),
    sendBatch: async (mails, keyPrefix) => {
      for (let i = 0; i < mails.length; i += 100) {
        await post('/emails/batch', mails.slice(i, i + 100).map(shape), `${keyPrefix}-${i / 100}`);
        if (i + 100 < mails.length) await new Promise((r) => setTimeout(r, 600));
      }
    },
  };
}

/** Emails one incident update to everyone whose choice covers an affected component. */
export function makeNotify({ store, mailer, siteUrl, tokens }) {
  return async (incident, update) => {
    const subs = (await store.listConfirmed()).filter((s) => wants(s.components ?? [], incident.components));
    if (subs.length === 0) return 0;
    const mails = subs.map((s) =>
      incidentMail({ to: s.email, incident, update, siteUrl, unsubscribeUrl: tokens.unsubscribeUrl(siteUrl, s.id) }),
    );
    await mailer.sendBatch(mails, `${incident.id}-${incident.updates.length}`);
    return mails.length;
  };
}
