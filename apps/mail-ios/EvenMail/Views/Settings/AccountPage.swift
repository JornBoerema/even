import SwiftUI

/// The account itself (`apps/app-web/src/account/pages/account.tsx`): name,
/// address, password, the second step, the devices signed in, and deleting it.
struct AccountPage: View {
    @Environment(Session.self) private var session
    @Environment(MailStore.self) private var store
    @State private var name = ""
    @State private var savingName = false
    @State private var methods: [Method] = []

    struct Method: Decodable, Identifiable {
        let id: String
        let providerId: String
    }

    private struct NameChange: Encodable { let name: String }

    private var user: SessionUser { session.user ?? store.user }
    private var hasPassword: Bool { methods.isEmpty || methods.contains { $0.providerId == "credential" } }

    var body: some View {
        GroupedScreen {
            VStack(alignment: .leading, spacing: 12) {
                Field(label: t("Name", "Naam"), text: $name, content: .name, capitalization: .words, submit: .done) { Task { await saveName() } }
                if name.trimmed != (user.name ?? ""), !name.trimmed.isEmpty {
                    PrimaryButton(title: t("Save name", "Naam bewaren"), busy: savingName) { Task { await saveName() } }
                        .transition(.opacity)
                }
            }
            .animation(.snappy(duration: 0.2), value: name)

            Card(t("Signing in", "Inloggen")) {
                LinkRow(icon: "at", title: t("E-mail address", "E-mailadres"), value: user.email) { EmailPage() }
                if hasPassword {
                    LinkRow(icon: "security-check", title: t("Password", "Wachtwoord")) { PasswordPage() }
                    LinkRow(icon: "view-off-slash", title: t("Two-step sign-in", "Inloggen in twee stappen"), value: user.twoFactorEnabled == true ? t("On", "Aan") : t("Off", "Uit")) { TwoFactorPage() }
                } else {
                    ActionRow(icon: "security-check", title: t("Set a password", "Wachtwoord instellen"), detail: t("We mail you a link to set one.", "We mailen je een link om er een in te stellen.")) {
                        Task {
                            if await session.requestReset(email: user.email) {
                                store.present(Toast(message: t("The link is on its way to \(user.email)", "De link is onderweg naar \(user.email)")))
                            }
                        }
                    }
                }
                if methods.contains(where: { $0.providerId != "credential" }) {
                    Row(icon: "link-01", title: t("Also signs in with", "Logt ook in met")) {
                        Text(methods.compactMap { ["google": "Google", "microsoft": "Microsoft", "apple": "Apple"][$0.providerId] }.joined(separator: ", "))
                            .font(.inter(15, relativeTo: .subheadline)).foregroundStyle(Theme.mutedForeground)
                    }
                }
            }

            Card {
                LinkRow(icon: "computer", title: t("Devices", "Apparaten"), detail: t("Where this account is signed in.", "Waar dit account is ingelogd.")) { DevicesPage() }
            }

            Card(footer: t("Passkeys and linking Google, Microsoft or Apple are set up on the account site.", "Passkeys en het koppelen van Google, Microsoft of Apple stel je in op de accountsite.")) {
                ActionRow(icon: "user-circle", title: t("Account site", "Accountsite"), external: true) { UIApplication.shared.open(WebLinks.account) }
            }

            Card {
                LinkRow(icon: "delete-02", title: t("Delete account", "Account verwijderen")) { DeleteAccountPage(hasPassword: hasPassword) }
            }
        }
        .page(t("Account", "Account"))
        .task {
            name = user.name ?? ""
            guard !Demo.enabled else { return }
            if let list: [Method] = try? await API.get("/api/auth/list-accounts") { methods = list }
        }
    }

    private func saveName() async {
        let wanted = name.trimmed
        guard !wanted.isEmpty, wanted != user.name, !Demo.enabled else { return }
        savingName = true
        defer { savingName = false }
        do {
            try await API.run("/api/auth/update-user", NameChange(name: wanted))
            await session.refresh()
            store.present(Toast(message: t("Name saved", "Naam bewaard")))
        } catch { store.show(error) }
    }
}

/// Better Auth's own words for what went wrong, in ours.
func authErrorText(_ error: Error) -> String {
    switch (error as? APIError)?.code {
    case "INVALID_PASSWORD": t("That password isn't right.", "Dat wachtwoord klopt niet.")
    case "INVALID_CODE": t("That code isn't right.", "Die code klopt niet.")
    case "SESSION_NOT_FRESH", "SESSION_EXPIRED": t("For this, sign out and in again first: it asks for a recent sign-in.", "Log hiervoor eerst uit en weer in: dit vraagt om een recente inlog.")
    case "PASSWORD_TOO_SHORT": t("Use at least 8 characters.", "Gebruik minstens 8 tekens.")
    case "USER_ALREADY_EXISTS", "COULDNT_UPDATE_YOUR_EMAIL": t("That address can't be used.", "Dat adres kan niet gebruikt worden.")
    default: errorText(error)
    }
}

