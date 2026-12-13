import SwiftUI

/// An event's details (`components/event-panel.tsx`): when and where, who comes,
/// your own answer, and the ways to change it.
struct EventSheet: View {
    let event: PlanEvent

    @Environment(PlanStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    @State private var editing: EventDraft?
    @State private var deleting = false

    /// The event as the store has it now: an answer given here shows at once.
    private var shown: PlanEvent { store.opened?.id == event.id ? store.opened ?? event : event }

    var body: some View {
        let event = shown
        let color = store.color(event)
        ScrollView {
            VStack(alignment: .leading, spacing: 20) {
                HStack(alignment: .top, spacing: 12) {
                    RoundedRectangle(cornerRadius: 4, style: .continuous).fill(color).frame(width: 14, height: 14).padding(.top, 7)
                    VStack(alignment: .leading, spacing: 4) {
                        Text(event.title.isEmpty ? t("(No title)", "(Geen titel)") : event.title)
                            .font(.inter(22, .semibold, relativeTo: .title2))
                            .tracking(-0.4)
                            .foregroundStyle(Theme.foreground)
                            .fixedSize(horizontal: false, vertical: true)
                        Text(PlanTime.when(from: event.from, to: event.to, allDay: event.allDay).capitalizedFirst)
                            .font(.inter(15, relativeTo: .subheadline))
                            .foregroundStyle(Theme.mutedForeground)
                        if event.recurring {
                            HStack(spacing: 5) {
                                Icon("repeat", size: 14)
                                Text(t("Repeats", "Herhaalt")).font(.inter(13.5, relativeTo: .footnote))
                            }
                            .foregroundStyle(Theme.mutedForeground)
                        }
                    }
                    Spacer(minLength: 0)
                }

                if let link = event.meetingUrl, let url = URL(string: link) {
                    PrimaryButton(title: t("Join", "Deelnemen"), icon: "video-01") { UIApplication.shared.open(url) }
                }

                if let answer = event.myResponse {
                    VStack(alignment: .leading, spacing: 8) {
                        Text(t("Going?", "Ga je?"))
                            .font(.inter(13, .medium, relativeTo: .footnote))
                            .foregroundStyle(Theme.mutedForeground)
                        HStack(spacing: 8) {
                            AnswerButton(title: t("Yes", "Ja"), selected: answer == "accepted") { store.respond(event, "accepted") }
                            AnswerButton(title: t("Maybe", "Misschien"), selected: answer == "tentative") { store.respond(event, "tentative") }
                            AnswerButton(title: t("No", "Nee"), selected: answer == "declined") { store.respond(event, "declined") }
                        }
                    }
                }

                VStack(alignment: .leading, spacing: 16) {
                    if let location = event.location, !location.isEmpty {
                        line("location-01") {
                            Text(location).font(.inter(16)).foregroundStyle(Theme.foreground).textSelection(.enabled)
                        }
                    }
                    line("calendar-03") {
                        VStack(alignment: .leading, spacing: 1) {
                            Text(store.calendar(event.calendarKey)?.name ?? t("Calendar", "Agenda")).font(.inter(16)).foregroundStyle(Theme.foreground)
                            if let account = store.account(event.accountId) {
                                Text(account.label).font(.inter(13, relativeTo: .footnote)).foregroundStyle(Theme.mutedForeground)
                            }
                        }
                    }
                    if !event.attendees.isEmpty {
                        line("user-multiple") {
                            VStack(alignment: .leading, spacing: 10) {
                                ForEach(event.attendees, id: \.email) { attendee in GuestLine(attendee: attendee) }
                            }
                        }
                    }
                    if let description = event.description?.trimmingCharacters(in: .whitespacesAndNewlines), !description.isEmpty {
                        line("text-align-left") {
                            Text(description)
                                .font(.inter(15, relativeTo: .subheadline))
                                .foregroundStyle(Theme.foreground)
                                .textSelection(.enabled)
                                .fixedSize(horizontal: false, vertical: true)
                        }
                    }
                }

                if !event.canEdit {
                    Text(t("You can't change this event here.", "Deze afspraak kun je hier niet wijzigen."))
                        .font(.inter(13, relativeTo: .footnote))
                        .foregroundStyle(Theme.mutedForeground)
                }
            }
            .padding(.horizontal, 20)
            .padding(.top, 8)
            .padding(.bottom, 28)
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .safeAreaInset(edge: .top, spacing: 0) { actions(event) }
        .background(Theme.background)
        .sheet(item: $editing) { draft in EventForm(draft: draft).environment(store) }
        .confirmationDialog(
            event.recurring ? t("Delete repeating event", "Herhalende afspraak verwijderen") : t("Delete this event?", "Deze afspraak verwijderen?"),
            isPresented: $deleting, titleVisibility: .visible
        ) {
            if event.recurring {
                Button(t("Only this one", "Alleen deze"), role: .destructive) { remove(event, series: false) }
                Button(t("Every event in the series", "Alle afspraken in de reeks"), role: .destructive) { remove(event, series: true) }
            } else {
                Button(event.isOrganizer ? t("Delete", "Verwijderen") : t("Remove from calendar", "Uit agenda halen"), role: .destructive) { remove(event, series: false) }
            }
            Button(t("Cancel", "Annuleren"), role: .cancel) {}
        } message: {
            if event.isOrganizer, !event.guests.isEmpty { Text(t("Guests get a cancellation.", "Gasten krijgen een annulering.")) }
        }
    }

    private func actions(_ event: PlanEvent) -> some View {
        HStack(spacing: 2) {
            Spacer()
            if event.canEdit {
                SheetIconButton(icon: "edit-02", label: t("Edit", "Bewerken")) {
                    editing = EventDraft(editing: event, start: event.from, end: event.to, allDay: event.allDay)
                }
            }
            SheetIconButton(icon: "delete-02", label: t("Delete", "Verwijderen")) { deleting = true }
            if let link = event.webLink, let url = URL(string: link) {
                SheetIconButton(icon: "arrow-up-right-01", label: t("Open in \(store.account(event.accountId)?.providerName ?? "")", "Openen in \(store.account(event.accountId)?.providerName ?? "")")) {
                    UIApplication.shared.open(url)
                }
            }
            SheetIconButton(icon: "cancel-01", label: t("Close", "Sluiten")) { dismiss() }
        }
        .padding(.horizontal, 10)
        .padding(.top, 14)
        .padding(.bottom, 2)
        .background(Theme.background)
    }

    private func remove(_ event: PlanEvent, series: Bool) {
        dismiss()
        store.delete(event, series: series)
    }

    private func line<Content: View>(_ icon: String, @ViewBuilder content: () -> Content) -> some View {
        HStack(alignment: .top, spacing: 14) {
            Icon(icon, size: 20).foregroundStyle(Theme.mutedForeground).frame(width: 22).padding(.top, 1)
            content()
            Spacer(minLength: 0)
        }
    }
}

struct SheetIconButton: View {
    let icon: String
    let label: String
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            Icon(icon, size: 20)
                .foregroundStyle(Theme.foreground)
                .frame(width: 42, height: 42)
                .contentShape(Rectangle())
        }
        .buttonStyle(PressStyle())
        .accessibilityLabel(label)
    }
}

