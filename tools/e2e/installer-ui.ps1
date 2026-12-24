# Tests the installer's messages (install, update, add to Chrome, uninstall,
# cancel and error paths) in a custom folder. The program runs on a hidden
# desktop of its own: nothing shows on the user's screen, and --no-chrome
# leaves Chrome and the clipboard alone. Each message is read and answered
# by rules (regex => ok | cancel | yes | no | wait). On a hidden desktop, the
# third and later messages of any program take about 2 s to appear: that is
# the desktop, not the installer.
#   pwsh tools/e2e/installer-ui.ps1 [-Setup release\AdBlocker-Setup-<version>.exe] [-Dir <test folder>]
param(
    [string]$Setup = (Get-ChildItem (Join-Path $PSScriptRoot '..\..\release\AdBlocker-Setup-*.exe') | Sort-Object LastWriteTime | Select-Object -Last 1).FullName,
    [string]$Dir = (Join-Path ([IO.Path]::GetTempPath()) 'adblocker-installer-ui-test')
)
$ErrorActionPreference = 'Stop'
$root = Resolve-Path (Join-Path $PSScriptRoot '..\..')

Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;

public static class HiddenDesktop {
    delegate bool EnumProc(IntPtr hwnd, IntPtr l);
    [DllImport("user32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    static extern IntPtr CreateDesktopW(string name, IntPtr dev, IntPtr mode, uint flags, uint access, IntPtr sa);
    [DllImport("user32.dll")] static extern bool CloseDesktop(IntPtr h);
    [DllImport("user32.dll", SetLastError = true)] static extern bool SetThreadDesktop(IntPtr h);
    [DllImport("user32.dll")] static extern bool EnumDesktopWindows(IntPtr h, EnumProc f, IntPtr l);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassNameW(IntPtr h, StringBuilder s, int n);
    [DllImport("user32.dll")] static extern IntPtr GetDlgItem(IntPtr h, int id);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
    [DllImport("user32.dll")] static extern bool PostMessageW(IntPtr h, uint msg, IntPtr w, IntPtr l);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    static extern IntPtr SendMessageTimeoutW(IntPtr h, uint msg, IntPtr w, StringBuilder l, uint flags, uint ms, out IntPtr result);

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    struct STARTUPINFO {
        public int cb; public string lpReserved; public string lpDesktop; public string lpTitle;
        public int dwX, dwY, dwXSize, dwYSize, dwXCountChars, dwYCountChars, dwFillAttribute, dwFlags;
        public short wShowWindow, cbReserved2; public IntPtr lpReserved2, hStdInput, hStdOutput, hStdError;
    }
    [StructLayout(LayoutKind.Sequential)]
    struct PROCESS_INFORMATION { public IntPtr hProcess, hThread; public int dwProcessId, dwThreadId; }
    [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    static extern bool CreateProcessW(string app, StringBuilder cmd, IntPtr pa, IntPtr ta, bool inherit, uint flags,
        IntPtr env, string cwd, ref STARTUPINFO si, out PROCESS_INFORMATION pi);
    [DllImport("kernel32.dll")] static extern uint WaitForSingleObject(IntPtr h, uint ms);
    [DllImport("kernel32.dll")] static extern bool GetExitCodeProcess(IntPtr h, out uint code);
    [DllImport("kernel32.dll")] static extern bool TerminateProcess(IntPtr h, uint code);
    [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);

    // Returns the transcript; its last line is "exit <code>".
    public static string Run(string commandLine, string[] rules, int timeoutSec) {
        var log = new StringBuilder();
        string name = "AdBlockerTest" + Process.GetCurrentProcess().Id;
        IntPtr desk = CreateDesktopW(name, IntPtr.Zero, IntPtr.Zero, 0, 0x10000000 /* GENERIC_ALL */, IntPtr.Zero);
        if (desk == IntPtr.Zero) { return "CreateDesktop failed: " + Marshal.GetLastWin32Error(); }
        var t = new Thread(() => {
            if (!SetThreadDesktop(desk)) { log.AppendLine("SetThreadDesktop failed: " + Marshal.GetLastWin32Error()); return; }
            var si = new STARTUPINFO();
            si.cb = Marshal.SizeOf(si);
            si.lpDesktop = "WinSta0\\" + name;
            PROCESS_INFORMATION pi;
            if (!CreateProcessW(null, new StringBuilder(commandLine), IntPtr.Zero, IntPtr.Zero, false, 0, IntPtr.Zero, null, ref si, out pi)) {
                log.AppendLine("CreateProcess failed: " + Marshal.GetLastWin32Error());
                return;
            }
            var open = new Dictionary<IntPtr, string>();
            var answered = new HashSet<IntPtr>();
            var sw = Stopwatch.StartNew();
            while (true) {
                bool exited = WaitForSingleObject(pi.hProcess, 100) == 0;
                var now = new Dictionary<IntPtr, string>();
                EnumDesktopWindows(desk, (h, l) => {
                    var cls = new StringBuilder(64);
                    GetClassNameW(h, cls, 64);
                    uint pid;
                    GetWindowThreadProcessId(h, out pid);
                    if (cls.ToString() == "#32770" && IsWindowVisible(h) && pid == (uint)pi.dwProcessId) {
                        var text = new StringBuilder(4096);
                        IntPtr st = GetDlgItem(h, 0xFFFF), r;
                        if (st != IntPtr.Zero) { SendMessageTimeoutW(st, 0x000D /* WM_GETTEXT */, (IntPtr)4096, text, 2, 1000, out r); }
                        now[h] = text.ToString().Replace("\r", "").Replace("\n", " | ");
                    }
                    return true;
                }, IntPtr.Zero);
                foreach (var kv in open) {
                    if (!now.ContainsKey(kv.Key)) {
                        log.AppendLine(string.Format("[{0,5:0.0}s] closed: {1}", sw.Elapsed.TotalSeconds, kv.Value.Length > 40 ? kv.Value.Substring(0, 40) : kv.Value));
                    }
                }
                foreach (var kv in now) {
                    if (answered.Contains(kv.Key)) { continue; }
                    answered.Add(kv.Key);
                    string action = "(no rule)";
                    foreach (var rule in rules) {
                        var p = rule.Split(new[] { "=>" }, 2, StringSplitOptions.None);
                        if (Regex.IsMatch(kv.Value, p[0])) { action = p[1]; break; }
                    }
                    log.AppendLine(string.Format("[{0,5:0.0}s] shown: {1}  => {2}", sw.Elapsed.TotalSeconds, kv.Value, action));
                    // A box with only OK gives that button the id IDCANCEL (2), not IDOK (1).
                    int id = action == "ok" ? (GetDlgItem(kv.Key, 1) != IntPtr.Zero ? 1 : 2)
                        : action == "cancel" ? 2 : action == "yes" ? 6 : action == "no" ? 7 : 0;
                    if (id != 0) { Thread.Sleep(300); PostMessageW(kv.Key, 0x0111 /* WM_COMMAND */, (IntPtr)id, IntPtr.Zero); }
                }
                open = now;
                if (exited) { break; }
                if (sw.Elapsed.TotalSeconds > timeoutSec) { log.AppendLine("TIMEOUT"); TerminateProcess(pi.hProcess, 99); }
            }
            uint code;
            GetExitCodeProcess(pi.hProcess, out code);
            log.AppendLine(string.Format("[{0,5:0.0}s] exit {1}", sw.Elapsed.TotalSeconds, code));
            CloseHandle(pi.hProcess);
            CloseHandle(pi.hThread);
        });
        t.Start();
        t.Join();
        CloseDesktop(desk);
        return log.ToString();
    }
}
'@

$failures = 0
function Test-Step([string]$name, [string]$cmd, [string[]]$rules, [int]$expectExit, [scriptblock]$check, [string[]]$mustShow = @()) {
    $out = [HiddenDesktop]::Run($cmd, $rules, 120)
    Write-Host "== $name"
    Write-Host ($out.TrimEnd() -replace '(?m)^', '   ')
    $problems = @()
    if ($out -notmatch "exit $expectExit\s*$") { $problems += "expected exit $expectExit" }
    if ($out -match '\(no rule\)|TIMEOUT|failed:') { $problems += 'unexpected message, timeout or harness failure' }
    foreach ($m in $mustShow) { if ($out -notmatch "shown: $m") { $problems += "not shown: $m" } }
    if ($check) { $c = & $check; if ($c) { $problems += $c } }
    if ($problems) { Write-Host "   FAIL: $($problems -join '; ')" -ForegroundColor Red; $script:failures++ } else { Write-Host '   ok' -ForegroundColor Green }
}

if (Test-Path $Dir) { Remove-Item -LiteralPath $Dir -Recurse -Force }
$exe = Join-Path $Dir 'AdBlocker.exe'
Write-Host "setup: $Setup`ntest folder: $Dir"

Test-Step 'setup, cancelled' "`"$Setup`" --no-chrome `"--install-dir=$Dir`"" @('^Install AdBlocker=>cancel') 0 {
    if (Test-Path $Dir) { 'installed anyway' } } @('Install AdBlocker')

Test-Step 'setup' "`"$Setup`" --no-chrome `"--install-dir=$Dir`"" @(
    '^Install AdBlocker=>ok', '^Installing AdBlocker=>wait', '^AdBlocker is installed=>ok', '^Add AdBlocker to Chrome=>ok') 0 {
    if (-not (Test-Path "$Dir\extension\manifest.json")) { 'extension missing' }
    if (-not (Test-Path "$Dir\runtime\node.exe")) { 'node.exe missing' } } @('Install AdBlocker', 'AdBlocker is installed', 'Add AdBlocker to Chrome')

Test-Step 'add to Chrome (Start menu)' "`"$exe`" --add-to-chrome --no-chrome" @('^Add AdBlocker to Chrome=>ok') 0 $null @('Add AdBlocker to Chrome')

# An offline update: the lists from this repo's cache
$cache = Join-Path $root '.cache\lists'
New-Item -ItemType Directory -Force "$Dir\updater\.cache" | Out-Null
Copy-Item -Recurse -Force $cache "$Dir\updater\.cache\"
$before = Get-Content "$Dir\extension\build-info.json" -Raw
Test-Step 'update (Start menu), offline' "`"$exe`" --update --show --offline" @('^Updating the filter lists=>wait', '^The filter lists are up to date=>ok') 0 {
    if ((Get-Content "$Dir\extension\build-info.json" -Raw) -eq $before) { 'extension not rebuilt' } } @('Updating the filter lists', 'The filter lists are up to date')

Rename-Item "$Dir\runtime\node.exe" 'node.exe.hidden'
Test-Step 'update, Node.js missing' "`"$exe`" --update --show" @('^Updating the filter lists=>wait', 'not installed in=>ok') 1 $null @('.*not installed in')
Rename-Item "$Dir\runtime\node.exe.hidden" 'node.exe'

Test-Step 'uninstall, cancelled' "`"$exe`" --uninstall --no-chrome" @('^Remove AdBlocker=>no') 0 {
    if (-not (Test-Path "$Dir\extension\manifest.json")) { 'removed anyway' } } @('Remove AdBlocker')

Test-Step 'uninstall' "`"$exe`" --uninstall --no-chrome" @('^Remove AdBlocker=>yes', '^AdBlocker is removed=>ok') 0 {
    Start-Sleep -Seconds 4
    if (Test-Path $Dir) { "left: $((Get-ChildItem -Force $Dir).Name -join ', ')" } } @('Remove AdBlocker', 'AdBlocker is removed')

if ($failures) { Write-Host "$failures step(s) failed" -ForegroundColor Red; exit 1 }
Write-Host 'all steps passed' -ForegroundColor Green
