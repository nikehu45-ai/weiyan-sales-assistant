using System.Drawing;
using System.IO;
using System.Text;
using Forms = System.Windows.Forms;

namespace WechatReader;

internal sealed class ReaderForm : Forms.Form
{
    private readonly Forms.ComboBox windows = new() { DropDownStyle = Forms.ComboBoxStyle.DropDownList, Width = 470 };
    private readonly Forms.Label status = new() { AutoSize = true, MaximumSize = new Size(960, 0) };
    private readonly Forms.Label title = new() { AutoSize = true, Font = new Font("Microsoft YaHei UI", 12, FontStyle.Bold) };
    private readonly Forms.TextBox preview = new() { Multiline = true, ReadOnly = true, ScrollBars = Forms.ScrollBars.Both,
        Dock = Forms.DockStyle.Fill, Font = new Font("Microsoft YaHei UI", 10), WordWrap = false };
    private readonly Forms.DataGridView tree = new() { Dock = Forms.DockStyle.Fill, ReadOnly = true,
        AllowUserToAddRows = false, AllowUserToDeleteRows = false, MultiSelect = false,
        SelectionMode = Forms.DataGridViewSelectionMode.FullRowSelect, AutoGenerateColumns = false,
        RowHeadersVisible = false, AutoSizeRowsMode = Forms.DataGridViewAutoSizeRowsMode.None };
    private readonly Forms.CheckBox includeText = new() { AutoSize = true, Text = "诊断包含聊天文字（默认不包含，仅保存到本地）" };
    private readonly Forms.Timer timer = new() { Interval = 1600 };
    private readonly ReaderClient client = new();
    private readonly ObservationTracker observations = new();
    private ReadProfile profile = new();
    private Snapshot? latest;
    private ReadResult? result;
    private CancellationTokenSource? captureCancellation;
    private bool busy;
    private bool closing;
    private long epoch;

