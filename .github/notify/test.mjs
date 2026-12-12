/* Tests for core.mjs with a made-up crew. Run: node test.mjs */
import assert from 'node:assert/strict';
import { plan, startOf } from './core.mjs';

const site = 'https://example.test/';
const g = 'TestCrewCode00000000';
const events = {
  'casa-12': { id: 'casa-12', title: 'Casa Madness', venue: 'Ponak’s', date: '2026-12-12', start: '9:00 PM' },
  'jazz-12': { id: 'jazz-12', title: 'Late Jazz', venue: 'Green Lady', date: '2026-12-12', start: '11:30 PM' },
  'old-05': { id: 'old-05', title: 'Last week', venue: 'X', date: '2026-12-05', start: '8:00 PM' },
};
const KC = t => startOf({ date: '2026-12-12', start: t });
const sub = { endpoint: 'https://web.push.apple.com/abc', keys: { p256dh: 'p', auth: 'a' } };
const base = () => ({
  rsvps: { ari: { r: { 'casa-12': 'maybe' } }, sam: { r: { 'casa-12': 'going' } }, dev: { r: {} } },
  meet: {}, msgs: {}, people: { ari: { name: 'Ari Lee' }, sam: { name: 'Sam S' }, dev: { name: 'Dev' } },
  subs: { sam: { subs: [sub], prefs: { going: true, msgs: true, meet: true, remind: true } }, dev: { subs: [sub], prefs: { going: false } } },
});
const kinds = r => r.notes.map(n => `${n.uid}:${n.kind}`).sort();
let now = KC('2:00 PM');

// 9:00 PM CST is 03:00 UTC the next day.
assert.equal(new Date(KC('9:00 PM')).toISOString(), '2026-12-13T03:00:00.000Z');

// First run for a crew: only a snapshot.
let d = base();
let r = plan({ g, data: d, events, state: null, now, site });
assert.deepEqual(r.notes, []);
let st = r.state;

// Ari goes: Sam hears; Dev turned "going" off; Ari never hears about themself.
d = base(); d.rsvps.ari.r['casa-12'] = 'going';
r = plan({ g, data: d, events, state: st, now: now += 60e3, site });
assert.deepEqual(kinds(r), ['sam:going']);
assert.equal(r.notes[0].payload.title, 'Ari is going to Casa Madness');
assert.equal(r.notes[0].payload.body, 'Sat 9:00 PM · Ponak’s');
assert.equal(r.notes[0].payload.url, site + '?g=' + g + '#event-casa-12');
st = r.state;

// Same data again: nothing.
r = plan({ g, data: d, events, state: st, now: now += 60e3, site });
assert.deepEqual(r.notes, []);

// Ari signs in: their plans move to a new account id. Not new plans.
const moved = base(); moved.rsvps.ari2 = { r: { 'casa-12': 'going' } }; delete moved.rsvps.ari; moved.people.ari2 = { name: 'Ari Lee' };
r = plan({ g, data: moved, events, state: st, now: now += 60e3, site });
assert.deepEqual(r.notes, [], 'sign-in move should not notify');
// ...even when the move lands one run later.
const gone = base(); delete gone.rsvps.ari;
let r1 = plan({ g, data: gone, events, state: st, now: now += 60e3, site });
assert.deepEqual(r1.notes, []);
r = plan({ g, data: moved, events, state: r1.state, now: now += 5 * 60e3, site });
assert.deepEqual(r.notes, [], 'delayed sign-in move should not notify');
// But a real new plan after that still does.
const later = JSON.parse(JSON.stringify(moved)); later.rsvps.ari2.r['jazz-12'] = 'going';
r = plan({ g, data: later, events, state: r.state, now: now += 60e3, site });
assert.deepEqual(kinds(r), ['sam:going']);
st = r.state;

// Past events don't notify.
const past = JSON.parse(JSON.stringify(later)); past.rsvps.ari2.r['old-05'] = 'going';
r = plan({ g, data: past, events, state: st, now: now += 60e3, site });
assert.deepEqual(r.notes, []);
st = r.state;

// Chat: crew chat reaches everyone signed up except the sender; event chat only those going/maybe or who posted there.
const chat = JSON.parse(JSON.stringify(past));
chat.msgs.ari2 = { list: [{ id: 'm1', eid: 'crew', text: 'who’s out tonight', ts: now }, { id: 'm2', eid: 'jazz-12', text: 'jazz after?', ts: now + 1 }] };
r = plan({ g, data: chat, events, state: st, now: now += 60e3, site });
assert.deepEqual(kinds(r), ['dev:msgs', 'sam:msgs']);
assert.equal(r.notes.find(n => n.uid === 'sam').payload.body, 'Ari: who’s out tonight');
st = r.state;
// Two more crew messages: one notification, counted.
chat.msgs.ari2.list.push({ id: 'm3', eid: 'crew', text: 'a', ts: now }, { id: 'm4', eid: 'crew', text: 'b', ts: now + 1 });
r = plan({ g, data: chat, events, state: st, now: now += 60e3, site });
const samChat = r.notes.find(n => n.uid === 'sam');
assert.equal(samChat.payload.title, 'Your crew · 2 new messages');
assert.equal(samChat.payload.body, 'Ari: b');
st = r.state;
// Messages carried over by a sign-in keep their ids: no repeat.
const movedChat = JSON.parse(JSON.stringify(chat)); movedChat.msgs.ari3 = movedChat.msgs.ari2; delete movedChat.msgs.ari2;
r = plan({ g, data: movedChat, events, state: st, now: now += 60e3, site });
assert.deepEqual(r.notes.filter(n => n.kind === 'msgs'), []);

