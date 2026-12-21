import express from 'express';
import helmet from 'helmet';
import { rateLimit } from 'express-rate-limit';
import { randomBytes, createHash } from 'node:crypto';
import { z } from 'zod';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  seed,
  empty,
  scan,
  decide,
  demoRaw,
  id,
  conflictList,
  deleteProfile,
} from '../shared/engine.js';
import * as google from './google.js';
import { capabilities, deliver, validSubscription } from './notifications.js';
import { validateConfig, loginAllowed, oauthBinding, calendarRegistryKey } from './config.js';
import { connectMongo, createMongoStore, oauthLifetimeMs } from './store.js';
const { demo, port, origin, roles } = validateConfig();
// Task 004A authorises the destination account only. Keep existing exports dormant.
const destinationWritesEnabled = false;
const mongo = demo ? null : await connectMongo(process.env.MONGO_URI),
  db = mongo?.db(),
  store = db ? await createMongoStore(db) : null;
const binding = oauthBinding();
const unified = !!binding;
const mem = new Map(),
  sessionMem = new Map();
const sessions = store?.sessions,
  registry = store?.registry;
const requestState = (req) =>
  store ? store.getState(req.session.uid, req.session.sessionGeneration) : mem.get(req.session.uid);
const setState = async (uid, state) => (store ? store.setState(uid, state) : mem.set(uid, state));
const getSession = async (key) => (store ? store.getSession(key) : sessionMem.get(key));
const setSession = async (key, s) => (store ? store.setSession(key, s) : sessionMem.set(key, s));
const deleteSession = async (key) => (store ? store.deleteSession(key) : sessionMem.delete(key));
const hash = (s) =>
  createHash('sha256')
    .update(binding ? binding + ':' + s : s)
    .digest('hex');
const app = express();
app.disable('x-powered-by');
app.use(
  helmet({
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        styleSrc: ["'self'", "'unsafe-inline'"],
        scriptSrc: ["'self'"],
        imgSrc: ["'self'", 'data:'],
        connectSrc: ["'self'"],
      },
    },
  }),
);
app.use(
  rateLimit({ windowMs: 60000, limit: 180, standardHeaders: 'draft-7', legacyHeaders: false }),
);
app.use(express.json({ limit: '80kb' }));
app.use('/api', (req, res, next) => {
  res.set('Cache-Control', 'no-store');
  if (
    !['GET', 'HEAD', 'OPTIONS'].includes(req.method) &&
    (req.get('X-ShiftSync') !== '1' ||
      (req.get('Origin') &&
        ![
          origin,
          'http://127.0.0.1:' + port,
          'http://localhost:' + port,
          ...(process.env.NODE_ENV === 'production'
            ? []
            : ['http://localhost:5173', 'http://127.0.0.1:5173']),
        ].includes(req.get('Origin'))))
  )
    return res.status(403).json({ error: 'Request not allowed' });
  next();
});
app.use(async (req, res, next) => {
  const value = req.headers.cookie?.match(/(?:^|; )ss_session=([\w-]+)/)?.[1];
  let key = value && hash(value),
    s = key && (await getSession(key));
  if (s && s.expires <= new Date()) s = null;
  if (!s) {
    const token = randomBytes(32).toString('base64url');
    key = hash(token);
    s = { uid: demo ? 'demo-' + id() : null, expires: new Date(Date.now() + 86400000) };
    await setSession(key, s);
    res.cookie('ss_session', token, {
      httpOnly: true,
      sameSite: 'lax',
      secure: origin.startsWith('https:'),
      maxAge: 86400000,
      path: '/',
    });
    if (demo) await setState(s.uid, seed());
  }
  req.session = s;
  req.sessionKey = key;
  next();
});
function requireUser(req, res, next) {
  if (!req.session.uid) return res.status(401).json({ error: 'Sign in with Google first' });
  next();
}
let lock = Promise.resolve();
function exclusive(fn) {
  const run = lock.then(() => (store && !unified ? store.legacyWork(fn) : fn()));
  lock = run.catch(() => {});
  return run;
}
const mutate = (fn) => async (req, res) =>
  exclusive(async () => {
    if (!demo && !(await getSession(req.sessionKey))) return res.sendStatus(401);
    if (!demo && (await store.enrolling()))
      return res.status(409).json({ error: 'Workspace changes are paused for migration.' });
    const state = await requestState(req);
    if (!state) return res.status(404).json({ error: 'Workspace not found' });
    const result = await fn(state, req);
    await setState(req.session.uid, state);
    res.json(result ?? { ok: true });
  });
