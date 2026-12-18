# Test strategy and recorded MVP checks

Run `npm test` (Node) and `npm run build`. Run demo server separately, then `npm run e2e` (Cypress). Cypress tests use fictional calendars and no live credentials.

## Recorded checks

- 13 Node unit/integration tests: matching, Work fallback, deduplication, historical source changes and approval, cancellation, overlap, read-only scopes and destination guards, arbitrary URLs, authenticated encryption and tenant binding, Express user isolation/CSRF, local-only notes.
- Build: Vite production bundle.
- Chromium smoke (independent Playwright harness): desktop 1440 × 1000, tablet 820 × 1180, phone 390 × 844 and small phone 320 × 740; viewport width equal to document width. Tested creating a new sync through dialog, automatic import, simulate source change and approve change, mobile agenda default and mobile navigation, dark/light switch. Screenshots visually inspected. These are exploratory checks, not a complete device matrix.
- Cypress specs supplied, but Cypress 14.5.4 binary download received HTTP 403 in the development environment. The Cypress suite was not run. Run in a local/CI environment with access to the Cypress download server.

## Follow-up test plan

Test high contrast, large text, reduced motion and keyboard/screen reader interaction on Windows and macOS; VoiceOver on iOS, TalkBack on Android, NVDA on Windows. Test portrait/landscape/tablet and 200% zoom. Add axe checks to CI and reflow at 320 CSS px. Add a full production threat model and real Google integration tests using controlled test accounts before beta. Verify calendar source immutability at network and provider scope levels. No live Google / SMTP / VAPID credentials were provided; adapters are unverified with real providers.

- An automated axe-core scan (WCAG A/AA tags, including WCAG 2.2 tags) was run on the desktop dark/light master calendar and sync dialog steps. Found and corrected dark theme contrast and visible/accessibility name mismatch issues. Full application-wide audit and manual WCAG validation remain outstanding.

## 0.2.0 integration update

- Unit/API tests: 20 passed, one opt-in Mongo test skipped because Docker and MongoDB were not available in the development environment. The React bundle compiled successfully.
- Added real DB test command `npm run test:mongo`: requires authenticated local Docker MongoDB; randomized test collections, persistence across connections, tenant separation, expired sessions and concurrent single-use OAuth consumption.
- Added scope allowlist, missing grant, role config, invite email and provider request tests using mock Google HTTP clients. The tests verify source GET-only behavior, private free/busy query, and no outbound HTTP call for a protected destination. Real OAuth sign-in, Google Calendar data access, Docker container initialization and actual iOS Safari are not verified yet. User testing is gated on local acceptance checklist in WINDOWS-SETUP.md.
- Final 0.2.0 Chromium smoke check (desktop 1440 × 1000, mobile 390 × 844): demo Settings loaded, Google-role controls correctly showed demo-only status, no horizontal overflow or browser JS errors. Setup generator test passed with no overwritten .env or printed secrets.
