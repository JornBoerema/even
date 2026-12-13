import Foundation
import SwiftUI

// Even plannen (`apps/plan-web`, `packages/mail-core/src/calendar-types.ts`):
// the calendars of the connected mailboxes and iCloud accounts. Events are read
// from the provider when asked for and kept only while the app runs.

struct PlanCalendar: Codable, Hashable {
    /// The provider's id; unique within the mailbox.
    let id: String
    let accountId: String
    let name: String
    /// The provider's colour (#rrggbb), when it has one.
    let color: String?
    let canEdit: Bool
    let primary: Bool
    let shownByDefault: Bool

    var key: String { "\(accountId):\(id)" }
}

struct PlanAccount: Codable, Identifiable, Hashable {
    let id: String
    /// "gmail", "outlook", "icloud", or "even" for the person's own calendars, kept by Even.
    let provider: String
    let email: String
    let color: Int
    /// "ok", "needs_access", "reauth" or "failed".
    let state: String
    let calendars: [PlanCalendar]

    var providerName: String { provider == "gmail" ? "Google" : provider == "icloud" ? "iCloud" : provider == "even" ? "Even" : "Outlook" }
    /// Own calendars have no address: they go by what they are.
    var isOwn: Bool { provider == "even" }
    var label: String { isOwn ? t("My calendars", "Mijn agenda's") : email }
}

/// A mailbox of the person's whose calendars could be linked here (`LinkableMailbox`).
struct PlanMailbox: Codable, Identifiable, Hashable {
    let id: String
    /// "gmail" or "outlook".
    let provider: String
    let email: String
    let color: Int
    /// Whether its grant covers the calendars already; if not, linking asks for it.
    let hasAccess: Bool
}

/// The colours an own calendar can have (`OWN_CALENDAR_COLORS`).
enum OwnCalendarColors {
    static let all = ["#4f8fe6", "#e0a526", "#e2567f", "#3fae74", "#9a6ad8", "#3fb2c4", "#e05a3a", "#8a8f99"]
}

struct PlanPerson: Codable, Hashable {
    var email: String
    var name: String?

    var label: String { name?.isEmpty == false ? name! : email }

    func encode(to encoder: Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        try container.encode(email, forKey: .email)
        // The API wants the name named, also when there is none.
        try container.encode(name, forKey: .name)
    }
}

struct PlanAttendee: Codable, Hashable {
    let email: String
    let name: String?
    /// "accepted", "tentative", "declined" or "needsAction".
    let response: String
    let organizer: Bool
    let isSelf: Bool
    let optional: Bool

    private enum CodingKeys: String, CodingKey { case email, name, response, organizer, isSelf = "self", optional }

    var label: String { name?.isEmpty == false ? name! : email }
}

struct PlanEvent: Decodable, Identifiable, Hashable {
    /// The provider's id of this occurrence.
    let eventId: String
    let accountId: String
    let calendarId: String
    var title: String
    var location: String?
    var description: String?
    var allDay: Bool
    var organizer: PlanPerson?
    var isOrganizer: Bool
    var attendees: [PlanAttendee]
    /// The mailbox's own answer to an invitation; nil when it organizes or nobody was invited.
    var myResponse: String?
    var recurring: Bool
    var meetingUrl: String?
    var webLink: String?
    var free: Bool
    var canEdit: Bool
    /// When it starts and ends here; an all-day event from midnight to the midnight after its last day.
    var from: Date
    var to: Date

    var id: String { "\(accountId):\(calendarId):\(eventId)" }
    var calendarKey: String { "\(accountId):\(calendarId)" }
    var declined: Bool { myResponse == "declined" }
    var unanswered: Bool { myResponse == "needsAction" }
    var guests: [PlanAttendee] { attendees.filter { !$0.isSelf } }

