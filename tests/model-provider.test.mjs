import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { cloudReply, endpoint } from '../server/model-provider.mjs';
import { Store } from '../server/store.mjs';
import { Service } from '../server/service.mjs';
import { buildPayload, validateReply } from '../server/generation.mjs';

const payload = { context: '客户：请介绍服务', confirmedRules: [], snippets: [] };
const settings = { baseUrl: 'https://api.deepseek.com', model: 'deepseek-v4-pro', apiKey: 'synthetic-test-key' };
const answer = value => new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(value) }, finish_reason: 'stop' }],
  usage: { prompt_tokens: 20, completion_tokens: 10, total_tokens: 30 } }));

test('DeepSeek request uses JSON output, non-thinking mode, authentication, and bounded tokens', async () => {
  let sent;
  const result = await cloudReply(payload, settings, new AbortController().signal, async (url, options) => {
    sent = { url, ...options }; return answer({ reply: '请问您主要需要哪方面的服务？', sourceIds: [], factIds: [] });
  });
  assert.equal(sent.url, 'https://api.deepseek.com/chat/completions');
  assert.equal(sent.headers.Authorization, 'Bearer synthetic-test-key');
  assert.equal(sent.redirect, 'error');
  const body = JSON.parse(sent.body);
  assert.equal(body.model, 'deepseek-v4-pro'); assert.equal(body.thinking.type, 'disabled');
  assert.equal(body.response_format.type, 'json_object'); assert.equal(body.max_tokens, 1800);
  assert.equal(result.usage.totalTokens, 30);
  assert.equal(endpoint('https://example.com/v1/chat/completions/'), 'https://example.com/v1/chat/completions');
});

test('rate limiting retries once; authentication and balance errors never retry or expose provider bodies', async () => {
  let calls = 0;
  await cloudReply(payload, settings, new AbortController().signal, async () => ++calls === 1
    ? new Response('private provider diagnostics', { status: 429, headers: { 'retry-after': '0.001' } })
    : answer({ reply: '请问您的具体需求？' }));
  assert.equal(calls, 2);
  for (const [status, expected] of [[401, /密钥无效/], [402, /余额不足/]]) {
    calls = 0;
    await assert.rejects(cloudReply(payload, settings, new AbortController().signal, async () => {
      calls++; return new Response('secret-provider-content', { status });
    }), expected);
    assert.equal(calls, 1);
  }
});

test('cancellation interrupts provider retry backoff and response size is bounded', async () => {
  const controller = new AbortController(); let calls = 0;
  const pending = cloudReply(payload, settings, controller.signal, async () => {
    calls++; queueMicrotask(() => controller.abort());
    return new Response('', { status: 503, headers: { 'retry-after': '3' } });
  });
  await assert.rejects(pending); assert.equal(calls, 1);
  await assert.rejects(cloudReply(payload, settings, new AbortController().signal,
    async () => new Response('x'.repeat(128001))), /长度上限/);
});

test('real HTTP transport connects to a local compatible provider and preserves the response', async t => {
  let received;
  const server = http.createServer(async (req, res) => {
    const chunks = []; for await (const chunk of req) chunks.push(chunk);
    received = { url: req.url, authorization: req.headers.authorization, body: JSON.parse(Buffer.concat(chunks)) };
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ choices: [{ message: { content: '{"reply":"您更关注服务内容还是实施流程？","sourceIds":[]}' } }] }));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const result = await cloudReply(payload, { ...settings, baseUrl: `http://127.0.0.1:${server.address().port}/v1` }, new AbortController().signal);
  assert.equal(received.url, '/v1/chat/completions');
  assert.equal(received.body.messages[1].content, JSON.stringify(payload));
  assert.equal(result.reply, '您更关注服务内容还是实施流程？');
});

