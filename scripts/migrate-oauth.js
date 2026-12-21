import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { isDeepStrictEqual, parseEnv } from 'node:util';
import { pathToFileURL } from 'node:url';
import {
  calendarRegistryKey,
  databaseBinding,
  oauthBinding,
  ROLES,
  validateConfig,
  validateProjects,
} from '../server/config.js';
import { calendarId } from '../server/google.js';
import { connectMongo } from '../server/store.js';
import { empty } from '../shared/engine.js';

class MigrationError extends Error {}
function requireSafe(
  condition,
  message = 'Migration verification failed. Keep both services stopped.',
) {
  if (!condition) throw new MigrationError(message);
}
function settings(source, target) {
  const legacy = validateConfig(source),
    unified = validateConfig(target);
  validateProjects(source, true);
  const from = databaseBinding(source),
    to = databaseBinding(target);
  requireSafe(
    !legacy.demo &&
      !unified.demo &&
      from.mode === 'legacy' &&
      to.mode === 'unified' &&
      from.environment === to.environment &&
      source.MONGO_URI !== target.MONGO_URI &&
      !Buffer.from(source.TOKEN_KEY, 'base64').equals(Buffer.from(target.TOKEN_KEY, 'base64')) &&
      ROLES.every(
        (role) =>
          source['GOOGLE_' + role.toUpperCase() + '_PROJECT_NUMBER'] !==
          target.GOOGLE_UNIFIED_PROJECT_NUMBER,
      ),
    'Use separate databases, projects and encryption keys in the same environment.',
  );
  return { from, to };
}

async function snapshot(db, source, target, history) {
  const roles = new Map(),
    rows = [],
    known = new Map();
  function remember(id, role) {
    requireSafe(
      typeof id === 'string' && calendarId(id) === id,
      'Calendar identifier requires operator review.',
    );
    const key = calendarRegistryKey(id, source);
    const previous = known.get(key);
    requireSafe(!previous?.role || !role || previous.role === role, 'Conflicting calendar roles.');
    known.set(key, { id, role: role || previous?.role });
  }
  for (const id of history) remember(id);
  const counts = {
    workspaces: 0,
    profiles: 0,
    assignments: 0,
    approvals: 0,
    runs: 0,
    destinations: 0,
  };
  // Keep the legacy grant ciphertext, browser subscriptions and session data out of the copy.
  const projection = { 'state.connections.secret': 0, 'state.subscription': 0 };
  for await (const row of db
    .collection('workspaces')
    .find({ state: { $exists: true } }, { projection })) {
    const { _id, state: old } = row;
    requireSafe(
      typeof _id === 'string' &&
        /^google:[^\s:]+$/.test(_id) &&
        !Object.hasOwn(old, 'oauthBinding') &&
        old.connections.every(
          (c) => c.account && 'google:' + c.account === _id && ROLES.includes(c.role),
        ),
      'Unverified or mismatched legacy identity. Reconcile accounts before staging.',
    );
    const state = empty();
    for (const field of Object.keys(state)) {
      if (field === 'connections' || field === 'destinations') continue;
      requireSafe(Array.isArray(state[field]) ? Array.isArray(old[field]) : !!old[field]);
      state[field] = old[field];
    }
    state.oauthBinding = oauthBinding(target);
    state.migrationPending = true;
    const quarantine = { calendars: [], profiles: [], events: [] };
    for (const dest of old.destinations) {
      remember(dest.id, 'destination');
      quarantine.calendars.push({ id: dest.id });
    }
    for (const p of state.profiles) {
      remember(p.sourceId, 'source');
      if (p.destinationId) {
        remember(p.destinationId, 'destination');
        quarantine.profiles.push({ id: p.id, destinationId: p.destinationId });
        p.destinationId = '';
      }
    }
    for (const event of state.events) {
      if (
        event.destinationEventId ||
        ['waiting', 'remove', 'exported'].includes(event.exportStatus)
      ) {
        quarantine.events.push({
          id: event.id,
          destinationEventId: event.destinationEventId ?? null,
          exportStatus: event.exportStatus ?? null,
        });
        event.exportStatus =
          event.destinationEventId || event.exportStatus === 'exported' ? 'exported' : 'local';
        delete event.destinationEventId;
      }
    }
    // Preserve notification history without replaying old outbound deliveries.
    for (const n of state.notifications) n.externalProcessed = true;
    rows.push({ _id, state, quarantinedDestinations: quarantine });
    counts.workspaces++;
    counts.profiles += state.profiles.length;
    counts.assignments += state.events.filter((e) => e.kind === 'imported').length;
    counts.approvals += state.changes.length;
    counts.runs += state.runs.length;
    counts.destinations += quarantine.calendars.length;
  }
  requireSafe(rows.length, 'No legacy workspaces found.');
  for await (const record of db.collection('calendarRoles').find({})) {
    const match = known.get(record._id);
    requireSafe(
      match &&
        ['source', 'destination'].includes(record.role) &&
        (!match.role || match.role === record.role),
      'Missing historical calendar ID or conflicting calendar role. Review the private inventory.',
    );
    const key = calendarRegistryKey(match.id, target);
    roles.set(key, { _id: key, role: record.role });
  }
  for (const { id, role } of known.values())
    if (role) {
      const key = calendarRegistryKey(id, target);
      requireSafe(role === 'destination' || roles.has(key), 'Missing source registration.');
      roles.set(key, { _id: key, role });
    }
  return { rows, roles: [...roles.values()], counts };
}

async function compare(collection, documents, copy) {
  for (const doc of documents) {
    if (copy) await collection.updateOne({ _id: doc._id }, { $setOnInsert: doc }, { upsert: true });
    requireSafe(
      isDeepStrictEqual(await collection.findOne({ _id: doc._id }), doc),
      'Target differs from the frozen source. Stop for review.',
    );
  }
  requireSafe((await collection.countDocuments()) === documents.length);
}

