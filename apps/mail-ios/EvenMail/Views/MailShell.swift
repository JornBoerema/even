import SwiftUI

/// What the composer starts from.
struct ComposeRequest: Identifiable {
    enum Mode {
        case new
        case reply(thread: MailThread, message: MailMessage, all: Bool)
        case forward(thread: MailThread, message: MailMessage)
        case draft(accountId: String, draftId: String)
    }

    let id = UUID()
    let mode: Mode
    /// A suggested reply to start from, as plain text.
    var prefill: String?
}

struct SnoozeRequest: Identifiable {
    let id = UUID()
    let thread: MailThread
}

/// Where the user is: the place, the open conversation, and the sheets on top.
@Observable
@MainActor
final class Navigator {
    var place: Place? = .inbox
    var selection: String?
    var opened: MailThread?
    var compose: ComposeRequest?
    var snoozing: SnoozeRequest?
    var settings = false
    /// The settings page to open on, when one was asked for.
    var settingsStart: SettingsView.Start?

    func openSettings(_ start: SettingsView.Start? = nil) {
        settingsStart = start
        settings = true
    }
    /// A conversation opened from a place that isn't a list of conversations,
    /// shown on top of it.
    var reading: MailThread?
    var todo: MailThread?

    var shownPlace: Place { place ?? .inbox }

    /// Which of the apps shows: Evi, mail or the calendar.
    var tab: AppTab = Navigator.firstTab

    private static var firstTab: AppTab {
        if Demo.show.hasPrefix("plan") { return .plan }
        if Demo.show.hasPrefix("evi") || Demo.show.isEmpty || Demo.show == "tabs" { return .evi }
        return .mail
    }

    /// A mail Evi pointed at, opened in the mail app on top of what shows there.
    func openMail(id: String, accountId: String, subject: String, from: String) {
        tab = .mail
        reading = MailThread(
            id: id, accountId: accountId, subject: subject, snippet: "", fromName: from, fromEmail: nil, receivedAt: Date(),
            isRead: true, isStarred: false, hasAttachments: false, messageCount: 1, to: nil
        )
    }

    /// A draft made elsewhere (Evi's), to finish in the composer.
    func compose(draft: String, accountId: String) {
        tab = .mail
        compose = ComposeRequest(mode: .draft(accountId: accountId, draftId: draft))
    }

    /// The calendar on a day ("2026-12-12…"), and the event on it when it is named.
    func openPlan(_ plan: PlanStore, day: String, event: String? = nil) {
        tab = .plan
        plan.show(day: day, event: event)
    }

    /// Acts on the open conversation or a list line. When it leaves the list, the
    /// tablet opens its neighbour, as J/K and archive do on the web; the phone
    /// goes back to the list.
    func act(_ action: ThreadAction, on thread: MailThread, store: MailStore, compact: Bool, until: Date? = nil) {
        let place = shownPlace
        let leaves = until != nil || place.leaves(action)
        var next: String?
        if leaves, !compact, selection == thread.id {
            let threads = store.list(place).threads
            if let index = threads.firstIndex(where: { $0.id == thread.id }) {
                next = index + 1 < threads.count ? threads[index + 1].id : index > 0 ? threads[index - 1].id : nil
            }
        }
        store.act(action, on: [thread], in: place, until: until)
        if leaves, reading?.id == thread.id { reading = nil }
        guard leaves, selection == thread.id || opened?.id == thread.id else { return }
        selection = next
        if next == nil { opened = nil }
    }
}

/// Signed in: checks access, loads the mail and shows the app.
struct MailRoot: View {
    @Environment(\.scenePhase) private var scenePhase
    @State private var store: MailStore
    @State private var evi: EviStore
    @State private var plan = PlanStore()
    @State private var navigator = Navigator()
    @Environment(\.horizontalSizeClass) private var sizeClass

    init(user: SessionUser) {
        _store = State(initialValue: MailStore(user: user))
        _evi = State(initialValue: EviStore(user: user))
    }

