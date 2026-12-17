use crate::{capture::Capture, pixels::Picture};
use image::{Rgba, RgbaImage};

// A deterministic sample for layout and latency checks without reading the desktop.
pub fn sample(width: u32, height: u32) -> Capture {
    let mut image = RgbaImage::new(width, height);
    let mix = |a: [f32; 3], b: [f32; 3], t: f32| -> Rgba<u8> {
        let mut color = [255; 4];
        for i in 0..3 {
            color[i] = (a[i] * (1. - t) + b[i] * t) as u8;
        }
        Rgba(color)
    };
    for x in 0..width {
        let u = x as f32 / width as f32;
        let ridge = |offset: f32, phase: f32| {
            offset
                + 0.07 * (u * 8. + phase).sin()
                + 0.028 * (u * 19. + phase).sin()
                + 0.006 * (u * 71. + phase).cos()
        };
        let layers = [
            ridge(0.55, 0.),
            ridge(0.63, 3.8),
            ridge(0.74, 2.),
            ridge(0.87, 5.),
        ];
        for y in 0..height {
            let v = y as f32 / height as f32;
            let sun = (u - 0.69).powi(2) * 3.16 + (v - 0.37).powi(2);
            let mut px = if sun < 0.014 {
                Rgba([255, 246, 198, 255])
            } else {
                mix([88., 127., 162.], [255., 192., 149.], (v * 1.95).min(1.))
            };
            for (i, top) in layers.into_iter().enumerate() {
                if v >= top {
                    let colors = [
                        [200., 128., 105.],
                        [152., 87., 89.],
                        [80., 66., 91.],
                        [38., 47., 68.],
                    ];
                    px = mix(colors[i], [26., 34., 57.], (v - top) * 1.5);
                }
            }
            image.put_pixel(x, y, px);
        }
    }
    Capture::new(image, 2.)
}
pub fn picture() -> Picture {
    Picture::from(sample(1920, 1080))
}

