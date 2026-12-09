import SwiftUI

/// All organizations of the account: switching, making one, joining one
/// (`apps/todo-web/src/components/organizations.tsx`).
struct OrganizationsPage: View {
    @Environment(Orgs.self) private var orgs
    @Environment(MailStore.self) private var store
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        GroupedScreen {
            Card(footer: t("Each organization has its own mailboxes, lists and plan. Switching shows that organization's mail.", "Elke organisatie heeft eigen mailboxen, lijsten en een eigen abonnement. Wisselen toont de mail van die organisatie.")) {
                ForEach(orgs.all) { organization in
                    HStack(spacing: 0) {
                        Button { orgs.choose(organization) } label: {
                            HStack(spacing: 12) {
                                OrgMark(name: organization.name, size: 34)
                                VStack(alignment: .leading, spacing: 2) {
                                    Text(organization.name).font(.inter(16, .medium)).foregroundStyle(Theme.foreground).lineLimit(1)
                                    Text(organization.personal ? t("Personal", "Persoonlijk") : membersText(organization.memberCount))
                                        .font(.inter(13, relativeTo: .footnote)).foregroundStyle(Theme.mutedForeground)
                                }
                                Spacer(minLength: 8)
                                if organization.id == orgs.activeId { Icon("tick-02", size: 18).foregroundStyle(Theme.accentText) }
                            }
                            .padding(.leading, 16)
                            .frame(minHeight: 60)
                            .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        .accessibilityAddTraits(organization.id == orgs.activeId ? .isSelected : [])
                        NavigationLink { OrganizationPage(organization: organization) } label: {
                            Icon("settings-01", size: 19).foregroundStyle(Theme.mutedForeground).frame(width: 52, height: 60).contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel(t("Manage \(organization.name)", "\(organization.name) beheren"))
                    }
                }
            }
            Card {
                LinkRow(icon: "add-01", title: t("New organization", "Nieuwe organisatie")) { NewOrganizationPage() }
                LinkRow(icon: "user-add-01", title: t("Join with an invitation", "Meedoen met een uitnodiging")) { JoinPage() }
            }
        }
        .page(t("Organizations", "Organisaties"))
        .task { await orgs.reload() }
    }
}

private struct NewOrganizationPage: View {
    @Environment(Orgs.self) private var orgs
    @Environment(\.dismiss) private var dismiss
    @State private var name = ""
    @State private var busy = false
    @State private var error: String?

    var body: some View {
        GroupedScreen {
            Text(t("For working together: a company, a club, a household. You invite people after making it.", "Om samen te werken: een bedrijf, een club, een huishouden. Mensen nodig je uit nadat je het gemaakt hebt."))
                .font(.inter(15, relativeTo: .subheadline)).foregroundStyle(Theme.mutedForeground)
            Field(label: t("Name", "Naam"), text: $name, capitalization: .words, submit: .go) { Task { await create() } }
            ErrorLine(text: error)
            PrimaryButton(title: t("Make and switch to it", "Maken en erheen"), busy: busy, disabled: name.trimmed.isEmpty) { Task { await create() } }
        }
        .page(t("New organization", "Nieuwe organisatie"))
    }

    private func create() async {
        guard !name.trimmed.isEmpty else { return }
        busy = true
        defer { busy = false }
        do {
            let id = try await orgs.create(name: name.trimmed)
            if let made = orgs.all.first(where: { $0.id == id }) { orgs.choose(made) }
            dismiss()
        } catch { withAnimation { self.error = errorText(error) } }
    }
}

/// An invitation arrives as a link in a mail; pasted here, it joins.
private struct JoinPage: View {
    @Environment(Orgs.self) private var orgs
    @Environment(\.dismiss) private var dismiss
    @State private var link = ""
    @State private var invite: Orgs.Invite?
    @State private var busy = false
    @State private var error: String?