    internal ReaderForm()
    {
        Text = "微信聊天读取 · Windows 验证版 0.1.0";
        ClientSize = new Size(1050, 780);
        MinimumSize = new Size(850, 650);
        AutoScaleMode = Forms.AutoScaleMode.Dpi;
        Font = new Font("Microsoft YaHei UI", 9);
        StartPosition = Forms.FormStartPosition.CenterScreen;

        var layout = new Forms.TableLayoutPanel { Dock = Forms.DockStyle.Fill, ColumnCount = 1, RowCount = 6, Padding = new Forms.Padding(14) };
        layout.RowStyles.Add(new(Forms.SizeType.AutoSize));
        layout.RowStyles.Add(new(Forms.SizeType.AutoSize));
        layout.RowStyles.Add(new(Forms.SizeType.AutoSize));
        layout.RowStyles.Add(new(Forms.SizeType.AutoSize));
        layout.RowStyles.Add(new(Forms.SizeType.Percent, 100));
        layout.RowStyles.Add(new(Forms.SizeType.AutoSize));
        Controls.Add(layout);

        var intro = new Forms.Label { AutoSize = true, MaximumSize = new Size(1000, 0), Margin = new Forms.Padding(0, 0, 0, 12),
            Text = "打开微信测试聊天 → 选择微信主窗口 → 开始观察 → 切换客户和接收新消息。\n本工具只读本机界面，不发送消息、不调用云端。当前只验证可见文字，不读取完整数据库历史。" };
        layout.Controls.Add(intro, 0, 0);
        var windowBar = new Forms.FlowLayoutPanel { AutoSize = true, Dock = Forms.DockStyle.Fill, WrapContents = true };
        windowBar.Controls.Add(windows);
        windowBar.Controls.Add(Button("刷新微信窗口", (_, _) => RefreshWindows()));
        layout.Controls.Add(windowBar, 0, 1);

        var toolbar = new Forms.FlowLayoutPanel { AutoSize = true, Dock = Forms.DockStyle.Fill, WrapContents = true, Margin = new Forms.Padding(0, 8, 0, 8) };
        toolbar.Controls.Add(Button("读取一次", async (_, _) => { timer.Stop(); await CaptureOnce(); }));
        toolbar.Controls.Add(Button("开始观察", async (_, _) => { timer.Start(); await CaptureOnce(); }));
        toolbar.Controls.Add(Button("停止并清空", (_, _) => StopAndClear()));
        toolbar.Controls.Add(Button("手动导入文字", (_, _) => ManualImport()));
        toolbar.Controls.Add(Button("导出诊断", (_, _) => ExportDiagnostic()));
        toolbar.Controls.Add(includeText);
        layout.Controls.Add(toolbar, 0, 2);

        var info = new Forms.FlowLayoutPanel { AutoSize = true, Dock = Forms.DockStyle.Fill, FlowDirection = Forms.FlowDirection.TopDown,
            WrapContents = false, Margin = new Forms.Padding(0, 0, 0, 10) };
        info.Controls.Add(title);
        info.Controls.Add(status);
        layout.Controls.Add(info, 0, 3);
        var tabs = new Forms.TabControl { Dock = Forms.DockStyle.Fill };
        var messagesTab = new Forms.TabPage("读取结果");
        messagesTab.Controls.Add(preview);
        tabs.TabPages.Add(messagesTab);
        var nodesTab = new Forms.TabPage("控件表 / 适配诊断");
        var nodeLayout = new Forms.TableLayoutPanel { Dock = Forms.DockStyle.Fill, RowCount = 2, ColumnCount = 1 };
        nodeLayout.RowStyles.Add(new(Forms.SizeType.AutoSize));
        nodeLayout.RowStyles.Add(new(Forms.SizeType.Percent, 100));
        var nodeBar = new Forms.FlowLayoutPanel { AutoSize = true, Dock = Forms.DockStyle.Fill };
        nodeBar.Controls.Add(Button("设为标题", (_, _) => SelectNode(true)));
        nodeBar.Controls.Add(Button("设为消息区域", (_, _) => SelectNode(false)));
        nodeBar.Controls.Add(Button("重置选择", (_, _) => { InvalidateReading(); profile = new(); Reanalyze(); }));
        nodeBar.Controls.Add(new Forms.Label { AutoSize = true, Text = "先停止观察或读取一次，再选实际标题/消息列表；选择仅本次运行有效。", Margin = new Forms.Padding(8) });
        nodeLayout.Controls.Add(nodeBar, 0, 0);
        foreach (var (name, text, width) in new[] {
            ("Path", "路径", 105), ("Kind", "控件类型", 85), ("Name", "文字 / 名称", 300),
            ("AutomationId", "AutomationId", 150), ("ClassName", "ClassName", 160),
            ("Parent", "父路径", 105), ("Offscreen", "屏幕外", 65), ("Selected", "选中", 55)
        }) tree.Columns.Add(new Forms.DataGridViewTextBoxColumn { DataPropertyName = name, HeaderText = text, Width = width });
        nodeLayout.Controls.Add(tree, 0, 1);
        nodesTab.Controls.Add(nodeLayout);
        tabs.TabPages.Add(nodesTab);
        layout.Controls.Add(tabs, 0, 4);
        layout.Controls.Add(new Forms.Label { AutoSize = true, Margin = new Forms.Padding(0, 10, 0, 0),
            Text = "结果均为待核对候选。标题不是客户唯一 ID；片段不保证完整、说话人归属和消息条数。仅主动导出的文件会保留。" }, 0, 5);

        windows.SelectedIndexChanged += (_, _) => { InvalidateReading(); profile = new(); ClearData(); status.Text = "已切换目标窗口，请开始读取。"; };
        timer.Tick += async (_, _) => await CaptureOnce();
        FormClosing += (_, _) => { closing = true; timer.Stop(); captureCancellation?.Cancel(); };
        Shown += (_, _) => RefreshWindows();
        status.Text = "等待选择微信窗口。";
        title.Text = "尚未读取";
    }

    private static Forms.Button Button(string text, EventHandler handler)
    {
        var button = new Forms.Button { Text = text, AutoSize = true, Height = 32, Margin = new Forms.Padding(0, 0, 8, 0) };
        button.Click += handler;
        return button;
    }
    private void InvalidateReading()
    {
        epoch++;
        observations.Invalidate();
        captureCancellation?.Cancel();
    }
    private void ClearData()
    {
        latest = null; result = null; preview.Clear(); tree.DataSource = null;
        title.Text = "尚未读取";
    }
    private void StopAndClear()
    {
        timer.Stop(); InvalidateReading(); ClearData(); status.Text = "采集已停止，当前聊天缓存已清空。";
    }
    private void RefreshWindows()
    {
        timer.Stop(); InvalidateReading(); ClearData(); profile = new();
        windows.Items.Clear();
        var found = Native.Windows();
        foreach (var window in found) windows.Items.Add(window);
        // Multiple windows require explicit selection, rather than guessing which holds a customer.
        if (found.Count == 1) windows.SelectedIndex = 0;
        status.Text = found.Count == 0 ? "未找到微信窗口。请打开并登录微信后刷新；程序无需管理员权限。"
            : $"找到 {found.Count} 个微信窗口，请选择含聊天内容的主窗口。";
    }

