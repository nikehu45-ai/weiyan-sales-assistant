using System.Text.Json;
using WechatReader;

int passed = 0;
void Test(string name, Action body)
{
    body(); passed++; Console.WriteLine("PASS " + name);
}
void Check(bool condition, string message) { if (!condition) throw new Exception(message); }
UiNode Node(string path, string kind, string name, double y = 150, bool offscreen = false,
    string text = "", string cls = "Test", double x = 420, double width = 400)
    => new(path, path.Contains('/') ? path[..path.LastIndexOf('/')] : "", "runtime." + path,
        kind, name, "id." + path, cls, new(x, y, width, 30), offscreen, false, text);
Snapshot Fixture() => new() {
    Window = new(123, 456, "Weixin", "微信", "test", new(0, 0, 1000, 800), false),
    Nodes = [
        Node("0", "Window", "微信", 0, x: 0, width: 1000),
        Node("0/0", "Text", "客户甲", 55),
        new("0/1", "0", "messages", "List", "消息", "messageList", "Test",
            new(400, 130, 580, 450), false, false, ""),
        Node("0/1/0", "ListItem", "您好", 150),
        Node("0/1/0/0", "Text", "您好", 150),
        Node("0/1/1", "ListItem", "您好", 200),
        Node("0/1/1/0", "Text", "您好", 200),
        Node("0/1/2", "ListItem", "多少钱？", 260),
        Node("0/2", "Edit", "未发送草稿", 650)
    ]
};