    var body: some View {
        @Bindable var navigator = navigator
        Group {
            if let access = store.access {
                if !access.access {
                    NoAccessView(access: access)
                } else if Demo.show == "places" {
                    // For `scripts/shot.sh` on a phone, where the sidebar is a screen of its own.
                    NavigationStack { SidebarView() }
                } else {
                    AppShell()
                }
            } else if let error = store.accessError {
                EmptyState(icon: "cloud-alert", title: t("Could not reach Even", "Even is niet bereikbaar"), text: error) {
                    OutlineButton(title: t("Try again", "Opnieuw proberen"), icon: "refresh") {
                        Task { await store.start() }
                    }
                    .frame(maxWidth: 220)
                }
            } else {
                ProgressView()
            }
        }
        .environment(store)
        .environment(evi)
        .environment(plan)
        .environment(navigator)
        // Above the tab bar on a phone, where it sits at the foot.
        .overlay(alignment: .bottom) { ToastView().padding(.bottom, sizeClass == .compact ? 46 : 0).environment(store) }
        .sheet(isPresented: $navigator.settings) {
            SettingsView(start: navigator.settingsStart).environment(store).environment(evi)
        }
        .task {
            evi.notify = { [store] in store.present($0) }
            evi.calendars = { [plan] in (plan.shown, plan.defaultCalendar?.key) }
            plan.notify = { [store] in store.present($0) }
            plan.connected = { [store] in await store.loadAccounts() }
            await store.start()
            guard store.access?.access == true else { return }
            async let chats: Void = evi.start()
            async let calendars: Void = plan.start()
            _ = await (chats, calendars)
        }
        .onChange(of: scenePhase) { _, phase in
            Task { await store.setActive(phase == .active) }
        }
        .onDisappear { store.stop() }
    }
}

/// Sidebar, list and reader: three columns on a tablet, a stack on a phone.
struct MailShell: View {
    @Environment(MailStore.self) private var store
    @Environment(Navigator.self) private var navigator
    @State private var compact: NavigationSplitViewColumn = .content
    @State private var visibility: NavigationSplitViewVisibility = .automatic

    var body: some View {
        @Bindable var navigator = navigator
        NavigationSplitView(columnVisibility: $visibility, preferredCompactColumn: $compact) {
            SidebarView()
                .navigationSplitViewColumnWidth(min: 240, ideal: 280, max: 320)
        } content: {
            PlaceView(place: navigator.shownPlace)
                .navigationSplitViewColumnWidth(min: 320, ideal: 380, max: 460)
        } detail: {
            if let thread = navigator.opened {
                ConversationView(thread: thread).id(thread.id)
            } else {
                EmptyState(icon: "mail-01", title: t("No conversation open", "Geen gesprek geopend"), text: t("Pick one from the list to read it here.", "Kies er een uit de lijst om het hier te lezen."))
                    .background(Theme.background)
            }
        }
        .sheet(item: $navigator.compose) { request in
            ComposeView(request: request).environment(store)
        }
        .sheet(item: $navigator.snoozing) { request in
            SnoozeSheet(thread: request.thread)
                .environment(store)
                .environment(navigator)
                .presentationDetents([.medium, .large])
        }
        .sheet(item: $navigator.todo) { thread in
            TodoSheet(thread: thread).environment(store).presentationDetents([.medium, .large])
        }
        .sheet(item: $navigator.reading) { thread in
            NavigationStack { ConversationView(thread: thread, inSheet: true) }
                .environment(store)
                .environment(navigator)
        }
        .onChange(of: navigator.place) { _, place in
            store.showing(place ?? .inbox)
        }
        .task { await Push.shared.start() }
        .task(id: Push.shared.opened) { await openTapped() }
        .onChange(of: store.unreadCount, initial: true) { _, count in Push.shared.setBadge(count) }
        .task {
            // After the first layout, as a tap would be.
            try? await Task.sleep(nanoseconds: 1_000_000_000)
            showForScreenshot()
        }
    }
}

extension MailShell {
    /// Opens the conversation a tapped notification is about: in the inbox when
    /// it is listed there, otherwise on top of whatever is showing.
    private func openTapped() async {
        guard let tapped = Push.shared.opened else { return }
        Push.shared.opened = nil
        navigator.tab = .mail
        await store.load(.inbox)
        if let thread = store.list(.inbox).threads.first(where: { $0.id == tapped.thread }) ?? store.pinned.first(where: { $0.id == tapped.thread }) {
            navigator.compose = nil
            navigator.place = .inbox
            navigator.opened = thread
            navigator.selection = thread.id
            compact = .detail
            return
        }
        // Not in the first page (or a filter hides it): the notification's own words stand in.
        navigator.reading = MailThread(
            id: tapped.thread, accountId: "", subject: tapped.subject, snippet: tapped.snippet,
            fromName: tapped.sender, fromEmail: nil, receivedAt: Date(), isRead: false, isStarred: false,
            hasAttachments: false, messageCount: 1, to: nil
        )
    }