    private enum CodingKeys: String, CodingKey {
        case eventId = "id", accountId, calendarId, title, location, description, start, end, allDay, organizer
        case isOrganizer, attendees, myResponse, recurring, meetingUrl, webLink, free, canEdit
    }

    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        eventId = try container.decode(String.self, forKey: .eventId)
        accountId = try container.decode(String.self, forKey: .accountId)
        calendarId = try container.decode(String.self, forKey: .calendarId)
        title = try container.decodeIfPresent(String.self, forKey: .title) ?? ""
        location = try container.decodeIfPresent(String.self, forKey: .location)
        description = try container.decodeIfPresent(String.self, forKey: .description)
        allDay = try container.decodeIfPresent(Bool.self, forKey: .allDay) ?? false
        organizer = try container.decodeIfPresent(PlanPerson.self, forKey: .organizer)
        isOrganizer = try container.decodeIfPresent(Bool.self, forKey: .isOrganizer) ?? false
        attendees = try container.decodeIfPresent([PlanAttendee].self, forKey: .attendees) ?? []
        myResponse = try container.decodeIfPresent(String.self, forKey: .myResponse)
        recurring = try container.decodeIfPresent(Bool.self, forKey: .recurring) ?? false
        meetingUrl = try container.decodeIfPresent(String.self, forKey: .meetingUrl)
        webLink = try container.decodeIfPresent(String.self, forKey: .webLink)
        free = try container.decodeIfPresent(Bool.self, forKey: .free) ?? false
        canEdit = try container.decodeIfPresent(Bool.self, forKey: .canEdit) ?? false
        let start = try container.decode(String.self, forKey: .start)
        let end = try container.decode(String.self, forKey: .end)
        guard let from = PlanTime.read(start, allDay: allDay), let to = PlanTime.read(end, allDay: allDay) else {
            throw DecodingError.dataCorruptedError(forKey: .start, in: container, debugDescription: "Not a moment: \(start) – \(end)")
        }
        self.from = from
        self.to = max(to, from)
    }

    init(
        eventId: String, accountId: String, calendarId: String, title: String, from: Date, to: Date, allDay: Bool = false,
        location: String? = nil, description: String? = nil, organizer: PlanPerson? = nil, isOrganizer: Bool = true,
        attendees: [PlanAttendee] = [], myResponse: String? = nil, recurring: Bool = false, meetingUrl: String? = nil,
        webLink: String? = nil, free: Bool = false, canEdit: Bool = true
    ) {
        self.eventId = eventId
        self.accountId = accountId
        self.calendarId = calendarId
        self.title = title
        self.from = from
        self.to = to
        self.allDay = allDay
        self.location = location
        self.description = description
        self.organizer = organizer
        self.isOrganizer = isOrganizer
        self.attendees = attendees
        self.myResponse = myResponse
        self.recurring = recurring
        self.meetingUrl = meetingUrl
        self.webLink = webLink
        self.free = free
        self.canEdit = canEdit
    }
}

/// A new event, or the fields of one that change (`CalendarEventInput`).
struct EventInput: Encodable {
    var title: String
    /// Local wall time "2026-11-16T09:30" in `timeZone`, or a date when all day (end exclusive).
    var start: String
    var end: String
    var allDay: Bool
    var timeZone: String
    var location: String
    var description: String
    var attendees: [PlanPerson]
    /// Only when creating; a series keeps the rhythm it has.
    var `repeat`: String?
}

struct EventRef: Encodable {
    let accountId: String
    let calendarId: String
    let eventId: String
}

extension PlanEvent {
    var ref: EventRef { EventRef(accountId: accountId, calendarId: calendarId, eventId: eventId) }
}

/// Days and moments as the calendar reads and writes them, in this device's time zone.
enum PlanTime {
    /// Weeks start on Monday, as on the web.
    static let calendar: Calendar = {
        var calendar = Calendar(identifier: .gregorian)
        calendar.firstWeekday = 2
        calendar.minimumDaysInFirstWeek = 4
        return calendar
    }()

    static var zone: String { TimeZone.current.identifier }

    private static let withFraction: ISO8601DateFormatter = {
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return formatter
    }()
    private static let plain = ISO8601DateFormatter()

    private static func fixed(_ format: String) -> DateFormatter {
        let formatter = DateFormatter()
        formatter.locale = Locale(identifier: "en_US_POSIX")
        formatter.calendar = calendar
        formatter.dateFormat = format
        return formatter
    }
    private static let dayFormat = fixed("yyyy-MM-dd")
    private static let wallFormat = fixed("yyyy-MM-dd'T'HH:mm")
    private static let monthFormat = fixed("yyyy-MM")

    /// An instant, or a date (an all-day event's) as the midnight it starts on here.
    static func read(_ text: String, allDay: Bool) -> Date? {
        if allDay || text.count == 10 { return dayFormat.date(from: String(text.prefix(10))) }
        return withFraction.date(from: text) ?? plain.date(from: text)
    }

    /// A wall time as Evi's cards carry it ("2026-12-12T10:00", or a date).
    static func readWall(_ text: String) -> Date? {
        text.count == 10 ? dayFormat.date(from: text) : wallFormat.date(from: String(text.prefix(16)))
    }

    static func dayKey(_ date: Date) -> String { dayFormat.string(from: date) }
    static func day(_ key: String) -> Date? { dayFormat.date(from: key) }
    static func wall(_ date: Date) -> String { wallFormat.string(from: date) }
    static func monthKey(_ date: Date) -> String { monthFormat.string(from: date) }
    static func instant(_ date: Date) -> String { withFraction.string(from: date) }

