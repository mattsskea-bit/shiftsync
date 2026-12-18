import nodemailer from 'nodemailer';
import webpush from 'web-push';
const mail = Boolean(process.env.SMTP_URL && process.env.MAIL_FROM),
  push = Boolean(
    process.env.VAPID_PUBLIC_KEY && process.env.VAPID_PRIVATE_KEY && process.env.VAPID_SUBJECT,
  );
const smtp = mail ? nodemailer.createTransport(process.env.SMTP_URL) : null;
if (push)
  webpush.setVapidDetails(
    process.env.VAPID_SUBJECT,
    process.env.VAPID_PUBLIC_KEY,
    process.env.VAPID_PRIVATE_KEY,
  );
export const capabilities = {
  email: mail,
  push,
  publicKey: push ? process.env.VAPID_PUBLIC_KEY : null,
};
// Known push providers only. No arbitrary URLs, redirects or user-provided SMTP servers.
export function validSubscription(s) {
  const u = new URL(s.endpoint);
  return (
    u.protocol === 'https:' &&
    !u.username &&
    !u.password &&
    !u.port &&
    [
      'fcm.googleapis.com',
      'updates.push.services.mozilla.com',
      'web.push.apple.com',
      'wns2-by3p.notify.windows.com',
    ].includes(u.hostname) &&
    s.endpoint.length < 2048 &&
    /^[A-Za-z0-9_-]+$/.test(s.keys.p256dh) &&
    /^[A-Za-z0-9_-]+$/.test(s.keys.auth)
  );
}
export async function deliver(state, origin) {
  const pending = state.notifications.filter(
    (n) => !n.externalProcessed && Date.parse(n.at) > Date.now() - 86400000,
  );
  if (!pending.length) return;
  // Generic external notification: no employee identifiers, source names or event data.
  for (const n of pending) {
    const payload = JSON.stringify({
      title: 'ShiftSync schedule update',
      body: 'Open ShiftSync to see your latest schedule updates.',
    });
    if (mail && state.preferences.email && state.email) {
      try {
        await smtp.sendMail({
          from: process.env.MAIL_FROM,
          to: state.email,
          subject: 'ShiftSync schedule update',
          text: 'Open ShiftSync to review your schedule changes: ' + origin,
        });
        n.emailStatus = 'sent';
      } catch {
        n.emailStatus = 'failed';
      }
    }
    if (push && state.preferences.push && state.subscription) {
      try {
        await webpush.sendNotification(state.subscription, payload, { TTL: 3600, timeout: 10000 });
        n.pushStatus = 'sent';
      } catch {
        n.pushStatus = 'failed';
      }
    }
    n.externalProcessed = true;
  }
}
