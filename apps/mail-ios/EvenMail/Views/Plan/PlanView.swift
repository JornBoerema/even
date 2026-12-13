import SwiftUI

/// Even plannen (`apps/plan-web/src/app.tsx`), laid out the way a phone's
/// calendar is: the months one under the other, a day opened from them, and the
/// way back in the corner. Three days or a week side by side are a choice away.
struct PlanRoot: View {
    @Environment(PlanStore.self) private var store
    @Environment(\.scenePhase) private var scenePhase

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
                PlanHeader()
                Rectangle().fill(Theme.border).frame(height: 1)
                if store.mode == .month {
                    if store.monthList { MonthList().transition(.opacity) } else { MonthScroll().transition(.opacity) }
                } else {
                    PlanPager().id(store.mode).transition(.opacity)
                }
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
        .sheet(isPresented: $store.searching) {
            PlanSearchSheet().environment(store)
        }
        .sheet(isPresented: $store.inbox) {
            InvitationsSheet()
                .environment(store)
                .presentationDetents([.medium, .large])
                .presentationDragIndicator(.visible)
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
        case "plan": store.mode = .day
        case "plan-event":
            store.mode = .day
            store.opened = store.events(on: store.selected).first { !$0.guests.isEmpty } ?? store.events(on: store.selected).first
        case "plan-new": store.newEvent()
        case "plan-calendars", "plan-own": store.managing = true
        case "plan-week": store.mode = .week
        case "plan-three": store.mode = .three
        case "plan-month":
            store.monthList = false
            store.mode = .month
        case "plan-month-list":
            store.monthList = true
            store.mode = .month
        case "plan-search": store.searching = true
        case "plan-inbox": store.inbox = true
        default: break
        }
    }
}

/// Where you are and the way back up, the way to today, and what can be started from here.
private struct PlanHeader: View {
    @Environment(PlanStore.self) private var store

    private var onToday: Bool { PlanTime.isToday(store.selected) }

    /// "December", with the year when it isn't this one.
    private var monthName: String {
        let sameYear = PlanTime.calendar.component(.year, from: store.selected) == PlanTime.calendar.component(.year, from: Date())
        return (sameYear ? PlanTime.monthName(store.selected) : PlanTime.monthTitle(store.selected)).capitalizedFirst
    }

