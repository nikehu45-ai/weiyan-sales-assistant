import test from 'node:test';
import assert from 'node:assert/strict';
import { Store } from '../server/store.mjs';
import { Service } from '../server/service.mjs';
import { importNativeBatch } from '../server/wechat-native.mjs';
import { observedStyle, customerMemory, observedCaseStrategies, salesPlan } from '../server/sales-intelligence.mjs';
import { validateReply } from '../server/generation.mjs';

const codec = { encode: JSON.stringify, decode: JSON.parse };
function add(store, profileId, chatId, rows, wechatId = 'wx_test') {
  return importNativeBatch(store, { profileId, wechatId, chatId, displayName: chatId,
    cursor: { 'message_0.db': rows.at(-1)[0] }, messages: rows.map(([localId, role, text]) => ({
      database: 'message_0.db', localId, timestamp: 1720000000 + localId, role, text })) });
}

test('a reply uses this customer memory and only anonymous observed strategy from another selected chat', async () => {
  let submitted;
  const store = new Store(':memory:', codec);
  const service = new Service(store, { fetcher: async (_url, options) => {
    submitted = JSON.parse(JSON.parse(options.body).messages[1].content);
    return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify({
      reply: '价格需要按适用条件核实，我先帮您确认对应方案。', intent: '价格咨询',
      stage: '方案评估', replyGoal: '核实报价', strategy: '先核对条件',
      caseIds: submitted.caseStrategies.map(item => item.id), sourceIds: [], factIds: [] }) } }] }), { status: 200 });
  } });
  const profile = await service.call('profile.create', { name: '通用销售' });
  const selected = add(store, profile.id, 'selected', [[1, 'customer', '我的预算是5000元，手机号13800138000'],
    [2, 'self', '我先了解需求'], [3, 'customer', '服务怎么收费？']]);
  add(store, profile.id, 'other', [[10, 'customer', '这个产品多少钱？我是李四，电话13900139000'],
    [11, 'self', '我先按需求解释方案的适用条件'], [12, 'customer', '那请发我方案']]);
  add(store, profile.id, 'unrelated', [[20, 'customer', '什么时候可以安排？'],
    [21, 'self', '可以先预约沟通'], [22, 'customer', '明天约时间']]);
  add(store, profile.id, 'other-account', [[30, 'customer', '这个服务多少钱？'],
    [31, 'self', '我先确认价格'], [32, 'customer', '发我方案']], 'wx_other');
  const otherProfile = await service.call('profile.create', { name: '另一项业务' });
  add(store, otherProfile.id, 'other-business', [[40, 'customer', '这个服务多少钱？'],
    [41, 'self', '我先确认价格'], [42, 'customer', '发我方案']]);
  await service.call('settings.save', { baseUrl: 'https://example.com/v1', model: 'test',
    apiKey: 'synthetic-key', allowCloud: true, confirmTransfer: true });
  const result = await service.call('generation.create', { profileId: profile.id,
    conversationId: selected.conversationId, reviewed: true, mode: 'cloud', requestId: 'sales-case' });
  assert.equal(result.blocked, false);
  assert.equal(submitted.replyPlan.intent, 'price');
  assert.equal(submitted.customerMemory[0].type, 'budget');
  assert.match(JSON.stringify(submitted.customerMemory), /\[手机号\]/);
  assert.equal(submitted.caseStrategies.length, 1);
  assert.equal(submitted.caseStrategies[0].outcome, '索取资料');
  assert.doesNotMatch(JSON.stringify(submitted), /李四|13900139000|先按需求解释方案/);
  assert.equal(result.caseIds.length, 1);
  await service.call('wechat.remove', { profileId: profile.id,
    conversationId: store.list('wechat_conversation', profile.id).find(c => c.externalId === 'other').id });
  assert.equal(await service.call('generation.latest', { profileId: profile.id,
    conversationId: selected.conversationId }), null);
  await assert.rejects(service.call('generation.verify', { profileId: profile.id,
    generationId: result.id, reply: result.reply }), /历史策略已失效/);
  const preview = await service.call('generation.preview', { profileId: profile.id,
    conversationId: selected.conversationId, reviewed: true });
  assert.equal(preview.caseStrategies.length, 0);
  service.close();
});

test('no progress is inferred from a polite close, and unknown case IDs fail validation', () => {
  const messages = [
    { id: '1', timestamp: 1, role: 'customer', text: '我想了解服务' },
    { id: '2', timestamp: 2, role: 'self', text: '我帮您介绍一下' },
    { id: '3', timestamp: 3, role: 'customer', text: '好的我看看' }
  ];
  assert.equal(observedCaseStrategies(messages, 'a').length, 0);
  const reversed = [
    { id: '4', timestamp: 4, role: 'customer', text: '这个多少钱？' },
    { id: '5', timestamp: 5, role: 'self', text: '我先介绍方案' },
    { id: '6', timestamp: 6, role: 'customer', text: '发我方案' },
    { id: '7', timestamp: 7, role: 'self', text: '好的' },
    { id: '8', timestamp: 8, role: 'customer', text: '算了，暂时不用' }
  ];
  assert.equal(observedCaseStrategies(reversed, 'a').length, 0);
  assert.equal(salesPlan(messages).intent, 'general');
  assert.equal(customerMemory(messages)[0].type, 'need');
  assert.equal(validateReply({ reply: '我先帮您核实。', caseIds: ['invented'] },
    { confirmedRules: [], snippets: [], caseStrategies: [] }).blocked, true);
});

test('passive style summary uses edited copies without claiming they were sent', () => {
  const feedback = [
    { type: 'copied', edited: false, finalReply: '旧客户的秘密报价' },
    { type: 'copied', edited: true, generationId: 'a', finalReply: '您好，我先帮您确认具体情况。' },
    { type: 'copied', edited: true, generationId: 'b', finalReply: '收到，我来核实一下。' },
    { type: 'adopted', generationId: 'c', finalReply: '好的，我确认后告诉您。' }
  ];
  const style = observedStyle(feedback);
  assert.equal(style.length, '简短');
  assert.match(style.basis, /不代表已发送/);
  assert.doesNotMatch(JSON.stringify(style), /旧客户|报价|确认后告诉您/);
});
