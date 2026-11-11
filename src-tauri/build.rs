fn main() {
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("windows")
        && std::env::var_os("CARGO_FEATURE_TAURI_TEST_HOST").is_some()
    {
        // Unit-test executables do not inherit the Windows resource manifest from tauri-build.
        let test_manifest =
            std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("test.windows.manifest");
        println!("cargo:rerun-if-changed={}", test_manifest.display());
        println!(
            "cargo:rustc-link-arg=/MANIFESTINPUT:{}",
            test_manifest.display()
        );
        println!("cargo:rustc-link-arg=/MANIFEST:EMBED");
    }
    tauri_build::build()
}
