import test from 'node:test';
import assert from 'node:assert/strict';
import {
  validateConfig,
  validateProjects,
  getConfiguredRoles,
  loginAllowed,
} from '../server/config.js';
import { OAuth2Client } from 'google-auth-library';
import { empty, scan, decide } from '../shared/engine.js';
import { revokeSource, sealGrant, unifiedConnection } from '../server/google.js';
import {
  roleScopes,
  validateGrant,
  checkDestination,
  readSource,
  readBusy,
  listCalendars,
  exportEvent,
  createDestination,
  clientFor,
  seal,
} from '../server/google.js';
const live = {
  DEMO_MODE: 'false',
  APP_ORIGIN: 'http://localhost:3000',
  MONGO_URI: 'mongodb://127.0.0.1:27017/shiftsync',
  TOKEN_KEY: Buffer.alloc(32, 7).toString('base64'),
};
test('live configuration rejects partial credentials, duplicate clients, and HTTP non-loopback', () => {
  assert.equal(validateConfig(live).demo, false);
  assert.throws(() => validateConfig({ ...live, GOOGLE_LOGIN_ID: 'a' }), /Both/);
  assert.throws(
    () =>
      validateConfig({
        ...live,
        GOOGLE_LOGIN_ID: 'a',
        GOOGLE_LOGIN_SECRET: 'b',
        GOOGLE_SOURCE_ID: 'a',
        GOOGLE_SOURCE_SECRET: 'c',
      }),
    /separate/,
  );
  assert.throws(() => validateConfig({ ...live, APP_ORIGIN: 'http://192.168.1.2:3000' }), /HTTPS/);
  assert.throws(
    () => validateConfig({ ...live, APP_ORIGIN: 'http://localhost:3000/' }),
    /exact origin/,
  );
  assert.throws(
    () =>
      validateConfig({
        ...live,
        NODE_ENV: 'production',
        APP_ORIGIN: 'https://staging.example.com',
      }),
    /allowlist/,
  );
  assert.equal(
    getConfiguredRoles({ ...live, GOOGLE_LOGIN_ID: 'a', GOOGLE_LOGIN_SECRET: 'b' }).login,
    true,
  );
});
test('staging allowlist requires verified email; case-insensitive exact match only', () => {
  const env = { ALLOWED_LOGIN_EMAILS: 'tester@example.com,me@example.com' };
  assert.ok(loginAllowed({ sub: 'x', email_verified: true, email: 'TESTER@example.com' }, env));
  assert.equal(
    loginAllowed({ sub: 'x', email_verified: false, email: 'tester@example.com' }, env),
    false,
  );
  assert.equal(loginAllowed({ sub: 'x', email_verified: true, email: 'other@ex.com' }, env), false);
});
test('grant scope check rejects expanded permissions and missing required scopes', () => {
  assert.deepEqual(roleScopes('source'), [
    'openid',
    'https://www.googleapis.com/auth/calendar.events.readonly',
    'https://www.googleapis.com/auth/calendar.calendarlist.readonly',
  ]);
  for (const r of ['login', 'source', 'busy', 'destination'])
    assert.equal(validateGrant(r, roleScopes(r).join(' ')), true);
  assert.equal(
    validateGrant(
      'login',
      'openid https://www.googleapis.com/auth/userinfo.email https://www.googleapis.com/auth/userinfo.profile',
    ),
    true,
  );
  assert.throws(
    () =>
      validateGrant(
        'source',
        roleScopes('source').join(' ') + ' https://www.googleapis.com/auth/calendar.events',
      ),
    /Unexpected/,
  );
  assert.throws(
    () =>
      validateGrant('source', 'openid https://www.googleapis.com/auth/calendar.events.readonly'),
    /Required/,
  );
  assert.throws(() => validateGrant('source', undefined), /confirm/);
  assert.equal(roleScopes('constructor'), undefined);
});
test('source reading and listing use GET only and fixed Google Calendar host', async () => {
  const calls = [];
  const client = {
    request: async (r) => {
      calls.push(r);
      if (r.url.includes('calendarList'))
        return {
          data: {
            items: [{ id: 'one@group.calendar.google.com', summary: 'Work', accessRole: 'reader' }],
          },
        };
      return {
        data: {
          items: [
            {
              id: '1',
              summary: 'Luna',
              start: { dateTime: '2027-01-03T08:00:00Z' },
              end: { dateTime: '2027-01-03T09:00:00Z' },
            },
          ],
        },
      };
    },
  };
  assert.equal((await listCalendars(client)).length, 1);
  assert.equal(
    (await readSource(client, { sourceId: 'one@group.calendar.google.com', range: 30 })).length,
    1,
  );
  assert.ok(
    calls.every((r) => r.method === 'GET' && new URL(r.url).hostname === 'www.googleapis.com'),
  );
});
test('private calendar obtains only free/busy data via query endpoint', async () => {
  const client = {
    request: async (r) => {
      assert.equal(r.method, 'POST');
      assert.equal(r.url, 'https://www.googleapis.com/calendar/v3/freeBusy');
      return {
        data: {
          calendars: {
            primary: { busy: [{ start: '2027-01-03T08:00:00Z', end: '2027-01-03T09:00:00Z' }] },
          },
        },
      };
    },
  };
  const [e] = await readBusy(client);
  assert.equal(e.title, 'Busy');
  assert.equal(e.kind, 'busy');
});
test('destination writer makes no HTTP request when target is protected source', async () => {
  const id = 'shared@group.calendar.google.com';
  let calls = 0;
  const client = {
    request: async () => {
      calls++;
    },
  };
  await assert.rejects(
    exportEvent(
      client,
      { destinations: [{ id, appCreated: true }], profiles: [{ sourceId: id }] },
      { id: '12' },
      id,
      [],
    ),
    /Protected source/,
  );
  assert.equal(calls, 0);
});

