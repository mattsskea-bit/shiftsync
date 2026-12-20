import { MongoClient } from 'mongodb';
import { checkWorkspaceMode } from '../server/store.js';
import { validateConfig, validateProjects, getConfiguredRoles } from '../server/config.js';
let bad = false;
try {
  validateConfig();
  console.log('Environment: valid');
} catch (e) {
  console.error('Environment: ' + e.message);
  bad = true;
}
console.log('Mode: ' + (process.env.DEMO_MODE === 'false' ? 'live' : 'demo'));
console.log('OAuth mode: ' + (process.env.GOOGLE_OAUTH_MODE === 'unified' ? 'unified' : 'legacy'));
const roles = getConfiguredRoles();
for (const [role, on] of Object.entries(roles))
  console.log(
    'Google ' + role + ': ' + (on ? 'credentials present (not yet verified)' : 'not configured'),
  );
if (process.env.DEMO_MODE === 'false') {
  try {
    validateProjects(process.env, true);
    console.log('OAuth project numbers: consistent with configured clients.');
  } catch {
    console.error(
      'Provider revocation blocked. Verify each configured OAuth project number in Cloud Console and .env.',
    );
    bad = true;
  }
}
if (!roles.login) {
  console.error('Google login credentials are required to sign in.');
  bad = true;
}
if (process.env.MONGO_URI) {
  let mongo;
  try {
    mongo = new MongoClient(process.env.MONGO_URI, { serverSelectionTimeoutMS: 4000 });
    await mongo.connect();
    await mongo.db().command({ ping: 1 });
    const db = mongo.db();
    if (process.env.DEMO_MODE === 'false') await checkWorkspaceMode(db);
    await db.collection('sessions').createIndex({ expires: 1 }, { expireAfterSeconds: 0 });
    console.log('MongoDB: connection and app-user index creation succeeded.');
  } catch {
    console.error(
      'MongoDB: check authentication and workspace OAuth mode. Check Docker Desktop, compose health and .env.',
    );
    bad = true;
  } finally {
    await mongo?.close().catch(() => {});
  }
} else {
  console.error('MongoDB URI is missing.');
  bad = true;
}
if (bad) process.exitCode = 1;
else console.log('Local configuration is ready for OAuth testing.');
