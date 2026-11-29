/* Presentation only: share the same conversation, generation and editing state. */
const layoutPreviousRender = render;
let desktopWindowState = { compact: false, pinned: false };
let windowChangeBusy = false;
const replyEdits = new Map();
const historyPositions = new Map();
let renderedClientListKey = null;
const splitterWidths = (() => {
  try { return JSON.parse(localStorage.getItem('weiyan-splitter-widths-v1') || '{}'); }
  catch { return {}; }
})();
let activeSplitter = null;
const layoutStyles = document.createElement('link');
layoutStyles.rel = 'stylesheet'; layoutStyles.href = './desktop-layout.css';
document.head.appendChild(layoutStyles);

async function windowCommand(command) {
  if (windowChangeBusy) return;
  windowChangeBusy = true;
  try {
    if (!window.huida?.windowControl) throw new Error('请在新版桌面应用中使用小窗');
    const result = await window.huida.windowControl(command);
    if (result?.error) throw new Error(result.error);
    if (result?.result) {
      if (result.result.compact !== desktopWindowState.compact) showSources = false;
      desktopWindowState = result.result;
      if (desktopWindowState.compact) state.tab = 'assistant';
      render();
    }
  } catch (error) { notify(error.message); }
  finally { windowChangeBusy = false; }
}

function resizeWorkspace(event) {
  if (!activeSplitter) return;
  const { type, left, total, minimumLeft, minimumRight } = activeSplitter;
  const width = Math.round(Math.max(minimumLeft, Math.min(total - minimumRight, event.clientX - left)));
  document.documentElement.style.setProperty(`--${type}-left`, `${width}px`);
  activeSplitter.width = width;
  const handle = document.querySelector(`.workspace-splitter[data-splitter="${type}"]`);
  if (handle) handle.setAttribute('aria-valuenow', String(width));
}
function finishWorkspaceResize() {
  if (!activeSplitter) return;
  splitterWidths[activeSplitter.type] = activeSplitter.width;
  localStorage.setItem('weiyan-splitter-widths-v1', JSON.stringify(splitterWidths));
  activeSplitter = null;
  document.body.classList.remove('is-resizing-workspace');
  window.removeEventListener('pointermove', resizeWorkspace);
  window.removeEventListener('pointerup', finishWorkspaceResize);
  window.removeEventListener('pointercancel', finishWorkspaceResize);
}
function addWorkspaceSplitter() {
  const main = document.querySelector('main.two, main.business');
  if (!main || main.children.length < 2) return;
  const type = main.classList.contains('two') ? 'assistant' : 'business';
  if (Number.isFinite(splitterWidths[type]))
    document.documentElement.style.setProperty(`--${type}-left`, `${splitterWidths[type]}px`);
  const handle = document.createElement('div');
  handle.className = 'workspace-splitter'; handle.dataset.splitter = type;
  handle.setAttribute('role', 'separator'); handle.setAttribute('aria-orientation', 'vertical');
  handle.setAttribute('aria-label', '调整左右区域宽度'); handle.tabIndex = 0;
  handle.setAttribute('aria-valuemin', type === 'assistant' ? '155' : '300');
  handle.setAttribute('aria-valuenow', String(splitterWidths[type] || Math.round(main.getBoundingClientRect().width * (type === 'assistant' ? .25 : .55))));
  const grip = document.createElement('span'); grip.className = 'splitter-grip'; grip.setAttribute('aria-hidden', 'true');
  grip.textContent = '⋮'; handle.append(grip);
  handle.onpointerdown = event => {
    if (event.button !== 0) return;
    event.preventDefault();
    const bounds = main.getBoundingClientRect();
    activeSplitter = { type, left: bounds.left, total: bounds.width,
      minimumLeft: type === 'assistant' ? (desktopWindowState.compact ? 155 : 235) : 300,
      minimumRight: type === 'assistant' ? (desktopWindowState.compact ? 230 : 280) : 340,
      width: Number(handle.getAttribute('aria-valuenow')) };
    document.body.classList.add('is-resizing-workspace');
    window.addEventListener('pointermove', resizeWorkspace);
    window.addEventListener('pointerup', finishWorkspaceResize);
    window.addEventListener('pointercancel', finishWorkspaceResize);
  };
  handle.onkeydown = event => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    event.preventDefault();
    const bounds = main.getBoundingClientRect();
    const minimumLeft = type === 'assistant' ? (desktopWindowState.compact ? 155 : 235) : 300;
    const minimumRight = type === 'assistant' ? (desktopWindowState.compact ? 230 : 280) : 340;
    const current = main.firstElementChild.getBoundingClientRect().width;
    const width = Math.round(Math.max(minimumLeft, Math.min(bounds.width - minimumRight,
      current + (event.key === 'ArrowRight' ? 20 : -20))));
    splitterWidths[type] = width;
    document.documentElement.style.setProperty(`--${type}-left`, `${width}px`);
    localStorage.setItem('weiyan-splitter-widths-v1', JSON.stringify(splitterWidths));
    handle.setAttribute('aria-valuenow', String(width));
  };
  handle.ondblclick = () => {
    delete splitterWidths[type];
    document.documentElement.style.removeProperty(`--${type}-left`);
    localStorage.setItem('weiyan-splitter-widths-v1', JSON.stringify(splitterWidths));
  };
  main.insertBefore(handle, main.children[1]);
}

