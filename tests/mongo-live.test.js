import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac, randomBytes } from 'node:crypto';
import { migrate } from '../scripts/migrate-oauth.js';
import { calendarRegistryKey, databaseBinding, oauthBinding } from '../server/config.js';
import { checkWorkspaceMode, connectMongo, createMongoStore } from '../server/store.js';
import { clientFor } from '../server/google.js';
import { empty, seed, deleteProfile, profileDeletionSummary } from '../shared/engine.js';
const uri = process.env.MONGO_URI;
const legacy = {
  GOOGLE_LOGIN_ID: '100-login.apps.googleusercontent.com',
  GOOGLE_SOURCE_ID: '101-read.apps.googleusercontent.com',
};
const unified = {
  GOOGLE_OAUTH_MODE: 'unified',
  GOOGLE_OAUTH_ENVIRONMENT: 'development',
  GOOGLE_UNIFIED_ID: '102-unified.apps.googleusercontent.com',
};
async function clearTestCollections(db, prefix) {
  assert.match(prefix, /^test_[a-f0-9]{16}_$/);
  await Promise.all(
    ['workspaces', 'sessions', 'calendarRoles', 'oauthInstallation'].map((name) =>
      db.collection(prefix + name).drop(),
    ),
  );
}
test(
  'MongoDB persistence, session TTL, tenant separation and atomic OAuth consumption (opt-in local integration)',
  { skip: process.env.RUN_MONGO_TESTS !== 'true' },
  async (t) => {
    assert.ok(uri, 'MONGO_URI is required');
    const prefix = 'test_' + randomBytes(8).toString('hex') + '_';
    let conn = await connectMongo(uri);
    let store = await createMongoStore(conn.db(), prefix, legacy);
    try {
      await store.setState('user-a', { calendar: ['A'] });

      await assert.rejects(checkWorkspaceMode(conn.db(), unified, prefix), /Incompatible/);
      await store.setState('user-b', { calendar: ['B'] });
      const expires = new Date(Date.now() + 60000);
      await store.sessions.insertOne({ _id: 'unversioned', uid: 'user-a', expires });
      assert.equal(await store.getSession('unversioned'), null);
      await store.states.updateOne(
        { _id: 'user-a' },
        { $set: { sessionGeneration: 'fixture-generation' } },
      );
      await store.setSession('session-key', {
        uid: 'user-a',
        sessionGeneration: 'fixture-generation',
        expires: new Date(Date.now() + 60000),
        oauth: { role: 'source', state: 'test-state', expires: Date.now() + 60000, nonce: 'test' },
      });
      await conn.close();
      conn = await connectMongo(uri);
      store = await createMongoStore(conn.db(), prefix, legacy);
      assert.deepEqual(await store.getState('user-a'), { calendar: ['A'] });
      assert.deepEqual(await store.getState('user-b'), { calendar: ['B'] });
      assert.equal((await store.getSession('session-key')).uid, 'user-a');
      assert.equal(await store.consumeOAuth('session-key', 'source', 'wrong'), null);
      const two = await Promise.all([
        store.consumeOAuth('session-key', 'source', 'test-state'),
        store.consumeOAuth('session-key', 'source', 'test-state'),
      ]);
      assert.equal(two.filter(Boolean).length, 1);
      const shared = { role: 'source', account: 'fictional-editor' };
      await store.setState('user-a', { connections: [shared] });
      await store.setState('user-b', { connections: [{ ...shared, role: 'busy' }] });
      assert.equal(await store.sharesGrant('user-a', 'source', shared.account), false);
      await store.setState('user-b', { connections: [shared] });
      assert.equal(await store.sharesGrant('user-a', 'source', shared.account), true);
      const retained = {
        connections: [
          { role: 'busy', secret: 'fictional-busy' },
          { role: 'destination', secret: 'fictional-destination' },
        ],
        profiles: [{ id: 'profile', sourceId: 'fictional', enabled: true }],
        events: [{ id: 'assignment', profileId: 'profile', kind: 'imported' }],
      };
      const second = {
        connections: [{ ...shared, secret: 'fictional-b' }],
        profiles: [{ id: 'other' }],
      };
      await store.setState('user-a', {
        ...retained,
        connections: [...retained.connections, { ...shared, secret: 'fictional-a' }],
      });
      await store.setState('user-b', second);
      const pending = await store.sourceRevision('user-a');
      assert.equal(await store.disconnectSource('user-a'), true);
      assert.equal(await store.disconnectSource('user-a'), false);
      const disconnected = await store.getState('user-a');
      assert.deepEqual(disconnected, retained);
      assert.throws(
        () => clientFor(disconnected, 'source', 'user-a', 'http://localhost:3000'),
        /Reconnect/,
      );
      assert.notEqual(await store.sourceRevision('user-a'), pending);
      assert.deepEqual(await store.getState('user-b'), second);
      assert.equal(await store.sourceRevision('user-b'), 0);
      assert.equal(await store.sharesGrant('user-b', 'source', shared.account), false);
      const workspace = seed();
      await store.setState('delete-a', workspace);
      await store.setState('delete-b', workspace);
      const edited = await store.getState('delete-a');
      deleteProfile(edited, 'p1', profileDeletionSummary(edited, 'p1'));
      await store.setState('delete-a', edited);
      await conn.close();
      conn = await connectMongo(uri);
      store = await createMongoStore(conn.db(), prefix, legacy);
      const persisted = await store.getState('delete-a');
      assert.deepEqual(
        persisted.events,
        workspace.events.filter((e) => e.profileId !== 'p1'),
      );
      assert.equal(persisted.profiles.length, 2);
      assert.equal(persisted.changes.length, 0);
      assert.deepEqual(await store.getState('delete-b'), workspace);
      assert.equal(await store.getSession('session-key'), null);
      await store.setSession('expired', { uid: null, expires: new Date(Date.now() - 1000) });
      assert.equal(await store.getSession('expired'), null);
    } finally {
      await clearTestCollections(conn.db(), prefix);
      await conn.close();
    }
  },
);

