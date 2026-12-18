import test from 'node:test';
import assert from 'node:assert/strict';
import {
  matching,
  formatTitle,
  overlap,
  conflictList,
  empty,
  scan,
  decide,
  seed,
  demoRaw,
  deleteProfile,
  profileDeletionSummary,
} from '../shared/engine.js';
import { assertWrite, calendarId, roleScopes, seal, unseal } from '../server/google.js';
const profile = {
  id: 'p',
  sourceId: 'shared@group.calendar.google.com',
  name: 'Work',
  identifiers: ['Luna'],
  destinationId: '',
  range: 30,
  copyDetails: false,
};
const original = {
  sourceEventId: 'r1',
  title: 'Luna - Reception',
  start: '2027-01-03T08:00:00Z',
  end: '2027-01-03T10:00:00Z',
  details: 'sensitive description',
};
test('deletion transfers canonical assignments, preserves notes and never duplicates shared matches', () => {
  const state = empty(),
    other = { ...profile, id: 'other', identifiers: ['Team'] };
  state.profiles = [profile, other];
  const shared = { ...original, title: 'Luna Team' },
    exclusive = { ...original, sourceEventId: 'r2' };
  scan(state, profile, [shared, exclusive]);
  scan(state, other, [shared, exclusive]);
  const stored = state.events[0];
  stored.notes = 'Keep me';
  stored.destinationEventId = 'fictional-copy';
  scan(state, profile, [{ ...exclusive, cancelled: true }]);
  const summary = profileDeletionSummary(state, profile.id);
  assert.deepEqual(summary, { count: 1, shared: 1, exported: true });
  const before = structuredClone(state);
  assert.throws(() => deleteProfile(state, profile.id, { ...summary, exported: false }), /changed/);
  assert.deepEqual(state, before);
  deleteProfile(state, profile.id, summary);
  assert.equal(state.events.length, 1);
  assert.equal(state.events[0].profileId, other.id);
  assert.equal(state.events[0].notes, 'Keep me');
  assert.equal(state.changes.length, 0);
  assert.equal(scan(state, other, [shared]).added, 0);
  assert.equal(state.events.length, 1);
});
test('older duplicates are preserved only for matching profiles on the same calendar', () => {
  const state = seed();
  state.profiles.push({ ...state.profiles[0], id: 'legacy', enabled: false });
  const summary = profileDeletionSummary(state, 'p1');
  assert.deepEqual(summary, { count: 0, shared: 5, exported: false });
  deleteProfile(state, 'p1', summary);
  assert.equal(state.events.filter((e) => e.profileId === 'legacy').length, 5);
  const last = profileDeletionSummary(state, 'legacy');
  assert.equal(last.count, 5);
  deleteProfile(state, 'legacy', last);
  assert.deepEqual(
    state.events,
    seed().events.filter((e) => e.profileId !== 'p1'),
  );
});
test('whole token matching tolerates punctuation and case but rejects substrings', () => {
  assert.equal(matching('Reception (LUNA)', ['Luna']), true);
  assert.equal(matching('Lunar meeting', ['Luna']), false);
  assert.equal(matching('CALL', ['AL']), false);
  assert.equal(matching('A+B - Shift', ['A+B']), true);
  assert.equal(matching('Åse', ['Åse']), true);
});
test('fallback and title cleaning', () => {
  assert.equal(formatTitle('Luna', ['Luna']), 'Work');
  assert.equal(formatTitle('Luna – Morning shift', ['Luna']), 'Morning shift');
});
test('new assignments auto-import and nonmatching events are discarded', () => {
  const s = empty();
  const r = scan(s, profile, [original, { ...original, sourceEventId: 'other', title: 'MK' }]);
  assert.equal(r.added, 1);
  assert.equal(s.events.length, 1);
  assert.equal(s.changes.length, 0);
  assert.equal(s.events[0].details, '');
});
test('idempotence and update review; preserve notes', () => {
  const s = empty();
  scan(s, profile, [original]);
  s.events[0].notes = 'my note';
  assert.equal(scan(s, profile, [original]).added, 0);
  const next = { ...original, title: 'Luna - Training' };
  assert.equal(scan(s, profile, [next]).changes, 1);
  assert.equal(s.events[0].title, 'Reception');
  assert.equal(scan(s, profile, [next]).changes, 0);
  decide(s, s.changes[0].id, true);
  assert.equal(s.events[0].title, 'Training');
  assert.equal(s.events[0].notes, 'my note');
});
test('explicit cancellation creates pending removal; missing feed item does not remove', () => {
  const s = empty();
  scan(s, profile, [original]);
  scan(s, profile, []);
  assert.equal(s.changes.length, 0);
  scan(s, profile, [{ sourceEventId: 'r1', cancelled: true }]);
  assert.equal(s.changes[0].status, 'pending');
  assert.equal(s.events[0].removed, undefined);
  decide(s, s.changes[0].id, true);
  assert.equal(s.events[0].removed, true);
  assert.equal(scan(s, profile, [{ sourceEventId: 'r1', cancelled: true }]).changes, 0);
});
test('overlap excludes adjacent events', () => {
  const a = { id: 'a', start: '2027-01-03T08:00:00Z', end: '2027-01-03T10:00:00Z' },
    b = { id: 'b', start: a.end, end: '2027-01-03T12:00:00Z' },
    c = { id: 'c', start: '2027-01-03T09:00:00Z', end: b.end };
  assert.equal(overlap(a, b), false);
  assert.equal(conflictList([a, c])[0].minutes, 60);
});
test('cross-profile duplicate by canonical source event', () => {
  const s = empty();
  scan(s, profile, [original]);
  scan(s, { ...profile, id: 'p2' }, [original]);
  assert.equal(s.events.length, 1);
});
test('source calendar can never be a destination, even if app-created', () => {
  const s = empty(),
    d = 'shared@group.calendar.google.com';
  s.destinations.push({ id: d, appCreated: true });
  s.profiles.push(profile);
  assert.throws(() => assertWrite(s, d), /Protected source/);
  assert.throws(() => assertWrite(s, 'other'), /app-created/);
  s.profiles = [];
  assert.throws(() => assertWrite(s, d, [d.toUpperCase()]), /Protected source/);
  assert.doesNotThrow(() => assertWrite(s, d, []));
});
test('source OAuth never requests a write scope', () => {
  assert.ok(roleScopes('source').every((x) => x === 'openid' || x.endsWith('.readonly')));
  assert.ok(
    roleScopes('destination').includes('https://www.googleapis.com/auth/calendar.app.created'),
  );
});
test('reject arbitrary URL fetches and primary alias', () => {
  assert.throws(() => calendarId('http://127.0.0.1/admin'));
  assert.throws(() => calendarId('https://calendar.google.com.evil.example/?src=x'));
  assert.throws(() => calendarId('primary'));
  assert.equal(
    calendarId('https://calendar.google.com/calendar/embed?src=work%40group.calendar.google.com'),
    'work@group.calendar.google.com',
  );
});
test('encrypted OAuth secrets use authenticated encryption and tenant binding', () => {
  process.env.TOKEN_KEY = Buffer.alloc(32, 9).toString('base64');
  const out = seal({ refresh_token: 'secret' }, 'tenant-a:source');
  assert.ok(!out.includes('secret'));
  assert.equal(unseal(out, 'tenant-a:source').refresh_token, 'secret');
  assert.throws(() => unseal(out, 'tenant-b:source'));
});
test('seeded repeat sync adds no events or duplicate approvals', () => {
  const s = seed();
  for (const p of s.profiles) scan(s, p, demoRaw(p, p.sourceId === 'demo-work' ? 1 : 0));
  assert.equal(s.events.length, 11);
  assert.equal(s.changes.filter((c) => c.status === 'pending').length, 1);
});
