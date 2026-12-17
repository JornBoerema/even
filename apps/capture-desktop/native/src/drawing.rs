//! Annotations live in original image pixels. The editor and PNG/clipboard
//! export use exactly the same rasterizer, independent of window size and DPI.
use crate::pixels::{Picture, Pt, Region};
use image::RgbaImage;
use std::sync::{Arc, OnceLock};
use tiny_skia::{
    Color, FillRule, FilterQuality, GradientStop, IntSize, LineCap, LineJoin, LinearGradient,
    Paint, PathBuilder, Pattern, Pixmap, Point, Rect, SpreadMode, Stroke, Transform,
};
use ttf_parser::{Face, OutlineBuilder};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Tool {
    Select,
    Arrow,
    Rect,
    Oval,
    Line,
    Pen,
    Highlight,
    Text,
    Step,
    Mosaic,
}

pub const TOOLS: [(Tool, &str, &str, &str); 10] = [
    (
        Tool::Select,
        "v",
        "Selecteren en verplaatsen",
        "Select and move",
    ),
    (Tool::Arrow, "a", "Pijl", "Arrow"),
    (Tool::Rect, "r", "Rechthoek", "Rectangle"),
    (Tool::Oval, "o", "Ellips", "Ellipse"),
    (Tool::Line, "l", "Lijn", "Line"),
    (Tool::Pen, "p", "Pen", "Pen"),
    (Tool::Highlight, "h", "Markeerstift", "Highlighter"),
    (Tool::Text, "t", "Tekst", "Text"),
    (Tool::Step, "n", "Genummerde stap", "Numbered step"),
    (Tool::Mosaic, "b", "Vervagen", "Blur"),
];

#[derive(Clone, Debug, PartialEq)]
pub struct Mark {
    pub tool: Tool,
    pub points: Vec<Pt>,
    pub color: u32,
    pub weight: f32,
    pub text: String,
}

impl Mark {
    pub fn new(tool: Tool, start: Pt, color: u32, weight: f32) -> Self {
        Self {
            tool,
            points: vec![start, start],
            color,
            weight,
            text: String::new(),
        }
    }
    pub fn drag(&mut self, p: Pt, shift: bool) {
        let start = self.points[0];
        let dx = p.x - start.x;
        let dy = p.y - start.y;
        let end = if shift {
            match self.tool {
                Tool::Arrow | Tool::Line => {
                    let snap = std::f32::consts::FRAC_PI_4;
                    let angle = (dy.atan2(dx) / snap).round() * snap;
                    Pt::new(
                        start.x + angle.cos() * dx.hypot(dy),
                        start.y + angle.sin() * dx.hypot(dy),
                    )
                }
                Tool::Rect | Tool::Oval => {
                    let side = dx.abs().max(dy.abs());
                    Pt::new(start.x + side * dx.signum(), start.y + side * dy.signum())
                }
                _ => p,
            }
        } else {
            p
        };
        match self.tool {
            Tool::Pen | Tool::Highlight if self.points.last().unwrap().dist(p) >= 1.0 => {
                if self.points.len() == 2 && self.points[1] == start {
                    self.points[1] = p;
                } else {
                    self.points.push(p);
                }
            }
            Tool::Pen | Tool::Highlight | Tool::Step | Tool::Text => (),
            _ => self.points[1] = end,
        }
    }
    pub fn frame(&self) -> Region {
        Region::between(self.points[0], self.points[1])
    }
    pub fn valid(&self, minimum: f32) -> bool {
        let (a, b) = (self.points[0], self.points[1]);
        match self.tool {
            Tool::Select => false,
            Tool::Step | Tool::Text => !self.text.trim().is_empty(),
            Tool::Pen | Tool::Highlight => self.points.len() > 2 || a.dist(b) > minimum,
            Tool::Arrow | Tool::Line => a.dist(b) > minimum,
            _ => (a.x - b.x).abs() > minimum && (a.y - b.y).abs() > minimum,
        }
    }
    pub fn bounds(&self) -> Region {
        let w = self.weight;
        let a = self.points[0];
        let mut r = Region::between(a, self.points[1]);
        match self.tool {
            Tool::Text => {
                let size = 7. * w;
                let width = self
                    .text
                    .split('\n')
                    .map(|l| text_width(l, size))
                    .fold(0., f32::max);
                r.b = Pt::new(
                    a.x + width,
                    a.y + size * self.text.split('\n').count() as f32,
                );
                r.pad(w * 2. + 1.)
            }
            Tool::Step => r.pad(w * 7.25 + 1.),
            Tool::Pen | Tool::Highlight => {
                for p in &self.points {
                    r.a.x = r.a.x.min(p.x);
                    r.a.y = r.a.y.min(p.y);
                    r.b.x = r.b.x.max(p.x);
                    r.b.y = r.b.y.max(p.y);
                }
                if self.tool == Tool::Pen {
                    // Include the control polygon so a smooth turn is never clipped.
                    for triple in self.points.windows(3) {
                        for p in controls(triple) {
                            r.a.x = r.a.x.min(p.x);
                            r.a.y = r.a.y.min(p.y);
                            r.b.x = r.b.x.max(p.x);
                            r.b.y = r.b.y.max(p.y);
                        }
                    }
                }
                r.pad(if self.tool == Tool::Highlight {
                    3. * w + 1.
                } else {
                    w + 1.
                })
            }
            Tool::Mosaic => r,
            Tool::Arrow => r.pad(4.2 * w + 1.),
            _ => r.pad(w + 1.),
        }
    }

