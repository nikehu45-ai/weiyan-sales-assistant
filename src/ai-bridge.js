/* Real model and knowledge actions layered over the supplied, unchanged prototype. */
document.title = '微言 · AI 助手';
const aiPreviousRender = render;
const aiPreviousAction = action;
const aiPreviousApplyScan = applyScan;
const aiPreviousLoadHistory = loadHistory;
const aiPreviousSetSelection = setSelection;
let workspaceId = null;
let serviceSnapshot = null;
let modelSettings = { baseUrl: 'https://api.deepseek.com', model: 'deepseek-v4-pro',
  allowCloud: false, keyConfigured: false };
let modelDraft = { ...modelSettings };
let syncBusy = false;
let syncError = '';
let transientSyncFailures = 0;
let syncStartedAt = 0;
let refreshRequested = false;
let modelTestBusy = false;
const draftJobs = new Map();
const autoTimers = new Map();
const userPreferences = (() => {
  try { return JSON.parse(localStorage.getItem('weiyan-preferences-v1') || '{}'); }
  catch { return {}; }
})();
state.paused = userPreferences.paused === true;
const savePreferences = () => localStorage.setItem('weiyan-preferences-v1',
  JSON.stringify({ complete: state.complete, paused: state.paused }));
badge = function (c) {
  const labels = { ready: '建议已就绪', generating: 'AI 生成中', review: '需核对',
    failed: '生成失败', stale: '建议已过期', sent: '已使用', idle: '等待新消息', no_reply: '无需回复', pending: '待生成' };
  return `<span class="badge ${c.status === 'ready' || c.status === 'sent' ? 'good' : c.status === 'failed' || c.status === 'review' ? 'warn' : 'neutral'}">● ${labels[c.status] || '待处理'}</span>`;
};

async function appCall(name, args = {}) {
  if (!window.huida?.call) throw new Error('请在桌面应用中使用此功能');
  const response = await window.huida.call(name, args);
  if (response?.error) throw handleAccessFailure(response);
  return response?.result;
}
function cloudReady() { return appReady && modelSettings.allowCloud === true && modelSettings.keyConfigured === true; }
function isTemporarySyncError(error) {
  return /Interrupted system call|\[Errno 4\]|读取暂时中断/i.test(String(error?.message || error || ''));
}
function readableSyncError(error) {
  const message = String(error?.message || error || '');
  if (isTemporarySyncError(error)) return '微信文件读取暂时中断，正在自动重试';
  if (/\/Users\/|\/private\/|\[Errno \d+\]/.test(message)) return '微信数据读取失败，请稍后重试';
  return message || '微信消息同步失败';
}
function currentCustomer() { return state.customers.find(item => item.id === state.selected); }
const closingMessages = new Set(['ok', '好', '好的', '收到', '知道了', '明白了', '了解了', '嗯', '嗯嗯',
  '行', '可以', '没问题', '谢谢', '谢谢你', '辛苦了', '我看看', '我再看看', '先看看',
  'ok我看看', '好的我看看', '我考虑一下', '好的谢谢', 'ok谢谢', '先这样']);