// These are GPUI events sent directly to the sample window. Never synthesize
// system events, access the user's clipboard or interact with other windows.
use crate::editor::Editor;
use gpui::*;
pub fn drag(
    target: AnyWindowHandle,
    cx: &mut AsyncApp,
    a: (f32, f32),
    b: (f32, f32),
) -> anyhow::Result<()> {
    gesture(target, cx, a, b, 1)
}
fn gesture(
    target: AnyWindowHandle,
    cx: &mut AsyncApp,
    a: (f32, f32),
    b: (f32, f32),
    click_count: usize,
) -> anyhow::Result<()> {
    target.update(cx, |_, w, cx| {
        let p = |(x, y): (f32, f32)| point(px(x), px(y));
        w.dispatch_event(
            PlatformInput::MouseMove(MouseMoveEvent {
                position: p(a),
                ..Default::default()
            }),
            cx,
        );
        w.dispatch_event(
            PlatformInput::MouseDown(MouseDownEvent {
                button: MouseButton::Left,
                position: p(a),
                click_count,
                ..Default::default()
            }),
            cx,
        );
        w.dispatch_event(
            PlatformInput::MouseMove(MouseMoveEvent {
                pressed_button: Some(MouseButton::Left),
                position: p(b),
                ..Default::default()
            }),
            cx,
        );
        w.dispatch_event(
            PlatformInput::MouseUp(MouseUpEvent {
                button: MouseButton::Left,
                position: p(b),
                click_count,
                ..Default::default()
            }),
            cx,
        );
    })
}
pub fn exercise(handle: WindowHandle<Editor>, cx: &mut AsyncApp) -> anyhow::Result<()> {
    let (tx, rx) = async_channel::unbounded();
    cx.update_global::<crate::Services, _>(|s, _| {
        s.commands = Some(tx);
        s.prefs.appearance = crate::storage::Appearance::Dark;
    });
    #[cfg(feature = "visual-test")]
    picture()
        .rgba()
        .save(std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("target/editor-sample.png"))?;
    let target: AnyWindowHandle = handle.into();
    let (undo, redo) = if cfg!(target_os = "macos") {
        ("cmd-z", "cmd-shift-z")
    } else {
        ("ctrl-z", "ctrl-shift-z")
    };
    let key = |key: &'static str, cx: &mut AsyncApp| {
        target.update(cx, |_, w, cx| {
            w.dispatch_keystroke(Keystroke::parse(key).unwrap(), cx);
        })
    };
    #[cfg(feature = "visual-test")]
    snapshot(target, cx, "editor-initial.png")?;
    drag(target, cx, (525., 155.), (620., 230.))?;
    key("n", cx)?;
    drag(target, cx, (503., 140.), (503., 140.))?;
    key("t", cx)?;
    drag(target, cx, (532., 125.), (532., 125.))?;
    target.update(cx, |_, w, cx| {
        w.draw(cx).clear(cx);
    })?;
    for k in ["z", "o", "n", "enter"] {
        key(k, cx)?;
    }
    handle.read_with(cx, |s, _| s.check_sample(3))??;
    key(
        if cfg!(target_os = "macos") {
            "cmd-z"
        } else {
            "ctrl-z"
        },
        cx,
    )?;
    handle.read_with(cx, |s, _| s.check_sample(2))??;
    key(
        if cfg!(target_os = "macos") {
            "cmd-shift-z"
        } else {
            "ctrl-shift-z"
        },
        cx,
    )?;
    handle.read_with(cx, |s, _| s.check_sample(3))??;
    target.update(cx, |_, w, cx| {
        w.refresh();
        w.draw(cx).clear(cx);
    })?;
    #[cfg(feature = "visual-test")]
    target.update(cx, |_, w, _| -> anyhow::Result<()> {
        let frame = w.render_to_image()?;
        let mid = frame.height() / 2;
        let red_pixels = frame
            .enumerate_pixels()
            .filter(|(x, y, p)| {
                *x > frame.width() / 3
                    && *y > mid / 4
                    && *y < mid
                    && p[0] > 210
                    && p[1] < 110
                    && p[2] < 110
            })
            .count();
        let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("target/editor-test.png");
        frame.save(path)?;
        anyhow::ensure!(red_pixels > 100, "Expected annotation in GPUI frame");
        Ok(())
    })??;
    // Exercise the real controls on the GPUI window, including hit testing,
    // re-editing labels, resize handles, and style changes as separate undo steps.
    key("v", cx)?;
    gesture(target, cx, (538., 136.), (538., 136.), 2)?;
    redraw(target, cx)?;
    for k in ["shift-enter", "z", "o", "n", "enter"] {
        key(k, cx)?;
    }
    handle.read_with(cx, |s, _| s.check_label("zon\nzon"))??;
    key(
        if cfg!(target_os = "macos") {
            "cmd-z"
        } else {
            "ctrl-z"
        },
        cx,
    )?;
    handle.read_with(cx, |s, _| s.check_label("zon"))??;
    key("r", cx)?;
    drag(target, cx, (100., 120.), (300., 216.))?;
    key("v", cx)?;
    drag(target, cx, (100., 162.), (100., 162.))?;
    redraw(target, cx)?;
    drag(target, cx, (300., 216.), (350., 252.))?;
    redraw(target, cx)?;
    handle.update(cx, |s, w, _| s.check_rectangle(w, 0xef4444, 3.5))??;
    let x = target.update(cx, |_, w, _| {
        f32::from(w.viewport_size().width) / 2.
            + if cfg!(target_os = "macos") {
                181.
            } else {
                159.
            }
    })?;
    drag(target, cx, (x, 24.), (x, 24.))?;
    redraw(target, cx)?;
    #[cfg(feature = "visual-test")]
    snapshot(target, cx, "editor-style.png")?;
    drag(target, cx, (x - 82., 79.), (x - 82., 79.))?;
    redraw(target, cx)?;
    drag(target, cx, (x - 82., 210.), (x - 82., 210.))?;
    redraw(target, cx)?;
    handle.update(cx, |s, w, _| s.check_rectangle(w, 0x22c55e, 6.))??;
    #[cfg(feature = "visual-test")]
    snapshot(target, cx, "editor-selection.png")?;
    // Crop: draw a frame over the whole photo (scale 0.5), apply it, undo, redo.
    key("c", cx)?;
    handle.read_with(cx, |s, _| s.check_crop(None, true))??;
    drag(target, cx, (200., 148.), (600., 398.))?;
    redraw(target, cx)?;
    #[cfg(feature = "visual-test")]
    snapshot(target, cx, "editor-crop.png")?;
    key("enter", cx)?;
    handle.read_with(cx, |s, _| s.check_crop(Some((800., 500.)), false))??;
    key(undo, cx)?;
    handle.read_with(cx, |s, _| s.check_crop(None, false))??;
    key(redo, cx)?;
    handle.read_with(cx, |s, _| s.check_crop(Some((800., 500.)), false))??;
    redraw(target, cx)?;
    // Backdrop: open its menu next to the style button and pick the widest space.
    drag(target, cx, (x + 30., 24.), (x + 30., 24.))?;
    redraw(target, cx)?;
    #[cfg(feature = "visual-test")]
    snapshot(target, cx, "editor-backdrop-menu.png")?;
    drag(target, cx, (x - 52., 210.), (x - 52., 210.))?;
    redraw(target, cx)?;
    handle.read_with(cx, |s, _| {
        s.check_backdrop(Some(crate::drawing::Backdrop {
            colors: 0,
            padding: 2,
        }))
    })??;
    #[cfg(feature = "visual-test")]
    snapshot(target, cx, "editor-backdrop.png")?;
    key(undo, cx)?;
    handle.read_with(cx, |s, _| s.check_backdrop(None))??;
    key(undo, cx)?;
    handle.read_with(cx, |s, _| s.check_crop(None, false))??;
    key(
        if cfg!(target_os = "macos") {
            "cmd-,"
        } else {
            "ctrl-,"
        },
        cx,
    )?;
    anyhow::ensure!(
        matches!(rx.try_recv(), Ok(crate::Event::Menu(id, _)) if id == "settings"),
        "Settings shortcut did not dispatch"
    );
    cx.update_global::<crate::Services, _>(|s, _| s.commands = None);
    Ok(())
}

#[cfg(feature = "visual-test")]
pub fn snapshot(target: AnyWindowHandle, cx: &mut AsyncApp, name: &str) -> anyhow::Result<()> {
    target.update(cx, |_, w, cx| -> anyhow::Result<()> {
        w.refresh();
        w.draw(cx).clear(cx);
        w.render_to_image()?.save(
            std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
                .join("target")
                .join(name),
        )?;
        Ok(())
    })?
}

fn redraw(target: AnyWindowHandle, cx: &mut AsyncApp) -> anyhow::Result<()> {
    target.update(cx, |_, w, cx| {
        w.refresh();
        w.draw(cx).clear(cx);
    })
}