    /// For `scripts/shot.sh`, which can't tap: `EVEN_SHOW` opens a screen of the
    /// demo. Only with made-up mail, never in a real session.
    private func showForScreenshot() {
        guard Demo.enabled, let show = ProcessInfo.processInfo.environment["EVEN_SHOW"] else { return }
        let thread = Demo.threads[2]
        let message = Demo.detail(thread.id).messages.last!
        switch show {
        case "sidebar": visibility = .all
        case "conversation":
            navigator.selection = thread.id
            navigator.opened = thread
            compact = .detail
        case "compose": navigator.compose = ComposeRequest(mode: .new)
        case "reply": navigator.compose = ComposeRequest(mode: .reply(thread: thread, message: message, all: false))
        case "ai": navigator.compose = ComposeRequest(mode: .reply(thread: thread, message: message, all: false), prefill: "ai")
        case "snooze": navigator.snoozing = SnoozeRequest(thread: thread)
        case "settings": navigator.settings = true
        case "mailboxes": navigator.openSettings(.mailboxes)
        case "organization": navigator.openSettings(.organization)
        case "select":
            store.selecting = true
            store.selected = [Demo.threads[0].id, Demo.threads[2].id]
        case "parcels": navigator.place = .parcels
        case "invoices": navigator.place = .invoices
        case "senders": navigator.place = .senders
        case "screener": navigator.place = .screener
        case "todo": navigator.todo = thread
        case "attach": navigator.compose = ComposeRequest(mode: .new, prefill: "attach")
        case "toast": store.act(.archive, on: [Demo.threads[0]], in: .inbox)
        default: break
        }
    }
}

/// The organization, the places and the mailboxes (`components/sidebar.tsx`,
/// `packages/ui/src/styles/sidebar.css`). Every row is a `list-link`: the icon
/// in one column, the words in the next, a count at the end.
struct SidebarView: View {
    @Environment(MailStore.self) private var store
    @Environment(Navigator.self) private var navigator
    @Environment(Orgs.self) private var orgs
    @Environment(\.horizontalSizeClass) private var sizeClass

    /// Where a row's content starts, and the room its rounded background keeps from the edge.
    private static let inset: CGFloat = 12
    private static let rowInsets = EdgeInsets(top: 1, leading: inset, bottom: 1, trailing: inset)

    var body: some View {
        @Bindable var navigator = navigator
        List(selection: $navigator.place) {
            OrganizationPicker()
                .padding(.top, sizeClass == .compact ? 8 : 0)
                .padding(.bottom, 12)
                .sidebarRow(insets: Self.rowInsets)

            Button { navigator.compose = ComposeRequest(mode: .new) } label: {
                HStack(spacing: 10) {
                    Icon("pencil-edit-02", size: 19)
                    Text(t("New message", "Nieuw bericht")).font(.inter(16, .medium))
                    Spacer(minLength: 0)
                }
                .foregroundStyle(Theme.foreground)
                .padding(.horizontal, 14)
                .frame(minHeight: 46)
                .background(Theme.background, in: RoundedRectangle(cornerRadius: Theme.radius, style: .continuous))
                .overlay(RoundedRectangle(cornerRadius: Theme.radius, style: .continuous).strokeBorder(Theme.border))
                .contentShape(Rectangle())
            }
            .buttonStyle(PressStyle())
            .sidebarRow(insets: Self.rowInsets)
            .padding(.bottom, 12)

            ForEach(store.mainPlaces) { place in row(place) }

            if !store.morePlaces.isEmpty {
                header(t("More", "Meer"))
                ForEach(store.morePlaces) { place in row(place) }
            }

            if store.accounts.count > 1 {
                header(t("Mailboxes", "Mailboxen"))
                mailbox(id: "", label: t("All mailboxes", "Alle mailboxen"), color: nil)
                ForEach(store.accounts) { account in
                    mailbox(id: account.id, label: account.email, color: account.color, needsReconnect: !account.isActive)
                }
            }
        }
        .listStyle(.plain)
        .environment(\.defaultMinListRowHeight, 0)
        .scrollContentBackground(.hidden)
        .background(Theme.sidebar)
        // The title is what the list's back button says on a phone.
        .navigationTitle(t("Menu", "Menu"))
        .navigationBarTitleDisplayMode(.inline)
        // On a phone the sidebar is a screen of its own and needs no bar; on a
        // tablet the bar holds the button that folds the sidebar away.
        .toolbar(sizeClass == .compact ? .hidden : .automatic, for: .navigationBar)
        .safeAreaInset(edge: .bottom, spacing: 0) { AccountBar { navigator.openSettings() } }
    }

