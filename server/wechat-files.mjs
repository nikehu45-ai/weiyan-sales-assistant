import { createHash } from 'node:crypto';

const digest = value => createHash('sha256').update(value).digest('hex');
const id = (kind, ...parts) => `${kind}-${digest(parts.join('\0')).slice(0, 32)}`;

export function parseWeChatFile(name, base64) {
  if (typeof name !== 'string' || !name.toLowerCase().endsWith('.json')) throw new Error('请选择 WeFlow 导出的详细 JSON 聊天文件');
  if (typeof base64 !== 'string' || base64.length > 27_000_000 || !/^[A-Za-z0-9+/]*={0,2}$/.test(base64)) throw new Error('文件格式无效或超过 20 MB');
  const bytes = Buffer.from(base64, 'base64');
  if (bytes.length > 20_000_000) throw new Error('文件超过 20 MB');
  let data;
  try { data = JSON.parse(bytes.toString('utf8')); } catch { throw new Error('JSON 无法解析'); }
  if (!data || typeof data !== 'object' || !data.weflow || !data.session || !Array.isArray(data.messages))
    throw new Error('文件不是 WeFlow 详细 JSON 导出');
  const session = data.session;
  const externalId = String(session.accountId || '').trim();
  if (!externalId || externalId.length > 160) throw new Error('会话缺少可用的账号 ID');
  if (session.type !== '私聊' || externalId.includes('@chatroom')) throw new Error('首期仅支持单聊，不导入群聊');
  if (data.messages.length > 100_000) throw new Error('消息数量超过单文件上限');
  const messages = [];
  let skipped = 0;
  const occurrences = new Map();
  for (const raw of data.messages) {
    if (!raw || raw.localType !== 1 || typeof raw.content !== 'string' || !raw.content.trim() || ![0, 1].includes(raw.isSend)) { skipped++; continue; }
    const timestamp = Number(raw.createTime);
    if (!Number.isInteger(timestamp) || timestamp < 946684800 || timestamp > 4102444800) { skipped++; continue; }
    const text = raw.content.trim().slice(0, 20_000);
    const role = raw.isSend === 1 ? 'self' : 'customer';
    const sender = String(raw.senderUsername || '').slice(0, 160);
    const stableId = raw.platformMessageId && String(raw.platformMessageId).trim();
    const signature = digest(`${timestamp}\0${role}\0${sender}\0${text}`);
    const sequence = (occurrences.get(signature) || 0) + 1;
    occurrences.set(signature, sequence);
    messages.push({ externalMessageId: stableId ? `platform:${stableId}` : `best-effort:${signature}:${sequence}`,
      idConfidence: stableId ? 'stable' : 'best_effort', timestamp, role, sender, text });
  }
  messages.sort((a, b) => a.timestamp - b.timestamp);
  return { externalId, displayName: String(session.displayName || session.remark || session.nickname || externalId).slice(0, 160),
    messages, skipped, count: messages.length, firstAt: messages[0]?.timestamp || null,
    lastAt: messages.at(-1)?.timestamp || null, stableIds: messages.every(m => m.idConfidence === 'stable') };
}

export function importWeChatFile(store, profileId, accountLabel, parsed) {
  const label = String(accountLabel || '').trim();
  if (!label || label.length > 80) throw new Error('请填写本机微信账号隔离标签');
  if (!parsed.count) throw new Error('文件中没有可导入的单聊文字消息');
  const accountId = id('wx-account', profileId, label);
  const conversationId = id('wx-conversation', accountId, parsed.externalId);
  let added = 0;
  store.transaction(() => {
    const existingAccount = store.db.prepare('SELECT id FROM entities WHERE id=? AND kind=?').get(accountId, 'wechat_account');
    if (!existingAccount) store.put('wechat_account', { id: accountId, profileId, label, identityConfidence: 'declared', status: 'import_only' });
    const existing = store.db.prepare('SELECT id FROM entities WHERE id=? AND kind=?').get(conversationId, 'wechat_conversation');
    const prior = existing ? store.get(conversationId, 'wechat_conversation') : null;
    for (const message of parsed.messages) {
      const messageId = id('wx-message', conversationId, message.externalMessageId);
      if (store.db.prepare('SELECT 1 FROM entities WHERE id=?').get(messageId)) continue;
      store.put('wechat_message', { id: messageId, profileId, accountId, conversationId, ...message });
      added++;
    }
    store.put('wechat_conversation', { ...prior, id: conversationId, profileId, accountId,
      externalId: parsed.externalId, displayName: parsed.displayName, tracked: true, source: 'weflow_json',
      identityConfidence: 'declared', status: 'imported', count: (prior?.count || 0) + added,
      firstAt: Math.min(prior?.firstAt || parsed.firstAt, parsed.firstAt),
      lastAt: Math.max(prior?.lastAt || parsed.lastAt, parsed.lastAt),
      messageRevision: (prior?.messageRevision || 0) + (added ? 1 : 0),
      checkpoint: { lastImportedAt: new Date().toISOString(), lastMessageAt: parsed.lastAt, confidence: parsed.stableIds ? 'stable_id' : 'best_effort' } });
  });
  return { conversationId, added, duplicates: parsed.count - added, skipped: parsed.skipped, total: parsed.count };
}