    pub fn hit(&self, p: Pt, tolerance: f32) -> bool {
        if !self.bounds().pad(tolerance + self.weight).contains(p) {
            return false;
        }
        match self.tool {
            Tool::Rect => {
                let frame = self.frame();
                let radius = tolerance + self.weight / 2.;
                frame.pad(radius).contains(p) && !frame.pad(-radius).contains(p)
            }
            Tool::Oval => {
                let r = self.frame();
                let rx = r.width() / 2.;
                let ry = r.height() / 2.;
                let (x, y) = (p.x - r.a.x - rx, p.y - r.a.y - ry);
                let d = tolerance + self.weight / 2.;
                let ellipse = |pad: f32| (x / (rx + pad)).powi(2) + (y / (ry + pad)).powi(2) <= 1.;
                ellipse(d) && (rx <= d || ry <= d || !ellipse(-d))
            }
            Tool::Step => self.points[0].dist(p) <= 5.25 * self.weight + tolerance,
            Tool::Arrow | Tool::Line | Tool::Pen | Tool::Highlight => {
                self.points.windows(2).any(|s| {
                    let a = s[0];
                    let b = s[1];
                    let dx = b.x - a.x;
                    let dy = b.y - a.y;
                    let t = (((p.x - a.x) * dx + (p.y - a.y) * dy)
                        / (dx * dx + dy * dy).max(0.001))
                    .clamp(0., 1.);
                    let radius = if self.tool == Tool::Highlight {
                        2.5 * self.weight
                    } else {
                        2. * self.weight
                    };
                    Pt::new(a.x + t * dx, a.y + t * dy).dist(p) <= tolerance + radius
                })
            }
            _ => true,
        }
    }