function isClosingMessage(text) {
  return closingMessages.has(String(text || '').toLowerCase().replace(/[\s\p{P}\p{S}]/gu, ''));
}
function conversationStatus(messages) {
  const latest = messages?.at(-1);
  if (!latest || latest.role !== 'customer') return 'idle';
  if (!isClosingMessage(latest.text)) return 'pending';
  const before = messages.at(-2);
  return before?.role === 'customer' && !isClosingMessage(before.text) ? 'pending' : 'no_reply';
}
async function cancelDraft(chatId) {
  clearTimeout(autoTimers.get(chatId)); autoTimers.delete(chatId);
  const requestId = draftJobs.get(chatId);
  draftJobs.delete(chatId);
  if (requestId) await appCall('generation.cancel', { requestId });
}
async function invalidateDrafts(reason) {
  for (const c of state.customers) {
    await cancelDraft(c.id);
    if (c.generation || c.status === 'generating') {
      c.generation = null; c.draft = ''; c.status = 'stale'; c.reason = reason;
    }
  }
  draftEdit = '';
}
function setDraft(customer, draft) {
  customer.generation = draft || null;
  customer.draft = draft && !draft.blocked ? draft.reply : '';
  customer.status = draft ? draft.blocked ? 'review' : draft.used ? 'sent' : 'ready' : conversationStatus(customer.chatMessages);
  customer.reason = draft?.blocked ? (draft.violations || []).join('；') : draft?.strategy || '';
  if (state.selected === customer.id) draftEdit = '';
  if (state.tab === 'assistant') render();
}
async function reloadServiceState(preserveModelDraft = false) {
  const next = await appCall('state');
  workspaceId = next.profileId;
  serviceSnapshot = next;
  modelSettings = next.settings || modelSettings;
  if (!preserveModelDraft) modelDraft = { ...modelSettings };
  state.keyConfigured = !!modelSettings.keyConfigured;
  state.model = modelSettings.model;
  state.docs = next.sources.map(source => ({ id: source.id, name: source.name,
    status: source.status === 'confirmed' ? 'learned' : 'pending',
    detail: source.status === 'confirmed' ? '已学习，可用于生成' : '正在学习', content: '' }));
  render();
}

