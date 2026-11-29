const { app, BrowserWindow, ipcMain, safeStorage, dialog, clipboard, screen } = require('electron');
const { join, basename, dirname } = require('node:path');
const { pathToFileURL } = require('node:url');
const { spawn, execFileSync } = require('node:child_process');
const { existsSync, readdirSync, statSync } = require('node:fs');
const { homedir } = require('node:os');
const { randomUUID } = require('node:crypto');
const { createAccessPolicy, permissionError } = require('./access-policy.cjs');
let service, win, accessPolicy;
const readerProcesses = new Set();
let readerWorker = null;
let readerQueue = Promise.resolve();
let nativeScan = null;
let profileId = null;
let configuredKeyFile = null;
let setupCandidates = new Map();
let setupProcess = null;
// Isolated profile for development, tests and screenshots.
if (process.env.WEIYAN_USER_DATA) app.setPath('userData', process.env.WEIYAN_USER_DATA);
const hasInstanceLock = app.requestSingleInstanceLock();
if (!hasInstanceLock) app.quit();
app.on('second-instance', () => {
  if (!win) return;
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
});
const nativeDirectory = app.isPackaged && existsSync(join(process.resourcesPath, 'native'))
  ? join(process.resourcesPath, 'native') : join(__dirname, '../server/native');