// Meet-up spot: only people going hear it; time shows as 12-hour.
const meet = JSON.parse(JSON.stringify(chat)); meet.meet.ari2 = { m: { 'casa-12': { spot: 'Front patio', time: '20:45', ts: now } } };
r = plan({ g, data: meet, events, state: st, now: now += 60e3, site });
assert.deepEqual(kinds(r), ['sam:meet']);
assert.equal(r.notes[0].payload.body, 'Ari: Front patio at 8:45 PM');
st = r.state;

// Reminder: about an hour before, once, only for plans you're going to.
r = plan({ g, data: meet, events, state: st, now: KC('8:00 PM'), site });
const rem = r.notes.filter(n => n.kind === 'remind');
assert.deepEqual(rem.map(n => n.uid), ['sam']);
assert.equal(rem[0].payload.title, 'Casa Madness starts in 1 hour');
assert.match(rem[0].payload.body, /1 from your crew going/);
r = plan({ g, data: meet, events, state: r.state, now: KC('8:10 PM'), site });
assert.deepEqual(r.notes.filter(n => n.kind === 'remind'), [], 'reminder only once');
// A late run still reminds if the event hasn't started; after the start, never.
r = plan({ g, data: meet, events, state: st, now: KC('8:40 PM'), site });
assert.equal(r.notes.find(n => n.kind === 'remind').payload.title, 'Casa Madness starts in 20 min');
r = plan({ g, data: meet, events, state: st, now: KC('9:05 PM'), site });
assert.deepEqual(r.notes.filter(n => n.kind === 'remind' && n.payload.tag === 'remind-casa-12'), []);

// Test button: goes out once, even with every type switched off.
const t = JSON.parse(JSON.stringify(meet)); t.subs.dev.prefs = { going: false, msgs: false, meet: false, remind: false }; t.subs.dev.testAt = now;
r = plan({ g, data: t, events, state: st, now: now += 60e3, site });
assert.deepEqual(kinds(r), ['dev:test']);
r = plan({ g, data: t, events, state: r.state, now: now += 60e3, site });
assert.deepEqual(r.notes, []);

// Nobody gets a flood: at most 4 per run, the last one a summary.
const lots = JSON.parse(JSON.stringify(meet));
lots.msgs.ari2.list.push(...['casa-12', 'jazz-12'].map((e, i) => ({ id: 'x' + i, eid: e, text: 'yo', ts: now })));
lots.rsvps.dev.r = { 'casa-12': 'going', 'jazz-12': 'going' };
lots.rsvps.sam.r['jazz-12'] = 'going';
lots.meet.dev = { m: { 'jazz-12': { spot: 'Bar', time: '', ts: now } } };
lots.msgs.dev = { list: [{ id: 'd1', eid: 'crew', text: 'hi', ts: now }] };
r = plan({ g, data: lots, events, state: st, now: now += 60e3, site });
const sam = r.notes.filter(n => n.uid === 'sam');
assert.equal(sam.length, 4);
assert.equal(sam[3].kind, 'more');
assert.equal(sam[0].kind, 'meet');

// Someone with no sign-ups never gets anything.
assert.ok(r.notes.every(n => n.uid === 'sam' || n.uid === 'dev'));