function arrangeDesktopLayout() {
  document.body.classList.toggle('weiyan-compact', desktopWindowState.compact);
  addWorkspaceSplitter();
  const detail = document.querySelector('.detail-card');
  const reply = detail?.querySelector('.reply');
  if (reply) {
    const dock = document.createElement('section'); dock.className = 'reply-dock';
    dock.setAttribute('aria-label', 'AI 建议回复，固定区域');
    for (const selector of ['.alert', '.reply', '.sources']) {
      const element = detail.querySelector(selector); if (element) dock.append(element);
    }
    detail.append(dock);
    const c = currentCustomer(); const editor = document.getElementById('draft');
    const key = c?.generation?.id;
    if (editor && key) {
      if (replyEdits.has(key)) editor.value = replyEdits.get(key);
      editor.addEventListener('input', () => {
        replyEdits.set(key, editor.value);
        if (replyEdits.size > 50) replyEdits.delete(replyEdits.keys().next().value);
      });
    }
    if (desktopWindowState.compact) {
      const mark = dock.querySelector('[data-action=mark]'); if (mark) mark.textContent = '✓ 已使用';
      const copy = dock.querySelector('[data-action=copy]'); if (copy) copy.textContent = '复制回复';
    }
  }
  const header = document.querySelector('.top-info');
  if (header) {
    const controls = document.createElement('div'); controls.className = 'window-mode-controls';
    const mode = document.createElement('button'); mode.type = 'button'; mode.dataset.window = 'mode';
    mode.textContent = desktopWindowState.compact ? '展开工作台' : '小窗模式';
    mode.title = desktopWindowState.compact ? '恢复完整窗口，保留当前客户与草稿' : '只显示客户列表与建议回复';
    mode.disabled = !state.complete;
    mode.onclick = () => windowCommand(desktopWindowState.compact ? 'full' : 'compact');
    controls.append(mode);
    if (desktopWindowState.compact) {
      const pin = document.createElement('button'); pin.type = 'button'; pin.dataset.window = 'pin';
      pin.textContent = desktopWindowState.pinned ? '已置顶' : '置顶'; pin.setAttribute('aria-pressed', String(desktopWindowState.pinned));
      pin.onclick = () => windowCommand('pin'); controls.append(pin);
    }
    header.insertBefore(controls, header.querySelector('.window-controls'));
    if (window.huida?.platform === 'darwin') {
      header.querySelector('.chip')?.remove();
      header.querySelector('.window-controls')?.remove();
    }
  }
  document.querySelectorAll('[data-window]').forEach(button => {
    if (['minimize', 'maximize', 'close'].includes(button.dataset.window))
      button.onclick = () => windowCommand(button.dataset.window);
  });
}

render = function () {
  const clientList = document.querySelector('.client-list');
  const clientListTop = clientList?.scrollTop || 0;
  const previousClientListKey = renderedClientListKey;
  const business = document.querySelector('main.business');
  const businessKey = business ? JSON.stringify([
    business.querySelector('[data-biz-filter].active')?.dataset.bizFilter,
    business.querySelector('#biz-search')?.value,
    business.querySelector('#group-filter')?.value
  ]) : null;
  const businessTop = business?.scrollTop || 0;
  const businessCardsTop = business ? [...business.querySelectorAll(':scope > .card')].map(card => card.scrollTop) : [];
  const history = document.querySelector('.detail-card>.messages');
  const previous = history && !document.body.classList.contains('weiyan-compact') ? { chat: history.dataset.chat, first: history.dataset.first,
    top: history.scrollTop, height: history.scrollHeight,
    bottom: history.scrollHeight - history.clientHeight - history.scrollTop < 35 } : null;
  if (previous?.chat) historyPositions.set(previous.chat, previous);
  layoutPreviousRender(); arrangeDesktopLayout();
  const nextBusiness = document.querySelector('main.business');
  const nextBusinessKey = nextBusiness ? JSON.stringify([
    nextBusiness.querySelector('[data-biz-filter].active')?.dataset.bizFilter,
    nextBusiness.querySelector('#biz-search')?.value,
    nextBusiness.querySelector('#group-filter')?.value
  ]) : null;
  if (business && nextBusiness && businessKey === nextBusinessKey) {
    nextBusiness.scrollTop = businessTop;
    [...nextBusiness.querySelectorAll(':scope > .card')].forEach((card, index) => {
      card.scrollTop = businessCardsTop[index] || 0;
    });
  }
  const nextClientList = document.querySelector('.client-list');
  const clientListKey = nextClientList ? JSON.stringify([filter, query]) : null;
  if (nextClientList && clientList && clientListKey === previousClientListKey)
    nextClientList.scrollTop = clientListTop;
  renderedClientListKey = clientListKey;
  const next = document.querySelector('.detail-card>.messages'); const c = currentCustomer();
  if (next && c) {
    const first = c.chatMessages?.[0]?.id || '';
    next.dataset.chat = c.id; next.dataset.first = first;
    const position = historyPositions.get(c.id);
    if (!desktopWindowState.compact) next.scrollTop = !position || position.bottom ? next.scrollHeight
      : position.top + (first && position.first && first !== position.first ? next.scrollHeight - position.height : 0);
  }
};
window.huida?.onWindowState?.(value => {
  desktopWindowState = value;
  if (value.compact) state.tab = 'assistant';
  render();
});
render();
if (window.huida?.windowControl) windowCommand('state');
