use crate::{pixels::Picture, Event};
use async_channel::Sender;
use gpui::{prelude::*, *};
use std::{path::PathBuf, time::Duration};

pub struct Preview {
    photo: Picture,
    history: Option<PathBuf>,
    status: &'static str,
    tx: Sender<Event>,
}
impl Preview {
    pub async fn open(
        photo: Picture,
        history: Option<PathBuf>,
        status: &'static str,
        tx: Sender<Event>,
        show: bool,
        cx: &mut AsyncApp,
    ) -> anyhow::Result<WindowHandle<Self>> {
        let options = cx.update(|cx| {
            let display = cx.active_display().or_else(|| cx.primary_display());
            let frame = display
                .as_ref()
                .map(|d| d.visible_bounds())
                .unwrap_or_default();
            let size = size(px(242.), px(162.));
            let bounds = Bounds::new(
                point(
                    frame.right() - size.width - px(20.),
                    frame.bottom() - size.height - px(20.),
                ),
                size,
            );
            WindowOptions {
                window_bounds: Some(WindowBounds::Windowed(bounds)),
                display_id: display.map(|d| d.id()),
                kind: WindowKind::PopUp,
                focus: false,
                show,
                is_movable: false,
                is_resizable: false,
                is_minimizable: false,
                titlebar: None,
                ..Default::default()
            }
        });
        let handle = cx
            .open_window(options, move |_, cx| {
                cx.new(|cx| {
                    cx.on_release(|s: &mut Self, cx| cx.drop_image(s.photo.image.clone(), None))
                        .detach();
                    Self {
                        photo,
                        history,
                        status,
                        tx,
                    }
                })
            })
            .await?;
        cx.spawn(async move |cx| {
            cx.background_executor().timer(Duration::from_secs(5)).await;
            let _ = handle.update(cx, |_, w, _| w.remove_window());
        })
        .detach();
        Ok(handle)
    }
}
impl Render for Preview {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let tr = cx.global::<crate::Services>().prefs.tr();
        div()
            .id("preview")
            .size_full()
            .flex()
            .flex_col()
            .p(px(7.))
            .gap(px(5.))
            .bg(rgb(0x232326))
            .text_color(rgb(0xffffff))
            .cursor_pointer()
            .child(
                img(self.photo.image.clone())
                    .object_fit(ObjectFit::Contain)
                    .w_full()
                    .h(px(119.))
                    .rounded(px(5.)),
            )
            .child(
                div()
                    .px(px(3.))
                    .flex()
                    .items_center()
                    .justify_between()
                    .text_size(px(12.))
                    .child(self.status)
                    .child(div().text_color(rgb(0xff9a5a)).child(tr("Bewerk", "Edit"))),
            )
            .on_mouse_down(MouseButton::Right, |_, w, _| w.remove_window())
            .on_click(cx.listener(|s, _, w, _| {
                let _ =
                    s.tx.try_send(Event::Edit(s.photo.clone(), s.history.clone()));
                w.remove_window();
            }))
    }
}

pub async fn check_sample(cx: &mut AsyncApp) -> anyhow::Result<()> {
    let (tx, rx) = async_channel::unbounded();
    let photo = crate::demo::picture();
    let handle = Preview::open(photo.clone(), None, "Opgeslagen", tx, false, cx).await?;
    crate::demo::drag(handle.into(), cx, (70., 70.), (70., 70.))?;
    let Ok(Event::Edit(picture, None)) = rx.try_recv() else {
        anyhow::bail!("Preview click did not open the editor")
    };
    anyhow::ensure!(std::sync::Arc::ptr_eq(&photo.image, &picture.image));
    Ok(())
}
