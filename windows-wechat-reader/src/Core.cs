using System.Text.Json;
using System.Text.RegularExpressions;

namespace WechatReader;

public record Box(double X, double Y, double Width, double Height)
{
    public double Right => X + Width;
    public double Bottom => Y + Height;
    public bool Usable => double.IsFinite(X) && double.IsFinite(Y) && Width > 0 && Height > 0;
    public bool Inside(Box outer) => Usable && X >= outer.X - 2 && Y >= outer.Y - 2
        && Right <= outer.Right + 2 && Bottom <= outer.Bottom + 2;
}

public sealed record WindowInfo(long Handle, int ProcessId, string ProcessName, string Title,
    string Version, Box Bounds, bool Minimized)
{
    public override string ToString() => $"{ProcessName} · {Title} · PID {ProcessId} · 0x{Handle:X}";
}

public sealed record UiNode(string Path, string Parent, string RuntimeId, string Kind,
    string Name, string AutomationId, string ClassName, Box Bounds, bool Offscreen,
    bool Selected, string PatternText);

public sealed class Snapshot
{
    public string Schema { get; set; } = "wechat-reader.snapshot.v1";
    public string ReaderVersion { get; set; } = "0.1.0";
    public DateTimeOffset CapturedAt { get; set; } = DateTimeOffset.UtcNow;
    public WindowInfo? Window { get; set; }
    public string Status { get; set; } = "ok";
    public List<string> Warnings { get; set; } = [];
    public List<UiNode> Nodes { get; set; } = [];
    public bool Truncated { get; set; }
    public bool WindowChanged { get; set; }
    public string OperatingSystem { get; set; } = "";
    public string Architecture { get; set; } = "";
}

// Selectors are intentionally kept in memory for this tool run. No customer name is persisted.
public sealed record NodeSelector(string Path, string Kind, string ClassName)
{
    public UiNode? Resolve(Snapshot snapshot) => snapshot.Nodes.SingleOrDefault(n =>
        n.Path == Path && n.Kind == Kind && n.ClassName == ClassName && !n.Offscreen);
    public static NodeSelector From(UiNode node) => new(node.Path, node.Kind, node.ClassName);
}

public sealed record ReadProfile(NodeSelector? Title = null, NodeSelector? Messages = null);
public sealed record MessageCandidate(int Ordinal, string Text, string SourcePath,
    string RuntimeId, string DirectionHint, string Role = "unknown");
public sealed class ReadResult
{
    public string Status { get; set; } = "unavailable";
    public string TitleCandidate { get; set; } = "";
    public string TitleSource { get; set; } = "none";
    public string MessageSource { get; set; } = "none";
    public string? MessageContainerPath { get; set; }
    public bool HasStableCustomerIdentity { get; set; } // UI title is NEVER a persistent customer ID.
    public List<MessageCandidate> Messages { get; set; } = [];
    public List<string> Warnings { get; set; } = [];
}

public static class Analyzer
{
    private static readonly Regex MessageArea = new(
        @"^(消息|聊天记录|聊天内容|消息列表|Messages?|Chat history)$", RegexOptions.IgnoreCase);
    private static bool Under(UiNode node, UiNode root) => node.Path.StartsWith(root.Path + "/", StringComparison.Ordinal);
    private static bool Textual(UiNode node) => node.Kind is "Text" or "Document" or "ListItem"
        || (node.Kind == "Custom" && !string.IsNullOrWhiteSpace(node.PatternText));
    private static string Content(UiNode node) => string.IsNullOrWhiteSpace(node.PatternText) ? node.Name : node.PatternText;
    private static bool IsOnScreen(UiNode node, WindowInfo window) => !node.Offscreen && node.Bounds.Inside(window.Bounds);

