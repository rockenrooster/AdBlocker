//! AdBlocker for Windows: installs the Chrome extension for the current user
//! (no administrator rights), with its filter-list updater and a Node.js
//! runtime, then serves as the updater, the "Add to Chrome" helper and the
//! uninstaller.
//!
//!   AdBlocker-Setup-<version>.exe         install (asks first)
//!   AdBlocker.exe [--add-to-chrome]       shows how to add it in Chrome (Chrome requires the user's click)
//!   AdBlocker.exe --update [--show]       refreshes the filter lists at the lowest priority; silent
//!                                         (update.log) unless --show
//!   AdBlocker.exe --uninstall [--quiet]   removes it
//!
//! Testing: --quiet (no messages), --install-dir=<folder>, --no-chrome (Chrome
//! and the clipboard are left alone), --offline, --task / --no-task. A folder
//! other than the default one gets no Start menu entries, Settings entry or
//! scheduled task, and its uninstall touches none of those. Every run logs a
//! line in %TEMP%\AdBlocker-setup.log.
//!
//! The setup exe embeds the payload (a zip, from tools/package-installer.mjs);
//! the installed AdBlocker.exe is the same program without it.
#![windows_subsystem = "windows"]

use std::collections::HashSet;
use std::env;
use std::fs;
use std::io::{self, Read, Write};
use std::os::windows::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::{Command, ExitCode, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::thread;
use std::time::{SystemTime, UNIX_EPOCH};

use windows_sys::Win32::Foundation::{BOOL, HWND, LPARAM};
use windows_sys::Win32::System::Threading::{
    GetCurrentProcess, GetCurrentThreadId, SetPriorityClass, CREATE_NO_WINDOW, DETACHED_PROCESS,
    IDLE_PRIORITY_CLASS, PROCESS_MODE_BACKGROUND_BEGIN,
};
use windows_sys::Win32::System::LibraryLoader::GetModuleHandleW;
use windows_sys::Win32::UI::WindowsAndMessaging::{
    EnumThreadWindows, GetClassNameW, KillTimer, MessageBoxIndirectW, PostMessageW, SetTimer, IDOK, IDYES, MB_ICONERROR,
    MB_ICONINFORMATION, MB_ICONMASK, MB_ICONQUESTION, MB_OK, MB_OKCANCEL, MB_SETFOREGROUND, MB_USERICON, MB_YESNO,
    MSGBOXPARAMSW, WM_CLOSE,
};

static PAYLOAD: &[u8] = include_bytes!(env!("ADBLOCKER_PAYLOAD"));
const VERSION: &str = env!("ADBLOCKER_VERSION");
const TASK: &str = "AdBlocker filter lists";
const UNINSTALL_KEY: &str = r"HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\AdBlocker";
const INFO: u32 = MB_OK | MB_ICONINFORMATION;

fn main() -> ExitCode {
    let args: Vec<String> = env::args().skip(1).collect();
    let has = |f: &str| args.iter().any(|a| a == f);
    let mode = if has("--update") {
        "update"
    } else if has("--uninstall") {
        "uninstall"
    } else if has("--add-to-chrome") || PAYLOAD.is_empty() {
        "add-to-chrome"
    } else {
        "setup"
    };
    let result = Options::from(&args).and_then(|o| {
        let r = match mode {
            "update" if o.ui => update_shown(&o),
            "update" => update(&o),
            "uninstall" => uninstall(&o),
            "add-to-chrome" => add_to_chrome(&o).map(|_| "shown".into()),
            _ => setup(&o),
        };
        r.map_err(|e| (e, o.ui))
    });
    match result {
        Ok(done) => {
            note(&format!("{mode}: {done}"));
            ExitCode::SUCCESS
        }
        Err((e, ui)) => {
            note(&format!("{mode} FAILED: {e}"));
            if ui {
                msg(&e, MB_OK | MB_ICONERROR);
            }
            ExitCode::FAILURE
        }
    }
}

#[derive(Clone)]
struct Options {
    dir: PathBuf,
    ui: bool,     // messages (not with --quiet, nor for the silent scheduled update)
    system: bool, // the default folder: Start menu entries, Settings entry, scheduled task
    task: Option<bool>,
    chrome: bool,
    offline: bool,
}

impl Options {
    fn from(args: &[String]) -> Result<Options, (String, bool)> {
        let has = |f: &str| args.iter().any(|a| a == f);
        let ui = !has("--quiet") && !(has("--update") && !has("--show"));
        let default = default_dir().ok_or_else(|| ("Windows didn't say where your programs go (LOCALAPPDATA).".to_string(), ui))?;
        let custom = args.iter().find_map(|a| a.strip_prefix("--install-dir=")).filter(|d| !d.is_empty());
        let dir = match custom {
            Some(d) => std::path::absolute(d).map_err(|e| (format!("{d}: {e}"), ui))?,
            None if PAYLOAD.is_empty() => exe_dir().unwrap_or_else(|| default.clone()),
            None => default.clone(),
        };
        let system = same_path(&dir, &default);
        Ok(Options {
            ui,
            task: if !system || has("--no-task") { Some(false) } else if has("--task") { Some(true) } else { None },
            chrome: !has("--no-chrome"),
            offline: has("--offline"),
            system,
            dir,
        })
    }
}

// ---------------------------------------------------------------------------
// Setup

fn setup(o: &Options) -> Result<String, String> {
    if o.ui {
        let ask = format!(
            "Install AdBlocker {VERSION}?\n\nIt goes in {}, with Start menu entries and an uninstaller in \
             Windows Settings (Apps). No administrator rights are needed.\n\nChrome then needs a few clicks from \
             you to add it; you'll be shown how.",
            o.dir.display()
        );
        if msg(&ask, MB_OKCANCEL | MB_ICONQUESTION) != IDOK {
            return Ok("cancelled".into());
        }
    }
    let task = match o.task {
        Some(t) => t,
        None if task_exists() => true, // installed before, with daily updates: keep them
        None => {
            o.ui && msg(
                "Keep AdBlocker's filter lists up to date automatically?\n\nOnce a day, at the lowest priority, \
                 AdBlocker downloads the latest filter lists; Chrome then switches to them by itself when you're not \
                 using it. Recommended: sites change their ads often.\n\nYou can also update by hand from the Start \
                 menu (Update AdBlocker filter lists).",
                MB_YESNO | MB_ICONQUESTION,
            ) == IDYES
        }
    };
    let (dir, system) = (o.dir.clone(), o.system);
    let install = move || -> Result<(), String> {
        extract(&dir)?;
        let exe = dir.join("AdBlocker.exe");
        if system {
            shortcuts(&dir, &exe)?;
            register(&dir, &exe)?;
            if task {
                schedule(&exe)?;
            } else {
                unschedule();
            }
        }
        Ok(())
    };
    if o.ui {
        busy("Installing AdBlocker...\n\nThis message closes by itself when it's done.", install)?;
    } else {
        install()?;
    }
    if o.ui {
        if chrome_has(&o.dir.join("extension")) {
            msg(
                "AdBlocker is updated.\n\nChrome already has it from this folder: it switches to the new version by \
                 itself, within 30 minutes, when you're not using it.",
                INFO,
            );
        } else {
            msg("AdBlocker is installed.\n\nOne step is left, in Chrome: press OK to see how.", INFO);
            add_to_chrome(o)?;
        }
    }
    Ok(format!("installed in {}{}", o.dir.display(), if task { ", daily list updates" } else { "" }))
}

/// Unpacks the payload. An older version is replaced in place: Chrome keeps
/// the extension loaded from the same folder, and the compiled rules
/// (extension\_metadata), the lists cache (updater\.cache) and logs are kept.
/// The build marker is written last: the extension reloads itself once it
/// sees a new one.
fn extract(dir: &Path) -> Result<(), String> {
    let mut zip = zip::ZipArchive::new(io::Cursor::new(PAYLOAD)).map_err(|e| format!("installer payload: {e}"))?;
    fs::create_dir_all(dir).map_err(|e| format!("{}: {e}", dir.display()))?;
    let marker = Path::new("extension").join("build-info.json");
    let mut written = HashSet::new();
    let mut last = None;
    for i in 0..zip.len() {
        let mut entry = zip.by_index(i).map_err(|e| format!("installer payload: {e}"))?;
        let Some(rel) = entry.enclosed_name() else { continue };
        let out = rel.components().fold(dir.to_path_buf(), |p, c| p.join(c));
        if entry.is_dir() {
            fs::create_dir_all(&out).map_err(|e| format!("{}: {e}", out.display()))?;
            continue;
        }
        let mut data = Vec::with_capacity(entry.size() as usize);
        entry.read_to_end(&mut data).map_err(|e| format!("installer payload: {e}"))?;
        if rel == marker {
            last = Some((out, data));
            continue;
        }
        write_file(&out, &data)?;
        written.insert(out);
    }
    for sub in ["extension", "updater", "runtime", "licenses"] {
        remove_stale(&dir.join(sub), &written);
    }
    if let Some((out, data)) = last {
        write_file(&out, &data)?;
    }
    Ok(())
}

fn write_file(path: &Path, data: &[u8]) -> Result<(), String> {
    if let Some(p) = path.parent() {
        fs::create_dir_all(p).map_err(|e| format!("{}: {e}", p.display()))?;
    }
    if fs::read(path).map(|old| old == data).unwrap_or(false) {
        return Ok(()); // unchanged
    }
    if let Err(e) = fs::write(path, data) {
        // In use (a running exe): move it aside, then write the new one.
        let mut aside = path.as_os_str().to_owned();
        aside.push(".old");
        let aside = PathBuf::from(aside);
        let _ = fs::remove_file(&aside);
        fs::rename(path, &aside).map_err(|_| format!("{}: {e}", path.display()))?;
        fs::write(path, data).map_err(|e| format!("{}: {e}", path.display()))?;
    }
    Ok(())
}

fn remove_stale(root: &Path, keep: &HashSet<PathBuf>) {
    let Ok(entries) = fs::read_dir(root) else { return };
    for e in entries.flatten() {
        let p = e.path();
        let name = e.file_name().to_string_lossy().to_lowercase();
        if p.is_dir() {
            if name == "_metadata" || name == ".cache" {
                continue;
            }
            remove_stale(&p, keep);
            let _ = fs::remove_dir(&p); // only when empty
        } else if !keep.contains(&p) && !name.ends_with(".log") {
            let _ = fs::remove_file(&p);
        }
    }
}

fn shortcuts(dir: &Path, exe: &Path) -> Result<(), String> {
    let menu = start_menu().ok_or("Windows didn't say where your Start menu is (APPDATA).")?;
    let s = format!(
        "$ErrorActionPreference = 'Stop'\n\
         $w = New-Object -ComObject WScript.Shell\n\
         $d = {menu}\n\
         New-Item -ItemType Directory -Force -Path $d | Out-Null\n\
         function L($name, $a, $desc) {{\n\
           $s = $w.CreateShortcut((Join-Path $d \"$name.lnk\"))\n\
           $s.TargetPath = {exe}; $s.Arguments = $a; $s.WorkingDirectory = {dir}\n\
           $s.IconLocation = {exe} + ',0'; $s.Description = $desc; $s.Save()\n\
         }}\n\
         L 'Add AdBlocker to Chrome' '--add-to-chrome' 'Shows how to add AdBlocker in Chrome'\n\
         L 'Update AdBlocker filter lists' '--update --show' 'Downloads the latest filter lists'\n\
         L 'Uninstall AdBlocker' '--uninstall' 'Removes AdBlocker from this computer'\n",
        menu = ps_quote(&menu.display().to_string()),
        exe = ps_quote(&exe.display().to_string()),
        dir = ps_quote(&dir.display().to_string()),
    );
    powershell(&s).map(|_| ())
}

fn register(dir: &Path, exe: &Path) -> Result<(), String> {
    let kb = folder_size(dir) / 1024;
    let e = exe.display().to_string();
    let s = format!(
        "$ErrorActionPreference = 'Stop'\n\
         $k = {key}\n\
         New-Item -Path $k -Force | Out-Null\n\
         $v = @{{ DisplayName = 'AdBlocker'; DisplayVersion = {ver}; Publisher = 'AdBlocker'; InstallLocation = {dir};\n\
                 DisplayIcon = {icon}; UninstallString = {un}; QuietUninstallString = {unq};\n\
                 InstallDate = (Get-Date -Format 'yyyyMMdd'); Comments = 'Ad blocker for Chrome' }}\n\
         foreach ($n in $v.Keys) {{ Set-ItemProperty -Path $k -Name $n -Value $v[$n] }}\n\
         foreach ($n in 'NoModify','NoRepair') {{ New-ItemProperty -Path $k -Name $n -Value 1 -PropertyType DWord -Force | Out-Null }}\n\
         New-ItemProperty -Path $k -Name EstimatedSize -Value {kb} -PropertyType DWord -Force | Out-Null\n",
        key = ps_quote(UNINSTALL_KEY),
        ver = ps_quote(VERSION),
        dir = ps_quote(&dir.display().to_string()),
        icon = ps_quote(&format!("{e},0")),
        un = ps_quote(&format!("\"{e}\" --uninstall")),
        unq = ps_quote(&format!("\"{e}\" --uninstall --quiet")),
    );
    powershell(&s).map(|_| ())
}

/// A daily task of this user (no administrator rights), at the lowest
/// priority; it runs later when the computer was off at the time.
fn schedule(exe: &Path) -> Result<(), String> {
    let s = format!(
        "$ErrorActionPreference = 'Stop'\n\
         $a = New-ScheduledTaskAction -Execute {exe} -Argument '--update'\n\
         $t = New-ScheduledTaskTrigger -Daily -At '12:17'\n\
         $s = New-ScheduledTaskSettingsSet -StartWhenAvailable -Priority 9 -MultipleInstances IgnoreNew \
              -ExecutionTimeLimit (New-TimeSpan -Minutes 30) -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries\n\
         $p = New-ScheduledTaskPrincipal -UserId ([System.Security.Principal.WindowsIdentity]::GetCurrent().Name) \
              -LogonType Interactive -RunLevel Limited\n\
         Register-ScheduledTask -TaskName {task} -Action $a -Trigger $t -Settings $s -Principal $p \
              -Description 'Downloads the latest filter lists for the AdBlocker Chrome extension' -Force | Out-Null\n",
        exe = ps_quote(&exe.display().to_string()),
        task = ps_quote(TASK),
    );
    powershell(&s).map(|_| ())
}

fn unschedule() {
    if task_exists() {
        let _ = powershell(&format!("Unregister-ScheduledTask -TaskName {} -Confirm:$false", ps_quote(TASK)));
    }
}

fn task_exists() -> bool {
    Command::new("schtasks.exe")
        .args(["/query", "/tn", TASK])
        .creation_flags(CREATE_NO_WINDOW)
        .output()
        .map(|o| o.status.success())
        .unwrap_or(false)
}

// ---------------------------------------------------------------------------
// Add to Chrome, update, uninstall

fn add_to_chrome(o: &Options) -> Result<(), String> {
    let ext = o.dir.join("extension");
    if !ext.join("manifest.json").exists() {
        return Err(format!("AdBlocker is not installed in {}: run its setup again.", o.dir.display()));
    }
    if chrome_has(&ext) {
        msg(
            &format!(
                "Chrome already has AdBlocker, from {}: nothing to do.\n\nTo see it, type chrome://extensions in \
                 Chrome's address bar.",
                ext.display()
            ),
            INFO,
        );
        return Ok(());
    }
    let page = o.dir.join("add-to-chrome.html");
    if let Some(c) = chrome().filter(|_| o.chrome && page.exists()) {
        // The steps, in a Chrome tab which stays open (Chrome doesn't open chrome:// addresses for programs).
        return Command::new(c).arg(file_url(&page)).spawn().map(|_| ()).map_err(|e| format!("Chrome could not start: {e}"));
    }
    if o.chrome {
        let _ = powershell(&format!("Set-Clipboard -Value {}", ps_quote(&ext.display().to_string())));
    }
    msg(
        &format!(
            "Add AdBlocker to Chrome (Chrome asks you to do this yourself):\n\n\
             1. In Chrome, type chrome://extensions in the address bar and press Enter.\n\
             2. Turn on Developer mode (top right).\n\
             3. Click Load unpacked, press Ctrl+V, then click Select Folder.\n\n\
             The folder is on your clipboard:\n{}",
            ext.display()
        ),
        INFO,
    );
    Ok(())
}

/// file:///C:/... with everything but plain characters percent-encoded.
fn file_url(p: &Path) -> String {
    let mut url = String::from("file:///");
    for b in p.to_string_lossy().replace('\\', "/").bytes() {
        if b.is_ascii_alphanumeric() || b"/:-_.~".contains(&b) {
            url.push(b as char);
        } else {
            url += &format!("%{b:02X}");
        }
    }
    url
}

/// Refreshes the filter lists and rebuilds the extension in place, silently
/// (the scheduled task). A background program: lowest CPU,
/// I/O and memory priority, which Node.js inherits.
fn update(o: &Options) -> Result<String, String> {
    lower_priority();
    let updater = o.dir.join("updater");
    let node = o.dir.join("runtime").join("node.exe");
    if !node.exists() {
        return Err(format!("AdBlocker is not installed in {}: run its setup again.", o.dir.display()));
    }
    let mut cmd = Command::new(node);
    cmd.arg(updater.join("tools").join("update.mjs"))
        .arg("--background")
        .arg(format!("--target={}", o.dir.join("extension").display()));
    if o.offline {
        cmd.arg("--offline");
    }
    let out = cmd
        .current_dir(&updater)
        .creation_flags(CREATE_NO_WINDOW)
        .output()
        .map_err(|e| format!("AdBlocker's Node.js could not start: {e}"))?;
    let text = format!("{}{}", String::from_utf8_lossy(&out.stdout), String::from_utf8_lossy(&out.stderr));
    let ok = out.status.success();
    log(&updater.join("update.log"), &format!("{} {}\n{}\n", now_utc(), if ok { "ok" } else { "FAILED" }, text.trim()));
    if ok {
        Ok("lists updated".into())
    } else {
        Err(format!("Updating the filter lists failed:\n\n{}", tail(&text, 900)))
    }
}

/// The update from the Start menu: a message while it runs, which closes by
/// itself, then the result.
fn update_shown(o: &Options) -> Result<String, String> {
    lower_priority();
    let quiet = Options { ui: false, ..o.clone() };
    let r = busy(
        "Updating the filter lists...\n\nThis takes about a minute. This message closes by itself when it's done.",
        move || update(&quiet),
    );
    if r.is_ok() {
        msg(
            "The filter lists are up to date.\n\nChrome switches AdBlocker to them by itself, within 30 minutes, when \
             you're not using it.",
            INFO,
        );
    }
    r
}

static WORK_DONE: AtomicBool = AtomicBool::new(false);

/// Runs `work` in another thread while a message says so; the message closes
/// by itself when the work is done (or when the user closes it: the work goes
/// on). Only this thread touches windows: a timer in the message's own loop
/// closes it.
fn busy<T: Send + 'static>(text: &str, work: impl FnOnce() -> T + Send + 'static) -> T {
    unsafe extern "system" fn tick(_: HWND, _: u32, timer: usize, _: u32) {
        if WORK_DONE.load(Ordering::SeqCst) && close_message_boxes() > 0 {
            KillTimer(std::ptr::null_mut(), timer);
        }
    }
    WORK_DONE.store(false, Ordering::SeqCst);
    let worker = thread::spawn(move || {
        let r = work();
        WORK_DONE.store(true, Ordering::SeqCst);
        r
    });
    // SAFETY: a timer of this thread; its callback runs in the message's loop, in this thread.
    let timer = unsafe { SetTimer(std::ptr::null_mut(), 0, 100, Some(tick)) };
    msg(text, INFO);
    // SAFETY: the timer made above (killing it twice does no harm).
    unsafe { KillTimer(std::ptr::null_mut(), timer) };
    worker.join().unwrap_or_else(|e| std::panic::resume_unwind(e))
}

