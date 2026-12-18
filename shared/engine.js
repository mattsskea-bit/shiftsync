export const id = () => globalThis.crypto.randomUUID();
export const dayISO = (d) => {
  const x = new Date(d);
  return [
    x.getFullYear(),
    String(x.getMonth() + 1).padStart(2, '0'),
    String(x.getDate()).padStart(2, '0'),
  ].join('-');
};
export function monday(date = new Date()) {
  const d = new Date(date);
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
  return d;
}
export function plusDays(d, n) {
  const x = new Date(d);
  x.setDate(x.getDate() + n);
  return x;
}
export const escapeReg = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
export function matching(text, identifiers) {
  return identifiers.some(
    (s) =>
      s.trim() &&
      new RegExp('(^|[^\\p{L}\\p{N}])' + escapeReg(s.trim()) + '(?=$|[^\\p{L}\\p{N}])', 'iu').test(
        text || '',
      ),
  );
}
export function formatTitle(title, identifiers) {
  let clean = title || '';
  for (const s of identifiers) {
    if (s.trim())
      clean = clean.replace(
        new RegExp('(^|[^\\p{L}\\p{N}])' + escapeReg(s.trim()) + '(?=$|[^\\p{L}\\p{N}])', 'giu'),
        '$1',
      );
  }
  return clean.replace(/^[\s:;,|/()[\]–—-]+|[\s:;,|/()[\]–—-]+$/g, '').trim() || 'Work';
}
export function overlap(a, b) {
  return (
    a.id !== b.id && +new Date(a.start) < +new Date(b.end) && +new Date(b.start) < +new Date(a.end)
  );
}
export const conflictList = (events) =>
  events.flatMap((e, i) =>
    events
      .slice(i + 1)
      .filter((o) => overlap(e, o))
      .map((o) => ({
        a: e,
        b: o,
        minutes: Math.round(
          (Math.min(+new Date(e.end), +new Date(o.end)) -
            Math.max(+new Date(e.start), +new Date(o.start))) /
            60000,
        ),
      })),
  );
export function fingerprint(e) {
  return JSON.stringify([
    e.title,
    e.start,
    e.end,
    e.details || '',
    e.allDay || false,
    e.timeZone || '',
  ]);
}
export function sourceKey(profile, event) {
  return profile.sourceId + '|' + event.sourceEventId;
}
function deletionPlan(state, profileId) {
  const profile = state.profiles.find((p) => p.id === profileId);
  if (!profile) throw Error('Profile not found. Refresh the calendar.');
  const others = state.profiles.filter(
    (p) => p.id !== profileId && p.sourceId === profile.sourceId,
  );
  const transfers = new Map();
  const removed = new Set();
  let count = 0,
    shared = 0,
    exported = Boolean(profile.destinationId);
  for (const event of state.events) {
    if (event.kind !== 'imported' || event.profileId !== profileId) continue;
    if (event.destinationEventId || event.exportStatus === 'exported') exported = true;
    // Older workspaces stored only the first matching profile. Recover matches from
    // the accepted source title, never from a pending edit or an unrelated calendar.
    const owner = others.find(
      (p) =>
        event.sharedProfileIds?.includes(p.id) ||
        matching(event.originalTitle || '', p.identifiers) ||
        (p.searchDescription && matching(event.details || '', p.identifiers)),
    );
    if (owner) {
      transfers.set(event.id, owner);
      if (!event.removed) shared++;
    } else {
      removed.add(event.id);
      if (!event.removed) count++;
    }
  }
  return { summary: { count, shared, exported }, transfers, removed, profile };
}

export function profileDeletionSummary(state, profileId) {
  return deletionPlan(state, profileId).summary;
}

