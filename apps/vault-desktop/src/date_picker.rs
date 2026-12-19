//! The date picker: a field that opens a calendar, as the web's DatePicker.
//! Never the system's. It picks a day, or only a month for a card's "valid to".
//!
//! The title of the calendar leads to its months, and from there to its years,
//! so a birthday is a few presses away. The arrow keys work too.

use chrono::{Datelike as _, Days, Local, Months, NaiveDate};
use gpui_kit::component::popover::Popover;
use gpui_kit::prelude::*;
use gpui_kit::*;

use crate::i18n::{self, t};
use crate::ui::{self, RowTrigger};
use crate::{theme, vault};

/// What is picked, and so how it is kept.
#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Pick {
    /// A day, kept as "2026-12-19".
    Day,
    /// A month, kept as it stands on a card: "12/26".
    Month,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Page {
    Days,
    Months,
    Years,
}

/// How a cell stands out.
#[derive(Clone, Copy, PartialEq, Eq)]
enum Look {
    Chosen,
    /// Today, or the month or year it is.
    Now,
    Plain,
    /// Of the month before or after.
    Faint,
}

impl Look {
    fn of(chosen: bool, now: bool) -> Self {
        match (chosen, now) {
            (true, _) => Look::Chosen,
            (_, true) => Look::Now,
            _ => Look::Plain,
        }
    }
}

/// Something was picked, or taken away.
pub struct Changed;

impl EventEmitter<Changed> for DatePicker {}

pub struct DatePicker {
    pick: Pick,
    /// As it is kept. What can't be read as a date stays as it was until another is picked.
    value: String,
    open: bool,
    page: Page,
    /// The day the keyboard is on; its month is the one shown.
    cursor: NaiveDate,
    /// The arrow keys were used: only then is it drawn where they are.
    by_key: bool,
    focus: FocusHandle,
}

/// The calendar shows the years a date in a vault can sensibly have.
const YEARS: std::ops::RangeInclusive<i32> = 1900..=2199;
const YEARS_ON_A_PAGE: i32 = 12;
const CELL: f32 = 34.;

fn today() -> NaiveDate {
    Local::now().date_naive()
}

/// The month on a card: "12/26", "12/2026", "12-26" or "1226", as it may have been typed.
fn card_month(text: &str) -> Option<NaiveDate> {
    let text: String = text.split_whitespace().collect();
    let (month, year) = match text.split_once(['/', '-', '.']) {
        Some(parts) => parts,
        None if text.len() == 4 && text.is_ascii() => text.split_at(2),
        None => return None,
    };
    let number = |text: &str| -> Option<u32> {
        text.bytes()
            .all(|byte| byte.is_ascii_digit())
            .then(|| text.parse().ok())?
    };
    let year = match year.len() {
        2 => 2000 + number(year)?,
        4 => number(year)?,
        _ => return None,
    };
    NaiveDate::from_ymd_opt(year as i32, number(month)?, 1)
}

fn read(pick: Pick, value: &str) -> Option<NaiveDate> {
    match pick {
        Pick::Day => vault::typed_date(value),
        Pick::Month => card_month(value),
    }
}

/// The days of the weeks a month is in, from a Monday: always six weeks, so the calendar keeps its height.
fn weeks(month: NaiveDate) -> Vec<NaiveDate> {
    let first = month.with_day(1).unwrap_or(month);
    let before = u64::from(first.weekday().num_days_from_monday());
    let start = first.checked_sub_days(Days::new(before)).unwrap_or(first);
    start.iter_days().take(42).collect()
}

/// `date` some months further or back, kept within the years that are shown.
fn months_on(date: NaiveDate, months: i32) -> NaiveDate {
    let step = Months::new(months.unsigned_abs());
    let moved = if months < 0 {
        date.checked_sub_months(step)
    } else {
        date.checked_add_months(step)
    };
    moved.filter(|date| YEARS.contains(&date.year())).unwrap_or(date)
}

fn days_on(date: NaiveDate, days: i64) -> NaiveDate {
    date.checked_add_signed(chrono::TimeDelta::days(days))
        .filter(|date| YEARS.contains(&date.year()))
        .unwrap_or(date)
}

impl DatePicker {
    pub fn new(pick: Pick, value: &str, cx: &mut Context<Self>) -> Self {
        Self {
            pick,
            value: value.to_string(),
            open: false,
            page: Page::Days,
            cursor: today(),
            by_key: false,
            focus: cx.focus_handle(),
        }
    }