    var body: some View {
        GroupedScreen {
            Text(t("Paste the link from the invitation mail.", "Plak de link uit de uitnodigingsmail."))
                .font(.inter(15, relativeTo: .subheadline)).foregroundStyle(Theme.mutedForeground)
            Field(label: t("Invitation link", "Uitnodigingslink"), text: $link, keyboard: .URL, submit: .go) { Task { await look() } }
            if let invite, !invite.wrongAccount {
                Card { Row(icon: "user-group", title: invite.workspaceName, detail: t("You're invited to join.", "Je bent uitgenodigd om mee te doen.")) }
            }
            ErrorLine(text: error)
            if invite != nil, invite?.wrongAccount == false {
                PrimaryButton(title: t("Join", "Meedoen"), busy: busy) { Task { await join() } }
            } else {
                PrimaryButton(title: t("Look it up", "Opzoeken"), busy: busy, disabled: link.trimmed.isEmpty) { Task { await look() } }
            }
            OutlineButton(title: t("Paste", "Plakken"), icon: "copy-01") {
                link = UIPasteboard.general.string ?? link
                Task { await look() }
            }
        }
        .page(t("Join", "Meedoen"))
    }

    private func look() async {
        error = nil
        invite = nil
        guard let token = Orgs.token(from: link) else {
            error = t("That doesn't look like an invitation link.", "Dat lijkt geen uitnodigingslink.")
            return
        }
        busy = true
        defer { busy = false }
        do {
            let found = try await orgs.invitation(token)
            if found.wrongAccount { error = t("This invitation is for another e-mail address.", "Deze uitnodiging is voor een ander e-mailadres.") }
            withAnimation { invite = found }
        } catch { self.error = errorText(error) }
    }

    private func join() async {
        guard let token = Orgs.token(from: link) else { return }
        busy = true
        defer { busy = false }
        do {
            try await orgs.accept(token)
            dismiss()
        } catch { self.error = errorText(error) }
    }
}

/// One organization: its name, its people, its plan
/// (`workspace-general-settings.tsx`, the members and billing pages).
struct OrganizationPage: View {
    let organization: Organization

    @Environment(Orgs.self) private var orgs
    @Environment(MailStore.self) private var store
    @Environment(Session.self) private var session
    @Environment(\.dismiss) private var dismiss
    @State private var name: String
    @State private var people: OrgPeople?
    @State private var billing: Billing?
    @State private var invite = ""
    @State private var inviteRole = "member"
    @State private var inviting = false
    @State private var confirm: Confirm?

    private enum Confirm: String, Identifiable {
        case leave, delete
        var id: String { rawValue }
    }

    init(organization: Organization) {
        self.organization = organization
        _name = State(initialValue: organization.name)
    }

    /// The freshest copy: a rename or a new member shows at once.
    private var current: Organization { orgs.all.first { $0.id == organization.id } ?? organization }

