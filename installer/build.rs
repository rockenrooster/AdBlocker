// The payload, version, icon and version information of the exe.
// tools/package-installer.mjs sets ADBLOCKER_PAYLOAD (a zip: the setup exe);
// without it the build is the installed tool, with no payload.
use std::env;
use std::fs;
use std::path::PathBuf;

fn main() {
    println!("cargo:rerun-if-env-changed=ADBLOCKER_PAYLOAD");
    println!("cargo:rerun-if-env-changed=ADBLOCKER_VERSION");
    println!("cargo:rerun-if-changed=adblocker.ico");
    println!("cargo:rerun-if-changed=../src/manifest.json");

    let payload = match env::var("ADBLOCKER_PAYLOAD") {
        Ok(p) if !p.is_empty() => p,
        _ => {
            let empty = PathBuf::from(env::var("OUT_DIR").unwrap()).join("no-payload.bin");
            fs::write(&empty, b"").unwrap();
            empty.display().to_string()
        }
    };
    println!("cargo:rustc-env=ADBLOCKER_PAYLOAD={payload}");

    // The extension's version (src/manifest.json), unless given.
    let version = env::var("ADBLOCKER_VERSION").ok().filter(|v| !v.is_empty()).unwrap_or_else(|| {
        let manifest = fs::read_to_string("../src/manifest.json").unwrap_or_default();
        manifest
            .split("\"version\"")
            .nth(1)
            .and_then(|rest| rest.split('"').nth(1))
            .unwrap_or("0.0.0")
            .to_string()
    });
    println!("cargo:rustc-env=ADBLOCKER_VERSION={version}");

    let mut packed = 0u64;
    for (i, part) in version.split('.').take(4).enumerate() {
        packed |= part.parse::<u64>().unwrap_or(0).min(0xffff) << (48 - 16 * i);
    }
    let mut res = winresource::WindowsResource::new();
    if std::path::Path::new("adblocker.ico").exists() {
        res.set_icon("adblocker.ico");
    }
    res.set("ProductName", "AdBlocker");
    res.set("FileDescription", "AdBlocker for Chrome");
    res.set("ProductVersion", &version);
    res.set("FileVersion", &version);
    res.set_version_info(winresource::VersionInfo::PRODUCTVERSION, packed);
    res.set_version_info(winresource::VersionInfo::FILEVERSION, packed);
    if let Err(e) = res.compile() {
        println!("cargo:warning=no icon or version information in the exe: {e}");
    }
}