    static func startOfDay(_ date: Date) -> Date { calendar.startOfDay(for: date) }
    static func add(_ days: Int, to date: Date) -> Date { calendar.date(byAdding: .day, value: days, to: date) ?? date }
    static func startOfWeek(_ date: Date) -> Date { calendar.dateInterval(of: .weekOfYear, for: date)?.start ?? startOfDay(date) }
    static func startOfMonth(_ date: Date) -> Date { calendar.dateInterval(of: .month, for: date)?.start ?? startOfDay(date) }
    static func addMonths(_ months: Int, to date: Date) -> Date { calendar.date(byAdding: .month, value: months, to: date) ?? date }
    static func days(from: Date, to: Date) -> Int { calendar.dateComponents([.day], from: startOfDay(from), to: startOfDay(to)).day ?? 0 }
    static func isToday(_ date: Date) -> Bool { calendar.isDateInToday(date) }
    static func sameDay(_ a: Date, _ b: Date) -> Bool { calendar.isDate(a, inSameDayAs: b) }
    static func minutes(_ date: Date) -> Int {
        let parts = calendar.dateComponents([.hour, .minute], from: date)
        return (parts.hour ?? 0) * 60 + (parts.minute ?? 0)
    }
    static func at(_ minutes: Int, on day: Date) -> Date {
        calendar.date(byAdding: .minute, value: minutes, to: startOfDay(day)) ?? day
    }

    private static func localized(_ template: String) -> DateFormatter {
        let formatter = DateFormatter()
        formatter.locale = Prefs.shared.locale
        formatter.setLocalizedDateFormatFromTemplate(template)
        return formatter
    }

    /// "10:00".
    static func clock(_ date: Date) -> String {
        let formatter = DateFormatter()
        formatter.locale = Prefs.shared.locale
        formatter.dateFormat = "HH:mm"
        return formatter.string(from: date)
    }
    /// "december 2026".
    static func monthTitle(_ date: Date) -> String { localized("MMMM yyyy").string(from: date) }
    /// "december".
    static func monthName(_ date: Date) -> String { localized("MMMM").string(from: date) }
    /// "za 12 dec".
    static func shortDay(_ date: Date) -> String { localized("EEE d MMM").string(from: date) }
    /// "zaterdag 12 december".
    static func longDay(_ date: Date) -> String { localized("EEEE d MMMM").string(from: date) }
    /// "zondag 13 december 2026".
    static func fullDay(_ date: Date) -> String { localized("EEEE d MMMM yyyy").string(from: date) }
    /// "za".
    static func weekday(_ date: Date) -> String { localized("EEEEEE").string(from: date) }
    static func week(_ date: Date) -> Int { calendar.component(.weekOfYear, from: date) }

    /// "za 12 dec · 10:00 – 11:00", "za 12 dec · hele dag", "za 12 – ma 14 dec".
    static func when(from: Date, to: Date, allDay: Bool) -> String {
        if allDay {
            let last = add(-1, to: to)
            if last <= from { return "\(shortDay(from)) · \(t("all day", "hele dag"))" }
            return "\(shortDay(from)) – \(shortDay(last))"
        }
        if sameDay(from, to) || to == startOfDay(to) && days(from: from, to: to) == 1 {
            return "\(shortDay(from)) · \(clock(from)) – \(clock(to))"
        }
        return "\(shortDay(from)) \(clock(from)) – \(shortDay(to)) \(clock(to))"
    }
}

extension Color {
    /// "#rrggbb" as the providers give a calendar's colour.
    init?(hex: String?) {
        guard let hex, hex.hasPrefix("#"), hex.count == 7, let value = UInt32(hex.dropFirst(), radix: 16) else { return nil }
        self.init(red: Double((value >> 16) & 0xFF) / 255, green: Double((value >> 8) & 0xFF) / 255, blue: Double(value & 0xFF) / 255)
    }
}

/// What the calendar shows: the months one under the other, or days side by side.
enum PlanMode: String, CaseIterable, Identifiable {
    case month, day, three, week

    var id: String { rawValue }
    /// How many days show side by side.
    var days: Int { self == .three ? 3 : self == .week ? 7 : 1 }
    var title: String {
        switch self {
        case .month: t("Month", "Maand")
        case .day: t("Day", "Dag")
        case .three: t("3 days", "3 dagen")
        case .week: t("Week", "Week")
        }
    }
}

/// What the event form starts from: a new event at a moment, or one to change.
struct EventDraft: Identifiable {
    let id = UUID()
    var editing: PlanEvent?
    var start: Date
    var end: Date
    var allDay = false
}

