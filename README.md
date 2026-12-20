# ShiftSync 0.2.0 — Windows MongoDB + Google OAuth

A responsive, multi-calendar scheduling workspace. Import only matching assignments into a MongoDB-backed master calendar; never mutate source calendars. New assignments are imported automatically. Existing copied events change only after approval. This is a local development MVP, **not an approved production SaaS or verified live Google integration**.

## Start here: no Google credentials needed

1. Install Node.js 22+ (24 recommended).
2. In this directory: `npm ci`.
3. Run `npm run build` then `npm start`.
4. Open **http://localhost:3000**. Demo mode is on by default and uses isolated in-memory workspaces with synthetic assignments.
5. For frontend hot reload use `npm run dev`, then open http://localhost:5173.

Try New sync → enter a profile name and fictional URL → add your identifiers → choose master calendar only → Create & sync. Existing demo data includes conflicts and a pending change. Use Edit profile → Simulate source change to test the review workflow. Demo mode never reaches Google, SMTP, or a push provider. Restarting the server resets its demo workspaces; the separately provided standalone HTML persists demo data in browser local storage where available. Do not enter real private URLs in the standalone or demo.

## What is implemented

- React/Vite interface with desktop, tablet and mobile breakpoints, dark/light modes, accessible native dialog, focus indicator, keyboard interaction, reduced-motion and higher-contrast preferences. Phones default to chronological agenda; the week grid can scroll independently.
- Master weekly calendar, agenda, manual local events, personal labels/notes, private Busy blocks, overlap highlighting and conflict details.
- Saved profiles and identifiers, run history, individual or all-profile sync, pause/resume, review inbox, pending indicators, in-app notifications, data export and account-data deletion.
- Unicode whole-token matching, names/initials case-insensitive, automatic new events, fallback title Work, optional permitted descriptions, deduplication by calendar + source event ID, confirmed removal only.
- Node/Express API, MongoDB live workspace repository, server-scoped session identity, validation, throttling, security headers, CSRF header + origin checks, role-specific Google OAuth with state/PKCE, encrypted refresh tokens; Google API adapters for source read, private Busy and app-created destinations; strict scope validation, OIDC nonce, one-time OAuth transaction consumption, role-specific reauthorization, authenticated Docker database setup and staging login allowlist.
- Hourly polling process in live mode; generic email and browser push provider adapters (require configuration and real testing). No webhooks yet. No billing yet.
- Node tests plus Cypress test specs; Chromium smoke checks conducted during development. See docs/TESTING.md.

## Approved Google architecture

Each environment will use one dedicated Google Cloud project and one OAuth web client. A single signup journey explains the requested access and binds the verified Google account to one workspace. Returning users with valid access go straight to the master calendar. Offer contextual reconnection after declined or expired access without repeatedly prompting.

The source reader discovers accessible calendars and reads selected sources only. Profiles match configured names or initials across shared calendars. New assignments enter the master calendar automatically. Changes and cancellations require approval.

After the [security gate](docs/SECURITY.md#destination-write-gate) passes, a separate restricted writer may copy assignments to one ShiftSync-created secondary calendar owned by that user. Users can share it directly through Google. ShiftSync never manages sharing, copies attendees or sends invitations. Explain that people with access may see exported details.

## Local live Google integration (experimental)

**Default legacy mode.** The instructions below describe the existing role-specific clients. An [opt-in unified server mode](docs/WINDOWS-SETUP.md#opt-in-unified-server-testing-task-004a4) supports identity and read-only sources in a fresh isolated database. Frontend onboarding and migration are pending. Keep their projects isolated until the [identity-verified migration](docs/SECURITY.md#identity-and-migration) is implemented. Consolidating credentials in the current configuration is unsafe.

Follow [Windows setup and OAuth registration](docs/WINDOWS-SETUP.md). The new setup generator makes an authenticated local Docker database and a private .env. Run, from the extracted project directory:

```powershell
npm ci
npm run setup:local
docker compose up -d
npm run test:mongo
```

Register the four separate role-specific Google OAuth Web clients, put their credentials in .env, then run:

```powershell
npm run check:local
npm run build
npm start
```

Open http://localhost:3000. Source read access and destination write access are deliberately separate. Never share credentials, change the TOKEN_KEY casually or use arbitrary writable calendars as destinations. No actual Google or MongoDB Docker instance was available in the development sandbox, so the real integration is still awaiting the above local tests. The Docker volume is named and separate from any prior unauthenticated development database. The README and security docs describe remaining release blockers.

After your first Google sign-in, connect read-only calendar access or skip for now. Choose an accessible calendar when creating your first sync profile. If you skipped or access expires, use **Reconnect Google Calendar** on the master calendar or when creating a profile. To stop reading assignments, open **Settings → Privacy and data → Revoke Google Calendar access**. ShiftSync keeps your profiles and imported assignments.

In **Settings → Privacy and data**, choose **Disconnect from this workspace** to remove only this workspace’s saved calendar read access. Imports stop until you reconnect. Google permissions, other workspaces, profiles and imported assignments stay unchanged. **Revoke Google Calendar access** requests removal at Google and is blocked when another workspace shares the grant.

To delete one sync profile, open it from the sidebar and choose **Delete profile**. Review the assignment count before confirming. ShiftSync keeps assignments shared with other profiles, personal events and private Busy blocks. Deletion affects only the local workspace. The original calendar and any previously exported Google Calendar copies remain unchanged.

### Destination authorisation (Task 004A)

Follow the [Google Cloud and local setup instructions](docs/WINDOWS-SETUP.md#task-004a--authorise-a-destination-without-creating-a-calendar). In Settings, connect the destination account and use **Check destination access** to verify its permission. This milestone saves authorisation only. Calendar creation and automatic exports are disabled, including for previously queued copies.

## Notifications

In-app notifications are available in demo and live mode. Optional provider integration: configure SMTP_URL (trusted SMTP service) and MAIL_FROM. Configure VAPID keys (`npx web-push generate-vapid-keys`) and VAPID_SUBJECT for browser push. Enable in Settings. Generic external notifications omit event details. HTTPS is required in deployment and push support depends on browser/device capabilities. Real provider delivery, expiry/retry and consent need testing before release.

## Testing

`npm test`: Node unit + local Express integration tests. `npm run build`: bundle React.

`npm start` in a separate terminal, then `npm run e2e`: Cypress. The Cypress binary must be installed (`npx cypress install`). The development environment blocked the binary download; the suite is included but has not been executed. Independent Chromium checks covered four viewport widths and user workflows.

## Architecture / limitations

See docs/SECURITY.md and docs/TESTING.md for release blockers. Local live mode uses one Express process, a single workspace document per user and serial mutation queue. This is intentionally a small foundation, not a horizontally scaled SaaS. Use an actual database migration and durable, idempotent distributed worker/outbox before public deployment. Google OAuth approval, production security assessment, data protection review and manual assistive technology testing are mandatory. Do not expose demo/live server to the internet as-is.

References:

- Google Calendar scopes: https://developers.google.com/workspace/calendar/api/auth
- Google FreeBusy reference: https://developers.google.com/workspace/calendar/api/v3/reference/freebusy/query
- Google OAuth web server flow: https://developers.google.com/identity/protocols/oauth2/web-server
- OWASP Top 10:2025: https://top10.owasp.org/2025/
- WCAG 2.2: https://www.w3.org/TR/WCAG22/