    /// What was picked, as the item keeps it; empty when nothing is.
    pub fn value(&self) -> &str {
        &self.value
    }

    pub fn is_open(&self) -> bool {
        self.open
    }

    pub fn set_open(&mut self, open: bool, cx: &mut Context<Self>) {
        if open && !self.open {
            self.page = match self.pick {
                Pick::Day => Page::Days,
                Pick::Month => Page::Months,
            };
            let start = read(self.pick, &self.value).unwrap_or_else(today);
            self.cursor = if YEARS.contains(&start.year()) { start } else { today() };
            self.by_key = false;
        }
        self.open = open;
        cx.notify();
    }

    fn set(&mut self, date: Option<NaiveDate>, cx: &mut Context<Self>) {
        self.value = match (date, self.pick) {
            (None, _) => String::new(),
            (Some(date), Pick::Day) => date.format("%Y-%m-%d").to_string(),
            (Some(date), Pick::Month) => date.format("%m/%y").to_string(),
        };
        self.open = false;
        cx.emit(Changed);
        cx.notify();
    }

    /// Where the pressed or chosen cell leads: a year to its months, a month to its days, a day is picked.
    fn choose(&mut self, date: NaiveDate, cx: &mut Context<Self>) {
        self.cursor = date;
        match (self.page, self.pick) {
            (Page::Years, _) => self.page = Page::Months,
            (Page::Months, Pick::Day) => self.page = Page::Days,
            _ => return self.set(Some(date), cx),
        }
        cx.notify();
    }

    fn turn(&mut self, pages: i32, cx: &mut Context<Self>) {
        let months = match self.page {
            Page::Days => 1,
            Page::Months => 12,
            Page::Years => 12 * YEARS_ON_A_PAGE,
        };
        self.cursor = months_on(self.cursor, pages * months);
        cx.notify();
    }

    fn key(&mut self, event: &KeyDownEvent, cx: &mut Context<Self>) {
        let (side, row) = match event.keystroke.key.as_str() {
            "left" => (-1, 0),
            "right" => (1, 0),
            "up" => (0, -1),
            "down" => (0, 1),
            "pageup" => return self.turn(-1, cx),
            "pagedown" => return self.turn(1, cx),
            "enter" | "space" => {
                cx.stop_propagation();
                return self.choose(self.cursor, cx);
            }
            _ => return,
        };
        cx.stop_propagation();
        self.by_key = true;
        self.cursor = match self.page {
            Page::Days => days_on(self.cursor, i64::from(side + row * 7)),
            Page::Months => months_on(self.cursor, side + row * 3),
            Page::Years => months_on(self.cursor, 12 * (side + row * 3)),
        };
        cx.notify();
    }

    /// The date in words, or what was kept when it isn't one.
    fn shown(&self) -> SharedString {
        match (read(self.pick, &self.value), self.pick) {
            (Some(date), Pick::Day) => i18n::long_date(date.day(), date.month(), date.year()).into(),
            (Some(date), Pick::Month) => i18n::month_of_year(date.month(), date.year()).into(),
            (None, _) => self.value.clone().into(),
        }
    }

    fn title(&self) -> String {
        match self.page {
            Page::Days => i18n::month_of_year(self.cursor.month(), self.cursor.year()),
            Page::Months => self.cursor.year().to_string(),
            Page::Years => {
                let first = self.first_year();
                format!("{first}–{}", first + YEARS_ON_A_PAGE - 1)
            }
        }
    }

    fn first_year(&self) -> i32 {
        self.cursor.year() - (self.cursor.year() - YEARS.start()) % YEARS_ON_A_PAGE
    }

