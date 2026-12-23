// HTML for status.vaultspec.me. Rendered on the server, so the page and the alerts form work without
// JavaScript; status.js only shows times in the reader's time zone and refreshes the page.

import { esc, STATUS_WORDS } from './mail.mjs';
import { componentById } from './components.mjs';
import { duration, minutesBetween } from './monitor.mjs';

const STATUS_LABEL = {
  up: 'Working',
  down: 'Not working',
  degraded: 'Having trouble',
  maintenance: 'Maintenance',
  unknown: 'Not checked yet',
};
const IMPACT_LABEL = { outage: 'Outage', degraded: 'Slower or partly working', maintenance: 'Maintenance' };

const utc = (ms) =>
  new Date(ms).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'UTC', hourCycle: 'h23' }) + ' UTC';
const time = (ms, style = 'datetime') => `<time datetime="${new Date(ms).toISOString()}" data-local="${style}">${esc(utc(ms))}</time>`;
const longDay = (day) => new Date(`${day}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });

function shell({ title, description, body, siteUrl, refresh = false }) {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>
<meta name="description" content="${esc(description)}">
<meta name="theme-color" content="#eef2f7">
<link rel="canonical" href="${esc(siteUrl)}/">
<link rel="icon" href="/favicon.svg" type="image/svg+xml">
<link rel="preload" href="/assets/schibsted-grotesk-latin.woff2" as="font" type="font/woff2" crossorigin>
<link rel="stylesheet" href="/assets/status.css">
<script src="/assets/status.js" defer></script>
</head>
<body${refresh ? ' data-refresh="60"' : ''}>
<a class="skip" href="#main">Skip to content</a>
<header class="top">
  <div class="wrap top-row">
    <a class="brand" href="/" aria-label="VaultSpec Status, home">
      <img src="/assets/logo.svg" width="30" height="30" alt="">
      <span>VaultSpec</span><span class="brand-sub">Status</span>
    </a>
    <nav class="top-links" aria-label="Site">
      <a href="https://vaultspec.me/">vaultspec.me</a>
      <a class="btn btn-small" href="/#alerts">Get alerts</a>
    </nav>
  </div>
</header>
<main id="main">
${body}
</main>
<footer class="foot">
  <div class="wrap foot-row">
    <p>This page runs apart from the services it checks, so it stays up when they don't. <span data-tz-note>Times are in UTC.</span></p>
    <p class="foot-links"><a href="https://vaultspec.me/">vaultspec.me</a><a href="https://vaultspec.me/privacy/">Privacy</a><a href="https://vaultspec.me/contact/">Contact</a></p>
  </div>
</footer>
</body>
</html>`;
}

function bars(c) {
  const shown = c.bars
    .map((b) => {
      const label = b.level === 'none' ? 'No data' : b.downMin ? `Down for ${duration(b.downMin)}` : 'No downtime';
      return `<span class="bar bar-${b.level}" aria-hidden="true" title="${esc(longDay(b.day))} · ${esc(label)}"></span>`;
    })
    .join('');
  const uptime = c.uptime === null ? 'No data yet' : `${(Math.floor(c.uptime * 10000) / 100).toFixed(2)}% uptime`;
  const summary = c.uptime === null
    ? 'No checks recorded yet.'
    : `${uptime} over the last ${c.daysWithData} day${c.daysWithData === 1 ? '' : 's'}, ${c.bars.filter((b) => b.downMin).length} with downtime.`;
  return `<div class="history">
  <div class="bars" role="img" aria-label="${esc(summary)}">${shown}</div>
  <div class="history-scale" aria-hidden="true"><span class="span-90">90 days ago</span><span class="span-30">30 days ago</span><span>${esc(uptime)}</span><span>Today</span></div>
</div>`;
}

function componentRow(c) {
  return `<li class="comp" id="component-${esc(c.id)}">
  <div class="comp-head">
    <div class="comp-name">
      <h3>${esc(c.name)}</h3>
      <p>${esc(c.about)}</p>
    </div>
    <p class="state state-${c.status}"><span class="dot" aria-hidden="true"></span>${esc(STATUS_LABEL[c.status] ?? c.status)}</p>
  </div>
  ${bars(c)}
</li>`;
}

function incidentBlock(inc, { open }) {
  const names = inc.components.map((id) => componentById[id]?.name ?? id).join(', ');
  const updates = [...inc.updates].reverse();
  const range = inc.resolvedAt
    ? `${time(inc.startedAt)} to ${time(inc.resolvedAt, 'time')} · ${esc(duration(minutesBetween(inc.startedAt, inc.resolvedAt)))}`
    : `Since ${time(inc.startedAt)}`;
  return `<article class="incident ${open ? `incident-open impact-${esc(inc.impact)}` : ''}" id="incident-${esc(inc.id)}">
  <header>
    <p class="incident-tag">${esc(IMPACT_LABEL[inc.impact] ?? inc.impact)}</p>
    <h3>${esc(inc.title)}</h3>
    <p class="incident-meta">${range} · ${esc(names)}</p>
  </header>
  <ol class="updates">${(open ? updates : updates.slice(0, 1))
    .map((u) => `<li><p class="update-head"><strong>${esc(STATUS_WORDS[u.status] ?? u.status)}</strong> ${time(u.at)}</p><p>${esc(u.body)}</p></li>`)
    .join('')}</ol>
</article>`;
}