/// Asks this thread's open messages to close; returns how many there were.
fn close_message_boxes() -> usize {
    unsafe extern "system" fn close(hwnd: HWND, count: LPARAM) -> BOOL {
        let mut class = [0u16; 16];
        let n = GetClassNameW(hwnd, class.as_mut_ptr(), class.len() as i32);
        if String::from_utf16_lossy(&class[..n.max(0) as usize]) == "#32770" {
            PostMessageW(hwnd, WM_CLOSE, 0, 0);
            *(count as *mut usize) += 1;
        }
        1
    }
    let mut count = 0usize;
    // SAFETY: the callback reads the class name of, and posts a message to, the windows given to it, and counts
    // in `count`, which outlives the call.
    unsafe { EnumThreadWindows(GetCurrentThreadId(), Some(close), &mut count as *mut usize as LPARAM) };
    count
}

fn uninstall(o: &Options) -> Result<String, String> {
    if o.ui && msg("Remove AdBlocker from this computer?", MB_YESNO | MB_ICONQUESTION) != IDYES {
        return Ok("cancelled".into());
    }
    let _ = env::set_current_dir(env::temp_dir()); // not holding the folder
    let in_chrome = o.chrome && chrome_has(&o.dir.join("extension"));
    if o.system {
        unschedule();
        if let Some(menu) = start_menu() {
            let _ = fs::remove_dir_all(menu);
        }
        let _ = powershell(&format!("Remove-Item -Path {} -Recurse -Force -ErrorAction SilentlyContinue", ps_quote(UNINSTALL_KEY)));
    }
    // Only what setup put there: the folder itself goes when nothing else is left in it.
    let mut left = Vec::new();
    for sub in ["extension", "updater", "runtime", "licenses"] {
        let p = o.dir.join(sub);
        if p.exists() && fs::remove_dir_all(&p).is_err() {
            left.push(p.display().to_string());
        }
    }
    let _ = fs::remove_file(o.dir.join("add-to-chrome.html"));
    let exe = o.dir.join("AdBlocker.exe");
    let running = env::current_exe().map(|m| same_path(&m, &exe)).unwrap_or(false);
    if !running {
        let _ = fs::remove_file(&exe);
        let _ = fs::remove_file(o.dir.join("AdBlocker.exe.old"));
        let _ = fs::remove_dir(&o.dir);
    }
    if o.ui {
        let mut text = String::from("AdBlocker is removed from this computer.");
        if !left.is_empty() {
            text += &format!("\n\nSome files are in use and stay until you close Chrome:\n{}", left.join("\n"));
        }
        if in_chrome {
            text += "\n\nRemove it from Chrome too: type chrome://extensions in Chrome's address bar, then click \
                     Remove on AdBlocker.";
        }
        msg(&text, INFO);
    }
    if running {
        // A program can't delete itself: a hidden cmd does once this one has exited.
        let d = o.dir.display();
        Command::new("cmd.exe")
            .raw_arg(format!(
                "/c ping 127.0.0.1 -n 3 >nul & del /f /q \"{d}\\AdBlocker.exe\" \"{d}\\AdBlocker.exe.old\" & rmdir \"{d}\""
            ))
            .current_dir(env::temp_dir())
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .creation_flags(CREATE_NO_WINDOW | DETACHED_PROCESS)
            .spawn()
            .map_err(|e| format!("removing {}: {e}", exe.display()))?;
    }
    Ok(if left.is_empty() { format!("removed {}", o.dir.display()) } else { format!("left {}", left.join(", ")) })
}

