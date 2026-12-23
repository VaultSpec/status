// One check of one component: every probe must pass. A failed probe is tried once more after a short
// pause, so a single dropped connection doesn't count as a failure.

const USER_AGENT = 'VaultSpecStatus/1 (+https://status.vaultspec.me)';

export async function httpProbe(probe, { fetchImpl = fetch, timeoutMs = 8000 } = {}) {
  const started = Date.now();
  try {
    const res = await fetchImpl(probe.url, {
      signal: AbortSignal.timeout(timeoutMs),
      headers: { 'user-agent': USER_AGENT, 'cache-control': 'no-cache' },
      redirect: 'manual',
    });
    const body = (await res.text()).slice(0, 65536);
    const ms = Date.now() - started;
    if (res.status !== 200) return { ok: false, ms, detail: `HTTP ${res.status}` };
    if (probe.expect && !body.includes(probe.expect)) return { ok: false, ms, detail: 'unexpected response' };
    return { ok: true, ms };
  } catch (err) {
    const ms = Date.now() - started;
    return { ok: false, ms, detail: err?.name === 'TimeoutError' ? 'timed out' : 'connection failed' };
  }
}

/** Route 53 checkers in many regions; healthy when at least half of them connect. */
export async function route53Probe(probe, { route53, env = process.env } = {}) {
  const id = env[probe.healthCheckEnv];
  if (!id) return { ok: false, ms: 0, detail: 'not configured' };
  const started = Date.now();
  try {
    const { GetHealthCheckStatusCommand } = await import('@aws-sdk/client-route-53');
    const out = await route53.send(new GetHealthCheckStatusCommand({ HealthCheckId: id }));
    const reports = (out.HealthCheckObservations ?? []).map((o) => o.StatusReport?.Status ?? '');
    const good = reports.filter((s) => s.startsWith('Success')).length;
    const ms = Date.now() - started;
    if (reports.length === 0) return { ok: false, ms, detail: 'no reports' };
    return good * 2 >= reports.length ? { ok: true, ms } : { ok: false, ms, detail: `${good} of ${reports.length} regions connected` };
  } catch {
    return { ok: false, ms: Date.now() - started, detail: 'check unavailable' };
  }
}

export async function checkComponent(component, deps = {}) {
  const runOne = (p) => (p.type === 'route53' ? route53Probe(p, deps) : httpProbe(p, deps));
  const sleep = deps.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  const results = await Promise.all(
    component.probes.map(async (p) => {
      const first = await runOne(p);
      if (first.ok) return first;
      await sleep(2000);
      return runOne(p);
    }),
  );
  const failed = results.find((r) => !r.ok);
  return { ok: !failed, ms: Math.max(...results.map((r) => r.ms)), detail: failed?.detail ?? null };
}
