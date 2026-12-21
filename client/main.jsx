import React, { useEffect, useRef, useState, useMemo } from 'react';
import { createRoot } from 'react-dom/client';
import {
  CalendarDays,
  CalendarRange,
  CalendarPlus,
  RefreshCw,
  Plus,
  ChevronLeft,
  ChevronRight,
  ChevronDown,
  LockKeyhole,
  ShieldCheck,
  ArrowUpRight,
  Clock,
  AlertTriangle,
  Inbox,
  Settings,
  Sun,
  Moon,
  Bell,
  Check,
  Search,
  X,
  LayoutList,
  Activity,
  History,
  Menu,
  ExternalLink,
  CalendarCheck,
  CheckCircle2,
  Pause,
  Play,
  ArrowRight,
  UserRound,
  LogOut,
  Download,
  Trash2,
  Eye,
  Accessibility,
  Link2,
  Mail,
  Filter,
  PanelLeftClose,
} from 'lucide-react';
import { api, offline } from './api.js';
import {
  monday,
  plusDays,
  dayISO,
  conflictList,
  profileDeletionSummary,
} from '../shared/engine.js';
import './style.css';
const colors = {
  violet: '#a78bfa',
  teal: '#45c4af',
  amber: '#e5b46d',
  blue: '#7da9fd',
  pink: '#ec93bc',
  busy: '#88919f',
  manual: '#a8aebd',
};
const fmt = (d, opts) => new Date(d).toLocaleDateString('en-GB', opts),
  time = (d) =>
    String(d).length === 10
      ? 'All day'
      : new Date(d).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' }),
  range = (e) => (e.allDay ? 'All day' : time(e.start) + ' – ' + time(e.end));
