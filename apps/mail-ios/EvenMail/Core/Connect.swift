import AuthenticationServices
import UIKit

/// A provider's own sign-in page in a browser sheet, for connecting a mailbox
/// or Moneybird. The API sends the sheet back to `evenmail://…` with the
/// provider's answer, and the app finishes with its own session: the sheet
/// never needs to be signed in to Even.
@MainActor
final class WebFlow: NSObject, ASWebAuthenticationPresentationContextProviding {
    static let scheme = "evenmail"
    private var web: ASWebAuthenticationSession?

    /// Opens `url` and answers the query of the address it ends on, or nil when
    /// the sheet was closed by hand.
    func run(_ url: URL) async throws -> [String: String]? {
        try await withCheckedThrowingContinuation { continuation in
            let web = ASWebAuthenticationSession(url: url, callback: .customScheme(Self.scheme)) { callback, error in
                Task { @MainActor in
                    if let callback {
                        let items = URLComponents(url: callback, resolvingAgainstBaseURL: false)?.queryItems ?? []
                        continuation.resume(returning: Dictionary(items.map { ($0.name, $0.value ?? "") }, uniquingKeysWith: { first, _ in first }))
                    } else if (error as? ASWebAuthenticationSessionError)?.code == .canceledLogin {
                        continuation.resume(returning: nil)
                    } else {
                        continuation.resume(throwing: error ?? APIError(message: t("Could not open the browser", "De browser openen lukte niet"), status: 0))
                    }
                }
            }
            web.presentationContextProvider = self
            // Shares Safari's sign-ins, so a Google or Microsoft account already
            // signed in there is one tap.
            web.prefersEphemeralWebBrowserSession = false
            self.web = web
            if !web.start() {
                continuation.resume(throwing: APIError(message: t("Could not open the browser", "De browser openen lukte niet"), status: 0))
            }
        }
    }

    nonisolated func presentationAnchor(for session: ASWebAuthenticationSession) -> ASPresentationAnchor {
        MainActor.assumeIsolated {
            let scenes = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
            return scenes.flatMap(\.windows).first(where: \.isKeyWindow) ?? ASPresentationAnchor()
        }
    }
}

enum MailProvider: String, CaseIterable, Identifiable {
    case outlook, gmail

    var id: String { rawValue }
    var title: String { self == .gmail ? "Gmail" : "Outlook" }
    var detail: String {
        self == .gmail
            ? t("Gmail and Google Workspace", "Gmail en Google Workspace")
            : t("Outlook, Hotmail and Microsoft 365", "Outlook, Hotmail en Microsoft 365")
    }
}

/// Why connecting a mailbox didn't work, in words (`pages/accounts.tsx`).
func connectErrorText(_ code: String) -> String {
    switch code {
    case "denied": t("The mailbox wasn't connected: access was not given.", "De mailbox is niet gekoppeld: er is geen toegang gegeven.")
    case "expired": t("That took too long. Try connecting again.", "Dat duurde te lang. Probeer opnieuw te koppelen.")
    case "missing_scope": t("Even mailen needs permission to read and send mail. Tick every box on Google's screen.", "Even mailen heeft toestemming nodig om mail te lezen en te versturen. Vink op het scherm van Google alles aan.")
    case "admin_consent": t("Your organization only lets its IT admin approve apps. Send them the approval link.", "Je organisatie laat alleen de IT-beheerder apps goedkeuren. Stuur diegene de goedkeuringslink.")
    case "shared_denied": t("You have no access to this mailbox, or it isn't a shared mailbox. Ask your admin for full access.", "Je hebt geen toegang tot deze mailbox, of het is geen gedeelde mailbox. Vraag je beheerder om volledige toegang.")
    case "shared_group": t("This address is a group or distribution list, not a shared mailbox. Its mail arrives in your own inbox: split the address off under \"Group address or alias\".", "Dit adres is een groep of distributielijst, geen gedeelde mailbox. De mail komt in je eigen inbox binnen: splits het adres af bij 'Groepsadres of alias'.")
    default: t("Connecting failed. Try again.", "Koppelen is mislukt. Probeer het opnieuw.")
    }
}
