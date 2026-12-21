import { seed, scan, decide, demoRaw, id, deleteProfile } from '../shared/engine.js';
export const offline =
  globalThis.SHIFTSYNC_OFFLINE === true ||
  location.protocol === 'file:' ||
  new URLSearchParams(location.search).has('offline');
let local;
try {
  local = JSON.parse(localStorage.getItem('shiftsync-demo-v1'));
} catch {}
local ??= seed();
const save = () => {
  try {
    localStorage.setItem('shiftsync-demo-v1', JSON.stringify(local));
  } catch {}
};
export async function api(url, method = 'GET', body) {
  if (!offline) {
    const r = await fetch('/api' + url, {
      method,
      headers: { 'Content-Type': 'application/json', 'X-ShiftSync': '1' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const data = await r.json();
    if (!r.ok) {
      const error = Error(data.error || 'Request failed');
      if (data.signedOut && data.code === 'revocation_incomplete')
        error.revocationIncomplete = true;
      throw error;
    }
    return data;
  }
  if (url === '/me') return { demo: true, authenticated: true };
  if (url === '/state') return structuredClone(local);
  if (url === '/profiles' && method === 'POST') {
    const { source, ...fields } = body,
      p = { ...fields, id: id(), sourceId: 'demo-' + id(), enabled: true };
    local.profiles.push(p);
    local.identifiers = [...new Set([...fields.identifiers, ...local.identifiers])];
    scan(local, p, demoRaw(p));
    save();
    return { id: p.id };
  }
  const parts = url.split('/').slice(1);
  if (parts[0] === 'profiles') {
    if (method === 'DELETE' && parts.length === 2) {
      const next = structuredClone(local);
      deleteProfile(next, parts[1], body);
      localStorage.setItem('shiftsync-demo-v1', JSON.stringify(next));
      local = next;
      return { workspace: structuredClone(local) };
    }
    const p = local.profiles.find((p) => p.id === parts[1]);
    if (parts[2] === 'sync') {
      const run = scan(local, p, demoRaw(p, body?.simulate || p.sourceId === 'demo-work' ? 1 : 0));
      save();
      return run;
    }
    Object.assign(p, body);
  }
  if (parts[0] === 'changes') decide(local, parts[1], body.approve);
  if (parts[0] === 'events') {
    if (method === 'POST')
      local.events.push({
        ...body,
        id: id(),
        kind: 'manual',
        profileId: 'manual',
        notes: '',
        label: '',
        exportStatus: 'local',
      });
    else if (method === 'PATCH')
      Object.assign(
        local.events.find((e) => e.id === parts[1]),
        body,
      );
    else if (method === 'DELETE')
      local.events = local.events.filter((e) => e.id !== parts[1] || e.kind !== 'manual');
  }
  if (parts[0] === 'preferences') Object.assign(local.preferences, body);
  if (parts[0] === 'notifications') local.notifications.forEach((n) => (n.read = true));
  if (parts[0] === 'identifiers')
    local.identifiers = local.identifiers.filter((i) => i !== decodeURIComponent(parts[1]));
  if (parts[0] === 'account') local = seed();
  if (parts[0] === 'export') return local;
  save();
  return { ok: true };
}
