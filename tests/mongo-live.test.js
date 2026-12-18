import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { connectMongo, createMongoStore } from '../server/store.js';
import { clientFor } from '../server/google.js';
import { seed, deleteProfile, profileDeletionSummary } from '../shared/engine.js';
const uri = process.env.MONGO_URI;
test(
  'MongoDB persistence, session TTL, tenant separation and atomic OAuth consumption (opt-in local integration)',
  { skip: process.env.RUN_MONGO_TESTS !== 'true' },
  async (t) => {
    assert.ok(uri, 'MONGO_URI is required');
    const prefix = 'test_' + randomBytes(8).toString('hex') + '_';
    let conn = await connectMongo(uri);
    let store = await createMongoStore(conn.db(), prefix);
    try {
      await store.setState('user-a', { calendar: ['A'] });
      await store.setState('user-b', { calendar: ['B'] });
      await store.setSession('session-key', {
        uid: 'user-a',
        expires: new Date(Date.now() + 60000),
        oauth: { role: 'source', state: 'test-state', expires: Date.now() + 60000, nonce: 'test' },
      });
      await conn.close();
      conn = await connectMongo(uri);
      store = await createMongoStore(conn.db(), prefix);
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
      store = await createMongoStore(conn.db(), prefix);
      const persisted = await store.getState('delete-a');
      assert.deepEqual(
        persisted.events,
        workspace.events.filter((e) => e.profileId !== 'p1'),
      );
      assert.equal(persisted.profiles.length, 2);
      assert.equal(persisted.changes.length, 0);
      assert.deepEqual(await store.getState('delete-b'), workspace);
      assert.equal((await store.getSession('session-key')).uid, 'user-a');
      await store.setSession('expired', { uid: 'user-a', expires: new Date(Date.now() - 1000) });
      assert.equal(await store.getSession('expired'), null);
    } finally {
      await Promise.allSettled([store.states.drop(), store.sessions.drop(), store.registry.drop()]);
      await conn.close();
    }
  },
);
