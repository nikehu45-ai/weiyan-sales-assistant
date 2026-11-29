/* Keep the daily reply flow short; the workbench retains the full conversation. */
const uxPreviousRender = render;
const uxStyles = document.createElement('link');
uxStyles.rel = 'stylesheet'; uxStyles.href = './ux.css'; document.head.appendChild(uxStyles);
const editingDrafts = new Set();
let modelAdvancedOpen = false;
let businessGroup = '';
let businessVisible = 100;
let toastFadeTimer;
let toastHideTimer;
notify = function (message) {
  let toast = document.getElementById('toast');
  if (!toast) {
    toast = document.createElement('div');
    toast.id = 'toast'; toast.className = 'toast';
    toast.setAttribute('role', 'status');
    toast.setAttribute('aria-live', 'polite');
    document.body.append(toast);
  }
  clearTimeout(toastFadeTimer); clearTimeout(toastHideTimer);
  toast.textContent = String(message ?? '');
  toast.hidden = false;
  toast.classList.remove('is-fading');
  toastFadeTimer = setTimeout(() => toast.classList.add('is-fading'), 2000);
  toastHideTimer = setTimeout(() => { toast.hidden = true; }, 2300);
};
const originalBusinessPage = businessPage;
const actionable = new Set(['pending', 'generating', 'ready', 'review', 'failed', 'stale']);

businessPage = function () {
  const groups = new Map();
  for (const customer of state.customers) for (const group of customer.groups || []) {
    const entry = groups.get(group.id) || { name: group.name, count: 0 };
    entry.count++; groups.set(group.id, entry);
  }
  if (businessGroup && !groups.has(businessGroup)) businessGroup = '';
  const matches = state.customers.filter(customer =>
    (bizFilter === 'all' || (bizFilter === 'enabled' ? customer.enabled : !customer.enabled)) &&
    (!businessGroup || customer.groups?.some(group => group.id === businessGroup)) &&
    (customer.name.includes(bizQuery) || customer.id.includes(bizQuery)));
  const rows = matches.slice(0, businessVisible).map((customer, index) =>
    `<div class="manage"><div class="manage-person"><span class="avatar ${index % 2 ? 'alt' : ''}">${esc(customer.name[0])}</span><div><strong>${esc(customer.name)}</strong><p>${customer.lastAt ? '微信好友 · 私聊' : '群聊好友 · 暂无私聊消息'}</p></div></div><p>${esc(customer.chatMessages?.at(-1)?.text || (customer.lastAt ? '' : '等待私聊消息'))}</p><div class="switch-col"><button class="toggle ${customer.enabled ? 'on' : ''}" data-toggle="${esc(customer.id)}" aria-label="${esc(customer.name)}自动生成回复" aria-pressed="${customer.enabled}"></button>${customer.enabled ? '已开启' : '未启用'}</div></div>`).join('');
  const original = originalBusinessPage();
  const documentSection = original.slice(original.indexOf('<section class="card document">'));
  return `<main class="business"><section class="card"><div class="heading"><div><h1 class="section-title">自动生成回复的客户</h1><p>选择单聊客户，也可按所在群聊找到好友；只为开启的客户读取私聊并生成建议。</p></div><button data-action="pause">${state.paused ? '▶ 恢复全部' : '◉ 全部暂停'}</button></div><div class="biz-tools"><div class="biz-search"><input id="biz-search" placeholder="搜索客户或微信号" value="${esc(bizQuery)}"></div><button class="biz-filter ${bizFilter === 'all' ? 'active' : ''}" data-biz-filter="all">全部（${state.customers.length}）</button><button class="biz-filter ${bizFilter === 'enabled' ? 'active' : ''}" data-biz-filter="enabled">已启用（${selectedCount()}）</button><button class="biz-filter ${bizFilter === 'disabled' ? 'active' : ''}" data-biz-filter="disabled">未启用（${state.customers.length - selectedCount()}）</button></div><div class="group-filter"><label for="group-filter">按群聊筛选好友</label><select id="group-filter"><option value="">全部群聊</option>${[...groups].sort((a, b) => a[1].name.localeCompare(b[1].name, 'zh-CN')).map(([id, info]) => `<option value="${esc(id)}" ${businessGroup === id ? 'selected' : ''}>${esc(info.name)}（${info.count}）</option>`).join('')}</select><span>${matches.length} 位符合条件</span></div><div class="control-head"><span>客户</span><span>最近消息</span><span>自动生成状态</span></div><div class="business-customers">${rows || '<div class="empty">没有符合条件的好友</div>'}</div>${matches.length > businessVisible ? `<button class="business-more" data-business-more>显示更多（剩余 ${matches.length - businessVisible} 位）</button>` : ''}</section>${documentSection}`;
};

