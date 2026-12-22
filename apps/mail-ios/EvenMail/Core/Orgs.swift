import Foundation
import SwiftUI

/// The account's one workspace (`GET /api/workspaces`): their own. Even is one
/// person's app, so there is nothing to pick; it is loaded once before the mail.
struct Organization: Codable, Identifiable, Hashable {
    let id: String
    var name: String
}

/// Whether the account's workspace is there yet (`apps/todo-web/src/components/organizations.tsx`).
@Observable
@MainActor
final class Orgs {
    var activeId: String?
    var loaded = false
    var error: String?

    func load() async {
        if Demo.enabled {
            activeId = "o1"
            loaded = true
            return
        }
        do {
            let list: [Organization] = try await API.get("/api/workspaces")
            activeId = list.first?.id
            loaded = true
            error = nil
        } catch {
            self.error = errorText(error)
        }
    }
}

/// Pages of Even on the web, signed in there.
enum WebLinks {
    static var account: URL { URL(string: "\(API.authURL.absoluteString)/account")! }
    static let privacy = URL(string: "https://jornboerema.nl/privacy")!
    static let terms = URL(string: "https://jornboerema.nl/terms")!
}
