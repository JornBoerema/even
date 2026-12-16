//! One shared BGRA buffer per screenshot. Only convert back to RGBA for I/O.
use crate::capture::Capture;
use gpui::RenderImage;
use image::{Frame, RgbaImage};
use std::sync::Arc;

#[derive(Clone)]
pub struct Picture {
    pub width: u32,
    pub height: u32,
    pub scale: f32,
    pub image: Arc<RenderImage>,
}

fn swap_channels(data: &mut [u8]) {
    for p in data.as_chunks_mut::<4>().0 {
        p.swap(0, 2);
    }
}

pub fn render(mut rgba: RgbaImage) -> Arc<RenderImage> {
    swap_channels(&mut rgba);
    Arc::new(RenderImage::new([Frame::new(rgba)]))
}

impl From<Capture> for Picture {
    fn from(capture: Capture) -> Self {
        Self {
            width: capture.image.width(),
            height: capture.image.height(),
            scale: capture.scale_factor.max(1.0),
            image: render(capture.image),
        }
    }
}

impl Picture {
    pub fn bytes(&self) -> &[u8] {
        self.image.as_bytes(0).expect("a Picture has one frame")
    }

    pub fn rgba(&self) -> RgbaImage {
        let mut bytes = self.bytes().to_vec();
        swap_channels(&mut bytes);
        RgbaImage::from_raw(self.width, self.height, bytes).unwrap()
    }

    // Round edges independently and copy only the selected rows, even on Retina.
    pub fn crop(&self, region: Region) -> Result<Self, String> {
        let (x, y, w, h) = region.clipped(self).ok_or("Lege selectie")?;
        let mut result = Vec::with_capacity((w as usize * h as usize) * 4);
        for row in y..y + h {
            let start = ((row * self.width + x) as usize) * 4;
            result.extend_from_slice(&self.bytes()[start..start + w as usize * 4]);
        }
        let bgra = RgbaImage::from_raw(w, h, result).unwrap();
        Ok(Self {
            width: w,
            height: h,
            scale: self.scale,
            image: Arc::new(RenderImage::new([Frame::new(bgra)])),
        })
    }
}

#[derive(Default, Debug, Clone, Copy, PartialEq)]
pub struct Pt {
    pub x: f32,
    pub y: f32,
}

impl Pt {
    pub fn new(x: f32, y: f32) -> Self {
        Self { x, y }
    }
    pub fn dist(self, other: Pt) -> f32 {
        (self.x - other.x).hypot(self.y - other.y)
    }
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Region {
    pub a: Pt,
    pub b: Pt,
}
impl Region {
    pub fn between(p: Pt, q: Pt) -> Self {
        Self {
            a: Pt::new(p.x.min(q.x), p.y.min(q.y)),
            b: Pt::new(p.x.max(q.x), p.y.max(q.y)),
        }
    }
    pub fn width(self) -> f32 {
        self.b.x - self.a.x
    }
    pub fn height(self) -> f32 {
        self.b.y - self.a.y
    }
    pub fn pad(self, d: f32) -> Self {
        Self {
            a: Pt::new(self.a.x - d, self.a.y - d),
            b: Pt::new(self.b.x + d, self.b.y + d),
        }
    }
    pub fn contains(self, p: Pt) -> bool {
        p.x >= self.a.x && p.x <= self.b.x && p.y >= self.a.y && p.y <= self.b.y
    }
    pub fn clipped(self, picture: &Picture) -> Option<(u32, u32, u32, u32)> {
        let x = self.a.x.round() as u32;
        let y = self.a.y.round() as u32;
        let end_x = (self.b.x.round() as u32).min(picture.width);
        let end_y = (self.b.y.round() as u32).min(picture.height);
        (end_x > x && end_y > y).then(|| (x, y, end_x - x, end_y - y))
    }
}

pub fn fullscreen(cursor: (f64, f64)) -> Result<Picture, String> {
    match xcap::Monitor::from_point(cursor.0.floor() as i32, cursor.1.floor() as i32) {
        Ok(screen) => monitor(&screen),
        Err(_) => crate::capture::fullscreen(cursor).map(Picture::from),
    }
}
pub fn monitor(m: &xcap::Monitor) -> Result<Picture, String> {
    let scale = m.scale_factor().unwrap_or(1.);
    #[cfg(target_os = "macos")]
    if let Some(photo) = m.id().ok().and_then(|id| display_bgra(id, scale)) {
        return Ok(photo);
    }
    m.capture_image()
        .map(|img| Capture::new(img, scale).into())
        .map_err(|e| e.to_string())
}

// Use the same CoreGraphics API as xcap 0.9. Its RGBA path makes two full
// copies and swaps BGRA to RGBA, which GPUI would have to swap straight back.
// Copy directly from the immutable provider, skipping row padding.
#[cfg(target_os = "macos")]
#[allow(deprecated)]
fn display_bgra(id: u32, scale: f32) -> Option<Picture> {
    use objc2_core_graphics::{
        CGDataProvider, CGDisplayBounds, CGImage, CGImageAlphaInfo, CGImageByteOrderInfo,
        CGWindowImageOption, CGWindowListCreateImage, CGWindowListOption,
    };
    let display = CGWindowListCreateImage(
        CGDisplayBounds(id),
        CGWindowListOption::OptionAll,
        0,
        CGWindowImageOption::Default,
    )?;
    let source = Some(&*display);
    if CGImage::bits_per_pixel(source) != 32
        || CGImage::bits_per_component(source) != 8
        || CGImage::byte_order_info(source) != CGImageByteOrderInfo::Order32Little
        || !matches!(
            CGImage::alpha_info(source),
            CGImageAlphaInfo::First
                | CGImageAlphaInfo::PremultipliedFirst
                | CGImageAlphaInfo::NoneSkipFirst
        )
    {
        return None;
    }
    let width = CGImage::width(source);
    let height = CGImage::height(source);
    let stride = CGImage::bytes_per_row(source);
    let provider = CGImage::data_provider(source)?;
    let data = CGDataProvider::data(Some(&provider))?;
    // The returned CFData is an immutable copy, kept alive until all rows are copied.
    let bytes = unsafe { data.as_bytes_unchecked() };
    let row = width.checked_mul(4)?;
    if width == 0 || height == 0 || stride < row || bytes.len() < stride.checked_mul(height)? {
        return None;
    }
    let mut buffer = Vec::with_capacity(row * height);
    for line in bytes.chunks_exact(stride).take(height) {
        buffer.extend_from_slice(&line[..row]);
    }
    let (width, height) = (width as u32, height as u32);
    let bgra = RgbaImage::from_raw(width, height, buffer)?;
    Some(Picture {
        width,
        height,
        scale,
        image: Arc::new(RenderImage::new([Frame::new(bgra)])),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn bgra_crop_and_export_are_lossless() {
        let original = RgbaImage::from_fn(11, 7, |x, y| image::Rgba([x as u8, y as u8, 149, 255]));
        let p = Picture::from(Capture::new(original.clone(), 2.0));
        assert_eq!(p.rgba(), original);
        let region = Region::between(Pt::new(14., 6.6), Pt::new(2.6, 1.3));
        assert_eq!(
            p.crop(region).unwrap().rgba(),
            image::imageops::crop_imm(&original, 3, 1, 8, 6).to_image()
        );
        assert!(p
            .crop(Region::between(Pt::new(-3., -4.), Pt::new(-1., 1.)))
            .is_err());
    }
}