Test("message rows preserve repeated messages and suppress parent duplicates", () => {
    var r = Analyzer.Read(Fixture(), new());
    Check(r.Status == "candidates_read", "Named message list not recognized");
    Check(r.Messages.Count == 3, "Repeated messages collapsed or parent text duplicated");
    Check(r.Messages[0].Text == "您好" && r.Messages[1].Text == "您好", "Duplicate text must survive");
    Check(r.Messages.All(m => m.Role == "unknown"), "Speaker cannot be fabricated");
    Check(!r.HasStableCustomerIdentity, "Title cannot establish persistent customer identity");
});
Test("draft text and toolbar descendants are excluded from message output", () => {
    var s = Fixture();
    s.Nodes.Add(Node("0/1/3", "Edit", "SECRET draft", 320));
    s.Nodes.Add(Node("0/1/3/0", "Text", "SECRET draft", 320));
    s.Nodes.Add(Node("0/1/4", "ToolBar", "工具栏", 350));
    s.Nodes.Add(Node("0/1/4/0", "Text", "SECRET toolbar", 350));
    var r = Analyzer.Read(s, new());
    Check(r.Messages.Count == 3 && !r.Messages.Any(m => m.Text.Contains("SECRET")), "Non-message descendants leaked");
});
Test("offscreen and outside-window text are excluded", () => {
    var s = Fixture();
    s.Nodes.Add(Node("0/1/3", "ListItem", "hidden", 320, offscreen: true));
    s.Nodes.Add(Node("0/1/4", "ListItem", "outside", 900));
    Check(Analyzer.Read(s, new()).Messages.Count == 3, "Invisible text read as visible history");
});
Test("sidebar cannot become automatic message list", () => {
    var s = Fixture(); s.Nodes.RemoveAll(n => n.Path.StartsWith("0/1"));
    s.Nodes.Add(Node("0/4", "List", "消息", 130, x: 10, width: 300));
    s.Nodes.Add(Node("0/4/0", "ListItem", "sidebar customer", 150, x: 10, width: 200));
    Check(Analyzer.Read(s, new()).Status == "no_message_container", "Sidebar classified as conversation");
});
Test("ambiguous headers do not invent a customer name", () => {
    var s = Fixture(); s.Nodes.Add(Node("0/3", "Text", "另一标签", 70));
    var r = Analyzer.Read(s, new());
    Check(r.TitleCandidate == "" && r.TitleSource == "none", "Ambiguous header guessed");
});
Test("changed or vanished target clears content", () => {
    var s = Fixture(); s.WindowChanged = true;
    Check(Analyzer.Read(s, new()).Messages.Count == 0, "Mixed capture displayed");
    s.WindowChanged = false; s.Status = "target_gone";
    Check(Analyzer.Read(s, new()).Messages.Count == 0, "Closed window's cached messages displayed");
});
Test("manual selectors fail closed on structural changes", () => {
    var s = Fixture(); var p = new ReadProfile(NodeSelector.From(s.Nodes[1]), NodeSelector.From(s.Nodes[2]));
    Check(Analyzer.Read(s, p).Messages.Count == 3, "Manual selectors fail on original structure");
    s.Nodes[1] = s.Nodes[1] with { ClassName = "DifferentView" };
    Check(Analyzer.Read(s, p).Status == "profile_invalid", "Stale selector accepted");
    Check(Analyzer.Read(s, p).Messages.Count == 0, "Stale profile retains previous messages");
});
Test("snapshot observation version changes on A-B-A and same-title message changes", () => {
    var tracker = new ObservationTracker(); var s = Fixture();
    tracker.Observe(s, Analyzer.Read(s, new())); var a = tracker.Revision;
    Check(!tracker.Observe(s, Analyzer.Read(s, new())), "Identical captures create fake updates");
    s.Nodes[1] = s.Nodes[1] with { Name = "客户乙" };
    tracker.Observe(s, Analyzer.Read(s, new()));
    s.Nodes[1] = s.Nodes[1] with { Name = "客户甲" };
    tracker.Observe(s, Analyzer.Read(s, new()));
    Check(tracker.Revision == a + 2, "A-B-A lost");
    s.Nodes[6] = s.Nodes[6] with { Name = "新消息" };
    Check(tracker.Observe(s, Analyzer.Read(s, new())), "New content under same title not detected");
});
Test("default diagnostic contains no private UI text or automation identifiers", () => {
    var s = Fixture();
    s.Nodes[1] = s.Nodes[1] with { Name = "PRIVATE_CUSTOMER", AutomationId = "PRIVATE_ID", ClassName = "PRIVATE_CLASS" };
    s.Nodes[6] = s.Nodes[6] with { Name = "PRIVATE_MESSAGE", PatternText = "PRIVATE_PATTERN" };
    s.Window = s.Window! with { Title = "PRIVATE_WINDOW" };
    var r = Analyzer.Read(s, new());
    var safe = Diagnostics.Json(Diagnostics.Build(s, r, false));
    foreach (var secret in new[] { "PRIVATE_CUSTOMER", "PRIVATE_ID", "PRIVATE_CLASS", "PRIVATE_MESSAGE", "PRIVATE_PATTERN", "PRIVATE_WINDOW" })
        Check(!safe.Contains(secret), "Secret leaked into default diagnostic: " + secret);
    var raw = Diagnostics.Json(Diagnostics.Build(s, r, true));
    Check(raw.Contains("PRIVATE_CUSTOMER") && raw.Contains("PRIVATE_PATTERN"), "Explicit local raw export lost useful text");
    using var parsed = JsonDocument.Parse(safe);
    Check(!parsed.RootElement.GetProperty("includesPrivateText").GetBoolean(), "Privacy flag incorrect");
});
Test("fragment mode preserves order without claiming message boundaries", () => {
    var s = Fixture(); s.Nodes.RemoveAll(n => n.Kind == "ListItem");
    var r = Analyzer.Read(s, new());
    Check(r.Messages.Count == 2, "Leaf text fragments lost");
    Check(r.Warnings.Any(w => w.Contains("文字片段")), "Fragment mode overclaims actual messages");
});
Test("custom accessible text can be read while nontextual custom chrome stays excluded", () => {
    var s = Fixture(); s.Nodes.RemoveAll(n => n.Path.StartsWith("0/1/"));
    s.Nodes.Add(Node("0/1/0", "Custom", "头像", 150));
    s.Nodes.Add(Node("0/1/1", "Custom", "", 200, text: "自定义控件消息"));
    var r = Analyzer.Read(s, new());
    Check(r.Messages.Count == 1 && r.Messages[0].Text == "自定义控件消息", "Custom TextPattern handling incorrect");
});
Test("worker snapshot serialization roundtrips all message evidence", () => {
    var s = Fixture();
    var copy = JsonSerializer.Deserialize<Snapshot>(JsonSerializer.Serialize(s))!;
    Check(copy.Window == s.Window && copy.Nodes.SequenceEqual(s.Nodes), "Worker evidence changed during transport");
    Check(Analyzer.Read(copy, new()).Messages.Count == 3, "Worker wire format cannot be analyzed");
});
Console.WriteLine($"\n{passed} core tests passed. These are synthetic tests, not Windows/WeChat verification.");
