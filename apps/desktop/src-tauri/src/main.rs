// Prevents an extra console window on Windows in release.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    // A browser starts this executable as the vault's helper; then it never becomes the app.
    even_lib::vault_bridge::run_as_helper_if_asked();
    even_lib::run()
}
