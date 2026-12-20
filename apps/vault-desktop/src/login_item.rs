//! Starting along with the Mac: the app is one of the person's login items, as
//! System Settings lists them, and then starts behind its icon in the menu bar
//! without a window in the way. The vault is closed then, as after any start.
//!
//! macOS keeps the choice, not this app: who takes the app off that list in
//! System Settings has switched it off here too. From macOS 13; before that
//! there is no such list and nothing is offered.

use crate::prefs;

/// Set once the app put itself on the list: it never does that twice by itself.
const PREFERENCE: &str = "login-item";

/// Puts the app on the list the first time a vault is open in it. From then on it is the person's choice.
/// Only a released app: a build for developing has no place there.
pub fn add_once() {
    if !cfg!(feature = "official") || !available() || prefs::get(PREFERENCE).is_some() {
        return;
    }
    prefs::set(PREFERENCE, "added");
    if let Err(error) = native::register() {
        eprintln!("Could not start along with the Mac: {error}");
    }
}

/// Switches it on or off. Answers whether that worked.
pub fn set_enabled(on: bool) -> bool {
    prefs::set(PREFERENCE, "chosen");
    let done = if on { native::register() } else { native::unregister() };
    if let Err(error) = &done {
        eprintln!("Could not change the login item: {error}");
    }
    if on && native::waits_for_the_person() {
        // Switched off in System Settings: only there it goes on again.
        native::open_system_settings();
        return true;
    }
    done.is_ok()
}

pub use native::{available, enabled, started_the_app};

#[cfg(not(target_os = "macos"))]
mod native {
    pub fn available() -> bool {
        false
    }
    pub fn enabled() -> bool {
        false
    }
    pub fn waits_for_the_person() -> bool {
        false
    }
    pub fn started_the_app() -> bool {
        false
    }
    pub fn open_system_settings() {}
    pub fn register() -> Result<(), String> {
        Err("not on this system".into())
    }
    pub fn unregister() -> Result<(), String> {
        register()
    }
}

#[cfg(target_os = "macos")]
mod native {
    use objc2::runtime::{AnyClass, AnyObject};
    use objc2::{class, msg_send};

    // Brings the class along; macOS 12 has the framework without it.
    #[link(name = "ServiceManagement", kind = "framework")]
    extern "C" {}

    // SMAppServiceStatus.
    const ENABLED: isize = 1;
    const REQUIRES_APPROVAL: isize = 2;

    fn class() -> Option<&'static AnyClass> {
        AnyClass::get(c"SMAppService")
    }

    /// This app as a login item, or nothing before macOS 13.
    fn service() -> Option<*mut AnyObject> {
        // SAFETY: the class method takes nothing and answers an object AppKit's pool keeps for this turn.
        class().map(|class| unsafe { msg_send![class, mainAppService] })
    }

    fn status() -> isize {
        // SAFETY: a plain property.
        service().map_or(-1, |service| unsafe { msg_send![service, status] })
    }

    pub fn available() -> bool {
        class().is_some()
    }

    pub fn enabled() -> bool {
        status() == ENABLED
    }

    pub fn waits_for_the_person() -> bool {
        status() == REQUIRES_APPROVAL
    }

    pub fn register() -> Result<(), String> {
        let service = service().ok_or("needs macOS 13")?;
        let mut error: *mut AnyObject = std::ptr::null_mut();
        // SAFETY: the error is written only when it answers no.
        let done: bool = unsafe { msg_send![service, registerAndReturnError: &mut error] };
        done.then_some(()).ok_or_else(|| code(error))
    }

    pub fn unregister() -> Result<(), String> {
        let service = service().ok_or("needs macOS 13")?;
        let mut error: *mut AnyObject = std::ptr::null_mut();
        // SAFETY: as above.
        let done: bool = unsafe { msg_send![service, unregisterAndReturnError: &mut error] };
        done.then_some(()).ok_or_else(|| code(error))
    }

    fn code(error: *mut AnyObject) -> String {
        if error.is_null() {
            return "no reason given".into();
        }
        // SAFETY: an NSError, just written by the call that failed.
        let code: isize = unsafe { msg_send![error, code] };
        format!("error {code}")
    }

    pub fn open_system_settings() {
        if let Some(class) = class() {
            // SAFETY: a class method that takes nothing.
            unsafe {
                let _: () = msg_send![class, openSystemSettingsLoginItems];
            }
        }
    }

    /// Whether macOS started the app because the person logged in, not because they opened it.
    /// Only right while the app starts: the event that started it is gone afterwards.
    pub fn started_the_app() -> bool {
        if cfg!(debug_assertions) && std::env::var_os("EVEN_DEMO_AT_LOGIN").is_some() {
            return true;
        }
        const OPEN_APPLICATION: u32 = u32::from_be_bytes(*b"oapp");
        const PROPERTY_DATA: u32 = u32::from_be_bytes(*b"prdt");
        const LAUNCHED_AS_LOGIN_ITEM: u32 = u32::from_be_bytes(*b"lgit");
        // SAFETY: on the main thread; what may be nil is looked at before it is asked anything.
        unsafe {
            let manager: *mut AnyObject = msg_send![class!(NSAppleEventManager), sharedAppleEventManager];
            let event: *mut AnyObject = msg_send![manager, currentAppleEvent];
            if event.is_null() {
                return false;
            }
            let id: u32 = msg_send![event, eventID];
            let why: *mut AnyObject = msg_send![event, paramDescriptorForKeyword: PROPERTY_DATA];
            if why.is_null() {
                return false;
            }
            let why: u32 = msg_send![why, enumCodeValue];
            id == OPEN_APPLICATION && why == LAUNCHED_AS_LOGIN_ITEM
        }
    }

    #[cfg(test)]
    mod tests {
        // Named one by one: `use super::*` would bring in more than Rust's own `test`.
        use super::{enabled, register, unregister};

        /// Needs an app bundle of its own around this test: scripts/login-item-test.sh makes one.
        #[test]
        #[ignore]
        fn goes_on_the_list_and_off_again() {
            assert!(!enabled());
            let on = register();
            let was_on = enabled();
            let off = unregister();
            assert_eq!((on, was_on, off, enabled()), (Ok(()), true, Ok(()), false));
        }
    }
}
