//! Copies a secret, and takes it off the clipboard again half a minute later,
//! if it is still what lies there. Locking and quitting take it off at once.
//!
//! On a Mac the copy is marked as concealed (nspasteboard.org), so clipboard
//! managers that keep a history leave it out.

use std::time::Duration;

use gpui_kit::{App, ClipboardItem, Global};
use zeroize::Zeroizing;

pub const CLEAR_AFTER: Duration = Duration::from_secs(30);

/// What this app last put on the clipboard and has not taken off yet.
#[derive(Default)]
struct Copied {
    secret: Option<Zeroizing<String>>,
    /// Counts copies, so an earlier copy's clean-up leaves a later one alone.
    turn: u64,
}

impl Global for Copied {}

/// Puts `value` on the clipboard, for half a minute.
pub fn copy(value: &str, cx: &mut App) {
    cx.write_to_clipboard(ClipboardItem::new_string(value.to_string()));
    #[cfg(target_os = "macos")]
    conceal::general();
    let copied = cx.default_global::<Copied>();
    copied.secret = Some(Zeroizing::new(value.to_string()));
    copied.turn += 1;
    let turn = copied.turn;
    cx.spawn(async move |cx| {
        cx.background_executor().timer(CLEAR_AFTER).await;
        cx.update(|cx| clear_turn(Some(turn), cx));
    })
    .detach();
}

/// Empties the clipboard when it still holds what this app copied last.
/// Something else copied since is left alone.
pub fn clear(cx: &mut App) {
    clear_turn(None, cx);
}

fn clear_turn(turn: Option<u64>, cx: &mut App) {
    let copied = cx.default_global::<Copied>();
    if turn.is_some_and(|turn| turn != copied.turn) {
        return;
    }
    let Some(secret) = copied.secret.take() else { return };
    let still_there = cx
        .read_from_clipboard()
        .and_then(|item| item.text())
        .is_some_and(|text| text == secret.as_str());
    if still_there {
        cx.write_to_clipboard(ClipboardItem::new_string(String::new()));
    }
}

#[cfg(target_os = "macos")]
mod conceal {
    use objc2::runtime::AnyObject;
    use objc2::{class, msg_send};

    /// What a clipboard manager looks for before it keeps a copy.
    const CONCEALED: &str = "org.nspasteboard.ConcealedType";

    /// Marks what was just put on the clipboard as a secret.
    pub fn general() {
        // SAFETY: called on the main thread, right after the clipboard was written.
        unsafe {
            let pasteboard: *mut AnyObject = msg_send![class!(NSPasteboard), generalPasteboard];
            mark(pasteboard);
        }
    }

    /// Adds the concealed type next to what `pasteboard` holds.
    ///
    /// # Safety
    /// `pasteboard` is an NSPasteboard or nil (a message to nil does nothing).
    pub unsafe fn mark(pasteboard: *mut AnyObject) {
        let name: *mut AnyObject = msg_send![class!(NSString), alloc];
        let name: *mut AnyObject = msg_send![name, initWithBytes: CONCEALED.as_ptr().cast::<std::ffi::c_void>(), length: CONCEALED.len(), encoding: 4usize];
        let types: *mut AnyObject = msg_send![class!(NSArray), arrayWithObject: name];
        let _: isize = msg_send![pasteboard, addTypes: types, owner: std::ptr::null::<AnyObject>()];
        let empty: *mut AnyObject = msg_send![class!(NSString), string];
        let _: bool = msg_send![pasteboard, setString: empty, forType: name];
        let _: () = msg_send![name, release];
    }

    #[cfg(test)]
    mod tests {
        use super::*;

        /// On a pasteboard of its own: the test never touches what the person copied.
        #[test]
        fn marks_a_copy_as_concealed_and_keeps_it() {
            // SAFETY: a fresh pasteboard, used on this thread only, released at the end.
            unsafe {
                let pasteboard: *mut AnyObject = msg_send![class!(NSPasteboard), pasteboardWithUniqueName];
                let _: isize = msg_send![pasteboard, clearContents];
                let text = "secret";
                let value: *mut AnyObject = msg_send![class!(NSString), alloc];
                let value: *mut AnyObject = msg_send![value, initWithBytes: text.as_ptr().cast::<std::ffi::c_void>(), length: text.len(), encoding: 4usize];
                let plain: *mut AnyObject = msg_send![class!(NSString), alloc];
                let kind = "public.utf8-plain-text";
                let plain: *mut AnyObject = msg_send![plain, initWithBytes: kind.as_ptr().cast::<std::ffi::c_void>(), length: kind.len(), encoding: 4usize];
                let _: bool = msg_send![pasteboard, setString: value, forType: plain];

                mark(pasteboard);

                let concealed: *mut AnyObject = msg_send![class!(NSString), alloc];
                let concealed: *mut AnyObject = msg_send![concealed, initWithBytes: CONCEALED.as_ptr().cast::<std::ffi::c_void>(), length: CONCEALED.len(), encoding: 4usize];
                let types: *mut AnyObject = msg_send![pasteboard, types];
                let marked: bool = msg_send![types, containsObject: concealed];
                assert!(marked);
                let kept: *mut AnyObject = msg_send![pasteboard, stringForType: plain];
                let same: bool = msg_send![kept, isEqualToString: value];
                assert!(same);
                let _: () = msg_send![pasteboard, releaseGlobally];
                for object in [value, plain, concealed] {
                    let _: () = msg_send![object, release];
                }
            }
        }
    }
}