const projects = Object.fromEntries(
  ['LOGIN', 'SOURCE', 'BUSY', 'DESTINATION'].flatMap((role, i) => {
    const prefix = 'GOOGLE_' + role,
      number = String(100 + i);
    return [
      [prefix + '_ID', number + '-fictional.apps.googleusercontent.com'],
      [prefix + '_SECRET', 'dummy'],
      [prefix + '_PROJECT_NUMBER', number],
    ];
  }),
);
test('all configured roles require separate projects and matching operator verification', () => {
  assert.throws(
    () => validateConfig({ ...live, ...projects, GOOGLE_DESTINATION_PROJECT_NUMBER: '' }),
    /Verify/,
  );
  assert.equal(validateConfig({ ...live, ...projects }).demo, false);
  assert.throws(
    () =>
      validateConfig({
        ...live,
        ...projects,
        GOOGLE_BUSY_ID: '101-other.apps.googleusercontent.com',
        GOOGLE_BUSY_PROJECT_NUMBER: '101',
      }),
    /separate/,
  );
  assert.throws(
    () => validateConfig({ ...live, ...projects, GOOGLE_SOURCE_ID: 'unknown' }),
    /separate/,
  );
  assert.throws(
    () => validateConfig({ ...live, ...projects, GOOGLE_LOGIN_PROJECT_NUMBER: '102' }),
    /Verify/,
  );
  assert.throws(
    () => validateProjects({ ...projects, GOOGLE_DESTINATION_PROJECT_NUMBER: '' }, true),
    /Verify/,
  );
});
test('destination requests exactly identity and app-created calendar access', () => {
  const minimum = ['openid', 'https://www.googleapis.com/auth/calendar.app.created'];
  assert.deepEqual(roleScopes('destination'), minimum);
  for (const forbidden of [
    'calendar',
    'calendar.events',
    'calendar.events.owned',
    'calendar.acls',
    'calendar.readonly',
  ]) {
    assert.throws(
      () =>
        validateGrant(
          'destination',
          minimum.join(' ') + ' https://www.googleapis.com/auth/' + forbidden,
        ),
      /Unexpected/,
    );
  }
  for (const incomplete of [...minimum, undefined, ''])
    assert.throws(() => validateGrant('destination', incomplete));
});
test('destination verification uses only tenant-bound OAuth credentials and never calls Calendar', async (t) => {
  let calendarCalls = 0,
    refreshes = 0;
  mockSource(t, async () => {
    calendarCalls++;
    throw Error('Unexpected Calendar call');
  });
  const role = 'destination',
    account = 'fictional';
  const secret = sealGrant('tenant', role, account, 'fictional-refresh');
  const state = { connections: [{ role, account, secret }] };
  const original = structuredClone(state);
  const check = (uid = 'tenant') => checkDestination(state, uid, live.APP_ORIGIN);
  let scope = roleScopes(role).join(' '),
    error;
  t.mock.method(OAuth2Client.prototype, 'refreshAccessToken', async function () {
    refreshes++;
    assert.equal(this.credentials.refresh_token, 'fictional-refresh');
    if (error) throw error;
    return { credentials: { access_token: 'fictional-access', scope } };
  });
  t.mock.method(OAuth2Client.prototype, 'getTokenInfo', async () => ({ scopes: roleScopes(role) }));
  assert.equal(await check('another'), 'reconnect');
  state.connections[0].secret = sealGrant('tenant', 'source', account, 'synthetic');
  assert.equal(await check(), 'reconnect');
  state.connections[0].secret = secret;
  assert.equal(refreshes, 0);
  assert.equal(await check(), 'verified');
  scope += ' https://www.googleapis.com/auth/calendar';
  assert.equal(await check(), 'permissions');
  scope = undefined;
  assert.equal(await check(), 'verified');
  error = { response: { status: 400, data: { error: 'invalid_grant' } } };
  assert.equal(await check(), 'reconnect');
  error = Error('private provider details');
  assert.equal(await check(), 'unavailable');
  assert.equal(calendarCalls, 0);
  assert.deepEqual(state, original);
});
function mockSource(t, send) {
  const env = { ...projects, TOKEN_KEY: live.TOKEN_KEY, DEMO_MODE: 'false' };
  for (const [key, value] of Object.entries(env)) {
    const previous = process.env[key];
    t.after(() => {
      if (previous === undefined) delete process.env[key];
      else process.env[key] = previous;
    });
    process.env[key] = value;
  }
  t.mock.method(OAuth2Client.prototype, 'request', send);
  const secret = seal({ refresh_token: 'synthetic' }, 'tenant:source');
  const state = { connections: [{ role: 'source', secret }] };
  const origin = 'http://localhost:3000';
  assert.throws(() =>
    clientFor({ connections: [{ role: 'destination', secret }] }, 'destination', 'tenant', origin),
  );
  assert.throws(() => clientFor(state, 'source', 'another', origin));
  return clientFor(state, 'source', 'tenant', origin);
}

