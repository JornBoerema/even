import SwiftUI

/// A place's conversations (`pages/inbox.tsx`): pull to refresh, swipe to act,
/// tick several to act on them together.
struct ThreadListView: View {
    let place: Place

    @Environment(MailStore.self) private var store
    @Environment(Navigator.self) private var navigator
    @Environment(\.horizontalSizeClass) private var sizeClass
    @State private var query = ""
    @State private var results: [MailThread]?
    @State private var searching = false
    @State private var searchError: String?
    @State private var confirmEmpty = false
    @State private var emptying = false

    private var list: ThreadList { store.list(place) }
    /// Pinned conversations lead the inbox; the rest follows without them.
    private var pinned: [MailThread] { place == .inbox && results == nil ? store.pinned : [] }
    private var rows: [MailThread] {
        if let results { return results }
        let ids = Set(pinned.map(\.id))
        return pinned + list.threads.filter { !ids.contains($0.id) }
    }
    private var compact: Bool { sizeClass == .compact }
    /// The dot that names the mailbox only helps when several share the list.
    private var showsMailbox: Bool { store.accountFilter.isEmpty && store.shownAccounts.count > 1 }
    private var chosen: [MailThread] { rows.filter { store.selected.contains($0.id) } }

    var body: some View {
        @Bindable var navigator = navigator
        List(selection: $navigator.selection) {
            if store.syncFailed, results == nil {
                Notice(icon: "cloud-alert", text: t("Could not fetch new mail. Pull down to try again.", "Nieuwe mail ophalen lukte niet. Trek omlaag om het opnieuw te proberen."))
                    .listRowSeparator(.hidden)
                    .listRowBackground(Color.clear)
                    .listRowInsets(EdgeInsets(top: 4, leading: 16, bottom: 8, trailing: 16))
            }
            if place == .inbox, results == nil, store.syncing, let stored = store.syncStored, !rows.isEmpty {
                Notice(icon: "cloud-check", text: t("Fetching older mail in the background: \(stored) so far.", "Oudere mail wordt op de achtergrond opgehaald: \(stored) tot nu toe."))
                    .listRowSeparator(.hidden)
                    .listRowBackground(Color.clear)
                    .listRowInsets(EdgeInsets(top: 4, leading: 16, bottom: 8, trailing: 16))
            }
            ForEach(rows) { thread in
                ThreadRow(
                    thread: thread,
                    mailbox: showsMailbox ? store.account(thread.accountId) : nil,
                    until: list.until[thread.id],
                    pinned: pinned.contains { $0.id == thread.id },
                    ticked: store.selecting ? store.selected.contains(thread.id) : nil
                )
                .tag(thread.id)
                .listRowSeparator(.hidden)
                .listRowInsets(EdgeInsets(top: 0, leading: 8, bottom: 0, trailing: 8))
                .listRowBackground(
                    RoundedRectangle(cornerRadius: Theme.radius, style: .continuous)
                        .fill(highlighted(thread) ? Theme.accent : .clear)
                        .padding(.horizontal, 8)
                )
                .swipeActions(edge: .trailing, allowsFullSwipe: true) { if !store.selecting { trailing(thread) } }
                .swipeActions(edge: .leading, allowsFullSwipe: true) { if !store.selecting { leading(thread) } }
                .contextMenu { if !store.selecting { menu(thread) } }
            }
            if results == nil, list.cursor != nil {
                HStack { Spacer(); ProgressView(); Spacer() }
                    .listRowSeparator(.hidden)
                    .listRowBackground(Color.clear)
                    .task { await store.loadMore(place) }
            }
            // Room for the button that floats over the list's end.
            Color.clear.frame(height: 64).listRowSeparator(.hidden).listRowBackground(Color.clear)
        }
        .listStyle(.plain)
        .environment(\.defaultMinListRowHeight, 0)
        .scrollContentBackground(.hidden)
        .background(Theme.background)
        .overlay { emptiness }
        .overlay(alignment: .bottomTrailing) { if !store.selecting { ComposeButton() } }
        .safeAreaInset(edge: .bottom, spacing: 0) { if store.selecting { selectionBar } }
        .navigationTitle(store.selecting ? selectionTitle : place.title)
        .navigationBarTitleDisplayMode(store.selecting ? .inline : .large)
        .navigationBarBackButtonHidden(store.selecting)
        .searchable(text: $query, placement: .navigationBarDrawer(displayMode: .always), prompt: t("Search all mail", "Zoek in alle mail"))
        .onSubmit(of: .search) { Task { await search() } }
        .onChange(of: query) { _, text in
            if text.isEmpty {
                results = nil
                searchError = nil
            }
        }
        .refreshable { await store.refresh(place) }
        .toolbar { toolbar }
        .task(id: "\(place.rawValue)|\(store.accountFilter)") {
            store.showing(place)
            store.stopSelecting()
            query = ""
            results = nil
            await store.load(place)
        }
        .onChange(of: navigator.selection) { _, id in open(id) }
        .onDisappear { if compact, navigator.opened == nil { store.stopSelecting() } }
        .confirmationDialog(t("Empty the trash?", "Prullenbak legen?"), isPresented: $confirmEmpty, titleVisibility: .visible) {
            Button(t("Delete everything for good", "Alles definitief verwijderen"), role: .destructive) {
                Task {
                    emptying = true
                    await store.emptyTrash()
                    emptying = false
                }
            }
            Button(t("Cancel", "Annuleren"), role: .cancel) {}
        } message: {
            Text(t("Everything in the trash of your Outlook mailboxes is deleted, at Outlook too. This can't be undone.", "Alles in de prullenbak van je Outlook-mailboxen wordt verwijderd, ook bij Outlook. Dit kan niet ongedaan worden gemaakt."))
        }
    }