function recentMessage(item, customer) {
  const who = item.role === 'self' ? '我' : customer.name;
  return `<div class="recent-message ${item.role === 'self' ? 'from-self' : ''}"><span>${esc(who)}</span><p>${esc(item.text)}</p></div>`;
}
assistantPage = function (c) {
  const enabled = state.customers.filter(item => item.enabled);
  const pending = enabled.filter(item => actionable.has(item.status));
  if (filter === 'pending' && pending.length === 0 && enabled.length) filter = 'sent';
  const pool = filter === 'pending' ? pending : enabled;
  const list = pool.filter(item => item.name.includes(query) || item.chatMessages?.some(m => m.text?.includes(query)))
    .sort((a, b) => (b.lastAt || b.chatMessages?.at(-1)?.timestamp || 0) - (a.lastAt || a.chatMessages?.at(-1)?.timestamp || 0));
  const visible = c.enabled;
  const recent = (c.chatMessages || []).slice(-3);
  const customerLast = [...(c.chatMessages || [])].reverse().find(m => m.role === 'customer');
  const issue = c.status === 'failed' ? `生成失败：${c.reason || '请重试'}`
    : c.status === 'review' ? `请核对后重新生成：${c.reason || '建议未通过校验'}`
      : c.status === 'stale' ? '消息或业务资料已更新，请重新生成'
        : c.status === 'no_reply' ? '这条消息看起来无需回复；如需跟进，可手动生成。'
          : c.status === 'generating' ? 'AI 正在生成草稿…' : '';
  return `<main class="two"><section class="card list-card"><div class="list-head"><div><h1>客户 <span>${enabled.length}</span></h1><p class="muted">${pending.length} 位需要处理</p></div><button class="icon-btn" data-action="refresh" aria-label="刷新消息" title="刷新消息">↻</button></div><div class="search"><input id="search" value="${esc(query)}" placeholder="搜索客户或消息" aria-label="搜索客户或消息"></div><div class="seg"><button data-filter="pending" class="${filter === 'pending' ? 'active' : ''}">待处理 ${pending.length}</button><button data-filter="sent" class="${filter === 'sent' ? 'active' : ''}">全部客户</button></div><div class="client-list">${list.map((item, index) => `<div class="client-entry"><button class="client ${item.id === c.id ? 'active' : ''}" data-client="${esc(item.id)}"><span class="avatar ${index % 2 ? 'alt' : ''}">${esc(item.name[0])}</span><span class="client-main"><span class="client-line"><strong>${esc(item.name)}</strong><time>${esc(item.last)}</time></span><p>${esc(item.chatMessages?.at(-1)?.text || '')}</p>${badge(item)}</span></button>${item.status === 'failed' ? `<button class="inline-retry" data-retry-client="${esc(item.id)}" title="重新生成给 ${esc(item.name)} 的建议">重试</button>` : ''}</div>`).join('') || `<div class="empty">${filter === 'pending' ? '目前没有需要处理的客户消息' : '还没有已开启的客户'}</div>`}</div><div class="list-foot"><span>${state.paused ? '自动建议已暂停' : '仅处理你开启的客户会话'}</span></div></section><section class="card detail-card">${visible ? `<div class="person"><span class="avatar">${esc(c.name[0])}</span><div><strong>${esc(c.name)}</strong><p>本机微信单聊</p></div>${badge(c)}</div><div class="messages"></div><div class="reply"><div class="latest-context">${customerLast ? `${c.chatMessages?.at(-1)?.role === 'self' ? '客户之前说：' : '客户刚说：'}<strong>${esc(customerLast.text)}</strong>` : '暂无客户消息'}</div><div class="recent-context"><div class="recent-heading">最近 3 条消息</div>${recent.length ? recent.map(item => recentMessage(item, c)).join('') : '<p class="muted">暂无文字消息</p>'}</div><div class="reply-head"><span>✦ AI 草稿 · 未发送</span></div>${issue ? `<p class="reply-issue ${c.status}">${esc(issue)}</p>` : ''}<textarea id="draft" aria-label="AI 生成的回复草稿" readonly placeholder="${c.status === 'no_reply' ? '这条消息无需回复' : '有新客户消息后，AI 草稿会出现在这里'}">${esc(draftEdit || c.draft)}</textarea><div class="actions"><button data-action="edit">编辑</button><button data-action="generate">${c.status === 'no_reply' ? '仍要生成' : '重新生成'}</button><button class="primary" data-action="copy">复制去微信</button><button class="done" data-action="mark">已使用这条建议</button></div></div>` : '<div class="empty">请在“我的客户”中开启客户，再选择会话</div>'}</section></main>`;
};

