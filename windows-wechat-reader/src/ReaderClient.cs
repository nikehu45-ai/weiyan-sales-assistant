using System.Diagnostics;
using System.IO;
using System.Text;
using System.Text.Json;

namespace WechatReader;

internal sealed class ReaderClient
{
    internal async Task<Snapshot> CaptureAsync(WindowInfo window, CancellationToken cancellation)
    {
        using var process = new Process();
        process.StartInfo = new ProcessStartInfo(Environment.ProcessPath!) {
            UseShellExecute = false, RedirectStandardOutput = true, RedirectStandardError = true,
            CreateNoWindow = true, StandardOutputEncoding = Encoding.UTF8, StandardErrorEncoding = Encoding.UTF8
        };
        process.StartInfo.ArgumentList.Add("--worker");
        process.StartInfo.ArgumentList.Add(window.Handle.ToString(System.Globalization.CultureInfo.InvariantCulture));
        process.StartInfo.ArgumentList.Add(window.ProcessId.ToString(System.Globalization.CultureInfo.InvariantCulture));
        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(cancellation);
        timeout.CancelAfter(TimeSpan.FromSeconds(8));
        try
        {
            process.Start();
            // Kill synchronously on cancellation, including FormClosing when the UI message loop stops.
            // Relying only on an awaited continuation could leave a hung UIA worker orphaned.
            using var killOnCancellation = timeout.Token.Register(() => Stop(process));
            var stdout = process.StandardOutput.ReadToEndAsync(timeout.Token);
            var stderr = process.StandardError.ReadToEndAsync(timeout.Token);
            await process.WaitForExitAsync(timeout.Token);
            var text = await stdout;
            await stderr; // Drained, never displayed or logged as it can contain provider data.
            if (text.Length > 8_000_000) throw new InvalidDataException();
            return JsonSerializer.Deserialize<Snapshot>(text) ?? Failure("invalid_worker_response", window);
        }
        catch (OperationCanceledException)
        {
            Stop(process);
            if (cancellation.IsCancellationRequested) throw;
            return Failure("uia_timeout", window);
        }
        catch
        {
            Stop(process);
            cancellation.ThrowIfCancellationRequested();
            return Failure(timeout.IsCancellationRequested ? "uia_timeout" : "worker_error", window);
        }
    }
    private static void Stop(Process process)
    {
        try { if (!process.HasExited) process.Kill(entireProcessTree: true); } catch { }
    }
    private static Snapshot Failure(string status, WindowInfo window) => new() {
        Status = status, Window = window,
        OperatingSystem = Environment.OSVersion.VersionString,
        Architecture = System.Runtime.InteropServices.RuntimeInformation.OSArchitecture.ToString(),
        Warnings = [status == "uia_timeout" ? "微信控件响应超时，读取子进程已停止；主窗口仍可操作。" : "读取子进程失败，请导出诊断。"]
    };
}
