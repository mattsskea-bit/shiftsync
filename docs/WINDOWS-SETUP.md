# ShiftSync 0.2.0 — Windows local setup and private iOS testing

This release turns local MongoDB and Google OAuth into explicit setup steps. The application still works in in-memory demo mode when no .env exists. Never send OAuth secrets, local database passwords, private calendar URLs or the encryption key in chat or screenshots.

## 1. Prerequisites on Windows

- Node.js 24 LTS (Node >= 22.9 supported by the project).
- Docker Desktop for Windows, using the WSL 2 backend if supported: https://docs.docker.com/desktop/setup/install/windows-install/
- VS Code (optional). Use the PowerShell terminal inside the extracted shiftsync directory.
- A personal Google Cloud account/project with permission to configure OAuth. Use fictional test calendars first.

Start Docker Desktop and wait for its engine to be ready.

```powershell
node --version
npm --version
docker --version
docker compose version
```

If PowerShell blocks npm.ps1 due to an execution policy, use npm.cmd instead of npm; do not lower machine security policy solely for the project.

## 2. Install and generate local secrets

Extract this release into a new directory (especially if you already have files or local edits in 0.1.0).
Open a terminal from the folder containing package.json.

```powershell
npm ci
npm run setup:local
```

The generator creates a new .env and refuses to overwrite an existing one. It generates random independent local MongoDB root/app passwords and a 32-byte encryption key without printing them. The .env has DEMO_MODE=false, a local authenticated Mongo URI and APP_ORIGIN=http://localhost:3000. It is ignored by Git. Keep it private and backed up securely; replacing the TOKEN_KEY makes encrypted connections unreadable and would require a migration of the protected calendar registry. On Windows, use an access-restricted directory; POSIX file mode flags do not replace Windows ACLs.

Docker MongoDB root is used only for development administration. The Express application connects with a separate readWrite user scoped to the shiftsync database.

If you had a .env from 0.1.0, back it up and fill the new fields deliberately; the generator does not alter it. The authenticated Compose service uses a new named local volume rather than silently trying to migrate an older unauthenticated database. If you have any previous real data, plan a proper backup/migration instead of deleting it.

## 3. Start and test MongoDB

```powershell
docker compose up -d
docker compose ps
```

Wait until the Mongo service shows healthy. In case of an error, inspect `docker compose logs mongo` privately; do not share log lines containing credentials. The MongoDB port is bound only to 127.0.0.1, never the public network. The named volume persists database records on restarts.

```powershell
npm run test:mongo
```

This opt-in test actually connects to MongoDB, uses randomly named test collections in shiftsync, verifies persistent reads after reconnect, tenant identity and one-time OAuth transaction consumption, then cleans up those test collections. No Google API is used.

```powershell
npm run check:local
```

The checker reports the database connection and which OAuth roles have configuration, without printing secret values. Before you set Google login credentials, it will report login not configured and exit nonzero; the MongoDB check can nevertheless pass.

## 4. Configure Google Cloud OAuth

