import SwiftUI

/// Finding an event by its title, place or guests (`GET /api/plan/search`): a
/// month back, half a year ahead. Picking one opens its day.
struct PlanSearchSheet: View {
    @Environment(PlanStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    @State private var query = Demo.show == "plan-search" ? "we" : ""
    @State private var found: [PlanEvent] = []
    @State private var searched = false
    @State private var error: String?
    @FocusState private var focused: Bool

    var body: some View {
        NavigationStack {
            VStack(spacing: 0) {
                HStack(spacing: 10) {
                    Icon("search-01", size: 18).foregroundStyle(Theme.mutedForeground)
                    TextField("", text: $query, prompt: Text(t("Search events", "Afspraken zoeken")).foregroundStyle(Theme.mutedForeground))
                        .font(.inter(17))
                        .autocorrectionDisabled()
                        .textInputAutocapitalization(.never)
                        .submitLabel(.search)
                        .focused($focused)
                    if !query.isEmpty {
                        Button { query = "" } label: {
                            Icon("cancel-01", size: 16).foregroundStyle(Theme.mutedForeground).frame(width: 32, height: 32).contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel(t("Clear", "Wissen"))
                    }
                }
                .padding(.leading, 14)
                .padding(.trailing, 6)
                .frame(height: 46)
                .background(Theme.card, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous).strokeBorder(Theme.border))
                .padding(.horizontal, 16)
                .padding(.vertical, 10)

                ScrollView {
                    LazyVStack(alignment: .leading, spacing: 0) {
                        if let error {
                            ErrorLine(text: error).padding(16)
                        } else if searched, found.isEmpty {
                            Text(t("Nothing found", "Niets gevonden"))
                                .font(.inter(16))
                                .foregroundStyle(Theme.mutedForeground)
                                .frame(maxWidth: .infinity)
                                .padding(.vertical, 48)
                        }
                        ForEach(found) { event in
                            EventLine(event: event) {
                                dismiss()
                                store.reveal(event)
                            }
                            Rectangle().fill(Theme.border).frame(height: 1).padding(.leading, 76)
                        }
                    }
                }
                .scrollDismissesKeyboard(.immediately)
            }
            .background(Theme.sidebar.ignoresSafeArea())
            .navigationTitle(t("Search", "Zoeken"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbarBackground(Theme.sidebar, for: .navigationBar)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button(t("Done", "Klaar")) { dismiss() }.fontWeight(.semibold)
                }
            }
        }
        .onAppear { if Demo.show.isEmpty { focused = true } }
        // Asked again a moment after the typing stops.
        .task(id: query) {
            let text = query.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !text.isEmpty else {
                found = []
                searched = false
                error = nil
                return
            }
            try? await Task.sleep(for: .milliseconds(280))
            guard !Task.isCancelled else { return }
            do {
                let events = try await store.search(text)
                guard !Task.isCancelled else { return }
                found = events
                error = nil
            } catch {
                guard !Task.isCancelled else { return }
                self.error = errorText(error)
            }
            searched = true
        }
    }
}

/// Invitations still to answer, soonest first (the web's sidebar list). Each can
/// be answered here, or opened to read it first.
struct InvitationsSheet: View {
    @Environment(PlanStore.self) private var store
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        let invitations = store.invitations
        NavigationStack {
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 0) {
                    if invitations.isEmpty {
                        VStack(spacing: 6) {
                            Icon("inbox", size: 26).foregroundStyle(Theme.mutedForeground)
                            Text(t("Nothing to answer", "Niets te beantwoorden"))
                                .font(.inter(16))
                                .foregroundStyle(Theme.mutedForeground)
                        }
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 48)
                    }
                    ForEach(invitations) { event in
                        VStack(alignment: .leading, spacing: 0) {
                            EventLine(event: event) {
                                dismiss()
                                store.reveal(event)
                            }
                            HStack(spacing: 8) {
                                answer(event, "accepted", t("Yes", "Ja"))
                                answer(event, "tentative", t("Maybe", "Misschien"))
                                answer(event, "declined", t("No", "Nee"))
                            }
                            .padding(.leading, 76)
                            .padding(.trailing, 16)
                            .padding(.bottom, 12)
                        }
                        Rectangle().fill(Theme.border).frame(height: 1).padding(.leading, 76)
                    }
                }
            }
            .background(Theme.sidebar.ignoresSafeArea())
            .navigationTitle(t("Invitations", "Uitnodigingen"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbarBackground(Theme.sidebar, for: .navigationBar)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button(t("Done", "Klaar")) { dismiss() }.fontWeight(.semibold)
                }
            }
        }
    }

    private func answer(_ event: PlanEvent, _ value: String, _ title: String) -> some View {
        Button {
            UIImpactFeedbackGenerator(style: .light).impactOccurred()
            withAnimation(.snappy(duration: 0.25)) { store.respond(event, value) }
        } label: {
            Text(title)
                .font(.inter(14, .medium, relativeTo: .subheadline))
                .foregroundStyle(Theme.foreground)
                .frame(maxWidth: .infinity, minHeight: 36)
                .background(Theme.card, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                .overlay(RoundedRectangle(cornerRadius: 10, style: .continuous).strokeBorder(Theme.border))
        }
        .buttonStyle(PressStyle())
    }
}