    private func row(_ place: Place) -> some View {
        let selected = navigator.place == place
        return SidebarRow(selected: selected, count: count(place)) {
            Icon(place.icon, size: 20).foregroundStyle(selected ? Theme.accentText : Theme.mutedForeground)
        } label: {
            Text(place.title)
        }
        .tag(place)
        .sidebarRow(insets: Self.rowInsets)
    }

    private func header(_ title: String) -> some View {
        Text(title)
            .font(.inter(13, relativeTo: .footnote))
            .foregroundStyle(Theme.mutedForeground)
            .padding(.leading, 12)
            .padding(.top, 20)
            .padding(.bottom, 4)
            .frame(maxWidth: .infinity, alignment: .leading)
            .sidebarRow(insets: Self.rowInsets)
            .accessibilityAddTraits(.isHeader)
    }

    private func count(_ place: Place) -> Int {
        switch place {
        case .inbox: store.unreadCount
        case .screener: store.screenerCount
        case .snoozed: store.snoozedCount
        case .scheduled: store.scheduledCount
        default: 0
        }
    }

    private func mailbox(id: String, label: String, color: Int?, needsReconnect: Bool = false) -> some View {
        let selected = store.accountFilter == id
        return Button {
            guard store.accountFilter != id else { return }
            store.accountFilter = id
            Task { await store.load(navigator.shownPlace) }
        } label: {
            SidebarRow(selected: false, trailing: selected ? "tick-02" : nil) {
                if needsReconnect {
                    Icon("alert-02", size: 20).foregroundStyle(Theme.destructive)
                } else if let color {
                    AccountDot(color: color, size: 10)
                } else {
                    Icon("layers-01", size: 20).foregroundStyle(Theme.mutedForeground)
                }
            } label: {
                Text(label).fontWeight(selected ? .medium : .regular)
            }
        }
        .buttonStyle(.plain)
        .sidebarRow(insets: Self.rowInsets)
        .accessibilityAddTraits(selected ? .isSelected : [])
        .accessibilityHint(needsReconnect ? t("Needs reconnecting", "Opnieuw koppelen nodig") : "")
    }
}

/// Which organization's mail is showing, and the way to another
/// (`OrganizationPicker` in the web's app rail).
struct OrganizationPicker: View {
    @Environment(Orgs.self) private var orgs
    @Environment(Navigator.self) private var navigator

    var body: some View {
        Menu {
            Section(t("Organizations", "Organisaties")) {
                ForEach(orgs.all) { organization in
                    Button { orgs.choose(organization) } label: {
                        if organization.id == orgs.activeId { Label(organization.name, systemImage: "checkmark") } else { Text(organization.name) }
                    }
                }
            }
            Button { navigator.openSettings(.organization) } label: { Label(t("Manage organization", "Organisatie beheren"), systemImage: "gearshape") }
        } label: {
            HStack(spacing: 10) {
                if let active = orgs.active {
                    OrgMark(name: active.name, size: 30)
                    VStack(alignment: .leading, spacing: 0) {
                        Text(active.name)
                            .font(.inter(17, .semibold, relativeTo: .headline))
                            .tracking(-0.3)
                            .foregroundStyle(Theme.foreground)
                            .lineLimit(1)
                        Text("Even mailen")
                            .font(.inter(12.5, relativeTo: .caption))
                            .foregroundStyle(Theme.mutedForeground)
                    }
                } else {
                    Image("Brand").resizable().frame(width: 30, height: 30)
                    Text("Even mailen").font(.inter(19, .semibold, relativeTo: .title3)).tracking(-0.5).foregroundStyle(Theme.foreground)
                }
                Spacer(minLength: 4)
                Icon("unfold-more", size: 18).foregroundStyle(Theme.mutedForeground)
            }
            .padding(.horizontal, 10)
            .frame(minHeight: 52)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(t("Organization: \(orgs.active?.name ?? ""). Switch", "Organisatie: \(orgs.active?.name ?? ""). Wisselen"))
    }
}

/// One line of the sidebar: icon column, words, and a count or mark at the end.
private struct SidebarRow<Leading: View, Label: View>: View {
    let selected: Bool
    var count = 0
    var trailing: String?
    @ViewBuilder var leading: Leading
    @ViewBuilder var label: Label

