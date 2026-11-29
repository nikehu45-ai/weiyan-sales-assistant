import { redact } from './conversation-context.mjs';
const text = value => String(value || '');
export const isActive = rule => rule.status === 'confirmed' && (!rule.validUntil || Date.now() <= new Date(rule.validUntil + 'T23:59:59').getTime());
export function retrieve(sources, query) {
  const tokens = [...new Set((query.slice(-12000).match(/[\p{Script=Han}]{2,}|[a-zA-Z0-9_-]{2,}/gu) || [])
    .flatMap(word => word.length > 3 ? [...Array(word.length - 1)].map((_, i) => word.slice(i, i + 2)) : [word]))].slice(-160);
  return sources.filter(s => s.status === 'confirmed').flatMap(source => {
    const chunks = source.text.match(/[\s\S]{1,900}/g) || [];
    return chunks.map((content, index) => ({ sourceId: source.id, name: source.name, locator: `片段 ${index + 1}`,
      content, score: tokens.reduce((n, token) => n + Number(content.includes(token)), 0) }));
  }).filter(chunk => chunk.score > 0).sort((a, b) => b.score - a.score).slice(0, 4);
}
export function buildPayload({ profile, context, instruction, rules, sources }) {
  const confirmedSources = new Set(sources.filter(source => source.status === 'confirmed').map(source => source.id));
  const facts = rules.filter(rule => isActive(rule) && (!rule.sourceId || confirmedSources.has(rule.sourceId)))
    .map(r => ({ id: r.id, key: redact(r.key), type: r.type, value: redact(r.value), sourceId: r.sourceId || null }));
  if (JSON.stringify(facts).length > 18000) throw new Error('当前业务规则过多，请按产品线拆分或精简规则后生成');
  const snippets = retrieve(sources, context + '\n' + instruction).map(s => ({ ...s, name: redact(s.name), content: redact(s.content) }));
  return { profile: { id: profile.id, name: profile.name, revision: profile.revision },
    context: redact(context).slice(-16000), instruction: redact(instruction).slice(0, 2000), confirmedRules: facts, snippets };
}

