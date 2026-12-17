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
        let tr = prefs.tr();
        let item = |id: &str, name: &str| MenuItem::with_id(id, name, true, None);
        let check =
            |id: &str, name: &str, checked| CheckMenuItem::with_id(id, name, true, checked, None);
        menu.append(&MenuItem::new(crate::APP_NAME, false, None))?;
        menu.append(&PredefinedMenuItem::separator())?;
        for (i, (id, name)) in [
            ("screen", tr("Volledig scherm", "Full screen")),
            ("area", tr("Gebied selecteren", "Select area")),
            ("window", tr("Venster kiezen", "Choose window")),
        ]
        .iter()
        .enumerate()
        {
            #[cfg(target_os = "macos")]
            if self.keys[i].is_some() {
                if let Ok(shortcut) = prefs.shortcuts[i].parse() {
                    menu.append(&MenuItem::with_id(*id, *name, true, Some(shortcut)))?;
                    continue;
                }
            }
            let combo = storage::shortcut_label(&prefs.shortcuts[i]);
            let hint = if self.keys[i].is_some() {
                combo
            } else {
                format!("{combo} {}", tr("bezet", "in use"))
            };
            menu.append(&item(id, &format!("{name}    {hint}")))?;
        }
        if crate::ocr::AVAILABLE {
            menu.append(&item("text", tr("Tekst vastleggen", "Capture text")))?;
        }
        let timer = Submenu::new(
            format!("{} ({} s)", tr("Met timer", "With timer"), prefs.timer),
            true,
        );
        for (id, name) in [
            ("timer/screen", tr("Volledig scherm", "Full screen")),
            ("timer/area", tr("Gebied selecteren", "Select area")),
            ("timer/window", tr("Venster kiezen", "Choose window")),
        ] {
            timer.append(&item(id, name))?;
        }
        timer.append(&PredefinedMenuItem::separator())?;
        for seconds in storage::TIMERS {
            timer.append(&check(
                &format!("delay/{seconds}"),
                &format!("{seconds} {}", tr("seconden", "seconds")),
                prefs.timer == seconds,
            ))?;
        }
        menu.append(&timer)?;
        menu.append(&PredefinedMenuItem::separator())?;
        let actions = Submenu::new(tr("Na vastleggen", "After capture"), true);
        for (id, name, action) in [
            ("edit", tr("Open in editor", "Open editor"), Action::Editor),
            ("copy", tr("Kopieer", "Copy"), Action::Copy),
            ("save", tr("Bewaar in map", "Save to folder"), Action::Save),
        ] {
            actions.append(&check(id, name, prefs.after_capture == action))?;
        }
        menu.append(&actions)?;
        let settings = Submenu::new(tr("Instellingen", "Settings"), true);
        settings.append(&item(
            "settings",
            tr("Instellingen en sneltoetsen…", "Settings and shortcuts…"),
        ))?;
        #[cfg(target_os = "macos")]
        settings.append(&item(
            "screen-access",
            tr("Toegang tot schermopname…", "Screen recording access…"),
        ))?;
        settings.append(&item(
            "folder",
            tr("Kies opslagmap…", "Choose save folder…"),
        ))?;
        settings.append(&item("show", tr("Open opslagmap", "Open save folder")))?;
        settings.append(&check(
            "ask",
            tr("Vraag waar ik wil opslaan", "Ask where to save"),
            prefs.ask_where_to_save,
        ))?;
        settings.append(&check(
            "keep",
            tr("Geschiedenis bewaren", "Keep history"),
            prefs.keep_history,
        ))?;
        menu.append(&settings)?;
        let recent = Submenu::new(tr("Geschiedenis", "History"), true);
        let entries = storage::entries(history)?;
        recent.append(&item("gallery", tr("Toon geschiedenis…", "Show history…")))?;
        if entries.is_empty() {
            recent.append(&MenuItem::new(
                if prefs.keep_history {
                    tr("Nog geen opnames", "No screenshots yet")
                } else {
                    tr("Geschiedenis staat uit", "History is off")
                },
                false,
                None,
            ))?;
        } else {
            for entry in entries.iter().take(15) {
                if let Some(name) = entry.path.file_name().and_then(|n| n.to_str()) {
                    recent.append(&item(
                        &format!("recent/{name}"),
                        &format!("{}  {}", entry.date, entry.time),
                    ))?;
                }
            }
            recent.append(&PredefinedMenuItem::separator())?;
            recent.append(&item("all", tr("Open map", "Open folder")))?;
            recent.append(&item("clear", tr("Wis geschiedenis…", "Clear history…")))?;
        }
        menu.append(&recent)?;
        menu.append(&PredefinedMenuItem::separator())?;
        menu.append(&MenuItem::with_id(
            update.action(),
            update.label(tr),
            !update.busy(),
            None,
        ))?;
        menu.append(&item(
            "quit",
            &format!("{} {}", tr("Stop", "Quit"), crate::APP_NAME),
        ))?;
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
    pub fn register(&mut self, keys: &[String; 3], previous: &[String; 3]) -> anyhow::Result<()> {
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
        let mut next = [None; 3];
        for (i, key) in parsed.iter().enumerate() {
            if !self.keys.contains(&Some(*key)) {
                if let Err(e) = self.manager.register(*key) {
                    // A system shortcut that's already unavailable must not
                    // prevent editing a different shortcut.
                    if previous[i] == keys[i] {
                        continue;
                    }
                    let _ = self.manager.unregister_all(&acquired);
                    anyhow::bail!("Sneltoets {key} is niet beschikbaar. {e}");
                }
                acquired.push(*key);
            }
            next[i] = Some(*key);
        }
        for key in self.keys.iter().flatten() {
            if !parsed.contains(key) {
                self.manager.unregister(*key)?;
            }
        }
        self.keys = next;
        Ok(())
    }
}