    pub fn raster(&self, photo: &Picture) -> Option<(u32, u32, RgbaImage)> {
        let (x, y, w, h) = self.bounds().clipped(photo)?;
        let weight = self.weight;
        if self.tool == Tool::Mosaic {
            return Some((
                x,
                y,
                pixelate(
                    photo,
                    x,
                    y,
                    w,
                    h,
                    (w.min(h) as f32 / 5.).round().clamp(6., 32.) as u32,
                ),
            ));
        }
        let mut canvas = Pixmap::new(w, h)?;
        let mut paint = Paint::default();
        let c = self.color;
        let alpha = if self.tool == Tool::Highlight {
            102
        } else {
            255
        };
        paint.set_color_rgba8((c >> 16) as u8, (c >> 8) as u8, c as u8, alpha);
        let map = |p: Pt| Pt::new(p.x - x as f32, p.y - y as f32);
        let a = map(self.points[0]);
        let b = map(self.points[1]);
        let r = Region::between(a, b);
        let mut path = PathBuilder::new();
        let mut stroke = Stroke {
            width: weight,
            line_cap: LineCap::Round,
            line_join: LineJoin::Round,
            ..Default::default()
        };
        match self.tool {
            Tool::Rect | Tool::Oval => {
                let rect = Rect::from_xywh(r.a.x, r.a.y, r.width(), r.height())?;
                if self.tool == Tool::Rect {
                    let d = weight.min(r.width() / 2.).min(r.height() / 2.);
                    let (l, t, u, b) = (r.a.x, r.a.y, r.b.x, r.b.y);
                    path.move_to(l + d, t);
                    path.line_to(u - d, t);
                    path.quad_to(u, t, u, t + d);
                    path.line_to(u, b - d);
                    path.quad_to(u, b, u - d, b);
                    path.line_to(l + d, b);
                    path.quad_to(l, b, l, b - d);
                    path.line_to(l, t + d);
                    path.quad_to(l, t, l + d, t);
                    path.close();
                } else {
                    path.push_oval(rect)
                }
            }
            Tool::Arrow | Tool::Line => {
                path.move_to(a.x, a.y);
                path.line_to(b.x, b.y);
                if self.tool == Tool::Arrow && a != b {
                    let distance = a.dist(b);
                    let dx = (a.x - b.x) * weight * 3.2 / distance;
                    let dy = (a.y - b.y) * weight * 3.2 / distance;
                    path.move_to(b.x, b.y);
                    path.line_to(b.x + dx - dy / 2., b.y + dy + dx / 2.);
                    path.line_to(b.x + dx + dy / 2., b.y + dy - dx / 2.);
                    path.close();
                    let arrow = path.finish()?;
                    canvas.fill_path(
                        &arrow,
                        &paint,
                        FillRule::Winding,
                        Transform::identity(),
                        None,
                    );
                    canvas.stroke_path(&arrow, &paint, &stroke, Transform::identity(), None);
                    return Some((x, y, straight_rgba(canvas)));
                }
            }
            Tool::Pen | Tool::Highlight => {
                path.move_to(a.x, a.y);
                if self.tool == Tool::Highlight || self.points.len() == 2 {
                    if self.tool == Tool::Highlight {
                        stroke.width *= 5.;
                    }
                    for p in &self.points[1..] {
                        let q = map(*p);
                        path.line_to(q.x, q.y);
                    }
                } else {
                    let mut previous = None::<Pt>;
                    for triple in self.points.windows(3) {
                        let [left, right] = controls(triple).map(map);
                        let q = map(triple[1]);
                        if let Some(from) = previous {
                            path.cubic_to(from.x, from.y, left.x, left.y, q.x, q.y);
                        } else {
                            path.quad_to(left.x, left.y, q.x, q.y);
                        }
                        previous = Some(right);
                    }
                    if let Some(from) = previous {
                        let last = map(*self.points.last()?);
                        path.quad_to(from.x, from.y, last.x, last.y);
                    }
                }
            }
            Tool::Step => {
                let radius = weight * 5.25;
                path.push_circle(a.x, a.y, radius);
                fill(&mut canvas, path, &paint);
                let ink = if matches!(c, 0xffffff | 0xfacc15) {
                    17
                } else {
                    255
                };
                paint.set_color_rgba8(ink, ink, ink, 255);
                let size = (radius * 1.1).min(radius * 1.9 / text_width(&self.text, 1.).max(0.01));
                fill(
                    &mut canvas,
                    letters(
                        &self.text,
                        a.x - text_width(&self.text, size) / 2.,
                        a.y + baseline(size) - size / 2.,
                        size,
                    ),
                    &paint,
                );
                return Some((x, y, with_shadow(canvas, weight, 0, 0.35)));
            }
            Tool::Text => {
                let size = 7. * weight;
                for (i, line) in self.text.split('\n').enumerate() {
                    fill(
                        &mut canvas,
                        letters(line, a.x, a.y + baseline(size) + size * i as f32, size),
                        &paint,
                    );
                }
                let shade = if c == 0x111111 { 255 } else { 0 };
                return Some((x, y, with_shadow(canvas, weight, shade, 0.5)));
            }
            Tool::Select => return None,
            Tool::Mosaic => unreachable!(),
        }
        canvas.stroke_path(
            &path.finish()?,
            &paint,
            &stroke,
            Transform::identity(),
            None,
        );
        Some((x, y, straight_rgba(canvas)))
    }
}

// Match the old open pen spline (tension 0.4) with quadratic end caps.
fn controls(points: &[Pt]) -> [Pt; 2] {
    let (a, b, c) = (points[0], points[1], points[2]);
    let (left, right) = (a.dist(b), b.dist(c));
    let offset = |distance: f32| {
        let t = 0.4 * distance / (left + right).max(f32::EPSILON);
        Pt::new(b.x + t * (c.x - a.x), b.y + t * (c.y - a.y))
    };
    [offset(-left), offset(right)]
}

