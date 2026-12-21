import { randomUUID } from 'node:crypto';
import { databaseBinding, oauthBinding, calendarRegistryKey } from './config.js';
import { MongoClient, Timestamp } from 'mongodb';
export const oauthLifetimeMs = 10 * 60 * 1000;
export async function connectMongo(uri) {
  const mongo = new MongoClient(uri, { serverSelectionTimeoutMS: 5000, appName: 'ShiftSync' });
  try {
    await mongo.connect();
    await mongo.db().command({ ping: 1 });
    return mongo;
  } catch (e) {
    await mongo.close().catch(() => {});
    throw Error(
      'MongoDB unavailable or authentication failed. Run docker compose ps and npm run check:local.',
    );
  }
}
const mismatch = () =>
  Error('Incompatible OAuth database. Check the database binding and migration status.');
async function installation(db, prefix, env, claim) {
  if (prefix && !/^test_[a-z0-9]+_$/.test(prefix)) throw Error('Invalid collection prefix');
  const expected = databaseBinding(env);
  const binding = oauthBinding(env);
  const records = db.collection(prefix + 'oauthInstallation');
  const compatible = binding
    ? { 'state.oauthBinding': { $eq: binding, $not: { $type: 'array' } } }
    : { 'state.oauthBinding': { $exists: false } };
  async function verify(allowMissing = false) {
    const record = await records.findOne({ _id: 'oauth' });
    if (!record && allowMissing) return false;
    if (!record || Object.entries(expected).some(([field, value]) => record[field] !== value))
      throw mismatch();
    if (record.migration) {
      if (
        !binding ||
        !['enrolling', 'complete'].includes(record.migration.phase) ||
        record.migration.keyCheck !== calendarRegistryKey('migration:' + record.migration.id, env)
      )
        throw mismatch();
    }
    return record;
  }
  const bound = await verify(true);
  // Inspect pre-binding workspaces before claiming. Never stamp or convert them.
  if (
    await db
      .collection(prefix + 'workspaces')
      .findOne({ state: { $exists: true }, $nor: [compatible] }, { projection: { _id: 1 } })
  )
    throw mismatch();
  if (claim && !bound) {
    // Concurrent first starts arbitrate through the unique _id, even without workspaces.
    try {
      await records.insertOne({ _id: 'oauth', ...expected }, { writeConcern: { w: 'majority' } });
    } catch (error) {
      if (error.code !== 11000) throw error;
    }
  }
  await verify(!claim);
  return { binding, compatible, verify };
}
export async function checkWorkspaceMode(db, env = process.env, prefix = '') {
  await installation(db, prefix, env, false);
}
export async function createMongoStore(db, prefix = '', env = process.env) {
  const { binding, compatible, verify } = await installation(db, prefix, env, true);
  function assertCompatible(state) {
    if (
      !state ||
      state.oauthBinding !== binding ||
      (!binding && Object.hasOwn(state, 'oauthBinding'))
    )
      throw mismatch();
  }
  const states = db.collection(prefix + 'workspaces'),
    sessions = db.collection(prefix + 'sessions'),
    registry = db.collection(prefix + 'calendarRoles');
  await sessions.createIndex({ expires: 1 }, { expireAfterSeconds: 0 });
  await sessions.createIndex({ uid: 1 });
  // Keep the original unique key through the OAuth lifetime, even on standalone MongoDB.
  await states.createIndex({ oauthDeletedAt: 1 }, { expireAfterSeconds: 900 });
  // Keep the observed cutoff out of workspace JSON. A queued save must not
  // overwrite a disconnect, revocation or deletion with a stale snapshot.
  const revisions = new WeakMap();
  function trackState(row) {
    if (row?.state) {
      assertCompatible(row.state);
      revisions.set(row.state, row.oauthCutoff ?? null);
    }
    return row?.state;
  }
  const cutoff = { oauthCutoff: { $type: 'timestamp' } };
  async function currentSession(session) {
    if (!session || session.uid === null) return session;
    // Never upgrade an old cookie by assigning it the workspace's current generation.
    if (
      typeof session.uid !== 'string' ||
      typeof session.sessionGeneration !== 'string' ||
      !session.sessionGeneration
    )
      return null;
    await verify();
    const row = await states.findOne(
      { _id: session.uid, ...compatible, state: { $exists: true } },
      { projection: { sessionGeneration: 1 } },
    );
    return row?.sessionGeneration === session.sessionGeneration ? session : null;
  }
  return {
    states,
    sessions,
    registry,
    // The freeze and the legacy worker admission must contend on the same
    // installation document. A crash leaves migration blocked, never unlocked.
    async legacyWork(fn) {
      await verify();
      const installation = db.collection(prefix + 'oauthInstallation');
      const admission = { _id: 'oauth', ...databaseBinding(env), migration: { $exists: false } };
      const acquired = await installation.updateOne(admission, { $inc: { activeLegacyWork: 1 } });
      if (!acquired.matchedCount) throw mismatch();
      try {
        return await fn();
      } finally {
        await installation.updateOne(admission, { $inc: { activeLegacyWork: -1 } });
      }
    },
    async enrolling() {
      return (await verify()).migration?.phase === 'enrolling';
    },
    async *scheduledWorkspaces() {
      if ((await verify()).migration?.phase === 'enrolling') return;
      for await (const row of states.find({ state: { $exists: true }, ...compatible })) {
        await verify();
        yield { _id: row._id, state: trackState(row) };
      }
    },
    async beginOAuth(key, uid, oauth) {
      await verify();
      // A BSON Timestamp orders operations even within the same millisecond.
      const saved = await sessions.updateOne(
        { _id: key, uid, expires: { $gt: new Date() } },
        { $set: { oauth }, $currentDate: { oauthStarted: { $type: 'timestamp' } } },
      );
      return saved.matchedCount === 1;
    },
    async saveOAuth(uid, state, transaction, creating) {
      assertCompatible(state);
      const installation = await verify();
      if (creating && installation.migration?.phase === 'enrolling') throw mismatch();
      const { started, expires } = transaction;
      if (
        !(started instanceof Timestamp) ||
        !Number.isSafeInteger(expires) ||
        expires <= Date.now()
      )
        throw Error('Expired authorisation');
      // Match the cutoff in the credential write itself. A tombstone or a newer
      // workspace with the same _id makes an unmatched signup fail closed.
      const filter = {
        _id: uid,
        state: { $exists: !creating },
        ...(creating ? {} : compatible),
        $or: [{ oauthCutoff: null }, { oauthCutoff: { $lt: started } }],
      };
      // Cap the deadline at ten minutes from MongoDB's own start timestamp.
      // BSON timestamps have second precision, so this rounds down, never up.
      const deadline = new Date(
        Math.min(expires, started.getHighBitsUnsigned() * 1000 + oauthLifetimeMs),
      );
      const live = { $lt: ['$$NOW', deadline] };
      // Capture the generation at the OAuth write, never from a later session
      // insert. A new workspace gets a new identity even after tombstone expiry.
      const current = creating
        ? null
        : await states.findOne(
            { _id: uid, ...compatible },
            { projection: { sessionGeneration: 1 } },
          );
      const sessionGeneration = current?.sessionGeneration ?? randomUUID();
      if (creating) {
        if (transaction.reconnect) throw Error('Authorisation invalidated');
        // An upsert filter alone cannot veto insertion. Check inside the update
        // pipeline, including on the synthetic insert document. $replaceWith
        // requires a document, so null aborts the write without leaving a stub.
        try {
          await states.updateOne(
            filter,
            [
              { $replaceWith: { $cond: [live, '$$ROOT', null] } },
              { $set: { state: { $literal: state }, sessionGeneration } },
              { $unset: 'oauthDeletedAt' },
            ],
            { upsert: true },
          );
        } catch (error) {
          if (error.code === 40228) throw Error('Expired authorisation');
          if (error.code === 11000) throw Error('Authorisation invalidated');
          throw error;
        }
        return sessionGeneration;
      }
      const result = await states.updateOne(
        { ...filter, sessionGeneration: current?.sessionGeneration ?? null, $expr: live },
        {
          $set: { state, sessionGeneration },
          ...(transaction.reconnect ? { $currentDate: cutoff, $inc: { sourceRevision: 1 } } : {}),
        },
      );
      if (!result.matchedCount) throw Error('Authorisation invalidated');
      return sessionGeneration;
    },
    async invalidateSource(uid, state) {
      assertCompatible(state);
      await verify();
      const row = await states.findOneAndUpdate(
        {
          _id: uid,
          ...compatible,
          oauthCutoff: revisions.get(state),
          'state.connections.role': 'source',
        },
        {
          $set: { state, sessionGeneration: randomUUID() },
          $currentDate: cutoff,
          $inc: { sourceRevision: 1 },
        },
        { returnDocument: 'after', projection: { oauthCutoff: 1 } },
      );
      if (!row) throw Error('Calendar connection changed');
      revisions.set(state, row.oauthCutoff);
    },
    async eraseWorkspace(uid, generation) {
      await verify();
      const result = await states.updateOne(
        {
          _id: uid,
          ...compatible,
          state: { $exists: true },
          ...(generation !== undefined ? { sessionGeneration: generation } : {}),
        },
        {
          $unset: {
            state: '',
            sourceRevision: '',
            sessionGeneration: '',
            quarantinedDestinations: '',
          },
          $currentDate: { ...cutoff, oauthDeletedAt: true },
        },
      );
      if (!result.matchedCount) throw mismatch();
    },
    async sharesGrant(uid, role, account) {
      await verify();
      // A conflicting grant anywhere must still block provider revocation.
      return Boolean(
        await states.findOne(
          { _id: { $ne: uid }, 'state.connections': { $elemMatch: { role, account } } },
          { projection: { _id: 1 } },
        ),
      );
    },
    async sourceRevision(uid) {
      await verify();
      const row = await states.findOne(
        { _id: uid, ...compatible },
        { projection: { sourceRevision: 1 } },
      );
      return row?.sourceRevision ?? 0;
    },
    async disconnectSource(uid, generation) {
      await verify();
      // Invalidate pending callbacks and every session of this workspace atomically.
      const result = await states.updateOne(
        {
          _id: uid,
          ...compatible,
          'state.connections.role': 'source',
          ...(generation !== undefined ? { sessionGeneration: generation } : {}),
        },
        {
          $pull: { 'state.connections': { role: 'source' } },
          $set: { sessionGeneration: randomUUID() },
          $inc: { sourceRevision: 1 },
          $currentDate: cutoff,
        },
      );
      return result.modifiedCount === 1;
    },
    async getState(uid, generation) {
      await verify();
      const row = await states.findOne({ _id: uid });
      // Reject a request that passed middleware before an invalidation or recreation.
      if (generation !== undefined && row?.sessionGeneration !== generation)
        throw Object.assign(Error('Session expired'), { code: 'STALE_SESSION' });
      return trackState(row);
    },
    async setState(uid, state) {
      assertCompatible(state);
      await verify();
      const result = await states.updateOne(
        {
          _id: uid,
          ...compatible,
          oauthCutoff: revisions.get(state) ?? null,
          oauthDeletedAt: { $exists: false },
        },
        { $set: { state } },
        { upsert: !revisions.has(state) },
      );
      if (!result.matchedCount && !result.upsertedCount)
        throw Error('Workspace authorisation changed');
    },
    async getSession(key) {
      return currentSession(await sessions.findOne({ _id: key, expires: { $gt: new Date() } }));
    },
    async setSession(key, s) {
      const { _id, ...rest } = s;
      await sessions.replaceOne({ _id: key }, { _id: key, ...rest }, { upsert: true });
      // Cleanup can race this insert. Even an interrupted cleanup cannot make
      // the old generation pass the same check on the next request.
      if (!(await currentSession(rest))) {
        await sessions.deleteOne({ _id: key });
        throw Error('Session authorisation changed');
      }
    },
    async deleteSession(key) {
      await sessions.deleteOne({ _id: key });
    },
    async consumeOAuth(key, role, state) {
      if (typeof state !== 'string') return null;
      await verify();
      const found = await sessions.findOneAndUpdate(
        {
          _id: key,
          expires: { $gt: new Date() },
          'oauth.role': role,
          'oauth.state': state,
          'oauth.expires': { $gt: Date.now() },
        },
        { $unset: { oauth: '', oauthStarted: '' } },
        { returnDocument: 'before' },
      );
      if (!(await currentSession(found))) return null;
      return found?.oauth ? { ...found.oauth, started: found.oauthStarted } : null;
    },
  };
}