function decorateModelControls() {
  const picker = document.getElementById('model') || document.getElementById('wizard-model');
  if (!picker) return;
  const presets = [
    ['deepseek-v4-pro', 'DeepSeek V4 Pro', 'https://api.deepseek.com'],
    ['qwen-plus', '通义千问 Qwen-Plus', 'https://dashscope.aliyuncs.com/compatible-mode/v1'],
    ['custom', '其他兼容模型', '']
  ];
  picker.replaceChildren(...presets.map(([value, label]) => new Option(label, value)));
  picker.value = presets.some(([value]) => value === modelDraft.model) ? modelDraft.model : 'custom';
  const pickerWrap = document.createElement('span'); pickerWrap.className = 'model-select-wrap';
  const vendorLogo = document.createElement('img'); vendorLogo.className = 'model-vendor-logo';
  vendorLogo.alt = ''; vendorLogo.setAttribute('aria-hidden', 'true');
  const vendor = picker.value === 'deepseek-v4-pro' ? 'deepseek' : picker.value === 'qwen-plus' ? 'qwen' : '';
  if (vendor) vendorLogo.src = `./model-icons/${vendor}.svg`;
  else vendorLogo.hidden = true;
  picker.parentNode.insertBefore(pickerWrap, picker);
  pickerWrap.append(vendorLogo, picker);
  picker.onchange = () => {
    const preset = presets.find(([value]) => value === picker.value);
    modelDraft.model = preset[0] === 'custom' ? '' : preset[0];
    if (preset[2]) modelDraft.baseUrl = preset[2];
    render();
  };
  const settingsCard = picker.closest('.settings .setting');
  const host = settingsCard || document.querySelector('.wizard-config');
  if (!host) return;
  const panel = document.createElement('div'); panel.className = 'weiyan-model-extra';
  const urlLabel = document.createElement('label'); urlLabel.textContent = '模型服务地址';
  const url = document.createElement('input'); url.id = 'model-base'; url.type = 'url';
  url.value = modelDraft.baseUrl || ''; url.placeholder = 'https://api.deepseek.com';
  url.oninput = () => { modelDraft.baseUrl = url.value; };
  urlLabel.appendChild(url);
  const nameLabel = document.createElement('label'); nameLabel.textContent = '实际模型名';
  const name = document.createElement('input'); name.id = 'model-name'; name.value = modelDraft.model || '';
  name.placeholder = '例如 deepseek-v4-pro';
  name.oninput = () => { modelDraft.model = name.value; };
  nameLabel.appendChild(name);
  const note = document.createElement('p'); note.className = 'hint';
  note.textContent = '保存模型和密钥后，会向所选模型发送已开启客户的必要文字消息及相关业务资料。发送前会遮蔽手机号和邮箱；模型服务可能按调用计费。';
  panel.append(urlLabel, nameLabel, note);
  if (settingsCard) {
    const test = document.createElement('button'); test.type = 'button'; test.className = 'outline';
    test.textContent = modelTestBusy ? '正在测试连接…' : '测试模型连接（仅发送测试文字）';
    test.disabled = modelTestBusy;
    test.onclick = () => action('model-test');
    const clear = document.createElement('button'); clear.type = 'button'; clear.className = 'outline';
    clear.textContent = '清除本机密钥'; clear.style.marginLeft = '8px';
    clear.onclick = () => action('model-clear-key');
    panel.append(test, clear);
    settingsCard.insertBefore(panel, settingsCard.querySelector('[data-action="save-config"]'));
    const hint = settingsCard.querySelector(':scope > .hint');
    if (hint) hint.textContent = '模型密钥使用本机系统凭据加密保存。';
  } else {
    host.appendChild(panel);
    const wizardInfo = document.querySelector('.wizard-info');
    if (wizardInfo) wizardInfo.textContent = 'ⓘ 可稍后配置。保存模型和密钥后，会为已开启的客户生成回复建议。';
    const wizardKey = document.getElementById('wizard-key');
    if (wizardKey) wizardKey.placeholder = modelSettings.keyConfigured ? '密钥已配置；留空保持原密钥' : '输入模型 API Key，本机加密保存';
  }
}
function decorateKnowledge() {
  const host = document.querySelector('.business .document') || (state.step === 2 ? document.querySelector('.wizard-body') : null);
  if (!host || !serviceSnapshot) return;
  const description = host.querySelector(':scope > p');
  if (description) description.textContent = '导入后自动读取并学习，生成 AI 草稿时会调用相关内容。';
  const learnedCount = serviceSnapshot.sources.filter(source => source.status === 'confirmed').length;
  if (learnedCount) {
    const summary = document.createElement('p'); summary.className = 'weiyan-learning-summary';
    summary.textContent = `已学习 ${learnedCount} 份业务资料 · 生成回复时自动引用相关内容`;
    const records = host.querySelector('h3');
    if (records) records.after(summary); else host.append(summary);
  }
  host.querySelectorAll('.file .badge').forEach(badge => {
    if (badge.textContent === '已读取') badge.textContent = '已学习';
  });
  if (state.step === 2) {
    const demo = document.querySelector('[data-action="demo-doc"]');
    if (demo) demo.textContent = '暂不导入资料，继续设置模型';
  }
  document.querySelectorAll('[data-remove]').forEach(button => {
    button.onclick = () => removeSource(button.dataset.remove);
  });
}
function decorateDraft() {
  const c = currentCustomer();
  if (!c?.enabled) return;
  const alert = document.querySelector('.detail-card .alert');
  const heading = alert?.querySelector('strong'); const explanation = alert?.querySelector('p');
  if (heading && explanation) {
    if (c.status === 'generating') { heading.textContent = 'AI 正在生成回复建议'; explanation.textContent = '仅使用当前客户的必要片段和已确认资料。'; }
    else if (c.status === 'review') { heading.textContent = '需人工核对'; explanation.textContent = c.reason || '模型输出未通过校验。'; }
    else if (c.status === 'failed') { heading.textContent = '生成失败'; explanation.textContent = c.reason || '请检查模型连接。'; }
    else if (c.status === 'stale') { heading.textContent = '建议已过期'; explanation.textContent = c.reason || '上下文已更新，请重新生成。'; }
    else if (c.status === 'idle') { heading.textContent = '等待客户新消息'; explanation.textContent = '当前没有需要回复的客户文字消息。'; }
    else if (c.generation && c.status === 'ready') {
      heading.textContent = 'AI 建议已生成 · 等待你核对';
      explanation.textContent = [c.generation.replyGoal || c.generation.strategy,
        c.generation.missing?.length ? '待核对：' + c.generation.missing.join('；') : '',
        c.generation.model ? `${c.generation.model} · ${(c.generation.elapsedMs / 1000).toFixed(1)} 秒` : ''].filter(Boolean).join('｜');
    } else if (!cloudReady()) { heading.textContent = '等待模型配置'; explanation.textContent = '请到“设置”保存模型服务、API Key，并开启传输授权。'; }
  }
  const generate = document.querySelector('.detail-card [data-action="generate"]');
  if (generate) generate.disabled = c.status === 'generating';
  const copy = document.querySelector('.detail-card [data-action="copy"]');
  if (copy) copy.disabled = !c.generation || c.generation.blocked || ['stale', 'generating'].includes(c.status);
  const mark = document.querySelector('.detail-card [data-action="mark"]');
  if (mark) { mark.textContent = '已使用这条建议'; mark.disabled = !c.generation || c.generation.blocked || c.status === 'sent'; }
  const label = document.querySelector('.detail-card .reply-head span');
  if (label) label.textContent = '✦ ' + (c.status === 'generating' ? '正在调用 AI…' : 'AI 建议回复');
}
function decorateProductCopy() {
  const set = (selector, value) => { const element = document.querySelector(selector); if (element) element.textContent = value; };
  set('.notice', cloudReady()
    ? 'ⓘ 已开启真实模型建议。仅为启用客户发送必要片段；生成结果须经你核对后复制，微言不会向微信发送消息。'
    : 'ⓘ 真实模型建议尚未开启。请在“设置”中设置服务、密钥并允许必要片段传输。');
  set('.list-foot span', state.paused ? '自动建议已暂停；微信消息仍持续同步' : '仅同步已选择客户；新客户文字消息可触发建议');
  const testButton = document.querySelector('.list-foot [data-action="test"]');
  if (testButton) testButton.hidden = true;
  set('[data-filter="sent"]', '全部客户');
  if (syncError) {
    set('.chip', '本机微信 · 同步异常');
    set('.list-head .muted', '同步异常：' + syncError);
  } else if (syncBusy && Date.now() - syncStartedAt > 20000) {
    set('.chip', '本机微信 · 同步较慢');
    set('.list-head .muted', '正在同步已开启客户；消息读取较慢，请稍候');
  }
}
const aiStyle = document.createElement('style');
aiStyle.textContent = '.weiyan-model-extra{display:grid;gap:11px;margin:16px 0}.weiyan-model-extra label{display:grid;gap:6px;font-size:13px;font-weight:600;margin:0}.weiyan-model-extra input[type=url],.weiyan-model-extra input:not([type]){width:100%;padding:10px;border:1px solid #d8e5dd;border-radius:8px}.weiyan-model-extra .weiyan-consent{display:flex;align-items:flex-start;gap:8px;line-height:1.5;font-weight:500}.weiyan-model-extra .weiyan-consent input{margin:3px 0 0;width:18px;height:18px;flex:0 0 18px}.weiyan-knowledge{margin-top:18px;padding:14px;border:1px solid #d8e5dd;border-radius:10px;background:#f8fbf9}.weiyan-knowledge h3{margin:0 0 7px}.weiyan-knowledge-row{display:flex;gap:8px;align-items:center;flex-wrap:wrap;padding:10px 0;border-top:1px solid #e4eee8}.weiyan-knowledge-row>strong,.weiyan-knowledge-row>span{flex:1;min-width:180px;overflow-wrap:anywhere}.weiyan-knowledge-row details{width:100%}.weiyan-knowledge-row pre{max-height:240px;overflow:auto;white-space:pre-wrap;background:#fff;padding:10px;border-radius:8px;font-size:12px}.weiyan-knowledge-row button{padding:7px 10px;font-size:12px}';
document.head.appendChild(aiStyle);
render = function () { aiPreviousRender(); decorateModelControls(); decorateKnowledge(); decorateDraft(); decorateProductCopy(); };

