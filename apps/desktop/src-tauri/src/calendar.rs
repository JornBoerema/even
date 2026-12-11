//! The calendars of this Mac, as the Calendar app has them: iCloud and whatever
//! else is set up under Internet Accounts. Read and changed through EventKit after
//! macOS asked the user once; nothing of it leaves the computer.
//!
//! On Windows the same commands exist and say the calendars aren't there.

use serde::{Deserialize, Serialize};

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DeviceCalendar {
    id: String,
    name: String,
    /// "#rrggbb"
    color: Option<String>,
    can_edit: bool,
    primary: bool,
}

/// An account of the Calendar app (iCloud, Google, Exchange, "On My Mac") with its calendars.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DeviceAccount {
    id: String,
    title: String,
    /// "icloud", "local", "exchange", "caldav", "subscribed" or "birthdays".
    kind: &'static str,
    calendars: Vec<DeviceCalendar>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DevicePerson {
    email: Option<String>,
    name: Option<String>,
    /// "accepted", "declined", "tentative" or "needsAction".
    response: &'static str,
    organizer: bool,
    me: bool,
    optional: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DeviceEvent {
    /// EventKit's identifier; one occurrence of a series also carries its start ("id#1765443600000").
    id: String,
    account_id: String,
    calendar_id: String,
    title: String,
    location: Option<String>,
    notes: Option<String>,
    /// Milliseconds since 1970. All-day events run from midnight to the last second of their last day, on this Mac's clock.
    start_ms: f64,
    end_ms: f64,
    all_day: bool,
    organizer: Option<DevicePerson>,
    is_organizer: bool,
    attendees: Vec<DevicePerson>,
    recurring: bool,
    url: Option<String>,
    free: bool,
    can_edit: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeviceEventInput {
    title: String,
    location: String,
    notes: String,
    start_ms: f64,
    end_ms: f64,
    all_day: bool,
    /// "daily", "weekdays", "weekly", "monthly" or "yearly"; only for new events.
    repeat: Option<String>,
}

#[cfg(target_os = "macos")]
mod mac {
    use super::*;
    use block2::RcBlock;
    use objc2::rc::{autoreleasepool, Retained};
    use objc2::runtime::{Bool, NSObjectProtocol};
    use objc2::{sel, AnyThread};
    use objc2_core_graphics::CGColor;
    use objc2_event_kit::{
        EKAuthorizationStatus, EKCalendar, EKEntityType, EKEvent, EKEventAvailability, EKEventStatus, EKEventStore,
        EKParticipant, EKParticipantRole, EKParticipantStatus, EKParticipantType, EKRecurrenceDayOfWeek,
        EKRecurrenceFrequency, EKRecurrenceRule, EKSourceType, EKSpan, EKWeekday,
    };
    use objc2_foundation::{NSArray, NSDate, NSError, NSString};
    use std::sync::mpsc;
    use std::time::Duration;

    const DAY_SECONDS: f64 = 86_400.0;

    fn authorization() -> EKAuthorizationStatus {
        unsafe { EKEventStore::authorizationStatusForEntityType(EKEntityType::Event) }
    }

    pub fn status() -> &'static str {
        match authorization() {
            EKAuthorizationStatus::FullAccess => "granted",
            EKAuthorizationStatus::NotDetermined => "undecided",
            // Denied, restricted by a profile, or allowed to add only: nothing to read.
            _ => "denied",
        }
    }

    /// Lets macOS ask the user. Answers at once when they chose before.
    pub fn request() -> Result<&'static str, String> {
        if authorization() != EKAuthorizationStatus::NotDetermined {
            return Ok(status());
        }
        let (sender, receiver) = mpsc::channel::<bool>();
        let done = RcBlock::new(move |granted: Bool, _error: *mut NSError| {
            let _ = sender.send(granted.as_bool());
        });
        let store = unsafe { EKEventStore::new() };
        let handler = RcBlock::as_ptr(&done);
        unsafe {
            // macOS 14 asks for "full access"; before that there was one kind.
            if store.respondsToSelector(sel!(requestFullAccessToEventsWithCompletion:)) {
                store.requestFullAccessToEventsWithCompletion(handler);
            } else {
                #[allow(deprecated)]
                store.requestAccessToEntityType_completion(EKEntityType::Event, handler);
            }
        }
        // The question stays up until answered; someone may walk away from it.
        let _ = receiver.recv_timeout(Duration::from_secs(600));
        Ok(status())
    }

    fn store() -> Result<Retained<EKEventStore>, String> {
        if authorization() != EKAuthorizationStatus::FullAccess {
            return Err("no-access".into());
        }
        Ok(unsafe { EKEventStore::new() })
    }

    fn failed(error: Retained<NSError>) -> String {
        error.localizedDescription().to_string()
    }

    fn filled(value: Option<Retained<NSString>>) -> Option<String> {
        value.map(|text| text.to_string()).filter(|text| !text.trim().is_empty())
    }

    fn millis(date: &NSDate) -> f64 {
        (date.timeIntervalSince1970() * 1000.0).round()
    }

    fn date(ms: f64) -> Retained<NSDate> {
        NSDate::dateWithTimeIntervalSince1970(ms / 1000.0)
    }

    fn hex(calendar: &EKCalendar) -> Option<String> {
        let color = unsafe { calendar.CGColor() }?;
        let count = CGColor::number_of_components(Some(&color));
        let parts = CGColor::components(Some(&color));
        if parts.is_null() {
            return None;
        }
        let part = |index: usize| ((unsafe { *parts.add(index) }).clamp(0.0, 1.0) * 255.0).round() as u8;
        match count {
            // Grey with alpha.
            2 => Some(format!("#{0:02x}{0:02x}{0:02x}", part(0))),
            count if count >= 4 => Some(format!("#{:02x}{:02x}{:02x}", part(0), part(1), part(2))),
            _ => None,
        }
    }

    fn account_id(calendar: &EKCalendar) -> String {
        unsafe { calendar.source() }
            .map(|source| unsafe { source.sourceIdentifier() }.to_string())
            .unwrap_or_else(|| "local".into())
    }

    pub fn accounts() -> Result<Vec<DeviceAccount>, String> {
        autoreleasepool(|_| {
            let store = store()?;
            let main = unsafe { store.defaultCalendarForNewEvents() }.map(|calendar| unsafe { calendar.calendarIdentifier() }.to_string());
            let mut accounts: Vec<DeviceAccount> = Vec::new();
            for calendar in unsafe { store.calendarsForEntityType(EKEntityType::Event) }.iter() {
                let Some(source) = (unsafe { calendar.source() }) else { continue };
                let id = unsafe { source.sourceIdentifier() }.to_string();
                let title = unsafe { source.title() }.to_string();
                let kind = match unsafe { source.sourceType() } {
                    EKSourceType::Local => "local",
                    EKSourceType::Exchange => "exchange",
                    EKSourceType::Subscribed => "subscribed",
                    EKSourceType::Birthdays => "birthdays",
                    EKSourceType::MobileMe => "icloud",
                    _ if title.eq_ignore_ascii_case("icloud") => "icloud",
                    _ => "caldav",
                };
                let calendar_id = unsafe { calendar.calendarIdentifier() }.to_string();
                let entry = DeviceCalendar {
                    primary: main.as_deref() == Some(calendar_id.as_str()),
                    id: calendar_id,
                    name: unsafe { calendar.title() }.to_string(),
                    color: hex(&calendar),
                    can_edit: unsafe { calendar.allowsContentModifications() },
                };
                match accounts.iter_mut().find(|account| account.id == id) {
                    Some(account) => account.calendars.push(entry),
                    None => accounts.push(DeviceAccount { id, title, kind, calendars: vec![entry] }),
                }
            }
            for account in &mut accounts {
                account.calendars.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()));
            }
            // iCloud first, as the Calendar app lists it.
            accounts.sort_by_key(|account| (account.kind != "icloud", account.title.to_lowercase()));
            Ok(accounts)
        })
    }

    fn person(participant: &EKParticipant, organizer: bool) -> DevicePerson {
        let address = unsafe { participant.URL() }.absoluteString().map(|url| url.to_string());
        let email = address
            .and_then(|url| url.strip_prefix("mailto:").or(url.strip_prefix("MAILTO:")).map(str::to_owned))
            .filter(|email| email.contains('@'));
        let role = unsafe { participant.participantRole() };
        DevicePerson {
            email,
            name: filled(unsafe { participant.name() }),
            response: match unsafe { participant.participantStatus() } {
                EKParticipantStatus::Accepted => "accepted",
                EKParticipantStatus::Declined => "declined",
                EKParticipantStatus::Tentative => "tentative",
                _ => "needsAction",
            },
            organizer: organizer || role == EKParticipantRole::Chair,
            me: unsafe { participant.isCurrentUser() },
            optional: role == EKParticipantRole::Optional,
        }
    }

    fn recurring(event: &EKEvent) -> bool {
        unsafe { event.hasRecurrenceRules() || event.isDetached() }
    }

    fn event_id(event: &EKEvent) -> Option<String> {
        let id = unsafe { event.eventIdentifier() }?.to_string();
        Some(if recurring(event) { format!("{id}#{}", millis(&*unsafe { event.startDate() })) } else { id })
    }

    fn view(event: &EKEvent) -> Option<DeviceEvent> {
        if unsafe { event.status() } == EKEventStatus::Canceled {
            return None;
        }
        let calendar = unsafe { event.calendar() }?;
        let organizer = unsafe { event.organizer() };
        let attendees: Vec<DevicePerson> = unsafe { event.attendees() }
            .map(|list| {
                list.iter()
                    .filter(|participant| {
                        let kind = unsafe { participant.participantType() };
                        kind != EKParticipantType::Room && kind != EKParticipantType::Resource
                    })
                    .map(|participant| person(&participant, false))
                    .collect()
            })
            .unwrap_or_default();
        let is_organizer = attendees.is_empty() || organizer.as_ref().is_none_or(|person| unsafe { person.isCurrentUser() });
        Some(DeviceEvent {
            id: event_id(event)?,
            account_id: account_id(&calendar),
            calendar_id: unsafe { calendar.calendarIdentifier() }.to_string(),
            title: unsafe { event.title() }.to_string(),
            location: filled(unsafe { event.location() }),
            notes: filled(unsafe { event.notes() }),
            start_ms: millis(&*unsafe { event.startDate() }),
            end_ms: millis(&*unsafe { event.endDate() }),
            all_day: unsafe { event.isAllDay() },
            organizer: organizer.map(|participant| person(&participant, true)),
            is_organizer,
            attendees,
            recurring: recurring(event),
            url: unsafe { event.URL() }.and_then(|url| url.absoluteString()).map(|url| url.to_string()),
            free: unsafe { event.availability() } == EKEventAvailability::Free,
            can_edit: unsafe { calendar.allowsContentModifications() } && is_organizer,
        })
    }

    fn between(store: &EKEventStore, from_ms: f64, to_ms: f64, calendars: Option<&NSArray<EKCalendar>>) -> Retained<NSArray<EKEvent>> {
        unsafe {
            let predicate = store.predicateForEventsWithStartDate_endDate_calendars(&date(from_ms), &date(to_ms), calendars);
            store.eventsMatchingPredicate(&predicate)
        }
    }

    /// The events in [from, to) of the calendars named, a series as its occurrences.
    pub fn events(from_ms: f64, to_ms: f64, calendar_ids: Vec<String>) -> Result<Vec<DeviceEvent>, String> {
        autoreleasepool(|_| {
            let store = store()?;
            let chosen: Vec<Retained<EKCalendar>> = calendar_ids
                .iter()
                .filter_map(|id| unsafe { store.calendarWithIdentifier(&NSString::from_str(id)) })
                .collect();
            if chosen.is_empty() {
                return Ok(Vec::new());
            }
            let calendars = NSArray::from_retained_slice(&chosen);
            let mut found: Vec<DeviceEvent> = between(&store, from_ms, to_ms, Some(&calendars))
                .iter()
                .filter_map(|event| view(&event))
                .filter(|event| event.start_ms < to_ms)
                .collect();
            found.sort_by(|a, b| a.start_ms.total_cmp(&b.start_ms));
            Ok(found)
        })
    }

    /// The event an id names; of a series the occurrence that starts when the id says.
    fn find(store: &EKEventStore, id: &str) -> Result<Retained<EKEvent>, String> {
        let gone = || "gone".to_string();
        let Some((identifier, start)) = id.rsplit_once('#') else {
            return unsafe { store.eventWithIdentifier(&NSString::from_str(id)) }.ok_or_else(gone);
        };
        let start_ms: f64 = start.parse().map_err(|_| gone())?;
        let window = DAY_SECONDS * 1000.0;
        let found = between(store, start_ms - window, start_ms + window, None).iter().find(|event| {
            let same = unsafe { event.eventIdentifier() }.is_some_and(|other| other.to_string() == identifier);
            same && (millis(&*unsafe { event.startDate() }) - start_ms).abs() < 1000.0
        });
        found.ok_or_else(gone)
    }

    fn rule(repeat: &str) -> Option<Retained<EKRecurrenceRule>> {
        let simple = |frequency| unsafe {
            EKRecurrenceRule::initRecurrenceWithFrequency_interval_end(EKRecurrenceRule::alloc(), frequency, 1, None)
        };
        Some(match repeat {
            "daily" => simple(EKRecurrenceFrequency::Daily),
            "weekly" => simple(EKRecurrenceFrequency::Weekly),
            "monthly" => simple(EKRecurrenceFrequency::Monthly),
            "yearly" => simple(EKRecurrenceFrequency::Yearly),
            "weekdays" => {
                let days: Vec<Retained<EKRecurrenceDayOfWeek>> =
                    [EKWeekday::Monday, EKWeekday::Tuesday, EKWeekday::Wednesday, EKWeekday::Thursday, EKWeekday::Friday]
                        .into_iter()
                        .map(|day| unsafe { EKRecurrenceDayOfWeek::dayOfWeek(day) })
                        .collect();
                unsafe {
                    EKRecurrenceRule::initRecurrenceWithFrequency_interval_daysOfTheWeek_daysOfTheMonth_monthsOfTheYear_weeksOfTheYear_daysOfTheYear_setPositions_end(
                        EKRecurrenceRule::alloc(),
                        EKRecurrenceFrequency::Weekly,
                        1,
                        Some(&NSArray::from_retained_slice(&days)),
                        None,
                        None,
                        None,
                        None,
                        None,
                        None,
                    )
                }
            }
            _ => return None,
        })
    }

    fn fill(event: &EKEvent, input: &DeviceEventInput) {
        let text = |value: &str| (!value.is_empty()).then(|| NSString::from_str(value));
        unsafe {
            event.setTitle(Some(&NSString::from_str(&input.title)));
            event.setLocation(text(&input.location).as_deref());
            event.setNotes(text(&input.notes).as_deref());
            event.setAllDay(input.all_day);
            event.setStartDate(Some(&date(input.start_ms)));
            event.setEndDate(Some(&date(input.end_ms)));
        }
    }

    pub fn create(calendar_id: String, input: DeviceEventInput) -> Result<Option<DeviceEvent>, String> {
        autoreleasepool(|_| {
            let store = store()?;
            let calendar = unsafe { store.calendarWithIdentifier(&NSString::from_str(&calendar_id)) }.ok_or("gone")?;
            if !unsafe { calendar.allowsContentModifications() } {
                return Err("read-only".into());
            }
            let event = unsafe { EKEvent::eventWithEventStore(&store) };
            unsafe { event.setCalendar(Some(&calendar)) };
            fill(&event, &input);
            if let Some(rule) = input.repeat.as_deref().and_then(rule) {
                unsafe { event.addRecurrenceRule(&rule) };
            }
            unsafe { store.saveEvent_span_error(&event, EKSpan::ThisEvent) }.map_err(failed)?;
            Ok(view(&event))
        })
    }

    /// Changes the event; of a series only the occurrence the id names.
    pub fn update(event_id: String, input: DeviceEventInput) -> Result<Option<DeviceEvent>, String> {
        autoreleasepool(|_| {
            let store = store()?;
            let event = find(&store, &event_id)?;
            fill(&event, &input);
            unsafe { store.saveEvent_span_error(&event, EKSpan::ThisEvent) }.map_err(failed)?;
            Ok(view(&event))
        })
    }

    /// Removes the event, one occurrence of a series, or with `series` all of it.
    pub fn remove(event_id: String, series: bool) -> Result<(), String> {
        autoreleasepool(|_| {
            let store = store()?;
            let (event, span) = match (series, event_id.rsplit_once('#')) {
                // The series from its first occurrence on.
                (true, Some((identifier, _))) => (
                    unsafe { store.eventWithIdentifier(&NSString::from_str(identifier)) }.ok_or("gone")?,
                    EKSpan::FutureEvents,
                ),
                _ => (find(&store, &event_id)?, EKSpan::ThisEvent),
            };
            unsafe { store.removeEvent_span_error(&event, span) }.map_err(failed)
        })
    }
}

