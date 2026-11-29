const text = value => String(value || '');
export { isActive, retrieve, buildPayload } from './payload.mjs';

export function demoReply(payload) {
  const input = payload.context;
  let reply, strategy, missing;
  if (/贵|价格|报价|预算|便宜|两千|五千/.test(input)) {
    reply = '方便把对方报价包含的服务发我看看吗？我们可以先对照交付内容和您最需要解决的问题，再判断哪种方案更适合您。';
    strategy = '先确认服务范围，再解释交付差异，不直接承诺降价。'; missing = ['对方报价包含的服务', '客户最希望解决的问题'];
  } else if (/保证|效果|收益|销量/.test(input)) {
    reply = '理解您对效果的顾虑。方便说一下您最希望改善的具体问题吗？我们可以先把交付内容和评估方式对齐，再看是否适合合作。';
    strategy = '确认客户的目标，说明可交付的内容，避免承诺未经确认的结果。'; missing = ['客户希望改善的具体指标'];
  } else if (/考虑|再看看|不急|以后/.test(input)) {
    reply = '好的，您先考虑。现在主要还有哪一点需要确认？如果您方便，我们可以把这部分先说清楚，您再做决定。';
    strategy = '先澄清尚未解决的顾虑，避免把“考虑”直接归因于价格。'; missing = ['客户尚未解决的顾虑'];
  } else {
    reply = '方便再具体说一下您目前最需要解决的问题吗？我可以结合相关服务内容，帮您确认下一步怎么安排更合适。';
    strategy = '先补齐需求，再基于已确认的业务资料提供建议。'; missing = ['具体需求和当前限制'];
  }
  return { reply, strategy, situation: '本地规则示例，待销售结合实际对话核对。',
    missing, sourceIds: payload.snippets.map(s => s.sourceId), mode: 'demo' };
}

