# ShiftSync development instructions

## Scope and non-negotiable requirements

ShiftSync 0.2.0 is a private, local-development MERN application that aggregates matching assignments from multiple Google Calendars into a personal master calendar.

- Never modify, delete, or create anything in a source calendar.
- Source connections must use read-only Google OAuth permissions only (`calendar.events.readonly` and `calendar.calendarlist.readonly`).
- Google destination writes are allowed only for explicitly authorised calendars created by ShiftSync.
- New assignments import automatically. Changes to existing imported assignments require explicit user approval.
- Never expose credentials, tokens, private calendar data, or sensitive database values in logs, source control, or frontend code.
- Preserve multi-user data isolation. Workspace identity must come from the authenticated server session, never from a client-supplied workspace ID.
- GDPR, OWASP Top 10 security, and WCAG 2.2 AA accessibility are release priorities. The current MVP is not a compliance certification.
- Preserve the existing responsive interface and functionality. Do not regenerate the project or replace working architecture unnecessarily.
- Do not deploy the application or connect real Google Calendar accounts during local development tasks unless explicitly approved.

## Engineering workflow

- Work on one approved feature or user story at a time. Stop once its acceptance criteria are satisfied.
- GitHub is the single source of truth. Matthew owns all Git operations. Codex may inspect Git read-only but must never stage, commit, push, merge, switch branches, reset, stash, or otherwise mutate Git state.
- Inspect only relevant files and avoid rereading unchanged files. Make targeted changes to existing files and follow the existing architecture and coding conventions.
- Do not refactor unrelated code. Justify any new dependencies before adding them.
- Match testing effort to complexity and risk. Never repeat successful verification unnecessarily or weaken security, accessibility, or quality checks.
- All commits and suggested commit messages must follow the Conventional Commits format, types, and guidelines in `docs/conventional-commits.json`.
- Use the pinned Prettier version and LF line endings. Format only intended files with `npm run format -- <paths>` and verify them with `npm run format:check -- <paths>`. Keep unrelated formatting out of feature commits. Use a separate formatting commit when an existing file needs broad cleanup.
- Matthew activates the tracked pre-commit hook once per clone using the setup in `docs/conventional-commits.json`. The hook and `npm run format:staged` check complete staged files, including partially staged files. Neither writes, stages or stashes changes. Review unstaged edits before formatting a partially staged file.
- Keep secrets, dependencies and generated output out of formatting using `.prettierignore`. Formatting checks complement ESLint and do not replace security checks.
- Keep every completion report concise and include changed files, test results, outstanding issues, and a suggested conventional commit message.

## Architecture

- `client/` contains the React UI, API client, and responsive styles; Vite builds it into `dist/`.
- `server/` contains the Express API, configuration validation, session/workspace persistence, Google OAuth/API adapters, and notifications.
- `shared/engine.js` contains matching, deduplication, conflict, approval, and assignment-import rules shared by tests and the server.
- `docker/` and `compose.yaml` provide authenticated local MongoDB 7 with a named persistent volume and a least-privilege application user.
- `scripts/` contains safe local setup, environment checks, and opt-in MongoDB integration-test commands.
- `tests/` contains Node unit/API/configuration tests; `cypress/` contains browser end-to-end coverage.
- Demo mode is the default when `.env` is absent or `DEMO_MODE` is not `false`; it uses synthetic data and must never call Google, SMTP, push, or MongoDB services.
- Live mode uses MongoDB, server-side sessions, role-separated Google OAuth clients, encrypted refresh tokens, and an authenticated workspace boundary.

## Development conventions

- Use Node.js 22.9+ (Node 24 LTS is recommended) and the committed `package-lock.json`; install with `npm ci` or `npm.cmd ci` when PowerShell execution policy blocks `npm.ps1`.
- Keep source reads and destination writes in separate Google roles and clients. Validate OAuth grants against an exact role scope allowlist.
- Treat all request input as untrusted: validate with the existing Zod schemas, use session-derived identity, and retain CSRF/origin, rate-limit, security-header, and secure-cookie protections.
- Keep secrets in the local `.env` only. Never commit `.env`, credentials, tokens, private URLs, database passwords, generated logs, or test data containing private calendar information.
- Do not change the named MongoDB volume or delete database data to make setup pass. Use migrations/backups for future schema changes.
- Keep logs generic and redacted. Do not log OAuth codes, access/refresh tokens, calendar event payloads, passwords, or encryption keys.
- Maintain keyboard access, visible focus, semantic labels, responsive layouts, reduced-motion support, contrast preferences, and WCAG 2.2 AA expectations when changing UI.
- Prefer focused, minimal edits. Update existing documentation when behavior changes; do not create duplicate specifications.

## Testing expectations

Use `npm run lint` for ESLint alone. `npm run check` runs lint, tests, and the production build in order. A successful combined run covers the test and build steps below.

Before handing off a change, run the focused tests relevant to the change and, for application changes, run:

```powershell
npm test
npm run build
npm run check:local
```

For local MongoDB work, start Docker Desktop and run:

```powershell
npm ci
npm run setup:local
docker compose up -d
docker compose ps
npm run test:mongo
```

`npm run setup:local` must not overwrite an existing `.env`. `npm run check:local` may exit nonzero until Google login credentials are configured; that is an expected configuration requirement, not an application defect. Never use real Google accounts or calendars in automated tests; use demo mode, mocks, or controlled test infrastructure approved for the task.

The full release gate additionally requires Cypress/browser checks, live-provider tests with controlled accounts, adversarial tenant/source-immutability tests, dependency and threat-model review, accessibility automation plus manual keyboard/screen-reader testing, and GDPR/data-retention review. These are not implied by a passing local unit test run.