// ---------------------------------------------------------------------------
// Helpers

fn lower_priority() {
    // SAFETY: the pseudo-handle of this process; a failed call leaves the priority as it was.
    unsafe {
        let me = GetCurrentProcess();
        SetPriorityClass(me, PROCESS_MODE_BACKGROUND_BEGIN); // I/O and memory: very low
        SetPriorityClass(me, IDLE_PRIORITY_CLASS);
    }
}

/// A message with AdBlocker's icon (and no system sound); errors keep the
/// standard error icon and sound.
fn msg(text: &str, style: u32) -> i32 {
    let text: Vec<u16> = text.encode_utf16().chain(Some(0)).collect();
    let caption: Vec<u16> = "AdBlocker".encode_utf16().chain(Some(0)).collect();
    let icon = style & MB_ICONMASK;
    let style = if icon == MB_ICONERROR { style } else { (style & !MB_ICONMASK) | MB_USERICON };
    let params = MSGBOXPARAMSW {
        cbSize: std::mem::size_of::<MSGBOXPARAMSW>() as u32,
        hwndOwner: std::ptr::null_mut(),
        // SAFETY: null asks for this exe's module handle.
        hInstance: unsafe { GetModuleHandleW(std::ptr::null()) },
        lpszText: text.as_ptr(),
        lpszCaption: caption.as_ptr(),
        dwStyle: style | MB_SETFOREGROUND,
        lpszIcon: 1 as *const u16, // MAKEINTRESOURCE(1): the exe's icon (build.rs)
        dwContextHelpId: 0,
        lpfnMsgBoxCallback: None,
        dwLanguageId: 0,
    };
    // SAFETY: the strings are null-terminated UTF-16 and outlive the call.
    unsafe { MessageBoxIndirectW(&params) }
}