private struct EmailPage: View {
    @Environment(Session.self) private var session
    @Environment(MailStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    @State private var email = ""
    @State private var busy = false
    @State private var error: String?

    private struct Change: Encodable {
        let newEmail: String
        let callbackURL: String
    }

    var body: some View {
        GroupedScreen {
            Text(t("You sign in with \(session.user?.email ?? ""). A new address only counts once you open the link we mail to it.", "Je logt in met \(session.user?.email ?? ""). Een nieuw adres telt pas als je de link opent die we ernaartoe mailen."))
                .font(.inter(15, relativeTo: .subheadline))
                .foregroundStyle(Theme.mutedForeground)
            Field(label: t("New e-mail address", "Nieuw e-mailadres"), text: $email, keyboard: .emailAddress, content: .emailAddress, submit: .go) { Task { await save() } }
            ErrorLine(text: error)
            PrimaryButton(title: t("Mail me the link", "Mail me de link"), busy: busy, disabled: !email.contains("@")) { Task { await save() } }
        }
        .page(t("E-mail address", "E-mailadres"))
    }

    private func save() async {
        guard email.contains("@") else { return }
        busy = true
        defer { busy = false }
        do {
            try await API.run("/api/auth/change-email", Change(newEmail: email.trimmed.lowercased(), callbackURL: WebLinks.account.absoluteString))
            store.present(Toast(message: t("Check your mail to confirm the new address", "Check je mail om het nieuwe adres te bevestigen")))
            dismiss()
        } catch { withAnimation { self.error = authErrorText(error) } }
    }
}

private struct PasswordPage: View {
    @Environment(Session.self) private var session
    @Environment(MailStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    @State private var current = ""
    @State private var new = ""
    @State private var busy = false
    @State private var error: String?

    private struct Change: Encodable {
        let currentPassword: String
        let newPassword: String
        let revokeOtherSessions = true
    }

    var body: some View {
        GroupedScreen {
            Field(label: t("Current password", "Huidig wachtwoord"), text: $current, secure: true, content: .password)
            Field(label: t("New password", "Nieuw wachtwoord"), text: $new, prompt: t("At least 8 characters", "Minstens 8 tekens"), secure: true, content: .newPassword, submit: .go) { Task { await save() } }
            ErrorLine(text: error)
            PrimaryButton(title: t("Change password", "Wachtwoord wijzigen"), busy: busy, disabled: current.isEmpty || new.count < 8) { Task { await save() } }
            Text(t("Your other devices are signed out.", "Je andere apparaten worden uitgelogd."))
                .font(.inter(13, relativeTo: .footnote))
                .foregroundStyle(Theme.mutedForeground)
        }
        .page(t("Password", "Wachtwoord"))
    }

    private func save() async {
        guard !current.isEmpty, new.count >= 8 else { return }
        busy = true
        defer { busy = false }
        do {
            let (_, response) = try await API.send(API.request("/api/auth/change-password", method: "POST", body: Change(currentPassword: current, newPassword: new)))
            // The old session went with the old password; the answer carries the new one.
            session.keepToken(from: response)
            await session.refresh()
            store.present(Toast(message: t("Password changed", "Wachtwoord gewijzigd")))
            dismiss()
        } catch { withAnimation { self.error = authErrorText(error) } }
    }
}

/// A code from an authenticator app on top of the password.
private struct TwoFactorPage: View {
    @Environment(Session.self) private var session
    @Environment(MailStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    @State private var password = ""
    @State private var setup: Setup?
    @State private var code = ""
    @State private var busy = false
    @State private var error: String?
    @State private var copied = false

    private struct Password: Encodable { let password: String }
    private struct Code: Encodable { let code: String }
    private struct Setup: Decodable {
        let totpURI: String
        let backupCodes: [String]
    }

    private var enabled: Bool { session.user?.twoFactorEnabled == true }

    /// The key inside the `otpauth://` address, for typing over by hand.
    private var secret: String? {
        guard let setup else { return nil }
        return URLComponents(string: setup.totpURI)?.queryItems?.first { $0.name == "secret" }?.value
    }

    var body: some View {
        GroupedScreen {
            if let setup {
                Text(t("Add Even to your authenticator app, then fill in the code it shows.", "Voeg Even toe aan je authenticator-app en vul daarna de code in die de app toont."))
                    .font(.inter(15, relativeTo: .subheadline)).foregroundStyle(Theme.mutedForeground)
                Card {
                    ActionRow(icon: "arrow-up-right-01", title: t("Open in my authenticator app", "Open in mijn authenticator-app")) {
                        if let url = URL(string: setup.totpURI) { UIApplication.shared.open(url) }
                    }
                    if let secret {
                        ActionRow(icon: copied ? "tick-02" : "copy-01", title: t("Copy the key", "Kopieer de sleutel"), detail: secret) {
                            UIPasteboard.general.string = secret
                            copied = true
                        }
                    }
                }
                Card(t("Backup codes", "Back-upcodes"), footer: t("Keep these somewhere safe. Each one signs you in once when your phone isn't around.", "Bewaar deze op een veilige plek. Met elke code log je één keer in als je telefoon niet in de buurt is.")) {
                    Text(setup.backupCodes.joined(separator: "\n"))
                        .font(.system(size: 15, design: .monospaced))
                        .foregroundStyle(Theme.foreground)
                        .textSelection(.enabled)
                        .padding(16)
                    ActionRow(icon: "copy-01", title: t("Copy all", "Alles kopiëren")) { UIPasteboard.general.string = setup.backupCodes.joined(separator: "\n") }
                }
                Field(label: t("Code from the app", "Code uit de app"), text: $code, prompt: "123456", keyboard: .numberPad, content: .oneTimeCode, submit: .go) { Task { await confirm() } }
                ErrorLine(text: error)
                PrimaryButton(title: t("Switch on", "Aanzetten"), busy: busy, disabled: code.trimmed.count < 6) { Task { await confirm() } }
            } else {
                Text(enabled
                    ? t("Signing in asks for a code from your authenticator app. Fill in your password to switch it off.", "Inloggen vraagt om een code uit je authenticator-app. Vul je wachtwoord in om het uit te zetten.")
                    : t("On top of your password, signing in asks for a code from an authenticator app. Fill in your password to begin.", "Naast je wachtwoord vraagt inloggen dan om een code uit een authenticator-app. Vul je wachtwoord in om te beginnen."))
                    .font(.inter(15, relativeTo: .subheadline)).foregroundStyle(Theme.mutedForeground)
                Field(label: t("Password", "Wachtwoord"), text: $password, secure: true, content: .password, submit: .go) { Task { await start() } }
                ErrorLine(text: error)
                if enabled {
                    OutlineButton(title: t("Switch off", "Uitzetten"), busy: busy, destructive: true) { Task { await start() } }
                } else {
                    PrimaryButton(title: t("Go on", "Verder"), busy: busy, disabled: password.isEmpty) { Task { await start() } }
                }
            }
        }
        .page(t("Two-step sign-in", "Inloggen in twee stappen"))
    }

    private func start() async {
        guard !password.isEmpty else { return }
        busy = true
        error = nil
        defer { busy = false }
        do {
            if enabled {
                let (_, response) = try await API.send(API.request("/api/auth/two-factor/disable", method: "POST", body: Password(password: password)))
                session.keepToken(from: response)
                await session.refresh()
                store.present(Toast(message: t("Two-step sign-in is off", "Inloggen in twee stappen staat uit")))
                dismiss()
            } else {
                let made: Setup = try await API.post("/api/auth/two-factor/enable", Password(password: password))
                withAnimation { setup = made }
            }
        } catch { withAnimation { self.error = authErrorText(error) } }
    }

    private func confirm() async {
        busy = true
        error = nil
        defer { busy = false }
        do {
            let (_, response) = try await API.send(API.request("/api/auth/two-factor/verify-totp", method: "POST", body: Code(code: code.trimmed)))
            session.keepToken(from: response)
            await session.refresh()
            store.present(Toast(message: t("Two-step sign-in is on", "Inloggen in twee stappen staat aan")))
            dismiss()
        } catch { withAnimation { self.error = authErrorText(error) } }
    }
}

private struct DevicesPage: View {
    @Environment(Session.self) private var session
    @Environment(MailStore.self) private var store
    @State private var devices: [Device]?
    @State private var error: String?