function chineseNumber(value) {
  const digit = { 零: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
  const unit = { 十: 10, 百: 100, 千: 1000 }; let total = 0, section = 0, current = 0;
  for (const character of value) {
    if (character in digit) current = digit[character];
    else if (character === '万') { total += (section + current || 1) * 10000; section = 0; current = 0; }
    else { section += (current || 1) * unit[character]; current = 0; }
  }
  return total + section + current;
}
function amounts(value) {
  const raw = text(value).replace(/[零一二两三四五六七八九十百千万]+(?=美元|欧元|港元|元)/g, v => String(chineseNumber(v)));
  const currency = symbol => ['美元', '$', 'USD'].includes(symbol) ? 'USD' : ['欧元', '€', 'EUR'].includes(symbol) ? 'EUR'
    : ['港元', 'HKD', 'HK$'].includes(symbol) ? 'HKD' : 'CNY';
  const unit = s => /每月|月费|按月|元\s*\/月/.test(s) ? 'month' : /每年|年费|按年|元\s*\/年/.test(s) ? 'year'
    : /一次性|项目总价|总价|每项目|元\s*\/项目/.test(s) ? 'project' : null;
  return [...raw.matchAll(/(?:(HK\$|[￥¥$€]|USD|EUR|CNY|RMB|HKD)\s*(\d[\d,.]*)(万)?|(\d[\d,.]*)(万)?\s*(人民币|美元|欧元|港元|元))/g)]
    .map(m => ({ amount: Number((m[2] || m[4]).replaceAll(',', '')) * (m[3] || m[5] ? 10000 : 1),
      currency: currency(m[1] || m[6]), unit: unit(raw.slice(Math.max(0, m.index - 12), m.index + m[0].length + 12)) }));
}
export function validateReply(output, payload) {
  if (!output || typeof output.reply !== 'string' || !output.reply.trim() || output.reply.length > 2500)
    throw new Error('模型没有返回可用回复，请重新生成或调整模型设置');
  for (const key of ['situation', 'strategy', 'intent', 'replyGoal', 'stage'])
    if (output[key] !== undefined && (typeof output[key] !== 'string' || output[key].length > 1000))
      throw new Error('模型返回的分析字段格式不正确');
  for (const key of ['sourceIds', 'factIds', 'missing', 'caseIds'])
    if (output[key] !== undefined && (!Array.isArray(output[key]) || output[key].length > 30 ||
      output[key].some(value => typeof value !== 'string' || value.length > 500)))
      throw new Error('模型返回的引用或待核对字段格式不正确');
  const factIds = [...new Set(output.factIds || [])];
  const sourceIds = [...new Set(output.sourceIds || [])];
  const caseIds = [...new Set(output.caseIds || [])];
  const citedRules = payload.confirmedRules.filter(rule => !rule.id || factIds.includes(rule.id) || (rule.sourceId && sourceIds.includes(rule.sourceId)));
  const permittedQuotes = citedRules.filter(rule => ['price', 'discount'].includes(rule.type)).flatMap(rule => amounts(rule.value));
  const allowed = new Set(permittedQuotes.map(q => q.currency + ':' + q.amount));
  const violations = [];
  if (factIds.some(id => !payload.confirmedRules.some(rule => rule.id === id))) violations.push('模型引用了不存在或未生效的业务规则');
  if (amounts(output.reply).length && !citedRules.some(rule => ['price', 'discount'].includes(rule.type)))
    violations.push('报价没有引用本次已确认的业务规则');
  for (const quote of amounts(output.reply)) {
    if (!allowed.has(quote.currency + ':' + quote.amount)) violations.push('回复含未经确认的金额或币种');
    else if (quote.unit && !permittedQuotes.some(q => q.amount === quote.amount && q.currency === quote.currency && (!q.unit || q.unit === quote.unit)))
      violations.push('回复的计价单位与已确认报价不一致');
  }
  const promises = output.reply.match(/[^。！？\n]*(?:保证|确保|保底|承诺)[^。！？\n]*/g) || [];
  for (const sentence of promises) {
    if (/(?:不|无法|不能|不应|避免).{0,3}(?:保证|确保|保底|承诺)/.test(sentence)) continue;
    if (/(?:销售额|收益|效果|销量|成交|翻倍|百分|%|赚钱)/.test(sentence)) violations.push('回复包含效果保证，请人工核对');
  }
  if (/(?:赠送|打折|折扣|优惠\d|(?:可以|能|给您|给你).{0,5}(?:降价|便宜|优惠))/.test(output.reply) && !payload.confirmedRules.some(r => r.type === 'discount'))
    violations.push('回复包含未经确认的优惠或赠送');
  for (const discount of output.reply.match(/(?:\d+(?:\.\d+)?|[一二三四五六七八九十]+)\s*折|\d+(?:\.\d+)?\s*%/g) || [])
    if (!citedRules.some(r => r.type === 'discount' && r.value.includes(discount)))
      violations.push('回复包含未经引用支持的折扣或比例');
  if (/(?<!\d)1[3-9]\d{9}(?!\d)|[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i.test(output.reply))
    violations.push('回复包含联系方式，请人工核对');
  const delivery = output.reply.match(/[^。！？\n]*(?:交付|交货|上线|完成实施)[^。！？\n]*/g) || [];
  for (const sentence of delivery) {
    const durations = sentence.match(/(?:\d+|[一二两三四五六七八九十]+)(?:个)?(?:工作)?(?:天|日|周|月)|明天|后天/g) || [];
    if (durations.some(d => !citedRules.some(r => r.type === 'delivery' && r.value.includes(d))))
      violations.push('回复包含未经确认的交付时限');
  }
  const actualIds = new Set([...payload.snippets.map(s => s.sourceId), ...payload.confirmedRules.map(r => r.sourceId).filter(Boolean)]);
  if (sourceIds.some(id => !actualIds.has(id))) violations.push('模型引用了不存在的资料来源');
  if (caseIds.some(id => !(payload.caseStrategies || []).some(item => item.id === id)))
    violations.push('模型引用了未提供的案例策略');
  return { reply: violations.length ? '' : output.reply.trim(), blocked: violations.length > 0,
    violations: [...new Set(violations)], strategy: text(output.strategy).slice(0, 1000), situation: text(output.situation).slice(0, 1000),
    intent: text(output.intent).slice(0, 1000), stage: text(output.stage).slice(0, 1000),
    replyGoal: text(output.replyGoal).slice(0, 1000), caseIds,
    factIds: factIds.filter(id => payload.confirmedRules.some(rule => rule.id === id)),
    missing: Array.isArray(output.missing) ? output.missing.filter(s => typeof s === 'string').slice(0, 8) : [],
    sourceIds: [...new Set([...sourceIds.filter(id => actualIds.has(id)),
      ...payload.confirmedRules.filter(r => factIds.includes(r.id) && r.sourceId).map(r => r.sourceId)])] };
}

export { endpoint, cloudReply } from './model-provider.mjs';