async function confirmSource(id) {
  try { await appCall('source.confirm', { id }); await invalidateDrafts('业务资料已变化，请重新生成'); await reloadServiceState(true); notify('资料已确认，可用于检索'); }
  catch (error) { notify(error.message); }
}
async function confirmRule(id) {
  try { await appCall('rule.confirm', { id }); await invalidateDrafts('业务规则已变化，请重新生成'); await reloadServiceState(true); notify('规则已确认生效'); }
  catch (error) { notify(error.message); }
}
async function removeSource(id) {
  if (!confirm('删除这份业务资料及其规则？相关旧建议也会失效。')) return;
  try { await appCall('source.delete', { id }); await invalidateDrafts('业务资料已删除，请重新生成'); await reloadServiceState(true); notify('资料已删除'); }
  catch (error) { notify(error.message); }
}
async function fileBase64(file) {
  const bytes = new Uint8Array(await file.arrayBuffer());
  let binary = '';
  for (let at = 0; at < bytes.length; at += 32768)
    binary += String.fromCharCode(...bytes.subarray(at, at + 32768));
  return btoa(binary);
}
importFiles = async function (files) {
  if (!files?.length) return;
  if (!workspaceId) return notify('业务资料服务尚未就绪，请稍候重试');
  for (const file of files) {
    try {
      if (file.size > 10_000_000) throw new Error('单份资料不能超过 10 MB');
      await appCall('source.import', { profileId: workspaceId, name: file.name,
        base64: await fileBase64(file) });
      await invalidateDrafts('业务资料已变化，请重新生成');
      notify('已学习 ' + file.name + '，后续回复会自动参考');
    } catch (error) { notify(file.name + '：' + error.message); }
  }
  await reloadServiceState(true);
};