test('revoking calendar access is tenant-bound, preserves other roles and handles retries', async (t) => {
  const calls = [];
  mockSource(t, async (opts) => {
    calls.push(opts.method);
    return {
      data: {
        items: [
          {
            id: 'shift',
            summary: 'Fictional Shift',
            start: { date: '2030-01-01' },
            end: { date: '2030-01-02' },
          },
        ],
      },
    };
  });
  const source = {
    role: 'source',
    account: 'fictional-editor',
    secret: sealGrant('tenant', 'source', 'fictional-editor', 'synthetic'),
  };
  const store = { sharesGrant: async () => false };
  const others = [{ role: 'busy' }, { role: 'destination' }];
  const state = {
    connections: [...others, source],
    profiles: [{ id: 'profile' }],
    events: [{ id: 'event' }],
  };
  let status = 503;
  const send = t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url, 'https://oauth2.googleapis.com/revoke');
    assert.equal(options.method, 'POST');
    assert.equal(options.body.get('token'), 'synthetic');
    return new Response(null, { status });
  });
  await assert.rejects(revokeSource(state, 'other', store), /Could not revoke/);
  await assert.rejects(revokeSource(state, 'tenant', { sharesGrant: async () => true }), /shared/);
  process.env.GOOGLE_LOGIN_PROJECT_NUMBER = '';
  await assert.rejects(revokeSource(state, 'tenant', store), /isolation/);
  process.env.GOOGLE_LOGIN_PROJECT_NUMBER = projects.GOOGLE_LOGIN_PROJECT_NUMBER;
  process.env.GOOGLE_SOURCE_ID = '101-replacement.apps.googleusercontent.com';
  await assert.rejects(revokeSource(state, 'tenant', store), /Reconnect/);
  process.env.GOOGLE_SOURCE_ID = projects.GOOGLE_SOURCE_ID;
  const legacy = { ...source, secret: seal({ refresh_token: 'legacy' }, 'tenant:source') };
  await assert.rejects(revokeSource({ connections: [legacy] }, 'tenant', store), /Reconnect/);
  assert.equal(send.mock.callCount(), 0);
  await assert.rejects(revokeSource(state, 'tenant', store), /Could not revoke/);
  status = 400;
  await assert.rejects(revokeSource(state, 'tenant', store), /Could not revoke/);
  assert.ok(state.connections.includes(source));
  status = 200;
  await revokeSource(state, 'tenant', store);
  await assert.rejects(revokeSource(state, 'tenant', store), /No calendar/);
  assert.equal(send.mock.callCount(), 3);
  assert.deepEqual(state, {
    connections: others,
    profiles: [{ id: 'profile' }],
    events: [{ id: 'event' }],
  });
  const connect = () => clientFor(state, 'source', 'tenant', live.APP_ORIGIN);
  assert.throws(connect, /Reconnect/);
  assert.deepEqual(calls, []);
  state.connections.push({
    ...source,
    secret: sealGrant('tenant', 'source', source.account, 'fresh'),
  });
  const events = await readSource(connect(), {
    sourceId: 'fictional@group.calendar.google.com',
    range: 14,
  });
  assert.equal(events[0].title, 'Fictional Shift');
  assert.deepEqual(calls, ['GET']);
});

