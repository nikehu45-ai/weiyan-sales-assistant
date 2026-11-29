import test from 'node:test';
import assert from 'node:assert/strict';
import { Store } from '../server/store.mjs';
import { Service } from '../server/service.mjs';
import { importNativeBatch } from '../server/wechat-native.mjs';
import { conversationContext } from '../server/conversation-context.mjs';

const codec = { encode: JSON.stringify, decode: JSON.parse };
const response = reply => new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify({
  reply, situation: '客户询问服务', strategy: '先澄清需求', missing: [], sourceIds: [] }) } }] }), { status: 200 });

async function fixture(fetcher) {
  const store = new Store(':memory:', codec);
  const service = new Service(store, { fetcher });
  const profile = await service.call('profile.create', { name: '测试业务' });
  const add = (chatId, localId, role, text) => importNativeBatch(store, {
    profileId: profile.id, wechatId: 'wxid_test', chatId, displayName: chatId,
    cursor: { 'message_0.db': localId }, messages: [{ database: 'message_0.db', localId,
      timestamp: 1720000000 + localId, role, text }]
  });
  return { store, service, profile, add };
}

test('cloud generation requires transfer consent and uses only selected conversation context', async () => {
  let sent;
  const { service, profile, add } = await fixture(async (_url, options) => {
    sent = JSON.parse(options.body); return response('请问您最希望先解决哪项问题？');
  });
  const selected = add('customer_a', 1, 'customer', '我的手机号是13800138000，想了解服务');
  add('customer_a', 2, 'self', '我先了解一下您的需求');
  add('customer_a', 3, 'customer', '具体包含什么？');
  add('customer_b', 4, 'customer', '另一位客户的秘密');
  await service.call('settings.save', { baseUrl: 'https://example.com/v1', model: 'test', apiKey: 'synthetic-key' });
  const args = { profileId: profile.id, conversationId: selected.conversationId, reviewed: true,
    mode: 'cloud', requestId: 'request-a' };
  await assert.rejects(service.call('generation.create', args), /允许传输/);
  assert.equal(sent, undefined);
  await service.call('settings.save', { baseUrl: 'https://example.com/v1', model: 'test', allowCloud: true });
  const generated = await service.call('generation.create', args);
  assert.equal(generated.reply, '请问您最希望先解决哪项问题？');
  const transmitted = sent.messages[1].content;
  assert.match(transmitted, /客户：具体包含什么/);
  assert.match(transmitted, /我：我先了解一下您的需求/);
  assert.match(transmitted, /\[手机号\]/);
  assert.doesNotMatch(transmitted, /13800138000|另一位客户的秘密/);
  assert.equal((await service.call('generation.latest', { profileId: profile.id,
    conversationId: selected.conversationId })).id, generated.id);
  assert.equal((await service.call('generation.latest', { profileId: profile.id,
    conversationId: selected.conversationId })).used, false);
  await service.call('feedback.save', { generationId: generated.id, type: 'copied' });
  assert.equal((await service.call('generation.latest', { profileId: profile.id,
    conversationId: selected.conversationId })).used, false);
  await service.call('feedback.save', { generationId: generated.id, type: 'adopted' });
  assert.equal((await service.call('generation.latest', { profileId: profile.id,
    conversationId: selected.conversationId })).used, true);
  service.close();
});

test('new customer message invalidates a model result in progress', async () => {
  let finish, started;
  const begun = new Promise(resolve => { started = resolve; });
  const { service, profile, add } = await fixture(() => {
    started(); return new Promise(resolve => { finish = resolve; });
  });
  const selected = add('customer_a', 1, 'customer', '第一条问题');
  await service.call('settings.save', { baseUrl: 'https://example.com/v1', model: 'test',
    apiKey: 'synthetic-key', allowCloud: true, confirmTransfer: true });
  const pending = service.call('generation.create', { profileId: profile.id,
    conversationId: selected.conversationId, reviewed: true, mode: 'cloud', requestId: 'request-b' });
  await begun;
  add('customer_a', 2, 'customer', '补充一条问题');
  finish(response('过时回复'));
  await assert.rejects(pending, /客户消息已变化/);
  assert.equal(service.store.list('generation', profile.id).length, 0);
  service.close();
});

test('a self message is not a reply target and learned source prices remain unapproved facts', async () => {
  const { service, profile, add } = await fixture(async () => response('测试'));
  const selected = add('customer_a', 1, 'customer', '客户问题');
  add('customer_a', 2, 'self', '我已经回复');
  await assert.rejects(service.call('generation.preview', { profileId: profile.id,
    conversationId: selected.conversationId, reviewed: true }), /最近一条文字消息不是客户/);
  await service.call('source.import', { profileId: profile.id,
    name: '报价.txt', text: '标准服务每月5000元' });
  const rule = service.store.list('rule', profile.id)[0];
  const payload = await service.call('generation.preview', { profileId: profile.id,
    context: '客户：标准服务是什么？', reviewed: true });
  assert.equal(payload.snippets.length, 1);
  assert.equal(payload.confirmedRules.length, 0);
  await service.call('rule.confirm', { id: rule.id });
  service.close();
});

