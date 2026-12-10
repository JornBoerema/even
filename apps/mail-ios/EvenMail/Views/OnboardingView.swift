import SwiftUI

/// The first-run steps of a new account (`apps/app-web/src/account/pages/
/// welcome.tsx`): a mailbox, whether new senders are screened first, a name and
/// signature, alone or with a team, done.
/// Every step can be skipped.
struct OnboardingView: View {
    enum Step: Int, CaseIterable { case mailbox, screener, details, team, done }

    let user: SessionUser

    @Environment(Session.self) private var session
    @Environment(Orgs.self) private var orgs
    @State private var store: MailStore
    @State private var step: Step = .mailbox
    @State private var steps: [Step] = Step.allCases
    @State private var ready = false
    @State private var name: String
    @State private var signature = ""
    /// Nil until chosen: the screener is asked, not assumed.
    @State private var screening: Bool?
    @State private var withTeam = false
    @State private var teamName = ""
    @State private var invites = ""
    @State private var busy = false
    @State private var error: String?

    init(user: SessionUser) {
        self.user = user
        _store = State(initialValue: MailStore(user: user))
        _name = State(initialValue: user.name ?? "")
    }

    private var index: Int { steps.firstIndex(of: step) ?? 0 }

    var body: some View {
        VStack(spacing: 0) {
            header
            ScrollView {
                VStack(alignment: .leading, spacing: 0) {
                    switch step {
                    case .mailbox: mailbox
                    case .screener: screener
                    case .details: details
                    case .team: team
                    case .done: done
                    }
                }
                .padding(.horizontal, 24)
                .padding(.top, 28)
                .padding(.bottom, 24)
                .frame(maxWidth: 520, alignment: .leading)
                .frame(maxWidth: .infinity)
                .id(step)
                .transition(.asymmetric(insertion: .move(edge: .trailing).combined(with: .opacity), removal: .opacity))
            }
            .scrollDismissesKeyboard(.interactively)
            .scrollBounceBehavior(.basedOnSize)
            footer
        }
        .background(Theme.background.ignoresSafeArea())
        .environment(store)
        .overlay(alignment: .bottom) { ToastView().environment(store).padding(.bottom, 40) }
        .task { await prepare() }
    }

    // MARK: Chrome