#[cfg(not(target_os = "macos"))]
mod mac {
    use super::*;

    const ABSENT: &str = "unsupported";

    pub fn status() -> &'static str {
        ABSENT
    }
    pub fn request() -> Result<&'static str, String> {
        Ok(ABSENT)
    }
    pub fn accounts() -> Result<Vec<DeviceAccount>, String> {
        Err(ABSENT.into())
    }
    pub fn events(_from_ms: f64, _to_ms: f64, _calendar_ids: Vec<String>) -> Result<Vec<DeviceEvent>, String> {
        Err(ABSENT.into())
    }
    pub fn create(_calendar_id: String, _input: DeviceEventInput) -> Result<Option<DeviceEvent>, String> {
        Err(ABSENT.into())
    }
    pub fn update(_event_id: String, _input: DeviceEventInput) -> Result<Option<DeviceEvent>, String> {
        Err(ABSENT.into())
    }
    pub fn remove(_event_id: String, _series: bool) -> Result<(), String> {
        Err(ABSENT.into())
    }
}

// All of these run off the main thread (`async`): EventKit reads take a moment,
// and the question macOS asks stays up until it is answered.

/// "granted", "undecided", "denied", or "unsupported" where there is no EventKit.
#[tauri::command(async)]
pub fn device_calendar_status() -> &'static str {
    mac::status()
}

