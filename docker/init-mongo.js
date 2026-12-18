// Runs exactly once when a fresh MongoDB volume is initialised.
const name = process.env.MONGO_APP_USER;
const password = process.env.MONGO_APP_PASSWORD;
if (!name || !password) throw new Error('Missing local application DB credentials');
db.getSiblingDB('shiftsync').createUser({
  user: name,
  pwd: password,
  roles: [{ role: 'readWrite', db: 'shiftsync' }],
});
