// Storage: DynamoDB in production, memory for tests and the local preview. Same methods on both.
//
// Table layout (one table, pk + sk):
//   COMP#<id>     STATE          the component's current state
//   COMP#<id>     DAY#<date>     checks and minutes down that day (kept 100 days)
//   INC           <incident id>  an incident and its updates (ids sort by start time)
//   SUB#<id>      SUB            a subscriber; gsi1pk = SUBS once confirmed
//   RATE#<key>    RATE           a counter that expires
//   LOCK#<name>   LOCK           so two monitor runs never overlap

import { randomBytes } from 'node:crypto';

const DAY_TTL = 100 * 24 * 60 * 60;
const sec = (ms) => Math.floor(ms / 1000);

export function incidentId(startedAt) {
  const d = new Date(startedAt).toISOString();
  return `${d.slice(0, 10)}-${d.slice(11, 13)}${d.slice(14, 16)}-${randomBytes(3).toString('hex')}`;
}

function newIncident({ title, components, impact, auto = false, startedAt, update }) {
  return {
    id: incidentId(startedAt),
    title,
    components,
    impact,
    auto,
    status: update.status,
    startedAt,
    resolvedAt: null,
    updates: [update],
  };
}

function applyUpdate(incident, { status, resolvedAt, update }) {
  return {
    ...incident,
    status: status ?? update?.status ?? incident.status,
    resolvedAt: resolvedAt ?? incident.resolvedAt,
    updates: update ? [...incident.updates, update] : incident.updates,
  };
}

export function memoryStore() {
  const states = new Map(), days = new Map(), incidents = new Map(), subs = new Map(), rates = new Map(), locks = new Map();
  return {
    async acquireLock(name, now, ttlMs) {
      const held = locks.get(name);
      if (held && held > now) return false;
      locks.set(name, now + ttlMs);
      return true;
    },
    async releaseLock(name) { locks.delete(name); },
    async getStates() { return Object.fromEntries([...states].map(([k, v]) => [k, structuredClone(v)])); },
    async putState(id, state) { states.set(id, structuredClone(state)); },
    async addDay(id, day, down) {
      const key = `${id}|${day}`;
      const d = days.get(key) ?? { day, checks: 0, downMin: 0 };
      d.checks += 1;
      if (down) d.downMin += 1;
      days.set(key, d);
    },
    async getDays(id, from, to) {
      return [...days].filter(([k, v]) => k.startsWith(`${id}|`) && v.day >= from && v.day <= to).map(([, v]) => ({ ...v }));
    },
    async createIncident(input) {
      const inc = newIncident(input);
      incidents.set(inc.id, inc);
      return structuredClone(inc);
    },
    async updateIncident(id, change) {
      const inc = incidents.get(id);
      if (!inc) return null;
      const next = applyUpdate(inc, change);
      incidents.set(id, next);
      return structuredClone(next);
    },
    async getIncident(id) { return incidents.has(id) ? structuredClone(incidents.get(id)) : null; },
    async listIncidents(limit = 50) {
      return [...incidents.values()].sort((a, b) => (a.id < b.id ? 1 : -1)).slice(0, limit).map((i) => structuredClone(i));
    },
    async getSub(id) { return subs.has(id) ? structuredClone(subs.get(id)) : null; },
    async putPending(id, { email, tokenHash, expiresAt, components, now }) {
      const prev = subs.get(id);
      subs.set(id, { id, email, confirmed: false, components: [], createdAt: now, ...prev, pending: { tokenHash, expiresAt, components } });
    },
    async confirmSub(id, components, now) {
      const s = subs.get(id);
      if (!s) return;
      subs.set(id, { ...s, confirmed: true, confirmedAt: now, components, pending: null });
    },
    async deleteSub(id) { subs.delete(id); },
    async listConfirmed() { return [...subs.values()].filter((s) => s.confirmed).map((s) => structuredClone(s)); },
    async rateHit(key, windowSec, now) {
      const r = rates.get(key);
      const fresh = !r || r.until <= now;
      const next = fresh ? { n: 1, until: now + windowSec * 1000 } : { ...r, n: r.n + 1 };
      rates.set(key, next);
      return next.n;
    },
  };
}