fn powershell(script: &str) -> Result<String, String> {
    let out = Command::new("powershell.exe")
        .args(["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", script])
        .creation_flags(CREATE_NO_WINDOW)
        .output()
        .map_err(|e| format!("PowerShell: {e}"))?;
    if out.status.success() {
        Ok(String::from_utf8_lossy(&out.stdout).into_owned())
    } else {
        Err(format!("PowerShell: {}", String::from_utf8_lossy(&out.stderr).trim()))
    }
}

fn ps_quote(s: &str) -> String {
    format!("'{}'", s.replace('\'', "''"))
}

/// A folder of this user: the variable, else under the profile; never relative.
fn known(var: &str, under_profile: &str) -> Option<PathBuf> {
    let set = |v: &str| env::var_os(v).filter(|x| !x.is_empty()).map(PathBuf::from);
    set(var).or_else(|| set("USERPROFILE").map(|p| p.join(under_profile))).filter(|p| p.is_absolute())
}

fn default_dir() -> Option<PathBuf> {
    known("LOCALAPPDATA", r"AppData\Local").map(|p| p.join(r"Programs\AdBlocker"))
}

fn start_menu() -> Option<PathBuf> {
    known("APPDATA", r"AppData\Roaming").map(|p| p.join(r"Microsoft\Windows\Start Menu\Programs\AdBlocker"))
}

