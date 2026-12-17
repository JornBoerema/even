//! Text recognition on the device. macOS uses the Vision framework; nothing
//! leaves the computer.
use image::RgbaImage;

pub const AVAILABLE: bool = cfg!(target_os = "macos");

#[cfg(target_os = "macos")]
pub fn recognize(image: &RgbaImage) -> Result<String, String> {
    use std::ffi::{c_char, CStr};
    unsafe extern "C" {
        fn capture_recognize_text(rgba: *const u8, width: usize, height: usize) -> *mut c_char;
        fn capture_free_text(text: *mut c_char);
    }
    let raw = unsafe {
        capture_recognize_text(
            image.as_raw().as_ptr(),
            image.width() as usize,
            image.height() as usize,
        )
    };
    if raw.is_null() {
        return Err("Tekstherkenning mislukt.".into());
    }
    let text = unsafe { CStr::from_ptr(raw) }
        .to_string_lossy()
        .trim()
        .to_owned();
    unsafe { capture_free_text(raw) };
    Ok(text)
}

#[cfg(not(target_os = "macos"))]
pub fn recognize(_: &RgbaImage) -> Result<String, String> {
    Err("Tekstherkenning is alleen beschikbaar op macOS.".into())
}

/// Recognise the text and put it on the clipboard. Returns the number of lines,
/// or zero when the image has no text (the clipboard is then left alone).
pub fn copy(image: &RgbaImage) -> Result<usize, String> {
    let text = recognize(image)?;
    if text.is_empty() {
        return Ok(0);
    }
    arboard::Clipboard::new()
        .and_then(|mut c| c.set_text(text.clone()))
        .map_err(|e| e.to_string())?;
    Ok(text.lines().count())
}

#[cfg(all(test, target_os = "macos"))]
mod tests {
    use super::*;
    use crate::{
        capture::Capture,
        drawing::{export, Edits, Mark, Tool},
        pixels::{Picture, Pt},
    };

    #[test]
    fn reads_rendered_text() {
        // Draw a label with the bundled font on a white image, then read it back.
        let photo = Picture::from(Capture::new(
            RgbaImage::from_pixel(900, 200, image::Rgba([255, 255, 255, 255])),
            1.,
        ));
        let mut mark = Mark::new(Tool::Text, Pt::new(30., 50.), 0x111111, 8.);
        mark.text = "Even vastleggen".into();
        let image = export(&photo, &Edits::marks(vec![std::sync::Arc::new(mark)]));
        let text = recognize(&image).unwrap();
        assert!(text.to_lowercase().contains("vastleggen"), "{text:?}");
        assert!(recognize(&photo.rgba()).unwrap().is_empty());
    }
}