fn with_shadow(canvas: Pixmap, width: f32, shade: u8, opacity: f32) -> RgbaImage {
    let ink = straight_rgba(canvas);
    let alpha = image::GrayImage::from_fn(ink.width(), ink.height(), |x, y| {
        image::Luma([ink.get_pixel(x, y)[3]])
    });
    let blur = image::imageops::blur(&alpha, width / 2.);
    let mut result = RgbaImage::from_fn(ink.width(), ink.height(), |x, y| {
        image::Rgba([
            shade,
            shade,
            shade,
            (blur.get_pixel(x, y)[0] as f32 * opacity).round() as u8,
        ])
    });
    image::imageops::overlay(&mut result, &ink, 0, 0);
    result
}

fn straight_rgba(canvas: Pixmap) -> RgbaImage {
    let (w, h) = (canvas.width(), canvas.height());
    let mut bytes = canvas.take();
    for p in bytes.as_chunks_mut::<4>().0 {
        let a = p[3] as u32;
        if a > 0 && a < 255 {
            for c in &mut p[..3] {
                *c = ((*c as u32 * 255 + a / 2) / a).min(255) as u8;
            }
        }
    }
    RgbaImage::from_raw(w, h, bytes).unwrap()
}

fn pixelate(photo: &Picture, x: u32, y: u32, w: u32, h: u32, block: u32) -> RgbaImage {
    let mut result = RgbaImage::new(w, h);
    for row in (0..h).step_by(block as usize) {
        for col in (0..w).step_by(block as usize) {
            let right = (col + block).min(w);
            let bottom = (row + block).min(h);
            let mut sum = [0_u32; 3];
            for v in row..bottom {
                let offset = (((y + v) * photo.width + x + col) * 4) as usize;
                for bgra in photo.bytes()[offset..offset + (right - col) as usize * 4]
                    .as_chunks::<4>()
                    .0
                {
                    for i in 0..3 {
                        sum[i] += bgra[2 - i] as u32;
                    }
                }
            }
            let n = (bottom - row) * (right - col);
            let pixel = image::Rgba([
                (sum[0] / n) as u8,
                (sum[1] / n) as u8,
                (sum[2] / n) as u8,
                255,
            ]);
            for v in row..bottom {
                for u in col..right {
                    result.put_pixel(u, v, pixel)
                }
            }
        }
    }
    result
}

fn fill(canvas: &mut Pixmap, path: PathBuilder, paint: &Paint) {
    if let Some(path) = path.finish() {
        canvas.fill_path(&path, paint, FillRule::Winding, Transform::identity(), None);
    }
}

fn font() -> &'static Face<'static> {
    static FONT: OnceLock<Face<'static>> = OnceLock::new();
    FONT.get_or_init(|| {
        Face::parse(
            include_bytes!("../../../even-native/assets/fonts/Inter-Bold.ttf"),
            0,
        )
        .unwrap()
    })
}
fn baseline(size: f32) -> f32 {
    let f = font();
    (1. + (f.ascender() - f.descender().abs()) as f32 / f.units_per_em() as f32) * size / 2.
}
pub fn text_width(text: &str, size: f32) -> f32 {
    let face = font();
    let units: u64 = text
        .chars()
        .map(|ch| {
            face.glyph_hor_advance(face.glyph_index(ch).unwrap_or_default())
                .unwrap_or_default() as u64
        })
        .sum();
    units as f32 * size / face.units_per_em() as f32
}
struct Glyph {
    path: PathBuilder,
    x: f32,
    y: f32,
    s: f32,
}
impl OutlineBuilder for Glyph {
    fn move_to(&mut self, x: f32, y: f32) {
        self.path.move_to(self.x + self.s * x, self.y - self.s * y)
    }
    fn line_to(&mut self, x: f32, y: f32) {
        self.path.line_to(self.x + self.s * x, self.y - self.s * y)
    }
    fn quad_to(&mut self, x1: f32, y1: f32, x: f32, y: f32) {
        self.path.quad_to(
            self.x + self.s * x1,
            self.y - self.s * y1,
            self.x + self.s * x,
            self.y - self.s * y,
        )
    }
    fn curve_to(&mut self, x1: f32, y1: f32, x2: f32, y2: f32, x: f32, y: f32) {
        self.path.cubic_to(
            self.x + self.s * x1,
            self.y - self.s * y1,
            self.x + self.s * x2,
            self.y - self.s * y2,
            self.x + self.s * x,
            self.y - self.s * y,
        )
    }
    fn close(&mut self) {
        self.path.close()
    }
}
fn letters(text: &str, x: f32, y: f32, size: f32) -> PathBuilder {
    let face = font();
    let mut builder = Glyph {
        path: PathBuilder::new(),
        x,
        y,
        s: size / face.units_per_em() as f32,
    };
    for c in text.chars() {
        let id = face.glyph_index(c).unwrap_or_default();
        face.outline_glyph(id, &mut builder);
        builder.x += face.glyph_hor_advance(id).unwrap_or_default() as f32 * builder.s;
    }
    builder.path
}

