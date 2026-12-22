import SwiftUI

/// Everything the desktop app's settings window holds
/// (`apps/mail-web/src/components/mail-settings.tsx`), as pages on a phone:
/// the account, the organization, mail and this device.
struct SettingsView: View {
    /// A page to open at once, such as the mailboxes from an empty inbox.
    var start: Start?

    enum Start: Hashable { case mailboxes, organization }

    @Environment(MailStore.self) private var store
    @Environment(Session.self) private var session
    @Environment(Orgs.self) private var orgs
    @Environment(\.dismiss) private var dismiss
    @State private var confirmSignOut = false
    @State private var path: [Start] = []

    private var user: SessionUser { session.user ?? store.user }
    private var hasMail: Bool { store.access?.access == true }

    var body: some View {
        NavigationStack(path: $path) {
            GroupedScreen {
                Card {
                    NavigationLink { AccountPage() } label: {
                        HStack(spacing: 14) {
                            ContactAvatar(name: user.name, email: user.email, size: 46)
                            VStack(alignment: .leading, spacing: 2) {
                                Text(user.label).font(.inter(17, .medium)).foregroundStyle(Theme.foreground)
                                Text(user.email).font(.inter(13.5, relativeTo: .footnote)).foregroundStyle(Theme.mutedForeground)
                            }
                            .lineLimit(1)
                            Spacer(minLength: 8)
                            Chevron()
                        }
                        .padding(16)
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(RowPressStyle())
                }

                Card(t("Organization", "Organisatie")) {
                    if let active = orgs.active {
                        NavigationLink(value: Start.organization) {
                            Row(title: active.name, detail: active.personal ? t("Personal", "Persoonlijk") : membersText(active.memberCount)) {
                                Chevron()
                            }
                        }
                        .buttonStyle(RowPressStyle())
                    }
                    LinkRow(icon: "user-group", title: t("All organizations", "Alle organisaties"), value: "\(orgs.all.count)") { OrganizationsPage() }
                }

                if hasMail {
                    Card("Evi", footer: t("Evi is your assistant in Even: ask it anything, about your mail and your calendar too.", "Evi is je assistent in Even: vraag wat je wilt, ook over je mail en je agenda.")) {
                        LinkRow(icon: "evi", title: t("Usage", "Verbruik")) { EviUsagePage() }
                        LinkRow(icon: "mail-open-01", title: t("Reading your mail", "Je mail lezen")) { EviMailPage() }
                    }

                    Card(t("Mail", "Mail")) {
                        NavigationLink(value: Start.mailboxes) {
                            Row(icon: "mail-01", title: t("Mailboxes", "Mailboxen")) {
                                if store.accounts.contains(where: { !$0.isActive }) { Icon("alert-02", size: 16).foregroundStyle(Theme.destructive) }
                                Text("\(store.accounts.count)").font(.inter(15, relativeTo: .subheadline)).foregroundStyle(Theme.mutedForeground)
                                Chevron()
                            }
                        }
                        .buttonStyle(RowPressStyle())
                        LinkRow(icon: "signature", title: t("Signatures", "Handtekeningen")) { SignaturesPage() }
                        LinkRow(icon: "notification-03", title: t("Notifications", "Meldingen")) { NotificationsPage() }
                        LinkRow(icon: "evi", title: t("Evi in your mail", "Evi in je mail")) { AIPage() }
                        LinkRow(icon: "puzzle", title: t("Features", "Functies")) { FeaturesPage() }
                        LinkRow(icon: "user-question-01", title: "Screener") { ScreenerPage() }
                        LinkRow(icon: "sidebar-left-01", title: t("Sidebar", "Zijbalk")) { SidebarPage() }
                        LinkRow(icon: "plug-01", title: t("Connections", "Koppelingen")) { ConnectionsPage() }
                        LinkRow(icon: "security-check", title: t("Privacy", "Privacy")) { PrivacyPage() }
                    }
                }

                Card(t("This device", "Dit apparaat")) {
                    LinkRow(icon: "paint-board", title: t("Appearance", "Weergave")) { AppearancePage() }
                    if !hasMail { LinkRow(icon: "notification-03", title: t("Notifications", "Meldingen")) { NotificationsPage() } }
                }

                VStack(spacing: 14) {
                    OutlineButton(title: t("Sign out", "Uitloggen"), icon: "logout-01") { confirmSignOut = true }
                    Text("Even \(Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? "")")
                        .font(.inter(12, relativeTo: .caption))
                        .foregroundStyle(Theme.mutedForeground)
                }
            }
            .page(t("Settings", "Instellingen"))
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button(t("Done", "Klaar")) { dismiss() }.font(.inter(16, .medium))
                }
            }
            .navigationDestination(for: Start.self) { page in
                switch page {
                case .mailboxes: MailboxesPage()
                case .organization: if let active = orgs.active { OrganizationPage(organization: active) }
                }
            }
            .confirmationDialog(t("Sign out of Even?", "Uitloggen bij Even?"), isPresented: $confirmSignOut, titleVisibility: .visible) {
                Button(t("Sign out", "Uitloggen"), role: .destructive) {
                    Task {
                        await store.flush()
                        await session.signOut()
                    }
                }
                Button(t("Cancel", "Annuleren"), role: .cancel) {}
            }
        }
        .overlay(alignment: .bottom) { ToastView().environment(store) }
        .preferredColorScheme(Prefs.shared.appearance.colorScheme)
        .onAppear { if let start, path.isEmpty { path = [start] } }
    }
}

func membersText(_ count: Int) -> String {
    count == 1 ? t("1 person", "1 persoon") : t("\(count) people", "\(count) mensen")
}