    private func highlighted(_ thread: MailThread) -> Bool {
        store.selecting ? store.selected.contains(thread.id) : navigator.selection == thread.id && !compact
    }

    private var selectionTitle: String {
        store.selected.isEmpty ? t("Select", "Selecteren") : t("\(store.selected.count) selected", "\(store.selected.count) geselecteerd")
    }

    @ToolbarContentBuilder
    private var toolbar: some ToolbarContent {
        if store.selecting {
            ToolbarItem(placement: .topBarLeading) {
                Button(store.selected.count == rows.count ? t("None", "Geen") : t("All", "Alles")) {
                    store.selected = store.selected.count == rows.count ? [] : Set(rows.filter { $0.draftId == nil }.map(\.id))
                }
                .font(.inter(16))
            }
            ToolbarItem(placement: .confirmationAction) {
                Button(t("Done", "Klaar")) { withAnimation(.snappy(duration: 0.2)) { store.stopSelecting() } }.font(.inter(16, .medium))
            }
        } else {
            ToolbarItem(placement: .topBarTrailing) {
                Menu {
                    if place != .drafts, !rows.isEmpty {
                        Button { withAnimation(.snappy(duration: 0.2)) { store.selecting = true } } label: {
                            Label { Text(t("Select", "Selecteren")) } icon: { Image("hi-checkmark-square-02") }
                        }
                    }
                    if store.shownAccounts.count > 1 {
                        Menu {
                            Button { filter("") } label: { mark(t("All mailboxes", "Alle mailboxen"), store.accountFilter.isEmpty) }
                            ForEach(store.shownAccounts) { account in
                                Button { filter(account.id) } label: { mark(account.email, store.accountFilter == account.id) }
                            }
                        } label: {
                            Label { Text(t("Mailbox", "Mailbox")) } icon: { Image("hi-layers-01") }
                        }
                    }
                    if place == .trash, !store.emptiableAccounts.isEmpty, !rows.isEmpty {
                        Button(role: .destructive) { confirmEmpty = true } label: {
                            Label { Text(t("Empty the trash", "Prullenbak legen")) } icon: { Image("hi-delete-04") }
                        }
                    }
                } label: {
                    if emptying { ProgressView() } else { Icon("more-horizontal", size: 22) }
                }
                .accessibilityLabel(t("More", "Meer"))
            }
        }
    }

