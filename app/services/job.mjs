import { spawn as spawnProcess } from 'node:child_process';
import { tmpdir } from 'node:os';
import { resolve, join } from 'node:path';

/**
 * Process supervision with a Windows Job Object that dies with the shell.
 *
 * A service is started as a child of a small PowerShell-hosted .NET helper. The helper creates a
 * job object with `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`, assigns itself to it, and starts the
 * service as its own child, so the service and every process it later spawns belong to that job.
 * The job handle is owned by the helper. When the shell is hard-killed - Task Manager, a crash,
 * `TerminateProcess` - the helper's stdin pipe closes, the helper exits, the last job handle closes
 * and Windows terminates the whole service tree. `taskkill /T` alone only runs on a graceful stop
 * and never on a shell that died without one.
 *
 * The helper relays the service's stdout and stderr byte for byte and exits with the service's own
 * code, so the supervisor's tail, redaction and restart logic see the same stream and exit code a
 * direct spawn would give. The helper source travels on `-EncodedCommand`; nothing is written into
 * the packaged app, whose `app/` lives inside an asar an external PowerShell cannot read.
 *
 * `spawn` is an argument so the suite can read the process the wrapper would launch without
 * launching PowerShell. The integration test proves the real job against the fake service.
 */

/** The helper PowerShell runs. `KILL_ON_JOB_CLOSE` is the flag that makes a dead shell fatal to the job. */
export const JOB_SCRIPT = String.raw`$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
try {
$source = @'
using System;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

public static class SkipparrJob
{
    [StructLayout(LayoutKind.Sequential)]
    struct JOBOBJECT_BASIC_LIMIT_INFORMATION
    {
        public long PerProcessUserTimeLimit;
        public long PerJobUserTimeLimit;
        public uint LimitFlags;
        public UIntPtr MinimumWorkingSetSize;
        public UIntPtr MaximumWorkingSetSize;
        public uint ActiveProcessLimit;
        public UIntPtr Affinity;
        public uint PriorityClass;
        public uint SchedulingClass;
    }

    [StructLayout(LayoutKind.Sequential)]
    struct IO_COUNTERS
    {
        public ulong ReadOperationCount;
        public ulong WriteOperationCount;
        public ulong OtherOperationCount;
        public ulong ReadTransferCount;
        public ulong WriteTransferCount;
        public ulong OtherTransferCount;
    }

    [StructLayout(LayoutKind.Sequential)]
    struct JOBOBJECT_EXTENDED_LIMIT_INFORMATION
    {
        public JOBOBJECT_BASIC_LIMIT_INFORMATION BasicLimitInformation;
        public IO_COUNTERS IoInfo;
        public UIntPtr ProcessMemoryLimit;
        public UIntPtr JobMemoryLimit;
        public UIntPtr PeakProcessMemoryUsed;
        public UIntPtr PeakJobMemoryUsed;
    }

    const uint KILL_ON_JOB_CLOSE = 0x2000;

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern IntPtr CreateJobObject(IntPtr lpJobAttributes, string lpName);

    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool SetInformationJobObject(IntPtr hJob, int infoClass, IntPtr lpJobObjectInfo, uint cbJobObjectInfoLength);

    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool AssignProcessToJobObject(IntPtr hJob, IntPtr hProcess);

    [DllImport("kernel32.dll")]
    static extern IntPtr GetCurrentProcess();

    static string Quote(string arg)
    {
        if (arg.Length == 0) return "\"\"";
        bool need = arg.IndexOfAny(new char[] { ' ', '\t', '\n', '\v', '"' }) >= 0;
        if (!need) return arg;
        var sb = new StringBuilder();
        sb.Append('"');
        int backslashes = 0;
        foreach (char c in arg)
        {
            if (c == '\\') { backslashes++; continue; }
            if (c == '"')
            {
                sb.Append('\\', backslashes * 2 + 1);
                sb.Append('"');
                backslashes = 0;
                continue;
            }
            sb.Append('\\', backslashes);
            backslashes = 0;
            sb.Append(c);
        }
        sb.Append('\\', backslashes * 2);
        sb.Append('"');
        return sb.ToString();
    }

    static void Pump(Stream src, Stream dst)
    {
        try
        {
            byte[] buf = new byte[8192];
            while (true)
            {
                int n = src.Read(buf, 0, buf.Length);
                if (n <= 0) break;
                dst.Write(buf, 0, n);
                dst.Flush();
            }
        }
        catch { }
    }

    public static int Run(string exe, string[] args, string cwd)
    {
        IntPtr job = CreateJobObject(IntPtr.Zero, null);
        if (job == IntPtr.Zero)
            throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error());
        var info = new JOBOBJECT_EXTENDED_LIMIT_INFORMATION();
        info.BasicLimitInformation.LimitFlags = KILL_ON_JOB_CLOSE;
        int size = Marshal.SizeOf(typeof(JOBOBJECT_EXTENDED_LIMIT_INFORMATION));
        IntPtr ptr = Marshal.AllocHGlobal(size);
        try
        {
            Marshal.StructureToPtr(info, ptr, false);
            if (!SetInformationJobObject(job, 9, ptr, (uint)size))
                throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error());
        }
        finally
        {
            Marshal.FreeHGlobal(ptr);
        }

        if (!AssignProcessToJobObject(job, GetCurrentProcess()))
            throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error());

        var psi = new ProcessStartInfo();
        psi.FileName = exe;
        psi.WorkingDirectory = cwd;
        psi.UseShellExecute = false;
        psi.CreateNoWindow = true;
        psi.RedirectStandardInput = true;
        psi.RedirectStandardOutput = true;
        psi.RedirectStandardError = true;
        var commandLine = new StringBuilder();
        for (int i = 0; i < args.Length; i++)
        {
            if (i > 0) commandLine.Append(' ');
            commandLine.Append(Quote(args[i]));
        }
        psi.Arguments = commandLine.ToString();
        psi.EnvironmentVariables.Remove("SKIPPARR_JOB_EXE");
        psi.EnvironmentVariables.Remove("SKIPPARR_JOB_ARGS");
        psi.EnvironmentVariables.Remove("SKIPPARR_JOB_CWD");

        var child = Process.Start(psi);
        if (child == null) throw new InvalidOperationException("the service process did not start");
        child.StandardInput.Close();

        var outThread = new Thread(delegate() { Pump(child.StandardOutput.BaseStream, Console.OpenStandardOutput()); });
        var errThread = new Thread(delegate() { Pump(child.StandardError.BaseStream, Console.OpenStandardError()); });
        outThread.IsBackground = true;
        errThread.IsBackground = true;
        outThread.Start();
        errThread.Start();

        var inThread = new Thread(delegate()
        {
            try
            {
                Stream stdin = Console.OpenStandardInput();
                byte[] buf = new byte[1];
                while (stdin.Read(buf, 0, 1) > 0) { }
            }
            catch { }
            Environment.Exit(0);
        });
        inThread.IsBackground = true;
        inThread.Start();

        child.WaitForExit();
        int code = child.ExitCode;
        outThread.Join(1000);
        errThread.Join(1000);
        // The job handle stays open until this process exits: closing the last handle while this
        // process is still assigned to the job would terminate it with code 0 under
        // KILL_ON_JOB_CLOSE, before PowerShell can exit with the service's own code. The OS
        // closes the handle on exit, which is also what kills any last child of the tree.
        return code;
    }
}
'@
Add-Type -TypeDefinition $source -Language CSharp
$exe = $env:SKIPPARR_JOB_EXE
$cwd = $env:SKIPPARR_JOB_CWD
$argJson = $env:SKIPPARR_JOB_ARGS
$list = @()
if ($argJson -and $argJson.Length -gt 0) {
  $parsed = ConvertFrom-Json $argJson
  foreach ($item in $parsed) { $list += [string]$item }
}
$code = [SkipparrJob]::Run($exe, [string[]]$list, $cwd)
exit $code
} catch {
  [Console]::Error.WriteLine("job-helper: " + $_.Exception.Message)
  exit 3
}
`;