test('editor access never permits a source client to send mutations', async (t) => {
  const id = 'fictional@group.calendar.google.com',
    calls = [];
  const client = mockSource(t, async (options) => {
    calls.push(options.method);
    return { data: { items: [{ id, accessRole: 'writer', summary: 'Fictional' }] } };
  });
  assert.equal((await listCalendars(client))[0].role, 'writer');
  const url =
    'https://www.googleapis.com/calendar/v3/calendars/' + encodeURIComponent(id) + '/events';
  for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
    await assert.rejects(client.request({ url, method }), /read-only/);
  }
  await assert.rejects(createDestination(client), /read-only/);
  const state = { profiles: [], destinations: [{ id, appCreated: true }] };
  for (const removed of [false, true]) {
    await assert.rejects(exportEvent(client, state, { id: '12', removed }, id, []), /read-only/);
    await assert.rejects(
      exportEvent(client, state, { id: '12', removed }, id, [id.toUpperCase()]),
      /Protected source/,
    );
  }
  assert.deepEqual(calls, ['GET']);
});

test('source errors are redacted and denied reads never imply cancellation', async (t) => {
  let status = 400;
  let failList = false;
  const client = mockSource(t, async ({ url }) => {
    if (url.endsWith('/events') && !failList) return { data: { items: [] } };
    throw Object.assign(Error('sensitive provider detail'), {
      response: { status, data: { error: status === 400 ? 'invalid_grant' : 'denied' } },
    });
  });
  const known = [{ sourceEventId: 'event', start: new Date(Date.now() + 86400000).toISOString() }];
  for (status of [400, 401, 403, 404, 410, 500]) {
    const expected =
      status <= 401 ? /Reconnect/ : status === 500 ? /Try again/ : /sharing permissions/;
    const safe = (err) => expected.test(err.message) && !err.message.includes('sensitive');
    await assert.rejects(listCalendars(client), safe);
    failList = true;
    await assert.rejects(readSource(client, { sourceId: 'fictional', range: 7 }, known), safe);
    failList = false;
    if (![404, 410].includes(status))
      await assert.rejects(readSource(client, { sourceId: 'fictional', range: 7 }, known), safe);
  }
});