    struct Device: Decodable, Identifiable {
        let id: String
        let token: String
        let userAgent: String?
        let updatedAt: Date?

        /// "iPhone", "Safari on Mac": enough to recognise it by.
        var name: String {
            let agent = userAgent ?? ""
            if agent.contains("EvenMail") || agent.contains("CFNetwork") { return t("Even mailen on iPhone or iPad", "Even mailen op iPhone of iPad") }
            let system = agent.contains("iPhone") ? "iPhone" : agent.contains("iPad") ? "iPad" : agent.contains("Mac OS") ? "Mac" : agent.contains("Windows") ? "Windows" : agent.contains("Android") ? "Android" : agent.contains("Linux") ? "Linux" : nil
            let browser = agent.contains("Tauri") || agent.contains("Even/") ? "Even" : agent.contains("Edg/") ? "Edge" : agent.contains("Firefox/") ? "Firefox" : agent.contains("Chrome/") ? "Chrome" : agent.contains("Safari/") ? "Safari" : nil
            switch (browser, system) {
            case let (browser?, system?): return t("\(browser) on \(system)", "\(browser) op \(system)")
            case let (browser?, nil): return browser
            case let (nil, system?): return system
            default: return t("Unknown device", "Onbekend apparaat")
            }
        }
    }

    private struct Revoke: Encodable { let token: String }