fn exe_dir() -> Option<PathBuf> {
    env::current_exe().ok()?.parent().map(Path::to_path_buf)
}

fn same_path(a: &Path, b: &Path) -> bool {
    let norm = |p: &Path| p.to_string_lossy().trim_end_matches('\\').to_lowercase();
    norm(a) == norm(b)
}

fn chrome() -> Option<PathBuf> {
    ["ProgramFiles", "ProgramFiles(x86)", "LOCALAPPDATA"].iter().find_map(|var| {
        let p = PathBuf::from(env::var_os(var)?).join(r"Google\Chrome\Application\chrome.exe");
        p.exists().then_some(p)
    })
}

/// Whether a Chrome profile of this user has an extension loaded from `ext`
/// (its path, as Chrome writes it in the profile's preferences).
fn chrome_has(ext: &Path) -> bool {
    let Some(data) = known("LOCALAPPDATA", r"AppData\Local").map(|p| p.join(r"Google\Chrome\User Data")) else {
        return false;
    };
    let needle = format!("\"{}\"", ext.display().to_string().replace('\\', "\\\\")).to_lowercase();
    let Ok(profiles) = fs::read_dir(data) else { return false };
    profiles.flatten().any(|p| {
        ["Secure Preferences", "Preferences"].iter().any(|f| {
            fs::read(p.path().join(f)).map(|b| String::from_utf8_lossy(&b).to_lowercase().contains(&needle)).unwrap_or(false)
        })
    })
}