test('mixed sync keeps inaccessible assignments, imports new matches once and queues confirmed changes', async (t) => {
  const state = empty(),
    profile = { id: 'lab', sourceId: 'fictional', range: 14, identifiers: ['Team'] };
  const event = (id, summary = 'Team shift') => ({
    id,
    summary,
    start: { dateTime: new Date(Date.now() + 86400000).toISOString() },
    end: { dateTime: new Date(Date.now() + 90000000).toISOString() },
  });
  const original = ['missing', 'gone', 'edited', 'cancelled'].map((id) => event(id));
  let items = original;
  const calls = [];
  const client = mockSource(t, async ({ method, url }) => {
    calls.push(method);
    if (url.endsWith('/events')) return { data: { items } };
    if (url.endsWith('/cancelled')) return { data: { id: 'cancelled', status: 'cancelled' } };
    throw Object.assign(Error('private provider details'), {
      response: { status: url.endsWith('/missing') ? 404 : 410 },
    });
  });
  const unavailable = new Set();
  const run = async () =>
    scan(state, profile, await readSource(client, profile, state.events, unavailable));
  assert.equal((await run()).added, 4);
  const before = structuredClone(state.events);
  items = [event('new'), event('edited', 'Team updated')];
  const mixed = await run();
  assert.equal(mixed.added, 1);
  assert.equal(mixed.changes, 2);
  assert.deepEqual(unavailable, new Set(before.slice(0, 2).map((e) => e.id)));
  assert.deepEqual(state.events.slice(0, 4), before);
  assert.equal(state.events[4].sourceEventId, 'new');
  assert.equal((await run()).added, 0);
  assert.equal(state.events.length, 5);
  assert.equal(state.changes.length, 2);
  assert.ok(state.changes.every((c) => c.status === 'pending'));
  const update = state.changes.find((c) => c.eventId === before[2].id);
  const removal = state.changes.find((c) => c.eventId === before[3].id);
  assert.equal(removal.next, null);
  decide(state, update.id, true);
  decide(state, removal.id, true);
  assert.equal(state.events[2].originalTitle, 'Team updated');
  assert.equal(state.events[3].removed, true);
  assert.deepEqual(state.events.slice(0, 2), before.slice(0, 2));
  assert.ok(calls.every((method) => method === 'GET'));
});

