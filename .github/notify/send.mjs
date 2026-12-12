/* Weekender notify job. .github/workflows/notify.yml runs it about every 5 minutes (GitHub can run it later at busy times).
   1. Finds everyone who turned notifications on (groups/<crew>/pushsubs/<uid>).
   2. Reads those crews' RSVPs, chats, meet-up spots and names, and what the last run saw (notify/<hash>, which app users can't read).
   3. core.mjs decides what's new; this sends it with web push and saves what it saw.
   THIS REPO IS PUBLIC, SO ITS ACTIONS LOGS ARE PUBLIC. Log counts only: never crew codes, names, messages or push addresses. */
import * as webpush from 'web-push';
import fs from 'node:fs';
import crypto from 'node:crypto';
import { plan } from './core.mjs';

const PROJECT = 'weekender-kc-ct5rd';
const SITE = 'https://s-small.github.io/weekender/';
const VAPID_PUBLIC = 'BHA3xgdq5U-A6s2aXGvj4tkkSXE80O7nd8CZkF1p0yrMKATV_7ZOi9QZ-e_lHIGUb6Ct6fAHNtgmE-1lj5zoIEI';
const DB = `https://firestore.googleapis.com/v1/projects/${PROJECT}/databases/(default)/documents`;
const TOKEN = process.env.GCP_TOKEN;
const PRIV = process.env.VAPID_PRIVATE;
const DRY = process.env.DRY === '1';
const CREW = /^[A-Za-z0-9_-]{16,64}$/;
const UID = /^[A-Za-z0-9_-]{1,128}$/;
const PUSH_HOSTS = /^(fcm\.googleapis\.com|([a-z0-9-]+\.)*push\.apple\.com|([a-z0-9-]+\.)*push\.services\.mozilla\.com|([a-z0-9-]+\.)*notify\.windows\.com)$/;

if (!TOKEN || (!PRIV && !DRY)) { console.log('Missing credentials'); process.exit(1); }
if (PRIV) webpush.setVapidDetails(SITE, VAPID_PUBLIC, PRIV);