// MARK: Mailboxes

/// The connected mailboxes and a way to add one (`pages/accounts.tsx`).
struct MailboxesPage: View {
    @Environment(MailStore.self) private var store

    var body: some View {
        GroupedScreen {
            if !store.accounts.isEmpty {
                Card(footer: t("Mail stays at Gmail or Outlook. Disconnecting removes it from Even only.", "Mail blijft bij Gmail of Outlook. Ontkoppelen haalt het alleen uit Even weg.")) {
                    ForEach(store.accounts) { account in
                        NavigationLink { MailboxPage(id: account.id) } label: {
                            HStack(spacing: 12) {
                                AccountDot(color: account.color, size: 12).frame(width: 24)
                                VStack(alignment: .leading, spacing: 2) {
                                    Text(account.email).font(.inter(16)).foregroundStyle(Theme.foreground).lineLimit(1)
                                    Text(account.isActive ? kindLine(account) : t("Needs reconnecting", "Opnieuw koppelen nodig"))
                                        .lineLimit(1)
                                        .font(.inter(13, relativeTo: .footnote))
                                        .foregroundStyle(account.isActive ? Theme.mutedForeground : Theme.destructive)
                                }
                                Spacer(minLength: 8)
                                Chevron()
                            }
                            .padding(.horizontal, 16)
                            .frame(minHeight: 60)
                            .contentShape(Rectangle())
                        }
                        .buttonStyle(RowPressStyle())
                    }
                }
            }
            VStack(alignment: .leading, spacing: 8) {
                Text(store.accounts.isEmpty ? t("Connect a mailbox", "Koppel een mailbox") : t("Add another", "Nog een toevoegen"))
                    .font(.inter(13, .medium, relativeTo: .footnote))
                    .foregroundStyle(Theme.mutedForeground)
                    .padding(.horizontal, 6)
                ConnectMailbox { store.present(Toast(message: t("Mailbox connected", "Mailbox gekoppeld"))) }
            }
            Card {
                NavigationLink { SharedMailboxPage() } label: {
                    Row(icon: "user-group", title: t("Shared Outlook mailbox", "Gedeelde Outlook-mailbox"), detail: t("A mailbox shared with you, such as info@.", "Een mailbox die met je gedeeld is, zoals info@.")) { Chevron() }
                }
                .buttonStyle(RowPressStyle())
                if store.accounts.contains(where: { !$0.isSplit && $0.isActive }) {
                    NavigationLink { SplitAddressPage() } label: {
                        Row(icon: "mail-01", title: t("Group address or alias", "Groepsadres of alias"), detail: t("Mail for another address that arrives in your own inbox.", "Mail voor een ander adres die in je eigen inbox binnenkomt.")) { Chevron() }
                    }
                    .buttonStyle(RowPressStyle())
                }
            }
        }
        .page(t("Mailboxes", "Mailboxen"))
        .task { await store.loadAccounts() }
    }

    /// What kind of mailbox this is, under its address.
    private func kindLine(_ account: MailAccount) -> String {
        let provider = account.provider == "gmail" ? "Gmail" : "Outlook"
        if account.isShared { return "\(provider) · \(t("Shared mailbox", "Gedeelde mailbox"))" }
        if account.isSplit, let parent = store.accounts.first(where: { $0.id == account.parentId }) {
            return t("Split off \(parent.email)", "Afgesplitst van \(parent.email)")
        }
        return provider
    }
}

