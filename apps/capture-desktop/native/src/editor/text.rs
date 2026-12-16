//! Inline labels have their own selection and undo state until committed.
//! GPUI's platform text service uses UTF-16. The document uses UTF-8 bytes.
use super::*;
use crate::drawing::text_width;
use std::ops::Range;
use unicode_segmentation::UnicodeSegmentation;

type Snapshot = (String, usize, usize);

pub(super) struct TextEdit {
    pub mark: Mark,
    pub original: Option<usize>,
    pub dragging: bool,
    anchor: usize,
    caret: usize,
    marked: Option<Range<usize>>,
    undo: Vec<Snapshot>,
    redo: Vec<Snapshot>,
}

fn byte_at_utf16(s: &str, offset: usize) -> usize {
    let mut n = 0;
    for (i, c) in s.char_indices() {
        n += c.len_utf16();
        if n > offset {
            return i;
        }
    }
    s.len()
}
fn bytes(s: &str, r: Range<usize>) -> Range<usize> {
    byte_at_utf16(s, r.start)..byte_at_utf16(s, r.end.max(r.start))
}
fn utf16(s: &str, r: Range<usize>) -> Range<usize> {
    s[..r.start].encode_utf16().count()..s[..r.end].encode_utf16().count()
}

impl TextEdit {
    pub fn new(mark: Mark, original: Option<usize>) -> Self {
        let end = mark.text.len();
        Self {
            mark,
            original,
            anchor: end,
            caret: end,
            marked: None,
            dragging: false,
            undo: vec![],
            redo: vec![],
        }
    }
    fn selection(&self) -> Range<usize> {
        self.anchor.min(self.caret)..self.anchor.max(self.caret)
    }
    fn snapshot(&self) -> Snapshot {
        (self.mark.text.clone(), self.anchor, self.caret)
    }
    fn restore(&mut self, redo: bool) {
        let snapshot = if redo {
            self.redo.pop()
        } else {
            self.undo.pop()
        };
        if let Some(state) = snapshot {
            let current = self.snapshot();
            if redo {
                self.undo.push(current)
            } else {
                self.redo.push(current)
            }
            (self.mark.text, self.anchor, self.caret) = state;
            self.marked = None;
        }
    }
    fn replace(&mut self, range: Option<Range<usize>>, s: &str) {
        let range = range
            .or_else(|| self.marked.clone())
            .unwrap_or_else(|| self.selection());
        if self.marked.is_none() {
            if self.undo.len() >= 100 {
                self.undo.remove(0);
            }
            self.undo.push(self.snapshot());
            self.redo.clear();
        }
        let value = s.replace("\r\n", "\n").replace('\r', "\n");
        self.caret = range.start + value.len();
        self.anchor = self.caret;
        self.mark.text.replace_range(range, &value);
        self.marked = None;
    }
    fn size(&self) -> f32 {
        self.mark.weight * 7.
    }
    fn local_position(&self, i: usize) -> Pt {
        let prefix = &self.mark.text[..i];
        let line = prefix.rsplit('\n').next().unwrap_or("");
        Pt::new(
            text_width(line, self.size()),
            prefix.matches('\n').count() as f32 * self.size(),
        )
    }
    fn index_at(&self, p: Pt) -> usize {
        let a = self.mark.points[0];
        let row = ((p.y - a.y) / self.size()).floor() as usize;
        let mut start = 0;
        for (i, line) in self.mark.text.split('\n').enumerate() {
            if i == row {
                let mut x = a.x;
                for (offset, grapheme) in line.grapheme_indices(true) {
                    let advance = text_width(grapheme, self.size());
                    if p.x < x + advance / 2. {
                        return start + offset;
                    }
                    x += advance;
                }
                return start + line.len();
            }
            start += line.len() + 1;
        }
        self.mark.text.len()
    }
    fn bounds(&self, scale: f32) -> Region {
        let a = self.mark.points[0];
        let width = self
            .mark
            .text
            .split('\n')
            .map(|l| text_width(l, self.size()))
            .fold(0., f32::max);
        Region::between(
            a,
            Pt::new(
                a.x + (width + self.size() * 0.7).max(40. / scale),
                a.y + self.size() * self.mark.text.split('\n').count() as f32,
            ),
        )
    }
    pub fn click(&mut self, p: Pt, ev: &MouseDownEvent, scale: f32) -> bool {
        if !self.bounds(scale).contains(p) {
            return false;
        }
        self.caret = self.index_at(p);
        if !ev.modifiers.shift {
            self.anchor = self.caret
        }
        if ev.click_count >= 2 {
            self.anchor = 0;
            self.caret = self.mark.text.len();
        }
        self.dragging = true;
        true
    }
    pub fn drag(&mut self, p: Pt) {
        if self.dragging {
            self.caret = self.index_at(p);
        }
    }
    fn adjacent(&self, back: bool) -> usize {
        let text = &self.mark.text;
        if back {
            text[..self.caret]
                .grapheme_indices(true)
                .next_back()
                .map(|(i, _)| i)
                .unwrap_or(0)
        } else {
            self.caret
                + text[self.caret..]
                    .graphemes(true)
                    .next()
                    .map(str::len)
                    .unwrap_or(0)
        }
    }
    fn navigate(&mut self, key: &str, shift: bool, cmd: bool) {
        let caret = self.caret;
        let text = &self.mark.text;
        let home = text[..caret].rfind('\n').map_or(0, |i| i + 1);
        let end = text[caret..].find('\n').map_or(text.len(), |i| caret + i);
        self.caret = match key {
            "home" => home,
            "end" => end,
            "left" if cmd => home,
            "right" if cmd => end,
            "left" if !shift && self.caret != self.anchor => self.selection().start,
            "right" if !shift && self.caret != self.anchor => self.selection().end,
            "left" | "right" => self.adjacent(key == "left"),
            "up" if cmd || home == 0 => 0,
            "down" if cmd || end == text.len() => text.len(),
            _ => {
                let pos = self.local_position(caret);
                let a = self.mark.points[0];
                self.index_at(Pt::new(
                    a.x + pos.x,
                    a.y + pos.y + self.size() * if key == "up" { -0.5 } else { 1.5 },
                ))
            }
        };
        if !shift {
            self.anchor = self.caret;
        }
    }
    pub fn render_input(&self, layout: Layout, cx: &Context<Editor>) -> impl IntoElement {
        let entity = cx.entity();
        let r = self.bounds(layout.scale);
        let scale = layout.scale;
        let size = self.size() * scale;
        let ink = rgb(self.mark.color);
        let mut field = div()
            .absolute()
            .left(px(r.a.x * scale))
            .top(px(r.a.y * scale))
            .w(px(r.width() * scale))
            .h(px(r.height() * scale))
            .cursor(CursorStyle::IBeam)
            .text_color(ink)
            .text_size(px(size))
            .font_weight(FontWeight::BOLD)
            .line_height(px(size))
            .whitespace_nowrap();
        let selection = self.selection();
        let mut start = 0;
        for (row, line) in self.mark.text.split('\n').enumerate() {
            let end = start + line.len();
            let top = px(row as f32 * size);
            let left = selection.start.clamp(start, end) - start;
            let right = selection.end.clamp(start, end) - start;
            if right > left {
                field = field.child(
                    div()
                        .absolute()
                        .top(top)
                        .left(px(text_width(&line[..left], size)))
                        .w(px(text_width(&line[left..right], size)))
                        .h(px(size))
                        .bg(rgba(0x3487ff66)),
                );
            }
            field = field.child(div().absolute().top(top).left_0().child(line.to_owned()));
            start = end + 1;
        }
        let pos = self.local_position(self.caret);
        if selection.is_empty() {
            field = field.child(
                div()
                    .absolute()
                    .left(px(pos.x * scale))
                    .top(px(pos.y * scale))
                    .w(px(1.5))
                    .h(px(size))
                    .bg(ink),
            );
        }
        field.child(
            canvas(
                |_, _, _| (),
                move |bounds, _, w, cx| {
                    let focus = entity.read(cx).focus.clone();
                    w.handle_input(&focus, ElementInputHandler::new(bounds, entity), cx);
                },
            )
            .absolute()
            .size_full(),
        )
    }
}