/// One event as a day's column draws it: where it starts and ends, and which
/// of the columns it shares with what overlaps it.
struct DaySlot: Identifiable {
    let event: PlanEvent
    /// Minutes from midnight, cut to this day.
    let start: Int
    let end: Int
    var column = 0
    var columns = 1

    var id: String { event.id }
}

/// The calendars and their events (`apps/plan-web/src/lib/calendar.ts`). Events
/// are kept per month as they were last read; the screen changes first and the
/// provider after it.
@Observable
@MainActor
final class PlanStore {
    /// The account id the person's own calendars go by (`OWN_CALENDARS_ID`).
    static let ownAccountId = "even"

    var accounts: [PlanAccount] = []
    var loaded = false
    var error: String?
    /// The day the screen is on.
    var selected = PlanTime.startOfDay(Date())
    var mode: PlanMode = .day {
        didSet { UserDefaults.standard.set(mode.rawValue, forKey: "plan.mode") }
    }
    /// The event whose details show, and the form on top.
    var opened: PlanEvent?
    var form: EventDraft?
    var managing = false
    var searching = false
    var inbox = false
    /// The month as a small grid with the day's events listed under it, instead of the months in full.
    var monthList: Bool {
        didSet { UserDefaults.standard.set(monthList, forKey: "plan.monthList") }
    }
    /// The person's mailboxes whose calendars are not linked yet.
    var linkable: [PlanMailbox] = []
    /// Mailboxes whose calendars could not be read just now.
    var failed: Set<String> = []
    var loading = false
    /// Says what happened, through the app's toast.
    var notify: (Toast) -> Void = { _ in }
    /// A mailbox was connected here: the mail app should know of it too.
    var connected: () async -> Void = {}

    /// Which calendars show: a choice made on this device, else what the provider shows by default.
    private(set) var shown: [String: Bool]
    /// The calendar new events go in ("account:calendar"), also told to Evi.
    private(set) var defaultKey: String?

    private struct Month {
        var events: [PlanEvent]
        var from: Date
        var to: Date
        var loadedAt: Date
    }
    private var months: [String: Month] = [:]
    private var fetching: Set<String> = []
    /// Every event by the days it falls on.
    private(set) var byDay: [String: [PlanEvent]] = [:]
    private var flow: WebFlow?
    /// An event to open as soon as its day is read (asked for from Evi).
    private var wanted: String?

    static let shownKey = "even.plan.shown"
    static let defaultCalendarKey = "even.plan.default"

    init() {
        let defaults = UserDefaults.standard
        shown = (defaults.dictionary(forKey: Self.shownKey) as? [String: Bool]) ?? [:]
        defaultKey = defaults.string(forKey: Self.defaultCalendarKey)
        monthList = defaults.bool(forKey: "plan.monthList")
        if let stored = defaults.string(forKey: "plan.mode"), let mode = PlanMode(rawValue: stored) {
            self.mode = mode
        } else if UIDevice.current.userInterfaceIdiom == .pad {
            self.mode = .week
        }
    }

    // MARK: Calendars

    var calendars: [PlanCalendar] { accounts.flatMap(\.calendars) }
    var writable: [PlanCalendar] { calendars.filter(\.canEdit) }
    var hasCalendars: Bool { !calendars.isEmpty }

    func isShown(_ calendar: PlanCalendar) -> Bool { shown[calendar.key] ?? calendar.shownByDefault }

    func calendar(_ key: String) -> PlanCalendar? { calendars.first { $0.key == key } }
    func account(_ id: String) -> PlanAccount? { accounts.first { $0.id == id } }

    /// Where a new event goes: the calendar chosen here, else the first mailbox's main one.
    var defaultCalendar: PlanCalendar? {
        if let defaultKey, let chosen = writable.first(where: { $0.key == defaultKey }) { return chosen }
        return writable.first(where: \.primary) ?? writable.first
    }

    func toggle(_ calendar: PlanCalendar) {
        shown[calendar.key] = !isShown(calendar)
        UserDefaults.standard.set(shown, forKey: Self.shownKey)
        index()
        // Hidden calendars are not read; one that shows again is.
        if isShown(calendar) { Task { await reload() } }
    }

    func makeDefault(_ calendar: PlanCalendar) {
        defaultKey = calendar.key
        UserDefaults.standard.set(calendar.key, forKey: Self.defaultCalendarKey)
        notify(Toast(message: t("New events now go in \(calendar.name)", "Nieuwe afspraken komen nu in \(calendar.name)")))
    }

    /// The colour an event is drawn in: its calendar's, else its mailbox's.
    func color(_ event: PlanEvent) -> Color { color(calendarKey: event.calendarKey, accountId: event.accountId) }

