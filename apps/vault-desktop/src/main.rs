//! Even inloggen: the password manager, as a desktop app of its own, drawn
//! by GPUI. It keeps the vault the web app made (apps/vault-web) and talks to
//! the same API (/api/vault): everything is sealed on this device with keys
//! from the master password (core/), and the API only ever holds ciphertext.

mod api;
mod assets;
mod auth;
mod browser;
mod clipboard;
mod date_picker;
#[cfg(test)]
mod fake_api;
mod gate;
mod i18n;
mod link;
mod login_item;
mod menu_bar;
mod prefs;
mod qr;
#[cfg(test)]
mod real_api;
mod share;
mod shell;
mod theme;
mod toast;
mod ui;
mod updates;
mod vault;
mod vault_view;
mod window;

use gpui_kit::*;

use crate::shell::Shell;

fn main() {
    // A browser starts this executable to pass on its extension's question: then it never becomes the app.
    browser::run_as_helper_if_asked();
    let app = gpui_kit::application().with_assets(assets::Assets);
    // The Dock icon brings the window back, and so does opening the app again.
    app.on_reopen(menu_bar::come_forward);
    app.run(|cx| {
        gpui_kit::init(cx);
        assets::load_fonts(cx);
        theme::apply(cx);
        shell::bind_keys(cx);
        window::init(cx);
        menu_bar::init(cx);
        updates::watch(cx);
        // Started along with the Mac: nobody asked for a window yet.
        let at_login = login_item::started_the_app();
        let options = WindowOptions {
            show: !at_login,
            focus: !at_login,
            ..window::options(cx)
        };
        gpui_kit::open_window(options, cx, |window, cx| {
            window::keep_running_when_closed(window, cx);
            cx.new(|cx| Shell::new(window, cx))
        })
        .expect("could not open the window");
        if at_login {
            return menu_bar::start_closed(cx);
        }
        // A run that only checks the look stays behind what the person is doing.
        // So does one that scripts/dev.mjs starts again after a change: the person is typing in the editor.
        let restarted = cfg!(debug_assertions) && std::env::var_os("EVEN_RESTARTED").is_some();
        if std::env::var_os("EVEN_BACKGROUND").is_none() && !restarted {
            cx.activate(true);
        }
    });
}
