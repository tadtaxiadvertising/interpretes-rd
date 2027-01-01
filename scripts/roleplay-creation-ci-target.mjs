/**
 * Only for disposable CI databases. Do not reuse this guard for production.
 * Never give pg an untrusted connectionString after validating its authority:
 * query parameters can override the host, database, user and other options.
 * @param {Readonly<Record<string, string | undefined>>} env
 */
export function readRoleplayCreationCiTarget(env) {
  const raw = env.DATABASE_URL;
  const requestedPort = env.CI_DISPOSABLE_PG_PORT ?? '5432';
  const requestedDatabase = env.CI_DISPOSABLE_PG_DATABASE ?? 'interpreters_e2e';
  const port = Number(requestedPort);
  if (!raw || env.CI !== 'true' || env.NODE_ENV === 'production') {
    throw new Error('Disposable PostgreSQL CI required.');
  }
  if (!/^(?:[1-9][0-9]{0,4})$/.test(requestedPort) ||
      !Number.isInteger(port) || port < 1024 || port > 65535) {
    throw new Error('Non-isolated PostgreSQL target rejected.');
  }
  if (requestedDatabase !== 'interpreters_e2e' &&
      !/^interpreters_e2e_local_[a-f0-9]{12}$/.test(requestedDatabase)) {
    throw new Error('Non-isolated PostgreSQL target rejected.');
  }
  try {
    const url = new URL(raw);
    if (!['postgres:', 'postgresql:'].includes(url.protocol) ||
        !['localhost', '127.0.0.1'].includes(url.hostname) ||
        url.pathname !== '/' + requestedDatabase || url.username !== 'postgres' ||
        url.port !== String(port) || url.hash || !url.password) {
      throw new Error();
    }
    const allowed = new Map([['schema', 'public'], ['sslmode', 'disable']]);
    const seen = new Set();
    for (const [key, value] of url.searchParams) {
      if (seen.has(key) || !allowed.has(key) || allowed.get(key) !== value) throw new Error();
      seen.add(key);
    }
    const password = decodeURIComponent(url.password);
    if (!password || password.includes('\0')) throw new Error();
    return {
      host: '127.0.0.1', port, user: 'postgres', password,
      database: requestedDatabase, ssl: false,
      connectionTimeoutMillis: 5000, statement_timeout: 15000, query_timeout: 20000,
    };
  } catch {
    // Never disclose an input URI or credentials, even for malformed URLs.
    throw new Error('Non-isolated PostgreSQL target rejected.');
  }
}