pub type Marks = Vec<Arc<Mark>>;

/// Gradient presets for the backdrop, as (top left, bottom right).
pub const GRADIENTS: [(u32, u32, &str, &str); 6] = [
    (0xffc27a, 0xf0602b, "Oranje", "Orange"),
    (0xf9a8d4, 0xa78bfa, "Roze", "Pink"),
    (0x7dd3fc, 0x6366f1, "Blauw", "Blue"),
    (0xa7f3d0, 0x0f9f6e, "Groen", "Green"),
    (0xf5f5f4, 0xd6d3d1, "Licht", "Light"),
    (0x52525b, 0x18181b, "Donker", "Dark"),
];
/// Space around the screenshot as a share of its longest side.
pub const PADDINGS: [(f32, &str, &str); 3] = [
    (0.05, "Smal", "Narrow"),
    (0.09, "Normaal", "Medium"),
    (0.14, "Breed", "Wide"),
];

/// A gradient with space, rounded corners and a soft shadow around the image.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Backdrop {
    pub colors: usize,
    pub padding: usize,
}
impl Default for Backdrop {
    fn default() -> Self {
        Self {
            colors: 0,
            padding: 1,
        }
    }
}
impl Backdrop {
    pub fn padding(self, width: f32, height: f32) -> f32 {
        (width.max(height) * PADDINGS[self.padding].0)
            .round()
            .max(16.)
    }
    /// Corner radius in image pixels: 10 points on the captured display.
    pub fn radius(self, scale: f32, width: f32, height: f32) -> f32 {
        (10. * scale).min(width.min(height) / 2.)
    }
    /// Shadow blur (standard deviation) and vertical offset in image pixels.
    pub fn shadow(self, padding: f32) -> (f32, f32) {
        (padding * 0.22, padding * 0.1)
    }
    pub fn colors(self) -> (u32, u32) {
        let (from, to, _, _) = GRADIENTS[self.colors];
        (from, to)
    }
}

/// Everything the editor changes on top of the original pixels.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Edits {
    pub marks: Marks,
    /// The part of the image to keep, in whole image pixels.
    pub crop: Option<Region>,
    pub backdrop: Option<Backdrop>,
}
impl Edits {
    #[cfg(test)]
    pub fn marks(marks: Marks) -> Self {
        Self {
            marks,
            ..Self::default()
        }
    }
    /// The visible part of the image, in image pixels.
    pub fn area(&self, photo: &Picture) -> Region {
        self.crop.unwrap_or(Region::between(
            Pt::default(),
            Pt::new(photo.width as f32, photo.height as f32),
        ))
    }
    /// Width and height of the exported image.
    pub fn size(&self, photo: &Picture) -> (u32, u32) {
        let area = self.area(photo);
        let pad = self
            .backdrop
            .map_or(0., |b| b.padding(area.width(), area.height()));
        (
            (area.width() + 2. * pad).round() as u32,
            (area.height() + 2. * pad).round() as u32,
        )
    }
}

/// Whole pixels inside the image, or None to keep the entire image.
pub fn crop_region(r: Region, photo: &Picture) -> Option<Region> {
    let (w, h) = (photo.width as f32, photo.height as f32);
    let a = Pt::new(r.a.x.round().clamp(0., w), r.a.y.round().clamp(0., h));
    let b = Pt::new(r.b.x.round().clamp(0., w), r.b.y.round().clamp(0., h));
    let full = a.x <= 0. && a.y <= 0. && b.x >= w && b.y >= h;
    (!full && b.x - a.x >= 1. && b.y - a.y >= 1.).then(|| Region::between(a, b))
}