/// A new own calendar, or with `calendar` its name and colour
/// (`components/own-calendar.tsx`). The last own calendar can't be deleted.
struct OwnCalendarSheet: View {
    var calendar: PlanCalendar?

    @Environment(PlanStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    @State private var name: String
    @State private var color: String
    @State private var busy = false
    @State private var deleting = false
    @FocusState private var focused: Bool

    init(calendar: PlanCalendar?, taken: [String]) {
        self.calendar = calendar
        _name = State(initialValue: calendar?.name ?? "")
        // A new one takes the first colour not used yet.
        _color = State(initialValue: calendar?.color ?? OwnCalendarColors.all.first { !taken.contains($0) } ?? OwnCalendarColors.all[0])
    }

    private var trimmed: String { name.trimmingCharacters(in: .whitespacesAndNewlines) }

    var body: some View {
        NavigationStack {
            GroupedScreen {
                Card(footer: calendar == nil ? t("A calendar of your own, kept in Even. Only you see it.", "Een eigen agenda, bewaard in Even. Alleen jij ziet hem.") : nil) {
                    HStack(spacing: 12) {
                        Circle().fill(Color(hex: color) ?? Theme.primary).frame(width: 14, height: 14)
                        TextField("", text: $name, prompt: Text(t("Name, such as Work", "Naam, bijvoorbeeld Werk")).foregroundStyle(Theme.mutedForeground))
                            .font(.inter(17))
                            .submitLabel(.done)
                            .focused($focused)
                            .onSubmit { save() }
                    }
                    .padding(.horizontal, 16)
                    .frame(minHeight: 52)
                }

                Card(t("Colour", "Kleur")) {
                    HStack(spacing: 0) {
                        ForEach(Array(OwnCalendarColors.all.enumerated()), id: \.element) { index, swatch in
                            let on = swatch == color
                            Button {
                                UISelectionFeedbackGenerator().selectionChanged()
                                withAnimation(.snappy(duration: 0.18)) { color = swatch }
                            } label: {
                                Circle()
                                    .fill(Color(hex: swatch) ?? Theme.primary)
                                    .frame(width: 26, height: 26)
                                    .overlay { if on { Icon("tick-02", size: 15).foregroundStyle(.white) } }
                                    .padding(4)
                                    .overlay { if on { Circle().strokeBorder(Color(hex: swatch) ?? Theme.primary, lineWidth: 2) } }
                                    .frame(maxWidth: .infinity, minHeight: 56)
                                    .contentShape(Rectangle())
                            }
                            .buttonStyle(.plain)
                            .accessibilityLabel(t("Colour \(index + 1)", "Kleur \(index + 1)"))
                            .accessibilityAddTraits(on ? .isSelected : [])
                        }
                    }
                    .padding(.horizontal, 8)
                }

                if let calendar, store.ownCalendars.count > 1 {
                    Card(footer: t("Every event in this calendar goes too.", "Alle afspraken in deze agenda verdwijnen ook.")) {
                        ActionRow(icon: "delete-02", title: t("Delete calendar", "Agenda verwijderen"), destructive: true) { deleting = true }
                    }
                    .confirmationDialog(t("Delete \(calendar.name)?", "\(calendar.name) verwijderen?"), isPresented: $deleting, titleVisibility: .visible) {
                        Button(t("Delete", "Verwijderen"), role: .destructive) {
                            Task {
                                await store.deleteCalendar(calendar)
                                dismiss()
                            }
                        }
                        Button(t("Cancel", "Annuleren"), role: .cancel) {}
                    } message: {
                        Text(t("This can't be undone.", "Dit kan niet ongedaan worden gemaakt."))
                    }
                }
            }
            .navigationTitle(calendar == nil ? t("New calendar", "Nieuwe agenda") : t("Edit calendar", "Agenda wijzigen"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbarBackground(Theme.sidebar, for: .navigationBar)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button(t("Cancel", "Annuleren")) { dismiss() }.foregroundStyle(Theme.foreground)
                }
                ToolbarItem(placement: .confirmationAction) {
                    if busy {
                        ProgressView()
                    } else {
                        Button(calendar == nil ? t("Create", "Maken") : t("Save", "Bewaren")) { save() }
                            .fontWeight(.semibold)
                            .disabled(trimmed.isEmpty)
                    }
                }
            }
        }
        .onAppear { if calendar == nil, Demo.show.isEmpty { focused = true } }
    }

    private func save() {
        guard !trimmed.isEmpty, !busy else { return }
        busy = true
        Task {
            defer { busy = false }
            if await store.saveCalendar(calendar, name: String(trimmed.prefix(100)), color: color) { dismiss() }
        }
    }
}
