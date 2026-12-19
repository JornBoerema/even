//! Reads the QR code a site shows when two-factor is switched on: off the
//! screen, out of a picture file, or from a picture on the clipboard.
//!
//! The code holds the secret itself. So a look at the screen stays in memory:
//! nothing is written to disk, nothing but the code's text leaves this file,
//! and the pixels are wiped once they are read.

use image::GrayImage;
use zeroize::{Zeroize as _, Zeroizing};

/// What a picture turned out to hold.
#[derive(Debug, PartialEq, Eq)]
pub enum Found {
    /// The address a site gives an authenticator app; `totp::parse_totp` reads it.
    Code(Zeroizing<String>),
    /// An export from Google Authenticator: many accounts at once, in a form of its own.
    Export,
    /// A QR code, but not one for two-factor.
    Other,
    Nothing,
}

/// More than any picture of a screen; a file is not read past it.
const MAX_FILE: u64 = 40 * 1024 * 1024;
/// Up to this many pixels, a small code is looked for once more at twice the size.
const MAX_DOUBLED: u32 = 9_000_000;

fn look(picture: &GrayImage) -> Found {
    let (width, height) = picture.dimensions();
    let mut prepared = rqrr::PreparedImage::prepare_from_greyscale(width as usize, height as usize, |x, y| {
        picture.get_pixel(x as u32, y as u32)[0]
    });
    let mut found = Found::Nothing;
    for grid in prepared.detect_grids() {
        let Ok((_, text)) = grid.decode() else { continue };
        let text = Zeroizing::new(text);
        let starts = |with: &str| {
            text.trim()
                .get(..with.len())
                .is_some_and(|start| start.eq_ignore_ascii_case(with))
        };
        if starts("otpauth://") {
            return Found::Code(Zeroizing::new(text.trim().to_string()));
        }
        if starts("otpauth-migration://") {
            found = Found::Export;
        } else if found == Found::Nothing {
            // Such as where to get an authenticator app: keep looking.
            found = Found::Other;
        }
    }
    found
}

/// The two-factor code in a picture, as it is, light on dark, or small.
pub fn read(mut picture: GrayImage) -> Found {
    let mut best = look(&picture);
    let mut again = |picture: &GrayImage| {
        if !matches!(best, Found::Code(_)) {
            match look(picture) {
                Found::Nothing => {}
                found => best = found,
            }
        }
    };
    let (width, height) = picture.dimensions();
    if width.saturating_mul(height) <= MAX_DOUBLED {
        let mut doubled =
            image::imageops::resize(&picture, width * 2, height * 2, image::imageops::FilterType::Triangle);
        again(&doubled);
        doubled.iter_mut().for_each(|pixel| pixel.zeroize());
    }
    image::imageops::invert(&mut picture);
    again(&picture);
    picture.iter_mut().for_each(|pixel| pixel.zeroize());
    best
}

/// A picture as a file holds it: PNG, JPEG and the like. `None`: not a picture.
pub fn read_bytes(bytes: &[u8]) -> Option<Found> {
    Some(read(image::load_from_memory(bytes).ok()?.into_luma8()))
}

pub fn read_file(path: &std::path::Path) -> Option<Found> {
    if std::fs::metadata(path).ok()?.len() > MAX_FILE {
        return None;
    }
    read_bytes(&Zeroizing::new(std::fs::read(path).ok()?))
}

#[cfg(target_os = "macos")]
pub mod screen {
    //! Looking at the screen. macOS asks the person first, and remembers.

    use std::ffi::{c_char, c_void};

    use image::GrayImage;

    use super::{read, Found};

    #[repr(C)]
    #[derive(Clone, Copy)]
    struct Rect {
        x: f64,
        y: f64,
        width: f64,
        height: f64,
    }

    type Ref = *mut c_void;
    type CreateImage = unsafe extern "C" fn(Rect, u32, u32, u32) -> Ref;

    /// kCGWindowListOptionOnScreenOnly and kCGWindowListOptionOnScreenBelowWindow.
    const ON_SCREEN: u32 = 1;
    const BELOW: u32 = 4;

    #[link(name = "CoreGraphics", kind = "framework")]
    extern "C" {
        fn CGPreflightScreenCaptureAccess() -> bool;
        fn CGRequestScreenCaptureAccess() -> bool;
        fn CGGetActiveDisplayList(max: u32, displays: *mut u32, count: *mut u32) -> i32;
        fn CGDisplayBounds(display: u32) -> Rect;
        fn CGImageGetWidth(image: Ref) -> usize;
        fn CGImageGetHeight(image: Ref) -> usize;
        fn CGImageRelease(image: Ref);
        fn CGColorSpaceCreateDeviceGray() -> Ref;
        fn CGColorSpaceRelease(space: Ref);
        fn CGBitmapContextCreate(
            data: *mut c_void,
            width: usize,
            height: usize,
            bits: usize,
            row: usize,
            space: Ref,
            info: u32,
        ) -> Ref;
        fn CGContextDrawImage(context: Ref, rect: Rect, image: Ref);
        fn CGContextRelease(context: Ref);
    }

    /// Whether the person lets this app see the screen. When not, macOS asks
    /// them; that holds from the next start of the app.
    pub fn allowed() -> bool {
        // SAFETY: both take nothing and only answer.
        unsafe { CGPreflightScreenCaptureAccess() || CGRequestScreenCaptureAccess() }
    }

