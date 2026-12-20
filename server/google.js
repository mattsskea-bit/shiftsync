import { OAuth2Client } from 'google-auth-library';
import { ROLES, oauthBinding, unifiedMode, validateProjects } from './config.js';
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
const scopes = {
  login: ['openid', 'email', 'profile'],
  source: [
    'openid',
    'https://www.googleapis.com/auth/calendar.events.readonly',
    'https://www.googleapis.com/auth/calendar.calendarlist.readonly',
  ],
  busy: ['openid', 'https://www.googleapis.com/auth/calendar.freebusy'],
  destination: ['openid', 'https://www.googleapis.com/auth/calendar.app.created'],
};
scopes.unified = [...scopes.source, 'email'];
export const roleScopes = (role) => (Object.hasOwn(scopes, role) ? scopes[role] : undefined);
const canonicalScope = (s) =>
  ({
    'https://www.googleapis.com/auth/userinfo.email': 'email',
    'https://www.googleapis.com/auth/userinfo.profile': 'profile',
  })[s] || s;
// Scope claims from Google must be a strict subset and contain every requested Calendar permission.
export function validateGrant(role, scope) {
  if (!roleScopes(role) || typeof scope !== 'string')
    throw Error('Google did not confirm the requested permissions');
  const allowed = new Set(roleScopes(role)),
    received = new Set(scope.trim().split(/\s+/).filter(Boolean).map(canonicalScope));
  if (!received.size || [...received].some((s) => !allowed.has(s)))
    throw Error('Unexpected Google permissions. Revoke the grant and reconnect.');
  for (const required of allowed) {
    if (required.startsWith('https://www.googleapis.com/auth/calendar') && !received.has(required))
      throw Error('Required calendar permission was not granted');
  }
  if (!received.has('openid')) throw Error('Google identity permission not granted');
  if (role === 'unified' && !received.has('email'))
    throw Error('Verified email permission required');
  return true;
}
const calendarBase = 'https://www.googleapis.com/calendar/v3';
const sourceClients = new WeakSet();
export function oauth(role, origin) {
  if (unifiedMode() !== (role === 'unified') || !roleScopes(role))
    throw Error('Invalid connection role');
  const p = 'GOOGLE_' + role.toUpperCase();
  if (!process.env[p + '_ID'] || !process.env[p + '_SECRET'])
    throw Error('OAuth role is not configured');
  const client = new OAuth2Client(
    process.env[p + '_ID'],
    process.env[p + '_SECRET'],
    origin + '/auth/' + (role === 'unified' ? 'login' : role) + '/callback',
  );
  if (role === 'source' || role === 'unified') {
    sourceClients.add(client);
    const send = client.request.bind(client);
    client.request = async ({ method, url, params }) => {
      const path = url.startsWith(calendarBase) ? url.slice(calendarBase.length) : '';
      if (
        method !== 'GET' ||
        new URL(url, calendarBase).href !== url ||
        /%2f|%5c/i.test(path) ||
        (params &&
          Object.keys(params).some(
            (k) =>
              ![
                'pageToken',
                'maxResults',
                'timeMin',
                'timeMax',
                'singleEvents',
                'showDeleted',
              ].includes(k),
          )) ||
        !(
          path === '/users/me/calendarList' ||
          /^\/calendars\/[^/?#]+\/events(?:\/[^/?#]+)?$/.test(path)
        )
      )
        throw Error('Source access is read-only');
      if (role === 'unified') return unifiedRead(client, url, params);
      return send({ method, url, params, retry: false, timeout: 15000 });
    };
  }
  return client;
}
// Validate each refreshed grant before any Calendar request. Avoid implicit library
// retries with a new, unchecked access token or forwarding credentials on redirects.
async function unifiedRead(client, url, params) {
  const { credentials } = await client.refreshAccessToken();
  if (!credentials.access_token) throw Error('Calendar access unavailable');
  const scope =
    credentials.scope ?? (await client.getTokenInfo(credentials.access_token)).scopes.join(' ');
  validateGrant('unified', scope);
  const target = new URL(url);
  for (const [k, v] of Object.entries(params || {}))
    if (v !== undefined) target.searchParams.set(k, v);
  const response = await fetch(target, {
    headers: { Authorization: 'Bearer ' + credentials.access_token },
    redirect: 'error',
    signal: AbortSignal.timeout(15000),
  });
  if (!response.ok)
    throw Object.assign(Error('Calendar read failed'), { response: { status: response.status } });
  return { data: await response.json() };
}
function key() {
  const k = Buffer.from(process.env.TOKEN_KEY || '', 'base64');
  if (k.length !== 32) throw Error('TOKEN_KEY must contain 32 random bytes');
  return k;
}
export function seal(value, context) {
  const iv = randomBytes(12),
    c = createCipheriv('aes-256-gcm', key(), iv);
  c.setAAD(Buffer.from(context));
  const result = Buffer.concat([c.update(JSON.stringify(value)), c.final()]);
  return [iv, c.getAuthTag(), result].map((x) => x.toString('base64')).join('.');
}
export function unseal(value, context) {
  const [iv, tag, data] = value.split('.').map((x) => Buffer.from(x, 'base64'));
  const d = createDecipheriv('aes-256-gcm', key(), iv);
  d.setAAD(Buffer.from(context));
  d.setAuthTag(tag);
  return JSON.parse(Buffer.concat([d.update(data), d.final()]).toString());
}
export function calendarId(input) {
  const x = input.trim();
  if (x.length > 512) throw Error('Calendar ID too long');
  if (!x.includes('://')) {
    if (!/^[a-zA-Z0-9._%+@-]+$/.test(x) || x.toLowerCase() === 'primary')
      throw Error('Enter a specific calendar ID, not primary');
    return x.toLowerCase();
  }
  const u = new URL(x);
  if (
    u.protocol !== 'https:' ||
    u.hostname !== 'calendar.google.com' ||
    u.username ||
    u.password ||
    u.port
  )
    throw Error('Use a Google Calendar URL or calendar ID. External feeds are not enabled.');
  const src = u.searchParams.get('src'),
    cid = u.searchParams.get('cid');
  if (src) return calendarId(src);
  if (cid) {
    let decoded;
    try {
      decoded = Buffer.from(cid, 'base64url').toString('utf8');
    } catch {}
    return calendarId(decoded?.includes('@') ? decoded : cid);
  }
  throw Error(
    'This link does not identify a calendar. Select it from your Google calendars or copy its ID in Settings.',
  );
}
export function assertWrite(state, destinationId, allSourceIds = []) {
  if (!state.destinations.some((d) => d.id === destinationId && d.appCreated === true))
    throw Error('Destination is not explicitly app-created');
  if (
    state.profiles.some((p) => p.sourceId.toLowerCase() === destinationId.toLowerCase()) ||
    allSourceIds.some((x) => x.toLowerCase() === destinationId.toLowerCase())
  )
    throw Error('Protected source calendar: writes are forbidden');
}
function unifiedContext(uid, account) {
  if (!unifiedMode() || typeof account !== 'string' || !account || uid !== 'google:' + account)
    throw Error('Google identity mismatch');
  return JSON.stringify([
    'unified-v1',
    'https://accounts.google.com',
    oauthBinding(),
    uid,
    account,
    'source',
  ]);
}
function openUnified(c, uid, revoking = false) {
  try {
    if (c.version !== 1 || c.role !== 'source' || (c.disabled && !revoking)) throw Error();
    const grant = unseal(c.secret, unifiedContext(uid, c.account));
    if (!grant.refresh_token) throw Error();
    return grant;
  } catch {
    throw Error('Reconnect Google Calendar to verify this connection.');
  }
}
export function unifiedConnection(uid, account, token, previous) {
  const context = unifiedContext(uid, account);
  if (previous?.disabled && (!token || openUnified(previous, uid, true).refresh_token === token))
    throw Error('New consent required');
  if (!token) {
    if (!previous) throw Error('Refresh grant missing');
    openUnified(previous, uid);
    return previous;
  }
  return {
    role: 'source',
    version: 1,
    account,
    connectedAt: new Date().toISOString(),
    secret: seal({ refresh_token: token }, context),
  };
}
export function clientFor(state, role, userId, origin) {
  const c = state.connections.find((x) => x.role === role);
  if (!c)
    throw Error(
      role === 'source'
        ? 'Reconnect Google Calendar to read assignments.'
        : 'Connect your ' + role + ' Google account first',
    );
  if (unifiedMode()) {
    if (role !== 'source') throw Error('Source access is read-only');
    const grant = openUnified(c, userId);
    const client = oauth('unified', origin);
    client.setCredentials({ refresh_token: grant.refresh_token });
    const reader = Object.freeze({ request: client.request });
    sourceClients.add(reader);
    return reader;
  }
  const client = oauth(role, origin),
    grant = unseal(c.secret, userId + ':' + role);
  if (
    grant.clientId &&
    (grant.clientId !== process.env['GOOGLE_' + role.toUpperCase() + '_ID'] ||
      grant.account !== c.account)
  )
    throw Error('Reconnect Google Calendar to verify this connection.');
  client.setCredentials({ refresh_token: grant.refresh_token });
  return client;
}
export function sealGrant(uid, role, account, refreshToken) {
  const clientId = process.env['GOOGLE_' + role.toUpperCase() + '_ID'];
  return seal({ refresh_token: refreshToken, clientId, account }, uid + ':' + role);
}
// Check the saved permission through OAuth only. Never probe a calendar with a write.
export async function checkDestination(state, uid, origin) {
  const connection = state.connections.find((c) => c.role === 'destination');
  if (!connection) return 'reconnect';
  let client;
  try {
    const grant = unseal(connection.secret, uid + ':destination');
    if (!grant.clientId || !grant.account || !grant.refresh_token) return 'reconnect';
    client = clientFor(state, 'destination', uid, origin);
  } catch {
    return 'reconnect';
  }
  let scope;
  try {
    const { credentials } = await client.refreshAccessToken();
    if (!credentials.access_token) return 'reconnect';
    scope = credentials.scope;
    if (!scope) {
      const info = await client.getTokenInfo(credentials.access_token);
      scope = info.scopes.join(' ');
    }
  } catch (err) {
    return err.response?.data?.error === 'invalid_grant' || err.response?.status === 401
      ? 'reconnect'
      : 'unavailable';
  }
  try {
    validateGrant('destination', scope);
    return 'verified';
  } catch {
    return 'permissions';
  }
}
export async function revokeGrant(connection, uid, store) {
  const { role, account, secret } = connection;
  try {
    validateProjects(process.env, true);
  } catch {
    throw Error(
      'Calendar access was not revoked. Ask the administrator to verify Google project isolation.',
    );
  }
  if (process.env.DEMO_MODE !== 'false' || !ROLES.includes(role) || role === 'login' || !account)
    throw Error('Could not verify the calendar connection.');
  const clientId = process.env['GOOGLE_' + role.toUpperCase() + '_ID'];
  let grant;
  try {
    grant = unifiedMode() ? openUnified(connection, uid, true) : unseal(secret, uid + ':' + role);
  } catch {
    throw Error('Could not revoke calendar access.');
  }
  if (
    !unifiedMode() &&
    (!clientId || grant.clientId !== clientId || grant.account !== account || !grant.refresh_token)
  )
    throw Error('Reconnect Google Calendar before revoking this older connection.');
  if (await store.sharesGrant(uid, role, account))
    throw Error(
      'Access was not revoked because this Google connection is shared across workspaces.',
    );
  try {
    const response = await fetch('https://oauth2.googleapis.com/revoke', {
      method: 'POST',
      body: new URLSearchParams({ token: grant.refresh_token }),
      redirect: 'error',
      signal: AbortSignal.timeout(10000),
    });
    if (response.status !== 200) throw Error();
  } catch {
    throw Error('Could not revoke calendar access. Please try again.');
  }
}
export async function revokeSource(state, uid, store) {
  const source = state.connections.find((c) => c.role === 'source');
  if (!source) throw Error('No calendar connection to revoke.');
  await revokeGrant(source, uid, store);
  state.connections = state.connections.filter((c) => c.role !== 'source');
}
async function request(client, method, path, params, data, { individualEvent = false } = {}) {
  if (sourceClients.has(client) && method !== 'GET') throw Error('Source access is read-only');
  try {
    return (
      await client.request({
        method,
        url: calendarBase + path,
        params,
        data,
        retry: false,
        timeout: 15000,
      })
    ).data;
  } catch (err) {
    const status = err.response?.status;
    // Only an individual event lookup can be skipped. Collection failures abort the scan.
    if (
      individualEvent &&
      [404, 410].includes(status) &&
      err.response?.data?.error !== 'invalid_grant'
    )
      return null;
    if (!sourceClients.has(client)) throw err;
    if (status === 401 || err.response?.data?.error === 'invalid_grant')
      throw Error('Calendar access expired. Reconnect to continue.');
    if ([403, 404, 410].includes(status))
      throw Error('Calendar unavailable. Check sharing permissions or choose another calendar.');
    throw Error('Could not read the source calendar. Try again later.');
  }
}
export const listCalendars = async (client) => {
  let pageToken,
    items = [];
  do {
    const page = await request(client, 'GET', '/users/me/calendarList', {
      pageToken,
      maxResults: 250,
    });
    items.push(
      ...(page.items || [])
        .filter((x) => ['owner', 'writer', 'reader'].includes(x.accessRole))
        .map((x) => ({ id: x.id, name: x.summaryOverride || x.summary, role: x.accessRole })),
    );
    pageToken = page.nextPageToken;
  } while (pageToken);
  return items;
};
export const readEvent = (client, sourceId, eventId) =>
  request(
    client,
    'GET',
    '/calendars/' + encodeURIComponent(sourceId) + '/events/' + encodeURIComponent(eventId),
    undefined,
    undefined,
    { individualEvent: true },
  );
function toRaw(e) {
  return {
    sourceEventId: e.id,
    title: e.summary || '',
    details: (e.description || '').slice(0, 2000),
    start: e.start?.dateTime || e.start?.date,
    end: e.end?.dateTime || e.end?.date,
    allDay: !!e.start?.date,
    timeZone: e.start?.timeZone || '',
    cancelled: e.status === 'cancelled',
  };
}
export async function readSource(client, profile, known = [], unavailable = new Set()) {
  const path = '/calendars/' + encodeURIComponent(profile.sourceId) + '/events';
  let pageToken,
    raw = [];
  const until = new Date(Date.now() + profile.range * 86400000).toISOString();
  do {
    const page = await request(client, 'GET', path, {
      timeMin: new Date().toISOString(),
      timeMax: until,
      singleEvents: true,
      showDeleted: true,
      maxResults: 2500,
      pageToken,
    });
    raw.push(...(page.items || []).map(toRaw));
    pageToken = page.nextPageToken;
    if (raw.length > 15000) throw Error('Source too large for this MVP');
  } while (pageToken);
  // Missing events are not automatically deletions. Re-check specific previously copied future events.
  for (const e of known.filter(
    (e) =>
      !e.removed &&
      Date.parse(e.start) > Date.now() &&
      !raw.some((r) => r.sourceEventId === e.sourceEventId),
  )) {
    const event = await readEvent(client, profile.sourceId, e.sourceEventId);
    if (event === null) {
      unavailable.add(e.id);
      continue;
    }
    raw.push(toRaw(event));
  }
  return raw.filter(
    (e) => e.cancelled || (e.start && e.end && Date.parse(e.start) < Date.parse(e.end)),
  );
}
export async function createDestination(client) {
  return request(client, 'POST', '/calendars', {}, { summary: 'ShiftSync · My Work Schedule' });
}
export async function exportEvent(client, state, e, dest, sourceIds) {
  assertWrite(state, dest, sourceIds);
  const base = '/calendars/' + encodeURIComponent(dest) + '/events';
  if (sourceClients.has(client)) throw Error('Source access is read-only');
  const eventId = 'ss' + e.id.replace(/-/g, '').toLowerCase(); // UUID hex fits Calendar's base32hex alphabet.
  if (e.removed) {
    try {
      const existing = await request(client, 'GET', base + '/' + eventId);
      if (existing.extendedProperties?.private?.shiftsyncId !== e.id)
        throw Error('Existing event not owned by ShiftSync');
      await request(client, 'DELETE', base + '/' + eventId, { sendUpdates: 'none' });
    } catch (err) {
      if (![404, 410].includes(err.response?.status)) throw err;
    }
    return;
  }
  const body = {
    summary: e.title,
    description: e.details || '',
    start: e.allDay ? { date: e.start } : { dateTime: e.start },
    end: e.allDay ? { date: e.end } : { dateTime: e.end },
    extendedProperties: { private: { shiftsyncId: e.id } },
  };
  try {
    await request(client, 'POST', base, { sendUpdates: 'none' }, { ...body, id: eventId });
  } catch (err) {
    if (err.response?.status !== 409) throw err;
    const existing = await request(client, 'GET', base + '/' + eventId);
    if (existing.extendedProperties?.private?.shiftsyncId !== e.id)
      throw Error('Existing event not owned by ShiftSync');
    await request(client, 'PATCH', base + '/' + eventId, { sendUpdates: 'none' }, body);
  }
  e.destinationEventId = eventId;
}

// The freeBusy endpoint is a read operation despite its HTTP POST method.
// No titles, descriptions, attendees or private appointment identifiers are retrieved.
export async function readBusy(client) {
  const from = new Date(),
    until = new Date(Date.now() + 90 * 86400000);
  const result = await request(
    client,
    'POST',
    '/freeBusy',
    {},
    { timeMin: from.toISOString(), timeMax: until.toISOString(), items: [{ id: 'primary' }] },
  );
  const primary = result.calendars?.primary;
  if (!primary || primary.errors?.length) throw Error('Free/busy access is not available');
  return (primary.busy || []).map((b) => ({
    id: 'busy:' + b.start + ':' + b.end,
    profileId: 'busy',
    kind: 'busy',
    title: 'Busy',
    start: b.start,
    end: b.end,
    notes: '',
    label: '',
    exportStatus: 'local',
  }));
}
