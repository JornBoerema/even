use super::*;

pub const MIN_WIDTH: f32 = 800.;
pub fn min_size() -> Size<Pixels> {
    size(px(MIN_WIDTH), px(TOP + 80.))
}

// The legacy editor sizes the window in display points, then fits the physical
// pixels into the area below the titlebar, including after a manual resize.
pub fn window_size(photo: &Picture, visible: Size<Pixels>) -> Size<Pixels> {
    let w = photo.width as f32 / photo.scale;
    let h = photo.height as f32 / photo.scale;
    let max_w = (f32::from(visible.width) - 32.).clamp(MIN_WIDTH, 1100.);
    let max_h = (f32::from(visible.height) - TOP - 64.).clamp(80., 760.);
    let fit = (max_w / w).min(max_h / h).min(1.);
    size(px((w * fit).max(MIN_WIDTH)), px((h * fit).max(80.) + TOP))
}

/// Where the visible part of the image sits in the window. `left`, `top`,
/// `width` and `height` describe that part; `origin` is its top left corner in
/// image pixels, and `pad` the backdrop around it in image pixels.
#[derive(Clone, Copy)]
pub(super) struct Layout {
    pub left: f32,
    pub top: f32,
    pub scale: f32,
    pub width: f32,
    pub height: f32,
    pub origin: Pt,
    pub pad: f32,
}
impl Layout {
    pub fn new(size: Size<Pixels>, p: &Picture) -> Self {
        let full = Region::between(Pt::default(), Pt::new(p.width as f32, p.height as f32));
        Self::framed(size, full, 0.)
    }
    pub fn framed(size: Size<Pixels>, area: Region, pad: f32) -> Self {
        let w = f32::from(size.width);
        let h = (f32::from(size.height) - TOP).max(1.);
        let (aw, ah) = (area.width().max(1.), area.height().max(1.));
        let scale = (w.max(1.) / (aw + 2. * pad)).min(h / (ah + 2. * pad));
        let width = aw * scale;
        let height = ah * scale;
        Self {
            left: (w - width) / 2.,
            top: TOP + (h - height) / 2.,
            scale,
            width,
            height,
            origin: area.a,
            pad,
        }
    }
    pub fn at(self, p: Point<Pixels>) -> Pt {
        Pt::new(
            (f32::from(p.x) - self.left) / self.scale + self.origin.x,
            (f32::from(p.y) - self.top) / self.scale + self.origin.y,
        )
    }
    pub fn position(self, p: Pt) -> Point<Pixels> {
        point(
            px(self.left + (p.x - self.origin.x) * self.scale),
            px(self.top + (p.y - self.origin.y) * self.scale),
        )
    }
}

#[derive(Clone, Copy)]
pub(super) struct Handle(i8, i8);
impl Handle {
    pub const ALL: [Self; 8] = [
        Self(-1, -1),
        Self(0, -1),
        Self(1, -1),
        Self(-1, 0),
        Self(1, 0),
        Self(-1, 1),
        Self(0, 1),
        Self(1, 1),
    ];
    pub fn cursor(self) -> CursorStyle {
        match (self.0, self.1) {
            (0, _) => CursorStyle::ResizeUpDown,
            (_, 0) => CursorStyle::ResizeLeftRight,
            (x, y) if x == y => CursorStyle::ResizeUpLeftDownRight,
            _ => CursorStyle::ResizeUpRightDownLeft,
        }
    }
    pub fn center(self, r: Region) -> Pt {
        fn axis(dir: i8, lo: f32, hi: f32) -> f32 {
            match dir {
                -1 => lo,
                1 => hi,
                _ => (lo + hi) / 2.,
            }
        }
        Pt::new(axis(self.0, r.a.x, r.b.x), axis(self.1, r.a.y, r.b.y))
    }
    pub fn resize(self, r: Region, dx: f32, dy: f32) -> [Pt; 2] {
        let Region { mut a, mut b } = r;
        match self.0 {
            -1 => a.x = (a.x + dx).min(b.x - 3.),
            1 => b.x = (b.x + dx).max(a.x + 3.),
            _ => {}
        }
        match self.1 {
            -1 => a.y = (a.y + dy).min(b.y - 3.),
            1 => b.y = (b.y + dy).max(a.y + 3.),
            _ => {}
        }
        [a, b]
    }
}

#[cfg(test)]
mod tests {
    use super::{min_size, point, px, size, window_size, Handle, Layout, Picture, Pt, Region};
    fn picture(w: u32, h: u32, scale: f32) -> Picture {
        Picture::from(crate::capture::Capture::new(
            image::RgbaImage::new(w, h),
            scale,
        ))
    }
    #[test]
    fn sizing_fits_display_and_centers_narrow_captures() {
        let screen = size(px(1512.), px(940.));
        let p = picture(1920, 1080, 2.);
        let s = window_size(&p, screen);
        assert_eq!(s, size(px(960.), px(588.)));
        let layout = Layout::new(s, &p);
        assert_eq!((layout.left, layout.top, layout.scale), (0., 48., 0.5));
        assert_eq!(layout.at(point(px(960.), px(588.))), Pt::new(1920., 1080.));
        let p = picture(100, 300, 1.);
        let s = window_size(&p, screen);
        assert_eq!(s, size(px(800.), px(348.)));
        assert_eq!(Layout::new(s, &p).left, 350.);
        assert_eq!(
            window_size(&picture(2200, 1520, 1.), screen),
            size(px(1100.), px(808.))
        );
        assert_eq!(window_size(&picture(15, 10, 1.), screen), min_size());
    }
    #[test]
    fn handles_preserve_opposite_edges_and_cannot_flip() {
        let r = Region::between(Pt::new(10., 10.), Pt::new(100., 60.));
        for h in Handle::ALL {
            let [a, b] = h.resize(r, 200., 200.);
            assert!(b.x - a.x >= 3. && b.y - a.y >= 3.);
            if h.0 != -1 {
                assert_eq!(a.x, r.a.x)
            }
            if h.0 != 1 {
                assert_eq!(b.x, r.b.x)
            }
            if h.1 != -1 {
                assert_eq!(a.y, r.a.y)
            }
            if h.1 != 1 {
                assert_eq!(b.y, r.b.y)
            }
        }
    }
    #[test]
    fn cropped_and_padded_layouts_map_back_to_image_pixels() {
        let area = Region::between(Pt::new(200., 100.), Pt::new(600., 300.));
        // 400 × 200 plus 50 on each side fills 500 × 300 at scale 2.
        let layout = Layout::framed(size(px(1000.), px(600. + 48.)), area, 50.);
        assert_eq!(layout.scale, 2.);
        assert_eq!((layout.left, layout.top), (100., 148.));
        assert_eq!(layout.at(point(px(100.), px(148.))), Pt::new(200., 100.));
        assert_eq!(
            layout.position(Pt::new(600., 300.)),
            point(px(900.), px(548.))
        );
    }
}
