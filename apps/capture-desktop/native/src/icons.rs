use gpui::{prelude::*, px, svg, Svg};

// The same Hugeicons as the Tauri toolbar, rendered with strokeWidth={2}.
// Source: @hugeicons/core-free-icons. See assets/toolbar/LICENSE.md.
pub fn icon(key: &str) -> Svg {
    let bytes: &[u8] = match key {
        "v" => include_bytes!("../assets/toolbar/Cursor01.svg"),
        "a" => include_bytes!("../assets/toolbar/ArrowUpRight01.svg"),
        "r" => include_bytes!("../assets/toolbar/Square.svg"),
        "o" => include_bytes!("../assets/toolbar/Circle.svg"),
        "l" => include_bytes!("../assets/toolbar/MinusSign.svg"),
        "p" => include_bytes!("../assets/toolbar/Pencil.svg"),
        "h" => include_bytes!("../assets/toolbar/Highlighter.svg"),
        "t" => include_bytes!("../assets/toolbar/TextFont.svg"),
        "b" => include_bytes!("../assets/toolbar/Blur.svg"),
        "c" => include_bytes!("../assets/toolbar/Crop.svg"),
        "ocr" => include_bytes!("../assets/toolbar/ScanText.svg"),
        "backdrop" => include_bytes!("../assets/toolbar/PaintBoard.svg"),
        "undo" => include_bytes!("../assets/toolbar/Undo02.svg"),
        "redo" => include_bytes!("../assets/toolbar/Redo02.svg"),
        "delete" => include_bytes!("../assets/toolbar/Delete02.svg"),
        "save" => include_bytes!("../assets/toolbar/Download04.svg"),
        "copy" => include_bytes!("../assets/toolbar/Copy01.svg"),
        _ => unreachable!("missing toolbar icon {key}"),
    };
    svg().data(bytes).size(px(16.))
}