    var body: some View {
        GroupedScreen {
            if let devices {
                Card(footer: t("Signing a device out takes effect at once.", "Een apparaat uitloggen werkt meteen.")) {
                    ForEach(devices) { device in
                        let this = device.token == session.token
                        Row(icon: "computer", title: device.name, detail: this ? t("This device", "Dit apparaat") : device.updatedAt.map { t("Last used \(shortDate($0))", "Laatst gebruikt \(shortDate($0))") }) {
                            if !this {
                                Button(t("Sign out", "Uitloggen")) { Task { await revoke(device) } }
                                    .font(.inter(14, .medium, relativeTo: .subheadline))
                                    .foregroundStyle(Theme.destructive)
                                    .buttonStyle(.plain)
                            }
                        }
                    }
                }
                if devices.count > 1 {
                    OutlineButton(title: t("Sign out everywhere else", "Overal elders uitloggen"), icon: "logout-01") { Task { await revokeOthers() } }
                }
            } else if let error {
                EmptyState(icon: "computer", title: t("Could not show the devices", "De apparaten tonen lukte niet"), text: error).frame(minHeight: 280)
            } else {
                ProgressView().frame(maxWidth: .infinity, minHeight: 200)
            }
        }
        .page(t("Devices", "Apparaten"))
        .task { await load() }
    }

    private func load() async {
        guard !Demo.enabled else { return devices = [] }
        do { devices = try await API.get("/api/auth/list-sessions") } catch { self.error = authErrorText(error) }
    }

    private func revoke(_ device: Device) async {
        do { try await API.run("/api/auth/revoke-session", Revoke(token: device.token)) } catch { store.show(error) }
        await load()
    }

    private func revokeOthers() async {
        do { try await API.run("/api/auth/revoke-other-sessions") } catch { store.show(error) }
        await load()
    }
}

private struct DeleteAccountPage: View {
    let hasPassword: Bool

    @Environment(Session.self) private var session
    @Environment(MailStore.self) private var store
    @State private var password = ""
    @State private var busy = false
    @State private var error: String?
    @State private var confirm = false

    var body: some View {
        GroupedScreen {
            VStack(alignment: .leading, spacing: 10) {
                Text(t("This deletes your account for good", "Dit verwijdert je account voorgoed"))
                    .font(.inter(20, .semibold, relativeTo: .title3)).foregroundStyle(Theme.foreground)
                Text(t("Your lists, notes and settings go, and your mailboxes are disconnected. Organizations only you are in go too, with their subscription. Mail at Gmail or Outlook stays where it is.", "Je lijsten, notities en instellingen verdwijnen en je mailboxen worden ontkoppeld. Organisaties waar alleen jij in zit verdwijnen ook, met hun abonnement. Mail bij Gmail of Outlook blijft waar die is."))
                    .font(.inter(15, relativeTo: .subheadline)).foregroundStyle(Theme.mutedForeground)
            }
            if hasPassword {
                Field(label: t("Your password", "Je wachtwoord"), text: $password, secure: true, content: .password, submit: .done)
            }
            ErrorLine(text: error)
            OutlineButton(title: t("Delete my account", "Mijn account verwijderen"), icon: "delete-02", busy: busy, destructive: true) { confirm = true }
                .disabled(hasPassword && password.isEmpty)
                .opacity(hasPassword && password.isEmpty ? 0.5 : 1)
        }
        .page(t("Delete account", "Account verwijderen"))
        .confirmationDialog(t("Delete your account for good?", "Je account voorgoed verwijderen?"), isPresented: $confirm, titleVisibility: .visible) {
            Button(t("Delete for good", "Voorgoed verwijderen"), role: .destructive) { Task { await delete() } }
            Button(t("Cancel", "Annuleren"), role: .cancel) {}
        } message: {
            Text(t("This can't be undone.", "Dit kan niet ongedaan worden gemaakt."))
        }
    }

    private func delete() async {
        busy = true
        defer { busy = false }
        do {
            await Push.shared.stop()
            var request = API.request("/api/auth/delete-user", method: "POST")
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            request.httpBody = hasPassword ? try JSONEncoder().encode(["password": password]) : Data("{}".utf8)
            _ = try await API.send(request)
            session.forget()
        } catch { withAnimation { self.error = authErrorText(error) } }
    }
}