    var body: some View {
        HStack(spacing: 12) {
            leading.frame(width: 22, height: 22)
            label
                .font(.inter(16, selected ? .medium : .regular))
                .foregroundStyle(Theme.foreground)
                .lineLimit(1)
            Spacer(minLength: 8)
            if count > 0 {
                Text("\(count)")
                    .font(.inter(13, relativeTo: .footnote))
                    .monospacedDigit()
                    .foregroundStyle(Theme.mutedForeground)
            }
            if let trailing { Icon(trailing, size: 18).foregroundStyle(Theme.accentText) }
        }
        .padding(.horizontal, 12)
        .frame(minHeight: 46)
        .background(selected ? Theme.accent : .clear, in: RoundedRectangle(cornerRadius: Theme.radius, style: .continuous))
        .contentShape(Rectangle())
    }
}

private extension View {
    /// A list row that draws nothing of its own: no separator, no system highlight.
    func sidebarRow(insets: EdgeInsets) -> some View {
        listRowSeparator(.hidden)
            .listRowInsets(insets)
            .listRowBackground(Color.clear)
    }
}

/// No mail for this organization: it has no plan yet (`components/paywall.tsx`),
/// or Even mailen is still by invitation (`components/access-gate.tsx`).
/// Choosing a plan and paying happen on the web, never in this app.
struct NoAccessView: View {
    let access: Access

    @Environment(MailStore.self) private var store
    @Environment(Session.self) private var session
    @Environment(Orgs.self) private var orgs
    @Environment(Navigator.self) private var navigator
    @Environment(\.scenePhase) private var scenePhase
    @State private var billing: Billing?
    @State private var checking = false

    private var needsPlan: Bool { access.needsPlan == true }
    private var manages: Bool { orgs.active?.manages ?? true }

