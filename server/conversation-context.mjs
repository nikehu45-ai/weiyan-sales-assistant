import { messageOrder } from './message-order.mjs';
export const redact = value => String(value || '')
  .replace(/(?<!\d)1[3-9]\d{9}(?!\d)/g, '[手机号]')
  .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, '[邮箱]');

function manualHistory(messages) {
  if (messages.length <= 80) return { earlier: [], recent: messages };
  const recent = messages.slice(-60);
  const earlier = messages.slice(0, -60);
  const focus = recent.filter(item => item.role === 'customer').slice(-5).map(item => item.text).join(' ');
  const terms = new Set([...(focus.match(/[\p{Script=Han}]{2,}|[a-zA-Z0-9]{2,}/gu) || [])
    .flatMap(word => word.length > 3 ? [...Array(word.length - 1)].map((_, index) => word.slice(index, index + 2)) : [word])].slice(-100));
  const ranked = earlier.map((item, index) => ({ item, index, score:
    [...terms].reduce((sum, term) => sum + Number(item.text.includes(term)), 0) +
    Number(/预算|报价|价格|费用|时间|日期|地点|需求|方案|服务|房源|交付|优惠|合同/.test(item.text)) * 2 +
    index / Math.max(1, earlier.length) }));
  const selected = ranked.sort((a, b) => b.score - a.score).slice(0, 20)
    .sort((a, b) => a.index - b.index).map(entry => entry.item);
  return { earlier: selected, recent };
}

export function conversationContext(store, profileId, conversationId, { manual = false } = {}) {
  const conversation = store.get(conversationId, 'wechat_conversation');
  if (conversation.profileId !== profileId || conversation.tracked !== true)
    throw new Error('当前会话未在启用名单中');
  const messages = store.conversationMessages(profileId, conversationId)
    .filter(message => ['self', 'customer'].includes(message.role) &&
      typeof message.text === 'string' && message.text.trim())
    .sort(messageOrder);
  const latest = messages.at(-1);
  if (manual && !messages.some(message => message.role === 'customer'))
    throw new Error('当前没有可参考的客户文字消息');
  if (!latest || (!manual && latest.role !== 'customer'))
    throw new Error('最近一条文字消息不是客户发送，当前无需生成回复');
  const selected = manual ? manualHistory(messages) : { earlier: [], recent: messages.slice(-16) };
  const format = message => `${message.role === 'self' ? '我' : '客户'}：${redact(message.text).slice(0, 1000)}`;
  const olderContext = selected.earlier.map(format).join('\n').slice(0, 3500);
  const recentContext = selected.recent.map(format).join('\n').slice(-8500);
  const context = olderContext ? `更早的相关对话：\n${olderContext}\n近期对话：\n${recentContext}` : recentContext;
  return { conversationId, messageRevision: conversation.messageRevision || 0,
    latestMessageId: latest.id, latestRole: latest.role, context,
    messageCount: selected.earlier.length + selected.recent.length };
}