/// Adds a mailbox shared with the person: they name it, then sign in as themselves.
struct SharedMailboxPage: View {
    @Environment(MailStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    @State private var address = ""
    @State private var busy = false
    @State private var error: String?

    var body: some View {
        GroupedScreen {
            VStack(alignment: .leading, spacing: 14) {
                Text(t("Enter the address of the shared mailbox. You then sign in at Microsoft with your own account and allow access to mailboxes shared with you.", "Vul het adres van de gedeelde mailbox in. Daarna log je bij Microsoft in met je eigen account en geef je toegang tot mailboxen die met je gedeeld zijn."))
                    .font(.inter(14, relativeTo: .subheadline))
                    .foregroundStyle(Theme.mutedForeground)
                Field(label: t("Email address", "E-mailadres"), text: $address, prompt: "info@example.com", keyboard: .emailAddress, content: .emailAddress, submit: .go) { Task { await add() } }
                ErrorLine(text: error)
                PrimaryButton(title: t("Continue to Microsoft", "Verder naar Microsoft"), busy: busy, disabled: trimmed.isEmpty) { Task { await add() } }
            }
            .padding(.horizontal, 6)
        }
        .page(t("Shared mailbox", "Gedeelde mailbox"))
    }

    private var trimmed: String { address.trimmingCharacters(in: .whitespacesAndNewlines) }

    private func add() async {
        guard !trimmed.isEmpty, !busy, !Demo.enabled else { return }
        error = nil
        busy = true
        defer { busy = false }
        do {
            if try await store.connect(.outlook, shared: trimmed) {
                store.present(Toast(message: t("Mailbox connected", "Mailbox gekoppeld")))
                dismiss()
            }
        } catch let failure as APIError {
            withAnimation { error = failure.message }
        } catch {
            withAnimation { self.error = errorText(error) }
        }
    }
}

/// Splits a group address or an alias off the mailbox its mail arrives in.
struct SplitAddressPage: View {
    @Environment(MailStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    @State private var address = ""
    @State private var chosen: String?
    @State private var busy = false
    @State private var error: String?

    private var mailboxes: [MailAccount] { store.accounts.filter { !$0.isSplit && $0.isActive } }
    private var mailbox: MailAccount? { mailboxes.first { $0.id == chosen } ?? mailboxes.first }
    private var trimmed: String { address.trimmingCharacters(in: .whitespacesAndNewlines) }

    var body: some View {
        GroupedScreen {
            VStack(alignment: .leading, spacing: 14) {
                Text(t("Mail that arrives on this address leaves the mailbox itself and shows on its own from now on. Nothing changes at your provider.", "Mail die op dit adres binnenkomt gaat uit de mailbox zelf en staat voortaan apart. Bij je provider verandert niets."))
                    .font(.inter(14, relativeTo: .subheadline))
                    .foregroundStyle(Theme.mutedForeground)
                Field(label: t("Email address", "E-mailadres"), text: $address, prompt: "info@example.com", keyboard: .emailAddress, content: .emailAddress, submit: .done) { Task { await split() } }
            }
            .padding(.horizontal, 6)
            if mailboxes.count > 1 {
                Card(t("Arrives in", "Komt binnen in")) {
                    ForEach(mailboxes) { account in
                        Button { chosen = account.id } label: {
                            Row(title: account.email) {
                                if mailbox?.id == account.id { Icon("tick-02", size: 18).foregroundStyle(Theme.accentText) }
                            }
                        }
                        .buttonStyle(RowPressStyle())
                        .accessibilityAddTraits(mailbox?.id == account.id ? .isSelected : [])
                    }
                }
            }
            VStack(alignment: .leading, spacing: 14) {
                ErrorLine(text: error)
                PrimaryButton(title: t("Split off", "Afsplitsen"), busy: busy, disabled: trimmed.isEmpty || mailbox == nil) { Task { await split() } }
            }
            .padding(.horizontal, 6)
        }
        .page(t("Group address or alias", "Groepsadres of alias"))
    }

    private func split() async {
        guard let mailbox, !trimmed.isEmpty, !busy, !Demo.enabled else { return }
        error = nil
        busy = true
        defer { busy = false }
        do {
            try await store.split(mailbox, address: trimmed)
            store.present(Toast(message: t("Address split off", "Adres afgesplitst")))
            dismiss()
        } catch let failure as APIError {
            withAnimation { error = failure.message }
        } catch {
            withAnimation { self.error = errorText(error) }
        }
    }
}

/// One mailbox: its colour, its notifications, its signatures, and leaving.
struct MailboxPage: View {
    let id: String

    @Environment(MailStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    @State private var confirmRemove = false
    @State private var busy = false

    var body: some View {
        GroupedScreen {
            if let account = store.account(id) {
                if !account.isActive {
                    Card(footer: t("Even lost its access, for instance after a password change. Connect it again with the same address.", "Even heeft geen toegang meer, bijvoorbeeld na een nieuw wachtwoord. Koppel opnieuw met hetzelfde adres.")) {
                        ActionRow(icon: "refresh", title: t("Connect again", "Opnieuw koppelen"), busy: busy) { Task { await reconnect(account) } }
                    }
                }
                Card(t("Colour", "Kleur"), footer: t("The dot that tells your mailboxes apart in a shared list.", "Het bolletje waaraan je je mailboxen herkent in een gedeelde lijst.")) {
                    HStack(spacing: 0) {
                        ForEach(Theme.accountColors.indices, id: \.self) { index in
                            Button { store.setColor(account, index) } label: {
                                Circle()
                                    .fill(Theme.accountColor(index))
                                    .frame(width: 26, height: 26)
                                    .overlay { if account.color == index { Icon("tick-02", size: 15).foregroundStyle(.white) } }
                                    .frame(maxWidth: .infinity, minHeight: 56)
                                    .contentShape(Rectangle())
                            }
                            .buttonStyle(.plain)
                            .accessibilityLabel(t("Colour \(index + 1)", "Kleur \(index + 1)"))
                            .accessibilityAddTraits(account.color == index ? .isSelected : [])
                        }
                    }
                    .padding(.horizontal, 8)
                }
                Card {
                    ToggleRow(
                        icon: "notification-03", title: t("Notifications", "Meldingen"),
                        detail: t("For new mail here, on all your devices.", "Voor nieuwe mail hier, op al je apparaten."),
                        isOn: Binding(get: { account.notify ?? true }, set: { store.setNotify(account, $0) })
                    )
                }
                Card(t("Signature", "Handtekening")) {
                    picker(t("New messages", "Nieuwe berichten"), selected: account.signatures?.newId) {
                        store.setSignatures(account, new: $0, reply: account.signatures?.replyId)
                    }
                    picker(t("Replies and forwards", "Antwoorden en doorsturen"), selected: account.signatures?.replyId) {
                        store.setSignatures(account, new: account.signatures?.newId, reply: $0)
                    }
                }
                Card {
                    ActionRow(icon: "delete-02", title: t("Disconnect this mailbox", "Deze mailbox ontkoppelen"), destructive: true) { confirmRemove = true }
                }
                .confirmationDialog(t("Disconnect \(account.email)?", "\(account.email) ontkoppelen?"), isPresented: $confirmRemove, titleVisibility: .visible) {
                    Button(t("Disconnect", "Ontkoppelen"), role: .destructive) {
                        Task {
                            await store.disconnect(account)
                            dismiss()
                        }
                    }
                    Button(t("Cancel", "Annuleren"), role: .cancel) {}
                } message: {
                    Text(account.isSplit
                        ? t("Mail for this address then shows in the mailbox it arrives in again.", "De mail van dit adres staat daarna weer in de mailbox waar hij binnenkomt.")
                        : t("Its mail leaves Even. Nothing changes at Gmail or Outlook.", "De mail verdwijnt uit Even. Bij Gmail of Outlook verandert er niets."))
                }
            }
        }
        .page(store.account(id)?.email ?? "")
    }

    private func picker(_ title: String, selected: String?, pick: @escaping (String?) -> Void) -> some View {
        Menu {
            Button { pick(nil) } label: { if selected == nil { Label(t("None", "Geen"), systemImage: "checkmark") } else { Text(t("None", "Geen")) } }
            ForEach(store.signatures) { signature in
                Button { pick(signature.id) } label: {
                    if selected == signature.id { Label(signature.name, systemImage: "checkmark") } else { Text(signature.name) }
                }
            }
        } label: {
            Row(title: title) {
                Text(store.signatures.first { $0.id == selected }?.name ?? t("None", "Geen"))
                    .font(.inter(15, relativeTo: .subheadline))
                    .foregroundStyle(Theme.mutedForeground)
                    .lineLimit(1)
                Icon("unfold-more", size: 16).foregroundStyle(Theme.mutedForeground)
            }
        }
        .buttonStyle(RowPressStyle())
    }

    private func reconnect(_ account: MailAccount) async {
        guard let provider = MailProvider(rawValue: account.provider) else { return }
        busy = true
        defer { busy = false }
        do {
            // A shared mailbox is asked for by its address; a split-off one comes back with its mailbox.
            if try await store.connect(provider, shared: account.isShared ? account.email : nil) {
                store.present(Toast(message: t("Connected again", "Opnieuw gekoppeld")))
            }
        } catch { store.show(error) }
    }
}

// MARK: Signatures

struct SignaturesPage: View {
    @Environment(MailStore.self) private var store

