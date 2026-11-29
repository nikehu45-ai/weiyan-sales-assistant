// Resize the existing window so a compact assistant never duplicates model jobs.
function createWindowLayout(win, screen) {
  let compact = false, fullBounds = null, wasMaximized = false;
  const snapshot = () => ({ compact, pinned: win.isAlwaysOnTop() });
  function fit(bounds) {
    const area = screen.getDisplayMatching(bounds).workArea;
    const width = Math.min(bounds.width, area.width), height = Math.min(bounds.height, area.height);
    return { width, height, x: Math.max(area.x, Math.min(bounds.x, area.x + area.width - width)),
      y: Math.max(area.y, Math.min(bounds.y, area.y + area.height - height)) };
  }
  return {
    snapshot,
    command(action) {
      if (action === 'compact' && !compact) {
        if (win.isFullScreen()) throw new Error('请先退出系统全屏，再切换小窗');
        wasMaximized = win.isMaximized(); fullBounds = win.getNormalBounds();
        if (wasMaximized) win.unmaximize();
        const area = screen.getDisplayMatching(win.getBounds()).workArea;
        compact = true; win.setMinimumSize(520, 360);
        win.setBounds(fit({ x: area.x + area.width - 640 - 24, y: area.y + area.height - 480 - 24, width: 640, height: 480 }));
        win.setAlwaysOnTop(true);
      } else if (action === 'full' && compact) {
        compact = false; win.setAlwaysOnTop(false); win.setMinimumSize(820, 560);
        win.setBounds(fit(fullBounds));
        if (wasMaximized) win.maximize();
      } else if (action === 'pin') {
        if (!compact) throw new Error('置顶仅用于小窗模式');
        win.setAlwaysOnTop(!win.isAlwaysOnTop());
      } else if (action === 'minimize') win.minimize();
      else if (action === 'maximize' && !compact) { if (win.isMaximized()) win.unmaximize(); else win.maximize(); }
      else if (action === 'close') win.close();
      else if (!['state', 'compact', 'full', 'maximize'].includes(action)) throw new Error('不支持的窗口操作');
      return snapshot();
    }
  };
}
module.exports = { createWindowLayout };