if (app.isPackaged) {
  for (const flag of ['remote-debugging-port', 'remote-debugging-pipe', 'inspect', 'inspect-brk']) app.commandLine.removeSwitch(flag);
}
function discoverAccounts(folder) {
  const roots = [];
  const add = root => {
    const session = join(root, 'session/session.db');
    if (existsSync(session)) roots.push({ id: basename(dirname(root)), folder: root,
      lastChanged: statSync(session).mtimeMs });
  };
  if (basename(folder) === 'db_storage') add(folder);
  else {
    add(join(folder, 'db_storage'));
    for (const entry of readdirSync(folder, { withFileTypes: true }))
      if (entry.isDirectory() && !entry.isSymbolicLink()) add(join(folder, entry.name, 'db_storage'));
  }
  return roots.sort((a, b) => b.lastChanged - a.lastChanged);
}
function savedConnection() {
  return service?.store.list('wechat_connection', profileId)[0] || null;
}
function keyCandidates() {
  const legacy = join(homedir(), 'Library/Application Support/Weiyan/mac-key-bootstrap-4.1.13/keys.json');
  return [...new Set([configuredKeyFile, savedConnection()?.keyFile, legacy]
    .filter(path => path && existsSync(path)))];
}
function macReaderConfig() {
  const python = '/usr/bin/python3';
  const keyFile = configuredKeyFile;
  const library = (!app.isPackaged && process.env.WEIYAN_SQLCIPHER_LIBRARY) || join(nativeDirectory, 'libsqlite3.dylib');
  const script = join(nativeDirectory, 'mac_reader.py');
  const vendor = join(nativeDirectory, 'vendor');
  if (![python, keyFile, library, script].every(existsSync))
    throw new Error('本机微信读取组件或授权尚未就绪');
  return { python, keyFile, library, script, vendor };
}
function startReader({ python, library, script, vendor }) {
  if (readerWorker && !readerWorker.child.killed) return readerWorker;
  const child = spawn(python, [script], { shell: false, stdio: ['pipe', 'pipe', 'pipe'],
    env: { ...process.env, SQLCIPHER_LIBRARY: library, PYTHONPATH: vendor } });
  const worker = { child, buffer: '', current: null, stderrBytes: 0 };
  readerWorker = worker;
  readerProcesses.add(child);
  const finish = (error, result, kill = false) => {
    const current = worker.current;
    if (!current) return;
    worker.current = null;
    clearTimeout(current.timer);
    if (error) current.reject(error); else current.resolve(result);
    if (kill) child.kill();
  };
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', chunk => {
    worker.buffer += chunk;
    if (worker.buffer.length > 8_000_000) return finish(new Error('微信读取响应超过安全上限'), null, true);
    let end;
    while ((end = worker.buffer.indexOf('\n')) >= 0) {
      const line = worker.buffer.slice(0, end);
      worker.buffer = worker.buffer.slice(end + 1);
      if (!worker.current) continue;
      let event;
      try { event = JSON.parse(line); }
      catch { return finish(new Error('微信读取响应格式无效'), null, true); }
      if (event.requestId !== worker.current.id) continue;
      if (event.type === 'error') finish(Object.assign(new Error(event.reason || '微信数据库读取失败'), { code: event.code }));
      else if (event.type === 'batch') {
        try { worker.current.onEvent?.(event); }
        catch (error) { return finish(error, null, true); }
      } else if (event.type === 'result' && worker.current.action === 'diagnose') finish(null, event);
      else if (event.type === 'done' && worker.current.action === 'history') finish(null, event);
    }
  });
  child.stderr.on('data', chunk => { worker.stderrBytes += chunk.length; });
  child.once('error', error => finish(new Error('微信读取组件无法启动：' + error.message)));
  child.once('close', () => {
    readerProcesses.delete(child);
    if (readerWorker === worker) readerWorker = null;
    finish(new Error(worker.stderrBytes ? '微信数据库读取失败，请检查诊断状态' : '微信读取未完成'));
  });
  return worker;
}
function runMacReader(request, onEvent) {
  const config = macReaderConfig();
  const run = () => new Promise((resolve, reject) => {
    accessPolicy.assertReadable();
    const worker = startReader(config);
    const timer = setTimeout(() => {
      const current = worker.current;
      if (current) { worker.current = null; current.reject(Object.assign(new Error('微信读取超时，请重新连接'), { code: 'WECHAT_READ_TIMEOUT' })); worker.child.kill(); }
    }, 180000);
    const id = randomUUID();
    worker.current = { id, action: request.action, onEvent, resolve, reject, timer };
    worker.child.stdin.write(JSON.stringify({ ...request, requestId: id, keyFile: config.keyFile }) + '\n', error => {
      if (error && worker.current) {
        worker.current = null; clearTimeout(timer); reject(new Error('微信读取组件连接失败')); worker.child.kill();
      }
    });
  });
  const next = readerQueue.then(run, run).catch(error => { throw accessPolicy.pause(error); });
  readerQueue = next.catch(() => {});
  return next;
}
function trusted(event) {
  if (!win || event.sender !== win.webContents || event.senderFrame !== win.webContents.mainFrame
    || event.senderFrame.url !== pathToFileURL(join(__dirname, '../dist/index.html')).href) throw new Error('无权访问');
}
if (hasInstanceLock) app.whenReady().then(async () => {
  const { Store } = await import('../server/store.mjs');
  const { Service } = await import('../server/service.mjs');
  const { messageOrder } = await import('../server/message-order.mjs');
  if (!safeStorage.isEncryptionAvailable()) throw new Error('系统凭据保护不可用，程序不会保存明文密钥。');
  const codec = {
    encode: data => safeStorage.encryptString(JSON.stringify(data)).toString('base64'),
    decode: data => JSON.parse(safeStorage.decryptString(Buffer.from(data, 'base64')))
  };
  const store = new Store(join(app.getPath('userData'), 'workspace.sqlite'), codec);
  service = new Service(store);
  profileId = service.store.list('profile')[0]?.id || service.store.put('profile', { name: '我的业务' }).id;
  accessPolicy = createAccessPolicy(() => {
    store.put('wechat_access', { id: 'wechat-access', denied: true });
    if (readerWorker) readerWorker.child.kill();
  });
  function protectedHandle(channel, handler) {
    ipcMain.handle(channel, async (event, ...args) => {
      trusted(event);
      try { return await handler(event, ...args); }
      catch (error) { return failure(error); }
    });
  }
  function failure(error) {
    const publicError = accessPolicy.pause(error);
    return { error: publicError.message || '操作失败', code: publicError.code };
  }
  let connecting = null;
  function connectFolder(folder) {
    accessPolicy.assertReadable();
    if (connecting) return connecting;
    connecting = scanFolder(folder).catch(error => { throw accessPolicy.pause(error); }).finally(() => { connecting = null; });
    return connecting;
  }
  async function scanFolder(folder) {
    const { scanWeChatDatabaseFolder } = await import('../server/wechat-database.mjs');
    const scanned = scanWeChatDatabaseFolder(folder);
    nativeScan = null;
    if (process.platform !== 'darwin' || scanned.state !== 'detected') return scanned;
    const accounts = discoverAccounts(folder);
    setupCandidates = new Map(accounts.map(a => [a.id, a.folder]));
    if (!accounts.length) return scanned;
    let reader = null;
    for (const keyFile of keyCandidates()) {
      try {
        configuredKeyFile = keyFile;
        reader = await runMacReader({ action: 'diagnose', folder });
        break;
      } catch (error) { configuredKeyFile = null; if (permissionError(error)) throw error; }
    }
    if (!reader) return { ...scanned, state: 'needs_authorization',
      accounts: accounts.map(({ id, lastChanged }) => ({ id, lastChanged })),
      reason: '已发现加密数据库。请选择账号，在应用内完成一次本机读取授权。' };
    service.store.put('wechat_connection', { id: `wechat-connection-${profileId}`, profileId,
      folder, keyFile: configuredKeyFile, accountId: reader.accountId, accessVersion: app.getVersion(), accessAppId: 'local' });
    nativeScan = { folder, accountId: reader.accountId, sessions: new Map(reader.sessions.map(s => [s.id, s])) };
    const { nativeConversationId, NATIVE_READER_VERSION } = await import('../server/wechat-native.mjs');
    const stored = service.store.list('wechat_conversation', profileId)
      .filter(c => c.source === 'mac_wechat_4_1_13' && c.accountId && c.tracked);
    const restored = {};
    for (const c of stored) {
      if (!nativeScan.sessions.has(c.externalId) || c.id !== nativeConversationId(profileId, reader.accountId, c.externalId)) continue;
      restored[c.externalId] = c.checkpoint?.readerVersion !== NATIVE_READER_VERSION ? [] : service.store.conversationMessages(profileId, c.id)
        .sort(messageOrder).slice(-30)
        .map(m => ({ id: m.id, timestamp: m.timestamp, role: m.role, text: m.text }));
    }
    return { ...scanned, state: 'readable', capability: reader.capability,
      accountId: reader.accountId, sessions: reader.sessions, selfAvatar: reader.selfAvatar, restored,
      reason: '本机数据库已解密验证，可选择单聊导入文字消息。' };
  }
  protectedHandle('huida:call', async (event, action, args) => {
    trusted(event);
    try { return { result: await service.call(action, args) }; }
    catch (error) { return failure(error); }
  });
  protectedHandle('huida:wechat-folder', async event => {
    trusted(event);
    const choice = await dialog.showOpenDialog(win, { title: '选择微信数据目录', properties: ['openDirectory'],
      defaultPath: homedir() });
    if (choice.canceled || !choice.filePaths[0]) return { cancelled: true };
    try {
      accessPolicy.resume();
      store.put('wechat_access', { id: 'wechat-access', denied: false });
      return { result: await connectFolder(choice.filePaths[0]) };
    } catch (error) { return failure(error); }
  });
  protectedHandle('huida:wechat-state', async event => {
    trusted(event);
    try {
      const connection = savedConnection();
      // Restore only a directory explicitly connected by this installed build.
      // No startup probing of another app's container, including after a denied prompt.
      if (process.platform !== 'darwin' || !connection?.folder ||
          connection.accessVersion !== app.getVersion() ||
          connection.accessAppId !== 'local' ||
          store.list('wechat_access')[0]?.denied) return { result: null };
      const folder = connection.folder;
      return { result: await connectFolder(folder) };
    } catch (error) { return failure(error); }
  });
  protectedHandle('huida:wechat-setup', async (event, accountId) => {
    trusted(event);
    if (process.platform !== 'darwin' || process.arch !== 'arm64') return { error: '应用内取钥目前支持 Apple Silicon Mac。' };
    const root = setupCandidates.get(accountId);
    if (!root) return { error: '请先扫描并选择本机微信账号。' };
    if (setupProcess) return { error: '本机授权正在进行。' };
    const wechatApp = ['/Applications/WeChat.app', '/Applications/微信.app'].find(existsSync);
    if (!wechatApp) return { error: '请先安装微信 4.1.13，再重新尝试。' };
    if (!existsSync('/usr/bin/python3')) return { error: '缺少 Xcode Command Line Tools。请点击“安装系统读取组件”，按系统提示安装后重试。' };
    try {
      execFileSync('/usr/bin/xcode-select', ['-p'], { stdio: 'ignore' });
      execFileSync('/usr/bin/lldb', ['-P'], { stdio: 'ignore', timeout: 10000 });
    } catch { return { error: '缺少 Xcode Command Line Tools。请点击“安装系统读取组件”，按系统提示安装后重试。' }; }
    try {
      execFileSync('pgrep', ['-x', 'WeChat'], { stdio: 'ignore' });
      return { error: '请先正常退出微信，再点击“开始本机授权”。' };
    } catch (error) { if (error.status !== 1) return { error: '无法检查微信运行状态。' }; }
    const choice = await dialog.showMessageBox(win, { type: 'info', buttons: ['取消', '我已退出微信，开始'], defaultId: 1, cancelId: 0,
      title: '本机微信读取授权', message: '即将创建临时微信副本以读取本机数据库密钥。',
      detail: '过程会暂用约 1.5 GB 磁盘空间，可能需要在手机确认登录。原版微信应用不会被修改；完成后删除临时副本并重新打开原版微信。密钥只保存在这台电脑的应用私有目录。' });
    if (choice.response !== 1) return { cancelled: true };
    const stateDir = join(app.getPath('userData'), `wechat-bootstrap-${Date.now()}`);
    const args = [join(nativeDirectory, 'bootstrap_keys.py'), '--app', wechatApp, '--db-root', root,
      '--state-dir', stateDir, '--timeout', '180', '--acknowledge-debug-copy'];
    const allowed = new Set(['copy_prepared', 'waiting', 'verified_progress', 'capture_finished',
      'keys_saved_privately', 'original_signature_unchanged', 'original_launch_requested',
      'bootstrap_error', 'capture_error', 'launch_failed', 'manual_restore_required']);
    try {
      await new Promise((resolve, reject) => {
        const child = spawn('/usr/bin/python3', args, { shell: false, stdio: ['ignore', 'pipe', 'pipe'] });
        setupProcess = child; readerProcesses.add(child);
        let buffer = '', lastError = '', stderrBytes = 0;
        child.stdout.setEncoding('utf8');
        child.stdout.on('data', chunk => {
          buffer += chunk;
          if (buffer.length > 100000) { child.kill(); return reject(new Error('授权流程响应过大')); }
          let end;
          while ((end = buffer.indexOf('\n')) >= 0) {
            const line = buffer.slice(0, end); buffer = buffer.slice(end + 1);
            let status; try { status = JSON.parse(line); } catch { continue; }
            if (!allowed.has(status.type)) continue;
            if (['bootstrap_error', 'capture_error', 'launch_failed', 'manual_restore_required'].includes(status.type))
              lastError = String(status.reason || status.error || '授权未完成').slice(0, 240);
            win.webContents.send('huida:wechat-setup-progress', { type: status.type,
              verifiedDatabases: Number(status.verified_databases || 0), totalDatabases: Number(status.total_databases || 0) });
          }
        });
        child.stderr.on('data', chunk => { stderrBytes += chunk.length; });
        child.once('error', error => reject(new Error('本机授权组件无法启动：' + error.message)));
        child.once('close', code => code === 0 ? resolve() : reject(new Error(lastError ||
          (stderrBytes ? '本机授权失败，请确认手机登录与微信版本后重试。' : '本机授权未完成。'))));
      });
      configuredKeyFile = join(stateDir, 'keys.json');
      if (!existsSync(configuredKeyFile) || (statSync(configuredKeyFile).mode & 0o077))
        throw new Error('密钥文件未安全保存');
      const scan = await connectFolder(root);
      if (scan.state !== 'readable') throw new Error('密钥取得后数据库验证未通过');
      return { result: scan };
    } catch (error) { return failure(error); }
    finally { if (setupProcess) readerProcesses.delete(setupProcess); setupProcess = null; }
  });
  protectedHandle('huida:wechat-install-tools', async event => {
    trusted(event);
    if (process.platform !== 'darwin') return { error: '此操作仅用于 macOS。' };
    return await new Promise(resolve => {
      const child = spawn('/usr/bin/xcode-select', ['--install'], { shell: false, stdio: 'ignore' });
      child.once('error', () => resolve({ error: '无法打开系统组件安装窗口。' }));
      child.once('close', code => resolve(code === 0 ? { result: true } :
        { error: '系统未开始安装；如果已经安装，请重新点击本机授权。' }));
    });
  });
  protectedHandle('huida:wechat-messages', async (event, chatId, before) => {
    trusted(event);
    try {
      if (!nativeScan?.sessions.has(chatId)) throw new Error('当前会话未经过核对');
      const { nativeConversationId, NATIVE_READER_VERSION } = await import('../server/wechat-native.mjs');
      const conversationId = nativeConversationId(profileId, nativeScan.accountId, chatId);
      const conversation = service.store.get(conversationId, 'wechat_conversation');
      if (conversation.checkpoint?.readerVersion !== NATIVE_READER_VERSION)
        return { result: { total: 0, hasMore: false, nextBefore: null, messages: [] } };
      const all = service.store.conversationMessages(profileId, conversationId)
        .sort(messageOrder);
      const end = before ? all.findIndex(m => m.id === before) : all.length;
      if (before && end < 0) throw new Error('历史消息分页位置已失效');
      const start = Math.max(0, end - 100);
      return { result: { total: all.length, hasMore: start > 0, nextBefore: all[start]?.id || null,
        messages: all.slice(start, end).map(m => ({ id: m.id, timestamp: m.timestamp,
          role: m.role, text: m.text })) } };
    } catch (error) { return failure(error); }
  });
  function trackedConversation(chatId) {
    if (!nativeScan?.sessions.has(chatId)) throw new Error('请先选择已连接账号的单聊客户');
    return import('../server/wechat-native.mjs').then(({ nativeConversationId, NATIVE_READER_VERSION }) => {
      const id = nativeConversationId(profileId, nativeScan.accountId, chatId);
      const conversation = service.store.get(id, 'wechat_conversation');
      if (!conversation.tracked || conversation.profileId !== profileId) throw new Error('此客户未启用');
      if (conversation.checkpoint?.readerVersion !== NATIVE_READER_VERSION) throw new Error('正在重新核对微信聊天记录，请稍候');
      return id;
    });
  }
  function publicDraft(draft) {
    if (!draft) return null;
    const { id, reply, strategy, situation, missing, sourceIds, sources, blocked, violations,
      inputRevision, elapsedMs, mode, model, intent, stage, replyGoal, factIds, used } = draft;
    return { id, reply, strategy, situation, missing, sourceIds, sources, blocked, violations,
      inputRevision, elapsedMs, mode, model, intent, stage, replyGoal, factIds, used };
  }
  protectedHandle('huida:draft-generate', async (event, chatId, requestId, manual = false) => {
    trusted(event);
    try {
      const conversationId = await trackedConversation(chatId);
      const draft = await service.call('generation.create', { profileId, conversationId,
        reviewed: true, mode: 'cloud', requestId, manual: manual === true });
      return { result: publicDraft(draft) };
    } catch (error) { return failure(error); }
  });
  protectedHandle('huida:draft-latest', async (event, chatId) => {
    trusted(event);
    try {
      const conversationId = await trackedConversation(chatId);
      const draft = await service.call('generation.latest', { profileId, conversationId });
      return { result: publicDraft(draft) };
    } catch (error) { return failure(error); }
  });
  protectedHandle('huida:clipboard-copy', async (event, value) => {
    trusted(event);
    if (typeof value !== 'string' || !value.trim() || value.length > 2500) return { error: '回复文字无效' };
    clipboard.writeText(value);
    return { result: true };
  });
  protectedHandle('huida:wechat-import', async (event, chatId) => {
    trusted(event);
    try {
      if (!nativeScan?.sessions.has(chatId)) throw new Error('请先扫描并选择当前微信账号中的单聊');
      const { importNativeBatch, reconcileNativeHistory, nativeConversationId, NATIVE_READER_VERSION } = await import('../server/wechat-native.mjs');
      const conversationId = nativeConversationId(profileId, nativeScan.accountId, chatId);
      const existing = service.store.db.prepare('SELECT 1 FROM entities WHERE id=?').get(conversationId)
        ? service.store.get(conversationId, 'wechat_conversation') : null;
      const rebuild = existing?.checkpoint?.readerVersion !== NATIVE_READER_VERSION;
      const staged = [];
      const initialCursor = rebuild ? {} : existing?.checkpoint?.cursor || {};
      let added = 0, updated = 0, omitted = 0;
      const done = await runMacReader({ action: 'history', folder: nativeScan.folder, chatId,
        cursor: initialCursor, salts: rebuild ? {} : existing?.checkpoint?.salts || {} }, batch => {
        if (rebuild) { staged.push(...batch.messages); omitted += batch.omitted; return; }
        const saved = importNativeBatch(service.store, { profileId, wechatId: nativeScan.accountId, chatId,
          displayName: nativeScan.sessions.get(chatId).name, cursor: batch.cursor,
          salts: batch.salts, messages: batch.messages });
        if (saved.added || saved.updated) service.cancelConversation(conversationId);
        added += saved.added; updated += saved.updated; omitted += batch.omitted;
      });
      if (done?.type !== 'done') throw new Error('微信历史导入未完成');
      if (rebuild && done.truncated) throw new Error('完整历史核对超过本轮上限，未修改已有缓存');
      const saved = (rebuild ? reconcileNativeHistory : importNativeBatch)(service.store, { profileId, wechatId: nativeScan.accountId, chatId,
          displayName: nativeScan.sessions.get(chatId).name, cursor: done.cursor,
          salts: done.salts, messages: rebuild ? staged : [] });
      if (rebuild) { added += saved.added; updated += saved.updated + saved.removed; service.cancelConversation(conversationId); }
      const current = service.store.db.prepare('SELECT 1 FROM entities WHERE id=?').get(conversationId)
        ? service.store.get(conversationId, 'wechat_conversation') : null;
      const recent = service.store.conversationMessages(profileId, conversationId)
        .sort(messageOrder).slice(-30)
        .map(m => ({ timestamp: m.timestamp, role: m.role, text: m.text }));
      return { result: { conversationId, added, updated, omitted, count: current?.count || 0,
        truncated: !!done.truncated, messages: recent } };
    } catch (error) { return failure(error); }
  });
  protectedHandle('huida:wechat-remove', async (event, chatId) => {
    trusted(event);
    try {
      if (!nativeScan?.sessions.has(chatId)) throw new Error('当前会话未经过核对');
      const { nativeConversationId, NATIVE_READER_VERSION } = await import('../server/wechat-native.mjs');
      const conversationId = nativeConversationId(profileId, nativeScan.accountId, chatId);
      if (service.store.db.prepare('SELECT 1 FROM entities WHERE id=?').get(conversationId))
        await service.call('wechat.remove', { profileId, conversationId });
      return { result: true };
    } catch (error) { return failure(error); }
  });
  win = new BrowserWindow({ width: 1180, height: 780, minWidth: 820, minHeight: 560,
    title: '微言 · AI 助手', backgroundColor: '#ffffff',
    webPreferences: { preload: join(__dirname, 'preload.cjs'), contextIsolation: true, backgroundThrottling: false, sandbox: true, nodeIntegration: false, devTools: !app.isPackaged } });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  const { createWindowLayout } = require('./window-layout.cjs');
  const layout = createWindowLayout(win, screen);
  ipcMain.handle('huida:window-control', (event, command) => {
    trusted(event);
    try { return { result: layout.command(command) }; }
    catch (error) { return failure(error); }
  });
  win.webContents.on('will-navigate', event => event.preventDefault());
  win.loadFile(join(__dirname, '../dist/index.html'));
}).catch(error => { require('electron').dialog.showErrorBox('微言启动失败', error.message); app.quit(); });
app.on('window-all-closed', () => app.quit());
app.on('before-quit', () => { for (const child of readerProcesses) child.kill(); service?.close(); });
