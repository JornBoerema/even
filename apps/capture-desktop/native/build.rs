fn main() {
    #[cfg(target_os = "macos")]
    {
        println!("cargo:rerun-if-changed=src/macos.m");
        cc::Build::new()
            .include(std::env::var("DEP_MIMALLOC_INCLUDE_DIR").unwrap())
            .file("src/macos.m")
            .flag("-fobjc-arc")
            .compile("capture_platform");
        println!("cargo:rustc-link-lib=framework=AppKit");
        println!("cargo:rustc-link-lib=framework=Vision");
    }
}
