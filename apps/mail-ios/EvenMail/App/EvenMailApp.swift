import SwiftUI

@main
struct EvenMailApp: App {
    @UIApplicationDelegateAdaptor(AppDelegate.self) private var delegate
    @State private var session = Session()

    var body: some Scene {
        WindowGroup {
            RootView()
                .environment(session)
                .preferredColorScheme(Prefs.shared.appearance.colorScheme)
                .environment(\.locale, Prefs.shared.locale)
                .tint(Theme.accentText)
                .font(.inter(16))
        }
    }
}

/// Signed out, signed in, or still finding out.
struct RootView: View {
    @Environment(Session.self) private var session

    var body: some View {
        ZStack {
            Theme.background.ignoresSafeArea()
            switch session.state {
            case .loading:
                Image("Brand").resizable().frame(width: 56, height: 56)
            case .signedOut:
                AuthView()
            case .signedIn(let user):
                AppRoot(user: user).id(user.id)
            }
        }
        .animation(.snappy(duration: 0.25), value: session.state)
        .task { await session.restore() }
    }
}

/// Signed in: finds the organizations, walks a new account through its first
/// steps, and then shows the mail of the organization picked.
struct AppRoot: View {
    let user: SessionUser

    @Environment(Session.self) private var session
    @State private var orgs = Orgs()

    var body: some View {
        ZStack {
            if !orgs.loaded {
                if let error = orgs.error {
                    EmptyState(icon: "cloud-alert", title: t("Could not reach Even", "Even is niet bereikbaar"), text: error) {
                        VStack(spacing: 10) {
                            OutlineButton(title: t("Try again", "Opnieuw proberen"), icon: "refresh") {
                                Task { await orgs.load(preferred: session.activeOrganizationId) }
                            }
                            LinkButton(title: t("Sign out", "Uitloggen")) { Task { await session.signOut() } }
                        }
                        .frame(maxWidth: 240)
                    }
                } else {
                    ProgressView()
                }
            } else if !session.onboarded {
                OnboardingView(user: user)
                    .transition(.opacity)
            } else {
                // Another organization is other mail altogether: a fresh start.
                MailRoot(user: user).id(orgs.activeId ?? "")
                    .transition(.opacity)
            }
        }
        .animation(.snappy(duration: 0.25), value: session.onboarded)
        .environment(orgs)
        .task { await orgs.load(preferred: session.activeOrganizationId) }
    }
}