/* Invites in the app and check-ins */
{
  let t = KC('3:00 PM');
  const D = () => ({ ...base(), invites: {}, here: {} });
  // A state from before invites existed: the first run only snapshots them.
  let d2 = D(); d2.invites.ari = { list: [{ id: 'i0', e: 'jazz-12', to: ['sam'], ts: t }] };
  let r2 = plan({ g, data: d2, events, state: { v: 1, at: t, r: {} }, now: t, site });
  assert.ok(!r2.notes.some(n => n.kind === 'invite'));
  let s2 = r2.state;
  assert.deepEqual(s2.inv, ['i0']);
  // Ari invites Sam and Dev to Late Jazz. Sam hears; Dev has no answer yet but isn't picked twice; Ari never hears.
  d2 = D(); d2.invites.ari = { list: [{ id: 'i1', e: 'jazz-12', to: ['sam', 'dev', 'dev', 'ari'], ts: t }, { id: 'i0', e: 'jazz-12', to: ['sam'], ts: t }] };
  r2 = plan({ g, data: d2, events, state: s2, now: t += 60e3, site });
  assert.deepEqual(kinds(r2), ['dev:invite', 'sam:invite']);
  const inv = r2.notes.find(n => n.uid === 'sam').payload;
  assert.equal(inv.title, 'Ari invited you to Late Jazz');
  assert.equal(inv.url, site + '?g=' + g + '#event-jazz-12');
  s2 = r2.state;
  // Same again: nothing. An invite to something you already answered: nothing. Invites switched off: nothing.
  r2 = plan({ g, data: d2, events, state: s2, now: t += 60e3, site });
  assert.equal(r2.notes.length, 0);
  d2 = D(); d2.invites.ari = { list: [{ id: 'i2', e: 'casa-12', to: ['sam'], ts: t }] };
  d2.subs.dev.prefs.invite = false; d2.invites.ari.list.push({ id: 'i3', e: 'jazz-12', to: ['dev'], ts: t });
  r2 = plan({ g, data: d2, events, state: s2, now: t += 60e3, site });
  assert.equal(r2.notes.length, 0);
  s2 = r2.state;
  // An invite to an event that ended, or an old invite: nothing.
  d2 = D(); d2.invites.ari = { list: [{ id: 'i4', e: 'old-05', to: ['sam'], ts: t }, { id: 'i5', e: 'jazz-12', to: ['sam'], ts: t - 3 * 3600e3 }] };
  r2 = plan({ g, data: d2, events, state: s2, now: t += 60e3, site });
  assert.equal(r2.notes.length, 0);
  s2 = r2.state;

  // Check-ins: Ari checks in at Casa Madness. Sam is going, so Sam hears. Dev isn't going, so Dev doesn't.
  d2 = D(); d2.rsvps.dev.r['casa-12'] = 'no'; d2.here.ari = { list: [{ e: 'casa-12', ts: t }] };
  r2 = plan({ g, data: d2, events, state: s2, now: t += 60e3, site });
  assert.deepEqual(kinds(r2), ['sam:here']);
  assert.equal(r2.notes[0].payload.title, 'Ari is at Casa Madness');
  assert.equal(r2.notes[0].payload.body, 'Checked in at Ponak’s');
  s2 = r2.state;
  r2 = plan({ g, data: d2, events, state: s2, now: t += 60e3, site });
  assert.equal(r2.notes.length, 0);
  // Sam's own check-in never comes back to Sam. A check-in an hour old is not news.
  d2.here.sam = { list: [{ e: 'casa-12', ts: t }] }; d2.here.ari.list.push({ e: 'jazz-12', ts: t - 3600e3 });
  d2.rsvps.sam.r['jazz-12'] = 'going';
  r2 = plan({ g, data: d2, events, state: s2, now: t += 60e3, site });
  assert.equal(r2.notes.length, 0);
  s2 = r2.state;

  // On my way: Dev heads to Casa Madness, there in 20 minutes. Sam (going) hears with a Kansas City clock time.
  d2.rsvps.dev.r['casa-12'] = 'going';
  const left = KC('8:40 PM');
  d2.here.dev = { list: [{ e: 'casa-12', ts: left, s: 'way', eta: 20 }] };
  const wk = r => kinds(r).filter(k => /:(way|here)$/.test(k));
  r2 = plan({ g, data: d2, events, state: s2, now: left + 60e3, site });
  assert.deepEqual(wk(r2), ['sam:way']);
  const way = r2.notes.find(n => n.kind === 'way').payload;
  assert.equal(way.title, 'Dev is on the way to Casa Madness');
  assert.equal(way.body, 'About 9:00 PM at Ponak’s');
  s2 = r2.state;
  // Then Dev arrives: that's news too. No ETA: "Heading to".
  d2.here.dev = { list: [{ e: 'casa-12', ts: left + 15 * 60e3 }], ts: 1 };
  d2.here.ari = { list: [{ e: 'casa-12', ts: left + 15 * 60e3, s: 'way' }] };
  r2 = plan({ g, data: d2, events, state: s2, now: left + 16 * 60e3, site });
  assert.deepEqual(wk(r2), ['dev:way', 'sam:here', 'sam:way']);
  assert.equal(r2.notes.find(n => n.kind === 'here').payload.title, 'Dev is at Casa Madness');
  assert.equal(r2.notes.find(n => n.uid === 'sam' && n.kind === 'way').payload.body, 'Heading to Ponak’s');
  // "Made it home" shows in the app only: no notification.
  s2 = r2.state;
  d2.here.dev = { list: [{ e: 'casa-12', ts: left + 17 * 60e3, s: 'home' }, { e: 'casa-12', ts: left + 15 * 60e3 }] };
  r2 = plan({ g, data: d2, events, state: s2, now: left + 18 * 60e3, site });
  assert.deepEqual(wk(r2), []);
}
console.log('core.mjs: all tests pass');