    func color(_ calendar: PlanCalendar) -> Color { color(calendarKey: calendar.key, accountId: calendar.accountId) }

    func color(calendarKey: String, accountId: String) -> Color {
        if let calendar = calendar(calendarKey), let color = Color(hex: calendar.color) { return color }
        return Theme.accountColor(account(accountId)?.color ?? 0)
    }

    // MARK: Reading

    private struct Accounts: Decodable {
        let accounts: [PlanAccount]
        let mailboxes: [PlanMailbox]?
    }
    private struct Events: Decodable {
        let events: [PlanEvent]
        let failed: [String]?
    }

    func start() async {
        if Demo.enabled {
            accounts = Demo.planAccounts
            loaded = true
            let events = Demo.planEvents
            let from = PlanTime.add(-40, to: selected)
            months["demo"] = Month(events: events, from: from, to: PlanTime.add(80, to: from), loadedAt: Date())
            index()
            return
        }
        await loadAccounts()
        await ensure(selected)
    }

    func loadAccounts() async {
        guard !Demo.enabled else { return }
        do {
            let answer: Accounts = try await API.get("/api/plan/accounts")
            accounts = answer.accounts
            linkable = answer.mailboxes ?? []
            error = nil
        } catch {
            if !loaded { self.error = errorText(error) }
        }
        loaded = true
    }

    /// Makes sure the month around `date` is read, and the ones next to it soon after.
    func ensure(_ date: Date) async {
        guard !Demo.enabled, hasCalendars else { return }
        let month = PlanTime.startOfMonth(date)
        await load(month)
        for step in [1, -1] {
            let near = PlanTime.addMonths(step, to: month)
            if months[PlanTime.monthKey(near)] == nil { Task { await load(near) } }
        }
    }

    /// Reads what shows again when it is older than half a minute: the screen came back, or a timer passed.
    func refresh(force: Bool = false) async {
        guard !Demo.enabled, loaded else { return }
        await loadAccounts()
        let key = PlanTime.monthKey(selected)
        if force || (months[key]?.loadedAt ?? .distantPast) < Date().addingTimeInterval(-30) {
            await load(PlanTime.startOfMonth(selected), fresh: true)
        }
    }

    /// Everything again, after something changed that the cache can't follow.
    func reload() async {
        guard !Demo.enabled else { return }
        let current = PlanTime.monthKey(selected)
        months = months.filter { $0.key == current }
        await load(PlanTime.startOfMonth(selected), fresh: true)
        await ensure(selected)
    }

    private func load(_ month: Date, fresh: Bool = false) async {
        let key = PlanTime.monthKey(month)
        guard !fetching.contains(key), fresh || months[key] == nil else { return }
        fetching.insert(key)
        loading = true
        defer {
            fetching.remove(key)
            loading = !fetching.isEmpty
        }
        // A week on either side, so a week that crosses the month is whole.
        let from = PlanTime.add(-7, to: month)
        let to = PlanTime.add(7, to: PlanTime.addMonths(1, to: month))
        var path = "/api/plan/events?from=\(PlanTime.instant(from).queryEncoded)&to=\(PlanTime.instant(to).queryEncoded)&tz=\(PlanTime.zone.queryEncoded)"
        for calendar in calendars where !isShown(calendar) { path += "&hidden=\(calendar.key.queryEncoded)" }
        do {
            let answer: Events = try await API.get(path)
            months[key] = Month(events: answer.events, from: from, to: to, loadedAt: Date())
            failed = Set(answer.failed ?? [])
            index()
            openWanted()
        } catch {
            if months[key] == nil, PlanTime.monthKey(selected) == key { notify(Toast(message: errorText(error), isError: true)) }
        }
    }

    /// Sorts every event under the days it falls on. A day takes its events from
    /// its own month when that is read, so one that was deleted doesn't linger in
    /// the edge of the month next to it.
    private func index() {
        var days: [String: [String: PlanEvent]] = [:]
        let visible = Set(calendars.filter(isShown).map(\.key))
        for (key, month) in months {
            for event in month.events where visible.isEmpty || visible.contains(event.calendarKey) || calendar(event.calendarKey) == nil {
                var day = PlanTime.startOfDay(max(event.from, month.from))
                // An event that ends at midnight doesn't count for the day that starts then.
                let last = event.to > event.from ? event.to.addingTimeInterval(-1) : event.to
                var guardCount = 0
                while day <= last, day < month.to, guardCount < 62 {
                    let own = PlanTime.monthKey(day)
                    if key == "demo" || own == key || months[own] == nil {
                        days[PlanTime.dayKey(day), default: [:]][event.id] = event
                    }
                    day = PlanTime.add(1, to: day)
                    guardCount += 1
                }
            }
        }
        byDay = days.mapValues { $0.values.sorted { ($0.from, $0.title) < ($1.from, $1.title) } }
    }

