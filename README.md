# VaultSpec Status

The code behind [status.vaultspec.me](https://status.vaultspec.me). It checks every VaultSpec service once a minute from outside our own servers, shows 90 days of history, and emails people who asked for alerts when something stops working and again when it's fixed.

It runs on AWS (Lambda, DynamoDB, API Gateway, EventBridge Scheduler), apart from the services it checks.

## What it checks

| Component | Check |
|---|---|
| Accounts and sign-in | `https://api.vaultspec.in/health` |
| Pass sync | `https://pass-api.vaultspec.in/healthz` |
| Website and Pass on the web | `https://vaultspec.me/healthz` and `https://pass.vaultspec.me/` |
| Mail on the web | `https://mail.vaultspec.me/mail-api/health` |
| Mail delivery | A Route 53 health check on the mail server's port 25 (Lambda can't open port 25) |

A failed check is retried once. A component is marked down after three failed checks in a row and back up after two good ones. Each change opens or resolves an incident, emails the subscribers who chose that service, and alerts the team. A service that keeps flapping sends at most four automatic emails in six hours.

## Alerts

- Double opt-in: the emailed link opens a page with a button, so mail scanners that open links can't sign anyone up.
- Every alert has a one-click unsubscribe ([RFC 8058](https://www.rfc-editor.org/rfc/rfc8058)). Unsubscribing deletes the address.
- Addresses are stored only for these alerts. Links carry an HMAC id, never the address.
- Rate limits: five sign-ups per network address per hour, three confirmation emails per address per day.

## Develop

```bash
npm install
npm test
npm run preview        # http://localhost:8787 with made-up history; emails are printed, not sent
SCENARIO=down npm run preview
```

## Deploy

Needs the AWS profile `vaultspec`. Secrets live in SSM Parameter Store: `/vaultspec-status/TOKEN_SECRET` (signs links; changing it breaks existing unsubscribe links) and `/vaultspec-status/RESEND_API_KEY`.

```bash
bash infra/deploy.sh
```

## Post an incident

```bash
npm run incident -- open --title "Slow mail delivery" --components mail-delivery --impact degraded \
  --message "Some mail is arriving a few minutes late. We're on it."
npm run incident -- update <id> --status identified --message "..."
npm run incident -- resolve <id> --message "..."
npm run incident -- list
```

Impacts: `outage`, `degraded`, `maintenance` (with `--starts-at` for planned work). Add `--no-email` to update the page without emailing anyone.
