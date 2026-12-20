//! The icon in the Mac's menu bar, as 1Password has it: closing the window
//! takes the app out of the Dock, and it goes on behind this icon. So the
//! browser extension keeps working without a window in the way. The vault
//! locks by itself as always; nothing of it is ever shown in this menu.
//!
//! Switched off in the settings there is no icon, and a closed app stays in the Dock.

use gpui_kit::App;

use crate::prefs;

const PREFERENCE: &str = "menu-bar";

/// Whether the app may live in the menu bar. On until the person says otherwise.
pub fn enabled() -> bool {
    cfg!(target_os = "macos") && prefs::get(PREFERENCE).as_deref() != Some("off")
}

pub fn set_enabled(on: bool, cx: &mut App) {
    prefs::set(PREFERENCE, if on { "on" } else { "off" });
    refresh(cx);
}

#[cfg(not(target_os = "macos"))]
mod native {
    use gpui_kit::{App, Window};

    pub fn init(_: &mut App) {}
    pub fn refresh(_: &mut App) {}
    pub fn close(_: &mut Window, cx: &mut App) {
        cx.hide();
    }
    pub fn start_closed(_: &mut App) {}
    pub fn show_behind() {}
    pub fn in_dock(_: &mut App) {}
}

#[cfg(target_os = "macos")]
mod native {
    use futures::channel::mpsc;
    use futures::StreamExt as _;
    use gpui_kit::{ActivationPolicy, App, Global, Window};
    use objc2::runtime::AnyObject;
    use objc2::{class, msg_send};
    use tray_icon::menu::{Menu, MenuEvent, MenuItem, PredefinedMenuItem};
    use tray_icon::{Icon, TrayIcon, TrayIconBuilder};

    use crate::i18n::t;
    use crate::{shell, window};

    const OPEN: &str = "open";
    const LOCK: &str = "lock";
    const SETTINGS: &str = "settings";
    const QUIT: &str = "quit";

    #[derive(Default)]
    struct MenuBar {
        icon: Option<TrayIcon>,
        /// What the menu was made for: whether the vault is open, and its words.
        shown: Option<(bool, &'static str)>,
        /// Only the icon is left: the app is out of the Dock.
        closed: bool,
    }

    impl Global for MenuBar {}

    /// A run that only looks (scripts/shot.sh) puts no second icon in the person's menu bar, unless asked to.
    fn wanted() -> bool {
        super::enabled() && (!window::looking_only() || std::env::var_os("EVEN_DEMO_MENU_BAR").is_some())
    }

    pub fn init(cx: &mut App) {
        cx.set_global(MenuBar::default());
        // AppKit tells of a choice in the middle of its own work: it is done a moment later, by GPUI.
        let (chosen, mut choices) = mpsc::unbounded::<String>();
        MenuEvent::set_event_handler(Some(move |event: MenuEvent| {
            let _ = chosen.unbounded_send(event.id.0);
        }));
        cx.spawn(async move |cx| {
            while let Some(choice) = choices.next().await {
                cx.update(|cx| choose(&choice, cx));
            }
        })
        .detach();
        refresh(cx);
    }

    fn choose(choice: &str, cx: &mut App) {
        match choice {
            OPEN => super::come_forward(cx),
            LOCK => cx.dispatch_action(&shell::LockVault),
            SETTINGS => {
                super::come_forward(cx);
                cx.dispatch_action(&shell::OpenSettings);
            }
            QUIT => cx.dispatch_action(&window::Quit),
            _ => {}
        }
    }

    /// Puts the icon there or takes it away, with a menu that fits how the vault is now.
    /// A moment later: the shell, which is asked whether the vault is open, may be at work itself now.
    pub fn refresh(cx: &mut App) {
        cx.defer(refresh_now);
    }

    fn refresh_now(cx: &mut App) {
        if !wanted() {
            let bar = cx.default_global::<MenuBar>();
            bar.icon = None;
            bar.shown = None;
            return;
        }
        let now = (shell::vault_is_open(cx), t("en", "nl"));
        let bar = cx.default_global::<MenuBar>();
        if bar.icon.is_some() && bar.shown == Some(now) {
            return;
        }
        let made = menu(now.0).and_then(|menu| {
            match &bar.icon {
                Some(icon) => icon.set_menu(Some(Box::new(menu))),
                None => {
                    bar.icon = Some(
                        TrayIconBuilder::new()
                            .with_icon(icon()?)
                            // macOS colours it like the icons beside it.
                            .with_icon_as_template(true)
                            .with_tooltip("Even inloggen")
                            .with_menu(Box::new(menu))
                            .build()?,
                    )
                }
            }
            Ok(())
        });
        match made {
            Ok(()) => bar.shown = Some(now),
            Err(error) => eprintln!("Could not show the menu bar icon: {error}"),
        }
    }