    /// The number of this app's window in front, for [`find`]. On the main thread only.
    pub fn own_window() -> u32 {
        use objc2::runtime::AnyObject;
        use objc2::{class, msg_send};
        // SAFETY: called from a click, on the main thread; messages to nil answer 0.
        let number: isize = unsafe {
            let app: *mut AnyObject = msg_send![class!(NSApplication), sharedApplication];
            let window: *mut AnyObject = msg_send![app, keyWindow];
            msg_send![window, windowNumber]
        };
        u32::try_from(number).unwrap_or(0)
    }

    /// macOS marks this function as outdated, yet it is the one that leaves our
    /// own window out of the picture. Looked up by name, so that a macOS without
    /// it only loses this button.
    fn create_image() -> Option<CreateImage> {
        let name = c"CGWindowListCreateImage".as_ptr().cast::<c_char>();
        // SAFETY: a lookup by name in what is loaded; the type is that of CGWindow.h.
        unsafe {
            let found = libc::dlsym(libc::RTLD_DEFAULT, name);
            (!found.is_null()).then(|| std::mem::transmute::<*mut c_void, CreateImage>(found))
        }
    }

    /// The part `rect` of the screen in grey, with only what lies under `window`.
    fn picture(rect: Rect, window: u32) -> Option<GrayImage> {
        let create = create_image()?;
        let which = if window == 0 { ON_SCREEN } else { BELOW };
        // SAFETY: every object made here is released here, once; the context draws
        // into `pixels`, which is as large as it is told and outlives it.
        unsafe {
            let image = create(rect, which, window, 0);
            if image.is_null() {
                return None;
            }
            let (width, height) = (CGImageGetWidth(image), CGImageGetHeight(image));
            let mut pixels = vec![0u8; width * height];
            let space = CGColorSpaceCreateDeviceGray();
            let context = CGBitmapContextCreate(pixels.as_mut_ptr().cast(), width, height, 8, width, space, 0);
            CGColorSpaceRelease(space);
            if !context.is_null() {
                let whole = Rect {
                    x: 0.,
                    y: 0.,
                    width: width as f64,
                    height: height as f64,
                };
                CGContextDrawImage(context, whole, image);
                CGContextRelease(context);
            }
            CGImageRelease(image);
            GrayImage::from_raw(width as u32, height as u32, pixels)
        }
    }

    /// Looks for a two-factor code on every screen, also behind `window`, this
    /// app's own. `None`: the screen could not be looked at.
    pub fn find(window: u32) -> Option<Found> {
        let mut displays = [0u32; 16];
        let mut count = 0u32;
        // SAFETY: writes at most the sixteen there is room for, and says how many.
        if unsafe { CGGetActiveDisplayList(16, displays.as_mut_ptr(), &mut count) } != 0 {
            return None;
        }
        let mut best = None;
        for display in displays.iter().take(count as usize) {
            // SAFETY: only answers where the screen is.
            let Some(picture) = picture(unsafe { CGDisplayBounds(*display) }, window) else {
                continue;
            };
            match read(picture) {
                found @ Found::Code(_) => return Some(found),
                Found::Nothing if best.is_some() => {}
                found => best = Some(found),
            }
        }
        best
    }

    #[cfg(test)]
    mod tests {
        // Named one by one: `use super::*` would bring in nothing more.
        use super::{picture, read, Found, Rect};

        /// Needs a window with a code in it, and one over it that is left out:
        ///   EVEN_QR_SHOWN=<window>,<x>,<y>,<width>,<height> cargo test reads_the_screen -- --ignored
        #[test]
        #[ignore = "needs a window that shows a code"]
        fn reads_the_screen() {
            let shown = std::env::var("EVEN_QR_SHOWN").expect("EVEN_QR_SHOWN");
            let n: Vec<f64> = shown.split(',').map(|part| part.parse().unwrap()).collect();
            let rect = Rect {
                x: n[1],
                y: n[2],
                width: n[3],
                height: n[4],
            };
            let picture = picture(rect, n[0] as u32).expect("a picture");
            assert!(matches!(read(picture), Found::Code(_)));
        }
    }
}

#[cfg(test)]
mod tests {
    // Named one by one: `use super::*` isn't used in this app's tests.
    use super::{read, read_bytes, Found};
    use even_vault_core::totp::parse_totp;
    use image::GrayImage;

    /// Parts of pictures of made-up pages; the secrets are the RFC's test values.
    #[test]
    fn reads_codes_as_sites_show_them() {
        let pictures: [(&str, &[u8]); 4] = [
            ("small", include_bytes!("../tests/fixtures/qr/small1x.png")),
            ("light on dark", include_bytes!("../tests/fixtures/qr/inverted.png")),
            ("round, with a logo", include_bytes!("../tests/fixtures/qr/rounded.png")),
            ("a long address", include_bytes!("../tests/fixtures/qr/long.png")),
        ];
        for (name, bytes) in pictures {
            match read_bytes(bytes) {
                Some(Found::Code(text)) => assert!(parse_totp(&text).is_some(), "{name}"),
                other => panic!("{name}: {other:?}"),
            }
        }
    }

    #[test]
    fn finds_nothing_where_nothing_is() {
        assert_eq!(read(GrayImage::new(300, 200)), Found::Nothing);
        assert_eq!(read(GrayImage::new(0, 0)), Found::Nothing);
        assert_eq!(read_bytes(b"not a picture"), None);
    }
}