fn folder_size(dir: &Path) -> u64 {
    fs::read_dir(dir)
        .map(|it| {
            it.flatten()
                .map(|e| {
                    let p = e.path();
                    if p.is_dir() { folder_size(&p) } else { e.metadata().map(|m| m.len()).unwrap_or(0) }
                })
                .sum()
        })
        .unwrap_or(0)
}

fn log(file: &Path, text: &str) {
    if fs::metadata(file).map(|m| m.len() > 256 * 1024).unwrap_or(false) {
        let _ = fs::remove_file(file); // keep it small
    }
    if let Ok(mut f) = fs::OpenOptions::new().create(true).append(true).open(file) {
        let _ = f.write_all(text.as_bytes());
    }
}

/// One line in %TEMP%\AdBlocker-setup.log.
fn note(text: &str) {
    log(&env::temp_dir().join("AdBlocker-setup.log"), &format!("{} {}\n", now_utc(), text));
}

fn tail(text: &str, max: usize) -> String {
    let t = text.trim();
    let start = t.char_indices().rev().nth(max).map(|(i, _)| i).unwrap_or(0);
    t[start..].to_string()
}

fn now_utc() -> String {
    let secs = SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0);
    let (days, rem) = ((secs / 86400) as i64, secs % 86400);
    // Civil date from days since 1970-01-01 (H. Hinnant's algorithm)
    let z = days + 719468;
    let era = z.div_euclid(146097);
    let doe = z.rem_euclid(146097);
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = yoe + era * 400 + if m <= 2 { 1 } else { 0 };
    format!("{y:04}-{m:02}-{d:02} {:02}:{:02}:{:02} UTC", rem / 3600, rem % 3600 / 60, rem % 60)
}

#[cfg(test)]
mod tests {
    #[test]
    fn file_url_encodes_paths() {
        assert_eq!(
            super::file_url(std::path::Path::new(r"C:\Users\Zoë A#b%\Programs\AdBlocker\add-to-chrome.html")),
            "file:///C:/Users/Zo%C3%AB%20A%23b%25/Programs/AdBlocker/add-to-chrome.html"
        );
    }
}
