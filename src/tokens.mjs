// Subscriber ids and links. The id is an HMAC of the address, so links never show the address and ids
// can't be guessed from it. Unsubscribe links are signed; confirmation links carry a random one-time token.

import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

const b64 = (buf) => buf.toString('base64url');

export function makeTokens(secret) {
  if (!secret || secret.length < 32) throw new Error('TOKEN_SECRET must be at least 32 characters');
  const mac = (label, value) => b64(createHmac('sha256', secret).update(`${label}:${value}`).digest()).slice(0, 32);
  const same = (a, b) => {
    const x = Buffer.from(String(a)), y = Buffer.from(String(b));
    return x.length === y.length && timingSafeEqual(x, y);
  };
  return {
    subscriberId: (email) => mac('id', email.trim().toLowerCase()),
    unsubscribeToken: (id) => mac('unsub', id),
    checkUnsubscribe: (id, token) => same(mac('unsub', id), token),
    unsubscribeUrl(siteUrl, id) {
      return `${siteUrl}/unsubscribe?e=${encodeURIComponent(id)}&t=${encodeURIComponent(mac('unsub', id))}`;
    },
    newConfirmToken: () => b64(randomBytes(24)),
    hash: (token) => b64(createHash('sha256').update(String(token)).digest()),
    same,
  };
}
