using System.Globalization;
using System.Text;
using System.Text.Json;
using Forms = System.Windows.Forms;

namespace WechatReader;

internal static class Program
{
    [STAThread]
    private static int Main(string[] args)
    {
        if (args.Length == 3 && args[0] == "--worker"
            && long.TryParse(args[1], NumberStyles.None, CultureInfo.InvariantCulture, out var hwnd)
            && int.TryParse(args[2], NumberStyles.None, CultureInfo.InvariantCulture, out var processId))
        {
            Console.OutputEncoding = new UTF8Encoding(false);
            Console.WriteLine(JsonSerializer.Serialize(UiReader.Capture(hwnd, processId)));
            return 0;
        }
        Forms.Application.SetHighDpiMode(Forms.HighDpiMode.PerMonitorV2);
        Forms.Application.EnableVisualStyles();
        Forms.Application.SetCompatibleTextRenderingDefault(false);
        try { Forms.Application.Run(new ReaderForm()); return 0; }
        catch (Exception error)
        {
            Forms.MessageBox.Show("启动失败：" + error.GetType().Name + "\n请将错误类型和 Windows 版本反馈给开发者。",
                "微信读取验证工具", Forms.MessageBoxButtons.OK, Forms.MessageBoxIcon.Error);
            return 1;
        }
    }
}
