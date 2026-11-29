import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { Store } from '../server/store.mjs';
import { Service } from '../server/service.mjs';
import { scanWeChatDatabaseFolder } from '../server/wechat-database.mjs';

const codec = { encode: JSON.stringify, decode: JSON.parse };
const makeExport = (session = 'wxid_a') => ({ weflow: { version: 'test' }, session: { accountId: session, displayName: '客户甲', type: '私聊' },
  messages: [
    { localType: 1, content: '您好', isSend: 0, createTime: 1700000000, senderUsername: session },
    { localType: 1, content: '您好', isSend: 0, createTime: 1700000000, senderUsername: session },
    { localType: 1, content: '请问需求？', isSend: 1, createTime: 1700000001, senderUsername: 'self' },
    { localType: 3, content: '[图片]', isSend: 0, createTime: 1700000002 } ] });
const payload = data => ({ name: 'chat.json', base64: Buffer.from(JSON.stringify(data)).toString('base64') });

test('selected private chat imports once, keeps repeated identical messages, and isolates accounts', async () => {
  const service = new Service(new Store(':memory:', codec));
  const profile = await service.call('profile.create', { name: '测试业务' });
  const data = makeExport(); const file = payload(data);
  const preview = await service.call('wechat.preview', file);
  assert.equal(preview.count, 3); assert.equal(preview.skipped, 1);
  assert.equal((await service.call('wechat.state', { profileId: profile.id })).conversations.length, 0);
  const args = { ...file, profileId: profile.id, externalId: preview.externalId, accountLabel: '工作账号', confirmSelected: true };
  const first = await service.call('wechat.import', args);
  assert.deepEqual([first.added, first.duplicates], [3, 0]);
  const second = await service.call('wechat.import', args);
  assert.deepEqual([second.added, second.duplicates], [0, 3]);
  const messages = await service.call('wechat.messages', { profileId: profile.id, conversationId: first.conversationId });
  assert.deepEqual(messages.map(m => m.text), ['您好', '您好', '请问需求？']);
  const otherProfile = await service.call('profile.create', { name: '其他业务' });
  await assert.rejects(service.call('wechat.messages', { profileId: otherProfile.id, conversationId: first.conversationId }), /其他业务/);
  const otherAccount = await service.call('wechat.import', { ...args, accountLabel: '私人账号' });
  assert.notEqual(otherAccount.conversationId, first.conversationId);
  await service.call('wechat.remove', { profileId: profile.id, conversationId: first.conversationId });
  assert.equal((await service.call('wechat.state', { profileId: profile.id })).conversations.length, 1);
  service.close();
});

test('group chat, mismatched preview, and missing explicit selection cannot be imported', async () => {
  const service = new Service(new Store(':memory:', codec));
  const p = await service.call('profile.create', { name: '测试业务' });
  await assert.rejects(service.call('wechat.preview', payload(makeExport('abc@chatroom'))), /单聊/);
  const file = payload(makeExport());
  await assert.rejects(service.call('wechat.import', { ...file, profileId: p.id, accountLabel: '工作', externalId: 'other', confirmSelected: true }), /不一致/);
  await assert.rejects(service.call('wechat.import', { ...file, profileId: p.id, accountLabel: '工作', externalId: 'wxid_a' }), /确认/);
  service.close();
});

test('database scanner reports encrypted-looking files and WAL without reading their contents', () => {
  const root = mkdtempSync(join(tmpdir(), 'weiyan-db-'));
  try {
    const dir = join(root, 'xwechat_files', 'wxid_a_1234', 'db_storage', 'session');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'session.db'), Buffer.alloc(64, 0xa5));
    writeFileSync(join(dir, 'session.db-wal'), Buffer.alloc(32));
    const result = scanWeChatDatabaseFolder(root);
    assert.equal(result.state, 'detected'); assert.equal(result.sessionCount, 1);
    assert.equal(result.encryptedCount, 1); assert.equal(result.databases[0].walPresent, true);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
