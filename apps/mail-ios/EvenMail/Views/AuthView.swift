import SwiftUI

/// Signing in and making an account, in the app itself (`packages/ui/src/
/// components/auth-form.tsx`). Google, Microsoft, Apple and passkeys live on
/// the account site and go through the browser.
struct AuthView: View {
    enum Mode: Equatable {
        case signIn, signUp, forgot, twoFactor, verify, resetSent
    }

    @Environment(Session.self) private var session
    @State private var mode: Mode = Demo.show == "signup" ? .signUp : .signIn
    @State private var name = ""
    @State private var email = ""
    @State private var password = ""
    @State private var code = ""
    @State private var backupCode = false
    @FocusState private var focus: Int?

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 0) {
                Image("Brand").resizable().frame(width: 52, height: 52)
                    .padding(.bottom, 28)
                Text(title)
                    .font(.inter(28, .semibold, relativeTo: .largeTitle))
                    .tracking(-0.6)
                    .foregroundStyle(Theme.foreground)
                Text(subtitle)
                    .font(.inter(16))
                    .foregroundStyle(Theme.mutedForeground)
                    .fixedSize(horizontal: false, vertical: true)
                    .padding(.top, 8)
                    .padding(.bottom, 28)
                form
            }
            .padding(.horizontal, 24)
            .padding(.top, 56)
            .padding(.bottom, 24)
            .frame(maxWidth: 460, alignment: .leading)
            .frame(maxWidth: .infinity)
        }
        .scrollDismissesKeyboard(.interactively)
        .scrollBounceBehavior(.basedOnSize)
        .background(Theme.background.ignoresSafeArea())
        .safeAreaInset(edge: .bottom) { legal }
        .animation(.snappy(duration: 0.22), value: mode)
        .task { await session.loadProviders() }
    }

    private var title: String {
        switch mode {
        case .signIn: t("Sign in to Even", "Log in bij Even")
        case .signUp: t("Make your account", "Maak je account")
        case .forgot: t("Forgot your password?", "Wachtwoord vergeten?")
        case .twoFactor: t("One more step", "Nog één stap")
        case .verify: t("Check your mail", "Check je mail")
        case .resetSent: t("Check your mail", "Check je mail")
        }
    }

    private var subtitle: String {
        switch mode {
        case .signIn: t("Your mail, your calendar and Evi in one calm place.", "Je mail, je agenda en Evi op één rustige plek.")
        case .signUp: t("Free to start. Connect your mailbox in a minute.", "Gratis beginnen. Je mailbox koppel je in een minuut.")
        case .forgot: t("Fill in your address and we mail you a link to set a new one.", "Vul je adres in en we mailen je een link om een nieuw wachtwoord in te stellen.")
        case .twoFactor: backupCode
            ? t("Fill in one of your backup codes.", "Vul een van je back-upcodes in.")
            : t("Fill in the code from your authenticator app.", "Vul de code uit je authenticator-app in.")
        case .verify: t("We sent a link to \(email). Open it to confirm your address, then come back here.", "We hebben een link gestuurd naar \(email). Open die om je adres te bevestigen en kom dan hier terug.")
        case .resetSent: t("If \(email) has an account, a link to set a new password is on its way.", "Als \(email) een account heeft, is er een link onderweg om een nieuw wachtwoord in te stellen.")
        }
    }

    @ViewBuilder
    private var form: some View {
        VStack(alignment: .leading, spacing: 16) {
            switch mode {
            case .signIn:
                Field(label: t("E-mail address", "E-mailadres"), text: $email, prompt: "naam@voorbeeld.nl", keyboard: .emailAddress, content: .username) { focus = 1 }
                    .focused($focus, equals: 0)
                Field(label: t("Password", "Wachtwoord"), text: $password, secure: true, content: .password, submit: .go) { submit() }
                    .focused($focus, equals: 1)
                ErrorLine(text: session.error)
                PrimaryButton(title: t("Sign in", "Inloggen"), busy: session.signingIn, disabled: email.isEmpty || password.isEmpty) { submit() }
                    .padding(.top, 4)
                HStack {
                    LinkButton(title: t("Forgot password?", "Wachtwoord vergeten?")) { go(.forgot) }
                    Spacer()
                    LinkButton(title: t("Make an account", "Account maken")) { go(.signUp) }
                }
                .padding(.top, -6)
                browser
            case .signUp:
                Field(label: t("Your name", "Je naam"), text: $name, content: .name, capitalization: .words) { focus = 0 }
                    .focused($focus, equals: 2)
                Field(label: t("E-mail address", "E-mailadres"), text: $email, prompt: "naam@voorbeeld.nl", keyboard: .emailAddress, content: .username) { focus = 1 }
                    .focused($focus, equals: 0)
                Field(label: t("Password", "Wachtwoord"), text: $password, prompt: t("At least 8 characters", "Minstens 8 tekens"), secure: true, content: .newPassword, submit: .go) { submit() }
                    .focused($focus, equals: 1)
                ErrorLine(text: session.error)
                PrimaryButton(title: t("Make account", "Account maken"), busy: session.signingIn, disabled: name.trimmed.isEmpty || email.isEmpty || password.count < 8) { submit() }
                    .padding(.top, 4)
                HStack {
                    Spacer()
                    LinkButton(title: t("I already have an account", "Ik heb al een account")) { go(.signIn) }
                    Spacer()
                }
                .padding(.top, -6)
                browser
            case .forgot:
                Field(label: t("E-mail address", "E-mailadres"), text: $email, prompt: "naam@voorbeeld.nl", keyboard: .emailAddress, content: .username, submit: .go) { submit() }
                ErrorLine(text: session.error)
                PrimaryButton(title: t("Mail me the link", "Mail me de link"), busy: session.signingIn, disabled: email.isEmpty) { submit() }
                back
            case .twoFactor:
                Field(
                    label: backupCode ? t("Backup code", "Back-upcode") : t("Code", "Code"), text: $code,
                    prompt: backupCode ? "" : "123456", keyboard: backupCode ? .asciiCapable : .numberPad, content: .oneTimeCode, submit: .go
                ) { submit() }
                ErrorLine(text: session.error)
                PrimaryButton(title: t("Confirm", "Bevestigen"), busy: session.signingIn, disabled: code.trimmed.isEmpty) { submit() }
                HStack {
                    LinkButton(title: backupCode ? t("Use the app's code", "Code uit de app gebruiken") : t("Use a backup code", "Back-upcode gebruiken")) {
                        backupCode.toggle()
                        code = ""
                    }
                    Spacer()
                    LinkButton(title: t("Back", "Terug")) { go(.signIn) }
                }
                .padding(.top, -6)
            case .verify:
                ErrorLine(text: session.error)
                PrimaryButton(title: t("I've confirmed it: sign in", "Ik heb bevestigd: inloggen"), busy: session.signingIn) { submit() }
                OutlineButton(title: t("Open my mail app", "Open mijn mail-app"), icon: "mail-01") {
                    if let url = URL(string: "message://") { UIApplication.shared.open(url) }
                }
                back
            case .resetSent:
                PrimaryButton(title: t("Back to signing in", "Terug naar inloggen")) { go(.signIn) }
            }
        }
    }

    /// The other ways in, which the account site handles.
    private var browser: some View {
        VStack(spacing: 14) {
            HStack(spacing: 12) {
                Rectangle().fill(Theme.border).frame(height: 1)
                Text(t("or", "of")).font(.inter(13, relativeTo: .footnote)).foregroundStyle(Theme.mutedForeground)
                Rectangle().fill(Theme.border).frame(height: 1)
            }
            OutlineButton(title: browserTitle, icon: "arrow-up-right-01") {
                Task { await session.signIn() }
            }
        }
        .padding(.top, 6)
    }

    private var browserTitle: String {
        let names = session.providers.compactMap { ["google": "Google", "microsoft": "Microsoft", "apple": "Apple"][$0] }
        if names.isEmpty { return t("Continue in the browser", "Verder in de browser") }
        let list = names.count > 1 ? names.dropLast().joined(separator: ", ") + t(" or ", " of ") + names.last! : names[0]
        return t("Continue with \(list)", "Verder met \(list)")
    }

    private var back: some View {
        HStack {
            Spacer()
            LinkButton(title: t("Back to signing in", "Terug naar inloggen")) { go(.signIn) }
            Spacer()
        }
        .padding(.top, -6)
    }

    private var legal: some View {
        Text(.init(t(
            "By going on you agree to the [terms](\(WebLinks.terms.absoluteString)) and the [privacy statement](\(WebLinks.privacy.absoluteString)).",
            "Door verder te gaan ga je akkoord met de [voorwaarden](\(WebLinks.terms.absoluteString)) en de [privacyverklaring](\(WebLinks.privacy.absoluteString))."
        )))
        .font(.inter(12.5, relativeTo: .caption))
        .foregroundStyle(Theme.mutedForeground)
        .tint(Theme.mutedForeground)
        .multilineTextAlignment(.center)
        .padding(.horizontal, 32)
        .padding(.bottom, 8)
        .frame(maxWidth: .infinity)
        .background(Theme.background)
        .opacity(mode == .signIn || mode == .signUp ? 1 : 0)
    }

    private func go(_ next: Mode) {
        session.error = nil
        code = ""
        backupCode = false
        mode = next
    }

    private func submit() {
        focus = nil
        let address = email.trimmed.lowercased()
        Task {
            switch mode {
            case .signIn, .verify:
                guard !address.isEmpty, !password.isEmpty else { return }
                switch await session.signIn(email: address, password: password) {
                case .twoFactor: mode = .twoFactor
                case .verify:
                    if mode == .verify { session.error = t("Your address isn't confirmed yet. We just sent the link again.", "Je adres is nog niet bevestigd. We hebben de link net opnieuw gestuurd.") }
                    mode = .verify
                default: break
                }
            case .signUp:
                if await session.signUp(name: name.trimmed, email: address, password: password) == .verify { mode = .verify }
            case .forgot:
                if await session.requestReset(email: address) { mode = .resetSent }
            case .twoFactor:
                _ = await session.verifyTwoFactor(code: code.trimmed, backup: backupCode)
            case .resetSent:
                break
            }
        }
    }
}

extension String {
    var trimmed: String { trimmingCharacters(in: .whitespacesAndNewlines) }
}