    var body: some View {
        GroupedScreen {
            if current.manages {
                VStack(alignment: .leading, spacing: 12) {
                    Field(label: t("Name", "Naam"), text: $name, capitalization: .words, submit: .done) { Task { await rename() } }
                    if name.trimmed != current.name, !name.trimmed.isEmpty {
                        PrimaryButton(title: t("Save name", "Naam bewaren")) { Task { await rename() } }
                    }
                }
                .animation(.snappy(duration: 0.2), value: name)
            }

            if current.id != orgs.activeId {
                Card { ActionRow(icon: "arrow-right-02", title: t("Switch to this organization", "Naar deze organisatie wisselen")) { orgs.choose(current); dismiss() } }
            }

            plan

            if !current.personal {
                Card(t("People", "Mensen")) {
                    if let people {
                        ForEach(people.members) { member in memberRow(member) }
                        ForEach(people.invitations) { invitation in
                            Row(icon: "mail-send-01", title: invitation.email, detail: t("Invited, not joined yet", "Uitgenodigd, nog niet meegedaan")) {
                                if current.manages {
                                    Menu {
                                        Button(t("Send again", "Opnieuw sturen")) { Task { await send(invitation.email, role: invitation.role) } }
                                        Button(t("Withdraw", "Intrekken"), role: .destructive) { Task { await act { try await orgs.revoke(invitation, in: current) } } }
                                    } label: { Icon("more-horizontal", size: 20).foregroundStyle(Theme.mutedForeground).frame(width: 40, height: 36) }
                                }
                            }
                        }
                    } else {
                        ProgressView().frame(maxWidth: .infinity, minHeight: 60)
                    }
                }
                if current.manages {
                    VStack(alignment: .leading, spacing: 12) {
                        Field(label: t("Invite someone", "Iemand uitnodigen"), text: $invite, prompt: "naam@voorbeeld.nl", keyboard: .emailAddress, content: .emailAddress, submit: .send) { Task { await send(invite, role: inviteRole) } }
                        Segmented(selection: $inviteRole, options: [("member", t("Member", "Lid")), ("admin", t("Admin", "Beheerder"))])
                        PrimaryButton(title: t("Send invitation", "Uitnodiging sturen"), icon: "mail-send-01", busy: inviting, disabled: !invite.contains("@")) {
                            Task { await send(invite, role: inviteRole) }
                        }
                        Text(t("Each person is a seat on the organization's plan.", "Elke persoon is een plek op het abonnement van de organisatie."))
                            .font(.inter(12.5, relativeTo: .caption)).foregroundStyle(Theme.mutedForeground)
                    }
                }
                Card {
                    if current.owns {
                        ActionRow(icon: "delete-02", title: t("Delete this organization", "Deze organisatie verwijderen"), destructive: true) { confirm = .delete }
                    } else {
                        ActionRow(icon: "logout-01", title: t("Leave this organization", "Deze organisatie verlaten"), destructive: true) { confirm = .leave }
                    }
                }
            }
        }
        .page(current.name)
        .task { await load() }
        .confirmationDialog(
            confirm == .delete ? t("Delete \(current.name)?", "\(current.name) verwijderen?") : t("Leave \(current.name)?", "\(current.name) verlaten?"),
            isPresented: Binding(get: { confirm != nil }, set: { if !$0 { confirm = nil } }), titleVisibility: .visible
        ) {
            let deleting = confirm == .delete
            Button(deleting ? t("Delete", "Verwijderen") : t("Leave", "Verlaten"), role: .destructive) {
                Task {
                    await act { if deleting { try await orgs.delete(current) } else { try await orgs.leave(current) } }
                    if !orgs.all.contains(where: { $0.id == organization.id }) { dismiss() }
                }
            }
            Button(t("Cancel", "Annuleren"), role: .cancel) {}
        } message: {
            Text(confirm == .delete
                ? t("Its lists, notes and mailboxes go for everyone in it. This can't be undone.", "De lijsten, notities en mailboxen verdwijnen voor iedereen erin. Dit kan niet ongedaan worden gemaakt.")
                : t("You lose its lists and notes, and your mailboxes there are disconnected.", "Je raakt de lijsten en notities kwijt en je mailboxen daar worden ontkoppeld."))
        }
    }

    /// Where the plan stands. Choosing and paying happen on the web.
    @ViewBuilder
    private var plan: some View {
        if let billing, billing.enabled {
            Card("Even Pro", footer: t("Plans and invoices are managed on the web, not in this app.", "Abonnement en facturen beheer je op het web, niet in deze app.")) {
                Row(icon: "invoice-02", title: planTitle(billing), detail: planDetail(billing)) {
                    if let status = billing.subscription?.status {
                        Badge(
                            text: status == "trialing" ? t("Trial", "Proef") : status == "past_due" ? t("Payment failed", "Betaling mislukt") : t("Active", "Actief"),
                            tone: status == "past_due" ? Theme.destructive : Theme.accentText
                        )
                    }
                }
                if current.manages {
                    ActionRow(icon: "arrow-up-right-01", title: t("Manage on the web", "Beheren op het web")) { UIApplication.shared.open(WebLinks.billing) }
                }
            }
        }
    }

    private func planTitle(_ billing: Billing) -> String {
        guard let subscription = billing.subscription else { return t("No plan", "Geen abonnement") }
        let seats = subscription.seats == 1 ? t("1 seat", "1 plek") : t("\(subscription.seats) seats", "\(subscription.seats) plekken")
        return subscription.interval == "year" ? t("Yearly, \(seats)", "Per jaar, \(seats)") : t("Monthly, \(seats)", "Per maand, \(seats)")
    }