test('explicit manual generation can supplement the last self message using earlier customer context', async () => {
  let submitted;
  const { service, profile, add } = await fixture(async (_url, options) => {
    submitted = JSON.parse(options.body).messages[1].content;
    return response('补充一点：我先核对适合您的服务范围，稍后给您准确答复。');
  });
  const selected = add('customer_a', 1, 'customer', '我想了解月付服务和看房安排');
  add('customer_a', 2, 'self', '好的，我先帮您看看');
  await service.call('settings.save', { baseUrl: 'https://example.com/v1', model: 'test',
    apiKey: 'synthetic-key', allowCloud: true, confirmTransfer: true });
  const args = { profileId: profile.id, conversationId: selected.conversationId,
    reviewed: true, mode: 'cloud', requestId: 'manual-followup' };
  await assert.rejects(service.call('generation.create', args), /最近一条文字消息不是客户/);
  const draft = await service.call('generation.create', { ...args, manual: true });
  assert.match(submitted, /我想了解月付服务和看房安排/);
  assert.match(submitted, /好的，我先帮您看看/);
  assert.match(submitted, /销售刚刚已经发出消息/);
  assert.equal((await service.call('generation.latest', { profileId: profile.id,
    conversationId: selected.conversationId })).id, draft.id);
  assert.equal((await service.call('generation.verify', { profileId: profile.id,
    generationId: draft.id, reply: draft.reply })).blocked, false);
  service.close();
});

test('manual follow-up retrieves relevant earlier context beyond the recent messages', async () => {
  const { service, store, profile } = await fixture();
  const messages = [{ database: 'message_0.db', localId: 1, timestamp: 1720000001,
    role: 'customer', text: '我的预算是4000元，需要十月看房' }];
  for (let index = 2; index <= 90; index++) messages.push({ database: 'message_0.db', localId: index,
    timestamp: 1720000000 + index, role: 'self', text: `对话记录${index}` });
  messages.push({ database: 'message_0.db', localId: 91, timestamp: 1720000091,
    role: 'customer', text: '预算和看房时间还可以怎么安排？' });
  messages.push({ database: 'message_0.db', localId: 92, timestamp: 1720000092,
    role: 'self', text: '我再给您补充一下' });
  const batch = importNativeBatch(store, { profileId: profile.id, wechatId: 'wxid_test',
    chatId: 'customer_a', displayName: '客户', cursor: { 'message_0.db': 92 }, messages });
  const input = conversationContext(store, profile.id, batch.conversationId, { manual: true });
  assert.match(input.context, /预算是4000元/);
  assert.match(input.context, /我再给您补充一下/);
  assert.ok(input.messageCount <= 80);
  service.close();
});

test('same-second native messages use local IDs for latest-speaker detection', async () => {
  const { service, store, profile } = await fixture();
  const batch = importNativeBatch(store, { profileId: profile.id, wechatId: 'wxid_test', chatId: 'customer_a',
    cursor: { 'message_0.db': 2 }, messages: [
      { database: 'message_0.db', localId: 1, timestamp: 1720000000, role: 'customer', text: '客户问题' },
      { database: 'message_0.db', localId: 2, timestamp: 1720000000, role: 'self', text: '我已回复' }
    ] });
  assert.throws(() => conversationContext(store, profile.id, batch.conversationId), /最近一条文字消息不是客户/);
  service.close();
});

test('superseding or removing a conversation cancels its in-flight provider request', async () => {
  let firstSignal, began;
  const begun = new Promise(resolve => { began = resolve; }); let calls = 0;
  const { service, profile, add } = await fixture((_url, options) => {
    calls++;
    if (calls === 1) {
      firstSignal = options.signal; began();
      return new Promise((_resolve, reject) => options.signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true }));
    }
    return response('这是最新客户问题的回复');
  });
  try {
    const selected = add('customer_a', 1, 'customer', '客户问题');
    await service.call('settings.save', { baseUrl: 'https://example.com', model: 'test', apiKey: 'synthetic', allowCloud: true, confirmTransfer: true });
    const args = { profileId: profile.id, conversationId: selected.conversationId, reviewed: true, mode: 'cloud' };
    const first = service.call('generation.create', { ...args, requestId: 'first' });
    const rejection = assert.rejects(first, /取消/);
    await begun;
    const second = await service.call('generation.create', { ...args, requestId: 'second' });
    await rejection;
    assert.equal(firstSignal.aborted, true); assert.match(second.reply, /最新/);
    assert.equal(service.store.list('generation', profile.id).length, 1);
    await service.call('wechat.remove', { profileId: profile.id, conversationId: selected.conversationId });
    assert.equal(service.store.list('generation', profile.id).length, 0);
  } finally { service.close(); }
});