    var body: some View {
        let invitations = store.invitations.count
        VStack(spacing: 0) {
            HStack(spacing: 2) {
                if store.mode == .month {
                    Text(PlanTime.monthTitle(store.selected).capitalizedFirst)
                        .font(.inter(22, .semibold, relativeTo: .title2))
                        .tracking(-0.5)
                        .foregroundStyle(Theme.foreground)
                        .lineLimit(1)
                        .minimumScaleFactor(0.75)
                        .contentTransition(.numericText())
                        .animation(.snappy(duration: 0.25), value: PlanTime.monthKey(store.selected))
                        .frame(minHeight: 44)
                        .accessibilityAddTraits(.isHeader)
                } else {
                    // The way back up, as in the phone's own calendar: the month this day is in.
                    Button {
                        withAnimation(.snappy(duration: 0.3)) { store.mode = .month }
                    } label: {
                        HStack(spacing: 2) {
                            Icon("arrow-left-01", size: 22)
                            Text(monthName)
                                .font(.inter(18, .medium, relativeTo: .title3))
                                .lineLimit(1)
                                .contentTransition(.numericText())
                                .animation(.snappy(duration: 0.25), value: PlanTime.monthKey(store.selected))
                        }
                        .foregroundStyle(Theme.accentText)
                        .frame(minHeight: 44)
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(PressStyle())
                    .padding(.leading, -6)
                    .accessibilityLabel(t("Month: \(monthName)", "Maand: \(monthName)"))
                }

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
                    .padding(.trailing, 4)
                    .transition(.opacity.combined(with: .scale(scale: 0.9)))
                }

                Button { store.searching = true } label: {
                    Icon("search-01", size: 21)
                        .foregroundStyle(Theme.foreground)
                        .frame(width: 40, height: 44)
                        .contentShape(Rectangle())
                }
                .buttonStyle(PressStyle())
                .accessibilityLabel(t("Search events", "Afspraken zoeken"))

                Menu {
                    Picker(t("View", "Weergave"), selection: Binding(get: { store.mode }, set: { mode in withAnimation(.snappy(duration: 0.3)) { store.mode = mode } })) {
                        ForEach(PlanMode.allCases) { mode in Text(mode.title).tag(mode) }
                    }
                    if store.mode == .month {
                        Toggle(isOn: Binding(get: { store.monthList }, set: { on in withAnimation(.snappy(duration: 0.3)) { store.monthList = on } })) {
                            Label(t("List under the month", "Lijst onder de maand"), systemImage: "list.bullet.below.rectangle")
                        }
                    }
                    Divider()
                    Button { store.inbox = true } label: {
                        Label(invitations > 0 ? t("Invitations (\(invitations))", "Uitnodigingen (\(invitations))") : t("Invitations", "Uitnodigingen"), systemImage: "tray")
                    }
                    Button { store.managing = true } label: { Label(t("Calendars", "Agenda's"), systemImage: "checklist") }
                } label: {
                    Icon("calendar-03", size: 22)
                        .foregroundStyle(Theme.foreground)
                        .frame(width: 40, height: 44)
                        .overlay(alignment: .topTrailing) {
                            // Something waits for an answer.
                            if invitations > 0 { Circle().fill(Theme.destructive).frame(width: 8, height: 8).offset(x: -6, y: 9) }
                        }
                        .contentShape(Rectangle())
                }
                .accessibilityLabel(t("View, invitations and calendars", "Weergave, uitnodigingen en agenda's"))

                Button { store.newEvent() } label: {
                    Icon("add-01", size: 20)
                        .foregroundStyle(Theme.primaryForeground)
                        .frame(width: 36, height: 36)
                        .background(Theme.primary, in: Circle())
                }
                .buttonStyle(PressStyle())
                .padding(.leading, 4)
                .accessibilityLabel(t("New event", "Nieuwe afspraak"))
            }
            .padding(.leading, 16)
            .padding(.trailing, 12)
            .animation(.snappy(duration: 0.25), value: onToday)

            if store.mode == .day {
                WeekStrip()
                Text(PlanTime.fullDay(store.selected).capitalizedFirst)
                    .font(.inter(13, .medium, relativeTo: .footnote))
                    .foregroundStyle(Theme.mutedForeground)
                    .contentTransition(.numericText())
                    .animation(.snappy(duration: 0.25), value: store.selected)
                    .padding(.top, 4)
                    .padding(.bottom, 2)
                    .accessibilityHidden(true)
            } else if store.mode == .month, !store.monthList {
                WeekdayRow().padding(.top, 2)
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

/// The months one under the other, each day with what is planned on it. A day opens it.
/// Every month's height follows from its weeks, so where each one starts is known
/// without laying them all out: only the months near the screen are drawn.
private struct MonthScroll: View {
    @Environment(PlanStore.self) private var store
    @State private var position = ScrollPosition(idType: Int.self)
    /// The month at the top of the screen, as an index into `PlanPages.months`.
    @State private var top: Int?

    /// Where each month starts, and after the last where they all end.
    private static let offsets: [CGFloat] = {
        var offsets: [CGFloat] = [0]
        for index in PlanPages.months {
            offsets.append(offsets[offsets.count - 1] + MonthSection.height(PlanTime.addMonths(index, to: PlanPages.originMonth)))
        }
        return offsets
    }()

    private static func slot(of date: Date) -> Int {
        min(max(PlanPages.month(of: date) - PlanPages.months[0], 0), PlanPages.months.count - 1)
    }

    /// The month that holds the line a little under the top of the screen.
    private static func slot(at y: CGFloat) -> Int {
        let line = y + 140
        return max((offsets.firstIndex { $0 > line } ?? offsets.count - 1) - 1, 0)
    }

    var body: some View {
        let shown = Self.slot(of: store.selected)
        ScrollView(.vertical) {
            VStack(spacing: 0) {
                ForEach(Array(PlanPages.months.enumerated()), id: \.element) { slot, index in
                    let first = PlanTime.addMonths(index, to: PlanPages.originMonth)
                    if abs(slot - (top ?? shown)) <= 2 {
                        MonthSection(first: first)
                    } else {
                        Color.clear.frame(height: MonthSection.height(first))
                    }
                }
            }
        }
        .scrollPosition($position)
        .scrollIndicators(.hidden)
        // A position given before the months are laid out is dropped: ask once, after.
        .task {
            guard top == nil else { return }
            top = shown
            await Task.yield()
            position.scrollTo(y: Self.offsets[shown])
        }
        .onScrollGeometryChange(for: Int.self) { geometry in
            Self.slot(at: geometry.contentOffset.y)
        } action: { _, slot in
            guard top != nil, slot != top else { return }
            top = slot
            guard slot != Self.slot(of: store.selected) else { return }
            let first = PlanTime.addMonths(PlanPages.months[slot], to: PlanPages.originMonth)
            // Today when it is in that month, else its first day.
            store.select(PlanTime.monthKey(first) == PlanTime.monthKey(Date()) ? Date() : first)
        }
        // Another month was asked for (today, from the header): go there.
        .onChange(of: shown) { _, slot in
            guard top != nil, slot != top else { return }
            withAnimation(.snappy(duration: 0.35)) { position.scrollTo(y: Self.offsets[slot]) }
        }
    }
}

/// One month in full: its name, and its weeks with the events written in the days.
private struct MonthSection: View {
    let first: Date

    static let title: CGFloat = 60

    static func rows(_ first: Date) -> Int {
        let length = PlanTime.calendar.range(of: .day, in: .month, for: first)?.count ?? 30
        return (PlanTime.days(from: PlanTime.startOfWeek(first), to: first) + length + 6) / 7
    }

    static func height(_ first: Date) -> CGFloat { title + CGFloat(rows(first)) * MonthDay.height }

    var body: some View {
        let start = PlanTime.startOfWeek(first)
        let rows = Self.rows(first)
        let current = PlanTime.monthKey(first) == PlanTime.monthKey(Date())
        let sameYear = PlanTime.calendar.component(.year, from: first) == PlanTime.calendar.component(.year, from: Date())
        VStack(alignment: .leading, spacing: 0) {
            Text((sameYear ? PlanTime.monthName(first) : PlanTime.monthTitle(first)).capitalizedFirst)
                .font(.inter(20, .semibold, relativeTo: .title3))
                .tracking(-0.3)
                .foregroundStyle(current ? Theme.accentText : Theme.foreground)
                .lineLimit(1)
                .padding(.horizontal, 16)
                .padding(.bottom, 8)
                .frame(height: Self.title, alignment: .bottomLeading)
                .accessibilityAddTraits(.isHeader)
            ForEach(0..<rows, id: \.self) { row in
                HStack(spacing: 0) {
                    ForEach(0..<7, id: \.self) { column in
                        let day = PlanTime.add(row * 7 + column, to: start)
                        if PlanTime.monthKey(day) == PlanTime.monthKey(first) {
                            MonthDay(day: day, weekend: column >= 5)
                        } else {
                            Color.clear.frame(maxWidth: .infinity)
                        }
                    }
                }
                .frame(height: MonthDay.height)
            }
        }
        .frame(height: Self.height(first), alignment: .top)
        .clipped()
    }
}

/// A day in the month: its number and the first few things planned, in their calendars' colours.
private struct MonthDay: View {
    let day: Date
    let weekend: Bool

    static let height: CGFloat = 94
    private static let shown = 3

    @Environment(PlanStore.self) private var store

    var body: some View {
        let today = PlanTime.isToday(day)
        let events = store.events(on: day)
        // With more than fit, the last line says how many are left.
        let fit = events.count > Self.shown ? Self.shown - 1 : Self.shown
        Button {
            store.select(day)
            withAnimation(.snappy(duration: 0.3)) { store.mode = .day }
        } label: {
            VStack(spacing: 2) {
                Rectangle().fill(Theme.border).frame(height: 1)
                Text("\(PlanTime.calendar.component(.day, from: day))")
                    .font(.inter(15, today ? .semibold : .regular))
                    .monospacedDigit()
                    .foregroundStyle(today ? Theme.primaryForeground : weekend ? Theme.mutedForeground : Theme.foreground)
                    .frame(width: 28, height: 28)
                    .background { if today { Circle().fill(Theme.primary) } }
                    .padding(.top, 2)
                ForEach(events.prefix(fit)) { event in
                    Text(event.title.isEmpty ? t("(No title)", "(Geen titel)") : event.title)
                        .font(.inter(9.5, .medium))
                        .strikethrough(event.declined)
                        .foregroundStyle(Theme.foreground)
                        .lineLimit(1)
                        .fixedSize(horizontal: true, vertical: false)
                        .padding(.leading, 3)
                        .frame(minWidth: 0, maxWidth: .infinity, minHeight: 15, alignment: .leading)
                        .background(store.color(event).opacity(event.unanswered ? 0.1 : 0.24))
                        .clipShape(RoundedRectangle(cornerRadius: 3.5, style: .continuous))
                        .opacity(event.declined ? 0.5 : 1)
                        .padding(.horizontal, 1.5)
                }
                if events.count > fit {
                    Text("+\(events.count - fit)")
                        .font(.inter(9.5, .medium))
                        .foregroundStyle(Theme.mutedForeground)
                        .frame(maxWidth: .infinity, minHeight: 15, alignment: .leading)
                        .padding(.leading, 4.5)
                }
                Spacer(minLength: 0)
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel("\(PlanTime.longDay(day)), \(events.count) \(t("events", "afspraken"))")
    }
}

/// The month as a small grid, and under it what the picked day holds.
private struct MonthList: View {
    @Environment(PlanStore.self) private var store

    var body: some View {
        let day = store.selected
        let events = store.events(on: day)
        VStack(spacing: 0) {
            MonthPager().padding(.top, 4)
            Rectangle().fill(Theme.border).frame(height: 1)
            ScrollView {
                VStack(alignment: .leading, spacing: 0) {
                    Text(PlanTime.fullDay(day).capitalizedFirst)
                        .font(.inter(13, .medium, relativeTo: .footnote))
                        .foregroundStyle(Theme.mutedForeground)
                        .padding(.horizontal, 16)
                        .padding(.top, 14)
                        .padding(.bottom, 6)
                    if events.isEmpty {
                        Text(t("Nothing planned", "Niets gepland"))
                            .font(.inter(16))
                            .foregroundStyle(Theme.mutedForeground)
                            .frame(maxWidth: .infinity)
                            .padding(.vertical, 36)
                    }
                    ForEach(events) { event in
                        EventLine(event: event, day: day) { store.opened = event }
                        Rectangle().fill(Theme.border).frame(height: 1).padding(.leading, 76)
                    }
                }
            }
            .background(Theme.sidebar)
        }
    }
}

/// An event as a line of a list: when, in its calendar's colour, what and where.
struct EventLine: View {
    let event: PlanEvent
    /// The day the list is of: an event that runs over midnight says so. Nil shows the date instead.
    var day: Date?
    let action: () -> Void

    @Environment(PlanStore.self) private var store

    var body: some View {
        Button(action: action) {
            HStack(alignment: .top, spacing: 10) {
                VStack(alignment: .trailing, spacing: 2) {
                    if event.allDay || day.map({ event.from <= $0 && event.to >= PlanTime.add(1, to: $0) }) == true {
                        Text(t("all day", "hele dag")).foregroundStyle(Theme.foreground)
                    } else {
                        Text(PlanTime.clock(event.from)).foregroundStyle(Theme.foreground)
                        Text(PlanTime.clock(event.to)).foregroundStyle(Theme.mutedForeground)
                    }
                }
                .font(.inter(13, relativeTo: .footnote))
                .monospacedDigit()
                .frame(width: 52, alignment: .trailing)
                RoundedRectangle(cornerRadius: 2, style: .continuous)
                    .fill(store.color(event).opacity(event.unanswered ? 0.45 : 1))
                    .frame(width: 4)
                VStack(alignment: .leading, spacing: 2) {
                    Text(event.title.isEmpty ? t("(No title)", "(Geen titel)") : event.title)
                        .font(.inter(16, .medium))
                        .strikethrough(event.declined)
                        .foregroundStyle(Theme.foreground)
                        .lineLimit(2)
                        .multilineTextAlignment(.leading)
                    if let detail {
                        Text(detail)
                            .font(.inter(13, relativeTo: .footnote))
                            .foregroundStyle(Theme.mutedForeground)
                            .lineLimit(1)
                    }
                }
                Spacer(minLength: 0)
            }
            .padding(.horizontal, 12)
            .padding(.vertical, 10)
            .frame(minHeight: 52)
            .opacity(event.declined ? 0.55 : 1)
            .contentShape(Rectangle())
        }
        .buttonStyle(RowPressStyle())
    }

    private var detail: String? {
        let place = event.location?.isEmpty == false ? event.location : nil
        if day == nil { return [PlanTime.shortDay(event.from).capitalizedFirst, place].compactMap { $0 }.joined(separator: " · ") }
        return place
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
                // Holding empty room starts a new event there, on the quarter. A tap
                // does nothing, so scrolling past never makes one by accident.
                Color.clear
                    .contentShape(Rectangle())
                    .gesture(HoldGesture { state, _, local in
                        guard state == .began else { return }
                        UIImpactFeedbackGenerator(style: .medium).impactOccurred()
                        let minutes = Int(local.y / PlanMetrics.hour * 4) * 15
                        store.newEvent(at: PlanTime.at(min(max(minutes, 0), 23 * 60), on: day))
                    })
                    .accessibilityHidden(true)
                ForEach(slots) { slot in
                    let column = width / CGFloat(slot.columns)
                    EventBlock(slot: slot, narrow: column < 76, day: day)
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

/// Holding a finger down, and where it goes from there. UIKit's own long press,
/// since it gets along with the scrolling around it: a hold stops the scroll, a
/// scroll ends the hold.
private struct HoldGesture: UIGestureRecognizerRepresentable {
    var enabled = true
    /// The state, the finger on the screen, and the finger within the view.
    let onChange: (UIGestureRecognizer.State, CGPoint, CGPoint) -> Void

    func makeUIGestureRecognizer(context: Context) -> UILongPressGestureRecognizer {
        let recognizer = UILongPressGestureRecognizer()
        recognizer.minimumPressDuration = 0.35
        return recognizer
    }

    func updateUIGestureRecognizer(_ recognizer: UILongPressGestureRecognizer, context: Context) {
        recognizer.isEnabled = enabled
    }

    func handleUIGestureRecognizerAction(_ recognizer: UILongPressGestureRecognizer, context: Context) {
        onChange(recognizer.state, context.converter.location(in: .global), context.converter.localLocation)
    }
}

/// An event in its day: tinted with its calendar's colour, a bar of it at the side.
/// Held, it comes loose and moves to another time, a quarter at a time.
private struct EventBlock: View {
    let slot: DaySlot
    /// A week on a phone leaves room for a few letters: smaller type, cut at
    /// the edge, since dots would take half of what fits.
    let narrow: Bool
    let day: Date

    @Environment(PlanStore.self) private var store
    /// Where the finger was when the event came loose, and how far it has gone since, in minutes.
    @State private var heldAt: CGFloat?
    @State private var shift = 0
    /// Letting go of a hold is not a tap.
    @State private var held = false

    /// Only what starts and ends on this day, and may be changed, moves.
    private var movable: Bool {
        let event = slot.event
        return event.canEdit && !event.allDay && event.from >= day && event.to <= PlanTime.add(1, to: day)
    }

    var body: some View {
        let event = slot.event
        let color = store.color(event)
        let tall = slot.end - slot.start >= 50
        let moving = heldAt != nil
        let shape = RoundedRectangle(cornerRadius: 7, style: .continuous)
        // Not a button: a button keeps every touch to itself, and the hold would never start.
        Group {
            VStack(alignment: .leading, spacing: 1) {
                Text(moving && !tall ? times(event) : event.title.isEmpty ? t("(No title)", "(Geen titel)") : event.title)
                    .font(.inter(narrow ? 10.5 : 12.5, .semibold, relativeTo: .caption))
                    .strikethrough(event.declined)
                    .foregroundStyle(Theme.foreground)
                    .lineLimit(tall && !narrow ? 2 : 1)
                    .fixedSize(horizontal: narrow, vertical: false)
                if tall && !narrow {
                    Text(moving ? times(event) : detail(event))
                        .font(.inter(11.5, relativeTo: .caption2))
                        .monospacedDigit()
                        .foregroundStyle(Theme.foreground.opacity(0.65))
                        .lineLimit(1)
                }
            }
            .padding(.leading, narrow ? 6 : 9)
            .padding(.trailing, narrow ? 1 : 4)
            .padding(.vertical, tall ? 5 : 2)
            .frame(minWidth: 0, maxWidth: .infinity, minHeight: 0, maxHeight: .infinity, alignment: .topLeading)
            .background(color.opacity(moving ? 0.38 : event.unanswered ? 0.08 : 0.2), in: shape)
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
        .gesture(HoldGesture(enabled: movable) { state, finger, _ in hold(state, finger.y) })
        .onTapGesture {
            if held { return }
            store.opened = event
        }
        .accessibilityElement(children: .ignore)
        .accessibilityAddTraits(.isButton)
        .accessibilityAction { store.opened = event }
        .shadow(color: .black.opacity(moving ? 0.18 : 0), radius: 10, y: 4)
        .scaleEffect(moving ? 1.02 : 1)
        .offset(y: CGFloat(shift) / 60 * PlanMetrics.hour)
        .zIndex(moving ? 1 : 0)
        .animation(.snappy(duration: 0.18), value: moving)
        .accessibilityLabel("\(event.title), \(PlanTime.clock(event.from)) – \(PlanTime.clock(event.to))")
    }

    private func hold(_ state: UIGestureRecognizer.State, _ y: CGFloat) {
        let event = slot.event
        switch state {
        case .began:
            held = true
            heldAt = y
            shift = 0
            UIImpactFeedbackGenerator(style: .medium).impactOccurred()
        case .changed:
            guard let heldAt else { return }
            let start = PlanTime.minutes(event.from)
            let length = Int(event.to.timeIntervalSince(event.from) / 60)
            let wanted = Int(((y - heldAt) / PlanMetrics.hour * 4).rounded()) * 15
            // Not before midnight, not past the next.
            let next = min(max(wanted, -start), 24 * 60 - length - start)
            if next != shift {
                shift = next
                UISelectionFeedbackGenerator().selectionChanged()
            }
        case .ended:
            if shift != 0 { store.move(event, to: event.from.addingTimeInterval(TimeInterval(shift * 60))) }
            release()
        default:
            release()
        }
    }

    private func release() {
        heldAt = nil
        shift = 0
        // The button hears the finger lift too: it is told for a moment that this was no tap.
        Task {
            try? await Task.sleep(for: .milliseconds(250))
            held = false
        }
    }

    /// The times as they would be where the event is held now.
    private func times(_ event: PlanEvent) -> String {
        let offset = TimeInterval(shift * 60)
        return "\(PlanTime.clock(event.from.addingTimeInterval(offset))) – \(PlanTime.clock(event.to.addingTimeInterval(offset)))"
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