#[tauri::command(async)]
pub fn device_calendar_request() -> Result<&'static str, String> {
    mac::request()
}

#[tauri::command(async)]
pub fn device_calendar_accounts() -> Result<Vec<DeviceAccount>, String> {
    mac::accounts()
}

#[tauri::command(async)]
pub fn device_calendar_events(from_ms: f64, to_ms: f64, calendar_ids: Vec<String>) -> Result<Vec<DeviceEvent>, String> {
    mac::events(from_ms, to_ms, calendar_ids)
}

#[tauri::command(async)]
pub fn device_calendar_create(calendar_id: String, input: DeviceEventInput) -> Result<Option<DeviceEvent>, String> {
    mac::create(calendar_id, input)
}

#[tauri::command(async)]
pub fn device_calendar_update(event_id: String, input: DeviceEventInput) -> Result<Option<DeviceEvent>, String> {
    mac::update(event_id, input)
}

#[tauri::command(async)]
pub fn device_calendar_remove(event_id: String, series: bool) -> Result<(), String> {
    mac::remove(event_id, series)
}

#[cfg(test)]
mod tests {
    /// Asking how things stand never brings up the system's question.
    #[test]
    fn status_is_one_of_the_known_answers() {
        assert!(["granted", "undecided", "denied", "unsupported"].contains(&super::mac::status()));
    }
}
