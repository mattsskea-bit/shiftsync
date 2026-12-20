import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
const port = 33115,
  base = 'http://127.0.0.1:' + port;
test('Express demo: tenant isolation, CSRF, imports, approvals and local notes', async (t) => {
  const child = spawn(process.execPath, ['server/index.js'], {
    env: { ...process.env, PORT: String(port), DEMO_MODE: 'true' },
    stdio: 'ignore',
  });
  t.after(() => child.kill());
  let ready = false;
  for (let i = 0; i < 60; i++) {
    try {
      ready = (await fetch(base + '/api/me')).ok;
      if (ready) break;
    } catch {}
    await new Promise((r) => setTimeout(r, 100));
  }
  assert.equal(ready, true);
  const session = async () => {
    const r = await fetch(base + '/api/me');
    return r.headers.get('set-cookie').split(';')[0];
  };
  const a = await session(),
    b = await session();
  const req = async (cookie, path, method = 'GET', body, csrf = true) => {
    const r = await fetch(base + '/api' + path, {
      method,
      headers: {
        cookie,
        'content-type': 'application/json',
        ...(csrf ? { 'X-ShiftSync': '1' } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: r.status, data: await r.json() };
  };
  let { data: s } = await req(a, '/state');
  assert.equal(s.events.length, 11);
  assert.equal((await req(a, '/connections/destination/check', 'POST', {}, false)).status, 403);
  assert.equal((await req(a, '/connections/destination/check', 'POST', {})).status, 400);
  assert.equal((await req(a, '/destinations', 'POST', {})).status, 400);
  assert.equal((await req(a, '/connections/source', 'DELETE', undefined, false)).status, 403);
  assert.equal((await req(a, '/connections/source', 'DELETE')).status, 400);
  assert.equal((await req(a, '/connections/source/local', 'DELETE', undefined, false)).status, 403);
  assert.equal((await req(a, '/connections/source/local', 'DELETE')).status, 400);
  assert.equal(
    (
      await req(
        a,
        '/events',
        'POST',
        { title: 'No', start: new Date().toISOString(), end: new Date().toISOString() },
        false,
      )
    ).status,
    403,
  );
  const created = await req(a, '/profiles', 'POST', {
    name: 'My test',
    source: 'demo',
    identifiers: ['AB'],
    color: 'blue',
    range: 30,
    conflictPolicy: 'notify',
    destinationId: '',
    copyDetails: false,
  });
  assert.equal(created.status, 200);
  const pid = created.data.id;
  ({ data: s } = await req(a, '/state'));
  assert.equal(s.events.filter((e) => e.profileId === pid).length, 3);
  assert.equal(s.changes.filter((c) => c.status === 'pending').length, 1);
  assert.equal((await req(b, '/profiles/' + pid, 'PATCH', { name: 'Hijack' })).status, 400);
  assert.equal((await req(a, '/profiles/' + pid + '/sync', 'POST', {})).data.added, 0);
  assert.equal(
    (await req(a, '/profiles/' + pid + '/sync', 'POST', { simulate: true })).data.changes,
    1,
  );
  ({ data: s } = await req(a, '/state'));
  const change = s.changes.find((c) => c.profileId === pid && c.status === 'pending');
  const event = s.events.find((e) => e.id === change.eventId);
  assert.notEqual(event.start, change.next.start);
  assert.equal((await req(b, '/changes/' + change.id, 'POST', { approve: true })).status, 400);
  assert.equal((await req(a, '/changes/' + change.id, 'POST', { approve: true })).status, 200);
  ({ data: s } = await req(a, '/state'));
  assert.equal(s.events.find((e) => e.id === event.id).start, change.next.start);
  assert.equal(
    (
      await req(a, '/events/' + event.id, 'PATCH', {
        notes: 'test',
        label: 'important',
        start: '2027-01-01',
      })
    ).status,
    400,
  );
  assert.equal(
    (await req(a, '/events/' + event.id, 'PATCH', { notes: 'test', label: 'important' })).status,
    200,
  );
  assert.equal((await req(a, '/events/' + event.id, 'DELETE')).status, 400);
  assert.equal((await req(b, '/state')).data.profiles.length, 3);
  const path = '/profiles/' + pid;
  const confirmation = { count: 3, shared: 0, exported: false };
  const second = (await req(b, '/state')).data;
  assert.equal((await req(b, path, 'DELETE', confirmation)).status, 400);
  assert.equal((await req(a, path, 'DELETE', confirmation, false)).status, 403);
  assert.equal(
    (await req(a, path, 'DELETE', { ...confirmation, workspaceId: 'other' })).status,
    400,
  );
  assert.equal((await req(a, path, 'DELETE', { ...confirmation, count: 0 })).status, 400);
  const pendingSync = req(a, path + '/sync', 'POST', {});
  const deleted = await req(a, path, 'DELETE', confirmation);
  await pendingSync;
  assert.equal(deleted.status, 200);
  assert.equal((await req(a, path + '/sync', 'POST', {})).status, 400);
  const saved = (await req(a, '/state')).data;
  assert.deepEqual(saved, deleted.data.workspace);
  assert.equal(
    saved.profiles.some((p) => p.id === pid),
    false,
  );
  assert.equal(
    saved.events.some((e) => e.profileId === pid),
    false,
  );
  assert.deepEqual((await req(b, '/state')).data, second);
});
