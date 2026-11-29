import test from 'node:test';
import assert from 'node:assert/strict';
import { Store } from '../server/store.mjs';
import { importNativeBatch, reconcileNativeHistory, NATIVE_READER_VERSION, nativeConversationId } from '../server/wechat-native.mjs';

const codec = { encode: value => JSON.stringify(value), decode: value => JSON.parse(value) };
test('native batches persist cursor with messages and deduplicate across retries', () => {
  const store = new Store(':memory:', codec);
  const args = { profileId: 'p1', wechatId: 'self', chatId: 'friend', displayName: '联系人',
    cursor: { 'message_0.db': 5 }, messages: [
      { database: 'message_0.db', localId: 5, timestamp: 1720000000, role: 'customer', text: '你好' }
    ] };
  const first = importNativeBatch(store, args);
  const repeat = importNativeBatch(store, args);
  assert.equal(first.added, 1);
  assert.equal(repeat.added, 0);
  assert.equal(store.list('wechat_message', 'p1').length, 1);
  const c = store.get(nativeConversationId('p1', 'self', 'friend'), 'wechat_conversation');
  assert.deepEqual(c.checkpoint.cursor, args.cursor);
  assert.equal(c.count, 1);
  assert.throws(() => importNativeBatch(store, { ...args, cursor: { 'message_0.db': 6 },
    messages: [{ ...args.messages[0], role: 'unknown' }] }), /格式无效/);
  assert.deepEqual(store.get(c.id, 'wechat_conversation').checkpoint.cursor, args.cursor);
  store.close();
});

test('conversation message index backfills old data and isolates customer histories', () => {
  let decodes = 0;
  const store = new Store(':memory:', { ...codec, decode(value) { decodes++; return codec.decode(value); } });
  for (const [id, profileId, conversationId] of [
    ['m1', 'p1', 'c1'], ['m2', 'p1', 'c2'], ['m3', 'p2', 'c1']
  ]) store.put('wechat_message', { id, profileId, conversationId, timestamp: 1, role: 'customer', text: id });
  store.db.exec("DELETE FROM message_scope WHERE message_id='m1'");
  assert.deepEqual(store.conversationMessages('p1', 'c1').map(m => m.id), ['m1']);
  const afterFirstRead = decodes;
  assert.deepEqual(store.conversationMessages('p1', 'c1').map(m => m.id), ['m1']);
  assert.equal(decodes, afterFirstRead);
  assert.equal(store.db.prepare("SELECT count(*) AS n FROM message_scope WHERE message_id='m1'").get().n, 1);
  assert.deepEqual(store.conversationMessages('p1', 'c2').map(m => m.id), ['m2']);
  store.remove('m1', 'wechat_message');
  assert.deepEqual(store.conversationMessages('p1', 'c1'), []);
  store.close();
});

test('authoritative messages replace stale fallback content without duplicate count and invalidate revision', () => {
  const store = new Store(':memory:', codec);
  const args = { profileId: 'p', wechatId: 'self', chatId: 'friend',
    cursor: { 'message_0.db': 71 }, messages: [
      { database: 'message_0.db', localId: 71, timestamp: 1, role: 'customer', text: 'old index body' }
    ] };
  const first = importNativeBatch(store, args);
  store.conversationMessages('p', first.conversationId); // Prime renderer history cache.
  const second = importNativeBatch(store, { ...args, messages: [
    { ...args.messages[0], timestamp: 2, role: 'self', text: 'canonical new message' }
  ] });
  assert.equal(second.added, 0);
  assert.equal(second.updated, 1);
  const messages = store.conversationMessages('p', first.conversationId);
  assert.equal(messages.length, 1);
  assert.equal(messages[0].text, 'canonical new message');
  assert.equal(messages[0].role, 'self');
  const conversation = store.get(first.conversationId, 'wechat_conversation');
  assert.equal(conversation.count, 1);
  assert.equal(conversation.messageRevision, 2);
  const repeat = importNativeBatch(store, { ...args, messages: [
    { ...args.messages[0], timestamp: 2, role: 'self', text: 'canonical new message' }
  ] });
  assert.equal(repeat.updated, 0);
  assert.equal(store.get(first.conversationId, 'wechat_conversation').messageRevision, 2);
  store.close();
});


test('full reconciliation removes misattributed cache rows and keeps other conversations isolated', () => {
  const store = new Store(':memory:', codec);
  const args = { profileId: 'p', wechatId: 'self', chatId: 'a', cursor: { 'message_0.db': 99 }, messages: [
    { database: 'message_0.db', localId: 1, timestamp: 1, role: 'self', text: 'wrong old body' },
    { database: 'message_0.db', localId: 99, timestamp: 2, role: 'customer', text: 'foreign row' }
  ] };
  const first = importNativeBatch(store, args);
  const other = importNativeBatch(store, { ...args, chatId: 'b' });
  const result = reconcileNativeHistory(store, { ...args, cursor: { 'message_0.db': 1 }, messages: [
    { ...args.messages[0], role: 'customer', text: 'actual source body' }
  ] });
  assert.equal(result.removed, 1);
  assert.deepEqual(store.conversationMessages('p', first.conversationId).map(x => x.text), ['actual source body']);
  assert.equal(store.conversationMessages('p', other.conversationId).length, 2);
  const conversation = store.get(first.conversationId, 'wechat_conversation');
  assert.equal(conversation.count, 1);
  assert.equal(conversation.checkpoint.readerVersion, NATIVE_READER_VERSION);
  assert.deepEqual(conversation.checkpoint.cursor, { 'message_0.db': 1 });
  assert.throws(() => reconcileNativeHistory(store, { ...args, messages: [{ ...args.messages[0], role: 'bad' }] }));
  assert.equal(store.conversationMessages('p', first.conversationId)[0].text, 'actual source body');
  store.close();
});