    fn render_cell(
        &self,
        id: impl Into<ElementId>,
        date: NaiveDate,
        label: impl Into<SharedString>,
        look: Look,
        cx: &mut Context<Self>,
    ) -> Stateful<Div> {
        let at_cursor = self.by_key && self.cursor == date;
        div()
            .id(id)
            .flex()
            .flex_none()
            .items_center()
            .justify_center()
            .h(px(CELL))
            .rounded(theme::RADIUS_MD)
            .border_1()
            .border_color(if at_cursor {
                theme::primary_mark()
            } else {
                theme::with_alpha(theme::primary_mark(), 0.)
            })
            .text_size(px(13.))
            .cursor_pointer()
            .map(|el| match look {
                Look::Chosen => el
                    .bg(theme::primary())
                    .text_color(theme::primary_foreground())
                    .font_weight(FontWeight::SEMIBOLD),
                Look::Now => el.text_color(theme::primary_mark()).font_weight(FontWeight::SEMIBOLD),
                Look::Plain => el.text_color(theme::foreground()),
                Look::Faint => el.text_color(theme::faint()),
            })
            .when(look != Look::Chosen, |el| el.hover(|el| el.bg(theme::muted_bg())))
            .child(label.into())
            .on_click(cx.listener(move |this, _, _, cx| this.choose(date, cx)))
    }

    fn render_days(&self, cx: &mut Context<Self>) -> Div {
        let chosen = read(self.pick, &self.value);
        let now = today();
        let names = t(
            ["Mo", "Tu", "We", "Th", "Fr", "Sa", "Su"],
            ["ma", "di", "wo", "do", "vr", "za", "zo"],
        );
        let days: Vec<_> = weeks(self.cursor)
            .into_iter()
            .enumerate()
            .map(|(place, day)| {
                let look = match Look::of(chosen == Some(day), day == now) {
                    Look::Plain if day.month() != self.cursor.month() => Look::Faint,
                    look => look,
                };
                let label = day.day().to_string();
                self.render_cell(("day", place), day, label, look, cx).w(px(CELL))
            })
            .collect();
        div()
            .flex()
            .flex_col()
            .child(div().flex().children(names.map(|name| {
                div()
                    .flex()
                    .justify_center()
                    .w(px(CELL))
                    .pb(px(4.))
                    .text_size(px(11.5))
                    .text_color(theme::muted())
                    .child(name)
            })))
            .child(div().flex().flex_wrap().w(px(CELL * 7.)).children(days))
    }

    /// Twelve months or twelve years, three in a row.
    fn render_dozen(&self, cells: Vec<Stateful<Div>>) -> Div {
        div()
            .flex()
            .flex_wrap()
            .w(px(CELL * 7.))
            .children(cells.into_iter().map(|cell| cell.w(relative(1. / 3.)).h(px(44.))))
    }

    fn render_months(&self, cx: &mut Context<Self>) -> Div {
        let chosen = read(self.pick, &self.value);
        let (year, now) = (self.cursor.year(), today());
        let months = (1..=12u32)
            .map(|month| {
                // The day stays what it was where the month has one.
                let date = months_on(self.cursor, month as i32 - self.cursor.month() as i32);
                let is = |date: NaiveDate| (date.year(), date.month()) == (year, month);
                let label = i18n::month_name(month);
                self.render_cell(
                    ("month", month),
                    date,
                    label,
                    Look::of(chosen.is_some_and(is), is(now)),
                    cx,
                )
            })
            .collect();
        self.render_dozen(months)
    }

    fn render_years(&self, cx: &mut Context<Self>) -> Div {
        let chosen = read(self.pick, &self.value);
        let first = self.first_year();
        let now = today().year();
        let years = (first..first + YEARS_ON_A_PAGE)
            .map(|year| {
                let date = months_on(self.cursor, 12 * (year - self.cursor.year()));
                let picked = chosen.is_some_and(|date| date.year() == year);
                self.render_cell(
                    ("year", year as u32),
                    date,
                    year.to_string(),
                    Look::of(picked, year == now),
                    cx,
                )
            })
            .collect();
        self.render_dozen(years)
    }