test('service repairs unsupported promises once and refuses a persistently unsafe draft', async () => {
  let calls = 0; let repairPrompt;
  const store = new Store(':memory:', { encode: JSON.stringify, decode: JSON.parse });
  const service = new Service(store, { fetcher: async (_url, options) => {
    calls++; repairPrompt = JSON.parse(options.body).messages.at(-1).content;
    return answer({ reply: calls === 1 ? '保证销售额翻倍' : '请问您希望改善哪方面的运营问题？', sourceIds: [] });
  } });
  try {
    const p = await service.call('profile.create', { name: '测试业务' });
    await service.call('settings.save', { ...settings, allowCloud: true, confirmTransfer: true });
    const args = { profileId: p.id, context: '客户：能保证效果吗？', mode: 'cloud', reviewed: true, requestId: 'repair-test' };
    const draft = await service.call('generation.create', args);
    assert.equal(calls, 2); assert.equal(draft.repaired, true); assert.equal(draft.blocked, false);
    assert.match(repairPrompt, /效果保证/);
    service.fetcher = async () => answer({ reply: '明天交付，打八折只收3000元', sourceIds: [] });
    const blocked = await service.call('generation.create', { ...args, requestId: 'unsafe-test' });
    assert.equal(blocked.blocked, true); assert.equal(blocked.reply, '');
    await assert.rejects(service.call('generation.verify', { profileId: p.id, generationId: blocked.id, reply: '复制' }), /不可复制/);
  } finally { service.close(); }
});

test('changing provider URL cannot forward a previously saved credential', async () => {
  const service = new Service(new Store(':memory:', { encode: JSON.stringify, decode: JSON.parse }));
  try {
    await service.call('settings.save', settings);
    await assert.rejects(service.call('settings.save', { baseUrl: 'https://other.example/v1', model: 'test' }), /原密钥不会转发/);
    assert.equal(service.publicSettings().baseUrl, settings.baseUrl);
    await service.call('settings.save', { baseUrl: 'https://other.example/v1', model: 'test', apiKey: 'different-test-key' });
    assert.equal(service.publicSettings().keyConfigured, true);
  } finally { service.close(); }
});

test('existing DeepSeek Flash settings move to V4 Pro without losing the saved key or cloud consent', () => {
  const store = new Store(':memory:', { encode: JSON.stringify, decode: JSON.parse });
  const service = new Service(store);
  try {
    store.put('settings', { id: 'model-settings', baseUrl: 'https://api.deepseek.com',
      model: 'deepseek-flash', apiKey: 'synthetic-test-key', allowCloud: true });
    const settings = service.publicSettings();
    assert.equal(settings.model, 'deepseek-v4-pro');
    assert.equal(settings.keyConfigured, true);
    assert.equal(settings.allowCloud, true);
    assert.equal(store.get('model-settings', 'settings').model, 'deepseek-v4-pro');
  } finally { service.close(); }
});

test('retrieval excludes unrelated source text and redacts contact data in relevant snippets', () => {
  const prepared = buildPayload({ profile: { id: 'business', name: '测试', revision: 1 }, context: '介绍培训服务', instruction: '', rules: [], sources: [
    { id: 'related', name: '培训服务', status: 'confirmed', text: '培训服务请联系13800138000或person@example.com' },
    { id: 'unrelated', name: '无关文件', status: 'confirmed', text: '隐私文件无需传输' }
  ] });
  assert.deepEqual(prepared.snippets.map(s => s.sourceId), ['related']);
  assert.doesNotMatch(JSON.stringify(prepared), /13800138000|person@example.com|隐私文件无需传输/);
});

test('quoting an uncited price is blocked even if another valid price rule is cited', () => {
  const prepared = { snippets: [], confirmedRules: [
    { id: 'a', type: 'price', value: '基础服务每月5000元' }, { id: 'b', type: 'price', value: '升级服务每月8000元' }
  ] };
  assert.equal(validateReply({ reply: '每月8000元', factIds: ['a'] }, prepared).blocked, true);
  assert.equal(validateReply({ reply: '每月8000元', factIds: ['b'] }, prepared).blocked, false);
});
