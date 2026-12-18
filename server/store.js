import { MongoClient } from 'mongodb';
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
export async function createMongoStore(db, prefix = '') {
  if (prefix && !/^test_[a-z0-9]+_$/.test(prefix)) throw Error('Invalid collection prefix');
  const states = db.collection(prefix + 'workspaces'),
    sessions = db.collection(prefix + 'sessions'),
    registry = db.collection(prefix + 'calendarRoles');
  await sessions.createIndex({ expires: 1 }, { expireAfterSeconds: 0 });
  await sessions.createIndex({ uid: 1 });
  return {
    states,
    sessions,
    registry,
    async sharesGrant(uid, role, account) {
      return Boolean(
        await states.findOne(
          { _id: { $ne: uid }, 'state.connections': { $elemMatch: { role, account } } },
          { projection: { _id: 1 } },
        ),
      );
    },
    async sourceRevision(uid) {
      const row = await states.findOne({ _id: uid }, { projection: { sourceRevision: 1 } });
      return row?.sourceRevision ?? 0;
    },
    async disconnectSource(uid) {
      // Invalidate pending source callbacks without touching other connections or sessions.
      const result = await states.updateOne(
        { _id: uid, 'state.connections.role': 'source' },
        { $pull: { 'state.connections': { role: 'source' } }, $inc: { sourceRevision: 1 } },
      );
      return result.modifiedCount === 1;
    },
    async getState(uid) {
      return (await states.findOne({ _id: uid }))?.state;
    },
    async setState(uid, state) {
      await states.updateOne({ _id: uid }, { $set: { state } }, { upsert: true });
    },
    async getSession(key) {
      return sessions.findOne({ _id: key, expires: { $gt: new Date() } });
    },
    async setSession(key, s) {
      const { _id, ...rest } = s;
      await sessions.replaceOne({ _id: key }, { _id: key, ...rest }, { upsert: true });
    },
    async deleteSession(key) {
      await sessions.deleteOne({ _id: key });
    },
    async consumeOAuth(key, role, state) {
      if (typeof state !== 'string') return null;
      const found = await sessions.findOneAndUpdate(
        {
          _id: key,
          expires: { $gt: new Date() },
          'oauth.role': role,
          'oauth.state': state,
          'oauth.expires': { $gt: Date.now() },
        },
        { $unset: { oauth: '' } },
        { returnDocument: 'before' },
      );
      return found?.oauth || null;
    },
  };
}
