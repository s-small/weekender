/* Weekender notify job: decides what to send. No network here, so it can be tested with made-up crews (test.mjs).
   Compares the crew's data now with what the last run saw (state) and returns the notifications plus the new state.
   Everyone it notifies turned notifications on for themselves; each type can be switched off in their prefs. */

const OKST = { going: 1, maybe: 1, no: 1 };
const EID = /^[\w.:~@+-]{1,64}$/;
const GHOST_MS = 30 * 60e3;   // a sign-in moves plans to a new account within seconds; 30 min covers a delayed run
const FRESH_MS = 2 * 3600e3;  // never announce chat or meet-ups older than this
const REMIND_MS = 65 * 60e3;  // "starts in 1 hour", with room for a late run
const TEST_MS = 60 * 60e3;
const HERE_MS = 45 * 60e3;   // a check-in is news for the first 45 minutes
const MAX_PER_RUN = 4;
const ORDER = ['remind', 'invite', 'meet', 'test', 'here', 'way', 'msgs', 'going'];
const DAY = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

export const firstName = n => String(n || '').trim().split(/\s+/)[0].slice(0, 24) || 'Someone';
export const clip = (s, n) => { s = String(s || '').replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n - 1) + '…' : s; };
export const mins = t => { const m = /^(\d{1,2})(?::(\d{2}))?\s*([AP])M/i.exec(t || ''); if (!m) return -1; let h = +m[1] % 12; if (/p/i.test(m[3])) h += 12; return h * 60 + (+m[2] || 0); };

/* Minutes the zone is ahead of UTC at time t. */
/** A clock time in Kansas City, like "10:55 PM". */
export function clockKC(t) {
  return new Intl.DateTimeFormat('en-US', { timeZone: 'America/Chicago', hour: 'numeric', minute: '2-digit' }).format(new Date(t)).replace(/[\u202f\u00a0]/g, ' ');
}
export function tzOffset(t, tz) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })
    .formatToParts(new Date(t)).map(x => [x.type, x.value]));
  return Math.round((Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour % 24, +p.minute) - t) / 60000);
}
/* An event's start as epoch ms, read as Kansas City time. null when the listing has no time. */
export function startOf(ev, tz = 'America/Chicago') {
  const m = mins(ev && ev.start); if (m < 0) return null;
  const [y, mo, d] = String(ev.date).split('-').map(Number);
  const guess = Date.UTC(y, mo - 1, d, Math.floor(m / 60), m % 60);
  let t = guess - tzOffset(guess, tz) * 60000;
  const o2 = tzOffset(t, tz); t = guess - o2 * 60000;
  return t;
}
const dayEnd = ev => startOf({ date: ev.date, start: '11:59 PM' });
const upcoming = (ev, now) => dayEnd(ev) + 4 * 3600e3 > now;   // late shows run past midnight
export const when = ev => { const [y, m, d] = String(ev.date).split('-').map(Number); const day = DAY[new Date(Date.UTC(y, m - 1, d, 12)).getUTCDay()]; return ev.start ? `${day} ${ev.start}` : day; };
const time12 = t => { const m = /^(\d{2}):(\d{2})$/.exec(t || ''); if (!m) return ''; const h = +m[1]; return `${h % 12 || 12}:${m[2]} ${h < 12 ? 'AM' : 'PM'}`; };

const normR = r => { const o = {}; for (const [e, s] of Object.entries(r && typeof r === 'object' ? r : {})) if (EID.test(e) && OKST[s]) o[e] = s; return o; };
const goingOf = r => Object.keys(r).filter(e => r[e] === 'going');

/**
 * @param g      crew code (only used to build links; never logged)
 * @param data   {rsvps:{uid:{r}}, meet:{uid:{m}}, msgs:{uid:{list}}, invites:{uid:{list:[{id,e,to,ts}]}}, here:{uid:{list:[{e,ts}]}},
 *                people:{uid:{name}}, subs:{uid:{subs,prefs,testAt}}}
 * @param events {eid:{title,venue,date,start}}
 * @param state  what the last run saw, or null for a crew's first run (then only reminders and tests go out)
 */
