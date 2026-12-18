import { existsSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
const file = fileURLToPath(new URL('../.env', import.meta.url));
if (existsSync(file)) {
  console.error(
    'Existing .env preserved. See .env.example to add missing settings, or back up your existing file first.',
  );
  process.exitCode = 1;
} else {
  const root = randomBytes(24).toString('hex'),
    app = randomBytes(24).toString('hex'),
    token = randomBytes(32).toString('base64');
  const config = `# Local development only. Do not commit this file.
DEMO_MODE=false
PORT=3000
APP_ORIGIN=http://localhost:3000
MONGO_ROOT_USER=shiftsync_root
MONGO_ROOT_PASSWORD=${root}
MONGO_APP_USER=shiftsync_app
MONGO_APP_PASSWORD=${app}
MONGO_PORT=27017
MONGO_URI=mongodb://shiftsync_app:${app}@127.0.0.1:27017/shiftsync?authSource=shiftsync
TOKEN_KEY=${token}
# Fill these Google Cloud Web client credentials locally. Do not send them in chat.
GOOGLE_LOGIN_ID=
GOOGLE_LOGIN_PROJECT_NUMBER=
GOOGLE_LOGIN_SECRET=
GOOGLE_SOURCE_ID=
GOOGLE_SOURCE_PROJECT_NUMBER=
GOOGLE_SOURCE_SECRET=
GOOGLE_BUSY_ID=
GOOGLE_BUSY_PROJECT_NUMBER=
GOOGLE_BUSY_SECRET=
GOOGLE_DESTINATION_ID=
GOOGLE_DESTINATION_PROJECT_NUMBER=
GOOGLE_DESTINATION_SECRET=
# Optional: comma-separated verified Google email addresses for a private staging beta.
ALLOWED_LOGIN_EMAILS=
SMTP_URL=
MAIL_FROM=
VAPID_PUBLIC_KEY=
VAPID_PRIVATE_KEY=
VAPID_SUBJECT=
`;
  writeFileSync(file, config, { flag: 'wx', mode: 0o600 });
  console.log(
    'Created .env with unique local MongoDB passwords and encryption key. No secrets printed. Fill Google OAuth credentials before enabling integrations.',
  );
}