    public static ReadResult Read(Snapshot snapshot, ReadProfile profile)
    {
        var result = new ReadResult();
        result.Warnings.AddRange(snapshot.Warnings);
        if (snapshot.Window is not { } window || snapshot.Status != "ok" || snapshot.WindowChanged)
        {
            result.Status = snapshot.WindowChanged ? "changed_during_capture" : snapshot.Status;
            return result;
        }
        if (snapshot.Truncated)
            result.Warnings.Add("控件树被截断；本次内容可能不完整。");
        UiNode? title = profile.Title?.Resolve(snapshot);
        if (profile.Title is not null && title is null)
        {
            result.Status = "profile_invalid";
            result.Warnings.Add("指定的标题控件已变化，请重新选择。旧会话内容不会继续使用。");
            return result;
        }
        if (title is not null)
        {
            // Manually choosing a label does not establish a stable customer identity.
            result.TitleCandidate = title.Name.Trim();
            result.TitleSource = "user_selected_node";
        }
        else
        {
            var headers = snapshot.Nodes.Where(n => n.Kind == "Text" && IsOnScreen(n, window)
                && !string.IsNullOrWhiteSpace(n.Name)
                && n.Bounds.X >= window.Bounds.X + window.Bounds.Width * .38
                && n.Bounds.Y >= window.Bounds.Y + 20
                && n.Bounds.Bottom <= window.Bounds.Y + window.Bounds.Height * .18).ToList();
            if (headers.Count == 1)
            {
                title = headers[0];
                result.TitleCandidate = title.Name.Trim();
                result.TitleSource = "geometry_candidate";
            }
            else result.Warnings.Add("未唯一识别会话标题；可以在控件表中选中标题并点击‘设为标题’。");
        }

        UiNode? container = profile.Messages?.Resolve(snapshot);
        if (profile.Messages is not null && container is null)
        {
            result.Status = "profile_invalid";
            result.Warnings.Add("指定的消息区域已变化，请重新选择。");
            return result;
        }
        if (container is not null) result.MessageSource = "user_selected_container";
        else
        {
            var areas = snapshot.Nodes.Where(n => n.Kind is "List" or "Pane" or "Custom"
                && IsOnScreen(n, window) && MessageArea.IsMatch(n.Name.Trim())
                && n.Bounds.X >= window.Bounds.X + window.Bounds.Width * .25
                && n.Bounds.Width > window.Bounds.Width * .25).ToList();
            if (areas.Count == 1)
            {
                container = areas[0];
                result.MessageSource = "named_container_candidate";
            }
        }
        if (container is null)
        {
            result.Status = "no_message_container";
            result.Warnings.Add("没有识别到消息区域。控件可见不等于消息可读；请先查看控件表，选择实际消息列表。");
            return result;
        }
        result.MessageContainerPath = container.Path;
        var excluded = snapshot.Nodes.Where(n => Under(n, container)
            && n.Kind is "Edit" or "Button" or "ToolBar" or "Menu" or "MenuItem").ToList();
        var descendants = snapshot.Nodes.Where(n => Under(n, container) && IsOnScreen(n, window)
            && !excluded.Any(p => p.Path == n.Path || Under(n, p))).ToList();
        // Edits / buttons / message composer values are never read as conversation messages.
        var rows = descendants.Where(n => n.Kind == "ListItem"
            && !descendants.Any(p => p.Kind == "ListItem" && Under(n, p))).ToList();
        if (rows.Count != 0)
        {
            foreach (var row in rows.OrderBy(n => n.Bounds.Y).ThenBy(n => n.Bounds.X))
            {
                var parts = descendants.Where(n => Under(n, row) && Textual(n)
                    && !string.IsNullOrWhiteSpace(Content(n))
                    && !descendants.Any(child => Under(child, n) && Textual(child)
                        && !string.IsNullOrWhiteSpace(Content(child)))).ToList();
                var text = parts.Count != 0
                    ? string.Join("\n", parts.OrderBy(n => n.Bounds.Y).ThenBy(n => n.Bounds.X).Select(Content))
                    : Content(row);
                if (!string.IsNullOrWhiteSpace(text))
                    result.Messages.Add(new(result.Messages.Count + 1, text.Trim(), row.Path, row.RuntimeId, "unknown"));
            }
        }
        else
        {
            // Preserve identical adjacent messages. Only collapse parent/child structural duplication.
            var leaves = descendants.Where(n => Textual(n) && !string.IsNullOrWhiteSpace(Content(n))
                && !descendants.Any(child => Under(child, n) && Textual(child)
                    && !string.IsNullOrWhiteSpace(Content(child))));
            foreach (var node in leaves.OrderBy(n => n.Bounds.Y).ThenBy(n => n.Bounds.X))
                result.Messages.Add(new(result.Messages.Count + 1, Content(node).Trim(), node.Path, node.RuntimeId, "unknown"));
            result.Warnings.Add("控件没有提供独立消息行；以下是文字片段，不能保证一条片段对应一条消息。");
        }
        result.Status = result.Messages.Count == 0 ? "no_message_text" : "candidates_read";
        result.Warnings.Add("读取范围为当前窗口中 UIA 暴露的可见内容，不是完整历史。说话人、时间及客户唯一 ID 未确认。");
        return result;
    }
}

