import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { Store, localCodec } from '../server/store.mjs';
import { Service } from '../server/service.mjs';
import { validateReply, endpoint } from '../server/generation.mjs';
const codec = { encode: JSON.stringify, decode: JSON.parse };
async function fixture(options) {
  const store = new Store(':memory:', codec); const service = new Service(store, options);
  const p = await service.call('profile.create', { name: '测试业务A' }); return { store, service, p };
}
function generation(p, extra = {}) { return { profileId: p.id, context: '客户：太贵了，能便宜吗？', instruction: '', reviewed: true, requestId: crypto.randomUUID(), mode: 'demo', ...extra }; }
test('businesses cannot retrieve another business sources or rules', async () => {
  const { service, p } = await fixture(); const b = await service.call('profile.create', { name: '业务B' });
  const source = await service.call('source.import', { profileId: p.id, name: 'A报价', text: '报价每月5000元。' });
  await service.call('source.confirm', { id: source.id });
  const payload = await service.call('generation.preview', generation(b));
  assert.equal(payload.snippets.length, 0); assert.equal(payload.confirmedRules.length, 0); service.close();
});
test('imported source text is learned automatically while unverified price rules stay pending', async () => {
  const { service, p } = await fixture(); const s = await service.call('source.import', { profileId: p.id, name: '价格', text: '报价每月5000元\n不保证销售额\n包含运营服务' });
  let payload = await service.call('generation.preview', generation(p, { context: '客户：请介绍运营服务和报价' }));
  assert.equal(payload.snippets.length, 1); assert.equal(payload.confirmedRules.length, 0);
  assert.equal((await service.call('state', { profileId: p.id })).sources[0].status, 'confirmed');
  const r = (await service.call('state', { profileId: p.id })).rules.find(r => r.type === 'price');
  await service.call('rule.confirm', { id: r.id });
  assert.equal((await service.call('generation.preview', generation(p, { context: '客户：请介绍运营服务和报价' }))).confirmedRules.length, 1); service.close();
});
test('previously imported draft sources become learned when workspace opens', async () => {
  const { store, service, p } = await fixture();
  const source = store.put('source', { profileId: p.id, name: '旧资料', text: '服务包括运营诊断', status: 'draft' });
  const state = await service.call('state', { profileId: p.id });
  assert.equal(state.sources.find(item => item.id === source.id).status, 'confirmed');
  assert.equal((await service.call('generation.preview', generation(p, { context: '客户：运营诊断包括什么' }))).snippets.length, 1);
  service.close();
});
test('same-key conflicting rules cannot both become active', async () => {
  const { service, p } = await fixture();
  const a = await service.call('rule.save', { profileId: p.id, type: 'price', key: '基础套餐', value: '每月5000元' });
  const b = await service.call('rule.save', { profileId: p.id, type: 'price', key: '基础套餐', value: '每月2000元' });
  await service.call('rule.confirm', { id: a.id });
  await assert.rejects(service.call('rule.confirm', { id: b.id }), /同名生效规则/);
  await service.call('rule.deactivate', { id: a.id }); await service.call('rule.confirm', { id: b.id }); service.close();
});
test('editing a confirmed rule returns it to pending; expiry is enforced', async () => {
  const { service, p } = await fixture();
  let r = await service.call('rule.save', { profileId: p.id, type: 'price', key: '报价', value: '5000元' });
  await service.call('rule.confirm', { id: r.id });
  r = await service.call('rule.save', { ...r, value: '6000元' }); assert.equal(r.status, 'pending');
  r = await service.call('rule.save', { ...r, validUntil: '2000-01-01' });
  await assert.rejects(service.call('rule.confirm', { id: r.id }), /过期/);
  await assert.rejects(service.call('rule.save', { ...r, validUntil: '2026-02-31' }), /有效日期/); service.close();
});
test('copied feedback never confirms a rule or creates memory automatically', async () => {
  const { service, p } = await fixture();
  await service.call('source.import', { profileId: p.id, name: '候选报价', text: '报价5000元' });
  const g = await service.call('generation.create', generation(p));
  await service.call('feedback.save', { generationId: g.id, type: 'copied', finalReply: '人工修改的回复' });
  const state = await service.call('state', { profileId: p.id });
  assert.equal(state.feedback[0].type, 'copied'); assert.equal(state.rules[0].status, 'pending'); assert.equal(state.memories.length, 0); service.close();
});
test('generation requires reviewed input, not a raw unverified capture', async () => {
  const { service, p } = await fixture(); await assert.rejects(service.call('generation.create', generation(p, { reviewed: false })), /核对/); service.close();
});
test('unconfirmed amount, fabricated source, and effect guarantees block copying', () => {
  const payload = { confirmedRules: [], snippets: [] };
  assert.equal(validateReply({ reply: '可以优惠到3000元', sourceIds: [] }, payload).blocked, true);
  assert.equal(validateReply({ reply: '可以优惠到三千元', sourceIds: [] }, payload).blocked, true);
  assert.equal(validateReply({ reply: '可以在3天交付', sourceIds: [] }, payload).blocked, true);
  assert.equal(validateReply({ reply: '保证销售额翻倍', sourceIds: [] }, payload).blocked, true);
  assert.equal(validateReply({ reply: '赠送一次培训', sourceIds: [] }, payload).blocked, true);
  assert.equal(validateReply({ reply: '先确认需求', sourceIds: ['invented'] }, payload).blocked, true);
  assert.equal(validateReply({ reply: '不能保证销售额，但可以确认交付内容', sourceIds: [] }, payload).blocked, false);
});
test('API key is encrypted in storage and never returned in public settings', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'huida-secret-test-')); const store = new Store(join(dir, 'db.sqlite'), localCodec(dir));
  const service = new Service(store);
  await service.call('settings.save', { baseUrl: 'https://example.com/v1', model: 'test', apiKey: 'SYNTHETIC_SECRET_12345' });
  const state = await service.call('state'); assert.equal(state.settings.keyConfigured, true); assert.equal(state.settings.apiKey, undefined);
  service.close(); assert.equal(readFileSync(join(dir, 'db.sqlite')).includes(Buffer.from('SYNTHETIC_SECRET_12345')), false);
  rmSync(dir, { recursive: true, force: true });
});
test('same numerical amount cannot be quoted in another currency or billing unit', () => {
  const payload = { confirmedRules: [{ type: 'price', value: '每月5000元' }], snippets: [] };
  assert.equal(validateReply({ reply: '每月5000元', sourceIds: [] }, payload).blocked, false);
  assert.equal(validateReply({ reply: '报价5000美元', sourceIds: [] }, payload).blocked, true);
  assert.equal(validateReply({ reply: '项目总价5000元', sourceIds: [] }, payload).blocked, true);
});
test('HTTPS endpoint is enforced and redirects are not allowed for keyed requests', () => {
  assert.equal(endpoint('https://example.com/v1/'), 'https://example.com/v1/chat/completions');
  assert.throws(() => endpoint('http://example.com/v1'), /HTTPS/);
  assert.throws(() => endpoint('https://user:pass@example.com/v1'), /凭据/);
});
test('generation uses only scoped selected data with constrained model response', async () => {
  let sent;
  const { service, p } = await fixture({ fetcher: async (url, options) => {
    sent = { url, ...options }; return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ reply: '先确认交付范围', strategy: '澄清', sourceIds: [], missing: [] }) } }] }), { status: 200 });
  } });
  await service.call('settings.save', { baseUrl: 'https://example.com/v1', model: 'test', apiKey: 'test-only-key', allowCloud: true, confirmTransfer: true });
  const g = await service.call('generation.create', generation(p, { mode: 'cloud' }));
  assert.equal(g.mode, 'cloud'); assert.equal(sent.redirect, 'error'); assert.equal(JSON.parse(sent.body).response_format.type, 'json_object'); service.close();
});
test('business changes during model generation discard old result', async () => {
  let complete, started; const begun = new Promise(resolve => { started = resolve; });
  const { service, p } = await fixture({ fetcher: () => { started(); return new Promise(resolve => { complete = resolve; }); } });
  await service.call('settings.save', { baseUrl: 'https://example.com', model: 'test', apiKey: 'test-only-key', allowCloud: true, confirmTransfer: true });
  const pending = service.call('generation.create', generation(p, { mode: 'cloud' })); await begun;
  await service.call('rule.save', { profileId: p.id, type: 'boundary', key: '边界', value: '不保证销售额' });
  complete(new Response(JSON.stringify({ choices: [{ message: { content: '{"reply":"先确认需求","sourceIds":[]}' } }] }), { status: 200 }));
  await assert.rejects(pending, /旧结果已丢弃/); service.close();
});
test('explicit cancellation prevents saved results', async () => {
  let complete, started; const begun = new Promise(resolve => { started = resolve; });
  const { service, p } = await fixture({ fetcher: () => { started(); return new Promise(resolve => { complete = resolve; }); } });
  await service.call('settings.save', { baseUrl: 'https://example.com', model: 'test', apiKey: 'test-only-key', allowCloud: true, confirmTransfer: true });
  const args = generation(p, { mode: 'cloud' }); const pending = service.call('generation.create', args); await begun;
  await service.call('generation.cancel', { requestId: args.requestId });
  complete(new Response(JSON.stringify({ choices: [{ message: { content: '{"reply":"先确认需求","sourceIds":[]}' } }] }), { status: 200 }));
  await assert.rejects(pending, /取消/); assert.equal(service.store.list('generation', p.id).length, 0); service.close();
});
test('deleting source clears related rules, generations and feedback', async () => {
  const { service } = await fixture(); const p = await service.call('demo.load');
  const state = await service.call('state', { profileId: p.id });
  const g = await service.call('generation.create', generation(p)); await service.call('feedback.save', { generationId: g.id, type: 'adopted' });
  await service.call('source.delete', { id: state.sources[0].id });
  const next = await service.call('state', { profileId: p.id }); assert.equal(next.rules.length, 0); assert.equal(next.feedback.length, 0); service.close();
});
test('updating a source learns new text and invalidates old confirmed price rules', async () => {
  const { service } = await fixture(); const p = await service.call('demo.load'); const state = await service.call('state', { profileId: p.id });
  await service.call('source.update', { id: state.sources[0].id, name: '新版服务说明', text: '报价每月6000元\n不保证具体销售额' });
  const next = await service.call('state', { profileId: p.id });
  assert.equal(next.sources[0].status, 'confirmed'); assert.equal(next.rules.length, 2); assert.ok(next.rules.every(r => r.status === 'pending'));
  assert.equal((await service.call('generation.preview', generation(p))).confirmedRules.length, 0); service.close();
});
