import { createHash } from 'node:crypto';
import { messageOrder } from './message-order.mjs';
import { redact } from './conversation-context.mjs';

const intents = [
  ['price', /价格|报价|费用|预算|多少钱|贵|优惠|折扣|付费|收费/],
  ['comparison', /比较|对比|区别|哪家|竞品|其他方案|哪个好/],
  ['timing', /什么时候|多久|时间|日期|排期|预约|何时/],
  ['objection', /担心|顾虑|不放心|风险|考虑一下|再看看|不合适|不确定/],
  ['scope', /包含|包括|提供什么|怎么做|流程|服务范围|功能|效果/],
  ['next_step', /下一步|怎么开始|怎么下单|签约|合同|发我|安排/]
];
const playbook = {
  price: { stage: '方案评估', goal: '解释有依据的价格与适用条件', strategy: '先回答已确认的报价；口径不全时说明需核实的条件' },
  comparison: { stage: '方案评估', goal: '帮助客户比较关键条件', strategy: '确认比较口径，只说明可核实的差异' },
  timing: { stage: '推进下一步', goal: '明确可执行的时间安排', strategy: '回答已确认的时间信息，缺少排期时先核实' },
  objection: { stage: '异议处理', goal: '回应一个主要顾虑', strategy: '先承认顾虑，再用已确认事实回应，避免施压' },
  scope: { stage: '需求与方案匹配', goal: '说清服务能解决什么问题', strategy: '直接回答服务边界，再确认一个关键需求' },
  next_step: { stage: '推进下一步', goal: '约定一个清晰的下一步', strategy: '说明可执行动作及所需信息，不假称已经操作' },
  general: { stage: '需求了解', goal: '回应当前问题并确认一个下一步', strategy: '直接回应已知问题，必要时只问一个关键问题' }
};
const memoryPatterns = [
  ['budget', /(?:预算|可接受(?:的)?价格|价格上限|最多)[^。！？\n]{0,65}/],
  ['need', /(?:我想|我们想|我需要|我们需要|希望|正在找|想要)[^。！？\n]{2,90}/],
  ['preference', /(?:更喜欢|更倾向|优先|不要|不想要|偏好)[^。！？\n]{2,75}/],
  ['objection', /(?:担心|顾虑|怕|不放心|太贵|不合适)[^。！？\n]{0,75}/],
  ['timing', /(?:计划|打算|预计|希望)[^。！？\n]{0,35}(?:今天|明天|后天|本周|下周|这个月|下个月|\d{1,2}月|\d{1,2}号|\d{1,2}日|之前|以后)/]
];

export function salesPlan(messages) {
  const ordered = [...messages].sort(messageOrder).filter(m => m.text && ['self', 'customer'].includes(m.role));
  const lastCustomer = ordered.findLastIndex(m => m.role === 'customer');
  const turn = [];
  for (let i = lastCustomer; i >= 0 && ordered[i].role === 'customer'; i--) turn.unshift(ordered[i]);
  const text = turn.map(m => m.text).join(' ').slice(-1600);
  const intent = intents.find(([, pattern]) => pattern.test(text))?.[0] || 'general';
  return { intent, ...playbook[intent], evidenceMessageIds: turn.map(m => m.id).filter(Boolean) };
}

export function customerMemory(messages) {
  const latest = new Map();
  for (const message of [...messages].sort(messageOrder).slice(-600)) {
    if (message.role !== 'customer' || typeof message.text !== 'string') continue;
    for (const [type, pattern] of memoryPatterns) {
      const match = message.text.match(pattern);
      if (!match) continue;
      const value = redact(match[0]).trim().slice(0, 100);
      if (value.length < 4) continue;
      latest.set(type, { type, value, evidenceMessageId: message.id, observedAt: message.timestamp,
        confidence: '客户明示；可能随时间变化' });
    }
  }
  return [...latest.values()].sort((a, b) => b.observedAt - a.observedAt).slice(0, 5);
}

function progressKind(text) {
  if (/(?:不|没|暂不|先不|不要|取消).{0,8}(?:签|约|订|发|安排|付款|下单)/.test(text)) return null;
  if (/(?:发|给|发送).{0,12}(?:资料|方案|报价单|合同|链接|详情)/.test(text)) return '索取资料';
  if (/(?:约|预约|安排|确定).{0,12}(?:时间|演示|见面|沟通|看房|会议)/.test(text)) return '约定沟通';
  if (/(?:我|我们).{0,5}(?:下单|付款|签约|签合同|确定合作)/.test(text)) return '明确推进合作';
  return null;
}