impl Editor {
    pub(super) fn text_key(
        &mut self,
        k: &Keystroke,
        cmd: bool,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let Some(t) = self.text.as_mut() else { return };
        if t.marked.is_some() {
            return;
        }
        let shift = k.modifiers.shift;
        match k.key.as_str() {
            "escape" => {
                self.text = None;
                self.dirty = true;
            }
            "enter" | "return" if shift => t.replace(None, "\n"),
            "enter" | "return" => self.finish(),
            "a" if cmd => {
                t.anchor = 0;
                t.caret = t.mark.text.len();
            }
            "c" | "x" if cmd => {
                let range = t.selection();
                if !range.is_empty() {
                    cx.write_to_clipboard(ClipboardItem::new_string(t.mark.text[range].to_owned()));
                    if k.key == "x" {
                        t.replace(None, "");
                    }
                }
            }
            "v" if cmd => {
                if let Some(value) = cx.read_from_clipboard().and_then(|c| c.text()) {
                    t.replace(None, &value);
                }
            }
            "z" if cmd => t.restore(shift),
            "backspace" | "delete" => {
                let backward = k.key == "backspace";
                if t.anchor == t.caret {
                    t.navigate(if backward { "left" } else { "right" }, true, cmd)
                }
                if t.anchor != t.caret {
                    t.replace(None, "");
                }
            }
            "left" | "right" | "up" | "down" | "home" | "end" => t.navigate(&k.key, shift, cmd),
            _ => return, // Printable keys and IME composition go to EntityInputHandler.
        }
        cx.stop_propagation();
        w.notify_text_input_changed(&self.focus);
        cx.notify();
    }
}

