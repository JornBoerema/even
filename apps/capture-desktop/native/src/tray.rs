use crate::{
    storage::{self, Action, Preferences},
    Event, Kind,
};
use async_channel::Sender;
use global_hotkey::{hotkey::HotKey, GlobalHotKeyEvent, GlobalHotKeyManager, HotKeyState};
use std::{path::Path, sync::Mutex, time::Instant};
use tray_icon::{
    menu::{CheckMenuItem, Menu, MenuEvent, MenuItem, PredefinedMenuItem, Submenu},
    Icon, TrayIcon, TrayIconBuilder,
};

pub struct Tray {
    icon: TrayIcon,
    manager: GlobalHotKeyManager,
    keys: [Option<HotKey>; 3],
}
pub const KINDS: [Kind; 3] = [Kind::Fullscreen, Kind::Area, Kind::Window];

impl Tray {
    pub fn new(tx: Sender<Event>, prefs: &Preferences) -> anyhow::Result<Self> {
        let image =
            image::load_from_memory(include_bytes!("../../src-tauri/icons/tray.png"))?.into_rgba8();
        let (width, height) = image.dimensions();
        let icon = Icon::from_rgba(image.into_raw(), width, height)?;
        let icon = TrayIconBuilder::new()
            .with_icon(icon)
            .with_icon_as_template(true)
            .with_tooltip(crate::APP_NAME)
            .with_menu_on_left_click(true)
            .build()?;
        let menu = tx.clone();
        MenuEvent::set_event_handler(Some(move |e: MenuEvent| {
            let _ = menu.try_send(Event::Menu(e.id.0, Instant::now()));
        }));
        let held = Mutex::new(std::collections::HashSet::new());
        GlobalHotKeyEvent::set_event_handler(Some(move |e: GlobalHotKeyEvent| {
            let Ok(mut down) = held.lock() else { return };
            match e.state() {
                HotKeyState::Pressed if down.insert(e.id()) => {
                    let _ = tx.try_send(Event::Key(e.id(), Instant::now()));
                }
                HotKeyState::Released => {
                    down.remove(&e.id());
                }
                _ => {}
            }
        }));
        let manager = GlobalHotKeyManager::new()?;
        let keys = std::array::from_fn(|i| {
            let key = prefs.shortcuts[i].parse::<HotKey>().ok()?;
            manager
                .register(key)
                .map_err(|e| eprintln!("Sneltoets {key} kon niet worden ingesteld: {e}"))
                .ok()?;
            Some(key)
        });
        Ok(Self {
            icon,
            manager,
            keys,
        })
    }
    pub fn kind(&self, id: u32) -> Option<Kind> {
        self.keys
            .iter()
            .position(|k| k.is_some_and(|key| key.id() == id))
            .map(|i| KINDS[i])
    }
    pub fn unavailable(&self) -> [bool; 3] {
        self.keys.map(|k| k.is_none())
    }
    pub fn menu(
        &self,
        prefs: &Preferences,
        history: &Path,
        update: &crate::updates::Status,
    ) -> anyhow::Result<()> {
        let menu = Menu::new();
        let item = |id: &str, name: &str| MenuItem::with_id(id, name, true, None);
        let check =
            |id: &str, name: &str, checked| CheckMenuItem::with_id(id, name, true, checked, None);
        menu.append(&MenuItem::new(crate::APP_NAME, false, None))?;
        menu.append(&PredefinedMenuItem::separator())?;
        for (i, (id, name)) in [
            ("screen", "Volledig scherm"),
            ("area", "Gebied selecteren"),
            ("window", "Venster kiezen"),
        ]
        .iter()
        .enumerate()
        {
            let combo = storage::shortcut_label(&prefs.shortcuts[i]);
            let hint = if self.keys[i].is_some() {
                combo
            } else {
                format!("{combo} bezet")
            };
            menu.append(&item(id, &format!("{name}    {hint}")))?;
        }
        menu.append(&PredefinedMenuItem::separator())?;
        let actions = Submenu::new("Na vastleggen", true);
        for (id, name, action) in [
            ("edit", "Open in editor", Action::Editor),
            ("copy", "Kopieer", Action::Copy),
            ("save", "Bewaar in map", Action::Save),
        ] {
            actions.append(&check(id, name, prefs.after_capture == action))?;
        }
        menu.append(&actions)?;
        let settings = Submenu::new("Instellingen", true);
        settings.append(&item("settings", "Instellingen en sneltoetsen…"))?;
        #[cfg(target_os = "macos")]
        settings.append(&item("screen-access", "Toegang tot schermopname…"))?;
        settings.append(&item("folder", "Kies opslagmap…"))?;
        settings.append(&item("show", "Open opslagmap"))?;
        settings.append(&check(
            "ask",
            "Vraag waar ik wil opslaan",
            prefs.ask_where_to_save,
        ))?;
        settings.append(&check("keep", "Geschiedenis bewaren", prefs.keep_history))?;
        menu.append(&settings)?;
        let recent = Submenu::new("Geschiedenis", true);
        let entries = storage::recent(history)?;
        if entries.is_empty() {
            recent.append(&MenuItem::new(
                if prefs.keep_history {
                    "Nog geen opnames"
                } else {
                    "Geschiedenis staat uit"
                },
                false,
                None,
            ))?;
        } else {
            for path in entries.iter().take(15) {
                if let Some(name) = path.file_name().and_then(|n| n.to_str()) {
                    recent.append(&item(
                        &format!("recent/{name}"),
                        &name.chars().take(19).collect::<String>(),
                    ))?;
                }
            }
            recent.append(&PredefinedMenuItem::separator())?;
            recent.append(&item("all", "Toon alle opnames"))?;
            recent.append(&item("clear", "Wis geschiedenis…"))?;
        }
        menu.append(&recent)?;
        menu.append(&PredefinedMenuItem::separator())?;
        menu.append(&MenuItem::with_id(
            "update",
            update.label(),
            !update.busy(),
            None,
        ))?;
        menu.append(&item("quit", &format!("Stop {}", crate::APP_NAME)))?;
        self.icon.set_menu(Some(Box::new(menu)));
        Ok(())
    }
}
impl Drop for Tray {
    fn drop(&mut self) {
        for key in self.keys.iter().flatten() {
            let _ = self.manager.unregister(*key);
        }
    }
}
impl Tray {
    pub fn register(&mut self, keys: &[String; 3]) -> anyhow::Result<()> {
        let parsed: Vec<_> = keys
            .iter()
            .map(|s| s.parse::<HotKey>())
            .collect::<Result<_, _>>()?;
        anyhow::ensure!(
            !parsed
                .iter()
                .enumerate()
                .any(|(i, k)| parsed[..i].contains(k)),
            "Kies voor elke actie een andere sneltoets."
        );
        let mut acquired = Vec::new();
        for key in &parsed {
            if !self.keys.contains(&Some(*key)) {
                if let Err(e) = self.manager.register(*key) {
                    let _ = self.manager.unregister_all(&acquired);
                    anyhow::bail!("Sneltoets {key} is niet beschikbaar. {e}");
                }
                acquired.push(*key);
            }
        }
        for key in self.keys.iter().flatten() {
            if !parsed.contains(key) {
                self.manager.unregister(*key)?;
            }
        }
        self.keys = std::array::from_fn(|i| Some(parsed[i]));
        Ok(())
    }
}