    private func planDetail(_ billing: Billing) -> String? {
        guard let subscription = billing.subscription else {
            return t("Even mailen needs Even Pro. Even doen and Even noteren are free.", "Even mailen vraagt om Even Pro. Even doen en Even noteren zijn gratis.")
        }
        if subscription.status == "trialing", let end = subscription.trialEnd { return t("Free until \(dayText(end))", "Gratis tot \(dayText(end))") }
        guard let end = subscription.periodEnd else { return nil }
        return subscription.endsAtPeriodEnd ? t("Ends on \(dayText(end))", "Stopt op \(dayText(end))") : t("Renews on \(dayText(end))", "Verlengt op \(dayText(end))")
    }

    private func memberRow(_ member: OrgMember) -> some View {
        let me = member.userId == session.user?.id
        let role = member.role == "owner" ? t("Owner", "Eigenaar") : member.role == "admin" ? t("Admin", "Beheerder") : t("Member", "Lid")
        return HStack(spacing: 12) {
            ContactAvatar(name: member.name, email: member.email, size: 34)
            VStack(alignment: .leading, spacing: 2) {
                Text((member.name?.isEmpty == false ? member.name! : member.email) + (me ? t(" (you)", " (jij)") : ""))
                    .font(.inter(16)).foregroundStyle(Theme.foreground).lineLimit(1)
                Text(member.email).font(.inter(13, relativeTo: .footnote)).foregroundStyle(Theme.mutedForeground).lineLimit(1)
            }
            Spacer(minLength: 8)
            if current.manages, member.role != "owner", !me {
                Menu {
                    Button(member.role == "admin" ? t("Make member", "Lid maken") : t("Make admin", "Beheerder maken")) {
                        Task { await act { try await orgs.setRole(member, member.role == "admin" ? "member" : "admin", in: current) } }
                    }
                    Button(t("Remove", "Verwijderen"), role: .destructive) { Task { await act { try await orgs.remove(member, from: current) } } }
                } label: {
                    HStack(spacing: 4) {
                        Text(role).font(.inter(14, relativeTo: .subheadline))
                        Icon("unfold-more", size: 14)
                    }
                    .foregroundStyle(Theme.mutedForeground)
                    .frame(minHeight: 36)
                }
            } else {
                Text(role).font(.inter(14, relativeTo: .subheadline)).foregroundStyle(Theme.mutedForeground)
            }
        }
        .padding(.horizontal, 16)
        .frame(minHeight: 60)
    }

    private func load() async {
        async let plan = orgs.billing(current)
        if !current.personal { people = try? await orgs.people(current) }
        billing = await plan
    }

    private func act(_ work: () async throws -> Void) async {
        guard !Demo.enabled else { return }
        do { try await work() } catch { store.show(error) }
        await load()
    }

    private func rename() async {
        let wanted = name.trimmed
        guard !wanted.isEmpty, wanted != current.name else { return }
        await act { try await orgs.rename(current, to: wanted) }
    }

    private func send(_ address: String, role: String) async {
        let email = address.trimmed.lowercased()
        guard email.contains("@"), !Demo.enabled else { return }
        inviting = true
        defer { inviting = false }
        do {
            try await orgs.invite(email, role: role, to: current.id)
            invite = ""
            store.present(Toast(message: t("Invitation sent to \(email)", "Uitnodiging gestuurd naar \(email)")))
        } catch let failure as APIError where failure.status == 401 {
            store.present(Toast(message: t("Confirm your own e-mail address first; the link is in your mail.", "Bevestig eerst je eigen e-mailadres; de link staat in je mail."), isError: true))
        } catch { store.show(error) }
        await load()
    }
}

/// "12 December", for a date a plan turns on.
func dayText(_ date: Date) -> String {
    let formatter = DateFormatter()
    formatter.locale = Prefs.shared.locale
    formatter.setLocalizedDateFormatFromTemplate("d MMMM")
    return formatter.string(from: date)
}