impl EntityInputHandler for Editor {
    fn text_for_range(
        &mut self,
        r: Range<usize>,
        adjusted: &mut Option<Range<usize>>,
        _: &mut Window,
        _: &mut Context<Self>,
    ) -> Option<String> {
        let s = &self.text.as_ref()?.mark.text;
        let range = bytes(s, r);
        *adjusted = Some(utf16(s, range.clone()));
        Some(s[range].to_owned())
    }
    fn selected_text_range(
        &mut self,
        _: bool,
        _: &mut Window,
        _: &mut Context<Self>,
    ) -> Option<UTF16Selection> {
        let t = self.text.as_ref()?;
        Some(UTF16Selection {
            range: utf16(&t.mark.text, t.selection()),
            reversed: t.caret < t.anchor,
        })
    }
    fn marked_text_range(&self, _: &mut Window, _: &mut Context<Self>) -> Option<Range<usize>> {
        let t = self.text.as_ref()?;
        Some(utf16(&t.mark.text, t.marked.clone()?))
    }
    fn unmark_text(&mut self, _: &mut Window, cx: &mut Context<Self>) {
        if let Some(t) = &mut self.text {
            t.marked = None;
            cx.notify();
        }
    }
    fn replace_text_in_range(
        &mut self,
        r: Option<Range<usize>>,
        s: &str,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if let Some(t) = &mut self.text {
            t.replace(r.map(|r| bytes(&t.mark.text, r)), s);
            w.notify_text_input_changed(&self.focus);
            cx.notify();
        }
    }
    fn replace_and_mark_text_in_range(
        &mut self,
        r: Option<Range<usize>>,
        s: &str,
        sel: Option<Range<usize>>,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if let Some(t) = &mut self.text {
            let range = r
                .map(|r| bytes(&t.mark.text, r))
                .or_else(|| t.marked.clone())
                .unwrap_or_else(|| t.selection());
            let start = range.start;
            t.replace(Some(range), s);
            t.marked = (!s.is_empty()).then_some(start..t.caret);
            if let Some(sel) = sel {
                let range = bytes(&t.mark.text[start..t.caret], sel);
                t.anchor = start + range.start;
                t.caret = start + range.end;
            }
            w.notify_text_input_changed(&self.focus);
            cx.notify();
        }
    }
    fn bounds_for_range(
        &mut self,
        r: Range<usize>,
        _: Bounds<Pixels>,
        w: &mut Window,
        _: &mut Context<Self>,
    ) -> Option<Bounds<Pixels>> {
        let t = self.text.as_ref()?;
        let layout = Layout::new(w.viewport_size(), &self.photo);
        let range = bytes(&t.mark.text, r);
        let origin = t.mark.points[0];
        let p = t.local_position(range.start);
        let end = t.local_position(range.end);
        Some(Bounds::new(
            layout.position(Pt::new(origin.x + p.x, origin.y + p.y)),
            size(
                px(((end.x - p.x) * layout.scale).max(1.)),
                px(t.size() * layout.scale),
            ),
        ))
    }
    fn character_index_for_point(
        &mut self,
        point: Point<Pixels>,
        w: &mut Window,
        _: &mut Context<Self>,
    ) -> Option<usize> {
        let t = self.text.as_ref()?;
        let i = t.index_at(Layout::new(w.viewport_size(), &self.photo).at(point));
        Some(t.mark.text[..i].encode_utf16().count())
    }
}

#[cfg(test)]
mod tests {
    use super::{bytes, Mark, Pt, TextEdit, Tool};
    #[test]
    fn selection_uses_utf16_and_does_not_split_graphemes() {
        let mut t = TextEdit::new(Mark::new(Tool::Text, Pt::default(), 0, 3.), None);
        t.replace(None, "é🌞\nzon");
        assert_eq!(bytes(&t.mark.text, 1..3), 2..6);
        t.replace(Some(2..6), "én");
        assert_eq!(t.mark.text, "één\nzon");
        t.restore(false);
        assert_eq!(t.mark.text, "é🌞\nzon");
        t.navigate("up", false, false);
        t.navigate("end", false, false);
        assert_eq!(t.adjacent(true), 2);
    }
}