const safe = (s) => {
  const { subscription, email, ...rest } = s;
  delete rest.oauthBinding;
  return {
    ...rest,
    ...(unified && s.connections.some((c) => c.role === 'source' && c.disabled)
      ? { revocationPending: true }
      : {}),
    connections: s.connections
      .filter((c) => !c.disabled)
      .map(({ role, connectedAt }) => ({ role, connectedAt })),
  };
};
app.get('/api/me', (req, res) =>
  res.json({
    demo,
    authenticated: !!req.session.uid,
    unified: !demo && unified,
    googleConfigured: roles.login,
    connectionsConfigured: roles,
    notifications: demo ? { email: false, push: false } : capabilities,
  }),
);
app.get('/api/state', requireUser, async (req, res) => {
  const s = await requestState(req);
  if (!s) return res.status(401).json({ error: 'Workspace not found. Sign in again.' });
  res.json(safe(s));
});
app.use('/auth', (req, res, next) => {
  res.set('Cache-Control', 'no-store');
  res.set('Referrer-Policy', 'no-referrer');
  next();
});
app.get('/auth/:role', async (req, res) => {
  const role = req.params.role;
  if (demo) return res.redirect('/');
  if (
    !Object.hasOwn(roles, role) ||
    !google.roleScopes(role) ||
    (role !== 'login' && !req.session.uid)
  )
    return res.sendStatus(403);
  if (!roles[role]) return res.redirect('/?auth=not-configured');
  const enrolling = unified && (await store.enrolling());
  const grantRole = unified ? 'unified' : role;
  const client = google.oauth(grantRole, origin),
    pkce = await client.generateCodeVerifierAsync(),
    state = randomBytes(32).toString('base64url'),
    nonce = randomBytes(32).toString('base64url');
  req.session.oauth = {
    role: unified ? 'login' : role,
    reconnect: unified && role === 'source',
    enrolling,
    state,
    nonce,
    verifier: pkce.codeVerifier,
    expires: Date.now() + oauthLifetimeMs,
    uid: req.session.uid || null,
  };
  if (role === 'source' || (unified && req.session.uid))
    req.session.oauth.sourceRevision = await store.sourceRevision(req.session.uid);
  if (!(await store.beginOAuth(req.sessionKey, req.session.uid, req.session.oauth)))
    return res.sendStatus(403);
  const hint =
    role === 'source' && req.query.account === 'current' ? (await requestState(req))?.email : null;
  res.redirect(
    client.generateAuthUrl({
      access_type: !unified && role === 'login' ? 'online' : 'offline',
      prompt:
        role === 'login' && !enrolling && !(unified && req.query.consent === 'retry')
          ? 'select_account'
          : hint
            ? 'consent'
            : 'consent select_account',
      ...(hint ? { login_hint: hint } : {}),
      scope: google.roleScopes(grantRole),
      state,
      nonce,
      code_challenge: pkce.codeChallenge,
      code_challenge_method: 'S256',
      include_granted_scopes: false,
    }),
  );
});
app.get('/auth/:role/callback', async (req, res) => {
  if (demo) return res.sendStatus(403);
  const role = req.params.role;
  if ((unified && role !== 'login') || !roles[role] || !google.roleScopes(role))
    return res.sendStatus(403);
  // Atomically consume the server-side transaction to prevent a replay or account-linking race.
  const o = await store.consumeOAuth(req.sessionKey, role, req.query.state);
  const failure = (reason) =>
    res.redirect('/?auth=' + (role === 'destination' ? 'destination-' : '') + reason);
  if (!o || o.uid !== (req.session.uid || null)) return failure('invalid-state');
  if (req.query.error)
    return failure(req.query.error === 'access_denied' ? 'denied' : 'connection-failed');
  if (typeof req.query.code !== 'string' || !req.query.code) return failure('invalid-state');
  try {
    const grantRole = unified ? 'unified' : role;
    const client = google.oauth(grantRole, origin),
      { tokens } = await client.getToken({ code: req.query.code, codeVerifier: o.verifier });
    try {
      google.validateGrant(grantRole, tokens.scope);
    } catch {
      return failure(role === 'destination' ? 'permissions' : 'connection-failed');
    }
    const ticket = await client.verifyIdToken({
      idToken: tokens.id_token,
      audience: process.env['GOOGLE_' + grantRole.toUpperCase() + '_ID'],
    });
    const identity = ticket.getPayload(),
      sub = identity?.sub;
    if (typeof sub !== 'string' || !sub || identity.nonce !== o.nonce)
      throw Error('Identity validation failed');
    if (role === 'login') {
      if (!loginAllowed(identity)) return res.redirect('/?auth=not-invited');
      const uid = 'google:' + sub;
      const outcome = await exclusive(async () => {
        const existing = await store.getState(uid),
          workspace = existing || empty();
        if (!(await getSession(req.sessionKey))) throw Error('Invalid session');
        if (unified) {
          if (
            (!existing && (o.enrolling || (await store.enrolling()))) ||
            (o.uid &&
              (uid !== o.uid ||
                !existing ||
                o.sourceRevision !== (await store.sourceRevision(uid)))) ||
            (existing && existing.oauthBinding !== binding)
          )
            throw Error('Invalid workspace');
          workspace.oauthBinding = binding;
          const previous = workspace.connections.find((c) => c.role === 'source');
          const disabled = workspace.calendarReauthorisationRequired || previous?.disabled;
          // An ordinary login may restore local account access, never a disabled grant.
          if (disabled && !o.reconnect) {
            workspace.calendarReauthorisationRequired = true;
          } else {
            if (disabled && (!o.uid || !tokens.refresh_token)) throw Error('New consent required');
            workspace.connections = [
              google.unifiedConnection(uid, sub, tokens.refresh_token, previous),
            ];
            if (workspace.migrationPending) {
              if (!o.enrolling || !tokens.refresh_token || previous || !(await store.enrolling()))
                throw Error('Fresh authorisation required');
              if (workspace.profiles.length) {
                const calendars = await google.listCalendars(
                  google.clientFor(workspace, 'source', uid, origin),
                );
                const ids = new Set(calendars.map((c) => c.id));
                for (const profile of workspace.profiles) {
                  const role = await registry.findOne({
                    _id: calendarRegistryKey(profile.sourceId),
                  });
                  if (!ids.has(profile.sourceId) || role?.role !== 'source')
                    throw Error('Source verification failed');
                }
              }
              delete workspace.migrationPending;
            }
            delete workspace.calendarReauthorisationRequired;
          }
        }
        workspace.email = identity.email;
        const sessionGeneration = await store.saveOAuth(uid, workspace, o, !existing);
        await deleteSession(req.sessionKey);
        const token = randomBytes(32).toString('base64url');
        await setSession(hash(token), {
          uid,
          sessionGeneration,
          expires: new Date(Date.now() + 86400000),
        });
        res.cookie('ss_session', token, {
          httpOnly: true,
          sameSite: 'lax',
          secure: origin.startsWith('https:'),
          maxAge: 86400000,
          path: '/',
        });
        if (unified && workspace.calendarReauthorisationRequired) return 'reauthorisation-required';
        if (unified && o.uid) return 'source-connected';
        return existing ? 'login-connected' : 'signup-connected';
      });
      return res.redirect('/?auth=' + outcome);
    }
    if (!tokens.refresh_token || !req.session.uid) throw Error('Refresh grant missing');
    await exclusive(async () => {
      if (!(await getSession(req.sessionKey))) throw Error('Invalid session');
      const s = await requestState(req);
      if (!s) throw Error('Workspace unavailable');
      if (role === 'source' && o.sourceRevision !== (await store.sourceRevision(req.session.uid)))
        throw Error('Calendar connection changed');
      const previous = s.connections.find((c) => c.role === role);
      if (role === 'destination' && s.destinations.length && previous?.account !== sub)
        throw Error('Reconnect the existing destination Google account');
      s.connections = s.connections.filter((c) => c.role !== role);
      s.connections.push({
        role,
        account: sub,
        secret: google.sealGrant(req.session.uid, role, sub, tokens.refresh_token),
        connectedAt: new Date().toISOString(),
      });
      if (role === 'busy') {
        s.busyUpdated = 0;
        s.events = s.events.filter((e) => e.kind !== 'busy');
        try {
          await refreshBusy(s, req.session.uid);
        } catch {}
      }
      await store.saveOAuth(req.session.uid, s, o, false);
    });
    return res.redirect('/?auth=' + role + '-connected');
  } catch {
    return failure('connection-failed');
  }
});
app.post('/api/logout', async (req, res) => {
  await deleteSession(req.sessionKey);
  res.clearCookie('ss_session', { path: '/' });
  res.json({ ok: true });
});
const profiles = z.object({
  name: z.string().trim().min(1).max(80),
  source: z.string().trim().min(1).max(512),
  identifiers: z.array(z.string().trim().min(1).max(60)).min(1).max(10),
  color: z.enum(['violet', 'teal', 'amber', 'blue', 'pink']),
  range: z.number().int().min(14).max(90),
  conflictPolicy: z.enum(['notify', 'hold']),
  destinationId: z.literal('').default(''),
  copyDetails: z.boolean().default(false),
  searchDescription: z.boolean().default(false),
});
app.delete('/api/connections/source/local', requireUser, async (req, res) =>
  exclusive(async () => {
    if (demo)
      return res.status(400).json({ error: 'Calendar access is unavailable in demo mode.' });
    if (!(await getSession(req.sessionKey))) return res.sendStatus(401);
    if (!(await store.disconnectSource(req.session.uid, req.session.sessionGeneration)))
      return res.status(409).json({ error: 'This workspace is already disconnected.' });
    await sessions.deleteMany({ uid: req.session.uid });
    res.clearCookie('ss_session', { path: '/' });
    res.json({ disconnected: true, revoked: false });
  }),
);
app.delete('/api/connections/source', requireUser, async (req, res) =>
  exclusive(async () => {
    if (demo) throw Error('Calendar access is unavailable in demo mode.');
    const uid = req.session.uid;
    if (!(await getSession(req.sessionKey))) return res.sendStatus(401);
    const s = await requestState(req);
    const source = s?.connections.find((c) => c.role === 'source');
    if (!source) throw Error('No calendar connection to revoke.');
    if (!unified) {
      await google.revokeSource(s, uid, store);
      await store.invalidateSource(uid, s);
      await sessions.deleteMany({ uid });
      res.clearCookie('ss_session', { path: '/' });
      return res.json({ ok: true });
    }
    // Fail closed before calling Google. Retain the encrypted grant only for
    // revocation retry or deletion. The response requires no subsequent session.
    source.disabled = true;
    s.calendarReauthorisationRequired = true;
    await store.invalidateSource(uid, s);
    await sessions.deleteMany({ uid });
    res.clearCookie('ss_session', { path: '/' });
    let confirmed = false;
    try {
      await google.revokeSource(s, uid, store);
      confirmed = true;
      delete s.calendarReauthorisationRequired;
    } catch {
      // Google may have processed a request even when its response was lost.
    }
    // Also reject transactions initiated while the provider request was pending.
    await store.invalidateSource(uid, s);
    if (!confirmed)
      return res.status(502).json({
        ok: false,
        code: 'revocation_incomplete',
        revocationConfirmed: false,
        signedOut: true,
        syncDisabled: true,
        error:
          'Sync is off and you are signed out. Google access removal could not be confirmed. Check your Google Account permissions.',
      });
    return res.json({ ok: true, revocationConfirmed: true, signedOut: true, syncDisabled: true });
  }),
);
app.get('/api/calendars', requireUser, async (req, res) => {
  if (demo) return res.json([]);
  const s = await requestState(req);
  res.json(await google.listCalendars(google.clientFor(s, 'source', req.session.uid, origin)));
});
async function registerRole(calendar, role) {
  if (!db) return;
  const key = calendarRegistryKey(calendar);
  try {
    await registry.insertOne({ _id: key, role });
  } catch (e) {
    if (e.code !== 11000) throw e;
    const existing = await registry.findOne({ _id: key });
    if (existing.role !== role) throw Error('Calendar already registered with a conflicting role');
  }
}
app.post('/api/connections/destination/check', requireUser, async (req, res) => {
  if (demo || !roles.destination)
    return res.status(400).json({ error: 'Destination access is unavailable.' });
  const state = await requestState(req);
  if (!state) return res.sendStatus(404);
  res.json({ status: await google.checkDestination(state, req.session.uid, origin) });
});
app.post(
  '/api/destinations',
  requireUser,
  mutate(async (s, req) => {
    if (demo || !destinationWritesEnabled) throw Error('Calendar creation is not available yet.');
    const destination = await google.createDestination(
      google.clientFor(s, 'destination', req.session.uid, origin),
    );
    await registerRole(destination.id, 'destination');
    s.destinations.push({ id: destination.id, name: destination.summary, appCreated: true });
    return { id: destination.id };
  }),
);
async function refreshBusy(s, uid) {
  if (demo || !s.connections.some((c) => c.role === 'busy')) return;
  if (Date.now() - (s.busyUpdated || 0) < 3600000) return;
  const blocks = await google.readBusy(google.clientFor(s, 'busy', uid, origin));
  s.events = s.events.filter((e) => e.kind !== 'busy').concat(blocks);
  s.busyUpdated = Date.now();
}
async function sync(s, p, uid, simulate = false, unavailable = new Set()) {
  if (!demo)
    try {
      await refreshBusy(s, uid);
    } catch {}
  if (!demo && unified) {
    const registered = await registry.findOne({ _id: calendarRegistryKey(p.sourceId) });
    if (registered?.role !== 'source') throw Error('Calendar role could not be verified.');
  }
  const raw = demo
    ? demoRaw(p, simulate || p.sourceId === 'demo-work' ? 1 : 0)
    : await google.readSource(
        google.clientFor(s, 'source', uid, origin),
        p,
        s.events.filter((e) => e.profileId === p.id),
        unavailable,
      );
  const run = scan(s, p, raw, { demo });
  if (unavailable.size) {
    run.status = 'partial';
    run.warning =
      'Some assignments could not be checked and were kept unchanged. Try syncing again later.';
  }
  return run;
}
async function flushExports(s, uid) {
  if (demo || !destinationWritesEnabled) return;
  for (const e of s.events.filter((e) => ['waiting', 'remove'].includes(e.exportStatus))) {
    const p = s.profiles.find((p) => p.id === e.profileId);
    if (!p?.destinationId) continue;
    if (
      !e.removed &&
      p.conflictPolicy === 'hold' &&
      conflictList(s.events.filter((e) => !e.removed)).some(
        (c) => c.a.id === e.id || c.b.id === e.id,
      )
    )
      continue;
    try {
      const role = await registry.findOne({ _id: calendarRegistryKey(p.destinationId) });
      if (role?.role !== 'destination') throw Error('Destination registry check failed');
      await google.exportEvent(
        google.clientFor(s, 'destination', uid, origin),
        s,
        e,
        p.destinationId,
        [],
      );
      e.exportStatus = 'exported';
    } catch {
      e.exportStatus = e.removed ? 'remove' : 'waiting';
    }
  }
}
app.post(
  '/api/profiles',
  requireUser,
  mutate(async (s, req) => {
    const input = profiles.parse(req.body),
      sourceId = demo ? 'demo-' + id() : google.calendarId(input.source);
    if (s.destinations.some((d) => d.id === sourceId))
      throw Error('A destination cannot be a source');
    if (input.destinationId) google.assertWrite(s, input.destinationId, [sourceId]);
    if (!demo) {
      const c = google.clientFor(s, 'source', req.session.uid, origin);
      if (unified) {
        const calendars = await google.listCalendars(c);
        if (!calendars.some((x) => x.id === sourceId))
          throw Error('Choose an accessible calendar.');
      } else await google.readSource(c, { sourceId, range: input.range });
      await registerRole(sourceId, 'source');
    }
    const { source, ...fields } = input,
      p = { ...fields, id: id(), sourceId, enabled: true };
    s.profiles.push(p);
    s.identifiers = [...new Set([...input.identifiers, ...s.identifiers])].slice(0, 30);
    await sync(s, p, req.session.uid);
    await setState(req.session.uid, s);
    await flushExports(s, req.session.uid);
    if (!demo) await deliver(s, origin);
    return { id: p.id };
  }),
);
app.post(
  '/api/profiles/:id/sync',
  requireUser,
  mutate(async (s, req) => {
    const p = s.profiles.find((p) => p.id === req.params.id);
    if (!p) throw Error('Profile not found');
    const run = await sync(s, p, req.session.uid, Boolean(req.body.simulate));
    await setState(req.session.uid, s);
    await flushExports(s, req.session.uid);
    if (!demo) await deliver(s, origin);
    return run;
  }),
);
// Use the same exclusive workspace queue as manual and scheduled sync. A queued
// sync must resolve its profile again after deletion. No provider calls here.
app.delete(
  '/api/profiles/:id',
  requireUser,
  mutate((s, req) => {
    const profileId = z.string().min(1).max(128).parse(req.params.id);
    const confirmation = z
      .object({
        count: z.number().int().nonnegative(),
        shared: z.number().int().nonnegative(),
        exported: z.boolean(),
      })
      .strict()
      .parse(req.body);
    deleteProfile(s, profileId, confirmation);
    return { workspace: safe(s) };
  }),
);
app.patch(
  '/api/profiles/:id',
  requireUser,
  mutate((s, req) => {
    const p = s.profiles.find((p) => p.id === req.params.id);
    if (!p) throw Error('Profile not found');
    const fields = z
      .object({
        enabled: z.boolean().optional(),
        name: z.string().trim().min(1).max(80).optional(),
        identifiers: z.array(z.string().trim().min(1).max(60)).min(1).max(10).optional(),
        conflictPolicy: z.enum(['notify', 'hold']).optional(),
      })
      .strict()
      .parse(req.body);
    Object.assign(p, fields);
    if (fields.identifiers)
      s.identifiers = [...new Set([...fields.identifiers, ...s.identifiers])].slice(0, 30);
  }),
);
app.post(
  '/api/changes/:id',
  requireUser,
  mutate(async (s, req) => {
    const approve = z.boolean().parse(req.body.approve),
      c = s.changes.find((c) => c.id === req.params.id && c.status === 'pending');
    if (!c) throw Error('No pending change');
    if (!demo) {
      const p = s.profiles.find((p) => p.id === c.profileId),
        unavailable = new Set();
      await sync(s, p, req.session.uid, false, unavailable);
      if (approve && unavailable.has(c.eventId)) {
        await setState(req.session.uid, s);
        throw Error(
          'This assignment could not be verified. It remains unchanged and pending review. Try again later.',
        );
      }
      if (c.status !== 'pending') {
        await setState(req.session.uid, s);
        throw Error('Source changed again; refresh the inbox');
      }
    }
    decide(s, c.id, approve);
    await setState(req.session.uid, s);
    await flushExports(s, req.session.uid);
    if (!demo) await deliver(s, origin);
  }),
);
app.post(
  '/api/events',
  requireUser,
  mutate((s, req) => {
    const e = z
      .object({
        title: z.string().trim().min(1).max(100),
        start: z.string().datetime({ offset: true }),
        end: z.string().datetime({ offset: true }),
      })
      .parse(req.body);
    if (Date.parse(e.end) <= Date.parse(e.start)) throw Error('End must be after start');
    s.events.push({
      ...e,
      id: id(),
      kind: 'manual',
      profileId: 'manual',
      notes: '',
      label: '',
      exportStatus: 'local',
    });
  }),
);
app.patch(
  '/api/events/:id',
  requireUser,
  mutate((s, req) => {
    const e = s.events.find((e) => e.id === req.params.id && !e.removed);
    if (!e) throw Error('Event not found');
    Object.assign(
      e,
      z
        .object({ notes: z.string().max(2000), label: z.string().max(40) })
        .strict()
        .parse(req.body),
    );
  }),
);
app.delete(
  '/api/events/:id',
  requireUser,
  mutate((s, req) => {
    const e = s.events.find((e) => e.id === req.params.id && e.kind === 'manual');
    if (!e) throw Error('Only manual events can be deleted');
    s.events = s.events.filter((x) => x.id !== e.id);
  }),
);
app.patch(
  '/api/preferences',
  requireUser,
  mutate((s, req) => {
    Object.assign(
      s.preferences,
      z
        .object({
          theme: z.enum(['dark', 'light']).optional(),
          large: z.boolean().optional(),
          contrast: z.boolean().optional(),
          reduced: z.boolean().optional(),
          email: z.boolean().optional(),
          push: z.boolean().optional(),
        })
        .strict()
        .parse(req.body),
    );
  }),
);
app.post(
  '/api/push-subscription',
  requireUser,
  mutate((s, req) => {
    if (demo || !capabilities.push) throw Error('Push delivery is not configured');
    const sub = z
      .object({
        endpoint: z.string().url().max(2048),
        keys: z.object({ p256dh: z.string().min(20).max(200), auth: z.string().min(10).max(100) }),
      })
      .parse(req.body);
    if (!validSubscription(sub)) throw Error('Unsupported browser push provider');
    s.subscription = sub;
    s.preferences.push = true;
  }),
);
app.post(
  '/api/notifications/read',
  requireUser,
  mutate((s) => {
    s.notifications.forEach((n) => (n.read = true));
  }),
);
app.delete(
  '/api/identifiers/:name',
  requireUser,
  mutate((s, req) => {
    s.identifiers = s.identifiers.filter((x) => x !== req.params.name);
  }),
);
app.get('/api/export', requireUser, async (req, res) => {
  const s = await requestState(req);
  res.attachment('shiftsync-data.json').json({ ...safe(s), email: s.email || undefined });
});
app.delete('/api/account', requireUser, async (req, res) =>
  exclusive(async () => {
    const uid = req.session.uid;
    if (!demo && !(await getSession(req.sessionKey))) return res.sendStatus(401);
    let revocationIncomplete = false;
    if (db) {
      const s = await requestState(req);
      if (unified && s?.calendarReauthorisationRequired && !s.connections.length)
        revocationIncomplete = true;
      for (const c of s?.connections || []) {
        try {
          await google.revokeGrant(c, uid, store);
        } catch {
          revocationIncomplete = true;
        }
      }
      await store.eraseWorkspace(uid, req.session.sessionGeneration);
      await sessions.deleteMany({ uid });
    } else {
      mem.delete(uid);
      for (const [k, v] of sessionMem) if (v.uid === uid) sessionMem.delete(k);
    }
    res.clearCookie('ss_session', { path: '/' });
    res.json({ ok: true, revocationIncomplete });
  }),
);
app.use(express.static(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../dist')));
app.get('/', (req, res) => res.status(503).send('Run npm run build or npm run dev.'));
app.use((err, req, res, next) => {
  if (res.headersSent) return next(err);
  if (err.code === 'STALE_SESSION') return res.status(401).json({ error: 'Sign in again.' });
  const message =
    err instanceof z.ZodError
      ? 'Please check the provided values.'
      : err.response
        ? 'Google request failed. Check permissions and reconnect.'
        : err.name?.startsWith('Mongo')
          ? 'Database request failed. Try again later.'
          : err.message || 'Request failed';
  res.status(400).json({ error: message.slice(0, 220) });
});
if (!demo)
  setInterval(
    () =>
      exclusive(async () => {
        for await (const w of store.scheduledWorkspaces()) {
          const s = w.state;
          try {
            await refreshBusy(s, w._id);
          } catch {}
          if (s.connections.some((c) => c.role === 'source' && !c.disabled))
            for (const p of s.profiles.filter((p) => p.enabled)) {
              if (Date.now() - Date.parse(p.lastSync || 0) < 3600000) continue;
              try {
                await sync(s, p, w._id);
              } catch {
                s.runs.unshift({
                  id: id(),
                  profileId: p.id,
                  at: new Date().toISOString(),
                  status: 'error',
                  added: 0,
                  changes: 0,
                  scanned: 0,
                });
                s.runs = s.runs
                  .filter((r) => Date.parse(r.at) > Date.now() - 30 * 86400000)
                  .slice(0, 200);
              }
            }
          await setState(w._id, s);
          await flushExports(s, w._id);
          if (!demo) await deliver(s, origin);
          await setState(w._id, s);
        }
      }).catch(() => {}),
    60000,
  ).unref();
const server = app.listen(port, '127.0.0.1', () =>
  console.log('ShiftSync ' + (demo ? 'demo' : 'live · MongoDB connected') + ' on port ' + port),
);
for (const signal of ['SIGINT', 'SIGTERM'])
  process.once(signal, () =>
    server.close(async () => {
      await mongo?.close().catch(() => {});
      process.exit(0);
    }),
  );