const ENCODED = Buffer.from(JOB_SCRIPT, 'utf16le').toString('base64');

/** The PowerShell Windows ships; an absolute path keeps a stripped PATH from turning a start into ENOENT. */
function powershellPath(env = process.env) {
  const root = env.SystemRoot ?? env.windir;
  return root ? join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe') : 'powershell.exe';
}

/**
 * A `spawn` that starts the service inside the job wrapper.
 *
 * The arguments and the working directory are carried in environment variables rather than on the
 * helper's command line, so a path with spaces, quotes or a newline cannot be split or misquoted
 * twice. The helper's stdin is a pipe even when a caller asked for `ignore`: that pipe is the
 * parent-death signal, and a job whose helper cannot see the shell leave is not one that cleans up
 * after a hard kill.
 */
export function createJobSpawn({ spawn = spawnProcess, env = process.env, powershell = powershellPath(env) } = {}) {
  return (exe, args = [], options = {}) => {
    if (typeof exe !== 'string' || exe === '') {
      throw new TypeError('job spawn was given no executable to start');
    }

    const stdio = Array.isArray(options.stdio) ? ['pipe', ...options.stdio.slice(1)] : ['pipe', 'pipe', 'pipe'];
    const baseEnv = options.env ?? env;
    const merged = {
      ...baseEnv,
      SKIPPARR_JOB_EXE: resolve(exe),
      SKIPPARR_JOB_ARGS: JSON.stringify(args),
      SKIPPARR_JOB_CWD: resolve(options.cwd ?? process.cwd()),
    };

    return spawn(
      powershell,
      ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', ENCODED],
      {
        ...options,
        // The helper compiles its C# with `Add-Type`, and that compiler resolves references from the
        // process's working directory. A service's own folder ships .NET Core facades
        // (`System.ComponentModel.dll`, `System.Private.CoreLib.dll`), so a helper started there
        // cannot compile `System.ComponentModel.Win32Exception` and exits 3 before the service runs.
        // The child still gets its own directory: it travels in SKIPPARR_JOB_CWD.
        cwd: tmpdir(),
        stdio,
        env: merged,
        windowsHide: true,
      },
    );
  };
}