    @ViewBuilder
    private func mark(_ title: String, _ on: Bool) -> some View {
        if on { Label(title, systemImage: "checkmark") } else { Text(title) }
    }

    private func filter(_ id: String) {
        guard store.accountFilter != id else { return }
        store.accountFilter = id
    }

    /// What can be done to everything ticked, where the compose button was.
    private var selectionBar: some View {
        let threads = chosen
        let canDelete = !threads.isEmpty && threads.allSatisfy { store.account($0.accountId)?.canDeleteForever ?? false }
        let allRead = threads.allSatisfy(\.isRead)
        let allStarred = threads.allSatisfy(\.isStarred)
        return HStack(spacing: 0) {
            ForEach(place.moveActions(canDelete: canDelete), id: \.self) { action in
                barButton(action, threads)
            }
            barButton(allRead ? .unread : .read, threads)
            barButton(allStarred ? .unstar : .star, threads)
            if place.canReportSpam { barButton(.spam, threads) }
        }
        .padding(.horizontal, 8)
        .padding(.top, 6)
        .padding(.bottom, 2)
        .background(.bar)
        .overlay(alignment: .top) { Rectangle().fill(Theme.border).frame(height: 1) }
        .transition(.move(edge: .bottom).combined(with: .opacity))
    }

    private func barButton(_ action: ThreadAction, _ threads: [MailThread]) -> some View {
        Button {
            store.act(action, on: threads, in: place)
            withAnimation(.snappy(duration: 0.2)) { store.stopSelecting() }
        } label: {
            VStack(spacing: 3) {
                Icon(action.icon, size: 21)
                Text(action.short(in: place)).font(.inter(10.5, .medium, relativeTo: .caption2)).lineLimit(1).minimumScaleFactor(0.8)
            }
            .foregroundStyle(action == .trash || action == .delete || action == .spam ? Theme.destructive : Theme.foreground)
            .frame(maxWidth: .infinity, minHeight: 50)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .disabled(threads.isEmpty)
        .opacity(threads.isEmpty ? 0.35 : 1)
        .accessibilityLabel(action.label(in: place))
    }

    @ViewBuilder
    private var emptiness: some View {
        if searching {
            ProgressView()
        } else if results != nil {
            if rows.isEmpty {
                EmptyState(icon: "search-01", title: t("Nothing found", "Niets gevonden"), text: searchError ?? t("No mail matches “\(query)”.", "Geen mail gevonden voor “\(query)”."))
            }
        } else if !list.loaded {
            if let error = list.error {
                EmptyState(icon: "cloud-alert", title: t("Could not load mail", "Mail laden lukte niet"), text: error) {
                    OutlineButton(title: t("Try again", "Opnieuw proberen"), icon: "refresh") { Task { await store.load(place) } }
                        .frame(maxWidth: 220)
                }
            } else {
                ProgressView()
            }
        } else if store.accountsLoaded, store.accounts.isEmpty {
            EmptyState(
                icon: "mail-01",
                title: t("No mailboxes yet", "Nog geen mailboxen"),
                text: t("Connect your Gmail or Outlook mailbox to see your mail here.", "Koppel je Gmail- of Outlook-mailbox om je mail hier te zien.")
            ) {
                PrimaryButton(title: t("Connect a mailbox", "Mailbox koppelen"), icon: "add-01") { navigator.openSettings(.mailboxes) }
                    .frame(maxWidth: 260)
            }
        } else if rows.isEmpty, place == .inbox, store.syncing {
            EmptyState(
                icon: "cloud-check",
                title: t("Fetching your mail", "Je mail wordt opgehaald"),
                text: store.syncStored.map { t("\($0) messages so far. The newest show first.", "\($0) berichten tot nu toe. De nieuwste komen eerst.") }
                    ?? t("This takes a moment the first time.", "Dit duurt de eerste keer even.")
            ) { ProgressView() }
        } else if rows.isEmpty {
            EmptyState(icon: place.icon, title: place == .drafts ? t("No drafts", "Geen concepten") : t("No messages", "Geen berichten"), text: emptyText)
        }
    }

    private var emptyText: String {
        switch place {
        case .inbox: t("Nothing left to read. Enjoy.", "Niets meer te lezen. Geniet ervan.")
        case .drafts: t("A message becomes a draft as soon as you start on it.", "Een bericht wordt een concept zodra je eraan begint.")
        case .snoozed: t("Snoozed conversations wait here until they return.", "Uitgestelde gesprekken wachten hier tot ze terugkomen.")
        default: t("There's nothing here", "Hier staat niets")
        }
    }

    private func open(_ id: String?) {
        guard let id, let thread = rows.first(where: { $0.id == id }) else { return }
        if store.selecting {
            // A tap ticks; nothing opens while choosing.
            navigator.selection = nil
            if thread.draftId == nil { store.toggle(thread) }
            return
        }
        if let draftId = thread.draftId {
            navigator.selection = nil
            navigator.compose = ComposeRequest(mode: .draft(accountId: thread.accountId, draftId: draftId))
            return
        }
        navigator.opened = thread
    }

    private func search() async {
        let text = query.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty else { return }
        searching = true
        searchError = nil
        do { results = try await store.search(text) } catch {
            results = []
            searchError = errorText(error)
        }
        searching = false
    }

    private func act(_ action: ThreadAction, _ thread: MailThread) {
        navigator.act(action, on: thread, store: store, compact: compact)
    }

    private func canDelete(_ thread: MailThread) -> Bool { store.account(thread.accountId)?.canDeleteForever ?? false }

    @ViewBuilder
    private func trailing(_ thread: MailThread) -> some View {
        if thread.draftId == nil {
            let moves = place.moveActions(canDelete: canDelete(thread))
            ForEach(moves, id: \.self) { action in
                Button { act(action, thread) } label: { ActionLabel(action: action, place: place) }
                    .tint(action == .trash || action == .delete ? Theme.destructive : Theme.primary)
            }
        }
    }

    @ViewBuilder
    private func leading(_ thread: MailThread) -> some View {
        if thread.draftId == nil {
            Button { act(thread.isRead ? .unread : .read, thread) } label: { ActionLabel(action: thread.isRead ? .unread : .read, place: place) }
                .tint(Color(oklch(0.55, 0.02, 260)))
            Button { act(thread.isStarred ? .unstar : .star, thread) } label: { ActionLabel(action: thread.isStarred ? .unstar : .star, place: place) }
                .tint(Theme.starred)
        }
    }

    @ViewBuilder
    private func menu(_ thread: MailThread) -> some View {
        if thread.draftId == nil {
            Button {
                withAnimation(.snappy(duration: 0.2)) {
                    store.selecting = true
                    store.selected = [thread.id]
                }
            } label: {
                Label { Text(t("Select", "Selecteren")) } icon: { Image("hi-checkmark-square-02") }
            }
            Button { act(thread.isRead ? .unread : .read, thread) } label: { ActionLabel(action: thread.isRead ? .unread : .read, place: place) }
            Button { act(thread.isStarred ? .unstar : .star, thread) } label: { ActionLabel(action: thread.isStarred ? .unstar : .star, place: place) }
            // Only conversations synced to the inbox can be pinned.
            if place == .inbox, store.pinsEnabled, !thread.id.hasPrefix("remote:") {
                let isPinned = store.pinned.contains { $0.id == thread.id }
                Button { store.pin(thread, !isPinned) } label: {
                    Label { Text(isPinned ? t("Unpin", "Losmaken") : t("Pin to top", "Bovenaan vastpinnen")) } icon: { Image(isPinned ? "hi-pin-off" : "hi-pin") }
                }
            }
            if store.todosEnabled {
                Button { navigator.todo = thread } label: {
                    Label { Text(t("Make a task", "Taak maken")) } icon: { Image("hi-task-add-01") }
                }
            }
            if place == .snoozed {
                Button { Task { await store.unsnooze(thread) } } label: {
                    Label { Text(t("Back to inbox now", "Nu terug naar inbox")) } icon: { Image("hi-alarm-clock-off") }
                }
            } else if place == .inbox {
                Button { navigator.snoozing = SnoozeRequest(thread: thread) } label: {
                    Label { Text(t("Snooze", "Uitstellen")) } icon: { Image("hi-alarm-clock") }
                }
            }
            Divider()
            ForEach(place.moveActions(canDelete: canDelete(thread)), id: \.self) { action in
                Button(role: action == .trash || action == .delete ? .destructive : nil) { act(action, thread) } label: { ActionLabel(action: action, place: place) }
            }
            if place.canReportSpam {
                Button(role: .destructive) { act(.spam, thread) } label: { ActionLabel(action: .spam, place: place) }
            }
        }
    }
}

extension ThreadAction {
    var icon: String {
        switch self {
        case .read: "mail-open-01"
        case .unread: "mail-01"
        case .archive: "archive"
        case .trash: "delete-02"
        case .star: "star"
        case .unstar: "star"
        case .inbox: "inbox"
        case .spam: "spam"
        case .delete: "delete-04"
        }
    }