**Current release only.** The registration, callbacks and troubleshooting steps below apply to the existing role-specific clients. Keep their projects separate until the [approved single-client architecture](../README.md#approved-google-architecture) is implemented. Do not reuse credentials across roles or environments.

Use [Google Auth Platform](https://console.cloud.google.com/auth/overview). Each configured role requires its own dedicated Google Cloud project and Web application client. Never share projects across roles, other applications or independent ShiftSync installations. [Google revocation](https://developers.google.com/identity/protocols/oauth2/web-server#tokenrevoke) can invalidate the user's grants for all clients in a project.

### First live startup and database binding

Stop older server versions first. For an existing legacy installation, verify the original login and role client IDs, origin and environment before starting. Historical legacy workspaces cannot prove the original login client ID. Legacy mode uses `GOOGLE_OAUTH_ENVIRONMENT` when set, then `NODE_ENV`, defaulting to `development`. Unified mode requires an explicit environment.

Run `npm.cmd run check:local` to check compatibility without claiming a database. The first compatible live server startup registers a permanent [database binding](SECURITY.md#database-isolation) without rewriting workspaces. Configure all intended clients before starting. Changing client secrets alone preserves the binding. Changing mode, environment, origin or the configured client IDs (including adding or removing a role) requires a separate database. On mismatch, stop and verify the configuration and database selection. Never remove the binding to bypass the check.

### Opt-in unified server testing (Task 004A.4)

The default `GOOGLE_OAUTH_MODE=legacy` keeps the existing workflow. The following alternative is for a **fresh isolated installation** only. Never change an existing workspace's credentials, copy refresh tokens or run both modes against one database. Existing installations must follow the migration procedure below. Frontend onboarding is pending.

1. Use a separate local working directory, new application database and fresh `TOKEN_KEY`. Keep the existing installation and its secrets untouched. Use an isolated test account and fictional calendars only.
2. In that installation's private environment, set `DEMO_MODE=false`, `GOOGLE_OAUTH_MODE=unified` and `GOOGLE_OAUTH_ENVIRONMENT=development`. Set the exact `APP_ORIGIN` and leave every legacy role ID, secret and project number blank.
3. Independently verify one dedicated project and one web client for that environment. Confirm ownership, project history, exact redirect URI and absence of unrelated clients. Set `GOOGLE_UNIFIED_ID`, `GOOGLE_UNIFIED_SECRET` and `GOOGLE_UNIFIED_PROJECT_NUMBER` using the verified numeric project number. Never infer ownership from a client prefix. Staging and production require distinct projects, HTTPS and an explicit tester allowlist.
4. The only callback is `http://localhost:3000/auth/login/callback` for the default origin. Both login and authenticated source reconnect use it. Request only `openid`, `email`, `calendar.calendarlist.readonly` and `calendar.events.readonly` (Calendar scopes use the Google API prefix). Busy and destination access are unavailable in this mode.
5. Run `npm.cmd run check:local` before starting. Stop on any mismatch. The check cannot verify Cloud ownership. Do not start a live consent flow without approval. Use the same verified account on reconnect. If Google omits a refresh token and no valid saved grant exists, explicitly retry from `/auth/login?consent=retry` on your local origin. Provider revocation affects the whole unified grant and invalidates sessions. Local disconnection removes saved access only.

### Legacy to unified migration

This offline operation covers the entire installation. Use one operator and one command at a time. Never start an old binary against either database. The tool holds a sanitised snapshot in memory. Confirm enough memory for the local dataset before proceeding.

1. Stop all legacy and target processes, including workers. Verify the source database, original client identities, dedicated projects and project numbers. Confirm each role account matches its original login subject. Resolve mismatches with the user before staging. Never merge by email.
2. Take an encrypted, access-controlled backup of the stopped legacy database including its role registry and installation record. Store keys separately. Verify a restore offline with network access blocked. Record aggregate counts, outstanding deletions and revocations separately. Never start an application from this backup.
3. Prepare the separate unified installation above with a different empty database, distinct name, restricted database user, independent Google project, fresh encryption key and matching environment. Keep the target environment file outside the repository. Set `$targetFile` to its absolute path. Run the operator commands from the source installation with its unchanged private environment. Do not mix the two configurations.
4. Run the read-only plan. For historical roles missing from current profiles and destinations, append the path of a private JSON array of canonical calendar IDs to plan, stage and activate. Protect it like the backup. Never discard unknown registry entries. Compare counts against the backup.

```powershell
node --env-file=.env scripts/migrate-oauth.js plan $targetFile
```

5. Run stage only after backup verification. It reserves the target, permanently freezes the source installation and copies credential-free workspace records. Neither worker can run. Check the returned counts, verify the staged database against the backup and save an encrypted copy of the staged target. Activate only after review. Activation compares every staged workspace and role again.

```powershell
node --env-file=.env scripts/migrate-oauth.js stage $targetFile
node --env-file=.env scripts/migrate-oauth.js activate $targetFile
```

6. Start only the unified server in its own clean environment. Each existing user must explicitly sign in with the original Google account and grant fresh read-only consent. The server verifies each profile against the accessible calendar list and role registry. A mismatch or inaccessible calendar blocks that enrolment. Unknown signups, profile edits and synchronisation stay paused. Compare profiles, assignments, notes, history and pending approvals with the staged snapshot. Check read-only source access. Existing external copies stay in Google. Re-register browser notifications separately.
7. Stop the target server. Once all remaining users have enrolled and checks pass, run finish from the operator environment. Start only the target installation. Check the first read-only sync for duplicates. Verify legacy project isolation and shared use before retiring legacy grants separately. Remove old backups and private inventory according to the retention policy.

```powershell
node --env-file=.env scripts/migrate-oauth.js finish $targetFile
```

**Failure and rollback.** Before staging, cancel without changing either installation. If stage is interrupted, keep both stopped and repeat stage against the same pair. It inserts only missing records and rejects differences. An outstanding legacy worker counter after a crash requires operator investigation. Never clear a lock to force progress. After activation the target is authoritative and recopying is prohibited. Roll back application code only to a compatible version that enforces the same freezes, session generations and revocation rules. Keep the current database. For data recovery, stay offline, restore only credential-free records in a fresh isolated database and reconcile all subsequent changes, role restrictions, deletions and disabled grants against the authoritative records. Exclude all grants, sessions, pending OAuth transactions and subscriptions. Require fresh verified consent again. If reconciliation or a compatible build is unavailable, remain offline. Never unfreeze the source, restore old authorisations or replay an earlier snapshot over the active target.

### Mandatory operator verification

1. For each configured role, open the project's dashboard and record its numeric **Project number**. Check the client in **Google Auth Platform → Clients** against the exact client ID and redirect URI in use. Review all other clients and previous uses of that project. Use a fresh project if isolation is uncertain.
2. Compare the project numbers across roles. Only after independently verifying ownership and isolation, set the corresponding local `.env` fields `GOOGLE_LOGIN_PROJECT_NUMBER`, `GOOGLE_SOURCE_PROJECT_NUMBER`, `GOOGLE_BUSY_PROJECT_NUMBER` and `GOOGLE_DESTINATION_PROJECT_NUMBER`. Leave unused roles blank. Never infer the values from client IDs alone. Repeat verification after any client or project change.
3. Restart the server and run `npm.cmd run check:local`. Live startup rejects duplicate or unrecognisable project prefixes and mismatched numbers. A missing number allows existing users to sign in but blocks all provider revocation and fails the local check. These consistency checks cannot inspect the Cloud Console or prove ownership.
4. Older grants lack the encrypted client and account binding. Reconnect using the original account before attempting provider revocation. A shared account for the same role across workspaces blocks revocation. Do not manually revoke a shared project grant without coordinating with affected users.

For an isolated live verification, use only dedicated test accounts and a fictional calendar. Import a fictional assignment, revoke read access in Privacy and data, and confirm the profile and assignment remain. Verify manual import is blocked and scheduled reads stop. Reconnect the same account and confirm reads resume without duplicates. Verify another test workspace retains access and the login still works. Never edit the source or test calendar writes.

Create the Login role first; once the sign-in flow works, create the remaining roles one at a time.

For each project:

1. Set up Google Auth Platform Branding, support contact and Audience.
2. Select External (Testing) for a personal/development Google account. If a Google Workspace organisation owns the calendar and needs to authorize external apps, work with the admin; do not bypass restrictions.
3. Add yourself and, later, the invited tester's Google account as test users as appropriate to the role. Use the same dedicated test identity for all roles when preparing for migration. Each account that grants access must be an eligible test user in the corresponding project.
4. Enable Google Calendar API under APIs & Services on the source, busy and destination projects only.
5. Under Data Access, add only the role-specific scopes below. Google consent may display the human-readable permissions.
6. In Clients, click Create client → Web application. Set exactly the authorized redirect URI for the role. Since the OAuth code exchange is server-side, client credentials belong only in the server configuration; there is no need to embed credentials in the React app.
7. Save the client ID and client secret locally, then edit .env, ideally using the VS Code editor (not a shell command that stores the secret in command history). Restart the backend after changes.

| Role                                | Authorized redirect (exact)                     | .env fields                                      |
| ----------------------------------- | ----------------------------------------------- | ------------------------------------------------ |
| Login                               | http://localhost:3000/auth/login/callback       | GOOGLE_LOGIN_ID, GOOGLE_LOGIN_SECRET             |
| Source — read only                  | http://localhost:3000/auth/source/callback      | GOOGLE_SOURCE_ID, GOOGLE_SOURCE_SECRET           |
| Private availability — busy only    | http://localhost:3000/auth/busy/callback        | GOOGLE_BUSY_ID, GOOGLE_BUSY_SECRET               |
| Work destination — app-created only | http://localhost:3000/auth/destination/callback | GOOGLE_DESTINATION_ID, GOOGLE_DESTINATION_SECRET |

Role scopes:

- Login: openid, email, profile (Google Identity / OpenID Connect).
- Source: openid, https://www.googleapis.com/auth/calendar.events.readonly, https://www.googleapis.com/auth/calendar.calendarlist.readonly.
- Busy: openid, https://www.googleapis.com/auth/calendar.freebusy.
- Destination: openid, https://www.googleapis.com/auth/calendar.app.created.

**Never request full calendar or broad calendar.events write scopes.** The app validates granted scope claims and rejects unexpected scopes. Only the destination adapter can create a secondary work calendar and manage app-owned event copies in registered destinations. It checks the source/destination role registry. Source connectors only call read endpoints. The Busy connector queries free/busy times, not event titles. Google Calendar APIs have their own permission boundaries; these protections still require a real end-to-end test before any real work calendar is connected.

Google testing-mode refresh tokens for Calendar access typically expire after seven days. The account can reconnect from Settings. For stable longer-term staging investigate verification/publishing requirements; do not bypass the consent process.

## 5. Start ShiftSync using the canonical local origin

After at least the login credentials are entered:

```powershell
npm run check:local
npm run build
npm start
```

Open **http://localhost:3000** (not 127.0.0.1 or localhost:5173 for the OAuth flow). Both the .env APP_ORIGIN and the Google callbacks must match exactly. The backend serves the compiled React application and local API on port 3000. Stop with Ctrl+C.

For in-memory UI development use a separate development directory without .env or set DEMO_MODE=true (do not mix live data and demo accounts). `npm run dev` is the Vite hot-reload mode; for live OAuth testing use the canonical port 3000 built server path above, or deliberately change APP_ORIGIN and callbacks to the matching front-end origin.

### Task 004A — Authorise a destination without creating a calendar

1. In [Google Cloud Console](https://console.cloud.google.com/), create a dedicated project for the ShiftSync destination. Use a different project from login, source and Busy. Follow the mandatory verification above. The same personal test account can use different clients.
2. Select the destination project. Under **APIs & Services → Library**, enable **Google Calendar API**.
3. Open **Google Auth Platform → Branding**. Configure the app name, support email and developer contact. Under **Audience**, choose External for personal testing, keep the app in Testing and add your fictional destination account to Test users.
4. Under **Data Access → Add or remove scopes**, select only `openid` and `https://www.googleapis.com/auth/calendar.app.created`. This authorises secondary calendar creation and event management on those calendars. Never add full calendar access, calendar-wide event access, email or profile to the destination request.
5. Under **Clients → Create client**, choose **Web application**. Add the exact authorised redirect URI `http://localhost:3000/auth/destination/callback` for the default local origin. If your origin differs, substitute the exact `APP_ORIGIN` including the port. Keep the client secret outside the repository.
6. Edit your existing local `.env` in an editor. Set `GOOGLE_DESTINATION_ID` and `GOOGLE_DESTINATION_SECRET` from that client. Set `GOOGLE_DESTINATION_PROJECT_NUMBER` to the independently verified numeric project number. Verify the corresponding project number for every other configured role. Keep `TOKEN_KEY`, the MongoDB settings and existing clients unchanged. Use `DEMO_MODE=false` and `APP_ORIGIN=http://localhost:3000` for this example.
7. With Docker Desktop running, run the following in the project directory. Resolve configuration errors before starting the server. Restart a running server to reload the environment.

```powershell
docker compose up -d
npm.cmd run check:local
npm.cmd run build
npm.cmd start
```

8. Open [ShiftSync](http://localhost:3000), sign in and open **Settings → Google connections → Connect destination account**. Select the intended test account. Decline if you see broader permissions. Declining preserves existing connections and does not prompt again automatically.
9. After returning to Settings, select **Check destination access**. This refreshes the access token through OAuth without requesting any calendar data. If access expired, reconnect. If the permission set differs, review that project's existing grants before retrying. For temporary failures, retry the check later.
10. Verify the master calendar and profiles are unchanged. Calendar creation and export are disabled for this milestone, including scheduled exports. Existing queued copies remain pending.

Prove persistence: restart ShiftSync, reload the browser and verify the same Google login restores workspace preferences and profiles. Then stop and start Docker Compose without deleting volumes and verify persistence again.

## 6. Source immutability acceptance test (before real data)

Use a fictional shared test calendar with reader access. Record its original event title, date/time, description, colour and sharing permissions. Run a master-only test sync. Check that events appear only in the master calendar and the original source is unchanged.

Modify a fictional source event directly from its owner's Google Calendar UI. Scan now → verify one review item → approve → verify only the copied event changes. Dismiss a change → copy remains unchanged. Cancel a test source event → removal should require approval; confirm no source modifications originate from ShiftSync. Use mocks only to verify that source-as-destination attempts fail before any Google request. Test sign-in with a different eligible tester account, verifying user isolation. All of these live checks must pass before use with actual employer data.

## 7. Later: hosted HTTPS staging for iOS

The Windows development server binds to loopback. A remote iPhone cannot use its localhost, and Google OAuth needs the actual HTTPS staging callback, not a local LAN address. Do not expose the database or forward local ports to the internet for user testing.

When local integration is verified:

- Deploy a private beta on an EU-hosted staging service with HTTPS, a separate database, encrypted storage/backups and network restrictions. Node currently listens on loopback; deploy behind a properly configured reverse proxy or update the bind/network model for the chosen hosting provider.
- Create separate staging OAuth credentials and register each callback with the actual staging HTTPS domain. Store secrets in a managed secret store, separate from frontend assets and logs.
- Set APP_ORIGIN to the exact HTTPS staging origin and ALLOWED_LOGIN_EMAILS to the developer and iOS tester's verified Google email addresses. Nonlocal live origins require HTTPS and an explicit allowlist. Google test-user lists also apply to each OAuth project.
- Do not copy the development .env or database into production. Enable only the one invited person initially. Use synthetic data for usability testing; employer/organiser approval and legal/privacy review before real calendar data.
- The tester opens the same responsive web app in Safari on iOS, no native app needed. Validate Google login, responsive layout, agenda view, modal, keyboard/VoiceOver, notifications and conflict review. Web push requires separate configuration and supported browser/device conditions; no notification channel is assumed to work without testing.

## Troubleshooting

| Symptom                       | Check                                                                                                                                                                            |
| ----------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Docker daemon unavailable     | Start Docker Desktop and wait for its engine.                                                                                                                                    |
| MongoDB auth failed           | .env must match the credentials used when the named volume was first initialized. Preserve the volume; use a documented password rotation or fresh test volume only if intended. |
| Local port 27017 occupied     | Change MONGO_PORT and matching URI port together in .env.                                                                                                                        |
| Login disabled                | Configure the login ID and secret then restart.                                                                                                                                  |
| redirect_uri_mismatch         | Use the exact localhost:3000 callback for each separate client.                                                                                                                  |
| access_denied                 | Verify Google test-user list and account policy. Never ask for a broader write scope.                                                                                            |
| Grant could not be verified   | Verify role-specific approved scopes, project isolation, consent and client ID/secret.                                                                                           |
| Sync fails after several days | Reconnect the matching Google account (Testing refresh token expiration or revocation).                                                                                          |
| Need to stop local services   | Ctrl+C for Node; docker compose stop for Mongo. Don't run down -v unless you intend to permanently delete the test database.                                                     |

Official references:

- https://developers.google.com/workspace/guides/configure-oauth-consent
- https://developers.google.com/workspace/guides/create-credentials
- https://developers.google.com/identity/protocols/oauth2/web-server
- https://developers.google.com/identity/protocols/oauth2
- https://developers.google.com/workspace/calendar/api/auth
- https://docs.docker.com/desktop/setup/install/windows-install/
- https://www.mongodb.com/docs/mongodb-shell/write-scripts/env-variables/