function decorateReplyFlow() {
  const c = currentCustomer();
  if (!c?.enabled || state.tab !== 'assistant') return;
  const editor = document.getElementById('draft');
  const edit = document.querySelector('.reply [data-action="edit"]');
  const label = document.querySelector('.reply-head span');
  const copy = document.querySelector('.reply [data-action="copy"]');
  const mark = document.querySelector('.reply [data-action="mark"]');
  const key = c.generation?.id;
  if (label) label.textContent = c.status === 'generating' ? '✦ AI 正在写草稿…'
    : c.status === 'sent' ? '✦ AI 草稿 · 已记录使用' : '✦ AI 草稿 · 未发送';
  if (copy) copy.textContent = '复制去微信';
  if (mark) mark.textContent = '已使用这条建议';
  if (!editor || !edit) return;
  const editing = !!key && editingDrafts.has(key);
  editor.readOnly = !editing;
  editor.classList.toggle('is-editing', editing);
  edit.textContent = editing ? '完成编辑' : '编辑';
  edit.disabled = !key || c.generation.blocked || c.status === 'stale';
  edit.onclick = () => {
    if (editingDrafts.has(key)) editingDrafts.delete(key);
    else editingDrafts.add(key);
    render();
    if (editingDrafts.has(key)) document.getElementById('draft')?.focus();
  };
  document.querySelectorAll('[data-retry-client]').forEach(button => {
    button.onclick = event => { event.stopPropagation(); generateFor(button.dataset.retryClient); };
  });
}

function decorateSettingsSummary() {
  const card = document.querySelector('.settings .setting');
  if (!card) return;
  const heading = card.querySelector('h1');
  if (heading) heading.textContent = '模型链接';
  const main = document.createElement('div'); main.className = 'service-main';
  const details = document.createElement('details'); details.className = 'model-advanced';
  details.open = modelAdvancedOpen;
  const summary = document.createElement('summary'); summary.textContent = '高级设置';
  details.append(summary);
  const model = card.querySelector('#model')?.closest('label');
  const key = card.querySelector('#api-key')?.closest('label');
  const test = [...card.querySelectorAll('.weiyan-model-extra button')].find(button => button.textContent.includes('测试模型连接'));
  const save = card.querySelector('[data-action="save-config"]');
  for (const node of [model, key]) if (node) main.append(node);
  const actions = document.createElement('div'); actions.className = 'service-actions';
  if (save) actions.append(save);
  if (test) { test.textContent = modelTestBusy ? '正在测试…' : '测试连接'; actions.append(test); }
  main.append(actions);
  const extra = card.querySelector('.weiyan-model-extra');
  if (extra) {
    for (const child of [...extra.children]) details.append(child);
    extra.remove();
  }
  for (const child of [...card.children]) if (child !== heading && child !== main && child !== details) details.append(child);
  details.addEventListener('toggle', () => { modelAdvancedOpen = details.open; });
  card.append(main, details);
  const reset = document.querySelector('.settings [data-action="reset"]');
  if (reset) reset.hidden = true;
}

function decorateBusinessFilter() {
  const group = document.getElementById('group-filter');
  if (group) group.onchange = () => { businessGroup = group.value; businessVisible = 100; render(); };
  const more = document.querySelector('[data-business-more]');
  if (more) more.onclick = () => { businessVisible += 100; render(); };
  document.querySelectorAll('.manage-person p').forEach((element, index) => {
    const customerId = element.closest('.manage')?.querySelector('[data-toggle]')?.dataset.toggle;
    const customer = state.customers.find(item => item.id === customerId);
    if (customer) element.textContent = customer.lastAt ? '微信好友 · 私聊' : '群聊好友 · 暂无私聊消息';
  });
}

render = function () {
  uxPreviousRender();
  decorateReplyFlow();
  decorateSettingsSummary();
  decorateBusinessFilter();
};
render();

startApplication().catch(error => notify(error.message || '启动未完成，请重启应用'));