// Revisions describe complete snapshots, NOT newly received messages. Scrolling and layout can change them.
public sealed class ObservationTracker
{
    private string previous = "";
    private long generation;
    public long Revision { get; private set; }
    public bool Observe(Snapshot snapshot, ReadResult result)
    {
        var signature = JsonSerializer.Serialize(new {
            process = snapshot.Window?.ProcessId, handle = snapshot.Window?.Handle,
            captureStatus = snapshot.Status, snapshot.WindowChanged, analysisStatus = result.Status, result.TitleCandidate,
            rows = result.Messages.Select(m => new { m.SourcePath, m.RuntimeId, m.Text })
        });
        var changed = signature != previous;
        if (changed) { previous = signature; Revision++; }
        return changed;
    }
    public void Invalidate() { previous = ""; generation++; Revision++; }
    public long Generation => generation;
}

public static class Diagnostics
{
    private static string Redact(string value) => string.IsNullOrEmpty(value) ? "" : $"[text:{value.Length}]";
    public static object Build(Snapshot snapshot, ReadResult result, bool includeText)
    {
        string Safe(string value) => includeText ? value : Redact(value);
        return new {
            schema = "wechat-reader.diagnostic.v1", readerVersion = snapshot.ReaderVersion,
            capturedAt = snapshot.CapturedAt, operatingSystem = snapshot.OperatingSystem,
            architecture = snapshot.Architecture, includesPrivateText = includeText,
            status = snapshot.Status, snapshot.Truncated, snapshot.WindowChanged,
            warnings = snapshot.Warnings,
            window = snapshot.Window is { } w ? new {
                w.Handle, w.ProcessId, w.ProcessName, title = Safe(w.Title), w.Version, w.Bounds, w.Minimized
            } : null,
            analysis = new {
                result.Status, title = Safe(result.TitleCandidate), result.TitleSource, result.MessageSource,
                result.MessageContainerPath, result.HasStableCustomerIdentity, result.Warnings,
                messages = result.Messages.Select(m => new { m.Ordinal, text = Safe(m.Text),
                    m.SourcePath, m.RuntimeId, m.DirectionHint, m.Role })
            },
            nodes = snapshot.Nodes.Select(n => new { n.Path, n.Parent, n.RuntimeId, n.Kind,
                name = Safe(n.Name), automationId = Safe(n.AutomationId), className = Safe(n.ClassName),
                n.Bounds, n.Offscreen, n.Selected, patternText = Safe(n.PatternText) })
        };
    }
    public static string Json(object value) => JsonSerializer.Serialize(value, new JsonSerializerOptions {
        WriteIndented = true, PropertyNamingPolicy = JsonNamingPolicy.CamelCase
    });
}
