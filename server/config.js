export const ROLES = ['login', 'source', 'busy', 'destination'];
// A numeric client prefix is a consistency check. Operators must independently
// verify project ownership in Cloud Console before enabling provider revocation.
export function validateProjects(env, requireVerification = false) {
  const projects = new Set();
  for (const role of ROLES) {
    const prefix = 'GOOGLE_' + role.toUpperCase(),
      id = env[prefix + '_ID'],
      number = env[prefix + '_PROJECT_NUMBER'];
    if (!id && !env[prefix + '_SECRET'] && !number) continue;
    const project = /^([1-9]\d*)-[a-zA-Z0-9_-]+\.apps\.googleusercontent\.com$/.exec(id || '')?.[1];
    if (!project || !env[prefix + '_SECRET'] || projects.has(project))
      throw Error('Use separate Google Cloud projects and valid web clients for each OAuth role.');
    if ((requireVerification || number) && number !== project)
      throw Error('Verify the Google Cloud project number for ' + role + '.');
    projects.add(project);
  }
}
export function getConfiguredRoles(env = process.env) {
  return Object.fromEntries(
    ROLES.map((role) => [
      role,
      Boolean(
        env['GOOGLE_' + role.toUpperCase() + '_ID'] &&
        env['GOOGLE_' + role.toUpperCase() + '_SECRET'],
      ),
    ]),
  );
}
export function validateConfig(env = process.env) {
  const port = Number(env.PORT || 3000);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw Error('PORT must be a valid port');
  const demo = env.DEMO_MODE !== 'false',
    origin = env.APP_ORIGIN || 'http://localhost:' + port;
  let u;
  try {
    u = new URL(origin);
  } catch {
    throw Error('APP_ORIGIN must be an exact URL origin');
  }
  if (origin !== u.origin || !['http:', 'https:'].includes(u.protocol) || u.username || u.password)
    throw Error('APP_ORIGIN must be an exact origin without a trailing slash');
  if (!demo) {
    if (!env.MONGO_URI || !/^mongodb(\+srv)?:\/\//.test(env.MONGO_URI))
      throw Error('Live mode requires MONGO_URI');
    if (Buffer.from(env.TOKEN_KEY || '', 'base64').length !== 32)
      throw Error('Live mode requires a 32-byte TOKEN_KEY');
    const ids = [];
    for (const role of ROLES) {
      const prefix = 'GOOGLE_' + role.toUpperCase(),
        id = env[prefix + '_ID'],
        secret = env[prefix + '_SECRET'];
      if (Boolean(id) !== Boolean(secret))
        throw Error('Both client ID and secret are required for ' + role);
      if (id) ids.push(id);
    }
    if (new Set(ids).size !== ids.length)
      throw Error('Use separate Google OAuth clients for each role');
    // Destination consent is available only after every configured project is verified.
    validateProjects(env, Boolean(env.GOOGLE_DESTINATION_ID));
    if (u.protocol !== 'https:' && !['localhost', '127.0.0.1', '[::1]'].includes(u.hostname))
      throw Error('Non-loopback live OAuth requires HTTPS');
    if (
      (env.NODE_ENV === 'production' ||
        !['localhost', '127.0.0.1', '[::1]'].includes(u.hostname)) &&
      (u.protocol !== 'https:' || !env.ALLOWED_LOGIN_EMAILS?.trim())
    )
      throw Error('Staging requires HTTPS and an explicit tester email allowlist');
  }
  return { demo, port, origin, roles: getConfiguredRoles(env) };
}
export function loginAllowed(identity, env = process.env) {
  if (!identity?.sub || identity.email_verified !== true || typeof identity.email !== 'string')
    return false;
  const allowed = String(env.ALLOWED_LOGIN_EMAILS || '')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  return !allowed.length || allowed.includes(identity.email.toLowerCase());
}
