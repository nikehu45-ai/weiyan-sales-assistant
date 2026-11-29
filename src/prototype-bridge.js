/* The supplied prototype owns markup and styles. This bridge supplies local data. */
let localDatabaseScan = null;
let scanBusy = false;
let setupBusy = false;
let setupStatus = '';
let installToolsNeeded = false;
const originalAction = action;
const originalWizardOne = wizardOne;
const originalBind = bind;
const originalRender = render;
const storageSet = Storage.prototype.setItem;
Storage.prototype.setItem = function (key, value) {
  if (key !== 'weiyan-ui-v2') storageSet.call(this, key, value);
};
localStorage.removeItem('weiyan-ui-v2');
state = defaults();
state.complete = false;
state.step = 1;
demoScan = false;

function recentCustomerText(items) {
  return (items || []).filter(m => m.role === 'customer' && typeof m.text === 'string')
    .sort((a, b) => a.timestamp - b.timestamp).slice(-10).map(m => m.text);
}
function sessionCustomer(session, restored) {
  const latestTextAt = restored?.at(-1)?.timestamp || 0;
  const lastAt = latestTextAt || session.lastAt || 0;
  return { id: session.id, name: session.name || session.id,
    lastAt,
    last: lastAt ? new Date(lastAt * 1000).toLocaleString('zh-CN', {
      month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '',
    enabled: !!restored, status: restored ? 'pending' : 'idle',
    groups: Array.isArray(session.groups) ? session.groups : [],
    messages: recentCustomerText(restored), chatMessages: restored || [],
    avatar: session.avatar || null, historyHasMore: false, historyBefore: null,
    historyTotal: restored?.length || 0, draft: '', reason: '' };
}
function avatarSource(value) {
  return typeof value === 'string' && /^data:image\/(jpeg|png);base64,[A-Za-z0-9+/=]+$/.test(value) ? value : null;
}
function addAvatar(element, value, name) {
  const src = avatarSource(value);
  if (!element || !src) return;
  element.textContent = '';
  const img = document.createElement('img'); img.src = src; img.alt = name + '头像';
  img.style.cssText = 'width:100%;height:100%;object-fit:cover;border-radius:inherit';
  element.appendChild(img);
}
function showAvatars() {
  for (const element of document.querySelectorAll('[data-client], [data-toggle], [data-pick]')) {
    const id = element.dataset.client || element.dataset.toggle || element.dataset.pick;
    const c = state.customers.find(item => item.id === id);
    const avatar = element.matches('[data-client]') ? element.querySelector('.avatar')
      : element.matches('[data-pick]') ? element.parentElement?.querySelector('.avatar')
        : element.closest('.manage')?.querySelector('.avatar');
    if (c) addAvatar(avatar, c.avatar, c.name);
  }
  const selected = state.customers.find(c => c.id === state.selected);
  if (selected) addAvatar(document.querySelector('.person .avatar'), selected.avatar, selected.name);
}
function showConversation() {
  const c = state.customers.find(item => item.id === state.selected);
  const box = document.querySelector('.detail-card .messages');
  if (!box || !c?.enabled) return;
  box.replaceChildren();
  const title = document.createElement('h3');
  title.textContent = '聊天记录 · 双方消息' + (c.historyTotal ? `（已导入 ${c.historyTotal} 条文字）` : '');
  box.appendChild(title);
  if (c.historyHasMore) {
    const older = document.createElement('button'); older.className = 'outline';
    older.textContent = '加载更早的 100 条'; older.dataset.action = 'older';
    older.onclick = () => loadHistory(c.id, c.historyBefore, true);
    box.appendChild(older);
  }
  for (const item of c.chatMessages || []) {
    const self = item.role === 'self';
    const row = document.createElement('div'); row.className = 'weiyan-chat-row' + (self ? ' self' : '');
    const avatar = document.createElement('span'); avatar.className = 'avatar';
    avatar.textContent = self ? '我' : c.name[0] || '客';
    addAvatar(avatar, self ? localDatabaseScan?.selfAvatar : c.avatar, self ? '我的' : c.name);
    const body = document.createElement('div'); body.className = 'weiyan-chat-body';
    const label = document.createElement('small');
    label.textContent = (self ? '我' : c.name) + ' · ' + new Date(item.timestamp * 1000).toLocaleString('zh-CN');
    const message = document.createElement('p'); message.textContent = item.text;
    body.append(label, message); row.append(avatar, body); box.appendChild(row);
  }
  if (!c.chatMessages?.length) {
    const empty = document.createElement('p'); empty.className = 'muted';
    empty.textContent = '尚未导入此会话的文字消息。'; box.appendChild(empty);
  }
}
async function loadHistory(chatId, before = null, append = false) {
  const c = state.customers.find(item => item.id === chatId);
  if (!c?.enabled || !window.huida?.wechatMessages) return;
  const response = await window.huida.wechatMessages(chatId, before);
  if (response?.error) throw new Error(response.error);
  const page = response.result;
  c.chatMessages = append ? [...page.messages, ...(c.chatMessages || [])] : page.messages;
  c.historyHasMore = page.hasMore; c.historyBefore = page.nextBefore; c.historyTotal = page.total;
  if (state.selected === chatId) render();
}
const chatStyle = document.createElement('style');
chatStyle.textContent = '.weiyan-chat-row{display:flex;gap:10px;align-items:flex-start;margin:12px 0}.weiyan-chat-row.self{flex-direction:row-reverse}.weiyan-chat-row>.avatar{width:34px;height:34px;min-width:34px;font-size:14px}.weiyan-chat-body{max-width:82%}.weiyan-chat-body small{display:block;color:#8c9a94;font-size:11px;margin-bottom:4px}.weiyan-chat-row.self small{text-align:right}.weiyan-chat-body p{background:#fff;color:#243147;border-radius:9px;padding:10px 13px;line-height:1.65;white-space:pre-wrap;overflow-wrap:anywhere}.weiyan-chat-row.self p{background:#dcefeb}.messages>.outline{padding:7px 11px;font-size:12px;margin:4px 0 12px}';
document.head.appendChild(chatStyle);
function adjustCopy() {
  const label = document.querySelector('.wizard-label');
  if (label && state.step === 1) label.textContent = '步骤 1 / 3 · 本机微信读取';
  const set = (selector, value) => { const element = document.querySelector(selector); if (element) element.textContent = value; };
  set('.chip', localDatabaseScan?.state === 'readable' ? '本机微信只读 · 已连接' : '本机微信 · 未连接');
  set('.notice', localDatabaseScan?.state === 'readable'
    ? 'ⓘ 已连接本机微信数据库；仅导入已勾选单聊的文字消息。回复建议等后续功能仍为原型演示。'
    : 'ⓘ 请先连接本机微信数据库并选择单聊。');
  set('.list-head .muted', '仅显示已选择并导入的本机单聊');
  set('.list-foot span', '仅为已选择客户读取本机消息');
  set('.person p', '已选客户 · 本机微信单聊');
  set('.business > .card > .muted', '会话来自本机微信数据库；仅勾选的单聊会导入文字消息。');
  document.querySelectorAll('.manage-person p').forEach(element => { element.textContent = '本机微信单聊'; });
}
function applyScan(scan) {
  localDatabaseScan = scan;
  if (scan?.state === 'readable' && Array.isArray(scan.sessions)) {
    state.customers = scan.sessions.map(s => sessionCustomer(s, scan.restored?.[s.id]));
    demoScan = true;
    state.selected = state.customers.find(c => c.enabled)?.id || state.customers[0]?.id || '';
  } else demoScan = false;
  render();
  if (state.customers.find(c => c.id === state.selected)?.enabled)
    loadHistory(state.selected).catch(error => notify(error.message || '聊天记录读取失败'));
}

wizardOne = function () {
  const original = originalWizardOne();
  const readable = localDatabaseScan?.state === 'readable';
  const status = setupBusy ? setupStatus || '正在完成本机读取授权…'
    : scanBusy ? '正在核对本机微信数据库…'
    : readable ? '已读取本机微信账号 · ' + localDatabaseScan.sessions.length + ' 个单聊'
      : localDatabaseScan?.state === 'needs_authorization' ? '已发现加密数据库 · 等待本机授权'
        : localDatabaseScan?.state === 'detected' ? '发现数据库文件，尚未读取消息'
        : localDatabaseScan ? '选定目录中未发现可读取的微信单聊' : '等待连接本机微信数据库';
  const detail = setupBusy ? '请等待临时副本启动；如微信要求登录，请在手机确认。'
    : scanBusy ? '正在验证账号、数据库和本机密钥，请稍候。'
    : readable ? '勾选单聊后，仅读取并保存在本机的文字消息。'
      : localDatabaseScan?.reason || '请选择这台电脑上的微信数据目录。';
  const result = original
    .replace('正式产品应验证可读取消息内容，再由你选择客户。本版不会访问微信，只提供演示会话。',
      '先核对本机微信数据库，再选择需要导入文字消息的单聊。')
    .replace(demoScan ? '演示会话已加载' : '真实微信本地读取尚未接入', esc(status))
    .replace(demoScan ? '下方均为虚构客户和消息，仅用于体验配置' : '请加载演示数据，查看完整交互流程', esc(detail))
    .replace(demoScan ? '重新加载' : '加载演示会话', '选择微信数据目录')
    .replaceAll('个人聊天 · 默认不选', '本机单聊')
    .replaceAll('客户会话', '本机单聊')
    .replace('未选中的会话不会自动生成回复建议。生成后由你选择是否复制。',
      '未勾选的会话不会导入消息。取消勾选会删除此应用中已导入的该会话文字。');
  if (localDatabaseScan?.state !== 'needs_authorization') return result;
  const accounts = localDatabaseScan.accounts || [];
  return result + `<div class="scan" style="margin-top:12px"><span>🔐</span><div><strong>完成首次本机读取授权</strong><p>正常退出微信后，应用会使用临时副本验证数据库。可能需要手机确认登录。</p><select id="wechat-account" aria-label="选择微信账号">${accounts.map(a => `<option value="${esc(a.id)}">${esc(a.id)}</option>`).join('')}</select>${installToolsNeeded ? '<p><button data-action="wechat-install-tools">安装系统读取组件</button></p>' : ''}</div><button data-action="wechat-setup" ${setupBusy ? 'disabled' : ''}>开始本机授权</button></div>`;
};

async function setSelection(chatId, enabled) {
  const customer = state.customers.find(c => c.id === chatId);
  if (!customer || !localDatabaseScan?.sessions?.some(s => s.id === chatId)) return;
  if (enabled) {
    notify('正在导入本机文字消息…');
    const response = await window.huida.wechatImport(chatId);
    if (response?.error) throw new Error(response.error);
    customer.enabled = true;
    customer.messages = recentCustomerText(response.result.messages);
    customer.chatMessages = response.result.messages;
    customer.status = 'pending';
    if (!state.customers.find(c => c.id === state.selected)?.enabled) state.selected = chatId;
    notify('已导入 ' + response.result.added + ' 条新文字消息，当前保存 ' + response.result.count + ' 条');
    await loadHistory(chatId);
  } else {
    const response = await window.huida.wechatRemove(chatId);
    if (response?.error) throw new Error(response.error);
    customer.enabled = false; customer.messages = []; customer.chatMessages = [];
    customer.draft = ''; customer.status = 'idle';
    notify('已移除该会话在微言中的文字消息');
  }
  render();
}
bind = function () {
  originalBind();
  document.querySelectorAll('[data-client]').forEach(button => {
    button.onclick = () => {
      draftEdit = ''; showSources = false; state.selected = button.dataset.client; render();
      loadHistory(button.dataset.client).catch(error => notify(error.message || '聊天记录读取失败'));
    };
  });
  document.querySelectorAll('[data-pick],[data-toggle]').forEach(input => {
    input.onclick = async event => {
      event.preventDefault();
      if (localDatabaseScan?.state !== 'readable') return;
      input.disabled = true;
      const chatId = input.dataset.pick || input.dataset.toggle;
      const customer = state.customers.find(c => c.id === chatId);
      try { await setSelection(chatId, !customer?.enabled); }
      catch (error) { input.disabled = false; render(); notify(error.message || '微信导入失败'); }
    };
  });
};
render = function () { originalRender(); adjustCopy(); showAvatars(); showConversation(); };
action = async function (name) {
  if (name === 'wechat-install-tools') {
    const response = await window.huida.wechatInstallTools();
    notify(response?.error || '请按 macOS 系统提示完成安装，然后重新点击本机授权。');
    return;
  }
  if (name === 'wechat-setup') {
    if (setupBusy) return;
    const id = document.getElementById('wechat-account')?.value;
    setupBusy = true; setupStatus = '正在准备临时微信副本…'; render();
    try {
      const response = await window.huida.wechatSetup(id);
      if (response?.error) {
        installToolsNeeded = response.error.includes('Xcode Command Line Tools');
        notify(response.error);
      }
      else if (response?.result) applyScan(response.result);
    } catch (error) { notify(error.message || '本机授权失败'); }
    finally { setupBusy = false; render(); }
    return;
  }
  if (name === 'scan') {
    if (scanBusy || setupBusy) return;
    if (!window.huida?.wechatFolder) return notify('请在桌面应用中选择本机微信数据目录。');
    scanBusy = true; render();
    try {
      const response = await window.huida.wechatFolder();
      if (response?.error) return notify(response.error);
      if (response?.result) applyScan(response.result);
    } catch (error) { notify(error.message || '微信数据库检查失败'); }
    finally { scanBusy = false; render(); }
    return;
  }
  if (name === 'next' && state.step === 1 && localDatabaseScan?.state !== 'readable')
    return notify('请先连接并验证本机微信数据库。');
  if (name === 'refresh') {
    const selected = state.customers.filter(c => c.enabled);
    let added = 0;
    for (const c of selected) {
      const response = await window.huida.wechatImport(c.id);
      if (response?.error) return notify(response.error);
      added += response.result.added;
      c.messages = recentCustomerText(response.result.messages);
      await loadHistory(c.id);
    }
    render(); notify('已刷新 ' + selected.length + ' 个会话，新增 ' + added + ' 条文字消息');
    return;
  }
  if (name === 'reset') { state.complete = false; state.step = 1; render(); return; }
  return originalAction(name);
};

render();
window.huida?.onWechatSetupProgress?.(progress => {
  const names = { copy_prepared: '临时副本已准备，等待微信登录…', waiting: '等待本机密钥验证…',
    verified_progress: '正在验证数据库…', capture_finished: '已完成密钥捕获…',
    keys_saved_privately: '密钥已保存到本机私有目录…', original_signature_unchanged: '原版微信已核对…' };
  if (names[progress.type]) {
    setupStatus = names[progress.type] + (progress.totalDatabases ? ` ${progress.verifiedDatabases}/${progress.totalDatabases}` : '');
    if (setupBusy) render();
  }
});
async function restoreWeChatConnection() {
  if (!appReady || !window.huida?.wechatState) return;
  const response = await window.huida.wechatState();
  if (response?.result) applyScan(response.result);
  else if (response?.error) notify(handleAccessFailure(response).message);
}
