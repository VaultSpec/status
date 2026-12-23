// What the page shows, built from the store: each component's status and last 90 days, open incidents
// and the last 30 days of resolved ones.

import { COMPONENTS, GROUPS } from './components.mjs';

export const DAYS = 90;
const DAY_MS = 86_400_000;

export function dayList(now, n = DAYS) {
  const today = Date.UTC(new Date(now).getUTCFullYear(), new Date(now).getUTCMonth(), new Date(now).getUTCDate());
  return Array.from({ length: n }, (_, i) => new Date(today - (n - 1 - i) * DAY_MS).toISOString().slice(0, 10));
}

/** Shown status: an outage found by the checks wins, then a status set by an open incident, then the checks. */
export function shownStatus(state) {
  if (!state || state.status === 'unknown') return state?.override?.status ?? 'unknown';
  if (state.status === 'down') return 'down';
  return state.override?.status ?? 'up';
}

export async function buildModel(store, now = Date.now()) {
  const days = dayList(now);
  const [states, incidents] = await Promise.all([store.getStates(), store.listIncidents(60)]);
  const history = await Promise.all(COMPONENTS.map((c) => store.getDays(c.id, days[0], days.at(-1))));

  const components = COMPONENTS.map((c, i) => {
    const byDay = Object.fromEntries(history[i].map((d) => [d.day, d]));
    const bars = days.map((day) => {
      const d = byDay[day];
      if (!d || !d.checks) return { day, level: 'none', downMin: 0 };
      const level = d.downMin === 0 ? 'good' : d.downMin < 30 ? 'minor' : 'major';
      return { day, level, downMin: d.downMin };
    });
    const checks = history[i].reduce((n, d) => n + (d.checks ?? 0), 0);
    const down = history[i].reduce((n, d) => n + (d.downMin ?? 0), 0);
    const state = states[c.id];
    return {
      id: c.id,
      group: c.group,
      name: c.name,
      about: c.about,
      status: shownStatus(state),
      since: state?.since ?? null,
      lastCheckAt: state?.lastCheckAt ?? null,
      uptime: checks ? Math.max(0, (checks - down) / checks) : null,
      daysWithData: bars.filter((b) => b.level !== 'none').length,
      bars,
    };
  });

  const open = incidents.filter((i) => !['resolved', 'completed'].includes(i.status));
  const recent = incidents.filter((i) => ['resolved', 'completed'].includes(i.status) && (i.resolvedAt ?? i.startedAt) > now - 30 * DAY_MS);
  const lastCheckAt = Math.max(0, ...components.map((c) => c.lastCheckAt ?? 0)) || null;

  const down = components.filter((c) => c.status === 'down');
  const degraded = components.filter((c) => c.status === 'degraded');
  const maintenance = components.filter((c) => c.status === 'maintenance');
  let overall;
  if (down.length) overall = { level: 'down', title: down.length === 1 ? `${down[0].name} isn't working.` : `${down.length} services aren't working.` };
  else if (degraded.length) overall = { level: 'degraded', title: degraded.length === 1 ? `${degraded[0].name} is having trouble.` : 'Some services are having trouble.' };
  else if (maintenance.length) overall = { level: 'maintenance', title: 'Maintenance in progress.' };
  else if (!lastCheckAt) overall = { level: 'unknown', title: 'Checks are starting.' };
  else overall = { level: 'up', title: 'Everything is working.' };

  return { now, lastCheckAt, overall, groups: GROUPS, components, open, recent };
}
