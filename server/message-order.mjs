// Native WeChat timestamps have second precision. Preserve local message order
// within a shard instead of using the random hash of each persisted ID.
export function messageOrder(a, b) {
  if (a.timestamp !== b.timestamp) return a.timestamp - b.timestamp;
  const left = /^(message_\d+\.db):(\d+)$/.exec(a.externalMessageId || '');
  const right = /^(message_\d+\.db):(\d+)$/.exec(b.externalMessageId || '');
  if (left && right && left[1] === right[1]) return Number(left[2]) - Number(right[2]);
  return String(a.id).localeCompare(String(b.id));
}
