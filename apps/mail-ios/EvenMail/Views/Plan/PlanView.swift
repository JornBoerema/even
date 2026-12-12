import SwiftUI

/// Even plannen (`apps/plan-web/src/app.tsx`): the calendars of the connected
/// mailboxes. A day on a phone, a week on a tablet; the month folds out of the title.
struct PlanRoot: View {
    @Environment(PlanStore.self) private var store
    @Environment(\.scenePhase) private var scenePhase
    @State private var monthOpen = Demo.show == "plan-month"

    var body: some View {
        @Bindable var store = store
        VStack(spacing: 0) {
            if !store.loaded {
                Spacer()
                ProgressView()
                Spacer()
            } else if let error = store.error, store.accounts.isEmpty {
                EmptyState(icon: "cloud-alert", title: t("Could not reach Even", "Even is niet bereikbaar"), text: error) {
                    OutlineButton(title: t("Try again", "Opnieuw proberen"), icon: "refresh") { Task { await store.start() } }
                        .frame(maxWidth: 220)
                }
            } else if !store.hasCalendars {
                PlanEmpty()
            } else {
                PlanHeader(monthOpen: $monthOpen)
                Rectangle().fill(Theme.border).frame(height: 1)
                PlanPager().id(store.mode)
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(Theme.background.ignoresSafeArea())
        .sheet(item: $store.opened) { event in
            EventSheet(event: event)
                .environment(store)
                .presentationDetents([.medium, .large])
                .presentationDragIndicator(.visible)
        }
        .sheet(item: $store.form) { draft in
            EventForm(draft: draft).environment(store)
        }
        .sheet(isPresented: $store.managing) {
            CalendarsSheet().environment(store)
        }
        .task {
            // Changes made in Outlook or Google show up without asking.
            while !Task.isCancelled {
                try? await Task.sleep(for: .seconds(120))
                await store.refresh()
            }
        }
        .onChange(of: scenePhase) { _, phase in
            if phase == .active { Task { await store.refresh() } }
        }
        .task {
            try? await Task.sleep(for: .seconds(1))
            showForScreenshot()
        }
    }

    /// For `scripts/shot.sh`, which can't tap.
    private func showForScreenshot() {
        guard Demo.enabled else { return }
        switch Demo.show {
        case "plan-event": store.opened = store.events(on: store.selected).first { !$0.guests.isEmpty } ?? store.events(on: store.selected).first
        case "plan-new": store.newEvent()
        case "plan-calendars": store.managing = true
        case "plan-week": store.mode = .week
        case "plan-three": store.mode = .three
        default: break
        }
    }
}

/// The month and year, the way back to today, and what can be started from here.
private struct PlanHeader: View {
    @Binding var monthOpen: Bool
    @Environment(PlanStore.self) private var store

    private var onToday: Bool { PlanTime.isToday(store.selected) }

    var body: some View {
        VStack(spacing: 0) {
            HStack(spacing: 4) {
                Button {
                    withAnimation(.snappy(duration: 0.3)) { monthOpen.toggle() }
                } label: {
                    HStack(spacing: 6) {
                        Text(PlanTime.monthTitle(store.selected).capitalizedFirst)
                            .font(.inter(22, .semibold, relativeTo: .title2))
                            .tracking(-0.5)
                            .foregroundStyle(Theme.foreground)
                            .contentTransition(.numericText())
                            .animation(.snappy(duration: 0.25), value: PlanTime.monthKey(store.selected))
                        Icon("arrow-down-01", size: 16)
                            .foregroundStyle(Theme.mutedForeground)
                            .rotationEffect(.degrees(monthOpen ? 180 : 0))
                    }
                    .frame(minHeight: 44)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel(PlanTime.monthTitle(store.selected))
                .accessibilityHint(monthOpen ? t("Hides the month", "Verbergt de maand") : t("Shows the month", "Toont de maand"))

                Spacer(minLength: 8)

                if !onToday {
                    Button {
                        withAnimation(.snappy(duration: 0.3)) { store.select(Date()) }
                    } label: {
                        Text(t("Today", "Vandaag"))
                            .font(.inter(14, .medium, relativeTo: .subheadline))
                            .foregroundStyle(Theme.foreground)
                            .padding(.horizontal, 12)
                            .frame(height: 34)
                            .background(Theme.muted, in: Capsule())
                    }
                    .buttonStyle(PressStyle())
                    .transition(.opacity.combined(with: .scale(scale: 0.9)))
                }

                Menu {
                    Picker(t("View", "Weergave"), selection: Binding(get: { store.mode }, set: { store.mode = $0 })) {
                        ForEach(PlanMode.allCases) { mode in Text(mode.title).tag(mode) }
                    }
                    Button { store.managing = true } label: { Label(t("Calendars", "Agenda's"), systemImage: "checklist") }
                } label: {
                    Icon("calendar-03", size: 22)
                        .foregroundStyle(Theme.foreground)
                        .frame(width: 42, height: 44)
                        .contentShape(Rectangle())
                }
                .accessibilityLabel(t("View and calendars", "Weergave en agenda's"))

                Button { store.newEvent() } label: {
                    Icon("add-01", size: 20)
                        .foregroundStyle(Theme.primaryForeground)
                        .frame(width: 36, height: 36)
                        .background(Theme.primary, in: Circle())
                }
                .buttonStyle(PressStyle())
                .accessibilityLabel(t("New event", "Nieuwe afspraak"))
            }
            .padding(.leading, 16)
            .padding(.trailing, 12)
            .animation(.snappy(duration: 0.25), value: onToday)

            if monthOpen {
                MonthPager()
                    .transition(.opacity.combined(with: .move(edge: .top)))
            } else if store.mode == .day {
                WeekStrip()
                    .transition(.opacity)
            }
        }
        .padding(.bottom, 6)
        .clipped()
    }
}

/// Weekday letters, the same for every week.
private struct WeekdayRow: View {
    var body: some View {
        let monday = PlanTime.startOfWeek(Date())
        HStack(spacing: 0) {
            ForEach(0..<7, id: \.self) { index in
                Text(PlanTime.weekday(PlanTime.add(index, to: monday)).lowercased())
                    .font(.inter(11.5, .medium, relativeTo: .caption2))
                    .foregroundStyle(Theme.mutedForeground)
                    .frame(maxWidth: .infinity)
            }
        }
        .padding(.horizontal, 8)
        .accessibilityHidden(true)
    }
}

/// One day in the strip or the month: its number, marked when picked or today,
/// and up to three dots for what is planned.
private struct DayCell: View {
    let day: Date
    var dimmed = false

    @Environment(PlanStore.self) private var store

    var body: some View {
        let selected = PlanTime.sameDay(day, store.selected)
        let today = PlanTime.isToday(day)
        let events = store.events(on: day)
        Button {
            withAnimation(.snappy(duration: 0.3)) { store.select(day) }
        } label: {
            VStack(spacing: 3) {
                Text("\(PlanTime.calendar.component(.day, from: day))")
                    .font(.inter(16, selected || today ? .semibold : .regular))
                    .monospacedDigit()
                    .foregroundStyle(selected ? Theme.primaryForeground : today ? Theme.accentText : Theme.foreground)
                    .frame(width: 36, height: 36)
                    .background {
                        if selected { Circle().fill(Theme.primary) }
                    }
                HStack(spacing: 3) {
                    ForEach(Array(dots(events).enumerated()), id: \.offset) { _, color in
                        Circle().fill(color).frame(width: 4, height: 4)
                    }
                }
                .frame(height: 4)
            }
            .frame(maxWidth: .infinity, minHeight: 48)
            .opacity(dimmed ? 0.35 : 1)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel("\(PlanTime.longDay(day)), \(events.count) \(t("events", "afspraken"))")
        .accessibilityAddTraits(selected ? .isSelected : [])
    }

    /// One dot per calendar that has something that day.
    private func dots(_ events: [PlanEvent]) -> [Color] {
        var seen: Set<String> = []
        return events.filter { seen.insert($0.calendarKey).inserted }.prefix(3).map { store.color($0) }
    }
}

/// The week of the day shown; swiping goes a week on or back.
private struct WeekStrip: View {
    @Environment(PlanStore.self) private var store

    var body: some View {
        let week = Binding<Int?>(
            get: { PlanPages.week(of: store.selected) },
            set: { next in
                guard let next, next != PlanPages.week(of: store.selected) else { return }
                // The same weekday in the week swiped to.
                let weekday = PlanTime.days(from: PlanTime.startOfWeek(store.selected), to: store.selected)
                store.select(PlanTime.add(next * 7 + weekday, to: PlanPages.origin))
            }
        )
        VStack(spacing: 2) {
            WeekdayRow()
            ScrollView(.horizontal) {
                LazyHStack(spacing: 0) {
                    ForEach(PlanPages.weeks, id: \.self) { index in
                        HStack(spacing: 0) {
                            ForEach(0..<7, id: \.self) { offset in
                                DayCell(day: PlanTime.add(index * 7 + offset, to: PlanPages.origin))
                            }
                        }
                        .padding(.horizontal, 8)
                        .containerRelativeFrame(.horizontal)
                        .id(index)
                    }
                }
                .scrollTargetLayout()
            }
            .scrollTargetBehavior(.paging)
            .scrollPosition(id: week)
            .scrollIndicators(.hidden)
            .frame(height: 50)
        }
    }
}

/// The month of the day shown, six weeks of it; swiping goes a month on or back.
private struct MonthPager: View {
    @Environment(PlanStore.self) private var store

    var body: some View {
        let month = Binding<Int?>(
            get: { PlanPages.month(of: store.selected) },
            set: { next in
                guard let next, next != PlanPages.month(of: store.selected) else { return }
                let first = PlanTime.addMonths(next, to: PlanPages.originMonth)
                // Today when it is in that month, else the same day of it.
                if PlanTime.monthKey(first) == PlanTime.monthKey(Date()) { return store.select(Date()) }
                let day = PlanTime.calendar.component(.day, from: store.selected)
                let length = PlanTime.calendar.range(of: .day, in: .month, for: first)?.count ?? 28
                store.select(PlanTime.add(min(day, length) - 1, to: first))
            }
        )
        VStack(spacing: 2) {
            WeekdayRow()
            ScrollView(.horizontal) {
                LazyHStack(spacing: 0) {
                    ForEach(PlanPages.months, id: \.self) { index in
                        MonthGrid(first: PlanTime.addMonths(index, to: PlanPages.originMonth))
                            .padding(.horizontal, 8)
                            .containerRelativeFrame(.horizontal)
                            .id(index)
                    }
                }
                .scrollTargetLayout()
            }
            .scrollTargetBehavior(.paging)
            .scrollPosition(id: month)
            .scrollIndicators(.hidden)
            .frame(height: 6 * 48)
        }
    }
}

private struct MonthGrid: View {
    let first: Date

    var body: some View {
        let start = PlanTime.startOfWeek(first)
        VStack(spacing: 0) {
            ForEach(0..<6, id: \.self) { row in
                HStack(spacing: 0) {
                    ForEach(0..<7, id: \.self) { column in
                        let day = PlanTime.add(row * 7 + column, to: start)
                        DayCell(day: day, dimmed: PlanTime.monthKey(day) != PlanTime.monthKey(first))
                    }
                }
            }
        }
    }
}

/// The pages the strips and the grid swipe through, counted from the week the
/// app was opened in.
enum PlanPages {
    static let origin = PlanTime.startOfWeek(Date())
    static let originMonth = PlanTime.startOfMonth(Date())
    static let weeks = Array(-104...104)
    static let months = Array(-24...24)

    static func day(of date: Date) -> Int { PlanTime.days(from: origin, to: date) }
    static func week(of date: Date) -> Int { Int((Double(day(of: date)) / 7).rounded(.down)) }
    static func month(of date: Date) -> Int {
        PlanTime.calendar.dateComponents([.month], from: originMonth, to: PlanTime.startOfMonth(date)).month ?? 0
    }

    /// The first day of the page a day is on, as days from the origin.
    static func page(of date: Date, size: Int) -> Int {
        Int((Double(day(of: date)) / Double(size)).rounded(.down)) * size
    }

    static func pages(size: Int) -> [Int] {
        let reach = 728 / size
        return (-reach...reach).map { $0 * size }
    }
}

/// How far down the hours are scrolled, shared by the pages so the next one
/// opens at the same time of day.
@Observable
@MainActor
private final class PlanScroll {
    var offset: CGFloat

    init() {
        let minutes = PlanTime.minutes(Date())
        // An hour before now, and never later than the working day starts.
        offset = CGFloat(max(0, min(minutes - 75, 8 * 60))) / 60 * PlanMetrics.hour
    }
}

enum PlanMetrics {
    static let hour: CGFloat = 54
    static let gutter: CGFloat = 46
}

/// The days themselves, side by side; swiping goes to the next ones.
private struct PlanPager: View {
    @Environment(PlanStore.self) private var store
    @State private var scroll = PlanScroll()

    var body: some View {
        let size = store.mode.days
        let page = Binding<Int?>(
            get: { PlanPages.page(of: store.selected, size: size) },
            set: { next in
                guard let next, next != PlanPages.page(of: store.selected, size: size) else { return }
                let start = PlanTime.add(next, to: PlanPages.origin)
                let today = PlanTime.startOfDay(Date())
                // A page with today on it keeps today picked.
                let holdsToday = size > 1 && today >= start && today < PlanTime.add(size, to: start)
                store.select(holdsToday ? today : start)
            }
        )
        ScrollView(.horizontal) {
            LazyHStack(spacing: 0) {
                ForEach(PlanPages.pages(size: size), id: \.self) { index in
                    DaysPage(start: PlanTime.add(index, to: PlanPages.origin), count: size, scroll: scroll)
                        .containerRelativeFrame(.horizontal)
                        .id(index)
                }
            }
            .scrollTargetLayout()
        }
        .scrollTargetBehavior(.paging)
        .scrollPosition(id: page)
        .scrollIndicators(.hidden)
    }
}

/// One page: its days' names, what lasts all day, and the hours below.
private struct DaysPage: View {
    let start: Date
    let count: Int
    let scroll: PlanScroll

    @Environment(PlanStore.self) private var store
    @State private var position = ScrollPosition(idType: Int.self)
    @State private var placed = false

    init(start: Date, count: Int, scroll: PlanScroll) {
        self.start = start
        self.count = count
        self.scroll = scroll
    }

    private var days: [Date] { (0..<count).map { PlanTime.add($0, to: start) } }

    var body: some View {
        let days = days
        VStack(spacing: 0) {
            if count > 1 { names(days) }
            AllDayRow(days: days)
            ScrollView(.vertical) {
                HStack(alignment: .top, spacing: 0) {
                    HourGutter()
                    ForEach(days, id: \.self) { day in
                        DayColumn(day: day)
                            .overlay(alignment: .leading) {
                                if count > 1 { Rectangle().fill(Theme.border).frame(width: 1) }
                            }
                    }
                }
                .frame(height: 24 * PlanMetrics.hour)
                .padding(.vertical, 10)
            }
            .scrollPosition($position)
            // A position given before the hours are laid out is dropped, and
            // the same one asked again changes nothing: so ask once, after.
            .task {
                guard !placed else { return }
                await Task.yield()
                position.scrollTo(y: scroll.offset)
                placed = true
            }
            .onScrollPhaseChange { _, phase, context in
                // Come to rest: the pages next to this one follow.
                if phase == .idle, placed { scroll.offset = context.geometry.contentOffset.y }
            }
            .onChange(of: scroll.offset) { _, offset in
                if !days.contains(store.selected) { position.scrollTo(y: offset) }
            }
        }
    }

    private func names(_ days: [Date]) -> some View {
        HStack(spacing: 0) {
            Color.clear.frame(width: PlanMetrics.gutter, height: 1)
            ForEach(days, id: \.self) { day in
                let today = PlanTime.isToday(day)
                Button {
                    store.select(day)
                    withAnimation(.snappy(duration: 0.3)) { store.mode = .day }
                } label: {
                    VStack(spacing: 2) {
                        Text(PlanTime.weekday(day).lowercased())
                            .font(.inter(11.5, .medium, relativeTo: .caption2))
                            .foregroundStyle(today ? Theme.accentText : Theme.mutedForeground)
                        Text("\(PlanTime.calendar.component(.day, from: day))")
                            .font(.inter(17, today ? .semibold : .medium))
                            .monospacedDigit()
                            .foregroundStyle(today ? Theme.primaryForeground : Theme.foreground)
                            .frame(width: 32, height: 32)
                            .background { if today { Circle().fill(Theme.primary) } }
                    }
                    .frame(maxWidth: .infinity)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel(PlanTime.longDay(day))
            }
        }
        .padding(.top, 6)
        .padding(.bottom, 4)
    }
}

/// "09:00" at every hour, beside the lines.
private struct HourGutter: View {
    var body: some View {
        VStack(spacing: 0) {
            ForEach(0..<24, id: \.self) { hour in
                Text(hour == 0 ? "" : String(format: "%02d:00", hour))
                    .font(.inter(11, relativeTo: .caption2))
                    .monospacedDigit()
                    .foregroundStyle(Theme.mutedForeground)
                    .frame(width: PlanMetrics.gutter - 8, height: PlanMetrics.hour, alignment: .topTrailing)
                    .offset(y: -7)
            }
        }
        .frame(width: PlanMetrics.gutter, alignment: .leading)
        .accessibilityHidden(true)
    }
}

/// What lasts all day, above the hours. Takes no room when there is nothing.
private struct AllDayRow: View {
    let days: [Date]

    @Environment(PlanStore.self) private var store
    @Environment(\.horizontalSizeClass) private var sizeClass

    var body: some View {
        let lists = days.map { store.allDay(on: $0) }
        let narrow = days.count > 4 && sizeClass == .compact
        if lists.contains(where: { !$0.isEmpty }) {
            HStack(alignment: .top, spacing: 0) {
                Text(t("all day", "hele dag"))
                    .font(.inter(10, relativeTo: .caption2))
                    .foregroundStyle(Theme.mutedForeground)
                    .multilineTextAlignment(.trailing)
                    .frame(width: PlanMetrics.gutter - 8, alignment: .trailing)
                    .padding(.trailing, 8)
                    .padding(.top, 5)
                ForEach(Array(days.enumerated()), id: \.offset) { index, _ in
                    VStack(spacing: 2) {
                        ForEach(lists[index].prefix(3)) { event in AllDayChip(event: event, narrow: narrow) }
                        if lists[index].count > 3 {
                            Text(t("\(lists[index].count - 3) more", "nog \(lists[index].count - 3)"))
                                .font(.inter(11, relativeTo: .caption2))
                                .foregroundStyle(Theme.mutedForeground)
                                .frame(maxWidth: .infinity, alignment: .leading)
                                .padding(.leading, 6)
                        }
                    }
                    .padding(.horizontal, 2)
                    .frame(maxWidth: .infinity)
                }
            }
            .padding(.vertical, 4)
            .padding(.trailing, 4)
            .overlay(alignment: .bottom) { Rectangle().fill(Theme.border).frame(height: 1) }
        }
    }
}

private struct AllDayChip: View {
    let event: PlanEvent
    let narrow: Bool

    @Environment(PlanStore.self) private var store

    var body: some View {
        let color = store.color(event)
        Button { store.opened = event } label: {
            Text(event.title.isEmpty ? t("(No title)", "(Geen titel)") : event.title)
                .font(.inter(narrow ? 10.5 : 12.5, .medium, relativeTo: .caption))
                .strikethrough(event.declined)
                .foregroundStyle(Theme.foreground)
                .lineLimit(1)
                .fixedSize(horizontal: narrow, vertical: false)
                .padding(.leading, narrow ? 6 : 7)
                .padding(.trailing, narrow ? 1 : 7)
                .frame(minWidth: 0, maxWidth: .infinity, minHeight: 24, alignment: .leading)
                .background(color.opacity(0.2), in: RoundedRectangle(cornerRadius: 6, style: .continuous))
                .clipShape(RoundedRectangle(cornerRadius: 6, style: .continuous))
                .overlay(alignment: .leading) {
                    UnevenRoundedRectangle(topLeadingRadius: 6, bottomLeadingRadius: 6).fill(color).frame(width: 3)
                }
                .opacity(event.declined ? 0.55 : 1)
        }
        .buttonStyle(PressStyle())
    }
}

/// One day's hours: the lines, the events where they fall, and the time it is now.
private struct DayColumn: View {
    let day: Date

    @Environment(PlanStore.self) private var store

    var body: some View {
        let slots = store.slots(on: day)
        GeometryReader { proxy in
            let width = proxy.size.width - 6
            ZStack(alignment: .topLeading) {
                VStack(spacing: 0) {
                    ForEach(0..<24, id: \.self) { _ in
                        Rectangle().fill(Theme.border).frame(height: 1)
                        Spacer(minLength: 0)
                    }
                }
                // Empty room starts a new event there, on the half hour.
                Color.clear
                    .contentShape(Rectangle())
                    .onTapGesture { point in
                        let minutes = Int(point.y / PlanMetrics.hour * 2) * 30
                        store.newEvent(at: PlanTime.at(min(max(minutes, 0), 23 * 60), on: day))
                    }
                    .accessibilityHidden(true)
                ForEach(slots) { slot in
                    let column = width / CGFloat(slot.columns)
                    EventBlock(slot: slot, narrow: column < 76)
                        .frame(width: max(column - 2, 8), height: max(CGFloat(slot.end - slot.start) / 60 * PlanMetrics.hour - 2, 14))
                        .offset(x: 2 + column * CGFloat(slot.column), y: CGFloat(slot.start) / 60 * PlanMetrics.hour + 1)
                }
                if PlanTime.isToday(day) { NowLine() }
            }
        }
        .frame(maxWidth: .infinity)
        .frame(height: 24 * PlanMetrics.hour)
    }
}

/// A line at the time it is, moving with the minutes.
private struct NowLine: View {
    var body: some View {
        TimelineView(.everyMinute) { context in
            HStack(spacing: 0) {
                Circle().fill(Theme.destructive).frame(width: 8, height: 8)
                Rectangle().fill(Theme.destructive).frame(height: 1.5)
            }
            .offset(x: -4, y: CGFloat(PlanTime.minutes(context.date)) / 60 * PlanMetrics.hour - 4)
            .allowsHitTesting(false)
            .accessibilityHidden(true)
        }
    }
}

/// An event in its day: tinted with its calendar's colour, a bar of it at the side.
private struct EventBlock: View {
    let slot: DaySlot
    /// A week on a phone leaves room for a few letters: smaller type, cut at
    /// the edge, since dots would take half of what fits.
    let narrow: Bool

    @Environment(PlanStore.self) private var store

    var body: some View {
        let event = slot.event
        let color = store.color(event)
        let tall = slot.end - slot.start >= 50
        let shape = RoundedRectangle(cornerRadius: 7, style: .continuous)
        Button { store.opened = event } label: {
            VStack(alignment: .leading, spacing: 1) {
                Text(event.title.isEmpty ? t("(No title)", "(Geen titel)") : event.title)
                    .font(.inter(narrow ? 10.5 : 12.5, .semibold, relativeTo: .caption))
                    .strikethrough(event.declined)
                    .foregroundStyle(Theme.foreground)
                    .lineLimit(tall && !narrow ? 2 : 1)
                    .fixedSize(horizontal: narrow, vertical: false)
                if tall && !narrow {
                    Text(detail(event))
                        .font(.inter(11.5, relativeTo: .caption2))
                        .foregroundStyle(Theme.foreground.opacity(0.65))
                        .lineLimit(1)
                }
            }
            .padding(.leading, narrow ? 6 : 9)
            .padding(.trailing, narrow ? 1 : 4)
            .padding(.vertical, tall ? 5 : 2)
            .frame(minWidth: 0, maxWidth: .infinity, minHeight: 0, maxHeight: .infinity, alignment: .topLeading)
            .background(color.opacity(event.unanswered ? 0.08 : 0.2), in: shape)
            .background(Theme.background, in: shape)
            .overlay(alignment: .leading) {
                UnevenRoundedRectangle(topLeadingRadius: 7, bottomLeadingRadius: 7).fill(color).frame(width: 3)
            }
            .overlay {
                if event.unanswered { shape.strokeBorder(color.opacity(0.7), style: StrokeStyle(lineWidth: 1, dash: [4, 3])) }
            }
            .clipShape(shape)
            .opacity(event.declined ? 0.5 : 1)
            .contentShape(shape)
        }
        .buttonStyle(PressStyle())
        .accessibilityLabel("\(event.title), \(PlanTime.clock(event.from)) – \(PlanTime.clock(event.to))")
    }

    private func detail(_ event: PlanEvent) -> String {
        let time = "\(PlanTime.clock(event.from)) – \(PlanTime.clock(event.to))"
        if let location = event.location, !location.isEmpty { return "\(time) · \(location)" }
        return time
    }
}

/// No calendars yet: nothing connected, or mailboxes that were connected for mail alone.
private struct PlanEmpty: View {
    @Environment(PlanStore.self) private var store
    @State private var busy: MailProvider?
    @State private var apple = false

    private var needsAccess: [PlanAccount] { store.accounts.filter { $0.state == "needs_access" || $0.state == "reauth" } }

    var body: some View {
        let waiting = needsAccess
        ScrollView {
            VStack(alignment: .leading, spacing: 0) {
                Icon("calendar-03", size: 26)
                    .foregroundStyle(Theme.accentText)
                    .frame(width: 52, height: 52)
                    .background(Theme.muted, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
                    .padding(.bottom, 22)
                Text(waiting.isEmpty ? t("Your calendars, in Even", "Je agenda's, in Even") : t("Let Even show your calendars", "Laat Even je agenda's zien"))
                    .font(.inter(26, .semibold, relativeTo: .title))
                    .tracking(-0.5)
                    .foregroundStyle(Theme.foreground)
                Text(waiting.isEmpty
                    ? t("Connect a Google or Outlook mailbox or your iCloud account and its calendars show here. What you change here changes there too.", "Koppel een Google- of Outlook-mailbox of je iCloud-account en de agenda's verschijnen hier. Wat je hier verandert, verandert daar ook.")
                    : t("Your mailboxes are connected for mail alone. Give permission once per mailbox and its calendars show here.", "Je mailboxen zijn alleen voor mail gekoppeld. Geef per mailbox één keer toestemming en de agenda's verschijnen hier."))
                    .font(.inter(16))
                    .foregroundStyle(Theme.mutedForeground)
                    .fixedSize(horizontal: false, vertical: true)
                    .padding(.top, 8)
                    .padding(.bottom, 26)
                VStack(spacing: 10) {
                    if waiting.isEmpty {
                        OutlineButton(title: t("Connect Outlook", "Outlook koppelen"), icon: "mail-01", busy: busy == .outlook) { connect(.outlook) }
                        OutlineButton(title: t("Connect Google", "Google koppelen"), icon: "mail-01", busy: busy == .gmail) { connect(.gmail) }
                    } else {
                        ForEach(waiting) { account in
                            let provider: MailProvider = account.provider == "gmail" ? .gmail : .outlook
                            OutlineButton(title: account.email, icon: "calendar-add-01", busy: busy == provider) { connect(provider) }
                        }
                    }
                    OutlineButton(title: t("Connect Apple", "Apple koppelen"), icon: "apple") { apple = true }
                }
            }
            .padding(.horizontal, 24)
            .padding(.vertical, 40)
            .frame(maxWidth: 460, alignment: .leading)
            .frame(maxWidth: .infinity)
        }
        .scrollBounceBehavior(.basedOnSize)
        .sheet(isPresented: $apple) { AppleConnectSheet().environment(store) }
    }

    private func connect(_ provider: MailProvider) {
        guard busy == nil else { return }
        busy = provider
        Task {
            defer { busy = nil }
            do {
                if try await store.connect(provider) { store.notify(Toast(message: t("Calendar connected.", "Agenda gekoppeld."))) }
            } catch {
                store.notify(Toast(message: errorText(error), isError: true))
            }
        }
    }
}

extension String {
    /// "december 2026" as a title: "December 2026".
    var capitalizedFirst: String { prefix(1).uppercased() + dropFirst() }
}