    func events(on day: Date) -> [PlanEvent] { byDay[PlanTime.dayKey(day)] ?? [] }

    /// Invitations still to answer, from today on, among what is read.
    var invitations: [PlanEvent] {
        let today = PlanTime.startOfDay(Date())
        var seen: Set<String> = []
        return byDay.values.joined()
            .filter { $0.unanswered && $0.to >= today && seen.insert($0.id).inserted }
            .sorted { $0.from < $1.from }
    }

    private struct Found: Decodable { let events: [PlanEvent] }

    /// Events by their title, place or guests, around today (`GET /api/plan/search`).
    func search(_ query: String) async throws -> [PlanEvent] {
        if Demo.enabled {
            let words = query.lowercased().split(separator: " ")
            return Demo.planEvents
                .filter { event in words.allSatisfy { "\(event.title) \(event.location ?? "")".lowercased().contains($0) } }
                .sorted { $0.from < $1.from }
        }
        let found: Found = try await API.get("/api/plan/search?q=\(query.queryEncoded)&tz=\(PlanTime.zone.queryEncoded)")
        return found.events
    }

    /// Goes to an event's day and opens it there.
    func reveal(_ event: PlanEvent) {
        select(event.from)
        if mode == .month { mode = .day }
        opened = event
    }

    /// What sits above the hours: all-day events and ones that span the whole day.
    func allDay(on day: Date) -> [PlanEvent] {
        let next = PlanTime.add(1, to: day)
        return events(on: day).filter { $0.allDay || ($0.from <= day && $0.to >= next) }
    }

    /// The timed events of a day, each with its place among those it overlaps.
    func slots(on day: Date) -> [DaySlot] {
        let next = PlanTime.add(1, to: day)
        var slots: [DaySlot] = events(on: day)
            .filter { !$0.allDay && !($0.from <= day && $0.to >= next) }
            .map { event in
                let start = event.from <= day ? 0 : PlanTime.minutes(event.from)
                let end = event.to >= next ? 24 * 60 : PlanTime.minutes(event.to)
                // Short events keep enough height to read their title.
                return DaySlot(event: event, start: start, end: max(end, start + 25))
            }
            .sorted { ($0.start, -$0.end) < ($1.start, -$1.end) }
        var group: [Int] = []
        var groupEnd = 0
        func close() {
            let width = (group.map { slots[$0].column }.max() ?? 0) + 1
            for index in group { slots[index].columns = width }
            group = []
        }
        for index in slots.indices {
            if !group.isEmpty, slots[index].start >= groupEnd { close() }
            let taken = Set(group.filter { slots[$0].end > slots[index].start }.map { slots[$0].column })
            var column = 0
            while taken.contains(column) { column += 1 }
            slots[index].column = column
            group.append(index)
            groupEnd = max(groupEnd, slots[index].end)
        }
        close()
        return slots
    }

    // MARK: Moving about

    func select(_ date: Date) {
        let day = PlanTime.startOfDay(date)
        guard day != selected else { return }
        selected = day
        Task { await ensure(day) }
    }

    /// Opens a day, and the event on it when it is named (from one of Evi's cards).
    func show(day key: String, event: String? = nil) {
        if let date = PlanTime.day(String(key.prefix(10))) { select(date) }
        if mode == .month { mode = .day }
        wanted = event
        openWanted()
    }

    private func openWanted() {
        guard let wanted, let event = byDay.values.joined().first(where: { $0.id == wanted }) else { return }
        self.wanted = nil
        opened = event
    }

    func newEvent(at start: Date? = nil, allDay: Bool = false) {
        guard defaultCalendar != nil else {
            notify(Toast(message: t("There is no calendar you can add events to.", "Er is geen agenda waarin je afspraken kunt maken."), isError: true))
            return
        }
        let begin = start ?? defaultStart()
        form = EventDraft(start: begin, end: begin.addingTimeInterval(3600), allDay: allDay)
    }

    /// The next whole hour on the day shown (nine o'clock on another day than today).
    private func defaultStart() -> Date {
        if PlanTime.isToday(selected) {
            let hour = min(PlanTime.calendar.component(.hour, from: Date()) + 1, 23)
            return PlanTime.at(hour * 60, on: selected)
        }
        return PlanTime.at(9 * 60, on: selected)
    }

    // MARK: Changing