    var body: some View {
        VStack(spacing: 0) {
            HStack {
                OrganizationPicker().frame(maxWidth: 280)
                Spacer()
                Button { navigator.openSettings() } label: {
                    Icon("settings-01", size: 22).foregroundStyle(Theme.foreground).frame(width: 44, height: 44).contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel(t("Settings", "Instellingen"))
            }
            .padding(.horizontal, 12)
            .padding(.top, 4)
            Spacer(minLength: 16)
            VStack(alignment: .leading, spacing: 0) {
                Icon(needsPlan ? "mail-01" : access.requested ? "checkmark-circle-02" : "mail-lock-01", size: 26)
                    .foregroundStyle(Theme.accentText)
                    .frame(width: 52, height: 52)
                    .background(Theme.muted, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
                    .padding(.bottom, 22)
                Text(title)
                    .font(.inter(26, .semibold, relativeTo: .title))
                    .tracking(-0.5)
                    .foregroundStyle(Theme.foreground)
                    .fixedSize(horizontal: false, vertical: true)
                Text(text)
                    .font(.inter(16))
                    .foregroundStyle(Theme.mutedForeground)
                    .fixedSize(horizontal: false, vertical: true)
                    .padding(.top, 8)
                    .padding(.bottom, 26)
                VStack(spacing: 10) {
                    if needsPlan {
                        if manages {
                            PrimaryButton(title: t("Open Even on the web", "Open Even op het web"), icon: "arrow-up-right-01") { UIApplication.shared.open(WebLinks.billing) }
                        }
                        OutlineButton(title: t("Check again", "Opnieuw controleren"), icon: "refresh", busy: checking) { Task { await check() } }
                    } else if !access.requested {
                        PrimaryButton(title: t("Request access", "Toegang aanvragen")) { Task { await store.requestAccess() } }
                    }
                    LinkButton(title: t("Sign out", "Uitloggen")) { Task { await session.signOut() } }
                }
            }
            .padding(.horizontal, 24)
            .frame(maxWidth: 460, alignment: .leading)
            Spacer(minLength: 16)
            Spacer(minLength: 0)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(Theme.background.ignoresSafeArea())
        .task { if let active = orgs.active { billing = await orgs.billing(active) } }
        // Back from the browser, where a plan may just have been chosen.
        .onChange(of: scenePhase) { _, phase in
            if phase == .active, needsPlan { Task { await check() } }
        }
    }

    private var title: String {
        if needsPlan {
            return orgs.active?.personal == false
                ? t("\(orgs.active?.name ?? "") has no plan yet", "\(orgs.active?.name ?? "") heeft nog geen abonnement")
                : t("Even mailen needs Even Pro", "Even mailen vraagt om Even Pro")
        }
        return access.requested ? t("Request sent", "Aanvraag verstuurd") : t("Even mailen is invite-only", "Even mailen is op uitnodiging")
    }

    private var text: String {
        if needsPlan {
            if !manages { return t("Ask an owner or admin of this organization to choose a plan. Your own organization may have one: switch at the top.", "Vraag een eigenaar of beheerder van deze organisatie om een abonnement te kiezen. Je eigen organisatie heeft er misschien een: wissel bovenaan.") }
            let trial = billing?.trialAvailable != false
                ? t("The first \(billing?.trialDays ?? 14) days are free. ", "De eerste \(billing?.trialDays ?? 14) dagen zijn gratis. ")
                : ""
            return trial + t("A plan is chosen on the web; this app doesn't take payments. Come back here once it's set.", "Een abonnement kies je op het web; in deze app kun je niet betalen. Kom hier terug zodra het geregeld is.")
        }
        return access.requested
            ? t("You'll get an e-mail as soon as you're let in.", "Je krijgt een e-mail zodra je toegang hebt.")
            : t("\(store.user.email) has no access yet. Ask for it and you'll hear back by e-mail.", "\(store.user.email) heeft nog geen toegang. Vraag het aan en je hoort het per e-mail.")
    }

    private func check() async {
        guard !checking, !Demo.enabled else { return }
        checking = true
        defer { checking = false }
        await store.start()
    }
}

/// The web's `Empty`: an icon, a title, a line of text and what can be done.
struct EmptyState<Actions: View>: View {
    let icon: String
    let title: String
    let text: String
    @ViewBuilder var actions: Actions

    var body: some View {
        VStack(spacing: 0) {
            Icon(icon, size: 24)
                .foregroundStyle(Theme.foreground)
                .frame(width: 44, height: 44)
                .background(Theme.muted, in: RoundedRectangle(cornerRadius: Theme.radius, style: .continuous))
                .padding(.bottom, 16)
            Text(title)
                .font(.inter(17, .medium, relativeTo: .headline))
                .foregroundStyle(Theme.foreground)
            Text(text)
                .font(.inter(14, relativeTo: .subheadline))
                .foregroundStyle(Theme.mutedForeground)
                .multilineTextAlignment(.center)
                .padding(.top, 6)
            actions.padding(.top, 20)
        }
        .padding(32)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }
}

extension EmptyState where Actions == EmptyView {
    init(icon: String, title: String, text: String) {
        self.init(icon: icon, title: title, text: text) { EmptyView() }
    }
}

/// What just happened, with a way back for moves (`sonner` toasts on the web).
struct ToastView: View {
    @Environment(MailStore.self) private var store

    var body: some View {
        if let toast = store.toast {
            HStack(spacing: 12) {
                if toast.isError { Icon("alert-02", size: 18).foregroundStyle(Theme.destructive) }
                Text(toast.message)
                    .font(.inter(14, relativeTo: .subheadline))
                    .foregroundStyle(Theme.foreground)
                    .lineLimit(3)
                Spacer(minLength: 0)
                if toast.hasUndo {
                    Button(t("Undo", "Ongedaan maken")) { store.undo(toast) }
                        .font(.inter(14, .semibold, relativeTo: .subheadline))
                        .foregroundStyle(Theme.accentText)
                }
            }
            .padding(.horizontal, 16)
            .padding(.vertical, 13)
            .background(Theme.card, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: 14, style: .continuous).strokeBorder(Theme.border))
            .shadow(color: .black.opacity(0.12), radius: 16, y: 6)
            .frame(maxWidth: 420)
            .padding(.horizontal, 16)
            .padding(.bottom, 64)
            .transition(.move(edge: .bottom).combined(with: .opacity))
            .id(toast.id)
            .accessibilityAddTraits(.isStaticText)
        }
    }
}