#[derive(Default)]
pub struct Document {
    pub now: Edits,
    undo: Vec<Edits>,
    redo: Vec<Edits>,
}
impl Document {
    pub fn next_step(&self) -> u32 {
        self.now
            .marks
            .iter()
            .filter(|m| m.tool == Tool::Step)
            .filter_map(|m| m.text.parse::<u32>().ok())
            .max()
            .unwrap_or(0)
            + 1
    }
    pub fn commit(&mut self, marks: Marks) {
        let next = Edits {
            marks,
            ..self.now.clone()
        };
        self.apply(next);
    }
    pub fn apply(&mut self, next: Edits) {
        if self.now == next {
            return;
        }
        if self.undo.len() >= 100 {
            self.undo.remove(0);
        }
        self.undo.push(std::mem::replace(&mut self.now, next));
        self.redo.clear();
    }
    pub fn undo(&mut self) {
        if let Some(prev) = self.undo.pop() {
            self.redo.push(std::mem::replace(&mut self.now, prev));
        }
    }
    pub fn redo(&mut self) {
        if let Some(next) = self.redo.pop() {
            self.undo.push(std::mem::replace(&mut self.now, next));
        }
    }
    pub fn can_undo(&self) -> bool {
        !self.undo.is_empty()
    }
    pub fn can_redo(&self) -> bool {
        !self.redo.is_empty()
    }
}

pub fn export(photo: &Picture, edits: &Edits) -> RgbaImage {
    let mut image = photo.rgba();
    for mark in &edits.marks {
        if let Some((x, y, layer)) = mark.raster(photo) {
            image::imageops::overlay(&mut image, &layer, x.into(), y.into());
        }
    }
    if let Some((x, y, w, h)) = edits.crop.and_then(|r| r.clipped(photo)) {
        image = image::imageops::crop_imm(&image, x, y, w, h).to_image();
    }
    match edits.backdrop {
        Some(b) => backdrop(&image, b, photo.scale),
        None => image,
    }
}

fn color(c: u32) -> Color {
    Color::from_rgba8((c >> 16) as u8, (c >> 8) as u8, c as u8, 255)
}
fn rounded(path: &mut PathBuilder, x: f32, y: f32, w: f32, h: f32, r: f32) {
    // Circular corners from cubic arcs (kappa = 0.5523).
    let k = r * 0.4477;
    let (u, b) = (x + w, y + h);
    path.move_to(x + r, y);
    path.line_to(u - r, y);
    path.cubic_to(u - k, y, u, y + k, u, y + r);
    path.line_to(u, b - r);
    path.cubic_to(u, b - k, u - k, b, u - r, b);
    path.line_to(x + r, b);
    path.cubic_to(x + k, b, x, b - k, x, b - r);
    path.line_to(x, y + r);
    path.cubic_to(x, y + k, x + k, y, x + r, y);
    path.close();
}

/// CSS `linear-gradient(135deg, …)`, which the editor uses for its preview.
fn gradient(w: f32, h: f32, from: u32, to: u32) -> Option<tiny_skia::Shader<'static>> {
    let half = (w + h) * std::f32::consts::FRAC_1_SQRT_2 / 2.;
    let d = std::f32::consts::FRAC_1_SQRT_2 * half;
    let (cx, cy) = (w / 2., h / 2.);
    LinearGradient::new(
        Point::from_xy(cx - d, cy - d),
        Point::from_xy(cx + d, cy + d),
        vec![
            GradientStop::new(0., color(from)),
            GradientStop::new(1., color(to)),
        ],
        SpreadMode::Pad,
        Transform::identity(),
    )
}

