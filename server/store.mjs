// Nova Horizon storage. PostgreSQL is the production default
// (DATABASE_URL); a local JSON file is the honest single-container
// fallback when no database is configured. Both implement the same
// interface so the server never fakes persistence it does not have.
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

export const newId = () => randomUUID();

const USER_COLUMNS = [
  'id', 'email', 'username', 'display_name', 'role', 'password_hash',
  'totp_secret', 'totp_enabled', 'email_verified', 'must_change_password',
  'terms_version', 'terms_accepted_at', 'session_version', 'workspace_name',
  'reset_token_hash', 'reset_expires_at', 'verify_token_hash', 'created_at',
  'disabled',
];

function rowToUser(r) {
  if (!r) return null;
  return {
    id: r.id, email: r.email, username: r.username,
    displayName: r.display_name, role: r.role,
    passwordHash: r.password_hash, totpSecret: r.totp_secret,
    totpEnabled: Boolean(r.totp_enabled),
    emailVerified: Boolean(r.email_verified),
    mustChangePassword: Boolean(r.must_change_password),
    termsVersion: r.terms_version, termsAcceptedAt: r.terms_accepted_at,
    sessionVersion: Number(r.session_version || 1),
    workspaceName: r.workspace_name,
    resetTokenHash: r.reset_token_hash, resetExpiresAt: r.reset_expires_at,
    verifyTokenHash: r.verify_token_hash, createdAt: r.created_at,
    disabled: Boolean(r.disabled),
  };
}

const FIELD_TO_COLUMN = {
  displayName: 'display_name', passwordHash: 'password_hash',
  totpSecret: 'totp_secret', totpEnabled: 'totp_enabled',
  emailVerified: 'email_verified', mustChangePassword: 'must_change_password',
  termsVersion: 'terms_version', termsAcceptedAt: 'terms_accepted_at',
  sessionVersion: 'session_version', workspaceName: 'workspace_name',
  resetTokenHash: 'reset_token_hash', resetExpiresAt: 'reset_expires_at',
  verifyTokenHash: 'verify_token_hash', disabled: 'disabled',
};

export class PgStore {
  constructor(pool) { this.pool = pool; this.kind = 'postgresql'; }

  async init() {
    await this.pool.query(`
      CREATE TABLE IF NOT EXISTS horizon_users (
        id TEXT PRIMARY KEY,
        email TEXT UNIQUE NOT NULL,
        username TEXT UNIQUE,
        display_name TEXT NOT NULL,
        role TEXT NOT NULL DEFAULT 'member',
        password_hash TEXT,
        totp_secret TEXT,
        totp_enabled BOOLEAN NOT NULL DEFAULT FALSE,
        email_verified BOOLEAN NOT NULL DEFAULT FALSE,
        must_change_password BOOLEAN NOT NULL DEFAULT FALSE,
        terms_version TEXT,
        terms_accepted_at TIMESTAMPTZ,
        session_version INTEGER NOT NULL DEFAULT 1,
        workspace_name TEXT,
        reset_token_hash TEXT,
        reset_expires_at TIMESTAMPTZ,
        verify_token_hash TEXT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        disabled BOOLEAN NOT NULL DEFAULT FALSE
      );
      ALTER TABLE horizon_users
        ADD COLUMN IF NOT EXISTS disabled BOOLEAN NOT NULL DEFAULT FALSE;
      CREATE TABLE IF NOT EXISTS horizon_settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
      );
      CREATE TABLE IF NOT EXISTS horizon_activity (
        id TEXT PRIMARY KEY,
        user_id TEXT,
        kind TEXT NOT NULL,
        title TEXT NOT NULL,
        detail TEXT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now()
      );`);
  }

  async countUsers() {
    const r = await this.pool.query('SELECT COUNT(*)::int AS n FROM horizon_users');
    return r.rows[0].n;
  }

  async getUserById(id) {
    const r = await this.pool.query(
      `SELECT ${USER_COLUMNS.join(',')} FROM horizon_users WHERE id = $1`, [id]);
    return rowToUser(r.rows[0]);
  }

  async getUserByLogin(login) {
    const key = String(login || '').trim().toLowerCase();
    const r = await this.pool.query(
      `SELECT ${USER_COLUMNS.join(',')} FROM horizon_users
       WHERE lower(email) = $1 OR lower(username) = $1`, [key]);
    return rowToUser(r.rows[0]);
  }

  async createUser(u) {
    await this.pool.query(
      `INSERT INTO horizon_users (${USER_COLUMNS.join(',')})
       VALUES (${USER_COLUMNS.map((_, i) => `$${i + 1}`).join(',')})`,
      [u.id, u.email, u.username || null, u.displayName, u.role,
       u.passwordHash || null, u.totpSecret || null, Boolean(u.totpEnabled),
       Boolean(u.emailVerified), Boolean(u.mustChangePassword),
       u.termsVersion || null, u.termsAcceptedAt || null,
       u.sessionVersion || 1, u.workspaceName || null,
       u.resetTokenHash || null, u.resetExpiresAt || null,
       u.verifyTokenHash || null, u.createdAt || new Date().toISOString(),
       Boolean(u.disabled)]);
    return this.getUserById(u.id);
  }

