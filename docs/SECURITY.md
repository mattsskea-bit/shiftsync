# Hard source immutability and production gates

## Non-negotiable invariant

A source calendar is never a mutation target, even with owner or editor access. This applies to every workspace, retry, background job and deletion path. Use mocks for all negative mutation tests.

## Grant boundaries

Use one dedicated Google Cloud project and OAuth web client per environment. Verify project ownership, client, exact redirect URI and isolation from other deployments and applications before enabling provider revocation. The current release still requires [separate role projects](WINDOWS-SETUP.md#mandatory-operator-verification). Keep those checks for legacy grants.

One signup journey explains the requested capabilities. Validate the returned scopes against the exact allowlist for the features chosen. Calendar scope suffixes use the `https://www.googleapis.com/auth/` prefix.

- Identity and verified email checks require `openid` and `email`.
- Source discovery and assignment reads require `calendar.calendarlist.readonly` and `calendar.events.readonly`.
- Request `calendar.freebusy` only if required for explicitly enabled private Busy blocks.
- Request `calendar.app.created` only when destination functionality is available and chosen.

Reject unexpected permissions, including `calendar`, `calendar.events`, `calendar.events.owned` and ACL scopes. Disable features missing required permissions. Offer contextual reconnection without consent loops. A combined token can carry write authority. Keep credentials and general Google clients private to the server integration.

## Calendar boundaries

- Expose only approved Google Calendar list and event GET operations through the source reader. Keep Busy queries separate and return blocks only.
- Resolve canonical provider IDs server-side. Reject ambiguous aliases, arbitrary URLs and client-selected write targets. Atomically reserve roles across all tenants using the keyed registry. Reject either direction of role switching, including historical roles and destinations shared with another tenant. Never reveal another workspace's registration.
- Only the restricted writer may provision one dedicated secondary calendar per workspace. Bind the creation record and canonical ID to the session-derived tenant and verified subject. Reconcile uncertain creation outcomes before retrying. Never adopt a primary or arbitrary pre-existing calendar.
- Before every write, including retries, verify the tenant allowlist, current user ownership, role and active grant. Stop on ownership transfer or uncertainty. Limit updates and deletions to mapped ShiftSync copies with verified ownership markers. Never manage ACLs, copy attendees or send invitations. Users may share their calendar independently.

## Identity and migration

1. Back up encrypted data and inventory legacy subjects, shared grants, calendar conflicts and workspace counts without logging identifiers. Pause jobs and block stale callbacks.
2. Require fresh consent. Validate issuer, audience, expiry, nonce and verified email. Match Google's stable `sub` to the original login on migration and reconnect. Enforce one identity per workspace and one workspace per identity atomically. Pause mismatched role identities or collisions for explicit review. Never merge by email or transplant refresh tokens.
3. Preserve workspace and assignment IDs, profiles, source mappings, deduplication keys, history, pending approvals, notes, manual events, Busy blocks and preferences. Revalidate source access. Quarantine legacy destinations until creation provenance and ownership can be established.
4. Compare counts and read-only results before enabling one worker path. Make migration repeatable. Retire legacy grants only after checking shared use and isolation. Rollback must never restore revoked access.

## Revocation and deletion

Sign-out invalidates the session. Local disconnection stops jobs and removes this workspace's stored grant while retaining profiles and assignments. Google permissions remain until revoked.

Provider revocation affects the user's entire project grant, including login authorisation. Verify project isolation and encrypted account binding and block ambiguous or shared grants. Invalidate affected sessions and prevent queued jobs, refreshes and callbacks from restoring stale credentials. Report success only after Google confirms revocation. Keep failed attempts disabled pending explicit recovery.

On account deletion, attempt safe revocation before erasing credentials. Complete local erasure even if provider revocation fails. Report any remaining Google access and explain how to remove it. Never delete Google calendars or events. Disclose that existing exported copies remain.

## Destination write gate

Keep creation, exports, updates, deletes and queue replay disabled until security acceptance tests pass and enablement is explicitly approved.

- Mock transport and assert zero outbound mutations for source IDs, aliases, cross-tenant targets, ownership loss, forged mappings and stale jobs. Test concurrent role registration, retries, scope escalation, partial consent, OAuth replay, tenant-bound encryption, failed revocation, deletion and migration rollback.
- With explicit approval, use dedicated test accounts and fictional shared calendars. Inspect consent and granted scopes, compare read-only source snapshots before and after imports with editor access, verify same-account reconnect and confirm revocation leaves a second tenant unaffected. Never attempt a live source mutation.
- Verify destination restrictions with mocks before separately authorised controlled destination testing. Require successful isolated destination verification before production enablement.

## Security / privacy

Retain these safeguards during migration. The role-specific revocation procedure applies to legacy grants only.

- OAuth redirects use single-use state, nonce, PKCE S256, server-side token exchange, Google ID-token verification, server-side capability separation, secure HTTP-only same-site cookies and login session rotation. Production TLS enforced by configuration. Encrypt refresh tokens with AES-256-GCM and tenant+role associated data for legacy grants. Bind consolidated ciphertext to a version, environment, client, issuer, subject and workspace.
- Strict field validation, session-derived workspace identity, no public workspace-ID routes, no regex injection from identifier strings, React escaping and CSP. No arbitrary remote calendar URL fetches. External push endpoints are provider allowlisted. No guest lists, attendees, or conferencing information copied; optional descriptions off by default. Busy query retrieves blocks only.
- User settings/credentials are separated logically; source events that do not match are not persisted. Source identifiers may be sensitive, so protect workspace data and backups. The role registry retains keyed hashes for the hard no-role-switch rule; establish documented retention and key migration before real data.
- Follow [mandatory project verification](WINDOWS-SETUP.md#mandatory-operator-verification) for every OAuth role. Provider revocation requires verified configuration, an encrypted client/account binding and no other workspace using the same account for that role. Source revocation requires HTTP 200 before dropping the saved connection. Failure retains it for retry. The check and update rely on the single local Express process and its serialised workspace mutations. Do not share projects across deployments.
- Account deletion uses the same safeguards and reports incomplete provider revocation separately from local workspace and session deletion. It never deletes Google calendars or events. Review unresolved grants with the operator before taking action at Google. Data export omits credentials. Browser push credentials and session metadata need formal access/export/deletion lifecycle review.
- This is NOT a guarantee of GDPR or OWASP compliance. Complete appropriate legal basis, controller/processor mapping, DPIA assessment if appropriate, privacy notice, DPAs/subprocessor and international transfer review, data retention and backup erasure, DSAR processes, breach response and security policy before launch.

## P0 pre-public-launch gates

1. Test source immutability with real Google test accounts, inspect consent and token scopes; adversarial cross-tenant/source aliases, race and retry tests; disallow launch if any source modification is possible. Verify project isolation between environments and enforce the destination write gate.
2. Google OAuth verification and employer approval; confirm no prohibited redistribution. Dedicated app-created destinations only. No public registration until deployment gate is cleared.
3. Authenticated EU Mongo deployment with access restrictions, TLS, encryption/keys in KMS separate from DB, backup encryption/rotation/restore, rate limit storage, network firewall, least privilege service identity. Replace local global lock and single workspace documents with transactional unique records, distributed job locks, queued idempotent writes and durable notification outbox. Verify single-account migration, reconnect and revocation under concurrency.
4. OWASP 2025 threat model / ASVS, dependency audit and lockfile review, authenticated abuse testing, penetration test, webhook verification when implemented, rate limits per tenant, redacted error monitoring and audit events for every destination mutation. Current server logs are minimal; full audit and operational alerts not yet implemented.
5. More complete retention limits (matched events, notification history, pending changes, sessions and backups); 30-day ordinary run-log policy implemented for successful/worker-error runs. Separate consent records and data export/erasure review before release. Account deletion must include all service copies, notification subscriptions and backups per applicable policy.
6. Confirm accessibility WCAG 2.2 AA via full automated + manual tests, keyboard-only navigation, actual screen readers, zoom/reflow, contrast, focus dialog/navigation and touch. Provide accessible contact/support. No essential audio.
7. Validate calendar recurrence, all-day time zones, overnight, DST, overlapping chains, disconnections, API page/permission failures, deleted/recreated or reassigned events, stale approvals, destinations modified externally. Current MVP supports basic timed and all-day events; recurring and timezone edge cases need integration validation. Avoid automatically accepting new data when source access fails.
8. Test push/email opt-in and delivery, retries/outbox and expiry. Google webhook renewal/verification and durable scheduler are later work. Establish safe billing and entitlements; no paid security/accessibility rights.

## Deliberate MVP constraints

The current release supports Google source reads and destination authorisation only. Destination creation and writes remain disabled. ICS feeds, arbitrary destination URLs, webhook-based near-real-time detection, paying customers, multi-region hosting and distributed scheduling require further development. No modifications to any real calendar were performed when building or testing this project.