export function deleteProfile(state, profileId, confirmation) {
  const { summary, transfers, removed, profile } = deletionPlan(state, profileId);
  if (Object.keys(summary).some((key) => confirmation?.[key] !== summary[key]))
    throw Error('Assignments changed. Refresh the calendar and review the deletion again.');
  state.profiles = state.profiles.filter((p) => p.id !== profileId);
  state.events = state.events.filter((e) => !removed.has(e.id));
  for (const event of state.events) {
    const owner = transfers.get(event.id);
    if (owner) {
      event.profileId = owner.id;
      if (profile.destinationId !== owner.destinationId) {
        delete event.destinationEventId;
        event.exportStatus = 'local';
      }
    }
    if (event.sharedProfileIds)
      event.sharedProfileIds = event.sharedProfileIds.filter(
        (id) => id !== profileId && id !== event.profileId,
      );
  }
  state.changes = state.changes.filter(
    (c) => c.status !== 'pending' || (c.profileId !== profileId && !removed.has(c.eventId)),
  );
  state.runs = state.runs.filter((r) => r.profileId !== profileId);
  state.notifications = state.notifications.filter(
    (n) => n.profileId !== profileId && !n.conflictKey?.split('|').some((id) => removed.has(id)),
  );
}

export function scan(state, profile, raw, { demo = false } = {}) {
  const run = {
    id: id(),
    profileId: profile.id,
    at: new Date().toISOString(),
    scanned: raw.length,
    added: 0,
    changes: 0,
    status: 'success',
  };
  for (const r of raw) {
    const key = sourceKey(profile, r),
      existing = state.events.find((e) => e.sourceKey === key);
    const match =
      !r.cancelled &&
      matching(
        r.title + (profile.searchDescription ? ' ' + (r.details || '') : ''),
        profile.identifiers,
      );
    if (!existing && !match) continue;
    if (existing?.removed && !match) continue;
    // Prevent a second profile from duplicating an existing canonical source event.
    if (existing && existing.profileId !== profile.id) {
      if (match && !existing.removed && !existing.sharedProfileIds?.includes(profile.id))
        (existing.sharedProfileIds ??= []).push(profile.id);
      continue;
    }
    const next = match
      ? {
          title: formatTitle(r.title, profile.identifiers),
          start: r.start,
          end: r.end,
          allDay: !!r.allDay,
          timeZone: r.timeZone || '',
          details: profile.copyDetails ? r.details || '' : '',
          originalTitle: r.title || '',
          sourceKey: key,
          sourceEventId: r.sourceEventId,
          profileId: profile.id,
          kind: 'imported',
        }
      : null;
    if (existing?.removed && next) {
      existing.removed = false;
      Object.assign(existing, next);
      existing.exportStatus = profile.destinationId ? 'waiting' : 'local';
      run.added++;
      continue;
    }
    if (!existing && next) {
      state.events.push({
        ...next,
        id: id(),
        notes: '',
        label: '',
        exportStatus: profile.destinationId ? 'waiting' : 'local',
      });
      run.added++;
      continue;
    }
    if (!existing) continue;
    const before = existing;
    const change =
      !next ||
      fingerprint(next) !== fingerprint(before) ||
      next.originalTitle !== before.originalTitle;
    const pending = state.changes.find((c) => c.eventId === existing.id && c.status === 'pending');
    if (!change) {
      if (pending) pending.status = 'superseded';
      continue;
    }
    const signature = JSON.stringify(next);
    if (
      state.changes.some(
        (c) =>
          c.eventId === existing.id &&
          c.signature === signature &&
          (c.status === 'pending' || c.status === 'dismissed'),
      )
    )
      continue;
    if (pending) pending.status = 'superseded';
    state.changes.unshift({
      id: id(),
      eventId: existing.id,
      profileId: profile.id,
      at: run.at,
      type: next ? 'Updated' : 'Removed / reassigned',
      before: {
        title: before.title,
        start: before.start,
        end: before.end,
        details: before.details,
      },
      next,
      signature,
      status: 'pending',
    });
    run.changes++;
  }
  state.runs.unshift(run);
  state.runs = state.runs
    .filter((r) => Date.parse(r.at) > Date.now() - 30 * 86400000)
    .slice(0, 200);
  profile.lastSync = run.at;
  const keys = new Set(state.notifications.filter((n) => n.conflictKey).map((n) => n.conflictKey));
  for (const c of conflictList(state.events.filter((e) => !e.removed))) {
    if (c.a.profileId !== profile.id && c.b.profileId !== profile.id) continue;
    const key = [c.a.id, c.b.id].sort().join('|');
    if (!keys.has(key) && run.added) {
      state.notifications.unshift({
        id: id(),
        at: run.at,
        title: 'Schedule overlap detected',
        body: 'Two events in your master calendar overlap.',
        conflictKey: key,
        read: false,
      });
      keys.add(key);
    }
  }
  state.notifications = state.notifications.slice(0, 200);
  if (run.changes)
    state.notifications.unshift({
      id: id(),
      at: run.at,
      title: run.changes + ' schedule change' + (run.changes === 1 ? '' : 's'),
      profileId: profile.id,
      body: 'Review the latest changes in ' + profile.name + '.',
      read: false,
    });
  return run;
}
export function decide(state, changeId, approve) {
  const c = state.changes.find((x) => x.id === changeId && x.status === 'pending');
  if (!c) throw Error('Change is no longer pending.');
  const e = state.events.find((x) => x.id === c.eventId);
  if (!e) throw Error('Assignment no longer exists.');
  c.status = approve ? 'approved' : 'dismissed';
  if (approve) {
    if (c.next) {
      Object.assign(e, c.next);
      e.exportStatus = e.destinationEventId ? 'waiting' : e.exportStatus;
    } else {
      e.removed = true;
      e.exportStatus = e.destinationEventId ? 'remove' : 'local';
    }
  }
}
export function demoRaw(profile, offset = 0) {
  const base = monday(),
    mk = (day, h) => {
      const d = plusDays(base, day);
      d.setHours(h, 0, 0, 0);
      return d.toISOString();
    };
  const name = profile.identifiers[0] || 'Luna';
  const samples = {
    'demo-work': [
      [0, 9, 12, 'Morning shift', 1],
      [1, 10, 13, 'Work', 3],
      [2, 13 + offset, 16 + offset, 'Reception', 5],
      [3, 9, 12, 'Work', 6],
      [4, 10, 14, 'Operations', 8],
    ],
    'demo-project': [
      [0, 11, 14, 'Project support', 2],
      [2, 9 + offset, 11 + offset, 'Team briefing', 4],
      [3, 13, 15, 'Planning', 7],
    ],
    'demo-weekend': [[5, 9 + offset, 13 + offset, 'Weekend shift', 9]],
  };
  const rows = samples[profile.sourceId] || [
    [0, 9, 12, 'Morning shift', 1],
    [2, 10 + offset, 13 + offset, 'Reception', 2],
    [4, 9, 12, 'Work', 3],
  ];
  return [
    ...rows.map(([d, start, end, title, i]) => ({
      sourceEventId: 'demo-' + i,
      title: title === 'Work' ? name : name + ' - ' + title,
      start: mk(d, start),
      end: mk(d, end),
    })),
    { sourceEventId: 'demo-other', title: 'MK - Admin', start: mk(1, 9), end: mk(1, 11) },
  ];
}
export function seed() {
  const base = monday(),
    mk = (day, h, m = 0) => {
      const d = plusDays(base, day);
      d.setHours(h, m, 0, 0);
      return d.toISOString();
    };
  const profiles = [
    {
      id: 'p1',
      name: 'Work schedule',
      sourceId: 'demo-work',
      identifiers: ['Luna'],
      color: 'violet',
      enabled: true,
      lastSync: new Date().toISOString(),
      range: 30,
      conflictPolicy: 'notify',
      destinationId: '',
      copyDetails: false,
    },
    {
      id: 'p2',
      name: 'Project assignments',
      sourceId: 'demo-project',
      identifiers: ['LN'],
      color: 'teal',
      enabled: true,
      lastSync: new Date().toISOString(),
      range: 30,
      conflictPolicy: 'notify',
      destinationId: '',
    },
    {
      id: 'p3',
      name: 'Weekend shifts',
      sourceId: 'demo-weekend',
      identifiers: ['Luna'],
      color: 'amber',
      enabled: true,
      lastSync: new Date().toISOString(),
      range: 30,
      conflictPolicy: 'notify',
      destinationId: '',
    },
  ];
  const events = [
    ['p1', 0, 9, 12, 'Morning shift'],
    ['p2', 0, 11, 14, 'Project support'],
    ['p1', 1, 10, 13, 'Work'],
    ['p2', 2, 9, 11, 'Team briefing'],
    ['p1', 2, 13, 16, 'Reception'],
    ['p1', 3, 9, 12, 'Work'],
    ['p2', 3, 13, 15, 'Planning'],
    ['p1', 4, 10, 14, 'Operations'],
    ['p3', 5, 9, 13, 'Weekend shift'],
    ['busy', 2, 12, 13, 'Busy'],
    ['manual', 4, 15, 16, 'Personal errand'],
  ].map(([p, d, s, e, title], i) => ({
    id: 'e' + i,
    profileId: p,
    kind: p === 'busy' ? 'busy' : p === 'manual' ? 'manual' : 'imported',
    title,
    originalTitle: profiles.find((x) => x.id === p)
      ? title === 'Work'
        ? profiles.find((x) => x.id === p).identifiers[0]
        : profiles.find((x) => x.id === p).identifiers[0] + ' - ' + title
      : title,
    start: mk(d, s),
    end: mk(d, e),
    notes: '',
    label: '',
    sourceKey: profiles.find((x) => x.id === p)?.sourceId + '|demo-' + (i + 1),
    sourceEventId: 'demo-' + (i + 1),
    exportStatus: 'local',
  }));
  const pending = {
    id: 'change1',
    eventId: 'e4',
    profileId: 'p1',
    type: 'Updated',
    at: new Date().toISOString(),
    status: 'pending',
    before: { title: 'Reception', start: mk(2, 13), end: mk(2, 16) },
    next: {
      title: 'Reception',
      start: mk(2, 14),
      end: mk(2, 17),
      allDay: false,
      timeZone: '',
      details: '',
      originalTitle: 'Luna - Reception',
      sourceKey: 'demo-work|demo-5',
      sourceEventId: 'demo-5',
      profileId: 'p1',
      kind: 'imported',
    },
    signature: JSON.stringify({
      title: 'Reception',
      start: mk(2, 14),
      end: mk(2, 17),
      allDay: false,
      timeZone: '',
      details: '',
      originalTitle: 'Luna - Reception',
      sourceKey: 'demo-work|demo-5',
      sourceEventId: 'demo-5',
      profileId: 'p1',
      kind: 'imported',
    }),
  };
  return {
    profiles,
    events,
    changes: [pending],
    runs: profiles.map((p, i) => ({
      id: 'r' + i,
      profileId: p.id,
      at: new Date(Date.now() - i * 3600000).toISOString(),
      scanned: 18 + i * 5,
      added: 3 - i,
      changes: i === 0 ? 1 : 0,
      status: 'success',
    })),
    identifiers: ['Luna', 'LN', 'LU'],
    notifications: [
      {
        id: 'n1',
        title: 'Schedule update',
        body: 'A change to Reception is ready to review.',
        at: new Date().toISOString(),
        read: false,
      },
    ],
    connections: [],
    destinations: [],
    preferences: {
      theme: 'dark',
      email: false,
      push: false,
      large: false,
      contrast: false,
      reduced: false,
    },
  };
}
export const empty = () => ({
  profiles: [],
  events: [],
  changes: [],
  runs: [],
  identifiers: [],
  notifications: [],
  connections: [],
  destinations: [],
  preferences: {
    theme: 'dark',
    email: false,
    push: false,
    large: false,
    contrast: false,
    reduced: false,
  },
});