  async updateUser(id, patch) {
    const sets = []; const values = [];
    for (const [field, value] of Object.entries(patch)) {
      const col = FIELD_TO_COLUMN[field] || (USER_COLUMNS.includes(field) ? field : null);
      if (!col) continue;
      values.push(value); sets.push(`${col} = $${values.length}`);
    }
    if (!sets.length) return this.getUserById(id);
    values.push(id);
    await this.pool.query(
      `UPDATE horizon_users SET ${sets.join(', ')} WHERE id = $${values.length}`, values);
    return this.getUserById(id);
  }

  async listUsers() {
    const r = await this.pool.query(
      `SELECT ${USER_COLUMNS.join(',')} FROM horizon_users ORDER BY created_at, email`);
    return r.rows.map(rowToUser);
  }

  async getUserByTokenHash(kind, hash) {
    const column = kind === 'reset' ? 'reset_token_hash'
      : kind === 'verify' ? 'verify_token_hash' : null;
    if (!column || !hash) return null;
    const r = await this.pool.query(
      `SELECT ${USER_COLUMNS.join(',')} FROM horizon_users WHERE ${column} = $1`,
      [hash]);
    return rowToUser(r.rows[0]);
  }

  async getSetting(key) {
    const r = await this.pool.query(
      'SELECT value FROM horizon_settings WHERE key = $1', [key]);
    if (!r.rows[0]) return null;
    try { return JSON.parse(r.rows[0].value); } catch { return null; }
  }

  async setSetting(key, value) {
    await this.pool.query(
      `INSERT INTO horizon_settings (key, value, updated_at) VALUES ($1,$2,now())
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`,
      [key, JSON.stringify(value)]);
    return value;
  }

  async addActivity(entry) {
    await this.pool.query(
      'INSERT INTO horizon_activity (id, user_id, kind, title, detail) VALUES ($1,$2,$3,$4,$5)',
      [entry.id, entry.userId || null, entry.kind, entry.title, entry.detail || null]);
  }

  async listActivity(limit = 50) {
    const r = await this.pool.query(
      'SELECT id, user_id, kind, title, detail, created_at FROM horizon_activity ORDER BY created_at DESC LIMIT $1',
      [limit]);
    return r.rows.map((x) => ({
      id: x.id, userId: x.user_id, kind: x.kind, title: x.title,
      detail: x.detail || '', createdAt: x.created_at,
    }));
  }
}

export class JsonStore {
  constructor(file) {
    this.file = file; this.kind = 'json-file';
    this.state = { users: [], activity: [], settings: {} };
  }

  async init() {
    await mkdir(path.dirname(this.file), { recursive: true });
    try {
      this.state = { users: [], activity: [], settings: {},
        ...JSON.parse(await readFile(this.file, 'utf8')) };
      this.state.settings = this.state.settings || {};
    } catch { await this.save(); }
  }

  async save() {
    const tmp = `${this.file}.tmp`;
    await writeFile(tmp, JSON.stringify(this.state, null, 2));
    await rename(tmp, this.file);
  }

  async countUsers() { return this.state.users.length; }

  async getUserById(id) {
    return this.state.users.find((u) => u.id === id) || null;
  }

  async getUserByLogin(login) {
    const key = String(login || '').trim().toLowerCase();
    return this.state.users.find(
      (u) => u.email.toLowerCase() === key
        || (u.username && u.username.toLowerCase() === key)) || null;
  }

  async createUser(u) {
    const user = { sessionVersion: 1, totpEnabled: false, ...u };
    this.state.users.push(user);
    await this.save();
    return user;
  }

  async updateUser(id, patch) {
    const user = await this.getUserById(id);
    if (!user) return null;
    Object.assign(user, patch);
    await this.save();
    return user;
  }

  async listUsers() { return [...this.state.users]; }

  async getUserByTokenHash(kind, hash) {
    const field = kind === 'reset' ? 'resetTokenHash'
      : kind === 'verify' ? 'verifyTokenHash' : null;
    if (!field || !hash) return null;
    return this.state.users.find((u) => u[field] === hash) || null;
  }

  async getSetting(key) {
    return key in this.state.settings ? this.state.settings[key] : null;
  }

  async setSetting(key, value) {
    this.state.settings[key] = value;
    await this.save();
    return value;
  }

  async addActivity(entry) {
    this.state.activity.unshift(entry);
    this.state.activity = this.state.activity.slice(0, 500);
    await this.save();
  }

  async listActivity(limit = 50) {
    return this.state.activity.slice(0, limit);
  }
}

export async function createStore(env = process.env) {
  if (env.DATABASE_URL) {
    const { default: pg } = await import('pg');
    const pool = new pg.Pool({ connectionString: env.DATABASE_URL });
    const store = new PgStore(pool);
    await store.init();
    return store;
  }
  const file = env.HORIZON_DATA_FILE
    || path.join(process.cwd(), 'data', 'horizon.json');
  const store = new JsonStore(file);
  await store.init();
  return store;
}