pub fn backdrop(content: &RgbaImage, b: Backdrop, scale: f32) -> RgbaImage {
    let (w, h) = (content.width() as f32, content.height() as f32);
    let pad = b.padding(w, h);
    let (cw, ch) = ((w + 2. * pad).round() as u32, (h + 2. * pad).round() as u32);
    let Some(mut canvas) = Pixmap::new(cw, ch) else {
        return content.clone();
    };
    let (from, to) = b.colors();
    let mut paint = Paint::default();
    if let Some(shader) = gradient(cw as f32, ch as f32, from, to) {
        paint.shader = shader;
    }
    if let Some(rect) = Rect::from_xywh(0., 0., cw as f32, ch as f32) {
        canvas.fill_rect(rect, &paint, Transform::identity(), None);
    }
    let radius = b.radius(scale, w, h);
    let (sigma, dy) = b.shadow(pad);
    // Blur a quarter-size mask: the shadow is soft, and a full-size blur of a
    // 5K capture would take seconds.
    let step = 4.;
    let (sw, sh) = (
        (cw as f32 / step).ceil() as u32,
        (ch as f32 / step).ceil() as u32,
    );
    if let Some(mut mask) = Pixmap::new(sw, sh) {
        let mut path = PathBuilder::new();
        rounded(
            &mut path,
            pad / step,
            (pad + dy) / step,
            w / step,
            h / step,
            radius / step,
        );
        let mut black = Paint::default();
        black.set_color_rgba8(0, 0, 0, 255);
        if let Some(path) = path.finish() {
            mask.fill_path(
                &path,
                &black,
                FillRule::Winding,
                Transform::identity(),
                None,
            );
        }
        let alpha = image::GrayImage::from_fn(sw, sh, |x, y| {
            image::Luma([mask.pixel(x, y).map_or(0, |p| p.alpha())])
        });
        let blurred = image::imageops::blur(&alpha, sigma / step);
        let shadow = image::imageops::resize(&blurred, cw, ch, image::imageops::Triangle);
        for (p, a) in canvas
            .data_mut()
            .as_chunks_mut::<4>()
            .0
            .iter_mut()
            .zip(shadow.as_raw())
        {
            let keep = 255 - (*a as u32 * 35 / 100);
            for c in &mut p[..3] {
                *c = ((*c as u32 * keep + 127) / 255) as u8;
            }
        }
    }
    let mut bytes = content.as_raw().clone();
    for p in bytes.as_chunks_mut::<4>().0 {
        let a = p[3] as u32;
        for c in &mut p[..3] {
            *c = ((*c as u32 * a + 127) / 255) as u8;
        }
    }
    let image = IntSize::from_wh(content.width(), content.height())
        .and_then(|size| Pixmap::from_vec(bytes, size));
    if let Some(image) = image {
        let mut path = PathBuilder::new();
        rounded(&mut path, pad, pad, w, h, radius);
        let mut paint = Paint {
            shader: Pattern::new(
                image.as_ref(),
                SpreadMode::Pad,
                FilterQuality::Nearest,
                1.,
                Transform::from_translate(pad, pad),
            ),
            ..Paint::default()
        };
        paint.anti_alias = true;
        if let Some(path) = path.finish() {
            canvas.fill_path(
                &path,
                &paint,
                FillRule::Winding,
                Transform::identity(),
                None,
            );
        }
    }
    straight_rgba(canvas)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::capture::Capture;

    #[test]
    fn numbering_continues_after_the_highest_remaining_step() {
        let mut doc = Document::default();
        for n in 1..=3 {
            assert_eq!(doc.next_step(), n);
            let mut step = Mark::new(Tool::Step, Pt::default(), 0, 3.);
            step.text = n.to_string();
            doc.now.marks.push(Arc::new(step));
        }
        doc.now.marks.remove(1);
        assert_eq!(doc.next_step(), 4);
        doc.now.marks.pop();
        assert_eq!(doc.next_step(), 2);
    }

    #[test]
    fn tiny_gestures_do_not_add_shapes() {
        let threshold = 3. / 0.5;
        for tool in [
            Tool::Line,
            Tool::Arrow,
            Tool::Rect,
            Tool::Oval,
            Tool::Mosaic,
            Tool::Pen,
            Tool::Highlight,
        ] {
            let mut mark = Mark::new(tool, Pt::default(), 0, 3.);
            assert!(!mark.valid(threshold));
            mark.drag(Pt::new(4., 4.), false);
            assert!(!mark.valid(threshold));
            mark.drag(Pt::new(7., 7.), false);
            assert!(mark.valid(threshold));
        }
    }

    #[test]
    fn pixelation_only_depends_on_image_and_selection() {
        let photo = Picture::from(Capture::new(
            RgbaImage::from_fn(160, 100, |x, y| image::Rgba([x as u8, y as u8, 0, 255])),
            2.,
        ));
        let mut mark = Mark::new(Tool::Mosaic, Pt::new(20., 25.), 0xff0000, 2.);
        mark.drag(Pt::new(100., 75.), false);
        let initial = mark.raster(&photo).unwrap();
        mark.weight = 6.;
        mark.color = 0xffffff;
        assert_eq!(initial, mark.raster(&photo).unwrap());
        assert_eq!(initial.2.get_pixel(0, 0), initial.2.get_pixel(9, 9));
        assert_ne!(initial.2.get_pixel(0, 0), initial.2.get_pixel(10, 10));
    }

    #[test]
    fn tools_export_at_original_size_and_stay_inside_bounds() {
        let photo = Picture::from(Capture::new(
            RgbaImage::from_fn(160, 100, |x, y| image::Rgba([x as u8, y as u8, 0, 255])),
            2.,
        ));
        for (tool, _, _, _) in TOOLS.into_iter().skip(1) {
            let mut m = Mark::new(tool, Pt::new(40., 40.), 0xff2000, 4.);
            m.text = "42".into();
            m.drag(Pt::new(190., 110.), false);
            let image = export(&photo, &Edits::marks(vec![Arc::new(m)]));
            assert_eq!(image.dimensions(), (160, 100));
            assert_ne!(image, photo.rgba(), "{tool:?}");
            assert_eq!(image.get_pixel(0, 0), photo.rgba().get_pixel(0, 0));
        }
    }
    #[test]
    fn undo_redo_and_branch() {
        let mut d = Document::default();
        let mark = Arc::new(Mark::new(Tool::Pen, Pt::default(), 0, 3.));
        d.commit(vec![mark.clone()]);
        d.commit(vec![]);
        d.undo();
        assert_eq!(d.now.marks.len(), 1);
        d.redo();
        assert!(d.now.marks.is_empty());
        d.undo();
        d.undo();
        d.commit(vec![mark]);
        assert!(!d.can_redo());
    }

    #[test]
    fn crop_is_undoable_and_keeps_marks_in_place() {
        let photo = Picture::from(Capture::new(
            RgbaImage::from_fn(160, 100, |x, y| image::Rgba([x as u8, y as u8, 0, 255])),
            2.,
        ));
        let mut d = Document::default();
        let mut m = Mark::new(Tool::Rect, Pt::new(30., 30.), 0xff2000, 2.);
        m.drag(Pt::new(60., 60.), false);
        d.commit(vec![Arc::new(m)]);
        let region = Region::between(Pt::new(20.4, 10.), Pt::new(120., 90.6));
        let crop = crop_region(region, &photo);
        assert_eq!(
            crop,
            Some(Region::between(Pt::new(20., 10.), Pt::new(120., 91.)))
        );
        d.apply(Edits {
            crop,
            ..d.now.clone()
        });
        let image = export(&photo, &d.now);
        assert_eq!(image.dimensions(), (100, 81));
        assert_eq!(image.get_pixel(0, 0), &image::Rgba([20, 10, 0, 255]));
        // The rectangle edge at x = 30 moves to x = 10 in the cropped image.
        assert_eq!(image.get_pixel(10, 30)[0], 0xff);
        d.undo();
        assert_eq!(d.now.crop, None);
        assert_eq!(d.now.marks.len(), 1);
        assert_eq!(
            crop_region(
                Region::between(Pt::new(-5., -5.), Pt::new(400., 400.)),
                &photo
            ),
            None
        );
    }
    #[test]
    fn backdrop_adds_space_and_keeps_the_image() {
        let photo = Picture::from(Capture::new(
            RgbaImage::from_fn(200, 100, |_, _| image::Rgba([10, 200, 30, 255])),
            1.,
        ));
        let edits = Edits {
            backdrop: Some(Backdrop::default()),
            ..Edits::default()
        };
        let image = export(&photo, &edits);
        let pad = Backdrop::default().padding(200., 100.) as u32;
        assert_eq!(image.dimensions(), (200 + 2 * pad, 100 + 2 * pad));
        assert_eq!(edits.size(&photo), image.dimensions());
        assert_eq!(
            image.get_pixel(pad + 100, pad + 50),
            &image::Rgba([10, 200, 30, 255])
        );
        // Rounded corner: the gradient shows at the very corner of the image.
        assert_ne!(image.get_pixel(pad, pad), &image::Rgba([10, 200, 30, 255]));
        let (from, to) = Backdrop::default().colors();
        let corner = image.get_pixel(0, 0);
        assert_eq!(corner[3], 255);
        assert!(
            (corner[0] as i32 - (from >> 16) as i32).abs() < 8,
            "{corner:?}"
        );
        let far = image.get_pixel(image.width() - 1, image.height() - 1);
        assert!((far[0] as i32 - (to >> 16) as i32).abs() < 8, "{far:?}");
    }
}