    /// The words for it; moving back names where it goes (`moveLabel` on the web).
    func label(in place: Place) -> String {
        switch self {
        case .read: t("Mark as read", "Markeer als gelezen")
        case .unread: t("Mark as unread", "Markeer als ongelezen")
        case .archive: t("Archive", "Archiveren")
        case .trash: t("Move to trash", "Naar prullenbak")
        case .star: t("Star", "Ster toevoegen")
        case .unstar: t("Remove star", "Ster verwijderen")
        case .inbox: place == .spam ? t("Not spam", "Geen spam") : t("Move to inbox", "Naar inbox")
        case .spam: t("Report spam", "Spam melden")
        case .delete: t("Delete for good", "Definitief verwijderen")
        }
    }
}

extension ThreadAction {
    /// One word, under an icon in the bar that acts on a selection.
    func short(in place: Place) -> String {
        switch self {
        case .read: t("Read", "Gelezen")
        case .unread: t("Unread", "Ongelezen")
        case .archive: t("Archive", "Archief")
        case .trash: t("Trash", "Weg")
        case .star: t("Star", "Ster")
        case .unstar: t("No star", "Geen ster")
        case .inbox: place == .spam ? t("Not spam", "Geen spam") : t("Inbox", "Inbox")
        case .spam: t("Spam", "Spam")
        case .delete: t("Delete", "Wissen")
        }
    }
}

/// The round button that floats over a list: a new message.
struct ComposeButton: View {
    @Environment(Navigator.self) private var navigator