const cls = (...v) => v.filter(Boolean).join(' ');
function IconButton({ icon: Icon, label, onClick, className, ...rest }) {
  return (
    <button
      className={cls('iconbtn', className)}
      aria-label={label}
      title={label}
      onClick={onClick}
      {...rest}
    >
      <Icon size={18} />
    </button>
  );
}
function Dialog({ title, subtitle, onClose, children, wide = false, describedBy }) {
  const ref = useRef();
  useEffect(() => {
    const d = ref.current,
      previous = document.activeElement;
    d.showModal();
    return () => {
      d.close();
      if (previous?.getClientRects().length) previous.focus();
    };
  }, []);
  return (
    <dialog
      aria-label={title}
      aria-describedby={describedBy}
      ref={ref}
      className={cls('dialog', wide && 'wide')}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      onClick={(e) => {
        if (e.target === ref.current) onClose();
      }}
    >
      <div className="dialog-inner">
        <div className="dialog-title">
          <div>
            <h2>{title}</h2>
            <p id={describedBy}>{subtitle}</p>
          </div>
          <IconButton icon={X} label="Close dialog" onClick={onClose} />
        </div>
        {children}
      </div>
    </dialog>
  );
}
function DestinationConnection({ configured, connected }) {
  const [status, setStatus] = useState('');
  const messages = {
    checking: 'Checking Google access…',
    verified: 'Google confirmed access. No calendars or events were changed.',
    reconnect: 'Access has expired or is no longer available. Reconnect your destination account.',
    permissions:
      'The permissions do not match. Review ShiftSync access in your Google Account before reconnecting.',
    unavailable: 'Google access could not be checked. Try again later.',
  };
  async function check() {
    setStatus('checking');
    try {
      const result = await api('/connections/destination/check', 'POST');
      setStatus(result.status);
    } catch {
      setStatus('unavailable');
    }
  }
  return (
    <section aria-labelledby="destination-heading" className="destination-access">
      <h3 id="destination-heading">Destination connection</h3>
      <p className="muted" id="destination-explanation">
        Choose the Google account where you want your shifts to appear. Google will ask to identify
        your account and allow ShiftSync to create secondary calendars and manage events only on
        calendars it creates. Connecting creates no calendar and copies no events. Your shared
        calendars stay read-only.
      </p>
      {!configured ? (
        <p>Destination access is unavailable in this environment.</p>
      ) : (
        <>
          <p role="status">
            {messages[status] ||
              (connected ? 'Destination account saved.' : 'No destination connected.')}
          </p>
          <div className="source-options">
            <a
              className="button primary"
              href="/auth/destination"
              aria-describedby="destination-explanation"
            >
              {connected ? 'Reconnect destination account' : 'Connect destination account'}{' '}
              <ArrowRight size={16} aria-hidden="true" />
            </a>
            {connected && (
              <button className="button secondary" disabled={status === 'checking'} onClick={check}>
                Check destination access
              </button>
            )}
          </div>
        </>
      )}
    </section>
  );
}
function App() {
  const calendarHeading = useRef(null);
  const workspaceRevision = useRef(0);
  const [data, setData] = useState(null),
    [me, setMe] = useState(null),
    [error, setError] = useState(''),
    [outcome, setOutcome] = useState(''),
    [retryConsent, setRetryConsent] = useState(false),
    [toast, setToast] = useState(''),
    [page, setPage] = useState('calendar'),
    [active, setActive] = useState('all'),
    [week, setWeek] = useState(monday()),
    [view, setView] = useState(() =>
      window.matchMedia('(max-width: 680px)').matches ? 'agenda' : 'week',
    ),
    [modal, setModal] = useState(null),
    [busy, setBusy] = useState(false),
    [search, setSearch] = useState(''),
    [mobile, setMobile] = useState(false),
    [showBusy, setShowBusy] = useState(true),
    [showConflict, setShowConflict] = useState(true);
  useEffect(() => {
    if (!mobile) return;
    const close = (e) => {
      if (e.key === 'Escape') setMobile(false);
    };
    document.addEventListener('keydown', close);
    return () => document.removeEventListener('keydown', close);
  }, [mobile]);
  const load = async () => {
    const m = await api('/me');
    setMe(m);
    if (m.authenticated) setData(await api('/state'));
    return m;
  };
  useEffect(() => {
    const loading = load().catch((e) => setError(e.message));
    const result = new URLSearchParams(location.search).get('auth');
    if (result) {
      const errors = {
        'destination-denied':
          'You declined destination access. Your existing connections are unchanged.',
        'destination-invalid-state':
          'This destination request expired or could not be verified. Start again from Settings.',
        'destination-permissions':
          'Google returned different permissions than requested. Review ShiftSync access in your Google Account before trying again.',
        'destination-connection-failed':
          'Could not save destination access. Try again with the intended Google account.',
        'revocation-incomplete':
          'Your workspace was deleted. Google access removal could not be confirmed. Review connected apps in your Google Account.',
        'not-configured': 'Google access is unavailable right now.',
        'invalid-state': 'This sign-in attempt expired or could not be verified. Please try again.',
        denied: 'Google access was not granted. You can try again when ready.',
        'not-invited': 'This Google account is not permitted to use this workspace.',
        'connection-failed': 'Google could not confirm access. Please try again.',
      };
      setRetryConsent(['denied', 'connection-failed', 'invalid-state'].includes(result));
      if (result.startsWith('destination-')) setPage('settings');
      if (Object.hasOwn(errors, result)) setError(errors[result]);
      else if (result === 'signup-connected')
        loading.then((m) => {
          if (m?.authenticated && !m.unified) setModal({ type: 'sync' });
        });
      else if (result === 'source-connected') setToast('Read-only calendar access connected');
      else if (['busy-connected', 'destination-connected'].includes(result)) {
        setToast(
          result === 'destination-connected'
            ? 'Destination authorised. No calendars or events changed.'
            : 'Google connection saved',
        );
        setPage('settings');
      }
      const u = new URL(location.href);
      u.searchParams.delete('auth');
      history.replaceState(null, '', u.pathname + u.search + u.hash);
    }
  }, []);
  useEffect(() => {
    if (!me?.authenticated) return;
    const t = setInterval(() => {
      const revision = workspaceRevision.current;
      api('/state')
        .then((state) => {
          if (workspaceRevision.current === revision) setData(state);
        })
        .catch(() => {});
    }, 60000);
    return () => clearInterval(t);
  }, [me?.authenticated]);
  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(''), 3500);
    return () => clearTimeout(t);
  }, [toast]);
  useEffect(() => {
    if (data) {
      document.documentElement.dataset.theme = data.preferences.theme;
      document.documentElement.classList.toggle('large', data.preferences.large);
      document.documentElement.classList.toggle('contrast', data.preferences.contrast);
      document.documentElement.classList.toggle('reduce', data.preferences.reduced);
    }
  }, [data]);
  const action = async (url, method = 'POST', body, msg = 'Saved') => {
    setBusy(true);
    setError('');
    try {
      const result = await api(url, method, body);
      setData(await api('/state'));
      if (result?.warning) setError(result.warning);
      else setToast(msg);
      return result;
    } catch (e) {
      setError(e.message);
      throw e;
    } finally {
      setBusy(false);
    }
  };
  async function removeAccess(local = false) {
    setBusy(true);
    setError('');
    let message;
    try {
      const result = await api(
        local ? '/connections/source/local' : '/connections/source',
        'DELETE',
      );
      if (local && result.disconnected)
        message = 'Workspace disconnected. Google access unchanged. You are signed out.';
      else if (result.ok && (!me.unified || result.revocationConfirmed))
        message = me.unified
          ? 'Google confirmed removal of all ShiftSync access. You are signed out. Signing in again requests new access.'
          : 'Calendar access revoked. You are signed out.';
      else throw Error('Access removal could not be confirmed.');
    } catch (e) {
      if (!e.revocationIncomplete) {
        setError(e.message);
        return;
      }
      setError(
        'Sync is off and you are signed out. Google access removal could not be confirmed. Sign in to retry removal or delete your data in Settings. Sync stays off until you reconnect.',
      );
    } finally {
      setBusy(false);
    }
    workspaceRevision.current++;
    setData(null);
    setModal(null);
    setToast('');
    setOutcome(message || '');
    setRetryConsent(false);
    setMe({ ...me, authenticated: false });
  }
  async function signOut() {
    try {
      await api('/logout', 'POST');
      location.replace('/');
    } catch {
      setError('Could not sign out. Please try again.');
    }
  }
  const exec = (...args) => action(...args).catch(() => {});
  if (!me)
    return (
      <div className="loading">
        <RefreshCw className="spin" />
        <p>{error || 'Loading ShiftSync…'}</p>
      </div>
    );
  if (!me.authenticated)
    return (
      <main className="login">
        <div className="login-card">
          <Logo />
          <h1>Your schedule, together.</h1>
          <p>
            {me.unified
              ? 'Use one Google account to sign in and allow ShiftSync to list your calendars and read events. Choose calendars and matching names or initials after sign-in.'
              : 'Bring your assignments into one protected workspace.'}
          </p>
          {outcome && (
            <p role="status" tabIndex={-1} ref={(node) => node?.focus()}>
              {outcome}
            </p>
          )}
          {me.unified && error && (
            <p>
              <a href="https://myaccount.google.com/permissions" referrerPolicy="no-referrer">
                Review Google Account permissions
              </a>
            </p>
          )}
          <>
            {error && (
              <p role="alert" className="error" tabIndex={-1} ref={(node) => node?.focus()}>
                {error}
              </p>
            )}
            {me.googleConfigured ? (
              <a
                className="button primary"
                href={me.unified && retryConsent ? '/auth/login?consent=retry' : '/auth/login'}
              >
                Continue with Google <ArrowRight size={17} />
              </a>
            ) : (
              <>
                <button className="button primary" disabled>
                  Continue with Google <ArrowRight size={17} />
                </button>
                <p className="muted">Google sign-in is unavailable right now.</p>
              </>
            )}
          </>
          <p className="muted">
            <LockKeyhole size={14} /> Your source calendars are always read-only.
          </p>
        </div>
      </main>
    );
  if (!data) return <div className="loading">{error || 'Loading workspace…'}</div>;
  const changes = data.changes.filter((c) => c.status === 'pending'),
    events = data.events
      .filter((e) => !e.removed)
      .map((e) => ({ ...e, pending: changes.some((c) => c.eventId === e.id) })),
    profiles = data.profiles,
    notifications = data.notifications.filter((n) => !n.read),
    conflicts = conflictList(events),
    conflictIds = new Set(conflicts.flatMap((c) => [c.a.id, c.b.id]));
  const p = profiles.find((p) => p.id === active);
  const eventColor = (e) =>
    colors[profiles.find((p) => p.id === e.profileId)?.color || e.kind] || colors.manual;
  const days = Array.from({ length: 7 }, (_, i) => plusDays(week, i)),
    start = +week,
    end = +plusDays(week, 7);
  const shown = events.filter(
    (e) =>
      (active === 'all' || e.profileId === active) &&
      (showBusy || e.kind !== 'busy') &&
      (e.title + ' ' + e.label + ' ' + e.notes).toLowerCase().includes(search.toLowerCase()) &&
      +new Date(e.start) < end &&
      +new Date(e.end) > start,
  );
  const weekConflict = conflicts.filter(
    (c) => +new Date(c.a.start) < end && +new Date(c.a.end) > start,
  );
  const navigate = (pg, a = 'all') => {
    setPage(pg);
    setActive(a);
    setMobile(false);
  };
  async function confirmProfileDeletion() {
    setBusy(true);
    try {
      const result = await api(
        '/profiles/' + encodeURIComponent(modal.profile.id),
        'DELETE',
        modal.summary,
      );
      if (
        !result?.workspace ||
        result.workspace.profiles.some((item) => item.id === modal.profile.id)
      )
        throw Error('Deletion could not be confirmed. Refresh the calendar.');
      workspaceRevision.current++;
      setData(result.workspace);
      navigate('calendar');
      setModal(null);
      setToast(
        modal.summary.exported
          ? 'Profile deleted. Google Calendar copies were not removed.'
          : 'Sync profile deleted',
      );
      requestAnimationFrame(() => calendarHeading.current?.focus());
    } catch (e) {
      setModal({
        ...modal,
        failure: e.message || 'Could not delete the profile. Please try again.',
      });
    } finally {
      setBusy(false);
    }
  }
  const preference = (key, value) =>
    exec('/preferences', 'PATCH', { [key]: value }, 'Preference saved');
  async function syncAll() {
    setBusy(true);
    setError('');
    try {
      let warning;
      for (const p of profiles.filter((p) => p.enabled)) {
        const run = await api('/profiles/' + p.id + '/sync', 'POST', {});
        if (run?.warning) warning = run.warning;
      }
      setData(await api('/state'));
      if (warning) setError(warning);
      else setToast('Sync complete');
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }
  function Logo() {
    return (
      <div className="brand">
        <div className="brand-mark">
          <CalendarRange size={24} />
        </div>
        <div>
          <strong>
            shift<span>sync</span>
          </strong>
          <small>PERSONAL WORKSPACE</small>
        </div>
      </div>
    );
  }
  const nav = [
    ['calendar', CalendarDays, 'Master calendar'],
    ['inbox', Inbox, 'Review inbox'],
    ['activity', Activity, 'Activity'],
    ['settings', Settings, 'Settings'],
  ];
  return (
    <div className="app">
      <a className="skip" href="#main">
        Skip to calendar
      </a>
      {mobile && (
        <button
          className="overlay"
          aria-label="Close navigation"
          onClick={() => setMobile(false)}
        />
      )}
      <aside id="workspace-navigation" className={cls('sidebar', mobile && 'mobile-open')}>
        <Logo />
        <button
          className="new-sync"
          onClick={() => {
            setMobile(false);
            setModal({ type: 'sync' });
          }}
        >
          <Plus size={19} /> New sync <span>↗</span>
        </button>
        <div className="section-label">WORKSPACE</div>
        <nav>
          {nav.map(([key, I, label]) => (
            <button
              key={key}
              className={cls('nav', page === key && active === 'all' && 'selected')}
              onClick={() => navigate(key)}
            >
              <I size={18} />
              {label}
              {key === 'inbox' && changes.length > 0 && <b className="count">{changes.length}</b>}
            </button>
          ))}
        </nav>
        <div className="section-label profile-label">
          SYNC PROFILES{' '}
          <IconButton
            icon={Plus}
            label="Add sync profile"
            onClick={() => setModal({ type: 'sync' })}
          />
        </div>
        <div className="profiles">
          {profiles.map((p) => (
            <button
              key={p.id}
              className={cls('profile', active === p.id && 'selected')}
              onClick={() => navigate('calendar', p.id)}
            >
              <i style={{ background: colors[p.color] }} />
              <span>
                <strong>{p.name}</strong>
                <small>{p.enabled ? 'Auto sync on' : 'Paused'}</small>
              </span>
              <ChevronRight size={14} />
            </button>
          ))}
          {!profiles.length && <p className="muted">No sync profiles yet.</p>}
        </div>
        <div className="section-label recent-label">RECENT SYNCS</div>
        {data.runs.slice(0, 3).map((r) => (
          <button
            key={r.id}
            className="run-mini"
            onClick={() => {
              navigate('activity', r.profileId);
              setModal({ type: 'run', run: r });
            }}
          >
            <History size={14} />
            <span>
              {profiles.find((p) => p.id === r.profileId)?.name || 'Sync'}
              <small>
                {time(r.at)} · {r.added} added
              </small>
            </span>
          </button>
        ))}
        <div className="sidebar-bottom">
          <div className="protection">
            <ShieldCheck size={19} />
            <div>
              <strong>Sources protected</strong>
              <small>Read-only access</small>
            </div>
          </div>
          <button className="account" onClick={() => navigate('settings')}>
            <span className="avatar">{me.demo ? 'L' : 'U'}</span>
            <span>
              <strong>{me.demo ? 'Luna' : 'My account'}</strong>
              <small>{me.demo ? 'Demo workspace' : 'Google account'}</small>
            </span>
            <ChevronDown size={16} />
          </button>
        </div>
      </aside>
      <main id="main">
        <header className="topbar">
          <div className="crumb">
            <IconButton
              icon={Menu}
              label="Open navigation"
              className="mobile-toggle"
              aria-expanded={mobile}
              aria-controls="workspace-navigation"
              onClick={() => setMobile(true)}
            />
            <span>Workspace</span>
            <ChevronRight size={14} />
            <strong>
              {page === 'calendar'
                ? p?.name || 'Master calendar'
                : nav.find((n) => n[0] === page)?.[2]}
            </strong>
          </div>
          <div className="toolbar">
            <div className="demo-label">
              {me.demo ? (
                <>
                  <span /> Demo mode
                </>
              ) : (
                <>
                  <span /> Connected workspace
                </>
              )}
            </div>
            <IconButton
              icon={data.preferences.theme === 'dark' ? Sun : Moon}
              label="Switch colour theme"
              onClick={() =>
                preference('theme', data.preferences.theme === 'dark' ? 'light' : 'dark')
              }
            />
            <button
              className="iconbtn notification-icon"
              aria-label="Notifications"
              onClick={() => setModal({ type: 'notifications' })}
            >
              <Bell size={19} />
              {notifications.length > 0 && <i />}
            </button>
            <span className="top-divider" />
            <button
              className="avatar small-avatar"
              aria-label="Account settings"
              onClick={() => navigate('settings')}
            >
              {me.demo ? 'L' : 'U'}
            </button>
            {!offline && !me.demo && (
              <button
                type="button"
                className="button secondary header-signout"
                aria-label="Sign out"
                title="Sign out"
                onClick={signOut}
              >
                <LogOut size={17} aria-hidden="true" />
                <span>Sign out</span>
              </button>
            )}
          </div>
        </header>
        <div className="content">
          {page === 'calendar' &&
            !me.demo &&
            (!data.connections.some((c) => c.role === 'source') || !profiles.length) && (
              <section className="panel source-start" aria-label="Calendar setup">
                {data.connections.some((c) => c.role === 'source') ? (
                  <>
                    <p>
                      Read-only access is connected. Choose a calendar and tell ShiftSync which
                      assignments are yours.
                    </p>
                    <button className="button primary" onClick={() => setModal({ type: 'sync' })}>
                      Create your first sync profile
                    </button>
                  </>
                ) : (
                  <>
                    <p>
                      {me.unified
                        ? 'Imports are off. Reconnect with the same Google account to resume. Your saved assignments are unchanged.'
                        : 'Connect a calendar to import matching assignments.'}
                    </p>
                    {me.unified ? (
                      <a className="button secondary" href="/auth/source?account=current">
                        Reconnect Google Calendar
                      </a>
                    ) : (
                      <button
                        className="button secondary"
                        onClick={() => setModal({ type: 'sync' })}
                      >
                        Reconnect Google Calendar
                      </button>
                    )}
                  </>
                )}
              </section>
            )}
          {error && (
            <div className="error" role="alert">
              {error}
              {((me.unified && retryConsent && data.connections.some((c) => c.role === 'source')) ||
                /^(Calendar access expired|Calendar unavailable|Reconnect Google Calendar)/.test(
                  error,
                )) && (
                <a
                  className="button secondary"
                  href={me.unified ? '/auth/source?account=current' : '/auth/source'}
                >
                  Reconnect Google Calendar
                </a>
              )}
              <IconButton icon={X} label="Dismiss error" onClick={() => setError('')} />
            </div>
          )}
          {page === 'calendar' && (
            <>
              <div className="hero">
                <div>
                  <div className="eyebrow">
                    <span className="live-dot" /> {p ? 'SYNC PROFILE' : 'YOUR WORKSPACE'}
                  </div>
                  <h1 ref={calendarHeading} tabIndex={-1}>
                    {p?.name || 'Master calendar'}
                  </h1>
                  <p>
                    {p
                      ? 'Matching ' + p.identifiers.join(', ') + ' · Your source remains untouched.'
                      : 'All your assignments, in one place.'}
                  </p>
                </div>
                <div className="hero-actions">
                  <button
                    className="button primary mobile-new"
                    onClick={() => setModal({ type: 'sync' })}
                  >
                    <Plus size={17} /> New sync
                  </button>
                  {p && (
                    <button
                      className="button secondary"
                      onClick={() => setModal({ type: 'edit', profile: p })}
                    >
                      <Settings size={16} /> Edit profile
                    </button>
                  )}
                  {p && (
                    <button
                      className="button danger"
                      disabled={busy}
                      onClick={() => {
                        setToast('');
                        setModal({
                          type: 'delete-profile',
                          profile: p,
                          summary: profileDeletionSummary(data, p.id),
                        });
                      }}
                    >
                      <Trash2 size={16} aria-hidden="true" /> Delete profile
                    </button>
                  )}
                  <button
                    className="button secondary"
                    disabled={busy}
                    onClick={() =>
                      p
                        ? exec('/profiles/' + p.id + '/sync', 'POST', {}, 'Sync complete')
                        : syncAll()
                    }
                  >
                    <RefreshCw size={16} className={busy ? 'spin' : ''} /> Sync {p ? 'now' : 'all'}
                  </button>
                  <button className="button primary" onClick={() => setModal({ type: 'event' })}>
                    <Plus size={17} /> Add event
                  </button>
                </div>
              </div>
              <div className="stats">
                <Stat
                  icon={CalendarCheck}
                  label="Assignments this week"
                  value={shown.filter((e) => e.kind === 'imported').length}
                  detail="Across active calendars"
                  color="violet"
                />
                <Stat
                  icon={AlertTriangle}
                  label="Schedule conflicts"
                  value={weekConflict.length}
                  detail={weekConflict.length ? 'Overlapping assignments' : 'No overlaps this week'}
                  color="amber"
                  onClick={() => setModal({ type: 'conflicts', conflicts: weekConflict })}
                />
                <Stat
                  icon={Inbox}
                  label="Pending changes"
                  value={changes.length}
                  detail={changes.length ? 'Ready for your review' : 'All caught up'}
                  color="teal"
                  onClick={() => navigate('inbox')}
                />
                <Stat
                  icon={RefreshCw}
                  label="Active sync profiles"
                  value={profiles.filter((p) => p.enabled).length}
                  detail="Hourly checks configured"
                  color="blue"
                />
              </div>
              <div className="calendar-layout">
                <section className="calendar-card">
                  <div className="calendar-header">
                    <div className="date-nav">
                      <button
                        className="button compact secondary"
                        onClick={() => setWeek(monday())}
                      >
                        Today
                      </button>
                      <IconButton
                        icon={ChevronLeft}
                        label="Previous week"
                        onClick={() => setWeek((d) => plusDays(d, -7))}
                      />
                      <IconButton
                        icon={ChevronRight}
                        label="Next week"
                        onClick={() => setWeek((d) => plusDays(d, 7))}
                      />
                      <h2>
                        {fmt(week, { day: 'numeric', month: 'short' })} –{' '}
                        {fmt(days[6], { day: 'numeric', month: 'short', year: 'numeric' })}
                      </h2>
                    </div>
                    <div className="seg">
                      <button
                        className={view === 'week' ? 'on' : ''}
                        onClick={() => setView('week')}
                        aria-pressed={view === 'week'}
                      >
                        <CalendarDays size={15} /> Week
                      </button>
                      <button
                        className={view === 'agenda' ? 'on' : ''}
                        onClick={() => setView('agenda')}
                        aria-pressed={view === 'agenda'}
                      >
                        <LayoutList size={15} /> Agenda
                      </button>
                    </div>
                  </div>
                  <div className="calendar-filters">
                    <label className="search">
                      <Search size={16} />
                      <input
                        aria-label="Search assignments"
                        placeholder="Search assignments"
                        value={search}
                        onChange={(e) => setSearch(e.target.value)}
                      />
                    </label>
                    <label className="check">
                      <input
                        type="checkbox"
                        checked={showBusy}
                        onChange={(e) => setShowBusy(e.target.checked)}
                      />{' '}
                      Busy blocks
                    </label>
                    <label className="check">
                      <input
                        type="checkbox"
                        checked={showConflict}
                        onChange={(e) => setShowConflict(e.target.checked)}
                      />{' '}
                      Conflicts
                    </label>
                  </div>
                  {view === 'week' ? (
                    <Week
                      days={days}
                      events={shown}
                      color={eventColor}
                      conflictIds={conflictIds}
                      showConflict={showConflict}
                      open={(e) => setModal({ type: 'detail', event: e })}
                    />
                  ) : (
                    <div className="agenda">
                      {shown.length ? (
                        shown
                          .slice()
                          .sort((a, b) => a.start.localeCompare(b.start))
                          .map((e) => (
                            <EventRow
                              key={e.id}
                              e={e}
                              color={eventColor(e)}
                              conflict={showConflict && conflictIds.has(e.id)}
                              onClick={() => setModal({ type: 'detail', event: e })}
                            />
                          ))
                      ) : (
                        <div className="empty">
                          <CalendarDays />
                          <p>No assignments in this week.</p>
                        </div>
                      )}
                    </div>
                  )}
                  <div className="calendar-footer">
                    <span>
                      <Clock size={13} /> Local time ·{' '}
                      {Intl.DateTimeFormat().resolvedOptions().timeZone}
                    </span>
                    <span>{shown.length} events shown</span>
                  </div>
                </section>
                <aside className="right-panel">
                  <div className="panel">
                    <div className="panel-head">
                      <h3>Conflicts</h3>
                      <span className="number-pill amber">{weekConflict.length}</span>
                    </div>
                    <p className="muted">Assignments that overlap this week.</p>
                    {weekConflict.length ? (
                      weekConflict.slice(0, 3).map((c, i) => (
                        <button
                          className="conflict-card"
                          key={i}
                          onClick={() => setModal({ type: 'conflicts', conflicts: [c] })}
                        >
                          <div>
                            <AlertTriangle size={15} />
                            <strong>{c.minutes} min overlap</strong>
                          </div>
                          <p>
                            {c.a.title} <span>×</span> {c.b.title}
                          </p>
                          <small>
                            {fmt(c.a.start, { weekday: 'short', day: 'numeric', month: 'short' })} ·{' '}
                            {time(c.a.start)} / {time(c.b.start)}
                          </small>
                          <span className="review-link">
                            View conflict <ArrowRight size={13} />
                          </span>
                        </button>
                      ))
                    ) : (
                      <div className="empty-small">
                        <CheckCircle2 size={20} /> No conflicts
                      </div>
                    )}
                  </div>
                  <div className="panel">
                    <div className="panel-head">
                      <h3>Review inbox</h3>
                      <span className="number-pill">{changes.length}</span>
                    </div>
                    {changes.length ? (
                      changes.slice(0, 2).map((c) => (
                        <div key={c.id} className="change-mini">
                          <div className="change-icon">
                            <RefreshCw size={16} />
                          </div>
                          <div>
                            <strong>{c.before.title}</strong>
                            <small>{c.type} · Awaiting review</small>
                          </div>
                        </div>
                      ))
                    ) : (
                      <p className="muted">You're all caught up.</p>
                    )}
                    <button className="text-button" onClick={() => navigate('inbox')}>
                      View review inbox <ArrowRight size={14} />
                    </button>
                  </div>
                  <div className="panel legend">
                    <h3>Calendars</h3>
                    {profiles.map((p) => (
                      <button key={p.id} onClick={() => navigate('calendar', p.id)}>
                        <i style={{ background: colors[p.color] }} />
                        {p.name}
                        <LockKeyhole size={13} />
                      </button>
                    ))}
                    <button onClick={() => setShowBusy(!showBusy)}>
                      <i style={{ background: colors.busy }} />
                      Private · Busy <Eye size={14} />
                    </button>
                  </div>
                </aside>
              </div>
            </>
          )}
          {page === 'inbox' && (
            <>
              <div className="hero">
                <div>
                  <h1>Review inbox</h1>
                  <p>Only changes to existing assignments require your attention.</p>
                </div>
              </div>
              <div className="review-grid">
                {changes.length ? (
                  changes.map((c) => (
                    <article className="panel review-card" key={c.id}>
                      <div className="panel-head">
                        <span className="eyebrow">
                          <Clock size={14} /> {c.type}
                        </span>
                        <span className="number-pill">Pending</span>
                      </div>
                      <h2>{c.before.title}</h2>
                      <div className="compare">
                        <div>
                          <small>Current copy</small>
                          <strong>{c.before.title}</strong>
                          <p>
                            {fmt(c.before.start, {
                              weekday: 'long',
                              day: 'numeric',
                              month: 'short',
                            })}{' '}
                            · {range(c.before)}
                          </p>
                        </div>
                        <ArrowRight size={20} />
                        <div>
                          <small>Proposed change</small>
                          <strong>{c.next?.title || 'Remove assignment'}</strong>
                          <p>
                            {c.next
                              ? fmt(c.next.start, {
                                  weekday: 'long',
                                  day: 'numeric',
                                  month: 'short',
                                }) +
                                ' · ' +
                                range(c.next)
                              : 'No longer assigned to you'}
                          </p>
                        </div>
                      </div>
                      <div className="actions">
                        <button
                          className="button secondary"
                          disabled={busy}
                          onClick={() =>
                            exec(
                              '/changes/' + c.id,
                              'POST',
                              { approve: false },
                              'Existing copy retained',
                            )
                          }
                        >
                          Keep existing
                        </button>
                        <button
                          className="button primary"
                          disabled={busy}
                          onClick={() =>
                            exec('/changes/' + c.id, 'POST', { approve: true }, 'Change approved')
                          }
                        >
                          <Check size={16} /> Approve change
                        </button>
                      </div>
                    </article>
                  ))
                ) : (
                  <div className="panel empty">
                    <CheckCircle2 size={32} />
                    <h2>You're all caught up</h2>
                    <p>No pending changes.</p>
                  </div>
                )}
              </div>
            </>
          )}
          {page === 'activity' && (
            <>
              <div className="hero">
                <div>
                  <h1>Sync activity</h1>
                  <p>Revisit previous sync runs and inspect results.</p>
                </div>
                <button className="button secondary" disabled={busy} onClick={syncAll}>
                  <RefreshCw size={16} /> Sync all
                </button>
              </div>
              <div className="panel activity">
                <div className="calendar-header">
                  <h2>Sync history</h2>
                  <select
                    aria-label="Filter runs"
                    value={active}
                    onChange={(e) => setActive(e.target.value)}
                  >
                    <option value="all">All profiles</option>
                    {profiles.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))}
                  </select>
                </div>
                {data.runs
                  .filter((r) => active === 'all' || r.profileId === active)
                  .map((r) => (
                    <button
                      className="activity-row"
                      key={r.id}
                      onClick={() => setModal({ type: 'run', run: r })}
                    >
                      <CheckCircle2 size={20} />
                      <div>
                        <strong>
                          {profiles.find((p) => p.id === r.profileId)?.name || 'Sync'}
                        </strong>
                        <small>
                          {fmt(r.at, { day: 'numeric', month: 'short' })} · {time(r.at)}
                          {r.warning ? ' · Partial sync' : ''}
                        </small>
                      </div>
                      <span>{r.scanned} scanned</span>
                      <span>{r.added} added</span>
                      <span>{r.changes} changes</span>
                      <ChevronRight size={16} />
                    </button>
                  ))}
              </div>
            </>
          )}
          {page === 'settings' && (
            <>
              <div className="hero">
                <div>
                  <h1>Settings</h1>
                  <p>Manage your accounts, privacy and accessibility.</p>
                </div>
              </div>
              <div className="settings-grid">
                {!me.unified && (
                  <section className="panel">
                    <h2>
                      <Link2 size={19} /> Google connections
                    </h2>
                    <DestinationConnection
                      configured={!me.demo && me.connectionsConfigured?.destination}
                      connected={data.connections.some((c) => c.role === 'destination')}
                    />
                    <div className="setting">
                      <div>
                        <strong>Private appointments · Busy only</strong>
                        <small>
                          {data.connections.some((c) => c.role === 'busy')
                            ? 'Connected'
                            : me.demo
                              ? 'Not connected in demo'
                              : !me.connectionsConfigured?.busy
                                ? 'Not configured'
                                : 'Not connected'}
                        </small>
                      </div>
                      {me.demo ? (
                        <button className="button secondary" disabled>
                          Demo only
                        </button>
                      ) : !me.connectionsConfigured?.busy ? (
                        <button className="button secondary" disabled>
                          Unavailable
                        </button>
                      ) : (
                        <a className="button secondary" href="/auth/busy">
                          {data.connections.some((c) => c.role === 'busy')
                            ? 'Reconnect'
                            : 'Connect'}
                        </a>
                      )}
                    </div>
                  </section>
                )}
                <section className="panel">
                  <h2>
                    <Accessibility size={19} /> Accessibility
                  </h2>
                  {[
                    ['large', 'Larger text'],
                    ['contrast', 'High contrast'],
                    ['reduced', 'Reduce animations'],
                  ].map(([key, label]) => (
                    <label className="setting" key={key}>
                      {label}
                      <input
                        type="checkbox"
                        checked={data.preferences[key]}
                        onChange={(e) => preference(key, e.target.checked)}
                      />
                    </label>
                  ))}
                  <label className="setting">
                    Theme
                    <select
                      value={data.preferences.theme}
                      onChange={(e) => preference('theme', e.target.value)}
                    >
                      <option value="dark">Dark</option>
                      <option value="light">Light</option>
                    </select>
                  </label>
                </section>
                <section className="panel">
                  <h2>
                    <Bell size={19} /> Notifications
                  </h2>
                  <div className="setting">
                    <span>In-app updates</span>
                    <span className="status">Enabled</span>
                  </div>
                  <div className="setting">
                    <span>Browser push</span>
                    {me.notifications?.push ? (
                      <button
                        className="button secondary"
                        onClick={async () => {
                          if (data.preferences.push) {
                            preference('push', false);
                            return;
                          }
                          try {
                            if (!('serviceWorker' in navigator) || !('PushManager' in window))
                              throw Error('Browser push is unavailable');
                            const permission = await Notification.requestPermission();
                            if (permission !== 'granted')
                              throw Error('Notification permission not granted');
                            const reg = await navigator.serviceWorker.register('/sw.js');
                            const key = Uint8Array.from(
                              atob(
                                me.notifications.publicKey.replace(/-/g, '+').replace(/_/g, '/'),
                              ),
                              (c) => c.charCodeAt(0),
                            );
                            const sub =
                              (await reg.pushManager.getSubscription()) ||
                              (await reg.pushManager.subscribe({
                                userVisibleOnly: true,
                                applicationServerKey: key,
                              }));
                            await action(
                              '/push-subscription',
                              'POST',
                              sub.toJSON(),
                              'Browser push enabled',
                            );
                          } catch (e) {
                            setError(e.message);
                          }
                        }}
                      >
                        {data.preferences.push ? 'Disable' : 'Enable'}
                      </button>
                    ) : (
                      <small>Provider not configured</small>
                    )}
                  </div>
                  <div className="setting">
                    <span>Email alerts</span>
                    {me.notifications?.email ? (
                      <input
                        aria-label="Email notifications"
                        type="checkbox"
                        checked={data.preferences.email}
                        onChange={(e) => preference('email', e.target.checked)}
                      />
                    ) : (
                      <small>Provider not configured</small>
                    )}
                  </div>
                </section>
                <section className="panel">
                  <h2>
                    <History size={19} /> Saved identifiers
                  </h2>
                  <div className="chips">
                    {data.identifiers.map((n) => (
                      <span className="chip" key={n}>
                        {n}
                        <button
                          aria-label={'Remove ' + n + ' from history'}
                          onClick={() =>
                            exec(
                              '/identifiers/' + encodeURIComponent(n),
                              'DELETE',
                              undefined,
                              'Identifier removed',
                            )
                          }
                        >
                          <X size={14} />
                        </button>
                      </span>
                    ))}
                  </div>
                </section>
                <section className="panel">
                  <h2>
                    <ShieldCheck size={19} /> Privacy and data
                  </h2>
                  <p className="muted">
                    Your exported data excludes sign-in details and access tokens.
                  </p>
                  {!me.demo &&
                    (data.connections.some((c) => c.role === 'source') ||
                      data.revocationPending) && (
                      <>
                        {!me.unified && (
                          <button
                            className="button secondary"
                            onClick={() => {
                              setError('');
                              setModal({ type: 'disconnect-source' });
                            }}
                          >
                            Disconnect from this workspace
                          </button>
                        )}
                        <button
                          className="button secondary"
                          onClick={() => {
                            setError('');
                            setModal({ type: 'revoke-source' });
                          }}
                        >
                          {me.unified
                            ? data.revocationPending
                              ? 'Retry removing Google access'
                              : 'Revoke all ShiftSync access'
                            : 'Revoke Google Calendar access'}
                        </button>
                      </>
                    )}
                  <button
                    className="button secondary"
                    onClick={async () => {
                      const d = await api('/export');
                      const a = document.createElement('a');
                      a.href = URL.createObjectURL(
                        new Blob([JSON.stringify(d, null, 2)], { type: 'application/json' }),
                      );
                      a.download = 'shiftsync-data.json';
                      a.click();
                      URL.revokeObjectURL(a.href);
                    }}
                  >
                    <Download size={16} /> Export workspace data
                  </button>
                  <button className="button danger" onClick={() => setModal({ type: 'delete' })}>
                    <Trash2 size={16} /> {me.demo ? 'Reset demo data' : 'Delete account data'}
                  </button>
                  {!offline && (
                    <button className="button secondary" onClick={signOut}>
                      <LogOut size={16} /> Sign out
                    </button>
                  )}
                </section>
              </div>
            </>
          )}
        </div>
        <footer className="app-footer">
          <LockKeyhole size={13} /> Imported calendars are read-only.{' '}
          <span>ShiftSync · Local MVP</span>
        </footer>
      </main>
      {toast && (
        <div className="toast" role="status">
          <CheckCircle2 size={20} />
          {toast}
        </div>
      )}
      {modal?.type === 'sync' && !me.demo && !data.connections.some((c) => c.role === 'source') && (
        <Dialog
          title={me.unified ? 'Reconnect Google Calendar' : 'Connect your Google Calendar'}
          subtitle={
            me.unified
              ? 'Use the same Google account you used to sign in.'
              : 'Calendar access is optional and separate from sign-in.'
          }
          onClose={() => setModal(null)}
        >
          <p>
            ShiftSync needs permission to list your calendars and read events. You choose which
            calendar to import and how to match your assignments. ShiftSync cannot change your
            source calendars.
          </p>
          <div className="source-options">
            {me.connectionsConfigured.source ? (
              <>
                <a className="button primary" href="/auth/source?account=current">
                  Continue with your signed-in account
                </a>
                {!me.unified && (
                  <a className="button secondary" href="/auth/source">
                    Choose another Google account
                  </a>
                )}
              </>
            ) : (
              <p role="status">
                Calendar access is not configured on this server. You can connect later.
              </p>
            )}
            <button className="button secondary" onClick={() => setModal(null)}>
              Skip for now
            </button>
          </div>
        </Dialog>
      )}
      {modal?.type === 'sync' && (me.demo || data.connections.some((c) => c.role === 'source')) && (
        <SyncModal
          onClose={() => setModal(null)}
          data={data}
          demo={me.demo}
          unified={me.unified}
          action={action}
          onCreated={(id) => {
            setModal(null);
            navigate('calendar', id);
          }}
        />
      )}
      {modal?.type === 'event' && <EventModal onClose={() => setModal(null)} action={action} />}
      {modal?.type === 'delete-profile' && (
        <Dialog
          title="Delete sync profile?"
          describedBy="profile-deletion-summary"
          subtitle={
            <>
              Deleting <strong className="profile-delete-name">{modal.profile.name}</strong> will
              remove {modal.summary.count} imported{' '}
              {modal.summary.count === 1 ? 'assignment' : 'assignments'} from ShiftSync and clear
              this profile’s pending changes.
              {modal.summary.shared > 0 && ` Shared assignments kept: ${modal.summary.shared}.`} The
              original Google calendar will stay unchanged.
              {modal.summary.exported && (
                <strong className="profile-export-warning">
                  Any copies already exported to Google Calendar will remain there.
                </strong>
              )}
            </>
          }
          onClose={() => {
            if (!busy) setModal(null);
          }}
        >
          {modal.failure && (
            <p role="alert" className="error">
              {modal.failure}
            </p>
          )}
          <div className="dialog-actions profile-delete-actions">
            <button className="button secondary" disabled={busy} onClick={() => setModal(null)}>
              Cancel
            </button>
            <button className="button danger" disabled={busy} onClick={confirmProfileDeletion}>
              {busy ? 'Deleting…' : 'Delete profile'}
            </button>
          </div>
        </Dialog>
      )}
      {modal?.type === 'edit' && (
        <EditModal
          profile={modal.profile}
          onClose={() => setModal(null)}
          action={action}
          demo={me.demo}
        />
      )}
      {modal?.type === 'detail' && (
        <DetailModal
          e={modal.event}
          onClose={() => setModal(null)}
          action={action}
          color={eventColor(modal.event)}
          conflict={conflictIds.has(modal.event.id)}
          profile={profiles.find((p) => p.id === modal.event.profileId)}
          pending={changes.find((c) => c.eventId === modal.event.id)}
          review={() => {
            setModal(null);
            navigate('inbox');
          }}
        />
      )}
      {modal?.type === 'conflicts' && (
        <Dialog
          title="Schedule conflicts"
          subtitle="Overlaps never modify the original source."
          onClose={() => setModal(null)}
        >
          {modal.conflicts.length ? (
            modal.conflicts.map((c, i) => (
              <div className="compare" key={i}>
                <div>
                  <strong>{c.a.title}</strong>
                  <p>{range(c.a)}</p>
                </div>
                <AlertTriangle size={20} />
                <div>
                  <strong>{c.b.title}</strong>
                  <p>{range(c.b)}</p>
                  <small>{c.minutes} minutes overlapping</small>
                </div>
              </div>
            ))
          ) : (
            <p>No overlaps this week.</p>
          )}
        </Dialog>
      )}
      {modal?.type === 'run' && (
        <Dialog
          title="Sync run details"
          subtitle={new Date(modal.run.at).toLocaleString()}
          onClose={() => setModal(null)}
        >
          <div className="summary-list">
            <p>
              Profile <strong>{profiles.find((p) => p.id === modal.run.profileId)?.name}</strong>
            </p>
            <p>
              Status <strong>{modal.run.status}</strong>
            </p>
            {modal.run.warning && <p className="warn">{modal.run.warning}</p>}
            <p>
              Scanned <strong>{modal.run.scanned}</strong>
            </p>
            <p>
              Added <strong>{modal.run.added}</strong>
            </p>
            <p>
              Changes <strong>{modal.run.changes}</strong>
            </p>
          </div>
        </Dialog>
      )}
      {modal?.type === 'notifications' && (
        <Dialog
          title="Notifications"
          subtitle="Updates from your sync profiles."
          onClose={() => setModal(null)}
        >
          {data.notifications.length ? (
            data.notifications.map((n) => (
              <div className="notice" key={n.id}>
                <Bell size={18} />
                <div>
                  <strong>{n.title}</strong>
                  <p>{n.body}</p>
                  <small>
                    {fmt(n.at, { day: 'numeric', month: 'short' })} · {time(n.at)}
                  </small>
                </div>
                {!n.read && <span className="live-dot" />}
              </div>
            ))
          ) : (
            <p className="muted">No notifications yet.</p>
          )}
          <button
            className="button primary"
            onClick={() => exec('/notifications/read', 'POST', {}, 'Notifications marked as read')}
          >
            Mark all as read
          </button>
        </Dialog>
      )}
      {modal?.type === 'disconnect-source' && (
        <Dialog
          title="Disconnect from this workspace?"
          subtitle="Imports will stop until you reconnect. Your profiles and assignments will stay here. Google permissions and other workspaces will not change."
          onClose={() => {
            if (!busy) setModal(null);
          }}
        >
          {error && (
            <p role="alert" className="error">
              {error}
            </p>
          )}
          <div className="dialog-actions">
            <button className="button secondary" disabled={busy} onClick={() => setModal(null)}>
              Cancel
            </button>
            <button className="button primary" disabled={busy} onClick={() => removeAccess(true)}>
              Disconnect
            </button>
          </div>
        </Dialog>
      )}
      {modal?.type === 'revoke-source' && (
        <Dialog
          title={me.unified ? 'Revoke all ShiftSync access?' : 'Revoke Google Calendar access?'}
          subtitle={
            me.unified
              ? 'This asks Google to remove all ShiftSync permissions for sign-in and calendar reading. You will be signed out on all devices and imports will stop. Your profiles, assignments and Google calendars stay unchanged.'
              : 'This asks Google to withdraw read access. To stop imports here without changing Google permissions, cancel and choose Disconnect from this workspace.'
          }
          onClose={() => {
            if (!busy) setModal(null);
          }}
        >
          {error && (
            <p role="alert" className="error">
              {error}
              {error.startsWith('Reconnect Google Calendar') && (
                <a className="button secondary" href="/auth/source">
                  Reconnect Google Calendar
                </a>
              )}
            </p>
          )}
          <div className="dialog-actions">
            <button className="button secondary" disabled={busy} onClick={() => setModal(null)}>
              Cancel
            </button>
            <button className="button danger" disabled={busy} onClick={() => removeAccess()}>
              Revoke access
            </button>
          </div>
        </Dialog>
      )}
      {modal?.type === 'delete' && (
        <Dialog
          title={me.demo ? 'Reset demo workspace?' : 'Delete account data?'}
          subtitle="This removes data held by ShiftSync. Google calendars remain untouched. Revoke ShiftSync access in Google Account settings if necessary."
          onClose={() => setModal(null)}
        >
          <button
            className="button danger"
            onClick={async () => {
              const result = await api('/account', 'DELETE');
              if (result?.revocationIncomplete) location.replace('/?auth=revocation-incomplete');
              else location.reload();
            }}
          >
            Confirm {me.demo ? 'reset' : 'deletion'}
          </button>
        </Dialog>
      )}
    </div>
  );
}
function Stat({ icon: I, label, value, detail, color, onClick }) {
  const Inner = (
    <>
      <div className="stat-top">
        <span className={'stat-icon ' + color}>
          <I size={19} />
        </span>
        {onClick && <ArrowUpRight size={15} />}
      </div>
      <span className="stat-label">{label}</span>
      <strong className="stat-value">{value}</strong>
      <small>{detail}</small>
    </>
  );
  return onClick ? (
    <button className="stat" onClick={onClick}>
      {Inner}
    </button>
  ) : (
    <div className="stat">{Inner}</div>
  );
}
function Week({ days, events, color, conflictIds, showConflict, open }) {
  const hours = Array.from({ length: 24 }, (_, i) => i),
    today = dayISO(new Date());
  const activeHours = events
    .filter((e) => !e.allDay)
    .flatMap((e) => [new Date(e.start).getHours(), new Date(e.end).getHours()]);
  const min = Math.min(8, ...activeHours.filter((h) => h > 0)),
    max = Math.max(18, ...activeHours);
  const hourHeight = 49;
  const getDayEvents = (d) =>
    events.filter((e) =>
      e.allDay
        ? e.start <= dayISO(d) && e.end > dayISO(d)
        : +new Date(e.start) < +plusDays(d, 1) && +new Date(e.end) > +d,
    );
  const lanes = (group) => {
    const out = new Map();
    let component = [],
      end = -Infinity;
    const finish = () => {
      const ends = [];
      for (const e of component) {
        let lane = ends.findIndex((t) => t <= Date.parse(e.start));
        if (lane < 0) lane = ends.length;
        ends[lane] = Date.parse(e.end);
        out.set(e.id, { index: lane });
      }
      component.forEach((e) => (out.get(e.id).count = ends.length));
      component = [];
      end = -Infinity;
    };
    for (const e of [...group].sort(
      (a, b) => a.start.localeCompare(b.start) || a.id.localeCompare(b.id),
    )) {
      if (Date.parse(e.start) >= end && component.length) finish();
      component.push(e);
      end = Math.max(end, Date.parse(e.end));
    }
    if (component.length) finish();
    return out;
  };
  function block(e, d, layout) {
    let s = Math.max(+d, +new Date(e.start)),
      end = Math.min(+plusDays(d, 1), +new Date(e.end));
    const from = (s - +d) / 3600000,
      to = (end - +d) / 3600000;
    const lane = layout.get(e.id) || { index: 0, count: 1 },
      index = lane.index,
      width = 100 / lane.count;
    return (
      <button
        key={e.id}
        className={cls(
          'event-block',
          e.kind === 'busy' && 'busy-block',
          showConflict && conflictIds.has(e.id) && 'event-conflict',
        )}
        style={{
          '--event': color(e),
          top: Math.max(0, from - min) * hourHeight + 2,
          height: Math.max(27, (Math.min(max + 1, to) - Math.max(min, from)) * hourHeight - 4),
          left: 'calc(' + index * width + '% + 2px)',
          width: 'calc(' + width + '% - 4px)',
        }}
        title={e.title + ' · ' + range(e)}
        onClick={() => open(e)}
      >
        <strong>{e.title}</strong>
        <small>{range(e)}</small>
        {showConflict && conflictIds.has(e.id) && (
          <span className="event-warning">
            <AlertTriangle size={12} /> Conflict
          </span>
        )}
        {e.pending && (
          <span className="pending-note">
            <Clock size={11} /> Pending
          </span>
        )}
        {e.label && <small>{e.label}</small>}
      </button>
    );
  }
  return (
    <div className="calendar-scroll">
      <div className="calendar-grid">
        <div className="day-head empty-head">Local</div>
        {days.map((d) => (
          <div key={dayISO(d)} className={cls('day-head', dayISO(d) === today && 'today')}>
            <span>{fmt(d, { weekday: 'short' })}</span>
            <strong>{d.getDate()}</strong>
          </div>
        ))}
        <div className="all-day-label">All day</div>
        {days.map((d) => (
          <div className="all-day-cell" key={dayISO(d)}>
            {getDayEvents(d)
              .filter((e) => e.allDay)
              .map((e) => (
                <button key={e.id} onClick={() => open(e)} style={{ borderColor: color(e) }}>
                  {e.title}
                </button>
              ))}
          </div>
        ))}
        <div className="hour-labels">
          {hours
            .filter((h) => h >= min && h <= max)
            .map((h) => (
              <div style={{ height: hourHeight }} key={h}>
                {String(h).padStart(2, '0')}:00
              </div>
            ))}
        </div>
        {days.map((d) => {
          const es = getDayEvents(d).filter((e) => !e.allDay),
            layout = lanes(es);
          return (
            <div
              className={cls('day-column', dayISO(d) === today && 'today-column')}
              key={dayISO(d)}
              style={{ height: (max - min + 1) * hourHeight, '--hour': hourHeight + 'px' }}
            >
              {es.map((e) => block(e, d, layout))}
            </div>
          );
        })}
      </div>
    </div>
  );
}
function EventRow({ e, color, conflict, onClick }) {
  return (
    <button className="event-row" onClick={onClick}>
      <i style={{ background: color }} />
      <div>
        <strong>{e.title}</strong>
        <small>
          {fmt(e.start, { weekday: 'long', day: 'numeric', month: 'short' })} · {range(e)}
        </small>
      </div>
      {e.pending && (
        <span className="pending-note">
          <Clock size={14} /> Pending
        </span>
      )}
      {conflict && (
        <span className="warn">
          <AlertTriangle size={15} /> Conflict
        </span>
      )}
      <ChevronRight size={15} />
    </button>
  );
}
function SyncModal({ onClose, data, demo, unified, action, onCreated }) {
  const [step, setStep] = useState(1),
    [name, setName] = useState(''),
    [source, setSource] = useState(''),
    [identifiers, setIdentifiers] = useState([]),
    [input, setInput] = useState(''),
    [color, setColor] = useState('violet'),
    [range, setRange] = useState(30),
    [policy, setPolicy] = useState('notify'),
    [copy, setCopy] = useState(false),
    [saving, setSaving] = useState(false),
    [err, setErr] = useState(''),
    [available, setAvailable] = useState(null),
    [manual, setManual] = useState(false);
  useEffect(() => {
    if (!demo && data.connections.some((c) => c.role === 'source'))
      api('/calendars')
        .then(setAvailable)
        .catch((e) =>
          setErr(
            e.message.startsWith('Calendar access expired')
              ? 'Calendar access expired. Reconnect to load your calendars.'
              : 'We couldn’t load your calendars. Check your access and try again.',
          ),
        );
  }, []);
  const add = (n) => {
    const v = n.trim();
    if (v && !identifiers.some((i) => i.toLowerCase() === v.toLowerCase()))
      setIdentifiers((a) => [...a, v]);
    setInput('');
  };
  return (
    <Dialog
      title="Create a new sync"
      subtitle="Choose a calendar and tell us how to find your assignments."
      onClose={onClose}
    >
      <div className="steps">
        {['Source', 'Match', 'Destination'].map((s, i) => (
          <div key={s} className={cls(i + 1 === step && 'current', i + 1 < step && 'done')}>
            <span>{i + 1 < step ? <Check size={13} /> : i + 1}</span>
            {s}
          </div>
        ))}
      </div>
      {err && (
        <p role="alert" className="error">
          {err}
          {!demo &&
            (!available ||
              /^(Calendar access expired|Calendar unavailable|Reconnect Google Calendar)/.test(
                err,
              )) && (
              <a
                className="button secondary"
                href={unified ? '/auth/source?account=current' : '/auth/source'}
              >
                Reconnect Google Calendar
              </a>
            )}
        </p>
      )}
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          if (step === 1 && !source.trim()) return;
          if (step < 3) {
            setStep(step + 1);
            return;
          }
          setSaving(true);
          try {
            const result = await action(
              '/profiles',
              'POST',
              {
                name,
                source,
                identifiers,
                color,
                range,
                conflictPolicy: policy,
                destinationId: '',
                copyDetails: copy,
                searchDescription: false,
              },
              'Profile created · assignments imported',
            );
            onCreated(result.id);
          } catch (e) {
            setErr(e.message);
          } finally {
            setSaving(false);
          }
        }}
      >
        {step === 1 && (
          <div className="form-fields">
            <label>
              Profile name
              <input
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="e.g. Weekend shifts"
                maxLength={80}
              />
            </label>
            {!demo && !available && !err ? (
              <p role="status">Loading calendars…</p>
            ) : (
              <>
                {!demo && available?.length > 0 && !manual ? (
                  <label>
                    Choose a calendar
                    <select required onChange={(e) => setSource(e.target.value)} value={source}>
                      <option value="">Select calendar</option>
                      {available.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.name}
                        </option>
                      ))}
                    </select>
                  </label>
                ) : (
                  <label>
                    {demo ? 'Source calendar URL or ID' : 'Calendar link or ID'}
                    <input
                      required
                      value={source}
                      onChange={(e) => setSource(e.target.value)}
                      placeholder={demo ? 'demo calendar URL' : 'https://calendar.google.com/…'}
                    />
                  </label>
                )}
                {!demo && available?.length > 0 && (
                  <button
                    type="button"
                    className="button secondary"
                    onClick={() => {
                      setManual(!manual);
                      setSource('');
                    }}
                  >
                    {manual ? 'Choose from list' : 'Use a calendar link instead'}
                  </button>
                )}
              </>
            )}
            <div className="safe-block">
              <ShieldCheck size={24} />
              <div>
                <strong>Read-only access</strong>
                <p>
                  ShiftSync will only read events, never edit or delete anything in this calendar.
                </p>
              </div>
            </div>
            <label>
              Profile colour
              <div className="color-options">
                {Object.keys(colors)
                  .slice(0, 5)
                  .map((c) => (
                    <button
                      type="button"
                      className={color === c ? 'chosen' : ''}
                      aria-label={c}
                      aria-pressed={color === c}
                      style={{ background: colors[c] }}
                      key={c}
                      onClick={() => setColor(c)}
                    >
                      {color === c && <Check size={15} />}
                    </button>
                  ))}
              </div>
            </label>
          </div>
        )}
        {step === 2 && (
          <div className="form-fields">
            <div className="identifier-field">
              <label htmlFor="sync-identifier">Names or initials</label>
              <div className="inline-input">
                <input
                  id="sync-identifier"
                  value={input}
                  onChange={(e) => setInput(e.target.value)}
                  placeholder="Type a name or initials"
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      add(input);
                    }
                  }}
                />
                <button type="button" className="button secondary" onClick={() => add(input)}>
                  <Plus size={16} /> Add
                </button>
              </div>
            </div>
            <div className="chips">
              {identifiers.map((n) => (
                <span className="chip" key={n}>
                  {n}
                  <button
                    type="button"
                    aria-label={'Remove ' + n}
                    onClick={() => setIdentifiers((a) => a.filter((i) => i !== n))}
                  >
                    <X size={14} />
                  </button>
                </span>
              ))}
            </div>
            <label>Recently used</label>
            <div className="chips">
              {data.identifiers.map((n) => (
                <button className="chip" type="button" key={n} onClick={() => add(n)}>
                  {n}
                  <Plus size={13} />
                </button>
              ))}
            </div>
            <div className="info-block">
              <Search size={19} />
              <p>
                Whole-word matching ignores capitalisation. If an event contains only your name, its
                title becomes <strong>Work</strong>.
              </p>
            </div>
            <label>
              Scan ahead
              <select value={range} onChange={(e) => setRange(+e.target.value)}>
                {[14, 30, 60, 90].map((n) => (
                  <option key={n} value={n}>
                    {n} days
                  </option>
                ))}
              </select>
            </label>
            <label className="check">
              <input type="checkbox" checked={copy} onChange={(e) => setCopy(e.target.checked)} />{' '}
              Include permitted event descriptions
            </label>
          </div>
        )}
        {step === 3 && (
          <div className="form-fields">
            <p>Assignments will appear in your ShiftSync master calendar only.</p>
            <label>
              When assignments overlap
              <select value={policy} onChange={(e) => setPolicy(e.target.value)}>
                <option value="notify">Import and notify me</option>
                <option value="hold">Hold Google export until conflict is resolved</option>
              </select>
            </label>
            <div className="summary-list">
              <p>
                Profile <strong>{name}</strong>
              </p>
              <p>
                Matching <strong>{identifiers.join(', ')}</strong>
              </p>
              <p>
                Frequency <strong>Hourly</strong>
              </p>
              <p>
                New assignments <strong>Automatic import</strong>
              </p>
              <p>
                Existing changes <strong>Approval required</strong>
              </p>
            </div>
            <p className="muted">
              {demo
                ? 'Demo mode uses synthetic source events. No Google calendar will be contacted.'
                : 'Only approved changes affect existing copies.'}
            </p>
          </div>
        )}
        <div className="dialog-actions">
          {step > 1 ? (
            <button
              type="button"
              className="button secondary"
              onClick={() => setStep((s) => s - 1)}
            >
              Back
            </button>
          ) : (
            <button type="button" className="button secondary" onClick={onClose}>
              Cancel
            </button>
          )}
          <button
            type="submit"
            className="button primary"
            disabled={
              saving ||
              (step === 1 && !demo && !available && !err) ||
              (step === 2 && !identifiers.length)
            }
          >
            {saving ? 'Importing…' : step === 3 ? 'Create & sync' : 'Continue'}{' '}
            <ArrowRight size={16} />
          </button>
        </div>
      </form>
    </Dialog>
  );
}
function EventModal({ onClose, action }) {
  const [title, setTitle] = useState(''),
    [date, setDate] = useState(dayISO(new Date())),
    [start, setStart] = useState('09:00'),
    [end, setEnd] = useState('10:00'),
    [err, setErr] = useState('');
  return (
    <Dialog
      title="Add personal event"
      subtitle="A local event for your master calendar."
      onClose={onClose}
    >
      <form
        className="form-fields"
        onSubmit={async (e) => {
          e.preventDefault();
          try {
            const a = new Date(date + 'T' + start),
              b = new Date(date + 'T' + end);
            if (b <= a) throw Error('End must be after start.');
            await action(
              '/events',
              'POST',
              { title, start: a.toISOString(), end: b.toISOString() },
              'Personal event added',
            );
            onClose();
          } catch (e) {
            setErr(e.message);
          }
        }}
      >
        <label>
          Event title
          <input
            required
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="e.g. Appointment"
          />
        </label>
        <label>
          Date
          <input type="date" required value={date} onChange={(e) => setDate(e.target.value)} />
        </label>
        <div className="form-row">
          <label>
            Start time
            <input type="time" required value={start} onChange={(e) => setStart(e.target.value)} />
          </label>
          <label>
            End time
            <input type="time" required value={end} onChange={(e) => setEnd(e.target.value)} />
          </label>
        </div>
        {err && (
          <p role="alert" className="error">
            {err}
          </p>
        )}
        <div className="dialog-actions">
          <button type="button" className="button secondary" onClick={onClose}>
            Cancel
          </button>
          <button className="button primary" type="submit">
            Add event <Plus size={16} />
          </button>
        </div>
      </form>
    </Dialog>
  );
}
function EditModal({ profile: p, onClose, action, demo }) {
  const [name, setName] = useState(p.name),
    [ident, setIdent] = useState(p.identifiers.join(', ')),
    [policy, setPolicy] = useState(p.conflictPolicy),
    [enabled, setEnabled] = useState(p.enabled),
    [err, setErr] = useState('');
  return (
    <Dialog
      title="Edit sync profile"
      subtitle="Source identity cannot be changed."
      onClose={onClose}
    >
      <form
        className="form-fields"
        onSubmit={async (e) => {
          e.preventDefault();
          try {
            await action(
              '/profiles/' + p.id,
              'PATCH',
              {
                name,
                identifiers: ident
                  .split(',')
                  .map((s) => s.trim())
                  .filter(Boolean),
                conflictPolicy: policy,
                enabled,
              },
              'Profile updated',
            );
            onClose();
          } catch (e) {
            setErr(e.message);
          }
        }}
      >
        <label>
          Profile name
          <input required value={name} onChange={(e) => setName(e.target.value)} />
        </label>
        <label>
          Identifiers (comma-separated)
          <input required value={ident} onChange={(e) => setIdent(e.target.value)} />
        </label>
        <label>
          Conflict handling
          <select value={policy} onChange={(e) => setPolicy(e.target.value)}>
            <option value="notify">Import and notify</option>
            <option value="hold">Hold export</option>
          </select>
        </label>
        <label className="check">
          <input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} />{' '}
          Hourly automatic scans
        </label>
        {demo && (
          <button
            type="button"
            className="button secondary"
            onClick={async () => {
              try {
                await action(
                  '/profiles/' + p.id + '/sync',
                  'POST',
                  { simulate: true },
                  'Demo source change scanned',
                );
                onClose();
              } catch (e) {
                setErr(e.message);
              }
            }}
          >
            <RefreshCw size={15} /> Simulate source change
          </button>
        )}
        {err && (
          <p role="alert" className="error">
            {err}
          </p>
        )}
        <div className="dialog-actions">
          <button type="button" className="button secondary" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="button primary">
            Save changes
          </button>
        </div>
      </form>
    </Dialog>
  );
}
function DetailModal({ e, color, conflict, profile, pending, review, onClose, action }) {
  const [notes, setNotes] = useState(e.notes || ''),
    [label, setLabel] = useState(e.label || ''),
    [err, setErr] = useState('');
  return (
    <Dialog
      title={e.title}
      subtitle={fmt(e.start, { weekday: 'long', day: 'numeric', month: 'long' }) + ' · ' + range(e)}
      onClose={onClose}
    >
      <div className="safe-block">
        <span className="dot" style={{ background: color }} />
        <div>
          <strong>
            {profile?.name || (e.kind === 'busy' ? 'Private · Busy' : 'Personal event')}
          </strong>
          <p>{e.kind === 'imported' ? 'Imported copy · Source protected' : 'Local calendar'}</p>
        </div>
      </div>
      {conflict && (
        <p className="warn">
          <AlertTriangle size={17} /> This event overlaps another assignment.
        </p>
      )}
      {pending && (
        <button className="button secondary" onClick={review}>
          Pending source change · Review <ArrowRight size={15} />
        </button>
      )}
      {e.originalTitle && e.originalTitle !== e.title && (
        <p className="muted">Original title: {e.originalTitle}</p>
      )}
      {e.details && <p>{e.details}</p>}
      {e.kind !== 'busy' && (
        <form
          className="form-fields"
          onSubmit={async (ev) => {
            ev.preventDefault();
            try {
              await action('/events/' + e.id, 'PATCH', { notes, label }, 'Notes saved');
              onClose();
            } catch (e) {
              setErr(e.message);
            }
          }}
        >
          <label>
            Personal label
            <input
              value={label}
              onChange={(ev) => setLabel(ev.target.value)}
              placeholder="Optional label"
            />
          </label>
          <label>
            Personal notes
            <textarea
              rows={4}
              value={notes}
              onChange={(ev) => setNotes(ev.target.value)}
              placeholder="Visible only in ShiftSync"
            />
          </label>
          {err && (
            <p role="alert" className="error">
              {err}
            </p>
          )}
          <div className="dialog-actions">
            {e.kind === 'manual' && (
              <button
                type="button"
                className="button danger"
                onClick={async () => {
                  await action('/events/' + e.id, 'DELETE', undefined, 'Event removed');
                  onClose();
                }}
              >
                Delete event
              </button>
            )}
            <button type="submit" className="button primary">
              Save notes
            </button>
          </div>
        </form>
      )}
    </Dialog>
  );
}
createRoot(document.getElementById('root')).render(<App />);
