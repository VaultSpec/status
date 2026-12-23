// Post an incident or maintenance to status.vaultspec.me and email subscribers. Needs AWS access
// (profile vaultspec); the update runs inside the status Lambda.
//
//   npm run incident -- list
//   npm run incident -- open --title "Slow mail delivery" --components mail-delivery --impact degraded \
//       --message "Some mail is arriving a few minutes late. We're on it."
//   npm run incident -- open --impact maintenance --starts-at 2027-01-10T03:00Z --title "Mail server upgrade" \
//       --components mail-web,mail-delivery --message "Mail may be unavailable for up to 15 minutes."
//   npm run incident -- update <id> --status identified --message "..."     (identified | monitoring | in-progress)
//   npm run incident -- resolve <id> --message "..."
// Add --no-email to update the page without emailing anyone.

import { InvokeCommand, LambdaClient } from '@aws-sdk/client-lambda';

const [action, ...rest] = process.argv.slice(2);
const args = {};
const positional = [];
for (let i = 0; i < rest.length; i += 1) {
  if (rest[i].startsWith('--')) {
    const key = rest[i].slice(2);
    if (key === 'no-email') args.notify = false;
    else args[key] = rest[(i += 1)];
  } else positional.push(rest[i]);
}

if (!['list', 'open', 'update', 'resolve'].includes(action)) {
  console.error('usage: incident list | open --title --components --message [--impact outage|degraded|maintenance] [--status] [--starts-at] | update <id> --status --message | resolve <id> --message [--no-email]');
  process.exit(2);
}

const payload = {
  job: 'incident',
  action,
  id: positional[0],
  title: args.title,
  components: args.components?.split(',').map((s) => s.trim()).filter(Boolean),
  impact: args.impact,
  status: args.status,
  message: args.message,
  startsAt: args['starts-at'],
  notify: args.notify,
};

process.env.AWS_PROFILE ??= 'vaultspec';
const client = new LambdaClient({ region: 'ap-south-1' });
const out = await client.send(new InvokeCommand({ FunctionName: 'vaultspec-status', Payload: Buffer.from(JSON.stringify(payload)) }));
const result = JSON.parse(Buffer.from(out.Payload ?? []).toString() || 'null');
if (out.FunctionError) {
  console.error('failed:', result?.errorMessage ?? result);
  process.exit(1);
}
if (action === 'list') {
  for (const i of result.incidents) console.log(`${i.id}  ${i.status.padEnd(13)} ${i.impact.padEnd(11)} ${i.title}`);
} else {
  console.log(`${result.incident.id}  ${result.incident.status}  emailed ${result.emailed}`);
}