export async function dynamoStore({ table, client }) {
  const lib = await import('@aws-sdk/lib-dynamodb');
  const { DynamoDBClient } = await import('@aws-sdk/client-dynamodb');
  const doc = lib.DynamoDBDocumentClient.from(client ?? new DynamoDBClient({}), {
    marshallOptions: { removeUndefinedValues: true, convertClassInstanceToMap: true },
  });
  const send = (Cmd, input) => doc.send(new Cmd({ TableName: table, ...input }));
  const { GetCommand, PutCommand, UpdateCommand, DeleteCommand, QueryCommand } = lib;

  async function queryAll(input) {
    const items = [];
    let ExclusiveStartKey;
    do {
      const out = await send(QueryCommand, { ...input, ExclusiveStartKey });
      items.push(...(out.Items ?? []));
      ExclusiveStartKey = out.LastEvaluatedKey;
    } while (ExclusiveStartKey);
    return items;
  }
  const strip = ({ pk, sk, gsi1pk, gsi1sk, ttl, ...rest }) => rest;

  return {
    async acquireLock(name, now, ttlMs) {
      try {
        await send(PutCommand, {
          Item: { pk: `LOCK#${name}`, sk: 'LOCK', until: now + ttlMs, ttl: sec(now + ttlMs) + 3600 },
          ConditionExpression: 'attribute_not_exists(pk) OR #u < :now',
          ExpressionAttributeNames: { '#u': 'until' },
          ExpressionAttributeValues: { ':now': now },
        });
        return true;
      } catch (err) {
        if (err.name === 'ConditionalCheckFailedException') return false;
        throw err;
      }
    },
    async releaseLock(name) { await send(DeleteCommand, { Key: { pk: `LOCK#${name}`, sk: 'LOCK' } }); },

    async getStates() {
      const { COMPONENTS } = await import('./components.mjs');
      const out = await Promise.all(COMPONENTS.map((c) => send(GetCommand, { Key: { pk: `COMP#${c.id}`, sk: 'STATE' } })));
      return Object.fromEntries(out.filter((o) => o.Item).map((o) => [o.Item.pk.slice(5), strip(o.Item)]));
    },
    async putState(id, state) { await send(PutCommand, { Item: { pk: `COMP#${id}`, sk: 'STATE', ...state } }); },
    async addDay(id, day, down) {
      await send(UpdateCommand, {
        Key: { pk: `COMP#${id}`, sk: `DAY#${day}` },
        UpdateExpression: 'ADD checks :one, downMin :down SET #day = :day, #ttl = :ttl',
        ExpressionAttributeNames: { '#day': 'day', '#ttl': 'ttl' },
        ExpressionAttributeValues: { ':one': 1, ':down': down ? 1 : 0, ':day': day, ':ttl': sec(Date.parse(day)) + DAY_TTL },
      });
    },
    async getDays(id, from, to) {
      const items = await queryAll({
        KeyConditionExpression: 'pk = :pk AND sk BETWEEN :a AND :b',
        ExpressionAttributeValues: { ':pk': `COMP#${id}`, ':a': `DAY#${from}`, ':b': `DAY#${to}` },
      });
      return items.map((i) => ({ day: i.day, checks: i.checks ?? 0, downMin: i.downMin ?? 0 }));
    },

    async createIncident(input) {
      const inc = newIncident(input);
      await send(PutCommand, { Item: { pk: 'INC', sk: inc.id, ...inc } });
      return inc;
    },
    async updateIncident(id, change) {
      const cur = await send(GetCommand, { Key: { pk: 'INC', sk: id } });
      if (!cur.Item) return null;
      const next = applyUpdate(strip(cur.Item), change);
      await send(PutCommand, { Item: { pk: 'INC', sk: id, ...next } });
      return next;
    },
    async getIncident(id) {
      const out = await send(GetCommand, { Key: { pk: 'INC', sk: id } });
      return out.Item ? strip(out.Item) : null;
    },
    async listIncidents(limit = 50) {
      const out = await send(QueryCommand, {
        KeyConditionExpression: 'pk = :pk',
        ExpressionAttributeValues: { ':pk': 'INC' },
        ScanIndexForward: false,
        Limit: limit,
      });
      return (out.Items ?? []).map(strip);
    },

    async getSub(id) {
      const out = await send(GetCommand, { Key: { pk: `SUB#${id}`, sk: 'SUB' } });
      return out.Item ? strip(out.Item) : null;
    },
    async putPending(id, { email, tokenHash, expiresAt, components, now }) {
      // A new subscriber expires with its link; a confirmed one keeps its current choice until the new link is used
      await send(UpdateCommand, {
        Key: { pk: `SUB#${id}`, sk: 'SUB' },
        UpdateExpression:
          'SET #id = :id, email = :email, pending = :pending, createdAt = if_not_exists(createdAt, :now), confirmed = if_not_exists(confirmed, :no), components = if_not_exists(components, :none)',
        ExpressionAttributeNames: { '#id': 'id' },
        ExpressionAttributeValues: {
          ':id': id, ':email': email, ':now': now, ':no': false, ':none': [],
          ':pending': { tokenHash, expiresAt, components },
        },
      });
      await send(UpdateCommand, {
        Key: { pk: `SUB#${id}`, sk: 'SUB' },
        UpdateExpression: 'SET #ttl = :ttl',
        ConditionExpression: 'confirmed = :no',
        ExpressionAttributeNames: { '#ttl': 'ttl' },
        ExpressionAttributeValues: { ':ttl': sec(expiresAt) + 86400, ':no': false },
      }).catch((err) => { if (err.name !== 'ConditionalCheckFailedException') throw err; });
    },
    async confirmSub(id, components, now) {
      await send(UpdateCommand, {
        Key: { pk: `SUB#${id}`, sk: 'SUB' },
        UpdateExpression: 'SET confirmed = :yes, confirmedAt = :now, components = :c, gsi1pk = :subs, gsi1sk = :id REMOVE pending, #ttl',
        ConditionExpression: 'attribute_exists(pk)',
        ExpressionAttributeNames: { '#ttl': 'ttl' },
        ExpressionAttributeValues: { ':yes': true, ':now': now, ':c': components, ':subs': 'SUBS', ':id': id },
      });
    },
    async deleteSub(id) { await send(DeleteCommand, { Key: { pk: `SUB#${id}`, sk: 'SUB' } }); },
    async listConfirmed() {
      const items = await queryAll({
        IndexName: 'gsi1',
        KeyConditionExpression: 'gsi1pk = :subs',
        ExpressionAttributeValues: { ':subs': 'SUBS' },
      });
      return items.map(strip);
    },
    async rateHit(key, windowSec, now) {
      const bucket = Math.floor(now / 1000 / windowSec);
      const out = await send(UpdateCommand, {
        Key: { pk: `RATE#${key}#${bucket}`, sk: 'RATE' },
        UpdateExpression: 'ADD n :one SET #ttl = :ttl',
        ExpressionAttributeNames: { '#ttl': 'ttl' },
        ExpressionAttributeValues: { ':one': 1, ':ttl': (bucket + 2) * windowSec },
        ReturnValues: 'UPDATED_NEW',
      });
      return out.Attributes.n;
    },
  };
}