async function saveModelSettings(clearKey = false) {
  const baseUrl = document.getElementById('model-base')?.value.trim() || modelDraft.baseUrl;
  const model = document.getElementById('model-name')?.value.trim() || modelDraft.model;
  const apiKey = (document.getElementById('api-key') || document.getElementById('wizard-key'))?.value.trim() || '';
  const allowCloud = !clearKey && Boolean(apiKey || modelSettings.keyConfigured);
  const saved = await appCall('settings.save', { baseUrl, model, apiKey,
    clearKey, allowCloud: clearKey ? false : allowCloud, confirmTransfer: allowCloud });
  await invalidateDrafts('模型配置已变化，请重新生成');
  modelSettings = saved; modelDraft = { ...saved }; keyInput = '';
  state.keyConfigured = saved.keyConfigured; state.model = saved.model;
  render();
  return saved;
}
async function restoreLatest(chatId) {
  const c = state.customers.find(item => item.id === chatId);
  if (!c?.enabled || !window.huida?.draftLatest) return;
  const response = await window.huida.draftLatest(chatId);
  if (draftJobs.has(chatId)) return;
  if (response?.result) {
    if (c.generation?.id !== response.result.id) setDraft(c, response.result);
  } else if (c.generation) {
    c.generation = null; c.draft = ''; c.status = 'stale'; c.reason = '上下文或资料已变化，请重新生成';
    if (state.selected === chatId) { draftEdit = ''; render(); }
  }
}
loadHistory = async function (chatId, before = null, append = false) {
  await aiPreviousLoadHistory(chatId, before, append);
  if (!before && !append) await restoreLatest(chatId);
};
applyScan = function (scan) {
  aiPreviousApplyScan(scan);
  for (const c of state.customers.filter(item => item.enabled)) c.status = conversationStatus(c.chatMessages);
  if (scan?.state === 'readable' && userPreferences.complete === true) {
    state.complete = true; render();
  }
};
setSelection = async function (chatId, enabled) {
  if (!enabled) await cancelDraft(chatId);
  await aiPreviousSetSelection(chatId, enabled);
  const c = state.customers.find(item => item.id === chatId);
  if (!enabled && c) c.generation = null;
  if (enabled && c) {
    if (!c.generation) c.status = conversationStatus(c.chatMessages);
    if (c.status === 'pending' && cloudReady() && !state.paused) scheduleAuto(chatId);
    render();
  }
};
async function generateFor(chatId, automatic = false) {
  const c = state.customers.find(item => item.id === chatId);
  if (!c?.enabled) return;
  if (!cloudReady()) {
    if (!automatic) { state.tab = 'settings'; render(); notify('请先保存模型和 API Key'); }
    return;
  }
  if (draftJobs.has(chatId)) {
    await cancelDraft(chatId);
  }
  const requestId = crypto.randomUUID(); draftJobs.set(chatId, requestId);
  c.status = 'generating'; c.reason = ''; c.draft = ''; c.generation = null;
  if (state.selected === chatId) { draftEdit = ''; render(); }
  try {
    const response = await window.huida.draftGenerate(chatId, requestId, !automatic);
    if (response?.error) throw handleAccessFailure(response);
    if (draftJobs.get(chatId) !== requestId) return;
    setDraft(c, response.result);
    if (!automatic) notify(response.result.blocked ? '模型输出包含需核对内容，已阻止复制' : '真实 AI 建议已生成，请核对后复制');
  } catch (error) {
    if (draftJobs.get(chatId) !== requestId) return;
    c.status = 'failed'; c.reason = error.message || '模型生成失败';
    if (state.selected === chatId) render();
    if (!automatic) notify(c.reason);
  } finally { if (draftJobs.get(chatId) === requestId) draftJobs.delete(chatId); }
}
function scheduleAuto(chatId) {
  clearTimeout(autoTimers.get(chatId));
  autoTimers.set(chatId, setTimeout(() => {
    autoTimers.delete(chatId);
    if (!state.paused && cloudReady()) generateFor(chatId, true).catch(error => { syncError = error.message; });
  }, 2200));
}
async function syncSelected(quiet = false) {
  if (!appReady || !state.complete) return;
  if (syncBusy) {
    if (!quiet) { refreshRequested = true; notify('正在读取微信消息，完成后会立即再刷新一次'); }
    return;
  }
  if (localDatabaseScan?.state !== 'readable') {
    if (!quiet) notify(localDatabaseScan?.state !== 'readable' ? '本机微信尚未连接，请先检查连接' : '自动同步已暂停');
    return;
  }
  const hadError = !!syncError;
  syncBusy = true; syncStartedAt = Date.now();
  let added = 0; syncError = '';
  let temporaryError = '';
  try {
    const enabled = state.customers.filter(item => item.enabled)
      .sort((a, b) => (a.id === state.selected ? -1 : b.id === state.selected ? 1 : 0) ||
        (b.lastAt || 0) - (a.lastAt || 0));
    let cursor = 0;
    async function worker() {
      while (cursor < enabled.length && appReady && localDatabaseScan?.state === 'readable') {
      const c = enabled[cursor++];
      try {
      const response = await window.huida.wechatImport(c.id);
      if (response?.error) throw handleAccessFailure(response);
      const result = response.result;
      added += result.added + (result.updated || 0);
      const previous = c.chatMessages?.at(-1);
      const latest = result.messages.at(-1);
      const latestChanged = !!latest && (!previous || previous.timestamp !== latest.timestamp ||
        previous.role !== latest.role || previous.text !== latest.text);
      c.messages = recentCustomerText(result.messages);
      c.chatMessages = result.messages;
      c.lastAt = result.messages.at(-1)?.timestamp || c.lastAt;
      if (c.lastAt) c.last = new Date(c.lastAt * 1000).toLocaleString('zh-CN', {
        month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
      if (result.added > 0 || result.updated > 0 || latestChanged) {
        await cancelDraft(c.id);
        c.generation = null; c.draft = ''; c.status = conversationStatus(result.messages); c.reason = '';
        if (c.id === state.selected) draftEdit = '';
        if (c.status === 'pending' && cloudReady() && !state.paused) scheduleAuto(c.id);
      } else if (c.status === 'pending' && !c.generation && !draftJobs.has(c.id) && !autoTimers.has(c.id)) {
        // A second window may have imported the message first, or it arrived while this window was closed.
        await restoreLatest(c.id);
        if (c.status === 'pending' && !c.generation && cloudReady() && !state.paused) scheduleAuto(c.id);
      }
      if (c.id === state.selected && state.tab === 'assistant' && (result.added > 0 || result.updated > 0 || latestChanged)) await loadHistory(c.id);
      } catch (error) {
        if (isTemporarySyncError(error)) temporaryError = readableSyncError(error);
        else syncError = readableSyncError(error);
      }
      }
    }
    await worker();
    if (temporaryError && !syncError) {
      transientSyncFailures += 1;
      if (transientSyncFailures >= 2 || !quiet) syncError = temporaryError;
    } else transientSyncFailures = 0;
    if (state.tab === 'assistant' && (added > 0 || syncError || hadError)) render();
    if (!quiet) notify(syncError || `已同步 ${added} 条新文字消息`);
  } finally {
    const wasSlow = Date.now() - syncStartedAt > 20000;
    syncBusy = false; syncStartedAt = 0;
    if (state.tab === 'assistant' && wasSlow) render();
    if (refreshRequested) { refreshRequested = false; syncSelected(false).catch(error => { syncError = error.message; render(); }); }
  }
}
action = async function (name) {
  if (name === 'generate') return generateFor(state.selected);
  if (name === 'refresh') return syncSelected(false);
  if (name === 'pause') {
    state.paused = !state.paused; userPreferences.paused = state.paused; savePreferences();
    if (state.paused) await invalidateDrafts('已暂停生成，可手动重新生成');
    else for (const c of state.customers.filter(c => c.enabled && c.status === 'stale')) scheduleAuto(c.id);
    render(); return;
  }
  if (name === 'test' || name === 'receive') return notify('真实客户会话不使用模拟消息');
  if (name === 'demo-doc') { state.step = 3; render(); return; }
  if (name === 'save-config') {
    try { await saveModelSettings(); notify('模型设置已加密保存在本机'); }
    catch (error) { notify(error.message); }
    return;
  }
  if (name === 'model-clear-key') {
    try { await saveModelSettings(true); notify('模型密钥已清除，云端生成已关闭'); }
    catch (error) { notify(error.message); }
    return;
  }
  if (name === 'model-test') {
    if (modelTestBusy) return;
    modelTestBusy = true;
    try { await saveModelSettings(); const result = await appCall('settings.test'); notify(result.connected ? `${result.model} 连接成功，已返回真实 AI 测试回复` : '模型未返回可用结果'); }
    catch (error) { notify(error.message); }
    finally { modelTestBusy = false; render(); }
    return;
  }
  if (name === 'next' && state.step === 2) { state.step = 3; render(); return; }
  if (name === 'next' && state.step === 3) {
    try { await saveModelSettings(); state.complete = true; userPreferences.complete = true; savePreferences(); render();
      notify(cloudReady() ? '已启用真实 AI 建议；收到新客户消息时将自动生成草稿' : '设置已保存；模型传输尚未开启'); }
    catch (error) { notify(error.message); }
    return;
  }
  if (name === 'copy') {
    const c = currentCustomer(); const value = document.getElementById('draft')?.value || '';
    if (!c?.generation?.id || !value.trim()) return notify('请先生成可用的真实 AI 建议');
    try {
      const checked = await appCall('generation.verify', { profileId: workspaceId,
        generationId: c.generation.id, reply: value });
      if (checked.blocked) return notify('复制已阻止：' + checked.violations.join('；'));
      const copied = await window.huida.clipboardCopy(value);
      if (copied?.error) throw new Error(copied.error);
      await appCall('feedback.save', { generationId: c.generation.id, type: 'copied', finalReply: value });
      notify('已复制到粘贴板，可直接到微信中粘贴发给客户');
    } catch (error) { notify(error.message); }
    return;
  }
  if (name === 'mark') {
    const c = currentCustomer(); const value = document.getElementById('draft')?.value || '';
    if (!c?.generation?.id || !value.trim()) return notify('请先生成并核对建议');
    try {
      const checked = await appCall('generation.verify', { profileId: workspaceId, generationId: c.generation.id, reply: value });
      if (checked.blocked) return notify('请先核对：' + checked.violations.join('；'));
      await appCall('feedback.save', { generationId: c.generation.id, type: 'adopted', finalReply: value });
      c.status = 'sent'; render(); notify('已记录你的使用反馈');
    } catch (error) { notify(error.message); }
    return;
  }
  if (name === 'reset') {
    state.complete = false; userPreferences.complete = false; savePreferences();
  }
  return aiPreviousAction(name);
};

render();
// Startup is orchestrated by startup-bridge after all UI bridges are loaded.
setInterval(() => {
  if (syncBusy && Date.now() - syncStartedAt > 20000 && state.tab === 'assistant') render();
  syncSelected(true).catch(error => { syncError = error.message; if (state.tab === 'assistant') render(); });
}, 2000);
