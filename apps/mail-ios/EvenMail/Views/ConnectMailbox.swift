import SwiftUI

/// The two ways to connect a mailbox, with everything that can come of it:
/// Gmail being by invitation, an organization wanting its admin's approval, a
/// refusal (`pages/accounts.tsx`, the mailbox step of `welcome.tsx`).
struct ConnectMailbox: View {
    /// Runs after a mailbox was connected.
    var connected: () -> Void = {}

    @Environment(MailStore.self) private var store
    @State private var busy: MailProvider?
    @State private var error: String?
    @State private var needsAdmin = false
    @State private var gmail: Access?
    @State private var copied = false

    private struct AdminLink: Decodable { let url: String? }

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            ForEach(MailProvider.allCases) { provider in
                let locked = provider == .gmail && gmail?.access == false
                Button { Task { await connect(provider) } } label: {
                    HStack(spacing: 14) {
                        ProviderMark(provider: provider)
                        VStack(alignment: .leading, spacing: 2) {
                            Text(provider.title).font(.inter(16, .medium)).foregroundStyle(Theme.foreground)
                            Text(locked ? t("By invitation for now", "Voorlopig op uitnodiging") : provider.detail)
                                .font(.inter(13, relativeTo: .footnote))
                                .foregroundStyle(Theme.mutedForeground)
                        }
                        Spacer(minLength: 8)
                        if busy == provider { ProgressView() } else if locked {
                            Badge(text: gmail?.requested == true ? t("Requested", "Aangevraagd") : t("Ask", "Aanvragen"), tone: Theme.accentText)
                        } else {
                            Icon("add-01", size: 18).foregroundStyle(Theme.mutedForeground)
                        }
                    }
                    .padding(.horizontal, 16)
                    .frame(minHeight: 68)
                    .background(Theme.card, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
                    .overlay(RoundedRectangle(cornerRadius: 14, style: .continuous).strokeBorder(Theme.border))
                    .contentShape(Rectangle())
                }
                .buttonStyle(PressStyle())
                .disabled(busy != nil || (locked && gmail?.requested == true))
            }
            ErrorLine(text: error).padding(.top, 4)
            if needsAdmin {
                OutlineButton(title: copied ? t("Link copied", "Link gekopieerd") : t("Copy the approval link for IT", "Kopieer de goedkeuringslink voor IT"), icon: copied ? "tick-02" : "copy-01") {
                    Task { await copyAdminLink() }
                }
            }
        }
        .task {
            guard !Demo.enabled else { return }
            gmail = try? await API.get("/api/access/gmail")
        }
    }

    private func connect(_ provider: MailProvider) async {
        error = nil
        needsAdmin = false
        if provider == .gmail, gmail?.access == false {
            gmail = try? await API.post("/api/access/gmail/request")
            return
        }
        guard !Demo.enabled else { return }
        busy = provider
        defer { busy = nil }
        do {
            if try await store.connect(provider) { connected() }
        } catch let failure as APIError {
            if failure.gmailInvite { gmail = Access(access: false, requested: false) }
            needsAdmin = failure.code == "admin_consent"
            withAnimation { error = failure.message }
        } catch {
            withAnimation { self.error = errorText(error) }
        }
    }

    private func copyAdminLink() async {
        guard let answer: AdminLink = try? await API.get("/api/mail/outlook/admin-consent"), let url = answer.url else { return }
        UIPasteboard.general.string = url
        copied = true
        try? await Task.sleep(nanoseconds: 2_000_000_000)
        copied = false
    }
}

/// A provider's initial on its own colour; no logos are carried along.
struct ProviderMark: View {
    let provider: MailProvider
    var size: CGFloat = 38

    var body: some View {
        Text(provider == .gmail ? "G" : "O")
            .font(.inter(size * 0.45, .bold))
            .foregroundStyle(.white)
            .frame(width: size, height: size)
            .background(
                provider == .gmail ? Color(oklch(0.63, 0.2, 28)) : Color(oklch(0.58, 0.16, 250)),
                in: RoundedRectangle(cornerRadius: size * 0.28, style: .continuous)
            )
            .accessibilityHidden(true)
    }
}