    var body: some View {
        GroupedScreen {
            if store.signatures.isEmpty {
                EmptyState(icon: "signature", title: t("No signatures yet", "Nog geen handtekeningen"), text: t("Write one and pick per mailbox where it goes.", "Schrijf er een en kies per mailbox waar die onder komt."))
                    .frame(minHeight: 240)
            } else {
                Card(footer: t("Per mailbox you choose which one goes under new mail and under replies.", "Per mailbox kies je welke onder nieuwe mail en onder antwoorden komt.")) {
                    ForEach(store.signatures) { signature in
                        LinkRow(title: signature.name, detail: plain(signature.html)) { SignaturePage(signature: signature) }
                    }
                }
            }
        }
        .page(t("Signatures", "Handtekeningen"))
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                NavigationLink { SignaturePage(signature: nil) } label: { Icon("add-01", size: 22) }
                    .accessibilityLabel(t("New signature", "Nieuwe handtekening"))
            }
        }
        .task { await store.loadSignatures() }
    }

    private func plain(_ html: String) -> String? {
        let text = html
            .replacingOccurrences(of: #"<(br|/p|/div)[^>]*>"#, with: " ", options: [.regularExpression, .caseInsensitive])
            .replacingOccurrences(of: #"<[^>]+>"#, with: "", options: .regularExpression)
            .replacingOccurrences(of: "&nbsp;", with: " ").replacingOccurrences(of: "&amp;", with: "&")
            .trimmed
        return text.isEmpty ? nil : String(text.prefix(80))
    }
}

struct SignaturePage: View {
    let signature: MailSignature?

    @Environment(MailStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    @State private var name: String
    @State private var html: String
    @State private var busy = false
    @State private var confirmDelete = false

    init(signature: MailSignature?) {
        self.signature = signature
        _name = State(initialValue: signature?.name ?? "")
        _html = State(initialValue: signature?.html ?? "")
    }

    var body: some View {
        GroupedScreen {
            Field(label: t("Name", "Naam"), text: $name, prompt: t("Work", "Werk"), capitalization: .sentences, submit: .done)
            VStack(alignment: .leading, spacing: 7) {
                Text(t("Signature", "Handtekening")).font(.inter(14, .medium, relativeTo: .subheadline)).foregroundStyle(Theme.foreground)
                RichEditor(html: $html)
            }
            if let signature {
                Card {
                    ActionRow(icon: "delete-02", title: t("Delete this signature", "Deze handtekening verwijderen"), destructive: true) { confirmDelete = true }
                }
                .confirmationDialog(t("Delete “\(signature.name)”?", "“\(signature.name)” verwijderen?"), isPresented: $confirmDelete, titleVisibility: .visible) {
                    Button(t("Delete", "Verwijderen"), role: .destructive) {
                        Task {
                            await store.deleteSignature(signature)
                            dismiss()
                        }
                    }
                    Button(t("Cancel", "Annuleren"), role: .cancel) {}
                }
            }
        }
        .page(signature == nil ? t("New signature", "Nieuwe handtekening") : t("Signature", "Handtekening"))
        .toolbar {
            ToolbarItem(placement: .confirmationAction) {
                if busy { ProgressView() } else {
                    Button(t("Save", "Bewaren")) { Task { await save() } }
                        .font(.inter(16, .medium))
                        .disabled(name.trimmed.isEmpty)
                }
            }
        }
    }

    private func save() async {
        busy = true
        defer { busy = false }
        do {
            _ = try await store.saveSignature(id: signature?.id, name: name.trimmed, html: html)
            dismiss()
        } catch { store.show(error) }
    }
}

// MARK: Preferences

private extension MailStore {
    /// A switch on one of the saved preferences.
    func preference(_ key: WritableKeyPath<MailPreferences, Bool?>, standard: Bool = true) -> Binding<Bool> {
        Binding(get: { self.preferences[keyPath: key] ?? standard }, set: { value in self.save { $0[keyPath: key] = value } })
    }
}

struct NotificationsPage: View {
    @Environment(MailStore.self) private var store

    var body: some View {
        @Bindable var prefs = Prefs.shared
        GroupedScreen {
            Card(footer: !Push.shared.allowed && prefs.notifications
                ? t("Notifications are off for Even in the phone's settings.", "Meldingen staan uit voor Even in de instellingen van je telefoon.")
                : !Push.shared.serverReady ? t("Notifications aren't set up on the server yet.", "Meldingen zijn op de server nog niet ingesteld.") : nil) {
                ToggleRow(title: t("New mail", "Nieuwe mail"), detail: t("A notification when mail arrives in your inbox.", "Een melding zodra er mail in je inbox komt."), isOn: $prefs.notifications)
                    .onChange(of: prefs.notifications) { _, on in
                        Task {
                            if on { await Push.shared.start() } else { await Push.shared.stop() }
                            await Push.shared.refresh()
                        }
                    }
                if !Push.shared.allowed, prefs.notifications {
                    ActionRow(title: t("Open the phone's settings", "Open de instellingen van je telefoon"), external: true) {
                        if let url = URL(string: UIApplication.openNotificationSettingsURLString) { UIApplication.shared.open(url) }
                    }
                }
            }
            if prefs.notifications, !store.accounts.isEmpty {
                Card(t("Per mailbox", "Per mailbox"), footer: t("Applies to all your devices.", "Geldt op al je apparaten.")) {
                    ForEach(store.accounts) { account in
                        Toggle(isOn: Binding(get: { account.notify ?? true }, set: { store.setNotify(account, $0) })) {
                            HStack(spacing: 12) {
                                AccountDot(color: account.color, size: 10).frame(width: 24)
                                Text(account.email).font(.inter(16)).foregroundStyle(Theme.foreground).lineLimit(1)
                            }
                        }
                        .tint(Theme.primary)
                        .padding(.horizontal, 16)
                        .frame(minHeight: 52)
                    }
                }
            }
        }
        .page(t("Notifications", "Meldingen"))
        .task { await Push.shared.refresh() }
    }
}

struct AIPage: View {
    @Environment(MailStore.self) private var store

    var body: some View {
        GroupedScreen {
            Card(footer: t("Evi is your assistant in Even. Evi reads mail through a language model only for what you switch on here, and nothing is kept there.", "Evi is je assistent in Even. Evi leest mail via een taalmodel alleen voor wat je hier aanzet, en daar wordt niets bewaard.")) {
                ToggleRow(title: t("Summaries", "Samenvattingen"), detail: t("A few lines above a long conversation.", "Een paar regels boven een lang gesprek."), isOn: store.preference(\.summaries))
                ToggleRow(title: t("Suggested replies", "Voorgestelde antwoorden"), detail: t("Three replies to start from.", "Drie antwoorden om mee te beginnen."), isOn: store.preference(\.replySuggestions))
                ToggleRow(title: t("Writing with Evi", "Schrijven met Evi"), detail: t("Say what you want to say; Evi writes it.", "Zeg wat je wilt zeggen; Evi schrijft het."), isOn: store.preference(\.aiWriting))
                ToggleRow(title: t("Sign-in codes", "Inlogcodes"), detail: t("A code from a mail, ready to copy.", "Een code uit een mail, klaar om te kopiëren."), isOn: store.preference(\.codes))
            }
        }
        .page(t("Evi in your mail", "Evi in je mail"))
    }
}

/// How much of the month's allowance is used: no amounts, only how far along
/// (`apps/evi-web/src/components/settings.tsx`).
struct EviUsagePage: View {
    @Environment(EviStore.self) private var evi
    @State private var usage: EviAllowance?
    @State private var failed = false

    var body: some View {
        GroupedScreen {
            HStack(spacing: 14) {
                EviFace(size: 44)
                Text(t("Evi helps you in conversations and in your mail. Every month you get an allowance; it starts again on the first.", "Evi helpt je in gesprekken en in je mail. Elke maand heb je een tegoed; op de eerste van de maand begint het opnieuw."))
                    .font(.inter(14.5, relativeTo: .subheadline))
                    .foregroundStyle(Theme.mutedForeground)
                    .fixedSize(horizontal: false, vertical: true)
            }
            .padding(.horizontal, 4)
            if let usage {
                if usage.limitMicros <= 0 {
                    Card(t("This month", "Deze maand")) {
                        Row(title: t("No limit", "Geen grens"), detail: t("You can use Evi as much as you like.", "Je kunt Evi zoveel gebruiken als je wilt."))
                    }
                } else {
                    Card(t("This month", "Deze maand"), footer: t("Starts again on \(resets(usage.resetsAt)).", "Begint opnieuw op \(resets(usage.resetsAt)).")) {
                        meter(t("Conversations with Evi", "Gesprekken met Evi"), nil, usage.spentMicros / max(usage.chatLimitMicros, 1))
                        meter(t("Evi in your mail", "Evi in je mail"), t("Summaries, writing and translating keep working when conversations are paused.", "Samenvatten, schrijven en vertalen blijven werken als je gesprekken gepauzeerd zijn."), usage.spentMicros / max(usage.limitMicros, 1))
                    }
                }
            } else if failed {
                Card { Row(title: t("Your usage could not be loaded.", "Je verbruik kon niet worden geladen.")) }
            } else {
                ProgressView().frame(maxWidth: .infinity).padding(.top, 20)
            }
        }
        .page(t("Usage", "Verbruik"))
        .task {
            do { usage = try await evi.usage() } catch { failed = true }
        }
    }

    private func resets(_ date: Date) -> String {
        let formatter = DateFormatter()
        formatter.locale = Prefs.shared.locale
        formatter.setLocalizedDateFormatFromTemplate("d MMMM")
        return formatter.string(from: date)
    }

    private func meter(_ title: String, _ detail: String?, _ part: Double) -> some View {
        let percent = Int((min(max(part, 0), 1) * 100).rounded())
        let full = percent >= 100
        return VStack(alignment: .leading, spacing: 8) {
            HStack(alignment: .firstTextBaseline) {
                Text(title).font(.inter(16)).foregroundStyle(Theme.foreground)
                Spacer(minLength: 8)
                Text(full ? t("Used up for this month", "Op voor deze maand") : t("\(percent)% used", "\(percent)% gebruikt"))
                    .font(.inter(13, relativeTo: .footnote))
                    .monospacedDigit()
                    .foregroundStyle(full ? Theme.destructive : Theme.mutedForeground)
            }
            GeometryReader { proxy in
                Capsule().fill(Theme.muted)
                    .overlay(alignment: .leading) {
                        Capsule().fill(full ? Theme.destructive : Theme.primary).frame(width: max(proxy.size.width * CGFloat(percent) / 100, percent > 0 ? 6 : 0))
                    }
            }
            .frame(height: 6)
            if let detail {
                Text(detail).font(.inter(13, relativeTo: .footnote)).foregroundStyle(Theme.mutedForeground).fixedSize(horizontal: false, vertical: true)
            }
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 14)
        .accessibilityElement(children: .combine)
    }
}

/// Which mailboxes Evi may read. Allowing keeps the mailbox's text for Evi;
/// stopping deletes it at once (`apps/mail-web/src/lib/evi-index.ts`).
struct EviMailPage: View {
    @Environment(EviStore.self) private var evi
    @Environment(MailStore.self) private var store
    @State private var mailboxes: [EviMailbox]?
    @State private var failed = false

    var body: some View {
        GroupedScreen {
            if let mailboxes {
                Card(footer: t("To answer about your mail, Evi keeps the text of a mailbox you allow. Switching it off deletes that text at once. Answers point at the mails they come from.", "Om over je mail te kunnen antwoorden bewaart Evi de tekst van een mailbox die je toestaat. Zet je het uit, dan is die tekst meteen weg. Antwoorden verwijzen naar de mails waar ze uit komen.")) {
                    if mailboxes.isEmpty {
                        Row(title: t("No mailboxes connected yet.", "Nog geen mailboxen gekoppeld."))
                    }
                    ForEach(mailboxes) { mailbox in
                        ToggleRow(title: mailbox.email, detail: progress(mailbox), isOn: Binding(get: { mailbox.enabled }, set: { set(mailbox, $0) }))
                    }
                }
            } else if failed {
                Card { Row(title: t("Could not be loaded.", "Kon niet worden geladen.")) }
            } else {
                ProgressView().frame(maxWidth: .infinity).padding(.top, 20)
            }
        }
        .page(t("Reading your mail", "Je mail lezen"))
        .task {
            // While Evi reads a mailbox, the numbers are fetched again now and then.
            while !Task.isCancelled {
                do { mailboxes = try await evi.mailboxes() } catch { failed = mailboxes == nil }
                guard mailboxes?.contains(where: { $0.enabled && $0.indexed < $0.total }) == true else { return }
                try? await Task.sleep(for: .seconds(4))
            }
        }
    }

    private func progress(_ mailbox: EviMailbox) -> String? {
        guard mailbox.enabled else { return nil }
        if mailbox.indexed >= mailbox.total { return t("Read", "Gelezen") }
        return t("Reading: \(mailbox.indexed) of \(mailbox.total)", "Bezig met lezen: \(mailbox.indexed) van \(mailbox.total)")
    }

    private func set(_ mailbox: EviMailbox, _ enabled: Bool) {
        guard let index = mailboxes?.firstIndex(where: { $0.id == mailbox.id }) else { return }
        mailboxes?[index].enabled = enabled
        if !enabled { mailboxes?[index].indexed = 0 }
        Task {
            do {
                try await evi.setReading(mailbox.accountId, enabled)
                if enabled { mailboxes = (try? await evi.mailboxes()) ?? mailboxes }
            } catch {
                mailboxes?[index].enabled = mailbox.enabled
                store.show(error)
            }
        }
    }
}

struct FeaturesPage: View {
    @Environment(MailStore.self) private var store

    var body: some View {
        GroupedScreen {
            Card(footer: t("Switching parcels, invoices or pins off also throws away what was found for them.", "Pakketjes, facturen of pins uitzetten gooit ook weg wat daarvoor gevonden is.")) {
                ToggleRow(icon: "package", title: t("Parcels", "Pakketjes"), detail: t("Shipping mail with track & trace in one place.", "Verzendmail met track & trace op één plek."), isOn: store.preference(\.parcels))
                ToggleRow(icon: "invoice-02", title: t("Invoices", "Facturen"), detail: t("What is still to pay, and what is paid.", "Wat nog betaald moet worden, en wat betaald is."), isOn: store.preference(\.invoices))
                ToggleRow(icon: "pin", title: t("Pins", "Vastpinnen"), detail: t("Keep a conversation at the top of the inbox.", "Houd een gesprek bovenaan de inbox."), isOn: store.preference(\.pins))
                if Switches.todo {
                    ToggleRow(icon: "task-add-01", title: t("Tasks", "Taken"), detail: t("Make a task in Even doen from a conversation.", "Maak van een gesprek een taak in Even doen."), isOn: store.preference(\.todos))
                }
                ToggleRow(icon: "clean", title: t("Tidy up", "Opruimen"), detail: t("Everything from one sender at once.", "Alles van één afzender in één keer."), isOn: store.preference(\.senders))
                ToggleRow(icon: "filter-mail-remove", title: t("Unsubscribe", "Uitschrijven"), detail: t("A button on newsletters to leave the list.", "Een knop op nieuwsbrieven om je uit te schrijven."), isOn: store.preference(\.unsubscribe))
            }
        }
        .page(t("Features", "Functies"))
    }
}

/// The screener: on or off, and everyone decided on so far, each with a way to
/// take the decision back (`ScreenerSettings` in `components/mail-settings.tsx`).
struct ScreenerPage: View {
    @Environment(MailStore.self) private var store
    @State private var rules: [ScreenerRule] = []

    private struct Answer: Decodable { let rules: [ScreenerRule] }

    var body: some View {
        GroupedScreen {
            Card(footer: t(
                "Whoever mailed you before you turned this on, and everyone you wrote to yourself, goes to your inbox as usual. Mail that waits doesn't notify you. Mail from someone you block is archived and marked as read, at Gmail or Outlook too; nothing is thrown away.",
                "Wie je al mailde voor je dit aanzette, en iedereen die jij zelf schreef, komt gewoon in je inbox. Mail die wacht geeft geen melding. Mail van wie je blokkeert wordt gearchiveerd en als gelezen gemarkeerd, ook bij Gmail of Outlook; er wordt niets weggegooid."
            )) {
                ToggleRow(
                    icon: "user-question-01",
                    title: t("Screen new senders first", "Nieuwe afzenders eerst screenen"),
                    detail: t("Mail from someone you don't know yet waits apart from your inbox.", "Mail van iemand die je nog niet kent wacht apart van je inbox."),
                    isOn: Binding(get: { store.screener }, set: { store.setScreener($0) })
                )
            }
            if store.screener {
                group("blocked", title: t("Blocked", "Geblokkeerd"), undo: t("Unblock", "Deblokkeren"))
                group("allowed", title: t("Let in", "Toegelaten"), undo: t("Forget", "Vergeten"))
            }
        }
        .page("Screener")
        .task(id: store.screener) { await load() }
    }

    @ViewBuilder
    private func group(_ decision: String, title: String, undo: String) -> some View {
        let list = rules.filter { $0.decision == decision }
        if !list.isEmpty {
            Card(title) {
                ForEach(list) { rule in
                    ActionRow(title: rule.email, value: undo) { forget(rule) }
                }
            }
        }
    }

    private func forget(_ rule: ScreenerRule) {
        withAnimation { rules.removeAll { $0.email == rule.email } }
        Task {
            _ = await store.decide("forget", email: rule.email, name: rule.email)
            await load()
        }
    }

    private func load() async {
        guard store.screener else { return }
        if Demo.enabled {
            if rules.isEmpty {
                rules = [
                    ScreenerRule(email: "reclame@voorbeeld.example", decision: "blocked"),
                    ScreenerRule(email: "lars@studio.example", decision: "allowed"),
                    ScreenerRule(email: "noor@example.com", decision: "allowed"),
                ]
            }
            return
        }
        if let answer: Answer = try? await API.get("/api/mail/screener/rules") { rules = answer.rules }
    }
}

struct PrivacyPage: View {
    @Environment(MailStore.self) private var store

    var body: some View {
        GroupedScreen {
            Card(footer: t("Pictures in mail tell the sender you opened it. Off, you choose per message.", "Afbeeldingen in mail vertellen de afzender dat je die hebt geopend. Uit kies je het per bericht.")) {
                ToggleRow(title: t("Always show pictures", "Afbeeldingen altijd tonen"), isOn: store.preference(\.remoteImages, standard: false))
            }
            Card {
                ActionRow(title: t("Privacy statement", "Privacyverklaring"), external: true) { UIApplication.shared.open(WebLinks.privacy) }
                ActionRow(title: t("Terms", "Voorwaarden"), external: true) { UIApplication.shared.open(WebLinks.terms) }
            }
        }
        .page(t("Privacy", "Privacy"))
    }
}

struct AppearancePage: View {
    var body: some View {
        @Bindable var prefs = Prefs.shared
        GroupedScreen {
            VStack(alignment: .leading, spacing: 8) {
                Text(t("Theme", "Thema")).font(.inter(13, .medium, relativeTo: .footnote)).foregroundStyle(Theme.mutedForeground).padding(.horizontal, 6)
                Segmented(selection: $prefs.appearance, options: [
                    (.system, t("System", "Systeem")), (.light, t("Light", "Licht")), (.dark, t("Dark", "Donker")),
                ])
            }
            VStack(alignment: .leading, spacing: 8) {
                Text(t("Language", "Taal")).font(.inter(13, .medium, relativeTo: .footnote)).foregroundStyle(Theme.mutedForeground).padding(.horizontal, 6)
                Segmented(selection: $prefs.language, options: [
                    (.system, t("System", "Systeem")), (.en, "English"), (.nl, "Nederlands"),
                ])
            }
        }
        .page(t("Appearance", "Weergave"))
    }
}

// MARK: Sidebar

/// Which places show, in which order (`components/sidebar-editor.tsx`).
struct SidebarPage: View {
    @Environment(MailStore.self) private var store

    private enum Part: CaseIterable { case main, more, hidden }

    var body: some View {
        let layout = store.layout
        List {
            section(.main, t("Shown", "Zichtbaar"), layout.main)
            section(.more, t("Under More", "Onder Meer"), layout.more)
            section(.hidden, t("Hidden", "Verborgen"), layout.hidden)
            if store.preferences.sidebar != nil {
                Section {
                    Button(t("Back to the standard order", "Terug naar de standaardvolgorde")) { store.save { $0.sidebar = nil } }
                        .font(.inter(16))
                        .foregroundStyle(Theme.accentText)
                }
            }
        }
        .environment(\.editMode, .constant(.active))
        .scrollContentBackground(.hidden)
        .background(Theme.sidebar.ignoresSafeArea())
        .page(t("Sidebar", "Zijbalk"))
    }

    private func section(_ part: Part, _ title: String, _ items: [String]) -> some View {
        Section {
            ForEach(items, id: \.self) { item in
                if let place = Place(rawValue: item) {
                    HStack(spacing: 12) {
                        Icon(place.icon, size: 20).foregroundStyle(Theme.mutedForeground)
                        Text(place.title).font(.inter(16)).foregroundStyle(Theme.foreground)
                        Spacer()
                        if place != .inbox {
                            Menu {
                                if part != .main { Button(t("Show", "Tonen")) { move(item, to: .main) } }
                                if part != .more { Button(t("Under More", "Onder Meer")) { move(item, to: .more) } }
                                if part != .hidden { Button(t("Hide", "Verbergen")) { move(item, to: .hidden) } }
                            } label: {
                                Icon("more-horizontal", size: 20).foregroundStyle(Theme.mutedForeground).frame(width: 40, height: 36)
                            }
                        }
                    }
                }
            }
            .onMove { from, to in
                var layout = store.layout
                switch part {
                case .main: layout.main.move(fromOffsets: from, toOffset: to)
                case .more: layout.more.move(fromOffsets: from, toOffset: to)
                case .hidden: layout.hidden.move(fromOffsets: from, toOffset: to)
                }
                store.save { $0.sidebar = layout }
            }
        } header: {
            Text(title).font(.inter(13, .medium, relativeTo: .footnote))
        }
    }

    private func move(_ item: String, to part: Part) {
        var layout = store.layout
        layout.main.removeAll { $0 == item }
        layout.more.removeAll { $0 == item }
        layout.hidden.removeAll { $0 == item }
        switch part {
        case .main: layout.main.append(item)
        case .more: layout.more.append(item)
        case .hidden: layout.hidden.append(item)
        }
        withAnimation { store.save { $0.sidebar = layout } }
    }
}

// MARK: Connections

/// Services mail hands things to; Moneybird for now (`connections-settings.tsx`).
struct ConnectionsPage: View {
    @Environment(MailStore.self) private var store
    @State private var busy = false
    @State private var confirmRemove = false

    private var moneybird: Connection? { store.connections.first { $0.provider == "moneybird" } }

    var body: some View {
        GroupedScreen {
            if let moneybird {
                Card("Moneybird", footer: t("An invoice in your mail goes to Moneybird's inbox with one tap.", "Een factuur in je mail gaat met één tik naar de inbox van Moneybird.")) {
                    if moneybird.status != "active" {
                        ActionRow(icon: "refresh", title: t("Connect again", "Opnieuw koppelen"), busy: busy) { Task { await connect() } }
                    } else {
                        Row(icon: "checkmark-circle-02", iconColor: Color(oklch(0.62, 0.17, 155)), title: t("Connected", "Gekoppeld"))
                        if moneybird.administrations.count > 1 {
                            Menu {
                                Button(t("Ask each time", "Elke keer vragen")) { Task { await store.setMoneybirdDefault(nil) } }
                                ForEach(moneybird.administrations) { administration in
                                    Button(administration.name) { Task { await store.setMoneybirdDefault(administration.id) } }
                                }
                            } label: {
                                Row(title: t("Administration", "Administratie")) {
                                    Text(moneybird.defaultTarget?.name ?? t("Ask each time", "Elke keer vragen"))
                                        .font(.inter(15, relativeTo: .subheadline)).foregroundStyle(Theme.mutedForeground).lineLimit(1)
                                    Icon("unfold-more", size: 16).foregroundStyle(Theme.mutedForeground)
                                }
                            }
                            .buttonStyle(RowPressStyle())
                        } else if let only = moneybird.administrations.first {
                            Row(title: t("Administration", "Administratie")) {
                                Text(only.name).font(.inter(15, relativeTo: .subheadline)).foregroundStyle(Theme.mutedForeground)
                            }
                        }
                    }
                    ActionRow(icon: "delete-02", title: t("Disconnect", "Ontkoppelen"), destructive: true) { confirmRemove = true }
                }
                .confirmationDialog(t("Disconnect Moneybird?", "Moneybird ontkoppelen?"), isPresented: $confirmRemove, titleVisibility: .visible) {
                    Button(t("Disconnect", "Ontkoppelen"), role: .destructive) { Task { await store.disconnectMoneybird() } }
                    Button(t("Cancel", "Annuleren"), role: .cancel) {}
                }
            } else if store.connectable.contains("moneybird") {
                Card("Moneybird", footer: t("An invoice in your mail goes to Moneybird's inbox with one tap.", "Een factuur in je mail gaat met één tik naar de inbox van Moneybird.")) {
                    ActionRow(icon: "plug-01", title: t("Connect Moneybird", "Moneybird koppelen"), busy: busy) { Task { await connect() } }
                }
            } else {
                EmptyState(icon: "plug-01", title: t("Nothing to connect", "Niets te koppelen"), text: t("Connections show up here once they're available.", "Koppelingen komen hier te staan zodra ze beschikbaar zijn."))
                    .frame(minHeight: 260)
            }
        }
        .page(t("Connections", "Koppelingen"))
        .task { await store.loadConnections() }
    }

    private func connect() async {
        guard !Demo.enabled else { return }
        busy = true
        defer { busy = false }
        do {
            if try await store.connectMoneybird() { store.present(Toast(message: t("Moneybird connected", "Moneybird gekoppeld"))) }
        } catch { store.show(error) }
    }
}
