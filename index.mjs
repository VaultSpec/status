// Lambda entry. Secrets come from SSM Parameter Store (/vaultspec-status/*) at cold start.

import { createApp } from './src/app.mjs';
import { resendMailer } from './src/mail.mjs';
import { dynamoStore } from './src/store.mjs';
import { makeTokens } from './src/tokens.mjs';

let appPromise;

async function build() {
  const env = process.env;
  const [{ SSMClient, GetParametersCommand }, { Route53Client }, { SNSClient, PublishCommand }] = await Promise.all([
    import('@aws-sdk/client-ssm'),
    import('@aws-sdk/client-route-53'),
    import('@aws-sdk/client-sns'),
  ]);
  const names = ['TOKEN_SECRET', 'RESEND_API_KEY'].map((n) => `${env.PARAM_PREFIX}/${n}`);
  const out = await new SSMClient({}).send(new GetParametersCommand({ Names: names, WithDecryption: true }));
  const secret = (n) => {
    const p = out.Parameters?.find((x) => x.Name === `${env.PARAM_PREFIX}/${n}`);
    if (!p?.Value) throw new Error(`missing parameter ${n}`);
    return p.Value;
  };
  const sns = new SNSClient({});
  return createApp({
    store: await dynamoStore({ table: env.TABLE }),
    mailer: resendMailer({ apiKey: secret('RESEND_API_KEY'), from: env.MAIL_FROM, replyTo: env.REPLY_TO }),
    tokens: makeTokens(secret('TOKEN_SECRET')),
    siteUrl: env.SITE_URL,
    probeDeps: { route53: new Route53Client({ region: 'us-east-1' }) },
    teamAlert: async (subject, text) => {
      if (!env.TEAM_TOPIC_ARN) return;
      await sns
        .send(new PublishCommand({ TopicArn: env.TEAM_TOPIC_ARN, Subject: `VaultSpec status: ${subject}`.slice(0, 99), Message: `${text}\n\n${env.SITE_URL}` }))
        .catch((err) => console.error('team alert failed', err.message));
    },
  });
}

export const handler = async (event) => {
  appPromise ??= build().catch((err) => {
    appPromise = undefined;
    throw err;
  });
  const app = await appPromise;
  if (event?.requestContext?.http) return app.http(event);
  if (event?.job === 'monitor') return app.monitor();
  if (event?.job === 'incident') return app.incident(event);
  throw new Error('unknown event');
};
