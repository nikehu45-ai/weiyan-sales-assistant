/* Local-only startup: load the workspace, then restore a previously authorized WeChat connection. */
let appReady = false;
let applicationStarting = null;

function handleAccessFailure(response) {
  if (response?.code === 'WECHAT_PERMISSION_REQUIRED' && localDatabaseScan)
    localDatabaseScan = { ...localDatabaseScan, state: 'permission_required', reason: response.error };
  return Object.assign(new Error(response?.error || '操作失败'), { code: response?.code });
}

async function startApplication() {
  if (applicationStarting) return applicationStarting;
  applicationStarting = (async () => {
    await reloadServiceState();
    appReady = true;
    // This IPC restores only previously authorized connections, never a default folder.
    await restoreWeChatConnection();
    render();
  })().finally(() => { applicationStarting = null; });
  return applicationStarting;
}