    private var header: some View {
        HStack(spacing: 12) {
            if index > 0, step != .done {
                Button { move(to: steps[index - 1]) } label: {
                    Icon("arrow-left-01", size: 22).foregroundStyle(Theme.foreground).frame(width: 44, height: 44).contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel(t("Back", "Terug"))
            } else {
                Image("Brand").resizable().frame(width: 30, height: 30).padding(.leading, 7).frame(width: 44, height: 44)
            }
            HStack(spacing: 5) {
                ForEach(steps, id: \.self) { item in
                    Capsule()
                        .fill((steps.firstIndex(of: item) ?? 0) <= index ? Theme.primary : Theme.muted)
                        .frame(height: 4)
                }
            }
            .accessibilityLabel(t("Step \(index + 1) of \(steps.count)", "Stap \(index + 1) van \(steps.count)"))
            if step != .done {
                Button(t("Skip all", "Alles overslaan")) { Task { await finish() } }
                    .font(.inter(14, .medium, relativeTo: .subheadline))
                    .foregroundStyle(Theme.mutedForeground)
                    .frame(minHeight: 44)
            } else {
                Color.clear.frame(width: 8, height: 44)
            }
        }
        .padding(.horizontal, 12)
        .padding(.top, 4)
    }

    private var footer: some View {
        VStack(spacing: 6) {
            ErrorLine(text: error).padding(.horizontal, 4)
            if step == .mailbox, store.accounts.isEmpty {
                // Nothing to go on with yet: the mailbox buttons above are the way forward.
                OutlineButton(title: t("I'll do this later", "Dit doe ik later")) { advance() }
            } else {
                PrimaryButton(title: primaryTitle, busy: busy) { Task { await next() } }
            }
        }
        .padding(.horizontal, 24)
        .padding(.top, 10)
        .padding(.bottom, 12)
        .frame(maxWidth: 520)
        .frame(maxWidth: .infinity)
        .background(Theme.background)
    }

    private var primaryTitle: String {
        switch step {
        case .done: store.access?.access == true ? t("Open my mail", "Open mijn mail") : t("Go on", "Verder")
        case .team where withTeam: t("Make the team", "Team maken")
        default: t("Go on", "Verder")
        }
    }

    private func heading(_ title: String, _ text: String) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(title)
                .font(.inter(28, .semibold, relativeTo: .largeTitle))
                .tracking(-0.6)
                .foregroundStyle(Theme.foreground)
                .fixedSize(horizontal: false, vertical: true)
            Text(text)
                .font(.inter(16))
                .foregroundStyle(Theme.mutedForeground)
                .fixedSize(horizontal: false, vertical: true)
        }
        .padding(.bottom, 26)
    }

    // MARK: Steps

    @ViewBuilder
    private var mailbox: some View {
        heading(
            t("Connect your mailbox", "Koppel je mailbox"),
            t("Your mail stays at Gmail or Outlook. Even reads along and keeps it tidy.", "Je mail blijft bij Gmail of Outlook. Even leest mee en houdt het overzichtelijk.")
        )
        if !store.accounts.isEmpty {
            VStack(spacing: 8) {
                ForEach(store.accounts) { account in
                    HStack(spacing: 12) {
                        Icon("checkmark-circle-02", size: 22).foregroundStyle(Color(oklch(0.62, 0.17, 155)))
                        VStack(alignment: .leading, spacing: 2) {
                            Text(account.email).font(.inter(16, .medium)).foregroundStyle(Theme.foreground).lineLimit(1)
                            Text(store.syncing
                                ? (store.syncStored.map { t("Fetching your mail… \($0) so far", "Je mail wordt opgehaald… \($0) tot nu toe") } ?? t("Fetching your mail…", "Je mail wordt opgehaald…"))
                                : t("Connected", "Gekoppeld"))
                                .font(.inter(13, relativeTo: .footnote))
                                .foregroundStyle(Theme.mutedForeground)
                        }
                        Spacer(minLength: 0)
                    }
                    .padding(.horizontal, 16)
                    .frame(minHeight: 64)
                    .background(Theme.muted.opacity(0.5), in: RoundedRectangle(cornerRadius: 14, style: .continuous))
                }
            }
            .padding(.bottom, 18)
            Text(t("Another one?", "Nog een?"))
                .font(.inter(13, .medium, relativeTo: .footnote))
                .foregroundStyle(Theme.mutedForeground)
                .padding(.bottom, 8)
        }
        ConnectMailbox()
    }

    @ViewBuilder
    private var details: some View {
        heading(
            t("How should we call you?", "Hoe mogen we je noemen?"),
            t("Your name is what people see when you mail them.", "Je naam is wat mensen zien als je ze mailt.")
        )
        VStack(alignment: .leading, spacing: 18) {
            Field(label: t("Your name", "Je naam"), text: $name, content: .name, capitalization: .words, submit: .done)
            if !store.accounts.isEmpty, store.signatures.isEmpty {
                VStack(alignment: .leading, spacing: 7) {
                    Text(t("Signature", "Handtekening"))
                        .font(.inter(14, .medium, relativeTo: .subheadline))
                        .foregroundStyle(Theme.foreground)
                    TextEditor(text: $signature)
                        .font(.inter(16))
                        .foregroundStyle(Theme.foreground)
                        .scrollContentBackground(.hidden)
                        .frame(minHeight: 110)
                        .padding(.horizontal, 10)
                        .padding(.vertical, 6)
                        .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous).strokeBorder(Theme.input))
                    Text(t("Goes under every message you write. You can change it later.", "Komt onder elk bericht dat je schrijft. Je kunt het later aanpassen."))
                        .font(.inter(12.5, relativeTo: .caption))
                        .foregroundStyle(Theme.mutedForeground)
                }
            }
        }
    }

    @ViewBuilder
    private var screener: some View {
        heading(
            t("Who gets into your inbox?", "Wie mag in je inbox?"),
            t("Mail from someone you don't know yet can wait apart first, until you choose: let them in or block them. You can change this later in the settings.", "Mail van iemand die je nog niet kent kan eerst apart wachten, tot jij kiest: toelaten of blokkeren. Later aan te passen in de instellingen.")
        )
        VStack(spacing: 10) {
            choice(icon: "user-question-01", title: t("Screen new senders first", "Nieuwe afzenders eerst screenen"), text: t("Whoever mailed you before comes in as usual.", "Wie je al mailde komt gewoon binnen."), selected: screening == true) { screening = true }
            choice(icon: "inbox", title: t("Everything in my inbox", "Alles in mijn inbox"), text: t("Everyone goes straight to your inbox.", "Iedereen komt meteen in je inbox."), selected: screening == false) { screening = false }
        }
    }

    @ViewBuilder
    private var team: some View {
        heading(
            t("Alone or with a team?", "Alleen of met een team?"),
            t("A team gets its own organization: its own mailboxes, lists and one invoice.", "Een team krijgt een eigen organisatie: eigen mailboxen, lijsten en één factuur.")
        )
        VStack(spacing: 10) {
            choice(icon: "user", title: t("Just me", "Alleen ik"), text: t("You can always add a team later.", "Een team toevoegen kan altijd later."), selected: !withTeam) { withTeam = false }
            choice(icon: "user-group", title: t("With a team", "Met een team"), text: t("Invite colleagues to work together.", "Nodig collega's uit om samen te werken."), selected: withTeam) { withTeam = true }
        }
        if withTeam {
            VStack(alignment: .leading, spacing: 18) {
                Field(label: t("Name of the team", "Naam van het team"), text: $teamName, prompt: t("Your company", "Je bedrijf"), capitalization: .words)
                Field(label: t("Invite by e-mail", "Uitnodigen per e-mail"), text: $invites, prompt: t("anna@company.com, tom@company.com", "anna@bedrijf.nl, tom@bedrijf.nl"), keyboard: .emailAddress, submit: .done)
            }
            .padding(.top, 22)
            .transition(.opacity)
        }
    }

    private func choice(icon: String, title: String, text: String, selected: Bool, pick: @escaping () -> Void) -> some View {
        Button { withAnimation(.snappy(duration: 0.2)) { pick() } } label: {
            HStack(spacing: 14) {
                Icon(icon, size: 22).foregroundStyle(selected ? Theme.accentText : Theme.mutedForeground)
                VStack(alignment: .leading, spacing: 2) {
                    Text(title).font(.inter(16, .medium)).foregroundStyle(Theme.foreground)
                    Text(text).font(.inter(13, relativeTo: .footnote)).foregroundStyle(Theme.mutedForeground)
                }
                Spacer(minLength: 8)
                Icon(selected ? "checkmark-circle-02" : "square", size: 20)
                    .foregroundStyle(selected ? Theme.accentText : .clear)
            }
            .padding(.horizontal, 16)
            .frame(minHeight: 68)
            .background(Theme.card, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: 14, style: .continuous).strokeBorder(selected ? Theme.accentText : Theme.border, lineWidth: selected ? 1.5 : 1))
            .contentShape(Rectangle())
        }
        .buttonStyle(PressStyle())
        .accessibilityAddTraits(selected ? .isSelected : [])
    }

    @ViewBuilder
    private var done: some View {
        let access = store.access
        let first = name.trimmed.split(separator: " ").first.map(String.init)
        heading(
            first.map { t("You're set, \($0)", "Je bent er klaar voor, \($0)") } ?? t("You're set", "Je bent er klaar voor"),
            doneText(access)
        )
        VStack(alignment: .leading, spacing: 14) {
            tip("archive", t("Swipe left to archive", "Veeg naar links om te archiveren"), t("Right marks it read or starred.", "Naar rechts markeert als gelezen of geeft een ster."))
            tip("alarm-clock", t("Snooze what can wait", "Stel uit wat kan wachten"), t("It comes back when you want it.", "Het komt terug wanneer jij het wilt."))
            tip("evi", t("Evi sums up long mail", "Evi vat lange mail samen"), t("And suggests three replies to start from.", "En stelt drie antwoorden voor om mee te beginnen."))
        }
    }

    private func doneText(_ access: Access?) -> String {
        if access?.access == false {
            return access?.needsPlan == true
                ? t("Even mailen starts with 14 days free. You choose a plan on the web; nothing is charged in this app.", "Even mailen begint met 14 dagen gratis. Een abonnement kies je op het web; in deze app wordt niets afgerekend.")
                : t("Even mailen is by invitation for now. Ask for access and you'll hear by e-mail.", "Even mailen is voorlopig op uitnodiging. Vraag toegang aan en je hoort het per e-mail.")
        }
        return store.accounts.isEmpty
            ? t("You can connect a mailbox whenever you like, in the settings.", "Een mailbox koppelen kan wanneer je wilt, bij de instellingen.")
            : t("Your mail is coming in. The last year follows in the background.", "Je mail komt binnen. Het laatste jaar volgt op de achtergrond.")
    }

    private func tip(_ icon: String, _ title: String, _ text: String) -> some View {
        HStack(alignment: .top, spacing: 14) {
            Icon(icon, size: 20)
                .foregroundStyle(Theme.accentText)
                .frame(width: 40, height: 40)
                .background(Theme.muted, in: RoundedRectangle(cornerRadius: 11, style: .continuous))
            VStack(alignment: .leading, spacing: 2) {
                Text(title).font(.inter(16, .medium)).foregroundStyle(Theme.foreground)
                Text(text).font(.inter(14, relativeTo: .subheadline)).foregroundStyle(Theme.mutedForeground)
            }
        }
    }

    // MARK: Doing

    private func prepare() async {
        guard !ready else { return }
        ready = true
        if Demo.enabled {
            store.access = Access(access: true, requested: false)
            if let wanted = ["welcome-screener": Step.screener, "welcome-details": .details, "welcome-team": .team, "welcome-done": .done][ProcessInfo.processInfo.environment["EVEN_STEP"] ?? ""] { step = wanted }
            return
        }
        await store.checkAccess()
        if store.access?.access != false {
            await store.loadAccounts()
            await store.loadSignatures()
        }
        var list = Step.allCases
        // Without access there is no mailbox to connect yet.
        if store.access?.access == false { list.removeAll { $0 == .mailbox || $0 == .screener } }
        // Someone invited into a team already has one.
        if orgs.all.contains(where: { !$0.personal }) { list.removeAll { $0 == .team } }
        steps = list
        if !list.contains(step) { step = list.first ?? .done }
    }

    private func move(to next: Step) {
        error = nil
        withAnimation(.snappy(duration: 0.28)) { step = next }
    }

    private func advance() {
        move(to: index + 1 < steps.count ? steps[index + 1] : .done)
    }

    private struct NameChange: Encodable { let name: String }
    private struct ScreenerChoice: Encodable { let screener: Bool }

    private func next() async {
        error = nil
        guard !Demo.enabled else { return step == .done ? session.finishedOnboarding() : advance() }
        busy = true
        defer { busy = false }
        do {
            switch step {
            case .mailbox:
                break
            case .screener:
                guard let screening else { throw APIError(message: t("Choose one of the two.", "Kies een van de twee."), status: 0) }
                try await API.run("/api/mail/preferences", ScreenerChoice(screener: screening), method: "PATCH")
            case .details:
                let wanted = name.trimmed
                if !wanted.isEmpty, wanted != user.name {
                    try await API.run("/api/auth/update-user", NameChange(name: wanted))
                    await session.refresh()
                }
                let text = signature.trimmed
                if !text.isEmpty, store.signatures.isEmpty {
                    let made = try await store.saveSignature(id: nil, name: t("Standard", "Standaard"), html: signatureHTML(text))
                    for account in store.accounts { store.setSignatures(account, new: made.id, reply: made.id) }
                }
            case .team:
                if withTeam {
                    let wanted = teamName.trimmed
                    guard !wanted.isEmpty else { throw APIError(message: t("Give the team a name.", "Geef het team een naam."), status: 0) }
                    let id = try await orgs.create(name: wanted)
                    var failed: [String] = []
                    for address in invites.split(whereSeparator: { ", ;\n".contains($0) }).map({ String($0).lowercased() }) where address.contains("@") {
                        do { try await orgs.invite(address, role: "member", to: id) } catch { failed.append(address) }
                    }
                    if !failed.isEmpty {
                        store.present(Toast(message: t("Could not invite \(failed.joined(separator: ", ")). Try again in the settings.", "Uitnodigen van \(failed.joined(separator: ", ")) lukte niet. Probeer het opnieuw bij de instellingen."), isError: true))
                    }
                }
            case .done:
                await finish()
                return
            }
            advance()
        } catch {
            withAnimation { self.error = errorText(error) }
        }
    }

    /// Done, or skipped: either way the steps don't come back.
    private func finish() async {
        if !Demo.enabled { try? await API.run("/api/onboarding/done") }
        store.stop()
        session.finishedOnboarding()
    }
}

/// Plain lines as the HTML a signature is kept in.
func signatureHTML(_ text: String) -> String {
    let lines = text.split(separator: "\n", omittingEmptySubsequences: false).map { EmailDocument.escape(String($0)) }
    return "<p>\(lines.joined(separator: "<br>"))</p>"
}