    var body: some View {
        Button { navigator.compose = ComposeRequest(mode: .new) } label: {
            Icon("pencil-edit-02", size: 24)
                .foregroundStyle(Theme.primaryForeground)
                .frame(width: 58, height: 58)
                .background(Theme.primary, in: Circle())
                .shadow(color: Theme.primary.opacity(0.35), radius: 12, y: 6)
                .shadow(color: .black.opacity(0.12), radius: 3, y: 1)
        }
        .buttonStyle(PressStyle())
        .padding(.trailing, 18)
        .padding(.bottom, 14)
        .accessibilityLabel(t("New message", "Nieuw bericht"))
    }
}

struct ActionLabel: View {
    let action: ThreadAction
    let place: Place

    var body: some View {
        Label { Text(action.label(in: place)) } icon: { Image("hi-\(action.icon)").renderingMode(.template) }
    }
}

/// A quiet line above a list when something needs saying.
struct Notice: View {
    let icon: String
    let text: String

    var body: some View {
        HStack(alignment: .top, spacing: 10) {
            Icon(icon, size: 18).foregroundStyle(Theme.mutedForeground)
            Text(text)
                .font(.inter(13, relativeTo: .footnote))
                .foregroundStyle(Theme.mutedForeground)
            Spacer(minLength: 0)
        }
        .padding(12)
        .background(Theme.muted, in: RoundedRectangle(cornerRadius: Theme.radius, style: .continuous))
    }
}

/// One conversation (`ThreadRow` in `pages/inbox.tsx`): who and when, the
/// subject, then the start of the text, each on its own line. Unread mail is
/// heavier and has a dot in the gutter; read mail steps back without fading out.
struct ThreadRow: View {
    let thread: MailThread
    /// Only set when several mailboxes share the list.
    let mailbox: MailAccount?
    /// When it comes back, in the Snoozed list.
    var until: Date?
    /// Pinned to the top of the inbox.
    var pinned = false
    /// Whether it is ticked, while several are being chosen; nil otherwise.
    var ticked: Bool?

