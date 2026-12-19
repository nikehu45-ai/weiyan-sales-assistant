using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;
using System.Windows.Automation;

namespace WechatReader;

internal static class Native
{
    internal delegate bool EnumWindowProc(IntPtr handle, IntPtr parameter);
    [DllImport("user32.dll")] internal static extern bool EnumWindows(EnumWindowProc callback, IntPtr parameter);
    [DllImport("user32.dll")] internal static extern bool IsWindow(IntPtr handle);
    [DllImport("user32.dll")] internal static extern bool IsWindowVisible(IntPtr handle);
    [DllImport("user32.dll")] internal static extern bool IsIconic(IntPtr handle);
    [DllImport("user32.dll")] internal static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] internal static extern uint GetWindowThreadProcessId(IntPtr handle, out uint processId);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern int GetWindowText(IntPtr handle, StringBuilder text, int max);
    [DllImport("user32.dll")] private static extern bool GetWindowRect(IntPtr handle, out Rect rect);
    [StructLayout(LayoutKind.Sequential)] private struct Rect { public int Left, Top, Right, Bottom; }
    internal static string Title(IntPtr handle) { var b = new StringBuilder(1024); GetWindowText(handle, b, b.Capacity); return b.ToString(); }
    internal static Box Bounds(IntPtr handle) => GetWindowRect(handle, out var r)
        ? new(r.Left, r.Top, r.Right - r.Left, r.Bottom - r.Top) : new(0, 0, 0, 0);
    internal static bool IsWechat(string name) => name.Equals("WeChat", StringComparison.OrdinalIgnoreCase)
        || name.Equals("Weixin", StringComparison.OrdinalIgnoreCase)
        || name.Equals("WeChatApp", StringComparison.OrdinalIgnoreCase)
        || name.Equals("WeixinApp", StringComparison.OrdinalIgnoreCase);

    internal static WindowInfo? Describe(IntPtr handle, int? expectedProcess = null)
    {
        if (!IsWindow(handle)) return null;
        GetWindowThreadProcessId(handle, out var processId);
        if (expectedProcess.HasValue && processId != expectedProcess.Value) return null;
        try
        {
            using var process = Process.GetProcessById(checked((int)processId));
            if (!IsWechat(process.ProcessName)) return null;
            string version = "unknown";
            try { version = process.MainModule?.FileVersionInfo.FileVersion ?? "unknown"; } catch { }
            return new(handle.ToInt64(), (int)processId, process.ProcessName, Title(handle), version,
                Bounds(handle), IsIconic(handle));
        }
        catch { return null; }
    }
    internal static List<WindowInfo> Windows()
    {
        var result = new List<WindowInfo>();
        EnumWindows((handle, _) => {
            if (IsWindowVisible(handle) && Describe(handle) is { } window && window.Bounds.Usable)
                result.Add(window);
            return true;
        }, IntPtr.Zero);
        return result.OrderByDescending(w => w.Handle == GetForegroundWindow().ToInt64())
            .ThenByDescending(w => w.Bounds.Width * w.Bounds.Height).ToList();
    }
}

internal static class UiReader
{
    private const int MaxNodes = 2500;
    private const int MaxDepth = 22;
    private const int MaxText = 12000;
    private static string Clip(string text, Snapshot snapshot)
    {
        if (text.Length <= MaxText) return text;
        snapshot.Truncated = true;
        return text[..MaxText];
    }

