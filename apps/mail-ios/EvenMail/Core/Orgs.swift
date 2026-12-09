import Foundation
import SwiftUI

/// An organization the account is in (`GET /api/workspaces`). Everyone has a
/// personal one; working together happens in the others.
struct Organization: Codable, Identifiable, Hashable {
    let id: String
    var name: String
    let role: String
    var memberCount: Int
    let personal: Bool

    /// Owners and admins change the organization and its people.
    var manages: Bool { role == "owner" || role == "admin" }
    var owns: Bool { role == "owner" }
}

struct OrgMember: Codable, Identifiable, Hashable {
    let id: String
    let userId: String
    let name: String?
    let email: String
    var role: String
}

struct OrgInvitation: Codable, Identifiable, Hashable {
    let id: String
    let email: String
    let role: String
    let expiresAt: Date
}

struct OrgPeople: Codable {
    var members: [OrgMember]
    var invitations: [OrgInvitation]
}

/// What an organization pays for (`GET /api/billing`). Paying itself happens on
/// the web; the phone only shows where things stand.
struct Billing: Decodable {
    let enabled: Bool
    var prices: Prices?
    var trialDays: Int?
    var trialAvailable: Bool?
    var subscription: Subscription?

    struct Prices: Decodable {
        let currency: String
        let monthly: Int
        let yearly: Int
    }

    struct Subscription: Decodable {
        let status: String
        let interval: String?
        let seats: Int
        let periodEnd: Date?
        let trialEnd: Date?
        let endsAtPeriodEnd: Bool
    }
}

/// The organizations of the signed-in account and the one being looked at
/// (`apps/todo-web/src/components/organizations.tsx`). Switching is kept on
/// the session, so every device follows.
@Observable
@MainActor
final class Orgs {
    var all: [Organization] = []
    var activeId: String?
    var loaded = false
    var error: String?

    var active: Organization? { all.first { $0.id == activeId } }

    /// Picks what the session last looked at, else the personal one.
    func load(preferred: String?) async {
        if Demo.enabled {
            all = Demo.organizations
            activeId = all.first?.id
            loaded = true
            return
        }
        do {
            let list: [Organization] = try await API.get("/api/workspaces")
            all = list
            let wanted = activeId ?? preferred
            activeId = list.first { $0.id == wanted }?.id ?? list.first(where: \.personal)?.id ?? list.first?.id
            API.organizationId = activeId
            loaded = true
            error = nil
        } catch {
            self.error = errorText(error)
        }
    }

    func reload() async { await load(preferred: activeId) }

    private struct SetActive: Encodable { let organizationId: String }

    func choose(_ organization: Organization) {
        guard organization.id != activeId else { return }
        activeId = organization.id
        API.organizationId = organization.id
        guard !Demo.enabled else { return }
        Task { try? await API.run("/api/auth/organization/set-active", SetActive(organizationId: organization.id)) }
    }

    // MARK: Changes (`packages/todo-core/src/workspaces.ts`)

    private struct Command: Encodable {
        let type: String
        var id: String?
        var workspaceId: String?
        var name: String?
        var email: String?
        var role: String?
        var memberId: String?
        var invitationId: String?
    }

    private func send(_ command: Command) async throws {
        try await API.run("/api/workspaces", command)
    }

    /// Makes an organization and answers its id; the caller decides whether to go there.
    func create(name: String) async throws -> String {
        let id = UUID().uuidString.lowercased()
        try await send(Command(type: "create", id: id, name: name))
        await reload()
        return id
    }

    func rename(_ organization: Organization, to name: String) async throws {
        try await send(Command(type: "rename", workspaceId: organization.id, name: name))
        await reload()
    }

    func delete(_ organization: Organization) async throws {
        try await send(Command(type: "delete", workspaceId: organization.id))
        await left(organization)
    }

    func leave(_ organization: Organization) async throws {
        try await send(Command(type: "leave", workspaceId: organization.id))
        await left(organization)
    }

    private func left(_ organization: Organization) async {
        if activeId == organization.id, let personal = all.first(where: \.personal) { choose(personal) }
        await reload()
    }

    func invite(_ email: String, role: String, to organizationId: String) async throws {
        try await send(Command(type: "invite", workspaceId: organizationId, email: email, role: role))
    }

    func setRole(_ member: OrgMember, _ role: String, in organization: Organization) async throws {
        try await send(Command(type: "update-member", workspaceId: organization.id, role: role, memberId: member.id))
    }

    func remove(_ member: OrgMember, from organization: Organization) async throws {
        try await send(Command(type: "remove-member", workspaceId: organization.id, memberId: member.id))
        await reload()
    }

    func revoke(_ invitation: OrgInvitation, in organization: Organization) async throws {
        try await send(Command(type: "revoke-invite", workspaceId: organization.id, invitationId: invitation.id))
    }

    func people(_ organization: Organization) async throws -> OrgPeople {
        if Demo.enabled { return Demo.people }
        return try await API.get("/api/workspaces/\(organization.id)/members")
    }

    func billing(_ organization: Organization) async -> Billing? {
        if Demo.enabled { return Demo.billing }
        return try? await API.get("/api/billing?organizationId=\(organization.id.queryEncoded)")
    }

    // MARK: Invitations (the link in the mail)

    struct Invite: Decodable {
        let workspaceName: String
        let role: String
        let wrongAccount: Bool
    }

    private struct Joined: Decodable { let workspaceId: String }

    /// The token of an invitation link, pasted whole or as the token alone.
    static func token(from text: String) -> String? {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        let last = trimmed.split(separator: "/").last.map(String.init) ?? trimmed
        let token = last.split(separator: "?").first.map(String.init) ?? last
        return token.range(of: #"^[A-Za-z0-9_-]{20,100}$"#, options: .regularExpression) == nil ? nil : token
    }

    func invitation(_ token: String) async throws -> Invite {
        try await API.get("/api/invitations/\(token)")
    }

    /// Joins and goes there.
    func accept(_ token: String) async throws {
        let joined: Joined = try await API.post("/api/invitations/\(token)")
        await reload()
        if let organization = all.first(where: { $0.id == joined.workspaceId }) { choose(organization) }
    }
}

/// Where paying and the plan live: the web app, signed in there.
enum WebLinks {
    static var billing: URL { URL(string: "\(API.authURL.absoluteString)/todo?settings=billing")! }
    static var account: URL { URL(string: "\(API.authURL.absoluteString)/account")! }
    static let privacy = URL(string: "https://jornboerema.nl/privacy")!
    static let terms = URL(string: "https://jornboerema.nl/terms")!
}
