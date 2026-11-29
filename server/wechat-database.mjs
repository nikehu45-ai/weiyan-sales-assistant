import { readdirSync, statSync, openSync, readSync, closeSync, existsSync } from 'node:fs';
import { join, basename } from 'node:path';

const MAX_DIRECTORIES = 1200;
const MAX_DEPTH = 6;
const SQLITE_HEADER = Buffer.from('SQLite format 3\0');

function inspectFile(path) {
  const info = statSync(path);
  if (!info.isFile()) return null;
  const fd = openSync(path, 'r');
  const header = Buffer.alloc(16);
  try { readSync(fd, header, 0, 16, 0); } finally { closeSync(fd); }
  return { name: basename(path), bytes: info.size, format: header.equals(SQLITE_HEADER) ? 'sqlite' : 'encrypted_or_unknown',
    walPresent: false, shmPresent: false };
}

export function scanWeChatDatabaseFolder(root) {
  if (typeof root !== 'string' || !root) throw new Error('请选择微信数据目录');
  if (!statSync(root).isDirectory()) throw new Error('选择的位置不是目录');
  const queue = [{ path: root, depth: 0 }];
  const databases = [];
  let visited = 0;
  while (queue.length && visited < MAX_DIRECTORIES) {
    const { path, depth } = queue.shift(); visited++;
    let entries;
    try { entries = readdirSync(path, { withFileTypes: true }); } catch (error) { if (['EACCES', 'EPERM'].includes(error.code)) throw error; continue; }
    const names = new Set(entries.map(e => e.name));
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.toLowerCase().endsWith('.db')) continue;
      const file = join(path, entry.name);
      try {
        const inspected = inspectFile(file);
        if (!inspected) continue;
        inspected.walPresent = names.has(entry.name + '-wal');
        inspected.shmPresent = names.has(entry.name + '-shm');
        databases.push({ relativePath: file.slice(root.length).replace(/^[\\/]/, ''), ...inspected });
      } catch (error) { if (['EACCES', 'EPERM'].includes(error.code)) throw error; }
    }
    if (depth >= MAX_DEPTH) continue;
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.isSymbolicLink()) continue;
      const child = join(path, entry.name);
      const insideStorage = path.split(/[\\/]/).includes('db_storage');
      if (insideStorage || entry.name === 'xwechat_files' || entry.name === 'db_storage' || existsSync(join(child, 'db_storage')))
        queue.push({ path: child, depth: depth + 1 });
    }
  }
  const session = databases.filter(db => db.name.toLowerCase() === 'session.db');
  return { folder: root, state: databases.length ? 'detected' : 'not_found', scannedDirectories: visited,
    truncated: queue.length > 0, databaseCount: databases.length, sessionCount: session.length,
    encryptedCount: databases.filter(db => db.format === 'encrypted_or_unknown').length,
    databases: databases.slice(0, 100),
    reason: databases.length ? '已发现本地数据库文件。当前尚无适配此 Windows 微信版本的密钥与只读解析组件，不能读取消息正文。' :
      '此目录下未发现数据库文件。请选择微信数据目录或账号目录。' };
}
