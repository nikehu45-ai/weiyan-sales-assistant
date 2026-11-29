// All protected IPC and queued native reads share the same fail-closed permission policy.
const PERMISSION_CODE = 'WECHAT_PERMISSION_REQUIRED';
const PAUSED_MESSAGE = '微信读取已暂停。请在系统设置中允许微言访问应用数据，再点击“选择微信数据目录”重新连接。';
function permissionError(error) {
  return [PERMISSION_CODE, 'EACCES', 'EPERM'].includes(error?.code) ||
    /Operation not permitted|Permission denied/.test(error?.message || '');
}
function createAccessPolicy(onPause = () => {}) {
  let paused = false;
  return {
    assertReadable() {
      if (paused) throw Object.assign(new Error(PAUSED_MESSAGE), { code: PERMISSION_CODE });
    },
    pause(error) {
      if (permissionError(error) || error?.code === 'WECHAT_READ_TIMEOUT') {
        if (!paused) { paused = true; onPause(); }
        return Object.assign(new Error(PAUSED_MESSAGE), { code: PERMISSION_CODE });
      }
      return error;
    },
    resume() { paused = false; },
    get paused() { return paused; }
  };
}
module.exports = { createAccessPolicy, permissionError };
