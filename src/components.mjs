// What the status page checks. Each component is working only when every one of its probes passes.
// Probes run from AWS (ap-south-1), outside Railway and outside the mail server.

export const GROUPS = [
  { id: 'accounts', name: 'Accounts' },
  { id: 'pass', name: 'VaultSpec Pass' },
  { id: 'mail', name: 'VaultSpec Mail', note: 'Early access' },
];

export const COMPONENTS = [
  {
    id: 'accounts',
    group: 'accounts',
    name: 'Accounts and sign-in',
    about: 'Your VaultSpec account, Authenticator approvals and backups',
    probes: [{ type: 'http', url: 'https://api.vaultspec.in/health', expect: '"ok":true' }],
  },
  {
    id: 'pass-sync',
    group: 'pass',
    name: 'Pass sync',
    about: 'Saving and syncing your vault in every Pass app',
    probes: [{ type: 'http', url: 'https://pass-api.vaultspec.in/healthz', expect: '"status":"ok"' }],
  },
  {
    id: 'web',
    group: 'pass',
    name: 'Website and Pass on the web',
    about: 'vaultspec.me and pass.vaultspec.me',
    probes: [
      { type: 'http', url: 'https://vaultspec.me/healthz', expect: 'ok' },
      { type: 'http', url: 'https://pass.vaultspec.me/', expect: '<html' },
    ],
  },
  {
    id: 'mail-web',
    group: 'mail',
    name: 'Mail on the web',
    about: 'Signing in, reading and sending at mail.vaultspec.me',
    probes: [{ type: 'http', url: 'https://mail.vaultspec.me/mail-api/health', expect: '"ok":true' }],
  },
  {
    id: 'mail-delivery',
    group: 'mail',
    name: 'Mail delivery',
    about: 'Our mail server taking mail for vaultspecmail.com and vaultspec.me',
    // Lambda can't open port 25, so this reads the Route 53 health check that tests it from many regions
    probes: [{ type: 'route53', healthCheckEnv: 'SMTP_HEALTH_CHECK_ID' }],
  },
];

export const componentById = Object.fromEntries(COMPONENTS.map((c) => [c.id, c]));

/** Component ids for the groups someone chose; every group chosen means "everything", now and later. */
export function componentsForGroups(groupIds) {
  const chosen = GROUPS.filter((g) => groupIds.includes(g.id)).map((g) => g.id);
  if (chosen.length === 0) return [];
  if (chosen.length === GROUPS.length) return ['*'];
  return chosen.map((g) => `group:${g}`);
}

/** Whether a subscriber's choice covers any of these component ids. */
export function wants(subscription, componentIds) {
  if (subscription.includes('*')) return true;
  return componentIds.some((id) => {
    const c = componentById[id];
    return subscription.includes(id) || (c && subscription.includes(`group:${c.group}`));
  });
}

export function describeChoice(subscription) {
  if (subscription.includes('*')) return 'every VaultSpec service';
  const names = GROUPS.filter((g) => subscription.includes(`group:${g.id}`)).map((g) => g.name);
  return names.join(', ').replace(/, ([^,]*)$/, ' and $1');
}

/** "any VaultSpec service", or the chosen products joined with "or", for "when something stops working in …". */
export function scopeText(subscription) {
  const what = describeChoice(subscription);
  return what === 'every VaultSpec service' ? 'any VaultSpec service' : what.replace(' and ', ' or ');
}