    private async Task CaptureOnce()
    {
        if (closing || busy) return;
        if (windows.SelectedItem is not WindowInfo window) { status.Text = "请先选择微信主窗口。"; timer.Stop(); return; }
        busy = true;
        var token = new CancellationTokenSource();
        captureCancellation = token;
        var thisEpoch = epoch;
        try
        {
            var snapshot = await client.CaptureAsync(window, token.Token);
            if (closing || IsDisposed || thisEpoch != epoch) return;
            latest = snapshot;
            result = Analyzer.Read(snapshot, profile);
            observations.Observe(snapshot, result);
            Render();
        }
        catch (OperationCanceledException) { }
        catch (Exception error)
        {
            if (!closing && thisEpoch == epoch) { ClearData(); status.Text = "读取失败：" + error.GetType().Name; }
        }
        finally
        {
            if (ReferenceEquals(captureCancellation, token)) captureCancellation = null;
            token.Dispose(); busy = false;
        }
    }

    private void Reanalyze()
    {
        if (latest is null) return;
        result = Analyzer.Read(latest, profile);
        observations.Observe(latest, result);
        Render();
    }
    private void Render()
    {
        if (latest is null || result is null) return;
        title.Text = string.IsNullOrWhiteSpace(result.TitleCandidate) ? "会话标题未确认" : "标题候选：" + result.TitleCandidate;
        var statusText = result.Status switch {
            "candidates_read" => $"读取到 {result.Messages.Count} 条候选/片段，请对照微信核对",
            "no_message_container" => "未识别消息区域；请查看控件表或导出诊断",
            "no_message_text" => "找到消息区域，但未读到文字",
            "paused_minimized" => "微信已最小化，采集暂停",
            "paused_no_desktop" => "当前桌面不可读，采集暂停",
            "target_gone" => "目标微信窗口已关闭或进程变化，请刷新窗口",
            "changed_during_capture" => "采集期间会话/窗口变化，已丢弃本次内容",
            "profile_invalid" => "手动指定的控件已变化，请重新指定",
            "uia_timeout" => "微信 UIA 响应超时，读取子进程已停止",
            _ => "读取未成功：" + result.Status
        };
        status.Text = $"{statusText} · 控件 {latest.Nodes.Count} · 观察版本 {observations.Revision} · {latest.CapturedAt.ToLocalTime():HH:mm:ss}";
        var text = new StringBuilder();
        text.AppendLine("范围：当前微信窗口的可见 UIA 内容；不代表完整聊天记录。");
        text.AppendLine("身份：未取得客户唯一 ID；以下不自动关联历史客户资料。");
        text.AppendLine("说话人：未确认。每条候选保留界面顺序，重复文字不会合并。");
        text.AppendLine("读取方式：" + result.MessageSource);
        foreach (var warning in result.Warnings.Distinct()) text.AppendLine("提示：" + warning);
        text.AppendLine();
        foreach (var message in result.Messages)
        {
            text.AppendLine($"[{message.Ordinal}] 说话人未知 · UIA {message.SourcePath}");
            text.AppendLine(message.Text);
            text.AppendLine();
        }
        preview.Text = text.ToString();
        tree.DataSource = latest.Nodes.ToList();
    }

    private void SelectNode(bool isTitle)
    {
        timer.Stop(); InvalidateReading();
        if (tree.CurrentRow?.DataBoundItem is not UiNode node || latest is null)
        { Forms.MessageBox.Show(this, "请先读取一次，再在控件表选中一行。", "选择控件"); return; }
        if (node.Offscreen || !node.Bounds.Usable)
        { Forms.MessageBox.Show(this, "请选择屏幕上实际可见的控件。", "选择控件"); return; }
        if (isTitle && (node.Kind == "Edit" || string.IsNullOrWhiteSpace(node.Name)))
        { Forms.MessageBox.Show(this, "标题应是显示客户名称的标签，不能选输入框或空控件。", "选择控件"); return; }
        if (!isTitle && node.Kind is not ("List" or "Pane" or "Custom" or "Group"))
        { Forms.MessageBox.Show(this, "请选择包含多条消息的 List / Pane / Custom / Group 父控件。", "选择控件"); return; }
        profile = isTitle ? profile with { Title = NodeSelector.From(node) } : profile with { Messages = NodeSelector.From(node) };
        Reanalyze();
    }

