using System;
using System.Diagnostics;
using System.IO;
using System.IO.Compression;
using System.Reflection;

internal static class Setup
{
    private const string Usage = "Usage: Claude-Write-Fold-Setup-Windows-x64.exe [--install|--check|--restore] [--source \"path to claude.exe\"]";

    private static int Main(string[] args)
    {
        try
        {
            if (args.Length == 1 && args[0] == "--help")
            {
                Console.WriteLine(Usage);
                Console.WriteLine("Double-click to back up and patch the currently installed native Claude Code.");
                return 0;
            }

            string action = args.Length == 0 ? "--install" : args[0];
            if (action != "--install" && action != "--check" && action != "--restore")
                throw new ArgumentException(Usage);
            if (args.Length > 1 && (args.Length != 3 || args[1] != "--source"))
                throw new ArgumentException(Usage);
            string source = args.Length == 3 ? Path.GetFullPath(args[2]) : null;
            int result = Run(action, source);
            if (result == 0 && action == "--install")
                Console.WriteLine("Done. Reopen Claude Code to use Write Fold.");
            return result;
        }
        catch (Exception error)
        {
            Console.Error.WriteLine("Write Fold: " + error.Message);
            return 1;
        }
        finally
        {
            if (args.Length == 0 && !Console.IsInputRedirected)
            {
                Console.WriteLine("Press Enter to close.");
                Console.ReadLine();
            }
        }
    }

    private static string StateDirectory()
    {
        string beside = AppDomain.CurrentDomain.BaseDirectory;
        if (File.Exists(Path.Combine(beside, "install.json")) && Directory.Exists(Path.Combine(beside, "backup_org")))
            return beside;
        string local = Environment.GetEnvironmentVariable("LOCALAPPDATA");
        if (String.IsNullOrEmpty(local))
            local = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
        return Path.Combine(local, "Claude Write Fold");
    }

    private static int Run(string action, string source)
    {
        string state = StateDirectory();
        Directory.CreateDirectory(state);
        Console.WriteLine("Claude Write Fold | " + action.Substring(2));
        Console.WriteLine("Backups and installation record: " + state);
        using (var stateLock = new FileStream(Path.Combine(state, ".setup.lock"), FileMode.OpenOrCreate, FileAccess.ReadWrite, FileShare.None))
        {
            string temp = Path.Combine(Path.GetTempPath(), "ClaudeWriteFold-" + Guid.NewGuid().ToString("N"));
            Directory.CreateDirectory(temp);
            try
            {
                using (var resource = Assembly.GetExecutingAssembly().GetManifestResourceStream("payload.zip"))
                using (var payload = new ZipArchive(resource, ZipArchiveMode.Read))
                    payload.ExtractToDirectory(temp);

                var start = new ProcessStartInfo(Path.Combine(temp, @"runtime\python\python.exe"));
                start.UseShellExecute = false;
                start.WorkingDirectory = temp;
                start.EnvironmentVariables["CLAUDE_WRITE_FOLD_HOME"] = state;
                start.Arguments = "-X utf8 inject.py " + action;
                if (source != null)
                {
                    if (!File.Exists(source))
                        throw new FileNotFoundException("Cannot find the specified claude.exe: " + source);
                    start.Arguments += " --source \"" + source + "\"";
                }
                using (var child = Process.Start(start))
                {
                    child.WaitForExit();
                    return child.ExitCode;
                }
            }
            finally
            {
                try { Directory.Delete(temp, true); }
                catch (IOException error) { Console.Error.WriteLine("Temporary directory cleanup: " + error.Message); }
                catch (UnauthorizedAccessException error) { Console.Error.WriteLine("Temporary directory cleanup: " + error.Message); }
            }
        }
    }
}