const laterRejection = /不合作|不考虑|不买|不需要|不签|取消(?:合作|预约|订单)|退款|放弃|算了|暂时不用/;

function salesMove(text) {
  if (/对比|区别|差异/.test(text)) return '解释方案差异与适用条件';
  if (/时间|预约|安排|演示|见面/.test(text)) return '提出具体下一步';
  if (/预算|需求|目标|用途|情况/.test(text) && /[？?]/.test(text)) return '澄清一个关键条件';
  return '直接回应后推进一个下一步';
}

export function observedCaseStrategies(messages, conversationId) {
  const ordered = [...messages].filter(m => m.text && ['self', 'customer'].includes(m.role)).sort(messageOrder);
  const turns = [];
  for (const message of ordered) {
    if (turns.at(-1)?.role === message.role) turns.at(-1).messages.push(message);
    else turns.push({ role: message.role, messages: [message] });
  }
  const cases = [];
  for (let i = 0; i + 2 < turns.length; i++) {
    const [question, answer, reaction] = turns.slice(i, i + 3);
    if (question.role !== 'customer' || answer.role !== 'self' || reaction.role !== 'customer') continue;
    const elapsed = reaction.messages[0].timestamp - answer.messages.at(-1).timestamp;
    if (elapsed < 0 || elapsed > 7 * 86400) continue;
    const outcome = progressKind(reaction.messages.map(m => m.text).join(' ').slice(0, 500));
    if (!outcome) continue;
    const laterCustomer = turns.slice(i + 3, i + 33).filter(turn => turn.role === 'customer' &&
      turn.messages[0].timestamp - reaction.messages[0].timestamp <= 30 * 86400);
    if (laterCustomer.some(turn => turn.messages.some(message => laterRejection.test(message.text)))) continue;
    const intent = salesPlan(question.messages).intent;
    const strategy = salesMove(answer.messages.map(m => m.text).join(' ').slice(-1000));
    const evidenceIds = [question.messages.at(-1).id, answer.messages.at(-1).id, reaction.messages[0].id];
    const id = createHash('sha256').update(evidenceIds.join(':')).digest('hex').slice(0, 24);
    cases.push({ id, conversationId, intent, strategy, outcome, evidenceIds,
      observedAt: reaction.messages[0].timestamp, confidence: '仅观察到阶段进展，不能归因于单条回复' });
  }
  return cases;
}

export function relevantStrategies(store, profileId, conversationId, intent) {
  const current = store.get(conversationId, 'wechat_conversation');
  const conversations = store.list('wechat_conversation', profileId)
    .filter(c => c.tracked === true && c.id !== conversationId && c.accountId === current.accountId);
  if (!conversations.length || intent === 'general') return [];
  const byConversation = new Map();
  for (const conversation of conversations)
    byConversation.set(conversation.id, store.conversationMessages(profileId, conversation.id));
  return [...byConversation].flatMap(([id, messages]) => observedCaseStrategies(messages, id))
    .filter(item => item.intent === intent)
    .sort((a, b) => b.observedAt - a.observedAt).slice(0, 3)
    .map(({ id, intent: scene, strategy, outcome, confidence }) => ({ id, scene, strategy, outcome, confidence }));
}

export function observedStyle(feedback) {
  const seen = new Set();
  const replies = feedback.filter(item => {
    if (item.generationId && seen.has(item.generationId)) return false;
    if (item.type !== 'adopted' && !(item.type === 'copied' && item.edited === true)) return false;
    if (item.generationId) seen.add(item.generationId);
    return typeof item.finalReply === 'string';
  }).slice(0, 10).map(item => item.finalReply.trim()).filter(Boolean);
  if (replies.length < 3) return null;
  const lengths = replies.map(reply => reply.length).sort((a, b) => a - b);
  const median = lengths[Math.floor(lengths.length / 2)];
  return { length: median < 70 ? '简短' : median > 180 ? '详细' : '适中',
    questionEnding: replies.filter(reply => /[？?]$/.test(reply)).length > replies.length / 2,
    basis: `${replies.length} 条用户已编辑复制或明确标记已使用的草稿；仅用于表达风格，不代表已发送` };
}
