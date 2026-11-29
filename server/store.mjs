import { DatabaseSync } from 'node:sqlite';
import { randomUUID, randomBytes, createCipheriv, createDecipheriv } from 'node:crypto';
import { mkdirSync, existsSync, readFileSync, writeFileSync, chmodSync } from 'node:fs';
import { dirname, join } from 'node:path';

export function localCodec(directory) {
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const path = join(directory, 'local-data.key');
  if (!existsSync(path)) writeFileSync(path, randomBytes(32), { mode: 0o600, flag: 'wx' });
  const key = readFileSync(path);
  if (key.length !== 32) throw new Error('本地加密密钥无效');
  return {
    encode(value) { const iv = randomBytes(12); const c = createCipheriv('aes-256-gcm', key, iv);
      const data = Buffer.concat([c.update(JSON.stringify(value), 'utf8'), c.final()]);
      return Buffer.concat([iv, c.getAuthTag(), data]).toString('base64'); },
    decode(value) { const raw = Buffer.from(value, 'base64'); const d = createDecipheriv('aes-256-gcm', key, raw.subarray(0, 12));
      d.setAuthTag(raw.subarray(12, 28)); return JSON.parse(Buffer.concat([d.update(raw.subarray(28)), d.final()]).toString('utf8')); }
  };
}

export class Store {
  constructor(path, codec) {
    if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    this.codec = codec; this.db = new DatabaseSync(path);
    this.decoded = new Map();
    this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA secure_delete=ON;
      CREATE TABLE IF NOT EXISTS entities(id TEXT PRIMARY KEY,kind TEXT NOT NULL,profile TEXT NOT NULL,rev INTEGER NOT NULL,payload TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS entity_scope ON entities(kind,profile);
      CREATE TABLE IF NOT EXISTS message_scope(message_id TEXT PRIMARY KEY,profile TEXT NOT NULL,conversation_id TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS message_conversation ON message_scope(profile,conversation_id);
      PRAGMA user_version=1;`);
    if (path !== ':memory:') { try { chmodSync(path, 0o600); } catch {} }
  }
  list(kind, profile) {
    const rows = profile === undefined ? this.db.prepare('SELECT * FROM entities WHERE kind=? ORDER BY rowid DESC').all(kind)
      : this.db.prepare('SELECT * FROM entities WHERE kind=? AND profile=? ORDER BY rowid DESC').all(kind, profile);
    return rows.map(row => this.decodeRow(row));
  }
  decodeRow(row) {
    const cached = this.decoded.get(row.id);
    if (cached?.revision === row.rev) return cached;
    const decoded = { ...this.codec.decode(row.payload), id: row.id, revision: row.rev };
    this.decoded.set(row.id, decoded);
    return decoded;
  }
  conversationMessages(profileId, conversationId) {
    // Backfill the scope index once for databases created before this table existed.
    const missing = this.db.prepare(`SELECT e.id,e.rev,e.payload FROM entities e
      LEFT JOIN message_scope s ON s.message_id=e.id
      WHERE e.kind='wechat_message' AND e.profile=? AND s.message_id IS NULL`).all(profileId);
    const backfill = () => {
      const insert = this.db.prepare('INSERT OR IGNORE INTO message_scope VALUES(?,?,?)');
      for (const row of missing) {
        const message = this.decodeRow(row);
        insert.run(row.id, profileId, message.conversationId);
      }
    };
    if (missing.length) this.db.isTransaction ? backfill() : this.transaction(backfill);
    const rows = this.db.prepare(`SELECT e.* FROM entities e
      JOIN message_scope s ON s.message_id=e.id
      WHERE e.kind='wechat_message' AND s.profile=? AND s.conversation_id=?
      ORDER BY e.rowid DESC`).all(profileId, conversationId);
    return rows.map(row => this.decodeRow(row));
  }
  get(id, kind) {
    const row = this.db.prepare('SELECT * FROM entities WHERE id=? AND kind=?').get(id, kind);
    if (!row) throw new Error('记录不存在或已删除');
    return this.decodeRow(row);
  }
  put(kind, value) {
    const id = value.id || randomUUID();
    const previous = this.db.prepare('SELECT rev,kind FROM entities WHERE id=?').get(id);
    if (previous && previous.kind !== kind) throw new Error('记录类型不匹配');
    const revision = (previous?.rev || 0) + 1;
    const next = { ...value, id, updatedAt: new Date().toISOString(), createdAt: value.createdAt || new Date().toISOString() };
    delete next.revision;
    this.db.prepare('INSERT INTO entities VALUES(?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET rev=excluded.rev,payload=excluded.payload')
      .run(id, kind, value.profileId || '', revision, this.codec.encode(next));
    this.decoded.delete(id);
    if (kind === 'wechat_message') this.db.prepare('INSERT INTO message_scope VALUES(?,?,?) ON CONFLICT(message_id) DO UPDATE SET profile=excluded.profile,conversation_id=excluded.conversation_id')
      .run(id, value.profileId || '', value.conversationId);
    return { ...next, revision };
  }
  remove(id, kind) {
    this.db.prepare('DELETE FROM entities WHERE id=? AND kind=?').run(id, kind);
    this.decoded.delete(id);
    if (kind === 'wechat_message') this.db.prepare('DELETE FROM message_scope WHERE message_id=?').run(id);
  }
  transaction(work) { this.db.exec('BEGIN IMMEDIATE'); try { const value = work(); this.db.exec('COMMIT'); return value; }
    catch (error) { this.db.exec('ROLLBACK'); this.decoded.clear(); throw error; } }
  close() { this.decoded.clear(); this.db.close(); }
}