private struct AnswerButton: View {
    let title: String
    let selected: Bool
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            Text(title)
                .font(.inter(15, .medium, relativeTo: .subheadline))
                .foregroundStyle(selected ? Theme.primaryForeground : Theme.foreground)
                .frame(maxWidth: .infinity, minHeight: 44)
                .background(selected ? Theme.primary : Theme.background, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous).strokeBorder(selected ? Color.clear : Theme.border))
        }
        .buttonStyle(PressStyle())
        .animation(.snappy(duration: 0.18), value: selected)
        .accessibilityAddTraits(selected ? .isSelected : [])
    }
}

private struct GuestLine: View {
    let attendee: PlanAttendee

    private var state: (icon: String, color: Color, text: String) {
        switch attendee.response {
        case "accepted": ("tick-02", Color(oklch(0.6, 0.15, 155)), t("Accepted", "Geaccepteerd"))
        case "declined": ("cancel-01", Theme.destructive, t("Declined", "Afgewezen"))
        case "tentative": ("help-circle", Theme.mutedForeground, t("Maybe", "Misschien"))
        default: ("clock-01", Theme.mutedForeground, t("No answer yet", "Nog geen antwoord"))
        }
    }

    var body: some View {
        let state = state
        HStack(spacing: 10) {
            ContactAvatar(name: attendee.name, email: attendee.email, size: 28)
                .overlay(alignment: .bottomTrailing) {
                    Icon(state.icon, size: 9)
                        .foregroundStyle(.white)
                        .frame(width: 14, height: 14)
                        .background(state.color, in: Circle())
                        .overlay(Circle().strokeBorder(Theme.background, lineWidth: 1.5))
                        .offset(x: 4, y: 3)
                }
            VStack(alignment: .leading, spacing: 0) {
                Text(attendee.label + (attendee.isSelf ? " (\(t("you", "jij")))" : ""))
                    .font(.inter(15, relativeTo: .subheadline))
                    .foregroundStyle(Theme.foreground)
                    .lineLimit(1)
                Text(notes(state.text))
                    .font(.inter(12.5, relativeTo: .caption))
                    .foregroundStyle(Theme.mutedForeground)
            }
        }
        .accessibilityElement(children: .combine)
    }

