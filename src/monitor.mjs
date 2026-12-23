// Runs once a minute. Turns check results into each component's state, opens an incident when a component
// has failed three checks in a row, resolves it after two good checks, and emails the people who asked.

import { COMPONENTS } from './components.mjs';
import { checkComponent } from './probe.mjs';

export const FAIL_AFTER = 3;
export const RECOVER_AFTER = 2;
// No more than this many automatic emails per component in six hours, so a flapping service doesn't flood inboxes
export const EMAIL_CAP = 4;
const SIX_HOURS = 6 * 60 * 60 * 1000;

/** Pure: the next state of one component and what happened. Times are epoch milliseconds. */
export function step(prev, result, now) {
  const s = { status: 'unknown', fails: 0, passes: 0, emails: [], ...prev };
  const events = [];
  if (result.ok) {
    s.passes += 1;
    s.fails = 0;
    s.firstFailAt = null;
    if (s.status === 'down' && s.passes >= RECOVER_AFTER) {
      events.push({ type: 'recovered', at: now, downSince: s.downSince });
      s.status = 'up';
      s.since = now;
      s.downSince = null;
    } else if (s.status === 'unknown') {
      s.status = 'up';
      s.since = now;
    }
  } else {
    s.fails += 1;
    s.passes = 0;
    if (s.fails === 1) s.firstFailAt = now;
    if (s.status !== 'down' && s.fails >= FAIL_AFTER) {
      s.status = 'down';
      s.downSince = s.firstFailAt;
      s.since = s.firstFailAt;
      events.push({ type: 'down', at: now, downSince: s.firstFailAt, detail: result.detail });
    }
  }
  s.lastCheckAt = now;
  s.lastMs = result.ms;
  s.lastDetail = result.ok ? null : result.detail;
  return { state: s, events };
}

export function canEmail(state, now) {
  return (state.emails ?? []).filter((t) => now - t < SIX_HOURS).length < EMAIL_CAP;
}

const clock = (ms) => new Date(ms).toISOString().slice(11, 16) + ' UTC';
export const minutesBetween = (a, b) => Math.max(1, Math.round((b - a) / 60000));
export function duration(min) {
  if (min < 60) return `${min} minute${min === 1 ? '' : 's'}`;
  const h = Math.floor(min / 60), m = min % 60;
  return `${h} hour${h === 1 ? '' : 's'}${m ? ` ${m} minute${m === 1 ? '' : 's'}` : ''}`;
}

/**
 * deps: { store, notify(incident, update), teamAlert(subject, text), check?(component), now?() }
 */
export async function runMonitor(deps) {
  const { store, notify, teamAlert } = deps;
  const now = deps.now?.() ?? Date.now();
  if (!(await store.acquireLock('monitor', now, 55_000))) return { skipped: true };
  try {
    const states = await store.getStates();
    const check = deps.check ?? ((c) => checkComponent(c, deps.probeDeps));
    const results = await Promise.all(COMPONENTS.map((c) => check(c)));
    const day = new Date(now).toISOString().slice(0, 10);

    for (const [i, component] of COMPONENTS.entries()) {
      const { state, events } = step(states[component.id], results[i], now);
      for (const ev of events) {
        if (ev.type === 'down') {
          const body = `Our checks haven't been able to reach ${component.name} since ${clock(ev.downSince)}. We're looking into it and will email again when it's working.`;
          const incident = await store.createIncident({
            title: `${component.name} isn't working`,
            components: [component.id],
            impact: 'outage',
            auto: true,
            startedAt: ev.downSince,
            update: { at: now, status: 'investigating', body },
          });
          state.incidentId = incident.id;
          state.downEmailed = false;
          if (canEmail(state, now)) {
            await notify(incident, incident.updates.at(-1));
            state.downEmailed = true;
            state.emails = [...(state.emails ?? []).filter((t) => now - t < SIX_HOURS), now];
          }
          await teamAlert(`DOWN: ${component.name}`, `${component.name} has failed ${FAIL_AFTER} checks in a row since ${clock(ev.downSince)} (${ev.detail ?? 'no detail'}).`);
        } else if (ev.type === 'recovered') {
          const mins = minutesBetween(ev.downSince, now);
          const body = `${component.name} is working again. It was unavailable for about ${duration(mins)}, from ${clock(ev.downSince)} to ${clock(now)}.`;
          if (state.incidentId) {
            const incident = await store.updateIncident(state.incidentId, {
              status: 'resolved',
              resolvedAt: now,
              update: { at: now, status: 'resolved', body, subject: `Resolved: ${component.name} is working again` },
            });
            if (state.downEmailed && incident) {
              await notify(incident, incident.updates.at(-1));
              state.emails = [...(state.emails ?? []).filter((t) => now - t < SIX_HOURS), now];
            }
          }
          await teamAlert(`UP: ${component.name}`, `${component.name} is working again after about ${duration(mins)}.`);
          state.incidentId = null;
          state.downEmailed = false;
        }
      }
      await store.putState(component.id, state);
      await store.addDay(component.id, day, state.status === 'down');
    }
    return { results: Object.fromEntries(COMPONENTS.map((c, i) => [c.id, results[i]])) };
  } finally {
    await store.releaseLock('monitor');
  }
}