    fn render_calendar(&self, cx: &mut Context<Self>) -> Div {
        let arrow = |id: &'static str, icon: &'static str, label: &'static str| {
            ui::icon_button(id, icon).tooltip(ui::tip(label))
        };
        let title = div()
            .id("title")
            .flex()
            .items_center()
            .gap(px(4.))
            .h(px(28.))
            .px(px(8.))
            .rounded(theme::RADIUS_MD)
            .text_size(px(13.5))
            .font_weight(FontWeight::SEMIBOLD)
            .child(self.title())
            .when(self.page != Page::Years, |el| {
                el.cursor_pointer()
                    .hover(|el| el.bg(theme::muted_bg()))
                    .child(theme::hi("arrow-down-01").size(px(14.)).text_color(theme::muted()))
                    .on_click(cx.listener(|this, _, _, cx| {
                        this.page = match this.page {
                            Page::Days => Page::Months,
                            _ => Page::Years,
                        };
                        cx.notify();
                    }))
            });
        div()
            .track_focus(&self.focus)
            .on_key_down(cx.listener(|this, event: &KeyDownEvent, _, cx| this.key(event, cx)))
            .flex()
            .flex_col()
            .gap(px(8.))
            .font_family(theme::FONT)
            .text_color(theme::foreground())
            .child(
                div()
                    .flex()
                    .items_center()
                    .child(title)
                    .child(div().flex_1())
                    .child(
                        arrow("back", "arrow-left-01", t("Back", "Terug"))
                            .on_click(cx.listener(|this, _, _, cx| this.turn(-1, cx))),
                    )
                    .child(
                        arrow("on", "arrow-right-01", t("Forward", "Verder"))
                            .on_click(cx.listener(|this, _, _, cx| this.turn(1, cx))),
                    ),
            )
            .child(match self.page {
                Page::Days => self.render_days(cx),
                Page::Months => self.render_months(cx),
                Page::Years => self.render_years(cx),
            })
            .child(
                div()
                    .flex()
                    .justify_between()
                    .child(
                        ui::link(
                            "today",
                            None,
                            match self.pick {
                                Pick::Day => t("Today", "Vandaag"),
                                Pick::Month => t("This month", "Deze maand"),
                            },
                        )
                        .on_click(cx.listener(|this, _, _, cx| this.set(Some(today()), cx))),
                    )
                    .when(!self.value.is_empty(), |el| {
                        el.child(
                            ui::link("clear", None, t("Clear", "Wissen"))
                                .on_click(cx.listener(|this, _, _, cx| this.set(None, cx))),
                        )
                    }),
            )
    }
}

impl Render for DatePicker {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let empty = match self.pick {
            Pick::Day => t("Choose a date", "Kies een datum"),
            Pick::Month => t("Choose a month", "Kies een maand"),
        };
        let shown = self.shown();
        let (opened, calendar) = (cx.entity().downgrade(), cx.entity());
        Popover::new(("date-picker", cx.entity_id()))
            .trigger_style(StyleRefinement::default().w_full())
            .trigger(RowTrigger::new("date", shown, empty, "calendar-03"))
            .track_focus(&self.focus)
            .open(self.open)
            .on_open_change(move |open, _, cx| {
                let open = *open;
                let _ = opened.update(cx, |this, cx| this.set_open(open, cx));
            })
            .content(move |_, _, cx| calendar.update(cx, |this, cx| this.render_calendar(cx)))
    }
}

#[cfg(test)]
mod tests {
    use super::{card_month, days_on, months_on, weeks, NaiveDate};

    fn day(text: &str) -> NaiveDate {
        text.parse().unwrap()
    }

    #[test]
    fn a_calendar_starts_on_monday_and_holds_the_whole_month() {
        // 1 December 2026 is a Tuesday; 1 February 2027 a Monday.
        let december = weeks(day("2026-12-19"));
        assert_eq!(december.len(), 42);
        assert_eq!(december[0], day("2026-11-30"));
        assert!(december.contains(&day("2026-12-31")));
        assert_eq!(weeks(day("2027-02-28"))[0], day("2027-02-01"));
    }

    #[test]
    fn months_keep_the_day_where_they_have_it() {
        assert_eq!(months_on(day("2027-01-31"), 1), day("2027-02-28"));
        assert_eq!(months_on(day("2027-01-31"), -1), day("2026-12-31"));
        assert_eq!(months_on(day("2026-12-19"), 12), day("2027-12-19"));
        // Not past the years that are shown.
        assert_eq!(months_on(day("2199-12-19"), 1), day("2199-12-19"));
        assert_eq!(days_on(day("1900-01-01"), -1), day("1900-01-01"));
    }

    #[test]
    fn a_month_on_a_card_is_read_as_it_was_typed() {
        for typed in ["09/28", "9/28", "09/2028", "09-28", "09 / 28", "09 28", "0928"] {
            assert_eq!(card_month(typed), Some(day("2028-09-01")), "{typed}");
        }
        for wrong in ["", "13/28", "00/28", "spring", "9", "09/2", "+9/28", "é928"] {
            assert_eq!(card_month(wrong), None, "{wrong}");
        }
    }
}