    internal static Snapshot Capture(long handle, int processId)
    {
        var snapshot = new Snapshot {
            OperatingSystem = Environment.OSVersion.VersionString,
            Architecture = RuntimeInformation.OSArchitecture.ToString()
        };
        var hwnd = new IntPtr(handle);
        snapshot.Window = Native.Describe(hwnd, processId);
        if (snapshot.Window is not { } window) { snapshot.Status = "target_gone"; return snapshot; }
        if (window.Minimized || !Native.IsWindowVisible(hwnd)) { snapshot.Status = "paused_minimized"; return snapshot; }
        if (Native.GetForegroundWindow() == IntPtr.Zero) { snapshot.Status = "paused_no_desktop"; return snapshot; }

        try
        {
            var root = AutomationElement.FromHandle(hwnd);
            if (root.Current.ProcessId != processId) { snapshot.Status = "target_mismatch"; return snapshot; }
            var timer = Stopwatch.StartNew();
            var walker = TreeWalker.RawViewWalker;
            var stack = new Stack<(AutomationElement Element, string Path, string Parent, int Depth)>();
            stack.Push((root, "0", "", 0));
            var consistency = new List<(AutomationElement Element, string Name, bool Selected)>();
            int failures = 0;
            while (stack.Count != 0)
            {
                if (snapshot.Nodes.Count >= MaxNodes || timer.ElapsedMilliseconds > 2500)
                { snapshot.Truncated = true; break; }
                var item = stack.Pop();
                try
                {
                    var current = item.Element.Current;
                    if (current.ProcessId != processId) continue;
                    var rect = current.BoundingRectangle;
                    var bounds = rect.IsEmpty ? new Box(0, 0, 0, 0) : new Box(rect.X, rect.Y, rect.Width, rect.Height);
                    var kind = current.ControlType.ProgrammaticName.Replace("ControlType.", "");
                    bool selected = false;
                    if (item.Element.TryGetCurrentPattern(SelectionItemPattern.Pattern, out var sp))
                        selected = ((SelectionItemPattern)sp).Current.IsSelected;
                    var name = Clip(current.Name ?? "", snapshot);
                    var text = "";
                    // Never query ValuePattern (drafts, search boxes, account/password fields).
                    if (!current.IsOffscreen && bounds.Usable && kind is "Text" or "Document" or "ListItem" or "Custom"
                        && item.Element.TryGetCurrentPattern(TextPattern.Pattern, out var tp))
                    {
                        var pieces = new List<string>();
                        foreach (var range in ((TextPattern)tp).GetVisibleRanges().Take(8))
                            pieces.Add(range.GetText(MaxText));
                        text = Clip(string.Join("\n", pieces), snapshot);
                    }
                    string runtimeId;
                    try { runtimeId = string.Join(".", item.Element.GetRuntimeId()); }
                    catch { runtimeId = ""; }
                    snapshot.Nodes.Add(new(item.Path, item.Parent, runtimeId, kind, name,
                        current.AutomationId ?? "", current.ClassName ?? "", bounds, current.IsOffscreen, selected, text));
                    if (selected || (kind == "Text" && bounds.Usable
                        && bounds.X >= window.Bounds.X + window.Bounds.Width * .38
                        && bounds.Bottom <= window.Bounds.Y + window.Bounds.Height * .18))
                        consistency.Add((item.Element, name, selected));
                    if (item.Depth >= MaxDepth) { snapshot.Truncated = true; continue; }
                    var children = new List<AutomationElement>();
                    var child = walker.GetFirstChild(item.Element);
                    while (child is not null && children.Count < MaxNodes && timer.ElapsedMilliseconds <= 2500)
                    {
                        children.Add(child);
                        child = walker.GetNextSibling(child);
                    }
                    if (child is not null) snapshot.Truncated = true;
                    for (int i = children.Count - 1; i >= 0; i--)
                        stack.Push((children[i], item.Path + "/" + i, item.Path, item.Depth + 1));
                }
                catch (ElementNotAvailableException) { failures++; }
                catch (InvalidOperationException) { failures++; }
                catch (COMException) { failures++; }
            }
            if (failures > 0) snapshot.Warnings.Add($"{failures} 个控件在采集时不可用，内容可能不完整。");
            if (consistency.Count == 0)
                snapshot.Warnings.Add("没有可复核的标题/选中会话控件，不能证明采集期间会话未变化。");
            foreach (var marker in consistency)
            {
                try
                {
                    var selected = marker.Element.TryGetCurrentPattern(SelectionItemPattern.Pattern, out var p)
                        && ((SelectionItemPattern)p).Current.IsSelected;
                    if ((marker.Element.Current.Name ?? "") != marker.Name || selected != marker.Selected)
                        snapshot.WindowChanged = true;
                }
                catch { snapshot.WindowChanged = true; }
            }
            var after = Native.Describe(hwnd, processId);
            if (after is null || after.Minimized || after.Title != window.Title || after.Bounds != window.Bounds)
                snapshot.WindowChanged = true;
            if (snapshot.WindowChanged)
            {
                snapshot.Nodes.Clear();
                snapshot.Status = "changed_during_capture";
                snapshot.Warnings.Add("采集期间窗口或会话标记变化，已丢弃本次内容。");
            }
        }
        catch (Exception error)
        {
            snapshot.Status = "uia_error";
            snapshot.Nodes.Clear();
            // Only error type is logged: provider exception messages can contain private text.
            snapshot.Warnings.Add("UI Automation 读取失败：" + error.GetType().Name);
        }
        return snapshot;
    }
}