    private struct Target: Encodable {
        let accountId: String
        let calendarId: String
    }
    private struct Create: Encodable {
        let target: Target
        let event: EventInput
    }
    private struct Update: Encodable {
        let ref: EventRef
        let event: EventInput
    }
    private struct Remove: Encodable {
        let ref: EventRef
        let series: Bool
        let timeZone: String
    }
    private struct Respond: Encodable {
        let ref: EventRef
        let answer: String
        let timeZone: String
    }
    private struct Saved: Decodable { let event: PlanEvent? }

    /// Applies `edit` to every month read so far, so the screen follows at once.
    private func change(_ edit: ([PlanEvent]) -> [PlanEvent]) {
        // Read whole and written whole: changing a month in place while reading it is not allowed.
        months = months.mapValues { month in
            var month = month
            month.events = edit(month.events)
            return month
        }
        index()
    }

    private func put(_ event: PlanEvent) {
        for (key, month) in months where event.to > month.from && event.from < month.to {
            months[key]?.events.removeAll { $0.id == event.id }
            months[key]?.events.append(event)
        }
        index()
    }

    /// Adds an event to a calendar; answers it as the provider made it, when it says.
    @discardableResult
    func create(accountId: String, calendarId: String, _ input: EventInput) async throws -> PlanEvent? {
        if Demo.enabled || API.blocksWrites { return nil }
        let saved: Saved = try await API.post("/api/plan/events", Create(target: Target(accountId: accountId, calendarId: calendarId), event: input))
        if let event = saved.event { put(event) }
        Task { await reload() }
        return saved.event
    }

    func update(_ event: PlanEvent, _ input: EventInput) async throws {
        if Demo.enabled || API.blocksWrites { return }
        let saved: Saved = try await API.post("/api/plan/events", Update(ref: event.ref, event: input), method: "PATCH")
        if let next = saved.event {
            change { $0.filter { $0.id != event.id } }
            put(next)
            if opened?.id == event.id { opened = next }
        }
        Task { await reload() }
    }

    /// Moves an event to another start, keeping its length: the screen first, the provider after.
    func move(_ event: PlanEvent, to start: Date) {
        guard start != event.from else { return }
        let before = months
        var moved = event
        moved.from = start
        moved.to = start.addingTimeInterval(event.to.timeIntervalSince(event.from))
        change { $0.filter { $0.id != event.id } }
        put(moved)
        guard !Demo.enabled, !API.blocksWrites else { return }
        let input = EventInput(
            title: event.title, start: PlanTime.wall(moved.from), end: PlanTime.wall(moved.to), allDay: false, timeZone: PlanTime.zone,
            location: event.location ?? "", description: event.description ?? "",
            attendees: event.guests.map { PlanPerson(email: $0.email, name: $0.name) }, repeat: nil
        )
        Task {
            do {
                let saved: Saved = try await API.post("/api/plan/events", Update(ref: event.ref, event: input), method: "PATCH")
                if let next = saved.event {
                    change { $0.filter { $0.id != event.id && $0.id != next.id } }
                    put(next)
                }
            } catch {
                months = before
                index()
                notify(Toast(message: errorText(error), isError: true))
            }
        }
    }

    func delete(_ event: PlanEvent, series: Bool = false) {
        let before = months
        // A whole series goes on the next read; one event goes now.
        change { $0.filter { $0.id != event.id } }
        if opened?.id == event.id { opened = nil }
        guard !Demo.enabled else { return }
        Task {
            do {
                try await API.run("/api/plan/events/delete", Remove(ref: event.ref, series: series, timeZone: PlanTime.zone))
                notify(Toast(message: t("Event deleted", "Afspraak verwijderd")))
                if series { await reload() }
            } catch {
                months = before
                index()
                notify(Toast(message: errorText(error), isError: true))
            }
        }
    }

    func respond(_ event: PlanEvent, _ answer: String) {
        let before = months
        change { $0.map { item in
            guard item.id == event.id else { return item }
            var next = item
            next.myResponse = answer
            return next
        } }
        if opened?.id == event.id { opened?.myResponse = answer }
        guard !Demo.enabled else { return }
        Task {
            do {
                let saved: Saved = try await API.post("/api/plan/events/respond", Respond(ref: event.ref, answer: answer, timeZone: PlanTime.zone))
                if let next = saved.event {
                    put(next)
                    if opened?.id == next.id { opened = next }
                }
            } catch {
                months = before
                index()
                if opened?.id == event.id { opened = event }
                notify(Toast(message: errorText(error), isError: true))
            }
        }
    }

    // MARK: Connecting

    private struct ConnectStart: Encodable { let returnTo = "ios" }
    private struct ConnectURL: Decodable { let url: String }
    private struct ConnectFinish: Encodable {
        let state: String
        let code: String
    }
    private struct Icloud: Encodable {
        let email: String
        let password: String
    }