export async function migrate(action, legacy, target, sourceEnv, targetEnv, history = []) {
  requireSafe(['plan', 'stage', 'activate', 'finish'].includes(action) && Array.isArray(history));
  const { from, to } = settings(sourceEnv, targetEnv);
  requireSafe(
    legacy.databaseName && target.databaseName && legacy.databaseName !== target.databaseName,
    'Use distinct database names.',
  );
  const sourceLock = legacy.collection('oauthInstallation'),
    targetLock = target.collection('oauthInstallation');
  const source = await sourceLock.findOne({ _id: 'oauth' }),
    current = await targetLock.findOne({ _id: 'oauth' });
  if (source)
    requireSafe(
      Object.entries(from).every(([k, v]) => source[k] === v),
      'Legacy installation mismatch.',
    );
  if (current)
    requireSafe(
      current.migration && Object.entries(to).every(([k, v]) => current[k] === v),
      'Target is already in use.',
    );
  const id = current?.migration.id ?? randomUUID();
  const keyCheck = calendarRegistryKey('migration:' + id, targetEnv);
  const pair = calendarRegistryKey(
    JSON.stringify([id, legacy.databaseName, target.databaseName]),
    targetEnv,
  );
  const frozen = {
    pair,
    phase: 'frozen',
    id,
    target: to.fingerprint,
    keyCheck: calendarRegistryKey('migration:' + id, sourceEnv),
  };
  if (source?.migration)
    requireSafe(
      isDeepStrictEqual(source.migration, frozen),
      'Source is reserved for another migration.',
    );
  if (current)
    requireSafe(
      current.migration.keyCheck === keyCheck &&
        current.migration.source === from.fingerprint &&
        current.migration.pair === pair,
      'Migration database pair changed.',
    );
  const phase = current?.migration.phase;
  const states = target.collection('workspaces');
  if (phase === 'enrolling' || phase === 'complete') {
    requireSafe(
      source?.migration && ['activate', 'finish'].includes(action),
      'Target already activated. Copying is blocked.',
    );
    if (action === 'finish' && phase === 'enrolling') {
      requireSafe(
        !(await states.findOne({ 'state.migrationPending': true }, { projection: { _id: 1 } })),
        'Outstanding identity verification.',
      );
      const result = await targetLock.updateOne(
        { _id: 'oauth', 'migration.id': id, 'migration.phase': 'enrolling' },
        { $set: { 'migration.phase': 'complete' } },
      );
      requireSafe(result.matchedCount);
      return { phase: 'complete' };
    }
    return { phase };
  }
  requireSafe(action !== 'finish' && (!current || phase === 'staging'));
  if (!current) {
    for (const name of ['workspaces', 'calendarRoles', 'sessions'])
      requireSafe(
        !(await target.collection(name).findOne({}, { projection: { _id: 1 } })),
        'Use an empty target.',
      );
  }
  if (action === 'plan') return (await snapshot(legacy, sourceEnv, targetEnv, history)).counts;
  if (action === 'stage') {
    requireSafe(
      !source?.activeLegacyWork,
      'Legacy work still in progress. Stop and drain all workers.',
    );
    if (!current) {
      await snapshot(legacy, sourceEnv, targetEnv, history);
      await targetLock.insertOne({
        _id: 'oauth',
        ...to,
        migration: { phase: 'staging', id, source: from.fingerprint, keyCheck, pair },
      });
    }
    if (!source) await sourceLock.insertOne({ _id: 'oauth', ...from, migration: frozen });
    else if (!source.migration) {
      const lock = await sourceLock.updateOne(
        {
          _id: 'oauth',
          ...from,
          migration: { $exists: false },
          $or: [{ activeLegacyWork: 0 }, { activeLegacyWork: { $exists: false } }],
        },
        { $set: { migration: frozen } },
      );
      requireSafe(lock.matchedCount);
    }
  } else requireSafe(source?.migration && phase === 'staging', 'Run stage before activation.');
  const data = await snapshot(legacy, sourceEnv, targetEnv, history);
  requireSafe(!(await target.collection('sessions').findOne({}, { projection: { _id: 1 } })));
  await compare(target.collection('calendarRoles'), data.roles, action === 'stage');
  await compare(states, data.rows, action === 'stage');
  if (action === 'activate') {
    const activated = await targetLock.updateOne(
      { _id: 'oauth', 'migration.id': id, 'migration.phase': 'staging' },
      { $set: { 'migration.phase': 'enrolling' } },
    );
    requireSafe(activated.matchedCount);
  }
  return { ...data.counts, phase: action === 'activate' ? 'enrolling' : 'staging' };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  let legacy, target;
  try {
    const [action, file, inventory] = process.argv.slice(2);
    requireSafe(
      file && ['plan', 'stage', 'activate', 'finish'].includes(action),
      'Specify plan, stage, activate or finish and a private target environment file.',
    );
    const env = parseEnv(await readFile(file, 'utf8'));
    const history = inventory ? JSON.parse(await readFile(inventory, 'utf8')) : [];
    settings(process.env, env);
    legacy = await connectMongo(process.env.MONGO_URI);
    target = await connectMongo(env.MONGO_URI);
    console.log(await migrate(action, legacy.db(), target.db(), process.env, env, history));
  } catch (error) {
    console.error(
      error instanceof MigrationError
        ? error.message
        : 'Migration stopped. Check private configuration, bindings and database access.',
    );
    process.exitCode = 1;
  } finally {
    await Promise.allSettled([legacy?.close(), target?.close()]);
  }
}