    private var unread: Bool { !thread.isRead }

    var body: some View {
        HStack(alignment: .top, spacing: 0) {
            gutter
            VStack(alignment: .leading, spacing: 2) {
                HStack(spacing: 6) {
                    (Text(thread.who)
                        .font(.inter(16, unread ? .semibold : .regular))
                        .foregroundStyle(Theme.foreground)
                        + Text(thread.messageCount > 1 ? "  \(thread.messageCount)" : "")
                        .font(.inter(13, relativeTo: .footnote))
                        .foregroundStyle(Theme.mutedForeground))
                        .lineLimit(1)
                    Spacer(minLength: 4)
                    if pinned {
                        Icon("pin", size: 13).foregroundStyle(Theme.accentText)
                            .accessibilityLabel(t("Pinned", "Vastgepind"))
                    }
                    if thread.isStarred {
                        Icon("star-filled", size: 13).foregroundStyle(Theme.starred)
                            .accessibilityLabel(t("Starred", "Met ster"))
                    }
                    if thread.hasAttachments {
                        Icon("attachment-01", size: 13).foregroundStyle(Theme.mutedForeground)
                            .accessibilityLabel(t("Has attachment", "Heeft bijlage"))
                    }
                    Text(until.map { formatMoment($0) } ?? shortDate(thread.receivedAt))
                        .font(.inter(13, unread ? .medium : .regular, relativeTo: .footnote))
                        .monospacedDigit()
                        .foregroundStyle(until != nil || unread ? Theme.accentText : Theme.mutedForeground)
                        .layoutPriority(1)
                }
                HStack(spacing: 8) {
                    Text(thread.title)
                        .font(.inter(15, unread ? .medium : .regular, relativeTo: .subheadline))
                        .foregroundStyle(unread ? Theme.foreground : Theme.foreground.opacity(0.78))
                        .lineLimit(1)
                        .frame(maxWidth: .infinity, alignment: .leading)
                    if let mailbox {
                        AccountDot(color: mailbox.color, size: 7)
                            .accessibilityLabel(mailbox.email)
                    }
                }
                if !thread.snippet.isEmpty {
                    Text(thread.snippet)
                        .font(.inter(14.5, relativeTo: .subheadline))
                        .foregroundStyle(Theme.mutedForeground)
                        .lineLimit(1)
                }
            }
        }
        .padding(.vertical, 11)
        .padding(.trailing, 12)
        .contentShape(Rectangle())
        .accessibilityElement(children: .combine)
        .accessibilityLabel("\(unread ? t("Unread", "Ongelezen") + ": " : "")\(thread.who), \(thread.title)")
        .accessibilityAddTraits(ticked == true ? .isSelected : [])
    }

    /// The unread dot, or the tick while choosing.
    @ViewBuilder
    private var gutter: some View {
        if let ticked {
            ZStack {
                Circle().strokeBorder(ticked ? .clear : Theme.mutedForeground.opacity(0.5), lineWidth: 1.5)
                if ticked {
                    Circle().fill(Theme.primary)
                    Icon("tick-02", size: 13).foregroundStyle(Theme.primaryForeground)
                }
            }
            .frame(width: 22, height: 22)
            .frame(width: 38, height: 22)
            .transition(.scale(scale: 0.6).combined(with: .opacity))
        } else {
            Circle()
                .fill(unread ? Theme.accentText : .clear)
                .frame(width: 8, height: 8)
                .frame(width: 24, height: 22)
        }
    }
}
