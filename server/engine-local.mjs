import { cloudReply, demoReply, validateReply } from './generation.mjs';

export async function generateReply(payload, settings, signal, fetcher = fetch, mode = 'cloud') {
  let output = mode === 'demo' ? demoReply(payload) : await cloudReply(payload, settings, signal, fetcher);
  let checked = validateReply(output, payload);
  let repaired = false;
  if (checked.blocked && mode === 'cloud') {
    if (signal?.aborted) throw new Error('生成已取消或超时');
    output = await cloudReply(payload, settings, signal, fetcher, checked.violations);
    checked = validateReply(output, payload); repaired = true;
  }
  return { output, checked, repaired };
}

export async function checkReply(output, payload) { return validateReply(output, payload); }

export async function testConnection(settings, signal, fetcher = fetch) {
  const result = await generateReply({ profile: { name: '连通性测试' }, context: '测试连接，不含真实客户消息。',
    instruction: '', confirmedRules: [], snippets: [] }, settings, signal, fetcher);
  if (result.checked.blocked) throw new Error('模型可连接，但测试输出未通过结构与事实检查');
  return { connected: true, model: settings.model, reply: result.checked.reply };
}
