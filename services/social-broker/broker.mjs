import { Buffer } from 'node:buffer';
import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  randomBytes,
  randomUUID,
} from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';

import { BrokerError } from './meta.mjs';

const APP_CALLBACK = 'pulsecam://auth/instagram';
const ATTEMPT_MS = 300000;
const SESSION_MS = 8 * 3600000;
const digest = (s) => createHash('sha256').update(s).digest('base64url');
const nonce = () => randomBytes(32).toString('base64url');
const bad = () => new BrokerError('invalid', 400);
const sessionError = () => new BrokerError('session', 401);
const forbidden = () => new BrokerError('access', 403);
function textId(value) {
  if (typeof value !== 'string' || !/^[\w-]{1,256}$/.test(value)) throw bad();
  return value;
}
function proof(value) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(value)) throw bad();
  return value;
}
function json(body, status = 200) {
  return Response.json(body, {
    status,
    headers: { 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' },
  });
}
function redirect(url) {
  return new Response(null, {
    status: 303,
    headers: { Location: url, 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' },
  });
}

/**
 * Host middleware supplies its signed-in browser owner and revalidates that same host
 * session on every bearer request. Only this handler mints app credentials.
 * See README.md for how to mount it behind the host's existing HTTPS sign-in.
 */
export function createSocialBroker({
  filename,
  key,
  baseUrl,
  browserSession,
  sessionActive,
  meta,
  now = Date.now,
}) {
  const base = new URL(baseUrl);
  if (
    base.protocol !== 'https:' ||
    base.username ||
    base.password ||
    base.search ||
    base.hash ||
    typeof browserSession !== 'function' ||
    typeof sessionActive !== 'function' ||
    !Buffer.isBuffer(key) ||
    key.length !== 32
  )
    throw new Error('Invalid broker configuration');
  const prefix = base.pathname.replace(/\/$/, '');
  const db = new DatabaseSync(filename);
  db.exec(`
    PRAGMA foreign_keys = ON;
    PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS attempts (id TEXT PRIMARY KEY, kind TEXT NOT NULL, expires INTEGER NOT NULL, payload TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS sessions (id TEXT PRIMARY KEY, owner TEXT NOT NULL, hostSession TEXT NOT NULL, installation TEXT NOT NULL, expires INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS grants (id TEXT PRIMARY KEY, owner TEXT NOT NULL, business TEXT NOT NULL, config TEXT NOT NULL,
      fingerprint TEXT NOT NULL UNIQUE, token TEXT NOT NULL, created INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS ended_grants (owner TEXT NOT NULL, grantId TEXT NOT NULL, ended INTEGER NOT NULL, PRIMARY KEY(owner,grantId));
    CREATE TABLE IF NOT EXISTS detaches (owner TEXT NOT NULL, grantId TEXT NOT NULL, resourceId TEXT NOT NULL, installation TEXT NOT NULL,
      operationId TEXT NOT NULL, finished INTEGER NOT NULL, PRIMARY KEY(owner,grantId,resourceId,installation,operationId));
    CREATE TABLE IF NOT EXISTS attachments (grantId TEXT NOT NULL REFERENCES grants(id) ON DELETE CASCADE, resourceId TEXT NOT NULL,
      installation TEXT NOT NULL, PRIMARY KEY(grantId, resourceId, installation));
    CREATE TABLE IF NOT EXISTS attachment_creators (grantId TEXT NOT NULL, resourceId TEXT NOT NULL, installation TEXT NOT NULL,
      operationId TEXT NOT NULL, PRIMARY KEY(grantId, resourceId, installation),
      FOREIGN KEY(grantId, resourceId, installation) REFERENCES attachments(grantId, resourceId, installation) ON DELETE CASCADE);
  `);
  const sql = (query) => db.prepare(query);
  function transaction(write) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const value = write();
      db.exec('COMMIT');
      return value;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }
  function protect(value, label) {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', key, iv);
    cipher.setAAD(Buffer.from(label));
    return Buffer.concat([
      iv,
      cipher.update(value, 'utf8'),
      cipher.final(),
      cipher.getAuthTag(),
    ]).toString('base64');
  }
  function reveal(value, label) {
    const bytes = Buffer.from(value, 'base64');
    const cipher = createDecipheriv('aes-256-gcm', key, bytes.subarray(0, 12));
    cipher.setAAD(Buffer.from(label));
    cipher.setAuthTag(bytes.subarray(-16));
    return Buffer.concat([cipher.update(bytes.subarray(12, -16)), cipher.final()]).toString('utf8');
  }
  function ticket(kind, payload, expires = now() + ATTEMPT_MS) {
    const secret = nonce();
    const id = digest(secret);
    sql('INSERT INTO attempts VALUES (?, ?, ?, ?)').run(
      id,
      kind,
      expires,
      protect(JSON.stringify(payload), kind + id),
    );
    return secret;
  }
  // Check owner and proof before atomically consuming. No await between read and DELETE RETURNING.
  function take(kind, secret, validate) {
    const id = digest(proof(secret));
    const row = sql(
      'SELECT payload, expires FROM attempts WHERE id=? AND kind=? AND expires>?',
    ).get(id, kind, now());
    if (!row) throw bad();
    const data = JSON.parse(reveal(row.payload, kind + id));
    validate(data);
    if (!sql('DELETE FROM attempts WHERE id=? AND kind=? RETURNING id').get(id, kind)) throw bad();
    return { ...data, expires: row.expires };
  }
  function callback(kind, fields, deadline) {
    const result = ticket(kind, fields, deadline);
    return redirect(APP_CALLBACK + '?' + new URLSearchParams({ state: fields.state, result }));
  }
  function validateBrowserSession(session) {
    if (!session || !Number.isSafeInteger(session.expiresAt) || session.expiresAt <= now())
      throw sessionError();
    textId(session.ownerId);
    textId(session.sessionId);
    return {
      owner: session.ownerId,
      hostSession: session.sessionId,
      hostExpiry: session.expiresAt,
    };
  }
  function validateMatch(data, session) {
    if (data.owner !== session.owner || data.hostSession !== session.hostSession)
      throw sessionError();
  }
  async function current(request) {
    const secret = request.headers.get('Authorization')?.match(/^Bearer ([\w-]{43})$/)?.[1];
    if (!secret) throw sessionError();
    const row = sql('SELECT * FROM sessions WHERE id=? AND expires>?').get(digest(secret), now());
    if (!row || !(await sessionActive(row.owner, row.hostSession))) throw sessionError();
    return row;
  }
  function assertProof(data, verifier) {
    if (digest(proof(verifier)) !== data.challenge) throw bad();
  }
  function register(owner, connection) {
    // Meta can return an existing token when two assets share one authorization.
    // Only coalesce credentials that Meta issued to the same signed-in broker owner.
    const fingerprint = createHmac('sha256', key)
      .update(owner)
      .update('\0')
      .update(connection.token)
      .digest('hex');
    const id = randomUUID();
    // A repeated consent starts a fresh selection window, even for a long-lived shared grant.
    const grant = sql(`
      INSERT INTO grants VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(fingerprint) DO UPDATE SET created=max(grants.created, excluded.created)
        WHERE grants.owner=excluded.owner AND grants.business=excluded.business AND grants.config=excluded.config
      RETURNING id, owner
    `).get(
      id,
      owner,
      connection.businessId,
      connection.configId,
      fingerprint,
      protect(connection.token, 'grant:' + id + ':' + owner),
      now(),
    );
    if (!grant) throw forbidden();
    return grant;
  }
  function pruneUnattachedGrants(timestamp) {
    sql(
      'DELETE FROM grants WHERE created<=? AND NOT EXISTS (SELECT 1 FROM attachments WHERE grantId=grants.id)',
    ).run(timestamp - ATTEMPT_MS);
  }
  function result(grant, connection) {
    return json({
      grantId: grant.id,
      ownerId: grant.owner,
      resources: connection.resources,
      permissions: connection.permissions,
    });
  }
  async function handle(request) {
    const url = new URL(request.url);
    if (url.origin !== base.origin || !url.pathname.startsWith(prefix + '/'))
      return json({ error: 'invalid' }, 404);
    const path = url.pathname.slice(prefix.length);
    const q = url.searchParams;
    const timestamp = now();
    sql('DELETE FROM attempts WHERE expires<=?').run(timestamp);
    // A detached operation can only have an in-flight request within its 8-hour app session.
    sql('DELETE FROM detaches WHERE finished<?').run(timestamp - 2 * SESSION_MS);
    sql('DELETE FROM ended_grants WHERE ended<?').run(timestamp - 90 * 86400000);
    sql('DELETE FROM sessions WHERE expires<=?').run(timestamp);
    pruneUnattachedGrants(timestamp);
    if (
      request.method === 'GET' &&
      ['/session/browser', '/instagram/browser', '/instagram/callback'].includes(path)
    ) {
      const identified = await browserSession(request);
      if (identified instanceof Response) return identified;
      const host = validateBrowserSession(identified);
      if (path === '/session/browser') {
        return callback('login', {
          ...host,
          installation: textId(q.get('installation')),
          state: proof(q.get('state')),
          challenge: proof(q.get('challenge')),
        });
      }
      if (path === '/instagram/browser') {
        const start = take('start', q.get('ticket'), (v) => validateMatch(v, host));
        return redirect(meta.loginUrl(ticket('meta', start, start.expires)));
      }
      const auth = take('meta', q.get('state'), (v) => validateMatch(v, host));
      const code = q.get('code');
      if (typeof code === 'string' && code.length > 4096) throw bad();
      return callback('instagram', { ...auth, code: q.has('error') ? null : code }, auth.expires);
    }
    if (
      request.method !== 'POST' ||
      !request.headers.get('content-type')?.startsWith('application/json')
    )
      return json({ error: 'invalid' }, 404);
    const body = await request.json().catch(() => {
      throw bad();
    });
    if (!body || typeof body !== 'object') throw bad();
    if (path === '/session/redeem') {
      const data = take('login', body.result, (v) => assertProof(v, body.verifier));
      if (!(await sessionActive(data.owner, data.hostSession))) throw sessionError();
      const token = nonce();
      const expiresAt = Math.min(data.hostExpiry, now() + SESSION_MS);
      if (expiresAt <= now()) throw sessionError();
      sql('INSERT INTO sessions VALUES (?, ?, ?, ?, ?)').run(
        digest(token),
        data.owner,
        data.hostSession,
        data.installation,
        expiresAt,
      );
      return json({ ownerId: data.owner, token, expiresAt });
    }
    const session = await current(request);
    if (path === '/session/logout') {
      sql('DELETE FROM sessions WHERE id=?').run(session.id);
      return json({});
    }
    if (path === '/session/check') return json({ ownerId: session.owner });
    if (path === '/instagram/start') {
      return json({
        ticket: ticket('start', {
          owner: session.owner,
          hostSession: session.hostSession,
          appSession: session.id,
          state: proof(body.state),
          challenge: proof(body.challenge),
        }),
      });
    }
    if (path === '/instagram/complete') {
      const data = take('instagram', body.result, (v) => {
        validateMatch(v, session);
        if (v.appSession !== session.id) throw sessionError();
        assertProof(v, body.verifier);
      });
      if (!data.code) throw new BrokerError('cancelled', 403);
      const connection = await meta.exchange(data.code);
      await current(request);
      return result(register(session.owner, connection), connection);
    }
    // A new client calls select so an older worker that cannot cancel by creator will reject it.
    const selecting = path === '/instagram/select' || path === '/instagram/attach';
    if (
      !selecting &&
      ![
        '/instagram/check',
        '/instagram/detach',
        '/instagram/cancel-attach',
        '/instagram/revoke',
      ].includes(path)
    )
      return json({ error: 'invalid' }, 404);
    const id = textId(body.grantId);
    const grant = sql('SELECT * FROM grants WHERE id=? AND owner=?').get(id, session.owner);
    if (path === '/instagram/detach' || path === '/instagram/cancel-attach') {
      const resource = textId(body.resourceId);
      const operationId = textId(body.operationId);
      if (grant)
        transaction(() => {
          const receipted = sql('INSERT OR IGNORE INTO detaches VALUES (?,?,?,?,?,?)').run(
            session.owner,
            id,
            resource,
            session.installation,
            operationId,
            now(),
          );
          if (!receipted.changes) return;
          const binding = [id, resource, session.installation];
          // A reconnect may have verified an existing binding, including one from an older
          // broker database. Only undo this operation's insert when compensating a failed save.
          if (
            path === '/instagram/detach' ||
            sql(
              'SELECT 1 FROM attachment_creators WHERE grantId=? AND resourceId=? AND installation=? AND operationId=?',
            ).get(...binding, operationId)
          )
            sql('DELETE FROM attachments WHERE grantId=? AND resourceId=? AND installation=?').run(
              ...binding,
            );
          pruneUnattachedGrants(now());
        });
      return json({});
    }
    if (
      path === '/instagram/revoke' &&
      sql('SELECT 1 FROM ended_grants WHERE owner=? AND grantId=?').get(session.owner, id)
    )
      return json({});
    if (!grant) throw forbidden();
    const token = reveal(grant.token, 'grant:' + id + ':' + session.owner);
    if (path === '/instagram/revoke') {
      if (!(await meta.accessEnded(token))) throw new BrokerError('manual-revocation', 409);
      await current(request);
      transaction(() => {
        sql('INSERT OR IGNORE INTO ended_grants VALUES (?,?,?)').run(session.owner, id, now());
        sql('DELETE FROM grants WHERE id=? AND owner=?').run(id, session.owner);
      });
      return json({});
    }
    const resource = textId(body.resourceId);
    const operationId = selecting ? textId(body.operationId) : null;
    const cancelledAttach = () =>
      sql(
        'SELECT 1 FROM detaches WHERE owner=? AND grantId=? AND resourceId=? AND installation=? AND operationId=?',
      ).get(session.owner, id, resource, session.installation, operationId);
    if (operationId && cancelledAttach()) throw new BrokerError('cancelled', 409);
    const connection = await meta.inspect(token);
    await current(request);
    if (
      connection.businessId !== grant.business ||
      connection.configId !== grant.config ||
      !connection.resources.some((r) => r.id === resource) ||
      !sql('SELECT 1 FROM grants WHERE id=?').get(id)
    )
      throw forbidden();
    if (operationId) {
      // A timeout can send compensating detach while Graph is still checking access.
      // Check the same durable operation ID under the writer lock across broker workers.
      transaction(() => {
        if (cancelledAttach()) throw new BrokerError('cancelled', 409);
        if (!sql('SELECT 1 FROM grants WHERE id=? AND owner=?').get(id, session.owner))
          throw forbidden();
        const binding = [id, resource, session.installation];
        if (sql('INSERT OR IGNORE INTO attachments VALUES (?,?,?)').run(...binding).changes) {
          sql('INSERT INTO attachment_creators VALUES (?,?,?,?)').run(...binding, operationId);
        }
      });
    } else if (
      !sql('SELECT 1 FROM attachments WHERE grantId=? AND resourceId=? AND installation=?').get(
        id,
        resource,
        session.installation,
      )
    )
      throw forbidden();
    return result(grant, {
      ...connection,
      resources: connection.resources.filter((r) => r.id === resource),
    });
  }
  return {
    async handle(request) {
      try {
        return await handle(request);
      } catch (error) {
        // A fetch error may contain a URL with credentials. Never send or log upstream exceptions.
        return error instanceof BrokerError
          ? json({ error: error.message }, error.status)
          : json({ error: 'unavailable' }, 503);
      }
    },
    close() {
      db.close();
    },
  };
}