    /// Connects a mailbox with its calendars, or asks one that is connected for
    /// mail alone again, calendars included. Answers whether it was done.
    func connect(_ provider: MailProvider) async throws -> Bool {
        let start: ConnectURL = try await API.post("/api/plan/connect/\(provider.rawValue)", ConnectStart())
        guard let url = URL(string: start.url) else { throw APIError(message: connectErrorText("failed"), status: 0) }
        let flow = WebFlow()
        self.flow = flow
        defer { self.flow = nil }
        guard let answer = try await flow.run(url) else { return false }
        if let code = answer["error"] { throw APIError(message: connectErrorText(code), status: 0, code: code) }
        guard let state = answer["state"], let code = answer["code"] else { throw APIError(message: connectErrorText("failed"), status: 0) }
        do {
            try await API.run("/api/mail/connect/\(provider.rawValue)/finish", ConnectFinish(state: state, code: code))
        } catch let failure as APIError {
            throw APIError(message: connectErrorText(failure.code ?? "failed"), status: failure.status, code: failure.code)
        }
        await loadAccounts()
        await reload()
        await connected()
        return true
    }

    /// Apple has no sign-in page to go to: the address and an app-specific password are tried there.
    func connectIcloud(email: String, password: String) async throws {
        try await API.run("/api/plan/icloud", Icloud(email: email, password: password))
        await loadAccounts()
        await reload()
    }

    private struct CalendarFields: Encodable {
        let name: String
        let color: String
    }

    /// The person's own calendars, kept by Even (`useOwnCalendars` on the web).
    var ownCalendars: [PlanCalendar] { calendars.filter { $0.accountId == Self.ownAccountId } }

    /// Makes an own calendar, or with `calendar` changes its name and colour. Says whether it worked.
    func saveCalendar(_ calendar: PlanCalendar?, name: String, color: String) async -> Bool {
        if Demo.enabled || API.blocksWrites { return true }
        do {
            if let calendar {
                try await API.run("/api/plan/calendars/\(calendar.id.queryEncoded)", CalendarFields(name: name, color: color), method: "PATCH")
            } else {
                try await API.run("/api/plan/calendars", CalendarFields(name: name, color: color))
                notify(Toast(message: t("\(name) created.", "\(name) aangemaakt.")))
            }
            await loadAccounts()
            return true
        } catch {
            notify(Toast(message: errorText(error), isError: true))
            return false
        }
    }

    /// Shows a mailbox's calendars here; one whose grant lacks the calendar asks for it next.
    func link(_ mailbox: PlanMailbox) async {
        struct Linked: Decodable { let hasAccess: Bool }
        do {
            let answer: Linked = try await API.post("/api/plan/mailboxes/\(mailbox.id.queryEncoded)", method: "PUT")
            await loadAccounts()
            if !answer.hasAccess, let provider = MailProvider(rawValue: mailbox.provider) {
                if try await connect(provider) { notify(Toast(message: t("Calendar connected.", "Agenda gekoppeld."))) }
            } else {
                await reload()
            }
        } catch {
            notify(Toast(message: errorText(error), isError: true))
        }
    }

    /// Takes a mailbox's calendars out again; the mailbox stays in mail.
    func unlink(_ account: PlanAccount) async {
        do {
            try await API.run("/api/plan/mailboxes/\(account.id.queryEncoded)", method: "DELETE")
            accounts.removeAll { $0.id == account.id }
            change { $0.filter { $0.accountId != account.id } }
            await loadAccounts()
            notify(Toast(message: t("Calendar removed from Even.", "Agenda uit Even gehaald.")))
        } catch {
            notify(Toast(message: errorText(error), isError: true))
        }
    }

    func deleteCalendar(_ calendar: PlanCalendar) async {
        do {
            try await API.run("/api/plan/calendars/\(calendar.id.queryEncoded)", method: "DELETE")
            await loadAccounts()
            change { $0.filter { !($0.accountId == calendar.accountId && $0.calendarId == calendar.id) } }
            notify(Toast(message: t("Calendar deleted.", "Agenda verwijderd.")))
        } catch {
            notify(Toast(message: errorText(error), isError: true))
        }
    }

    func disconnectIcloud(_ account: PlanAccount) async {
        do {
            try await API.run("/api/plan/icloud/\(account.id.queryEncoded)", method: "DELETE")
            accounts.removeAll { $0.id == account.id }
            change { $0.filter { $0.accountId != account.id } }
            notify(Toast(message: t("Calendar disconnected.", "Agenda ontkoppeld.")))
        } catch {
            notify(Toast(message: errorText(error), isError: true))
        }
    }
}