test(
  'only one installation can claim an empty database, even with simultaneous first starts',
  { skip: process.env.RUN_MONGO_TESTS !== 'true', timeout: 15000 },
  async () => {
    const prefix = 'test_' + randomBytes(8).toString('hex') + '_';
    const client = await connectMongo(uri),
      peer = await connectMongo(uri);
    const db = client.db();
    try {
      // Both independent connections must finish their empty checks before either inserts.
      const ready = Promise.withResolvers();
      let arrivals = 0;
      function concurrent(database) {
        return {
          collection(name) {
            const collection = database.collection(name);
            if (name === prefix + 'oauthInstallation') {
              const insert = collection.insertOne.bind(collection);
              collection.insertOne = async (...args) => {
                if (++arrivals === 2) ready.resolve();
                await ready.promise;
                return insert(...args);
              };
            }
            return collection;
          },
        };
      }
      const configs = [legacy, unified];
      const results = await Promise.allSettled(
        [client, peer].map((conn, i) =>
          createMongoStore(concurrent(conn.db()), prefix, configs[i]),
        ),
      );
      assert.equal(arrivals, 2);
      assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1);
      const winner = results.findIndex((r) => r.status === 'fulfilled');
      assert.match(results[1 - winner].reason.message, /Incompatible/);
      const installation = db.collection(prefix + 'oauthInstallation');
      const record = await installation.findOne({});
      assert.deepEqual(record, { _id: 'oauth', ...databaseBinding(configs[winner]) });
      assert.equal(await installation.countDocuments(), 1);
      assert.equal(await db.collection(prefix + 'workspaces').countDocuments(), 0);
      await assert.rejects(createMongoStore(db, prefix, configs[1 - winner]), /Incompatible/);
      await createMongoStore(db, prefix, configs[winner]);
      assert.deepEqual(await installation.findOne({}), record);
    } finally {
      await clearTestCollections(db, prefix);
      await Promise.all([client.close(), peer.close()]);
    }
  },
);
test(
  'existing legacy data stays unchanged and database identity persists across reconnects',
  { skip: process.env.RUN_MONGO_TESTS !== 'true' },
  async () => {
    const prefix = 'test_' + randomBytes(8).toString('hex') + '_';
    let client = await connectMongo(uri);
    try {
      const original = { _id: 'existing', state: { connections: [], profiles: [{ id: 'p1' }] } };
      const db = client.db();
      await db.collection(prefix + 'workspaces').insertOne(original);
      await assert.rejects(createMongoStore(db, prefix, unified), /Incompatible/);
      await checkWorkspaceMode(db, legacy, prefix);
      assert.equal(await db.collection(prefix + 'oauthInstallation').countDocuments(), 0);
      await createMongoStore(db, prefix, legacy);
      await client.close();
      client = await connectMongo(uri);
      const reopened = client.db();
      for (const override of [
        { GOOGLE_OAUTH_ENVIRONMENT: 'staging' },
        { GOOGLE_LOGIN_ID: '200-other.apps.googleusercontent.com' },
        { GOOGLE_SOURCE_ID: '201-other.apps.googleusercontent.com' },
        { APP_ORIGIN: 'https://staging.example.invalid' },
      ]) {
        await assert.rejects(
          createMongoStore(reopened, prefix, { ...legacy, ...override }),
          /Incompatible/,
        );
      }
      const store = await createMongoStore(reopened, prefix, {
        ...legacy,
        GOOGLE_LOGIN_SECRET: 'rotated',
      });
      assert.deepEqual(await store.states.findOne({}), original);
      assert.deepEqual(await store.getState(original._id), original.state);
      await assert.rejects(
        store.setState(original._id, { oauthBinding: oauthBinding(unified) }),
        /Incompatible/,
      );
    } finally {
      await clearTestCollections(client.db(), prefix);
      await client.close();
    }
  },
);
test(
  'unified jobs and final writes reject incompatible workspaces and binding changes',
  { skip: process.env.RUN_MONGO_TESTS !== 'true' },
  async () => {
    const prefix = 'test_' + randomBytes(8).toString('hex') + '_';
    const client = await connectMongo(uri),
      db = client.db();
    try {
      const store = await createMongoStore(db, prefix, unified);
      for (const override of [
        { GOOGLE_OAUTH_ENVIRONMENT: 'production' },
        { GOOGLE_UNIFIED_ID: '202-other.apps.googleusercontent.com' },
      ])
        await assert.rejects(
          createMongoStore(db, prefix, { ...unified, ...override }),
          /Incompatible/,
        );
      const state = { oauthBinding: oauthBinding(unified), connections: [] };
      await store.setState('valid', state);
      await store.setState('changed', state);
      const snapshot = await store.getState('changed');
      await store.states.updateOne(
        { _id: 'changed' },
        { $set: { 'state.oauthBinding': 'different' } },
      );
      await store.states.insertOne({ _id: 'legacy', state: { connections: [] } });
      await assert.rejects(store.getState('legacy'), /Incompatible/);
      await assert.rejects(store.getState('changed'), /Incompatible/);
      await assert.rejects(store.setState('changed', snapshot), /changed/);
      await assert.rejects(store.eraseWorkspace('changed'), /Incompatible/);
      assert.deepEqual(
        (await Array.fromAsync(store.scheduledWorkspaces())).map((row) => row._id),
        ['valid'],
      );
      await db
        .collection(prefix + 'oauthInstallation')
        .updateOne({ _id: 'oauth' }, { $set: { version: 0 } });
      await assert.rejects(store.getState('valid'), /Incompatible/);
      await assert.rejects(store.setState('valid', state), /Incompatible/);
      await assert.rejects(store.scheduledWorkspaces().next(), /Incompatible/);
      await assert.rejects(createMongoStore(db, prefix, unified), /Incompatible/);
    } finally {
      await clearTestCollections(db, prefix);
      await client.close();
    }
  },
);
test(
  'session creation racing invalidation and retained cookies after deletion cannot regain access',
  { skip: process.env.RUN_MONGO_TESTS !== 'true' },
  async (t) => {
    const prefix = 'test_' + randomBytes(8).toString('hex') + '_';
    let client = await connectMongo(uri);
    const uid = 'google:session-test',
      expires = new Date(Date.now() + 60000);
    try {
      let store = await createMongoStore(client.db(), prefix, legacy);
      const login = async (creating) => {
        await store.setSession('anonymous', { uid: null, expires });
        await store.beginOAuth('anonymous', null, {
          role: 'login',
          state: 'test',
          expires: expires.getTime(),
        });
        const transaction = await store.consumeOAuth('anonymous', 'login', 'test');
        const sessionGeneration = await store.saveOAuth(
          uid,
          { connections: [{ role: 'source' }] },
          transaction,
          creating,
        );
        return { uid, sessionGeneration, expires };
      };
      // An existing legacy workspace may have neither a generation nor a versioned cookie.
      await store.setState(uid, { connections: [] });
      await store.sessions.insertOne({ _id: 'old', uid, expires });
      const first = await login(false);
      assert.equal(await store.getSession('old'), null);
      await store.setSession('retained', first);
      const insert = store.sessions.replaceOne.bind(store.sessions);
      const pending = t.mock.method(store.sessions, 'replaceOne', async (...args) => {
        // Invalidation commits after verified login, immediately before session insertion.
        assert.ok(await store.disconnectSource(uid, first.sessionGeneration));
        return insert(...args);
      });
      await assert.rejects(store.setSession('racing', first), /authorisation changed/);
      pending.mock.restore();
      assert.equal(await store.getSession('racing'), null);
      assert.ok(await store.sessions.findOne({ _id: 'retained' }));
      assert.equal(await store.getSession('retained'), null);
      await assert.rejects(store.getState(uid, first.sessionGeneration), /Session expired/);
      const second = await login(false);
      await store.setSession('before-delete', second);
      await store.eraseWorkspace(uid, second.sessionGeneration);
      // Interrupt before session cleanup, then simulate deletion-marker TTL expiry.
      await client.close();
      client = await connectMongo(uri);
      store = await createMongoStore(client.db(), prefix, legacy);
      assert.equal(await store.getSession('before-delete'), null);
      assert.equal(
        (await store.states.deleteOne({ _id: uid, oauthDeletedAt: { $exists: true } }))
          .deletedCount,
        1,
      );
      const recreated = await login(true);
      await store.setSession('after-delete', recreated);
      assert.notEqual(recreated.sessionGeneration, second.sessionGeneration);
      assert.ok(await store.sessions.findOne({ _id: 'before-delete' }));
      assert.equal(await store.getSession('before-delete'), null);
      assert.equal(await store.getSession('retained'), null);
      assert.equal((await store.getSession('after-delete')).uid, uid);
      await assert.rejects(store.eraseWorkspace(uid, second.sessionGeneration), /Incompatible/);
      assert.equal(await store.disconnectSource(uid, second.sessionGeneration), false);
    } finally {
      await clearTestCollections(client.db(), prefix);
      await client.close();
    }
  },
);
test(
  'OAuth invalidation survives a second Mongo connection and wins at the final write',
  { skip: process.env.RUN_MONGO_TESTS !== 'true' },
  async () => {
    const prefix = 'test_' + randomBytes(8).toString('hex') + '_';
    const client = await connectMongo(uri);
    const store = await createMongoStore(client.db(), prefix, legacy);
    const peer = await connectMongo(uri);
    try {
      const other = await createMongoStore(peer.db(), prefix, legacy);
      const uid = 'google:fictional';
      const credentials = { connections: [{ role: 'source', secret: 'fictional' }] };
      const begin = async () => {
        await store.setSession('browser', { uid: null, expires: new Date(Date.now() + 60000) });
        assert.ok(
          await store.beginOAuth('browser', null, {
            role: 'login',
            state: 'test',
            expires: Date.now() + 60000,
          }),
        );
        return store.consumeOAuth('browser', 'login', 'test');
      };
      await store.saveOAuth(uid, credentials, await begin(), true);
      for (const action of ['disconnect', 'revoke', 'delete']) {
        const pending = await begin();
        const snapshot = await store.getState(uid);
        if (action === 'disconnect') assert.ok(await other.disconnectSource(uid));
        if (action === 'revoke') {
          const current = await other.getState(uid);
          current.connections = [];
          await other.invalidateSource(uid, current);
        }
        if (action === 'delete') await other.eraseWorkspace(uid);
        await assert.rejects(store.saveOAuth(uid, snapshot, pending, false), /invalidated/);
        await assert.rejects(store.setState(uid, snapshot), /changed/);
        if (action === 'delete') {
          assert.equal(await store.getState(uid), undefined);
          const indexes = await store.states.indexes();
          assert.ok(
            indexes.some((i) => i.key.oauthDeletedAt === 1 && i.expireAfterSeconds === 900),
          );
        } else assert.deepEqual((await store.getState(uid)).connections, []);
        const fresh = await begin();
        await assert.rejects(
          store.saveOAuth(uid, credentials, { ...fresh, expires: 0 }, action === 'delete'),
          /Expired/,
        );
        await store.saveOAuth(uid, credentials, fresh, action === 'delete');
        assert.deepEqual(await other.getState(uid), credentials);
      }
    } finally {
      await clearTestCollections(client.db(), prefix);
      await Promise.all([peer.close(), client.close()]);
    }
  },
);
test(
  'MongoDB rejects a delayed OAuth write after deletion metadata expires, including signup upserts',
  { skip: process.env.RUN_MONGO_TESTS !== 'true' },
  async (t) => {
    const { Timestamp } = await import('mongodb');
    const prefix = 'test_' + randomBytes(8).toString('hex') + '_';
    const client = await connectMongo(uri);
    const db = client.db();
    try {
      const store = await createMongoStore(db, prefix, legacy);
      const uid = 'google:deleted',
        other = 'google:unrelated';
      const initial = { connections: [] },
        replacement = { connections: [{ role: 'source', secret: 'fictional' }] };
      await store.setState(uid, initial);
      await store.setState(other, initial);
      // Replay a 16-minute delay without sleeping or changing the database clock.
      // Keep the application clock at the transaction start until after the write.
      const now = (await db.command({ hello: 1 })).localTime.getTime();
      const start = now - 16 * 60000;
      const delayed = {
        started: new Timestamp({ t: Math.floor(start / 1000), i: 1 }),
        expires: start + 600000,
      };
      const appClock = t.mock.method(Date, 'now', () => start);
      const originalUpdate = store.states.updateOne.bind(store.states);
      try {
        await assert.rejects(
          store.saveOAuth(other, replacement, delayed, false),
          /Expired|invalidated/,
        );
        await assert.rejects(
          store.saveOAuth('google:new', replacement, delayed, true),
          /Expired|invalidated/,
        );
        assert.equal(await store.states.countDocuments({ _id: 'google:new' }), 0);
        await store.eraseWorkspace(uid);
        const marker = await store.states.findOne({ _id: uid });
        // A live deadline must not override an equal or older start timestamp.
        const liveDeadline = now + 60000;
        const earlier = new Timestamp({ t: marker.oauthCutoff.getHighBitsUnsigned() - 1, i: 1 });
        for (const started of [earlier, marker.oauthCutoff]) {
          await assert.rejects(
            store.saveOAuth(uid, replacement, { started, expires: liveDeadline }, true),
            /invalidated/,
          );
          assert.deepEqual(await store.states.findOne({ _id: uid }), marker);
        }
        let cleaned = false;
        const delayedWrite = t.mock.method(store.states, 'updateOne', async (...args) => {
          // Simulate the TTL monitor removing the marker after application validation.
          const result = await store.states.deleteOne({
            _id: uid,
            oauthDeletedAt: marker.oauthDeletedAt,
          });
          cleaned = result.deletedCount === 1;
          return originalUpdate(...args);
        });
        await assert.rejects(
          store.saveOAuth(uid, replacement, delayed, true),
          /Expired|invalidated/,
        );
        delayedWrite.mock.restore();
        assert.equal(cleaned, true);
        assert.equal(await store.states.countDocuments({ _id: uid }), 0);
      } finally {
        appClock.mock.restore();
      }
      // A fast application clock cannot extend the database-issued lifetime.
      await assert.rejects(
        store.saveOAuth(uid, replacement, { ...delayed, expires: now + 60000 }, true),
        /Expired/,
      );
      assert.equal(await store.states.countDocuments({ _id: uid }), 0);
      assert.deepEqual(await store.getState(other), initial);
      let sessionGeneration;
      const fresh = async (reconnect) => {
        const key = 'fresh-browser';
        await store.setSession(key, {
          uid: reconnect ? uid : null,
          sessionGeneration,
          expires: new Date(Date.now() + 60000),
        });
        assert.ok(
          await store.beginOAuth(key, reconnect ? uid : null, {
            role: 'login',
            state: 'fresh',
            reconnect,
            expires: Date.now() + 60000,
          }),
        );
        return store.consumeOAuth(key, 'login', 'fresh');
      };
      sessionGeneration = await store.saveOAuth(uid, initial, await fresh(false), true);
      await store.saveOAuth(uid, replacement, await fresh(true), false);
      assert.deepEqual(await store.getState(uid), replacement);
      assert.deepEqual(await store.getState(other), initial);
    } finally {
      await clearTestCollections(db, prefix);
      await client.close();
    }
  },
);
test(
  'unified server binds the verified subject, rotates sessions and blocks legacy access',
  { skip: process.env.RUN_MONGO_TESTS !== 'true' },
  async (t) => {
    const { MongoClient } = await import('mongodb');
    const { Server } = await import('node:http');
    const { OAuth2Client } = await import('google-auth-library');

    const { roleScopes } = await import('../server/google.js');
    let prefix = 'test_' + randomBytes(8).toString('hex') + '_';
    const original = process.env;
    const port = 33117,
      origin = 'http://127.0.0.1:' + port;
    let server, mongo, db;
    process.env = {
      DEMO_MODE: 'false',
      PORT: String(port),
      APP_ORIGIN: origin,
      MONGO_URI: uri,
      TOKEN_KEY: randomBytes(32).toString('base64'),
      GOOGLE_OAUTH_MODE: 'unified',
      GOOGLE_OAUTH_ENVIRONMENT: 'development',
      GOOGLE_UNIFIED_PROJECT_NUMBER: '123',
      GOOGLE_UNIFIED_ID: '123-test.apps.googleusercontent.com',
      GOOGLE_UNIFIED_SECRET: 'fictional',
    };
    t.after(async () => {
      process.env = original;
      server?.close();
      if (db) await clearTestCollections(db, prefix);
      await mongo?.close();
    });
    let interruptCleanup = false;
    const database = MongoClient.prototype.db,
      listen = Server.prototype.listen;
    t.mock.method(MongoClient.prototype, 'db', function () {
      mongo = this;
      db = database.call(this);
      return {
        command: (command) => db.command(command),
        collection: (name) => {
          const collection = db.collection(prefix + name);
          if (name === 'sessions') {
            const cleanup = collection.deleteMany.bind(collection);
            collection.deleteMany = async (...args) => {
              if (interruptCleanup) throw Error('Simulated shutdown before session cleanup');
              return cleanup(...args);
            };
          }
          return collection;
        },
      };
    });
    t.mock.method(Server.prototype, 'listen', function (...args) {
      server = this;
      return listen.apply(this, args);
    });
    let gate,
      providerGate,
      providerStatus = 200,
      refreshToken = 'fictional-refresh';
    let subject = 'fictional',
      nonce,
      scope = roleScopes('unified').join(' '),
      audience,
      verifier;
    t.mock.method(OAuth2Client.prototype, 'getToken', async (options) => {
      verifier = options.codeVerifier;
      return { tokens: { scope, id_token: 'mock', refresh_token: refreshToken } };
    });
    t.mock.method(OAuth2Client.prototype, 'verifyIdToken', async (options) => {
      audience = options.audience;
      if (gate) {
        const waiting = gate;
        gate = null;
        waiting.arrived.resolve();
        await waiting.release.promise;
      }
      return {
        getPayload: () => ({
          sub: subject,
          nonce,
          email_verified: true,
          email: 'test@example.invalid',
        }),
      };
    });
    const localFetch = globalThis.fetch;
    let revoked = false,
      calendarReads = 0;
    t.mock.method(OAuth2Client.prototype, 'refreshAccessToken', async () => ({
      credentials: { access_token: 'fictional', scope: roleScopes('unified').join(' ') },
    }));
    t.mock.method(globalThis, 'fetch', async (url, options) => {
      if (url instanceof URL && url.pathname === '/calendar/v3/users/me/calendarList') {
        calendarReads++;
        return Response.json({ items: [{ id: 'lab', accessRole: 'writer' }] });
      }
      if (url !== 'https://oauth2.googleapis.com/revoke')
        throw Error('Unexpected provider request');
      assert.equal(options.method, 'POST');
      revoked = true;
      if (providerGate) {
        providerGate.arrived.resolve();
        await providerGate.release.promise;
      }
      if (!providerStatus) throw Error('private provider details');
      return new Response('private provider details', { status: providerStatus });
    });
    let scheduler;
    const launch = async (restart) => {
      const interval = globalThis.setInterval;
      const timer = t.mock.method(globalThis, 'setInterval', (fn, ms, ...args) => {
        if (ms !== 60000) return interval(fn, ms, ...args);
        scheduler = fn;
        return { unref() {} };
      });
      try {
        if (restart === 'migration') await import('../server/index.js?migration');
        else if (restart === 'interrupted') await import('../server/index.js?interrupted');
        else if (restart) await import('../server/index.js?restart');
        else await import('../server/index.js');
        if (!server.listening) await new Promise((resolve) => server.once('listening', resolve));
      } finally {
        timer.mock.restore();
      }
    };
    await launch(false);
    let cookie = '';
    const request = (path, method = 'GET') =>
      localFetch(origin + path, {
        method,
        headers: { cookie, 'X-ShiftSync': '1' },
        redirect: 'manual',
      });
    const start = async (role) => {
      const response = await request('/auth/' + role);
      const params = new URL(response.headers.get('location')).searchParams;
      assert.equal(params.get('scope'), roleScopes('unified').join(' '));
      assert.equal(params.get('redirect_uri'), origin + '/auth/login/callback');
      assert.equal(params.get('code_challenge_method'), 'S256');
      assert.equal(params.get('access_type'), 'offline');
      nonce = params.get('nonce');
      return '/auth/login/callback?code=mock&state=' + params.get('state');
    };
    cookie = (await request('/api/me')).headers.get('set-cookie').split(';')[0];
    const callback = await start('login');
    const result = await request(callback);
    assert.equal(result.headers.get('location'), '/?auth=signup-connected');
    assert.equal(audience, process.env.GOOGLE_UNIFIED_ID);
    assert.ok(verifier);
    assert.equal((await request('/api/state')).status, 401);
    cookie = result.headers.get('set-cookie').split(';')[0];
    assert.equal((await request(callback)).headers.get('location'), '/?auth=invalid-state');
    const state = await (await request('/api/state')).json();
    assert.equal(state.connections[0].role, 'source');
    assert.deepEqual(Object.keys(state.connections[0]).sort(), ['connectedAt', 'role']);
    assert.ok(!('oauthBinding' in state));
    await assert.rejects(checkWorkspaceMode(db, legacy, prefix), /Incompatible/);
    let rows = db.collection(prefix + 'workspaces');
    const before = await rows.findOne({});
    for (const issue of ['subject', 'nonce', 'scope']) {
      subject = issue === 'subject' ? 'other' : 'fictional';
      const reconnect = await start('source');
      if (issue === 'nonce') nonce = 'bad';
      if (issue === 'scope') scope += ' https://www.googleapis.com/auth/calendar.events';
      assert.equal((await request(reconnect)).headers.get('location'), '/?auth=connection-failed');
      assert.deepEqual(await rows.findOne({}), before);
    }
    assert.equal(await rows.countDocuments(), 1);
    assert.equal(
      (await request('/auth/destination')).headers.get('location'),
      '/?auth=not-configured',
    );
    assert.equal((await request('/api/destinations', 'POST')).status, 400);
    const key = createHmac('sha256', Buffer.from(process.env.TOKEN_KEY, 'base64'))
      .update('calendar-role:lab')
      .digest('hex');
    await db.collection(prefix + 'calendarRoles').insertOne({ _id: key, role: 'destination' });
    const blocked = await localFetch(origin + '/api/profiles', {
      method: 'POST',
      headers: { cookie, 'X-ShiftSync': '1', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Test',
        source: 'LAB',
        identifiers: ['LN'],
        color: 'blue',
        range: 14,
        conflictPolicy: 'notify',
      }),
    });
    assert.match((await blocked.json()).error, /conflicting role/);
    assert.equal(calendarReads, 1);
    assert.deepEqual(await rows.findOne({}), before);
    scope = roleScopes('unified').join(' ');
    const begin = async (session = '') => {
      cookie = session;
      if (!cookie) cookie = (await request('/api/me')).headers.get('set-cookie').split(';')[0];
      const url = await start(session ? 'source' : 'login');
      return { session: cookie, url, nonce };
    };
    const finish = (tx, account = 'fictional') => {
      cookie = tx.session;
      nonce = tx.nonce;
      subject = account;
      return request(tx.url);
    };
    const signIn = async (tx, account = 'fictional') => {
      const response = await finish(tx, account);
      assert.match(response.headers.get('location'), /auth=(signup|login)-connected/);
      return response.headers.get('set-cookie').split(';')[0];
    };
    const uid = 'google:fictional';
    let actor = cookie;
    for (const action of ['connections/source/local', 'connections/source', 'account']) {
      const secondBrowser = await signIn(await begin());
      const reconnect = await begin(secondBrowser);
      const anonymous = await begin();
      const delayed = await begin();
      const unrelated = await begin();
      // Both callbacks have consumed their distinct state and reached token verification.
      const blockedCallbacks = [];
      for (const tx of [reconnect, anonymous]) {
        const barrier = { arrived: Promise.withResolvers(), release: Promise.withResolvers() };
        gate = barrier;
        const response = finish(tx);
        await barrier.arrived.promise;
        blockedCallbacks.push({ response, barrier, tx });
      }
      cookie = actor;
      const invalidation = await request('/api/' + action, 'DELETE');
      assert.equal(invalidation.status, 200);
      if (action === 'connections/source')
        assert.equal((await invalidation.json()).revocationConfirmed, true);
      assert.equal((await request('/api/state')).status, 401);
      if (action === 'connections/source') assert.equal(revoked, true);
      const invalidated = await rows.findOne({ _id: uid });
      if (action === 'account') {
        assert.deepEqual(Object.keys(invalidated).sort(), ['_id', 'oauthCutoff', 'oauthDeletedAt']);
      } else assert.deepEqual(invalidated.state.connections, []);
      for (const { response, barrier, tx } of blockedCallbacks) {
        nonce = tx.nonce;
        barrier.release.resolve();
        assert.equal((await response).headers.get('location'), '/?auth=connection-failed');
        assert.deepEqual(await rows.findOne({ _id: uid }), invalidated);
      }
      await signIn(unrelated, 'other');
      actor = await signIn(await begin());
      const fresh = await rows.findOne({ _id: uid });
      assert.equal(fresh.state.connections.length, 1);
      assert.ok(!fresh.oauthDeletedAt);
      assert.equal((await finish(delayed)).headers.get('location'), '/?auth=connection-failed');
      assert.deepEqual(await rows.findOne({ _id: uid }), fresh);
    }
    await t.test(
      'interrupted revocation rejects retained browser sessions after server restart',
      async () => {
        const unrelated = await signIn(await begin(), 'other');
        const second = await signIn(await begin());
        const sessionRows = db.collection(prefix + 'sessions');
        const retained = await sessionRows.countDocuments({ uid });
        assert.ok(retained >= 2);
        cookie = actor;
        interruptCleanup = true;
        const interrupted = await request('/api/connections/source', 'DELETE');
        interruptCleanup = false;
        assert.equal(interrupted.status, 400);
        assert.equal(await sessionRows.countDocuments({ uid }), retained);
        assert.equal((await rows.findOne({ _id: uid })).state.connections[0].disabled, true);
        await new Promise((resolve) => server.close(resolve));
        await mongo.close();
        await launch('interrupted');
        rows = db.collection(prefix + 'workspaces');
        for (const stale of [actor, second]) {
          cookie = stale;
          assert.equal((await (await request('/api/me')).json()).authenticated, false);
          for (const path of ['/api/state', '/api/export', '/api/calendars'])
            assert.equal((await request(path)).status, 401);
          assert.equal((await request('/api/account', 'DELETE')).status, 401);
        }
        cookie = unrelated;
        assert.equal((await request('/api/state')).status, 200);
        const local = await finish(await begin());
        assert.equal(local.headers.get('location'), '/?auth=reauthorisation-required');
        cookie = local.headers.get('set-cookie').split(';')[0];
        const disabled = await (await request('/api/state')).json();
        assert.equal(disabled.calendarReauthorisationRequired, true);
        assert.deepEqual(disabled.connections, []);
        assert.equal((await request('/api/calendars')).status, 400);
        refreshToken = 'explicit-reconnect';
        const restored = await finish(await begin(cookie));
        assert.equal(restored.headers.get('location'), '/?auth=source-connected');
        actor = restored.headers.get('set-cookie').split(';')[0];
        refreshToken = 'fictional-refresh';
        const logoutBrowser = await signIn(await begin());
        cookie = logoutBrowser;
        assert.equal((await request('/api/logout', 'POST')).status, 200);
        assert.equal((await request('/api/state')).status, 401);
        cookie = actor;
        assert.equal((await request('/api/state')).status, 200);
        cookie = second;
        assert.equal((await request('/api/state')).status, 401);
      },
    );
    await t.test(
      'failed revocation survives restart and only explicit verified reconnect resumes reads',
      async () => {
        const unrelated = await signIn(await begin(), 'other');
        const second = await signIn(await begin());
        const saved = {
          profiles: [{ id: 'p', sourceId: 'lab-read', enabled: true, range: 14 }],
          events: [{ id: 'e', profileId: 'p', title: 'Fictional assignment' }],
          changes: [{ id: 'c', eventId: 'e', status: 'pending' }],
        };
        await rows.updateOne(
          { _id: uid },
          {
            $set: {
              'state.profiles': saved.profiles,
              'state.events': saved.events,
              'state.changes': saved.changes,
            },
          },
        );
        const readKey = createHmac('sha256', Buffer.from(process.env.TOKEN_KEY, 'base64'))
          .update('calendar-role:lab-read')
          .digest('hex');
        await db.collection(prefix + 'calendarRoles').insertOne({ _id: readKey, role: 'source' });
        const checkData = async () => {
          const { state: current } = await rows.findOne({ _id: uid });
          for (const [field, value] of Object.entries(saved))
            assert.deepEqual(current[field], value);
          return current;
        };
        const pending = await begin(second);
        const old = await begin();
        cookie = actor;
        providerStatus = 503;
        providerGate = { arrived: Promise.withResolvers(), release: Promise.withResolvers() };
        const failure = request('/api/connections/source', 'DELETE');
        await providerGate.arrived.promise;
        const during = await begin();
        providerGate.release.resolve();
        const revokedResponse = await failure;
        providerGate = null;
        assert.equal(revokedResponse.status, 502);
        assert.match(revokedResponse.headers.get('set-cookie'), /^ss_session=;/);
        const outcome = await revokedResponse.json();
        assert.equal(outcome.ok, false);
        assert.equal(outcome.code, 'revocation_incomplete');
        assert.equal(outcome.revocationConfirmed, false);
        assert.ok(outcome.signedOut && outcome.syncDisabled);
        assert.doesNotMatch(JSON.stringify(outcome), /private provider|fictional-refresh/);
        assert.equal((await checkData()).connections[0].disabled, true);
        for (const session of [actor, second]) {
          cookie = session;
          assert.equal((await request('/api/state')).status, 401);
        }
        for (const tx of [old, during, pending]) {
          const response = await finish(tx);
          assert.match(response.headers.get('location'), /auth=(invalid-state|connection-failed)$/);
        }
        await new Promise((resolve) => server.close(resolve));
        await mongo.close();
        await launch(true);
        rows = db.collection(prefix + 'workspaces');
        assert.equal((await checkData()).connections[0].disabled, true);
        cookie = unrelated;
        assert.equal((await request('/api/state')).status, 200);
        const readsBefore = calendarReads;
        await scheduler();
        assert.deepEqual((await checkData()).runs, []);
        refreshToken = 'ordinary-login';
        const local = await finish(await begin());
        assert.equal(local.headers.get('location'), '/?auth=reauthorisation-required');
        cookie = local.headers.get('set-cookie').split(';')[0];
        const localSession = cookie;
        const localState = await (await request('/api/state')).json();
        assert.deepEqual(localState.connections, []);
        assert.equal(localState.calendarReauthorisationRequired, true);
        assert.equal((await request('/api/calendars')).status, 400);
        assert.equal(calendarReads, readsBefore);
        for (const [account, token] of [
          ['other', 'wrong-account'],
          ['fictional', undefined],
          ['fictional', 'fictional-refresh'],
        ]) {
          refreshToken = token;
          const response = await finish(await begin(localSession), account);
          assert.equal(response.headers.get('location'), '/?auth=connection-failed');
          assert.equal((await checkData()).connections[0].disabled, true);
        }
        const late = await begin();
        refreshToken = 'fresh-recovery';
        const recovery = await finish(await begin(localSession));
        assert.equal(recovery.headers.get('location'), '/?auth=source-connected');
        const recovered = recovery.headers.get('set-cookie').split(';')[0];
        assert.equal((await finish(late)).headers.get('location'), '/?auth=connection-failed');
        cookie = recovered;
        assert.equal((await request('/api/calendars')).status, 200);
        assert.equal(calendarReads, readsBefore + 1);
        assert.ok(!(await checkData()).calendarReauthorisationRequired);
        providerStatus = 0;
        assert.equal((await request('/api/connections/source', 'DELETE')).status, 502);
        const manage = await finish(await begin());
        cookie = manage.headers.get('set-cookie').split(';')[0];
        const deleted = await request('/api/account', 'DELETE');
        assert.deepEqual(await deleted.json(), { ok: true, revocationIncomplete: true });
        assert.ok(!(await rows.findOne({ _id: uid })).state);
        cookie = unrelated;
        assert.equal((await request('/api/state')).status, 200);
      },
    );
    await t.test(
      'offline migration resumes safely, requires verified subjects and preserves isolated workspace data',
      async () => {
        await new Promise((resolve) => server.close(resolve));
        await clearTestCollections(db, prefix);
        prefix = 'test_' + randomBytes(8).toString('hex') + '_';
        const sourcePrefix = 'test_' + randomBytes(8).toString('hex') + '_';
        const isolated = (name) => ({
          databaseName: name,
          collection: (key) => db.collection(name + key),
        });
        const source = isolated(sourcePrefix),
          target = isolated(prefix);
        const oldEnv = {
          ...legacy,
          DEMO_MODE: 'false',
          MONGO_URI: 'mongodb://127.0.0.1/fictional',
          TOKEN_KEY: randomBytes(32).toString('base64'),
          GOOGLE_LOGIN_SECRET: 'fictional',
          GOOGLE_LOGIN_PROJECT_NUMBER: '100',
          GOOGLE_SOURCE_SECRET: 'fictional',
          GOOGLE_SOURCE_PROJECT_NUMBER: '101',
        };
        const run = (action) => migrate(action, source, target, oldEnv, process.env, ['historic']);
        try {
          const oldStore = await createMongoStore(source, '', oldEnv);
          const first = empty(),
            second = empty();
          first.profiles.push({ id: 'job', sourceId: 'lab', destinationId: 'copy', enabled: true });
          first.events.push({
            id: 'event',
            kind: 'imported',
            notes: 'private note',
            sourceKey: 'lab|shift',
            sourceEventId: 'shift',
            profileId: 'job',
            destinationEventId: 'export',
            exportStatus: 'exported',
          });
          first.changes.push({ status: 'pending', eventId: 'event' });
          first.runs.push({ profileId: 'job', added: 1 });
          first.connections.push({ role: 'source', account: 'wrong', secret: 'old-ciphertext' });
          first.destinations.push({ id: 'copy', appCreated: true });
          first.subscription = { endpoint: 'old-subscription' };
          second.events.push({ id: 'personal', notes: 'other user' });
          await oldStore.setState(uid, first);
          await oldStore.setState('google:other', second);
          for (const [id, role] of [
            ['lab', 'source'],
            ['copy', 'destination'],
            ['historic', 'destination'],
          ]) {
            await oldStore.registry.insertOne({ _id: calendarRegistryKey(id, oldEnv), role });
          }
          await assert.rejects(run('stage'), /identity/);
          first.connections[0].account = 'fictional';
          await oldStore.setState(uid, first);
          await assert.rejects(migrate('plan', source, source, oldEnv, process.env), /distinct/);
          await assert.rejects(migrate('stage', source, target, oldEnv, process.env), /historical/);
          second.destinations.push({ id: 'lab' });
          await oldStore.setState('google:other', second);
          await assert.rejects(run('stage'), /Conflicting calendar roles/);
          second.destinations = [];
          await oldStore.setState('google:other', second);
          assert.equal((await run('plan')).workspaces, 2);
          await oldStore.legacyWork(async () => {
            await assert.rejects(run('stage'), /Legacy work/);
          });
          assert.equal(await target.collection('oauthInstallation').countDocuments(), 0);
          const interrupted = target.collection('workspaces');
          const save = interrupted.updateOne.bind(interrupted);
          let writes = 0;
          interrupted.updateOne = async (...args) => {
            if (++writes === 2) throw Error('interrupted');
            return save(...args);
          };
          await assert.rejects(
            migrate(
              'stage',
              source,
              {
                ...target,
                collection: (name) =>
                  name === 'workspaces' ? interrupted : target.collection(name),
              },
              oldEnv,
              process.env,
              ['historic'],
            ),
            /interrupted/,
          );
          assert.equal(await interrupted.countDocuments(), 1);
          await assert.rejects(oldStore.scheduledWorkspaces().next(), /Incompatible/);
          await assert.rejects(
            oldStore.legacyWork(() => assert.fail()),
            /Incompatible/,
          );
          await assert.rejects(createMongoStore(target), /Incompatible/);
          await assert.rejects(run('activate'));
          await assert.rejects(
            migrate('stage', { ...source, databaseName: 'another' }, target, oldEnv, process.env, [
              'historic',
            ]),
            /reserved|pair/,
          );
          await run('stage');
          await run('stage');
          const copied = await interrupted.findOne({ _id: uid });
          assert.equal(await interrupted.countDocuments(), 2);
          assert.deepEqual(copied.state.connections, []);
          assert.deepEqual(copied.state.destinations, []);
          assert.equal(copied.state.profiles[0].destinationId, '');
          assert.equal(copied.quarantinedDestinations.events[0].destinationEventId, 'export');
          assert.doesNotMatch(JSON.stringify(copied), /old-ciphertext|old-subscription|other user/);
          assert.equal(
            (
              await target
                .collection('calendarRoles')
                .findOne({ _id: calendarRegistryKey('historic') })
            ).role,
            'destination',
          );
          assert.deepEqual((await oldStore.states.findOne({ _id: uid })).state, first);
          await interrupted.updateOne(
            { _id: uid },
            { $set: { 'state.profiles.0.sourceId': 'copy' } },
          );
          await assert.rejects(run('activate'), /differs/);
          await interrupted.updateOne(
            { _id: uid },
            { $set: { 'state.profiles.0.sourceId': 'lab' } },
          );
          await run('activate');
          await assert.rejects(run('stage'), /activated/);
          await assert.rejects(createMongoStore(source, '', oldEnv), /Incompatible/);
          await mongo.close();
          await launch('migration');
          await scheduler();
          const migrated = target.collection('workspaces');
          assert.deepEqual(await migrated.findOne({ _id: uid }), copied);
          assert.equal(
            (await finish(await begin(), 'unknown')).headers.get('location'),
            '/?auth=connection-failed',
          );
          refreshToken = undefined;
          assert.equal(
            (await finish(await begin())).headers.get('location'),
            '/?auth=connection-failed',
          );
          assert.deepEqual(await migrated.findOne({ _id: uid }), copied);
          refreshToken = 'fresh-unified';
          cookie = await signIn(await begin());
          const view = await (await request('/api/state')).json();
          assert.equal(view.events[0].sourceKey, 'lab|shift');
          assert.equal(view.events[0].notes, 'private note');
          assert.deepEqual(view.changes, first.changes);
          assert.deepEqual(view.runs, first.runs);
          assert.equal(view.profiles[0].id, 'job');
          assert.equal(view.events.length, 1);
          assert.equal((await request('/api/profiles/job/sync', 'POST')).status, 409);
          await assert.rejects(run('finish'), /Outstanding/);
          cookie = await signIn(await begin(), 'other');
          assert.deepEqual((await (await request('/api/state')).json()).events, second.events);
          await run('finish');
          await run('finish');
          assert.equal(await migrated.countDocuments(), 2);
          await assert.rejects(run('stage'), /activated/);
        } finally {
          await clearTestCollections(db, sourcePrefix);
        }
      },
    );
  },
);