const unified = {
  ...live,
  GOOGLE_OAUTH_MODE: 'unified',
  GOOGLE_OAUTH_ENVIRONMENT: 'development',
  GOOGLE_UNIFIED_ID: '123-test.apps.googleusercontent.com',
  GOOGLE_UNIFIED_PROJECT_NUMBER: '123',
  GOOGLE_UNIFIED_SECRET: 'fictional',
};
test('unified mode requires explicit isolated configuration and exact identity plus read scopes', () => {
  assert.deepEqual(validateConfig(unified).roles, {
    login: true,
    source: true,
    busy: false,
    destination: false,
  });
  for (const override of [
    { GOOGLE_OAUTH_MODE: 'typo' },
    { GOOGLE_UNIFIED_PROJECT_NUMBER: '456' },
    { GOOGLE_OAUTH_ENVIRONMENT: '' },
    { GOOGLE_UNIFIED_SECRET: '' },
    { GOOGLE_LOGIN_ID: 'legacy' },
    { GOOGLE_DESTINATION_SECRET: 'legacy' },
    { GOOGLE_OAUTH_ENVIRONMENT: 'staging' },
  ])
    assert.throws(() => validateConfig({ ...unified, ...override }));
  const required = [...roleScopes('source'), 'email'];
  assert.deepEqual(roleScopes('unified'), required);
  assert.ok(
    validateGrant(
      'unified',
      required.join(' ').replace('email', 'https://www.googleapis.com/auth/userinfo.email'),
    ),
  );
  for (const missing of required)
    assert.throws(() => validateGrant('unified', required.filter((s) => s !== missing).join(' ')));
  for (const extra of [
    'profile',
    'calendar',
    'calendar.events',
    'calendar.app.created',
    'calendar.freebusy',
    'calendar.acl',
  ])
    assert.throws(() =>
      validateGrant(
        'unified',
        required.join(' ') +
          ' ' +
          (extra === 'profile' ? extra : 'https://www.googleapis.com/auth/' + extra),
      ),
    );
});
test('unified grant binds subject, workspace, client and environment and never exposes a writer', async (t) => {
  const original = process.env;
  process.env = { ...unified };
  t.after(() => {
    process.env = original;
  });
  const uid = 'google:fictional',
    account = 'fictional';
  const c = unifiedConnection(uid, account, 'fictional-refresh');
  assert.equal(c.version, 1);
  assert.ok(!JSON.stringify(c).includes('fictional-refresh'));
  assert.throws(() => unifiedConnection(uid, 'different', 'fictional-refresh'));
  assert.throws(() => unifiedConnection(uid, account, null));
  assert.equal(unifiedConnection(uid, account, null, c), c);
  const connect = (connection = c, user = uid, role = 'source') =>
    clientFor({ connections: [connection] }, role, user, live.APP_ORIGIN);
  assert.throws(() => connect(c, 'google:other'));
  assert.throws(() => connect({ ...c, account: 'other' }, 'google:other'));
  assert.throws(() => connect({ ...c, version: 2 }));
  assert.throws(() => connect({ ...c, disabled: true }));
  assert.throws(() => connect({ ...c, role: 'destination' }, uid, 'destination'));
  for (const key of ['GOOGLE_UNIFIED_ID', 'GOOGLE_OAUTH_ENVIRONMENT', 'APP_ORIGIN']) {
    process.env[key] = 'different';
    assert.throws(() => connect());
    process.env[key] = unified[key];
  }
  const reader = connect();
  assert.deepEqual(Object.keys(reader), ['request']);
  let scope = roleScopes('unified').join(' '),
    calls = 0,
    refreshes = 0;
  t.mock.method(OAuth2Client.prototype, 'refreshAccessToken', async () => {
    refreshes++;
    return { credentials: { access_token: 'fictional', scope } };
  });
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    calls++;
    assert.equal(url.pathname, '/calendar/v3/users/me/calendarList');
    assert.equal(options.redirect, 'error');
    return Response.json({ items: [{ id: 'lab', accessRole: 'writer' }] });
  });
  const url = 'https://www.googleapis.com/calendar/v3/calendars/lab/events';
  for (const method of ['POST', 'PATCH', 'DELETE', 'PUT'])
    await assert.rejects(reader.request({ method, url }), /read-only/);
  for (const path of ['/../acl', '/..', '/a%2fb', '?alt=json'])
    await assert.rejects(reader.request({ method: 'GET', url: url + path }), /read-only/);
  await assert.rejects(createDestination(reader), /read-only/);
  for (const removed of [true, false])
    await assert.rejects(
      exportEvent(
        reader,
        { profiles: [], destinations: [{ id: 'lab', appCreated: true }] },
        { id: '12', removed },
        'lab',
      ),
      /read-only/,
    );
  assert.equal(refreshes, 0);
  assert.equal((await listCalendars(reader))[0].id, 'lab');
  scope += ' https://www.googleapis.com/auth/calendar.events';
  await assert.rejects(listCalendars(reader));
  assert.equal(calls, 1);
});