export function plan({ g, data, events, state, now, site }) {
  const base = !state || state.v !== 1;
  const S = base ? {} : state;
  const notes = [];
  const add = (uid, kind, p) => notes.push({ uid, kind, payload: p });
  const subsOf = u => (data.subs[u] && Array.isArray(data.subs[u].subs) ? data.subs[u].subs : []);
  const listeners = Object.keys(data.subs || {}).filter(u => subsOf(u).length);
  const wants = (u, k) => { const p = data.subs[u] && data.subs[u].prefs; return !p || p[k] !== false; };
  const name = u => firstName(data.people[u] && data.people[u].name);
  const link = h => `${site}?g=${encodeURIComponent(g)}${h || ''}`;
  const ev = e => events[e];

  /* Going */
  const prevR = S.r || {};
  const curR = {};
  for (const [u, d] of Object.entries(data.rsvps || {})) curR[u] = normR(d && d.r);
  let ghosts = (S.ghosts || []).filter(x => now - x.at < GHOST_MS);
  for (const u of Object.keys(prevR)) if (!curR[u]) { const gs = goingOf(prevR[u]); if (gs.length) ghosts.push({ g: gs, at: now }); }
  if (!base) for (const [u, r] of Object.entries(curR)) {
    const before = prevR[u] || {};
    const fresh = goingOf(r).filter(e => before[e] !== 'going' && ev(e) && upcoming(ev(e), now));
    if (!fresh.length) continue;
    // Signing in moves someone's plans from their old visit to their account. Those aren't new plans.
    const gi = ghosts.findIndex(x => fresh.every(e => x.g.includes(e)));
    if (gi >= 0) { ghosts.splice(gi, 1); continue; }
    for (const e of fresh) for (const to of listeners) if (to !== u && wants(to, 'going'))
      add(to, 'going', { title: `${name(u)} is going to ${clip(ev(e).title, 60)}`, body: `${when(ev(e))} · ${clip(ev(e).venue, 40)}`, tag: 'going-' + e, url: link('#event-' + e) });
  }

  /* Chat */
  const prevIds = new Set(S.msgIds || []);
  const curIds = [];
  const posted = (u, e) => ((data.msgs[u] && data.msgs[u].list) || []).some(m => m && m.eid === e);
  const threads = {};
  for (const [u, d] of Object.entries(data.msgs || {})) for (const m of ((d && Array.isArray(d.list)) ? d.list : [])) {
    if (!m || typeof m.id !== 'string' || typeof m.text !== 'string') continue;
    curIds.push(m.id);
    if (base || prevIds.has(m.id) || !(now - (+m.ts || 0) < FRESH_MS) || !m.text.trim()) continue;
    const crew = m.eid === 'crew';
    if (!crew && !ev(m.eid)) continue;
    for (const to of listeners) {
      if (to === u || !wants(to, 'msgs')) continue;
      const st = (curR[to] || {})[m.eid];
      if (!crew && st !== 'going' && st !== 'maybe' && !posted(to, m.eid)) continue;
      ((threads[to] ??= {})[m.eid] ??= []).push({ u, text: m.text, ts: +m.ts || 0 });
    }
  }
  for (const [to, byE] of Object.entries(threads)) for (const [e, ms] of Object.entries(byE)) {
    ms.sort((a, b) => a.ts - b.ts);
    const last = ms[ms.length - 1], th = e === 'crew' ? 'Your crew' : clip(ev(e).title, 50);
    add(to, 'msgs', { title: ms.length > 1 ? `${th} · ${ms.length} new messages` : th, body: `${name(last.u)}: ${clip(last.text, 140)}`, tag: 'chat-' + e, url: link('#chats') });
  }

  /* Meet-up spots */
  const prevMeet = new Set(S.meet || []);
  const curMeet = [];
  for (const [u, d] of Object.entries(data.meet || {})) for (const [e, x] of Object.entries((d && d.m) || {})) {
    if (!x || !(+x.ts > 0)) continue;
    const k = e + '|' + x.ts; curMeet.push(k);
    if (base || prevMeet.has(k) || typeof x.spot !== 'string' || !x.spot.trim() || !ev(e) || !(now - x.ts < FRESH_MS)) continue;
    const at = time12(x.time);
    for (const to of listeners) if (to !== u && wants(to, 'meet') && (curR[to] || {})[e] === 'going')
      add(to, 'meet', { title: `Meet-up for ${clip(ev(e).title, 50)}`, body: `${name(u)}: ${clip(x.spot, 80)}${at ? ' at ' + at : ''}`, tag: 'meet-' + e, url: link('#event-' + e) });
  }

  /* Invites in the app: only to the people picked, and not if they already answered */
  const invBase = base || !Array.isArray(S.inv);
  const prevInv = new Set(S.inv || []);
  const curInv = [];
  for (const [u, d] of Object.entries(data.invites || {})) for (const x of ((d && Array.isArray(d.list)) ? d.list : [])) {
    if (!x || typeof x.id !== 'string' || typeof x.e !== 'string' || !Array.isArray(x.to)) continue;
    curInv.push(x.id);
    if (invBase || prevInv.has(x.id) || !(now - (+x.ts || 0) < FRESH_MS) || !ev(x.e) || !upcoming(ev(x.e), now)) continue;
    for (const to of new Set(x.to)) {
      if (to === u || !listeners.includes(to) || !wants(to, 'invite')) continue;
      const st = (curR[to] || {})[x.e];
      if (st === 'going' || st === 'maybe' || st === 'no') continue;
      add(to, 'invite', { title: `${name(u)} invited you to ${clip(ev(x.e).title, 50)}`, body: `${when(ev(x.e))} · ${clip(ev(x.e).venue, 40)}. Tap to answer.`, tag: 'inv-' + x.e, url: link('#event-' + x.e) });
    }
  }

  /* Check-ins and "On my way" ({s:'way', eta minutes}): to people going or maybe to the same event */
  const hereBase = base || !Array.isArray(S.here);
  const prevHere = new Set(S.here || []);
  const curHere = [];
  for (const [u, d] of Object.entries(data.here || {})) for (const x of ((d && Array.isArray(d.list)) ? d.list : [])) {
    if (!x || typeof x.e !== 'string' || !(+x.ts > 0)) continue;
    const k = u + '|' + x.e + '|' + x.ts; curHere.push(k);
    if (hereBase || prevHere.has(k) || !(now - x.ts < HERE_MS) || !ev(x.e) || x.s === 'home') continue; // "Made it home" shows in the app only
    for (const to of listeners) {
      if (to === u || !wants(to, 'here')) continue;
      const st = (curR[to] || {})[x.e];
      if (st !== 'going' && st !== 'maybe') continue;
      if (x.s === 'way') {
        const eta = +x.eta > 0 && +x.eta <= 120 ? clockKC(x.ts + x.eta * 60e3) : '';
        add(to, 'way', { title: `${name(u)} is on the way to ${clip(ev(x.e).title, 50)}`, body: eta ? `About ${eta} at ${clip(ev(x.e).venue, 40)}` : `Heading to ${clip(ev(x.e).venue, 40)}`, tag: 'here-' + x.e + '-' + u, url: link('#event-' + x.e) });
      } else add(to, 'here', { title: `${name(u)} is at ${clip(ev(x.e).title, 60)}`, body: `Checked in at ${clip(ev(x.e).venue, 40)}`, tag: 'here-' + x.e + '-' + u, url: link('#event-' + x.e) });
    }
  }

  /* Starts in 1 hour */
  const sent = new Set((S.remind || []).filter(k => { const e = ev(k.split('|')[1]); return e && upcoming(e, now); }));
  for (const to of listeners) {
    if (!wants(to, 'remind')) continue;
    for (const e of goingOf(curR[to] || {})) {
      const x = ev(e), t = x && startOf(x); if (t == null) continue;
      const left = t - now, k = to + '|' + e;
      if (left <= 0 || left > REMIND_MS || sent.has(k)) continue;
      sent.add(k);
      const others = Object.keys(curR).filter(u => u !== to && curR[u][e] === 'going').length;
      const m = Math.max(1, Math.round(left / 60e3));
      add(to, 'remind', { title: `${clip(x.title, 60)} starts ${m >= 55 ? 'in 1 hour' : `in ${m} min`}`, body: `${x.start} at ${clip(x.venue, 40)}${others ? ` · ${others} from your crew going` : ''}`, tag: 'remind-' + e, url: link('#event-' + e), ttl: Math.max(60, Math.round(left / 1000)) });
    }
  }

  /* Send a test */
  const test = { ...(S.test || {}) };
  for (const to of listeners) {
    const t = +data.subs[to].testAt || 0;
    if (t > (test[to] || 0)) { test[to] = t; if (now - t < TEST_MS) add(to, 'test', { title: 'Weekender notifications work', body: 'This one came from the crew job. You’ll get updates like this when your crew makes plans.', tag: 'test', url: link('') }); }
  }

  /* No more than a few at once per person */
  const out = [];
  const byTo = {};
  for (const n of notes) (byTo[n.uid] ??= []).push(n);
  for (const [to, list] of Object.entries(byTo)) {
    list.sort((a, b) => ORDER.indexOf(a.kind) - ORDER.indexOf(b.kind));
    if (list.length <= MAX_PER_RUN) { out.push(...list); continue; }
    out.push(...list.slice(0, MAX_PER_RUN - 1));
    out.push({ uid: to, kind: 'more', payload: { title: 'More from your crew', body: `${list.length - MAX_PER_RUN + 1} more updates. Open Weekender to see them.`, tag: 'more', url: link('') } });
  }

  return { notes: out, state: { v: 1, at: now, r: curR, ghosts, msgIds: curIds.slice(-3000), meet: curMeet.slice(-1000), inv: curInv.slice(-2000), here: curHere.slice(-500), remind: [...sent].slice(-1000), test } };
}