/* ---------- Firestore REST ---------- */
async function api(method, url, body) {
  const r = await fetch(url.startsWith('http') ? url : DB + url, { method, headers: { Authorization: 'Bearer ' + TOKEN, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  if (r.status === 404 && method === 'GET') return null;
  if (!r.ok) { const e = new Error(`Firestore ${method} failed (${r.status})`); e.status = r.status; throw e; }   // no path: it holds the crew code
  return r.json();
}
const val = v => {
  if (!v) return null;
  if ('stringValue' in v) return v.stringValue;
  if ('integerValue' in v) return Number(v.integerValue);
  if ('doubleValue' in v) return v.doubleValue;
  if ('booleanValue' in v) return v.booleanValue;
  if ('timestampValue' in v) return Date.parse(v.timestampValue);
  if ('mapValue' in v) return obj(v.mapValue.fields);
  if ('arrayValue' in v) return (v.arrayValue.values || []).map(val);
  return null;
};
const obj = f => Object.fromEntries(Object.entries(f || {}).map(([k, v]) => [k, val(v)]));
const enc = x => x === null || x === undefined ? { nullValue: null }
  : typeof x === 'string' ? { stringValue: x }
  : typeof x === 'boolean' ? { booleanValue: x }
  : typeof x === 'number' ? (Number.isInteger(x) ? { integerValue: String(x) } : { doubleValue: x })
  : Array.isArray(x) ? { arrayValue: { values: x.map(enc) } }
  : { mapValue: { fields: Object.fromEntries(Object.entries(x).map(([k, v]) => [k, enc(v)])) } };
const parts = name => name.split('/documents/')[1].split('/');

async function listKind(g, kind) {
  const out = {}; let page = '';
  do {
    const r = await api('GET', `/groups/${g}/${kind}?pageSize=300${page ? '&pageToken=' + encodeURIComponent(page) : ''}`);
    for (const d of (r && r.documents) || []) { const u = parts(d.name).pop(); if (UID.test(u)) out[u] = obj(d.fields); }
    page = r && r.nextPageToken;
  } while (page);
  return out;
}

/* ---------- web push ---------- */
const okSub = s => { try { const u = new URL(s.endpoint); return u.protocol === 'https:' && PUSH_HOSTS.test(u.hostname) && s.keys && typeof s.keys.p256dh === 'string' && typeof s.keys.auth === 'string'; } catch (e) { return false; } };
async function push(sub, payload, ttl, urgency) {
  try { await webpush.sendNotification({ endpoint: sub.endpoint, keys: sub.keys }, JSON.stringify(payload), { TTL: ttl, urgency, timeout: 10000 }); return 'sent'; }
  catch (e) { const c = e && e.statusCode; return c === 404 || c === 410 ? 'gone' : 'failed'; }
}

/* ---------- run ---------- */
const events = Object.fromEntries(JSON.parse(fs.readFileSync(new URL('../../events.json', import.meta.url), 'utf8')).events.map(e => [e.id, e]));
const tally = { crews: 0, signedUp: 0, sent: 0, gone: 0, failed: 0, errors: 0, kinds: {} };
const now = Date.now();

const rows = await api('POST', DB.replace(/\/documents$/, '/documents:runQuery'), { structuredQuery: { from: [{ collectionId: 'pushsubs', allDescendants: true }] } });
const crews = {};
for (const row of rows || []) {
  const d = row.document; if (!d) continue;
  const p = parts(d.name); if (p.length !== 4 || p[0] !== 'groups' || p[2] !== 'pushsubs' || !CREW.test(p[1]) || !UID.test(p[3])) continue;
  (crews[p[1]] ??= {})[p[3]] = { ...obj(d.fields), _updated: d.updateTime };
}

for (const [g, subsDocs] of Object.entries(crews)) {
  tally.crews++;
  try {
    const subs = {};
    for (const [u, d] of Object.entries(subsDocs)) { subs[u] = { ...d, subs: (Array.isArray(d.subs) ? d.subs : []).filter(okSub) }; if (subs[u].subs.length) tally.signedUp++; }
    const [rsvps, meet, msgs, people, invites, here] = await Promise.all(['rsvps', 'meet', 'msgs', 'people', 'invites', 'here'].map(k => listKind(g, k)));
    const key = crypto.createHash('sha256').update('weekender:' + g).digest('hex').slice(0, 32);
    const sdoc = await api('GET', `/notify/${key}`);
    let state = null; try { state = sdoc && sdoc.fields && sdoc.fields.s ? JSON.parse(sdoc.fields.s.stringValue) : null; } catch (e) { state = null; }

    const out = plan({ g, data: { rsvps, meet, msgs, people, invites, here, subs }, events, state, now, site: SITE });

    const dead = {};
    for (const n of out.notes) {
      tally.kinds[n.kind] = (tally.kinds[n.kind] || 0) + 1;
      if (DRY) continue;
      const { ttl, ...payload } = n.payload;
      const urgency = n.kind === 'remind' || n.kind === 'meet' ? 'high' : 'normal';
      for (const s of subs[n.uid].subs) {
        if ((dead[n.uid] || new Set()).has(s.endpoint)) continue;
        const r = await push(s, payload, ttl || 4 * 3600, urgency);
        tally[r]++;
        if (r === 'gone') (dead[n.uid] ??= new Set()).add(s.endpoint);
      }
    }
    // Phones that unsubscribed or reinstalled: drop those addresses. Skip if the person changed their doc meanwhile.
    for (const [u, set] of Object.entries(dead)) {
      const keep = (subsDocs[u].subs || []).filter(s => !set.has(s && s.endpoint));
      try { await api('PATCH', `/groups/${g}/pushsubs/${u}?updateMask.fieldPaths=subs&currentDocument.updateTime=${encodeURIComponent(subsDocs[u]._updated)}`, { fields: { subs: enc(keep) } }); }
      catch (e) { tally.errors++; }
    }
    if (!DRY) await api('PATCH', `/notify/${key}`, { fields: { s: { stringValue: JSON.stringify(out.state) }, at: { integerValue: String(now) } } });
  } catch (e) {
    tally.errors++;
    console.log('A crew was skipped:', e && e.status ? `Firestore ${e.status}` : (e && e.name) || 'error');
  }
}
console.log(JSON.stringify({ dry: DRY, ...tally }));
if (tally.errors && !tally.sent && tally.crews) process.exitCode = 1;