export function alertsForm({ groups, values = {}, error = '' }) {
  const chosen = values.groups ?? groups.map((g) => g.id);
  return `<section class="alerts" id="alerts" aria-labelledby="alerts-title">
  <div class="alerts-copy">
    <h2 id="alerts-title">Get an email when something breaks.</h2>
    <p>We'll write when a service stops working and again when it's fixed. Nothing else.</p>
  </div>
  <form class="alerts-form" method="post" action="/subscribe" novalidate>
    <div class="field">
      <label for="email">Your email</label>
      <div class="field-row">
        <input id="email" name="email" type="email" required maxlength="254" autocomplete="email" spellcheck="false" autocapitalize="none" placeholder="you@example.com" value="${esc(values.email ?? '')}" data-error="email-error"${error ? ' aria-invalid="true" aria-describedby="email-error"' : ''}>
        <button class="btn" type="submit">Send me alerts</button>
      </div>
      <p id="email-error" class="field-error"${error ? ' data-shown' : ''}>${esc(error || 'Enter an email address like you@example.com.')}</p>
    </div>
    <fieldset class="choices">
      <legend>Alerts for</legend>
      ${groups
        .map((g) => `<label class="choice"><input type="checkbox" name="groups" value="${esc(g.id)}"${chosen.includes(g.id) ? ' checked' : ''}><span>${esc(g.name)}${g.note ? ` <em>${esc(g.note)}</em>` : ''}</span></label>`)
        .join('')}
    </fieldset>
    <div class="hp" aria-hidden="true"><label for="website">Leave this empty</label><input id="website" name="website" type="text" tabindex="-1" autocomplete="off"></div>
    <p class="small">We'll email you a link to confirm first. Every alert has a one-click unsubscribe, and unsubscribing deletes your address.</p>
  </form>
</section>`;
}

export function statusPage(model, { siteUrl }) {
  const { overall, components, groups, open, recent, lastCheckAt } = model;
  const title =
    overall.level === 'up'
      ? `Everything is <span class="iris">working.</span>`
      : esc(overall.title);
  const lede = lastCheckAt
    ? `We check every service from outside our own servers once a minute. Last check ${time(lastCheckAt, 'time')}.`
    : 'We check every service from outside our own servers once a minute. The first results appear within a few minutes.';

  const groupsHtml = groups
    .map((g) => {
      const list = components.filter((c) => c.group === g.id);
      return `<section class="group" aria-labelledby="group-${esc(g.id)}">
  <h2 class="group-title" id="group-${esc(g.id)}">${esc(g.name)}${g.note ? ` <span class="tag">${esc(g.note)}</span>` : ''}</h2>
  <ul class="comps">${list.map(componentRow).join('')}</ul>
</section>`;
    })
    .join('');

  const body = `<div class="wrap">
<section class="summary summary-${overall.level}" aria-live="polite">
  <p class="seal" aria-hidden="true"><span></span></p>
  <h1>${title}</h1>
  <p class="lede">${lede}</p>
</section>
${open.length ? `<section class="open" aria-labelledby="open-title"><h2 class="section-title" id="open-title">Happening now</h2>${open.map((i) => incidentBlock(i, { open: true })).join('')}</section>` : ''}
<section class="services" aria-label="Services">${groupsHtml}</section>
<section class="past" aria-labelledby="past-title">
  <h2 class="section-title" id="past-title">Past 30 days</h2>
  ${recent.length ? recent.map((i) => incidentBlock(i, { open: false })).join('') : '<p class="empty">No incidents in the last 30 days.</p>'}
</section>
${alertsForm({ groups })}
</div>`;

  return shell({
    title: overall.level === 'up' ? 'VaultSpec Status' : `${overall.title} · VaultSpec Status`,
    description: 'Live status of VaultSpec accounts, Pass and Mail, and email alerts when something breaks.',
    body,
    siteUrl,
    refresh: true,
  });
}

/** A short page after a form or an email link. `action` adds a one-button form (for links that change something). */
export function messagePage({ siteUrl, title, paragraphs = [], action = null, form = null, status = 'info' }) {
  const body = `<div class="wrap narrow">
<section class="message message-${status}">
  <h1>${esc(title)}</h1>
  ${paragraphs.map((p) => `<p>${esc(p)}</p>`).join('')}
  ${action
    ? `<form method="post" action="${esc(action.path)}">${Object.entries(action.fields)
        .map(([k, v]) => `<input type="hidden" name="${esc(k)}" value="${esc(v)}">`)
        .join('')}<button class="btn" type="submit">${esc(action.label)}</button></form>`
    : ''}
  ${form ?? ''}
  <p class="back"><a href="/">Back to the status page</a></p>
</section>
</div>`;
  return shell({ title: `${title} · VaultSpec Status`, description: title, body, siteUrl });
}