    private func notes(_ answer: String) -> String {
        var parts: [String] = []
        if attendee.organizer { parts.append(t("Organizer", "Organisator")) }
        if attendee.optional { parts.append(t("Optional", "Optioneel")) }
        parts.append(answer)
        return parts.joined(separator: " · ")
    }
}

/// A new event, or one to change (`EventForm` in `components/event-panel.tsx`).
struct EventForm: View {
    let draft: EventDraft

    @Environment(PlanStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    @State private var title: String
    @State private var allDay: Bool
    @State private var start: Date
    /// For an all-day event: its last day.
    @State private var end: Date
    @State private var calendarKey: String
    @State private var repeats = "none"
    @State private var location: String
    @State private var guests: [PlanPerson]
    @State private var guest = ""
    @State private var description: String
    @State private var saving = false
    @State private var error: String?
    @FocusState private var focus: Focus?

    private enum Focus { case title, guest }

    init(draft: EventDraft) {
        self.draft = draft
        let event = draft.editing
        _title = State(initialValue: event?.title ?? "")
        _allDay = State(initialValue: draft.allDay)
        _start = State(initialValue: draft.start)
        _end = State(initialValue: draft.allDay ? PlanTime.add(-1, to: draft.end) : draft.end)
        _calendarKey = State(initialValue: event?.calendarKey ?? "")
        _location = State(initialValue: event?.location ?? "")
        _guests = State(initialValue: event?.guests.map { PlanPerson(email: $0.email, name: $0.name) } ?? [])
        _description = State(initialValue: event?.description ?? "")
    }

    private var editing: Bool { draft.editing != nil }
    private var calendar: PlanCalendar? { store.calendar(calendarKey) ?? store.defaultCalendar }
    private var endsBeforeStart: Bool { allDay ? PlanTime.startOfDay(end) < PlanTime.startOfDay(start) : end < start }

    private static let repeatOptions: [(String, String, String)] = [
        ("none", "Does not repeat", "Niet herhalen"), ("daily", "Every day", "Elke dag"), ("weekdays", "Every weekday", "Elke werkdag"),
        ("weekly", "Every week", "Elke week"), ("monthly", "Every month", "Elke maand"), ("yearly", "Every year", "Elk jaar"),
    ]

    var body: some View {
        NavigationStack {
            GroupedScreen {
                Card {
                    TextField("", text: $title, prompt: Text(t("Add a title", "Titel toevoegen")).foregroundStyle(Theme.mutedForeground), axis: .vertical)
                        .font(.inter(19, .medium, relativeTo: .title3))
                        .foregroundStyle(Theme.foreground)
                        .focused($focus, equals: .title)
                        .submitLabel(.done)
                        .onChange(of: title) { _, value in
                            // Return ends the title rather than starting a second line.
                            if value.contains("\n") {
                                title = value.replacingOccurrences(of: "\n", with: "")
                                focus = nil
                            }
                        }
                        .padding(.horizontal, 16)
                        .padding(.vertical, 14)
                }

                Card(footer: draft.editing?.recurring == true ? t("Changes apply to this event only.", "Wijzigingen gelden alleen voor deze afspraak.") : nil) {
                    ToggleRow(title: t("All day", "Hele dag"), isOn: $allDay.animation(.snappy(duration: 0.2)))
                    moment(t("Starts", "Begint"), Binding(get: { start }, set: { changeStart($0) }))
                    moment(t("Ends", "Eindigt"), $end, from: allDay ? PlanTime.startOfDay(start) : start)
                    if !editing {
                        choice(icon: "repeat", title: t("Repeat", "Herhalen"), value: Self.repeatOptions.first { $0.0 == repeats }.map { t($0.1, $0.2) } ?? "") {
                            Picker(t("Repeat", "Herhalen"), selection: $repeats) {
                                ForEach(Self.repeatOptions, id: \.0) { option in Text(t(option.1, option.2)).tag(option.0) }
                            }
                        }
                    }
                }

                if !editing, store.writable.count > 1, let calendar {
                    Card {
                        choice(dot: store.color(calendar), title: t("Calendar", "Agenda"), value: calendar.name) {
                            ForEach(store.accounts.filter { $0.calendars.contains(where: \.canEdit) }) { account in
                                Section(account.label) {
                                    ForEach(account.calendars.filter(\.canEdit), id: \.key) { item in
                                        Button { calendarKey = item.key } label: {
                                            if item.key == calendar.key { Label(item.name, systemImage: "checkmark") } else { Text(item.name) }
                                        }
                                    }
                                }
                            }
                        }
                    }
                }

                Card {
                    field(icon: "location-01") {
                        TextField("", text: $location, prompt: Text(t("Add a place or link", "Plek of link toevoegen")).foregroundStyle(Theme.mutedForeground))
                            .submitLabel(.done)
                    }
                }

                // Own calendars invite nobody: Even sends no invitations of its own.
                if calendar?.accountId != PlanStore.ownAccountId {
                Card(t("Guests", "Gasten"), footer: guests.isEmpty ? nil : t("Guests get an invitation by mail.", "Gasten krijgen een uitnodiging per mail.")) {
                    ForEach(guests, id: \.email) { person in
                        HStack(spacing: 12) {
                            ContactAvatar(name: person.name, email: person.email, size: 28)
                            Text(person.label).font(.inter(16)).foregroundStyle(Theme.foreground).lineLimit(1)
                            Spacer(minLength: 8)
                            Button {
                                withAnimation(.snappy(duration: 0.2)) { guests.removeAll { $0.email == person.email } }
                            } label: {
                                Icon("cancel-01", size: 16).foregroundStyle(Theme.mutedForeground).frame(width: 36, height: 36).contentShape(Rectangle())
                            }
                            .buttonStyle(.plain)
                            .accessibilityLabel(t("Remove \(person.email)", "\(person.email) verwijderen"))
                        }
                        .padding(.leading, 16)
                        .padding(.trailing, 6)
                        .frame(minHeight: 52)
                    }
                    field(icon: "user-add-01") {
                        TextField("", text: $guest, prompt: Text(t("Add by e-mail address", "Toevoegen met e-mailadres")).foregroundStyle(Theme.mutedForeground))
                            .keyboardType(.emailAddress)
                            .textContentType(.emailAddress)
                            .textInputAutocapitalization(.never)
                            .autocorrectionDisabled()
                            .submitLabel(.done)
                            .focused($focus, equals: .guest)
                            .onSubmit { if addGuest() { focus = .guest } }
                    }
                }
                }

                Card {
                    field(icon: "text-align-left", top: true) {
                        TextField("", text: $description, prompt: Text(t("Add a description", "Beschrijving toevoegen")).foregroundStyle(Theme.mutedForeground), axis: .vertical)
                            .lineLimit(3...12)
                    }
                }

                ErrorLine(text: error ?? (endsBeforeStart ? t("The end is before the start.", "Het einde ligt vóór het begin.") : nil))
            }
            .navigationTitle(editing ? t("Edit event", "Afspraak bewerken") : t("New event", "Nieuwe afspraak"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbarBackground(Theme.sidebar, for: .navigationBar)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button(t("Cancel", "Annuleren")) { dismiss() }.foregroundStyle(Theme.foreground)
                }
                ToolbarItem(placement: .confirmationAction) {
                    if saving {
                        ProgressView()
                    } else {
                        Button(editing ? t("Save", "Opslaan") : t("Create", "Maken")) { Task { await save() } }
                            .fontWeight(.semibold)
                            .disabled(endsBeforeStart || calendar == nil)
                    }
                }
            }
            .animation(.snappy(duration: 0.2), value: endsBeforeStart)
        }
        .interactiveDismissDisabled(saving)
        .onAppear { if !editing, Demo.show.isEmpty { focus = .title } }
    }

    /// A start that moves takes the end along, so the event keeps its length.
    private func changeStart(_ next: Date) {
        let length = allDay ? Double(PlanTime.days(from: start, to: end)) * 86_400 : end.timeIntervalSince(start)
        start = next
        end = allDay ? PlanTime.add(Int(length / 86_400), to: next) : next.addingTimeInterval(max(length, 0))
    }

    private func moment(_ title: String, _ date: Binding<Date>, from: Date? = nil) -> some View {
        HStack(spacing: 8) {
            Text(title).font(.inter(16)).foregroundStyle(Theme.foreground)
            Spacer(minLength: 8)
            Group {
                if let from {
                    DatePicker("", selection: date, in: from..., displayedComponents: allDay ? [.date] : [.date, .hourAndMinute])
                } else {
                    DatePicker("", selection: date, displayedComponents: allDay ? [.date] : [.date, .hourAndMinute])
                }
            }
            .labelsHidden()
            .environment(\.calendar, PlanTime.calendar)
            .tint(Theme.accentText)
            .accessibilityLabel(title)
        }
        .padding(.horizontal, 16)
        .frame(minHeight: 52)
    }

    private func choice<Options: View>(icon: String? = nil, dot: Color? = nil, title: String, value: String, @ViewBuilder options: () -> Options) -> some View {
        Menu {
            options()
        } label: {
            HStack(spacing: 12) {
                if let icon { Icon(icon, size: 20).foregroundStyle(Theme.mutedForeground).frame(width: 24) }
                if let dot { Circle().fill(dot).frame(width: 12, height: 12).frame(width: 24) }
                Text(title).font(.inter(16)).foregroundStyle(Theme.foreground)
                Spacer(minLength: 8)
                Text(value).font(.inter(15, relativeTo: .subheadline)).foregroundStyle(Theme.mutedForeground).lineLimit(1)
                Icon("unfold-more", size: 16).foregroundStyle(Theme.mutedForeground.opacity(0.7))
            }
            .padding(.horizontal, 16)
            .frame(minHeight: 52)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }

    private func field<Content: View>(icon: String, top: Bool = false, @ViewBuilder content: () -> Content) -> some View {
        HStack(alignment: top ? .top : .center, spacing: 12) {
            Icon(icon, size: 20).foregroundStyle(Theme.mutedForeground).frame(width: 24)
            content().font(.inter(16)).foregroundStyle(Theme.foreground)
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 14)
        .frame(minHeight: 52)
    }

    /// Takes what is typed as a guest; answers whether there was something to take.
    @discardableResult
    private func addGuest() -> Bool {
        let typed = guest.trimmingCharacters(in: .whitespaces)
        guard !typed.isEmpty else { return false }
        guard let address = parseAddress(typed) else {
            error = t("'\(typed)' is not an e-mail address.", "‘\(typed)’ is geen e-mailadres.")
            return false
        }
        error = nil
        if !guests.contains(where: { $0.email.lowercased() == address.email.lowercased() }) {
            withAnimation(.snappy(duration: 0.2)) { guests.append(PlanPerson(email: address.email, name: address.name)) }
        }
        guest = ""
        return true
    }

    private func save() async {
        if !guest.trimmingCharacters(in: .whitespaces).isEmpty, !addGuest() { return }
        guard !endsBeforeStart, let calendar else { return }
        focus = nil
        let input = EventInput(
            title: title.trimmingCharacters(in: .whitespacesAndNewlines),
            start: allDay ? PlanTime.dayKey(start) : PlanTime.wall(start),
            // An all-day event ends on the day after its last one.
            end: allDay ? PlanTime.dayKey(PlanTime.add(1, to: end)) : PlanTime.wall(end),
            allDay: allDay, timeZone: PlanTime.zone,
            location: location.trimmingCharacters(in: .whitespaces),
            description: description.trimmingCharacters(in: .whitespacesAndNewlines),
            attendees: calendar.accountId == PlanStore.ownAccountId ? [] : guests,
            repeat: editing || repeats == "none" ? nil : repeats
        )
        saving = true
        defer { saving = false }
        do {
            if let event = draft.editing {
                try await store.update(event, input)
            } else {
                try await store.create(accountId: calendar.accountId, calendarId: calendar.id, input)
                store.notify(Toast(message: t("Event added", "Afspraak toegevoegd")))
            }
            dismiss()
        } catch {
            self.error = errorText(error)
        }
    }
}

/// Which calendars show, where new events go, and connecting more of them
/// (`components/sidebar.tsx`).
struct CalendarsSheet: View {
    @Environment(PlanStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    @State private var busy: String?
    @State private var apple = false
    @State private var disconnecting: PlanAccount?
    /// The sheet for a new own calendar, or for changing one.
    @State private var own: OwnSheet?
    @State private var unlinking: PlanAccount?

    private struct OwnSheet: Identifiable {
        let id = UUID()
        var calendar: PlanCalendar?
    }

    var body: some View {
        NavigationStack {
            GroupedScreen {
                ForEach(store.accounts) { account in
                    Card(account.label, footer: note(account)) {
                        ForEach(account.calendars, id: \.key) { calendar in
                            CalendarRow(calendar: calendar, onEdit: account.isOwn ? { own = OwnSheet(calendar: calendar) } : nil)
                        }
                        if account.isOwn {
                            ActionRow(icon: "add-01", title: t("New calendar", "Nieuwe agenda")) { own = OwnSheet() }
                        }
                        switch account.state {
                        case "needs_access":
                            ActionRow(icon: "calendar-add-01", title: t("Allow calendar", "Agenda toestaan"), busy: busy == account.id) { connect(account) }
                        case "reauth":
                            if account.provider == "icloud" {
                                ActionRow(icon: "refresh", title: t("Enter a new password", "Nieuw wachtwoord invullen")) { apple = true }
                            } else {
                                ActionRow(icon: "refresh", title: t("Reconnect", "Opnieuw koppelen"), busy: busy == account.id) { connect(account) }
                            }
                        default: EmptyView()
                        }
                        if account.provider == "icloud" {
                            ActionRow(icon: "unlink-01", title: t("Disconnect", "Ontkoppelen"), destructive: true) { disconnecting = account }
                        } else if !account.isOwn {
                            ActionRow(icon: "unlink-01", title: t("Remove from Even plannen", "Uit Even plannen halen")) { unlinking = account }
                        }
                    }
                }

                if !store.linkable.isEmpty {
                    Card(t("Your mailboxes", "Je mailboxen"), footer: t("Show the calendars of a mailbox you already have in Even.", "Toon de agenda's van een mailbox die je al in Even hebt.")) {
                        ForEach(store.linkable) { mailbox in
                            ActionRow(icon: "calendar-add-01", title: mailbox.email, detail: mailbox.provider == "gmail" ? "Google" : "Outlook", busy: busy == mailbox.id) { link(mailbox) }
                        }
                    }
                }

                Card(store.linkable.isEmpty ? t("Add calendars", "Agenda's toevoegen") : t("Another account", "Ander account")) {
                    ActionRow(icon: "mail-01", title: "Outlook", detail: MailProvider.outlook.detail, busy: busy == "outlook") { connect(.outlook, id: "outlook") }
                    ActionRow(icon: "mail-01", title: "Google", detail: MailProvider.gmail.detail, busy: busy == "gmail") { connect(.gmail, id: "gmail") }
                    ActionRow(icon: "apple", title: "Apple", detail: t("iCloud calendars", "Agenda's van iCloud")) { apple = true }
                }
            }
            .navigationTitle(t("Calendars", "Agenda's"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbarBackground(Theme.sidebar, for: .navigationBar)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button(t("Done", "Klaar")) { dismiss() }.fontWeight(.semibold)
                }
            }
            .refreshable { await store.refresh(force: true) }
        }
        .sheet(isPresented: $apple) { AppleConnectSheet().environment(store) }
        .onAppear { if Demo.show == "plan-own" { own = OwnSheet() } }
        .sheet(item: $own) { sheet in
            OwnCalendarSheet(calendar: sheet.calendar, taken: store.ownCalendars.filter { $0.id != sheet.calendar?.id }.compactMap(\.color))
                .environment(store)
                .presentationDetents([.medium, .large])
        }
        .confirmationDialog(
            t("Remove \(unlinking?.email ?? "") from Even plannen?", "\(unlinking?.email ?? "") uit Even plannen halen?"),
            isPresented: Binding(get: { unlinking != nil }, set: { if !$0 { unlinking = nil } }), titleVisibility: .visible
        ) {
            Button(t("Remove", "Weghalen"), role: .destructive) {
                if let account = unlinking { Task { await store.unlink(account) } }
            }
            Button(t("Cancel", "Annuleren"), role: .cancel) {}
        } message: {
            Text(t("The mailbox stays in Even mailen, and nothing changes in the calendar itself.", "De mailbox blijft in Even mailen, en aan de agenda zelf verandert niets."))
        }
        .confirmationDialog(
            t("Disconnect \(disconnecting?.email ?? "")?", "\(disconnecting?.email ?? "") ontkoppelen?"),
            isPresented: Binding(get: { disconnecting != nil }, set: { if !$0 { disconnecting = nil } }), titleVisibility: .visible
        ) {
            Button(t("Disconnect", "Ontkoppelen"), role: .destructive) {
                if let account = disconnecting { Task { await store.disconnectIcloud(account) } }
            }
            Button(t("Cancel", "Annuleren"), role: .cancel) {}
        } message: {
            Text(t("Its calendars stay at Apple. They only leave Even.", "De agenda's blijven bij Apple. Ze verdwijnen alleen uit Even."))
        }
    }

    private func note(_ account: PlanAccount) -> String? {
        switch account.state {
        case "needs_access": t("Even may not see this calendar yet.", "Even mag deze agenda nog niet zien.")
        case "reauth": account.provider == "icloud"
            ? t("Apple no longer accepts this account's password.", "Apple accepteert het wachtwoord van dit account niet meer.")
            : t("Access to this mailbox has expired.", "De toegang tot deze mailbox is verlopen.")
        case "failed": t("The calendars could not be read just now.", "De agenda's konden nu niet worden gelezen.")
        default: nil
        }
    }

    private func link(_ mailbox: PlanMailbox) {
        guard busy == nil else { return }
        busy = mailbox.id
        Task {
            await store.link(mailbox)
            busy = nil
        }
    }

    private func connect(_ account: PlanAccount) {
        connect(account.provider == "gmail" ? .gmail : .outlook, id: account.id)
    }

    private func connect(_ provider: MailProvider, id: String) {
        guard busy == nil else { return }
        busy = id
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

/// One calendar: whether it shows, and whether new events go in it.
private struct CalendarRow: View {
    let calendar: PlanCalendar
    /// For an own calendar: opens its name and colour.
    var onEdit: (() -> Void)?

    @Environment(PlanStore.self) private var store

    var body: some View {
        let shown = store.isShown(calendar)
        let color = store.color(calendar)
        let isDefault = store.defaultCalendar?.key == calendar.key
        HStack(spacing: 0) {
            Button {
                withAnimation(.snappy(duration: 0.18)) { store.toggle(calendar) }
            } label: {
                HStack(spacing: 12) {
                    RoundedRectangle(cornerRadius: 6, style: .continuous)
                        .fill(shown ? color : .clear)
                        .overlay(RoundedRectangle(cornerRadius: 6, style: .continuous).strokeBorder(color, lineWidth: 1.5))
                        .overlay { if shown { Icon("tick-02", size: 14).foregroundStyle(.white) } }
                        .frame(width: 22, height: 22)
                        .frame(width: 24)
                    Text(calendar.name)
                        .font(.inter(16))
                        .foregroundStyle(Theme.foreground)
                        .lineLimit(1)
                    Spacer(minLength: 8)
                }
                .padding(.leading, 16)
                .frame(minHeight: 52)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel(calendar.name)
            .accessibilityValue(shown ? t("Shown", "Zichtbaar") : t("Hidden", "Verborgen"))
            if let onEdit {
                Button(action: onEdit) {
                    Icon("pencil-edit-02", size: 18)
                        .foregroundStyle(Theme.mutedForeground)
                        .frame(width: 40, height: 52)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel(t("Edit \(calendar.name)", "\(calendar.name) wijzigen"))
            }
            if calendar.canEdit {
                Button { store.makeDefault(calendar) } label: {
                    Icon(isDefault ? "star-filled" : "star", size: 18)
                        .foregroundStyle(isDefault ? Theme.starred : Theme.mutedForeground.opacity(0.6))
                        .frame(width: 48, height: 52)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .disabled(isDefault)
                .accessibilityLabel(isDefault ? t("New events go here", "Nieuwe afspraken komen hier") : t("Use for new events", "Gebruiken voor nieuwe afspraken"))
            }
        }
    }
}

/// Connecting an iCloud account (`components/apple-connect.tsx`). Apple has no
/// sign-in page for this: it takes the address and an app-specific password.
struct AppleConnectSheet: View {
    @Environment(PlanStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    @State private var email = ""
    @State private var password = ""
    @State private var busy = false
    @State private var error: String?

    var body: some View {
        NavigationStack {
            GroupedScreen {
                VStack(alignment: .leading, spacing: 10) {
                    Text(t("Apple only lets other apps reach your iCloud calendars with an app-specific password. Make one at account.apple.com, under Sign-In and Security.", "Apple laat andere apps alleen met een app-specifiek wachtwoord bij je iCloud-agenda's. Maak er een op account.apple.com, onder Inloggen en beveiliging."))
                        .font(.inter(15, relativeTo: .subheadline))
                        .foregroundStyle(Theme.mutedForeground)
                        .fixedSize(horizontal: false, vertical: true)
                    Button {
                        UIApplication.shared.open(URL(string: "https://account.apple.com/account/manage")!)
                    } label: {
                        HStack(spacing: 4) {
                            Text(t("Make an app-specific password", "App-specifiek wachtwoord maken")).font(.inter(15, .medium, relativeTo: .subheadline))
                            Icon("arrow-up-right-01", size: 15)
                        }
                        .foregroundStyle(Theme.accentText)
                        .frame(minHeight: 36)
                    }
                    .buttonStyle(.plain)
                }
                .padding(.horizontal, 4)
                VStack(spacing: 16) {
                    Field(label: "Apple Account", text: $email, prompt: t("name@icloud.com", "naam@icloud.com"), keyboard: .emailAddress, content: .username)
                    VStack(alignment: .leading, spacing: 6) {
                        Field(label: t("App-specific password", "App-specifiek wachtwoord"), text: $password, prompt: "xxxx-xxxx-xxxx-xxxx", secure: true, submit: .go) { Task { await connect() } }
                        Text(t("Not the password you sign in to Apple with.", "Niet het wachtwoord waarmee je bij Apple inlogt."))
                            .font(.inter(12.5, relativeTo: .caption))
                            .foregroundStyle(Theme.mutedForeground)
                    }
                    ErrorLine(text: error)
                    PrimaryButton(title: t("Connect", "Koppelen"), busy: busy, disabled: email.isEmpty || password.count < 8) { Task { await connect() } }
                }
            }
            .navigationTitle(t("Connect Apple Calendar", "Apple Agenda koppelen"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbarBackground(Theme.sidebar, for: .navigationBar)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button(t("Cancel", "Annuleren")) { dismiss() }.foregroundStyle(Theme.foreground)
                }
            }
        }
        .interactiveDismissDisabled(busy)
    }

    private func connect() async {
        guard !busy, !email.isEmpty, password.count >= 8 else { return }
        busy = true
        defer { busy = false }
        do {
            try await store.connectIcloud(email: email.trimmingCharacters(in: .whitespaces), password: password)
            store.notify(Toast(message: t("Calendar connected.", "Agenda gekoppeld.")))
            dismiss()
        } catch {
            withAnimation(.snappy(duration: 0.2)) { self.error = errorText(error) }
        }
    }
}
