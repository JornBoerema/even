import SwiftUI

/// The apps of Even in this one: Evi, mail and the calendar.
enum AppTab: Hashable {
    case evi, mail, plan
}

/// Even on a phone or tablet: one app, a tab for each of its parts. Evi comes
/// first, as in the web app's rail (`apps/app-web`).
struct AppShell: View {
    @Environment(Navigator.self) private var navigator
    @Environment(MailStore.self) private var store

    var body: some View {
        @Bindable var navigator = navigator
        TabView(selection: $navigator.tab) {
            Tab(value: AppTab.evi) {
                EviRoot().toolbarBackground(.visible, for: .tabBar)
            } label: {
                Label { Text("Evi") } icon: { Image("hi-evi").renderingMode(.template) }
            }
            Tab(value: AppTab.mail) {
                MailShell()
            } label: {
                Label { Text(t("Mail", "Mail")) } icon: { Image("hi-mail-01").renderingMode(.template) }
            }
            .badge(store.unreadCount)
            Tab(value: AppTab.plan) {
                PlanRoot().toolbarBackground(.visible, for: .tabBar)
            } label: {
                Label { Text(t("Calendar", "Agenda")) } icon: { Image("hi-calendar-03").renderingMode(.template) }
            }
        }
        .tint(Theme.accentText)
        .toolbarBackground(.visible, for: .tabBar)
        .toolbarBackground(Theme.background, for: .tabBar)
    }
}

/// The signed-in user, at the foot of a sidebar as on the web; opens the settings.
struct AccountBar: View {
    let open: () -> Void

    @Environment(MailStore.self) private var store

    var body: some View {
        Button(action: open) {
            HStack(spacing: 12) {
                ContactAvatar(name: store.user.name, email: store.user.email, size: 34)
                VStack(alignment: .leading, spacing: 1) {
                    Text(store.user.label)
                        .font(.inter(15, .medium, relativeTo: .subheadline))
                        .foregroundStyle(Theme.foreground)
                    if store.user.name?.isEmpty == false {
                        Text(store.user.email)
                            .font(.inter(12.5, relativeTo: .caption))
                            .foregroundStyle(Theme.mutedForeground)
                    }
                }
                .lineLimit(1)
                Spacer(minLength: 0)
                Icon("settings-01", size: 20).foregroundStyle(Theme.mutedForeground)
            }
            .padding(.horizontal, 12)
            .frame(minHeight: 56)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .padding(.horizontal, 12)
        .padding(.top, 8)
        .padding(.bottom, 4)
        .background(Theme.sidebar.ignoresSafeArea(edges: .bottom))
        .overlay(alignment: .top) { Rectangle().fill(Theme.border).frame(height: 1) }
        .accessibilityLabel(t("Settings and account, \(store.user.email)", "Instellingen en account, \(store.user.email)"))
    }
}