    private void ExportDiagnostic()
    {
        timer.Stop(); InvalidateReading();
        if (latest is null || result is null) { Forms.MessageBox.Show(this, "请先读取一次，失败结果也可导出。", "导出诊断"); return; }
        var snapshot = latest;
        var analysis = result;
        var privateText = includeText.Checked;
        if (privateText && Forms.MessageBox.Show(this,
            "诊断将包含窗口标题、联系人名称、消息文字及控件名称。\n文件仅保存在你选择的本地位置，程序不会上传。建议用匿名测试聊天。\n确定包含这些文字吗？",
            "导出包含文字的诊断", Forms.MessageBoxButtons.YesNo, Forms.MessageBoxIcon.Information) != Forms.DialogResult.Yes) return;
        using var dialog = new Forms.SaveFileDialog { Filter = "JSON 诊断文件 (*.json)|*.json",
            FileName = "wechat-diagnostic-" + DateTime.Now.ToString("yyyyMMdd-HHmmss") + ".json" };
        if (dialog.ShowDialog(this) != Forms.DialogResult.OK) return;
        try
        {
            File.WriteAllText(dialog.FileName, Diagnostics.Json(Diagnostics.Build(snapshot, analysis, privateText)), new UTF8Encoding(false));
            status.Text = privateText ? "已保存本地诊断（包含文字），观察已暂停。" : "已保存脱敏诊断，观察已暂停。";
        }
        catch (Exception error) { Forms.MessageBox.Show(this, "保存失败：" + error.GetType().Name, "导出诊断"); }
    }

    private void ManualImport()
    {
        timer.Stop(); InvalidateReading();
        using var dialog = new Forms.Form { Text = "手动导入测试对话", ClientSize = new Size(700, 470),
            StartPosition = Forms.FormStartPosition.CenterParent, Font = Font, MinimizeBox = false };
        var entry = new Forms.TextBox { Multiline = true, ScrollBars = Forms.ScrollBars.Vertical,
            Dock = Forms.DockStyle.Fill, MaxLength = 100000 };
        var layout = new Forms.TableLayoutPanel { Dock = Forms.DockStyle.Fill, RowCount = 3, Padding = new Forms.Padding(12) };
        layout.RowStyles.Add(new(Forms.SizeType.AutoSize));
        layout.RowStyles.Add(new(Forms.SizeType.Percent, 100));
        layout.RowStyles.Add(new(Forms.SizeType.AutoSize));
        layout.Controls.Add(new Forms.Label { AutoSize = true,
            Text = "在下方粘贴对话，建议保留‘客户 / 我’和时间。\n手动导入独立显示，不关联自动识别的客户，也不算自动读取成功。" }, 0, 0);
        layout.Controls.Add(entry, 0, 1);
        var accept = new Forms.Button { AutoSize = true, Text = "导入到预览", DialogResult = Forms.DialogResult.OK };
        layout.Controls.Add(accept, 0, 2);
        dialog.Controls.Add(layout);
        if (dialog.ShowDialog(this) != Forms.DialogResult.OK || string.IsNullOrWhiteSpace(entry.Text)) return;
        ClearData();
        latest = new Snapshot { Status = "manual_import", OperatingSystem = Environment.OSVersion.VersionString,
            Architecture = System.Runtime.InteropServices.RuntimeInformation.OSArchitecture.ToString() };
        result = new ReadResult { Status = "manual_import", MessageSource = "user_pasted_text",
            Warnings = ["手动粘贴，未识别自动会话、说话人或完整性。"] };
        result.Messages.Add(new(1, entry.Text.Trim(), "manual", "", "unknown"));
        observations.Observe(latest, result);
        Render();
        title.Text = "手动导入（独立临时上下文）";
        status.Text = "已导入文字，自动观察已暂停；此结果不算自动读取成功。";
    }
}
