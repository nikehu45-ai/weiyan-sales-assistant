import { createHash } from 'node:crypto';

export const NATIVE_READER_VERSION = 2;
const hashId = (kind, ...parts) => `${kind}-${createHash('sha256').update(parts.join('\0')).digest('hex').slice(0, 32)}`;
export const nativeAccountId = (profileId, wechatId) => hashId('wx-account', profileId, wechatId);
export const nativeConversationId = (profileId, wechatId, chatId) => hashId('wx-conversation', nativeAccountId(profileId, wechatId), chatId);

export function importNativeBatch(store, { profileId, wechatId, chatId, displayName, cursor, salts = {}, messages }) {
  if (!profileId || !wechatId || !chatId || !Array.isArray(messages) || !cursor || typeof cursor !== 'object')
    throw new Error('本机微信导入参数无效');
  const accountId = nativeAccountId(profileId, wechatId);
  const conversationId = nativeConversationId(profileId, wechatId, chatId);
  let added = 0, updated = 0;
  const save = () => {
    if (!store.db.prepare('SELECT 1 FROM entities WHERE id=?').get(accountId))
      store.put('wechat_account', { id: accountId, profileId, label: wechatId, identityConfidence: 'verified', status: 'read_only' });
    const exists = store.db.prepare('SELECT 1 FROM entities WHERE id=?').get(conversationId);
    const previous = exists ? store.get(conversationId, 'wechat_conversation') : null;
    for (const m of messages) {
      if (!/^message_\d+\.db$/.test(m.database) || !Number.isInteger(m.localId) || m.localId < 0 ||
          !Number.isInteger(m.timestamp) || !['self', 'customer'].includes(m.role) || typeof m.text !== 'string')
        throw new Error('本机微信消息格式无效');
      const messageId = hashId('wx-message', conversationId, m.database, String(m.localId));
      const existing = store.db.prepare('SELECT 1 FROM entities WHERE id=?').get(messageId)
        ? store.get(messageId, 'wechat_message') : null;
      if (existing && existing.timestamp === m.timestamp && existing.role === m.role && existing.text === m.text.slice(0, 20000)) continue;
      store.put('wechat_message', { id: messageId, profileId, accountId, conversationId,
        externalMessageId: `${m.database}:${m.localId}`, idConfidence: 'stable', timestamp: m.timestamp,
        role: m.role, text: m.text.slice(0, 20000) });
      if (existing) updated++; else added++;
    }
    const times = messages.map(m => m.timestamp);
    store.put('wechat_conversation', { ...previous, id: conversationId, profileId, accountId, externalId: chatId,
      displayName: String(displayName || chatId).slice(0, 160), tracked: true, source: 'mac_wechat_4_1_13',
      identityConfidence: 'verified', status: 'imported', count: (previous?.count || 0) + added,
      messageRevision: (previous?.messageRevision || 0) + ((added || updated) ? 1 : 0),
      firstAt: times.length ? Math.min(previous?.firstAt || Infinity, ...times) : previous?.firstAt || null,
      lastAt: times.length ? Math.max(previous?.lastAt || 0, ...times) : previous?.lastAt || null,
      checkpoint: { ...previous?.checkpoint, cursor, salts, lastImportedAt: new Date().toISOString(), confidence: 'stable_id' } });
  };
  store.db.isTransaction ? save() : store.transaction(save);
  return { accountId, conversationId, added, updated, duplicates: messages.length - added - updated, cursor };
}


// One-time rebuild of the derived cache from a complete, scoped source read.
// Publish atomically; never leave a partially repaired conversation visible.
export function reconcileNativeHistory(store, args) {
  return store.transaction(() => {
    const conversationId = nativeConversationId(args.profileId, args.wechatId, args.chatId);
    const valid = new Set(args.messages.map(m => hashId('wx-message', conversationId, m.database, String(m.localId))));
    let removed = 0;
    for (const message of store.conversationMessages(args.profileId, conversationId)) {
      if (!valid.has(message.id)) { store.remove(message.id, 'wechat_message'); removed++; }
    }
    const result = importNativeBatch(store, args);
    const conversation = store.get(conversationId, 'wechat_conversation');
    const times = args.messages.map(m => m.timestamp);
    store.put('wechat_conversation', { ...conversation,
      count: valid.size, firstAt: times.length ? Math.min(...times) : null,
      lastAt: times.length ? Math.max(...times) : null,
      messageRevision: conversation.messageRevision + 1,
      checkpoint: { ...conversation.checkpoint, readerVersion: NATIVE_READER_VERSION } });
    return { ...result, removed };
  });
}