    fn icon() -> anyhow::Result<Icon> {
        let image = image::load_from_memory(include_bytes!("../assets/brand/menubar.png"))?.into_rgba8();
        let (width, height) = image.dimensions();
        Ok(Icon::from_rgba(image.into_raw(), width, height)?)
    }

    fn menu(open: bool) -> anyhow::Result<Menu> {
        let menu = Menu::new();
        let item = |id: &str, name: &str, enabled: bool| MenuItem::with_id(id, name, enabled, None);
        menu.append(&item(OPEN, t("Open Even inloggen", "Open Even inloggen"), true))?;
        menu.append(&item(LOCK, t("Lock Vault", "Vergrendel kluis"), open))?;
        menu.append(&PredefinedMenuItem::separator())?;
        menu.append(&item(SETTINGS, t("Settings…", "Instellingen…"), open))?;
        menu.append(&PredefinedMenuItem::separator())?;
        menu.append(&item(QUIT, t("Quit Even inloggen", "Stop Even inloggen"), true))?;
        Ok(menu)
    }

    /// Puts the window away, and leaves the Dock when the icon is there to come back by.
    pub fn close(window: &mut Window, cx: &mut App) {
        // A full screen has a space of its own, which can't be left behind without its window.
        let stays = window.is_fullscreen() || cx.default_global::<MenuBar>().icon.is_none();
        if !stays {
            // Not only hidden along with the app: macOS still counts that window as there,
            // and then says nothing when the person opens the app again.
            each_window(|window| {
                // SAFETY: a window of this app, on the main thread; there is no sender.
                unsafe {
                    let _: () = msg_send![window, orderOut: std::ptr::null::<AnyObject>()];
                }
            });
        }
        // Gives the keyboard back to the app that had it before.
        cx.hide();
        if !stays {
            cx.default_global::<MenuBar>().closed = true;
            cx.set_activation_policy(ActivationPolicy::Accessory);
        }
    }

    /// Started without a window: only the icon, or the Dock's for who switched that one off.
    pub fn start_closed(cx: &mut App) {
        if wanted() {
            cx.default_global::<MenuBar>().closed = true;
            cx.set_activation_policy(ActivationPolicy::Accessory);
        }
    }

    /// The app's own window, and not the one macOS keeps for the icon.
    fn each_window(f: impl Fn(*mut AnyObject)) {
        // SAFETY: GPUI runs the app on the main thread; the list is AppKit's and outlives the loop.
        unsafe {
            let app: *mut AnyObject = msg_send![class!(NSApplication), sharedApplication];
            let windows: *mut AnyObject = msg_send![app, windows];
            let count: usize = msg_send![windows, count];
            for index in 0..count {
                let window: *mut AnyObject = msg_send![windows, objectAtIndex: index];
                let ours: bool = msg_send![window, canBecomeMainWindow];
                if ours {
                    f(window);
                }
            }
        }
    }

    /// For a run that only looks: its window again, behind what the person is doing.
    pub fn show_behind() {
        // SAFETY: as above; neither call needs more than the main thread.
        unsafe {
            let app: *mut AnyObject = msg_send![class!(NSApplication), sharedApplication];
            let _: () = msg_send![app, unhideWithoutActivation];
        }
        each_window(|window| unsafe {
            let _: () = msg_send![window, orderBack: std::ptr::null::<AnyObject>()];
        });
    }

    /// Back in the Dock, with the menus at the top of the screen.
    pub fn in_dock(cx: &mut App) {
        if std::mem::take(&mut cx.default_global::<MenuBar>().closed) {
            cx.set_activation_policy(ActivationPolicy::Regular);
        }
    }
}

use native::show_behind;
pub use native::{close, in_dock, init, refresh, start_closed};

/// Brings the window to the front, from wherever the app was.
pub fn come_forward(cx: &mut App) {
    in_dock(cx);
    if crate::window::looking_only() {
        return show_behind();
    }
    cx.activate(true);
    // A closed window was put away: it has to be asked for itself.
    crate::window::in_window(cx, |window, _| window.activate_window());
}
