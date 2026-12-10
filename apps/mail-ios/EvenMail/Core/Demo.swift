import Foundation

/// Made-up mail for screenshots and for trying the screens without an account:
/// launch with `EVEN_DEMO=1`. Nothing is asked of the API in this mode.
enum Demo {
    static let enabled = ProcessInfo.processInfo.environment["EVEN_DEMO"] == "1"
    /// The screen `scripts/shot.sh` asked for (`EVEN_SHOW`).
    static let show = enabled ? ProcessInfo.processInfo.environment["EVEN_SHOW"] ?? "" : ""

    static let user = SessionUser(id: "demo", email: "sam@example.com", name: "Sam de Vries")

    static let accounts = [
        MailAccount(id: "a1", provider: "gmail", email: "sam@example.com", displayName: "Sam de Vries", status: "active", color: 0, signatures: nil),
        MailAccount(id: "a2", provider: "outlook", email: "sam@studio.example", displayName: "Studio", status: "active", color: 1, signatures: nil),
        MailAccount(id: "a3", provider: "outlook", email: "info@studio.example", displayName: nil, status: "active", color: 3, signatures: nil, kind: "split", parentId: "a2"),
    ]

    private static func line(_ index: Int, _ account: String, _ name: String, _ email: String, _ subject: String, _ snippet: String, minutes: Double, read: Bool = true, star: Bool = false, files: Bool = false, count: Int = 1) -> MailThread {
        MailThread(
            id: "m\(index)", accountId: account, subject: subject, snippet: snippet, fromName: name, fromEmail: email,
            receivedAt: Date().addingTimeInterval(-minutes * 60), isRead: read, isStarred: star, hasAttachments: files,
            messageCount: count, to: nil
        )
    }

    static let threads: [MailThread] = [
        line(1, "a1", "Noor Jansen", "noor@example.com", "Planning voor donderdag", "Zullen we om tien uur beginnen? Dan hebben we de middag vrij voor de rest.", minutes: 12, read: false, count: 3),
        line(2, "a2", "Bakkerij Het Hoekje", "bestel@bakkerij.example", "Je bestelling staat klaar", "Je kunt je bestelling vanaf 8:00 ophalen aan de Dorpsstraat.", minutes: 48, read: false),
        line(3, "a1", "Lars Visser", "lars@example.com", "Re: Offerte website", "Dank voor de snelle reactie, ik heb de offerte doorgestuurd naar Marit.", minutes: 95, star: true, files: true, count: 2),
        line(4, "a2", "Gemeente Voorbeeldstad", "noreply@gemeente.example", "Uw afspraak is bevestigd", "U heeft een afspraak op dinsdag 18 november om 14:20 bij het stadskantoor.", minutes: 180),
        line(5, "a1", "Marit de Boer", "marit@example.com", "Foto's van het weekend", "Ze zijn eindelijk klaar! Kijk maar welke je wilt hebben, dan stuur ik ze door.", minutes: 320, files: true),
        line(6, "a1", "Energie Direct", "service@energie.example", "Je jaarafrekening", "Je jaarafrekening staat klaar. Je krijgt dit jaar € 84,12 terug.", minutes: 60 * 26),
        line(7, "a2", "Tom Bakker", "tom@studio.example", "Notulen overleg", "Hierbij de notulen van afgelopen maandag, met de actiepunten onderaan.", minutes: 60 * 31, count: 4),
        line(8, "a1", "Bibliotheek", "info@bibliotheek.example", "Je boeken moeten bijna terug", "Over drie dagen verloopt de leentermijn van twee boeken.", minutes: 60 * 54),
        line(9, "a1", "Sanne Mulder", "sanne@example.com", "Verjaardag Joris", "Kom je zaterdag ook? We beginnen rond vier uur in de tuin.", minutes: 60 * 80, star: true),
        line(10, "a2", "Fietsenmaker Rap", "werkplaats@rap.example", "Je fiets is klaar", "De nieuwe ketting zit erop. Ophalen kan tot zes uur.", minutes: 60 * 110),
    ]

    static func detail(_ id: String) -> ThreadDetail {
        let thread = threads.first { $0.id == id } ?? threads[0]
        let from = MailAddress(name: thread.fromName, email: thread.fromEmail ?? "")
        let me = MailAddress(name: user.name, email: user.email)
        let html = "<p>Hoi Sam,</p><p>\(thread.snippet)</p><p>Laat je het even weten? Dan zet ik het in de agenda.</p><p>Groet,<br>\(thread.fromName ?? "")</p>"
        let earlier = MailMessage(
            id: "\(id)-0", subject: thread.subject, from: me, replyTo: [], to: [from], cc: [],
            receivedAt: thread.receivedAt.addingTimeInterval(-3600), html: nil,
            text: "Hoi, zie jij kans om hier even naar te kijken? Groet, Sam", attachments: [], inline: []
        )
        let latest = MailMessage(
            id: id, subject: thread.subject, from: from, replyTo: [], to: [me], cc: [],
            receivedAt: thread.receivedAt, html: html, text: thread.snippet,
            attachments: thread.hasAttachments ? [MailAttachment(id: "f1", name: "Offerte.pdf", size: 248_000, contentType: "application/pdf")] : [],
            inline: []
        )
        return ThreadDetail(messages: thread.messageCount > 1 ? [earlier, latest] : [latest])
    }

    static let replies = [
        ReplySuggestion(label: "Donderdag past", text: "Hoi Lars,\n\nDonderdag past prima. Zet het maar in de agenda.\n\nGroet,\nSam"),
        ReplySuggestion(label: "Liever volgende week", text: "Hoi Lars,\n\nDeze week lukt het niet. Kan het volgende week?\n\nGroet,\nSam"),
        ReplySuggestion(label: "Ik kom erop terug", text: "Hoi Lars,\n\nDank je, ik kom er morgen op terug.\n\nGroet,\nSam"),
    ]

    static let translation = MailTranslation(same: false, from: "Dutch", text: "Hi Sam,\n\nThanks for the quick reply, I forwarded the quote to Marit.\n\nWill you let me know? Then I'll put it in the calendar.\n\nRegards,\nLars Visser")

    static let written = "Hoi Lars,\n\nDank voor het doorsturen. Donderdag past prima, zet het gerust in de agenda.\n\nGroet,\nSam"

    static let shipments = [
        Shipment(carrier: "postnl", trackingCode: "3SDEMO123456", trackingUrl: "https://example.com/track", merchant: "Boekhandel Leeslust", status: "out_for_delivery", subject: "Je pakket komt vandaag", receivedAt: Date().addingTimeInterval(-3600), thread: threads[1]),
        Shipment(carrier: "dhl", trackingCode: "JVGL0612345", trackingUrl: nil, merchant: "Fietsenmaker Rap", status: "in_transit", subject: "Je bestelling is onderweg", receivedAt: Date().addingTimeInterval(-86_400), thread: threads[9]),
        Shipment(carrier: "dpd", trackingCode: nil, trackingUrl: nil, merchant: "Tuincentrum Groen", status: "delivered", subject: "Bezorgd", receivedAt: Date().addingTimeInterval(-3 * 86_400), thread: nil),
    ]

    static let invoices = [
        Invoice(vendor: "Energie Direct", amountCents: 12_100, currency: "EUR", dueDate: "2026-11-28", invoiceNumber: "2026-1182", payUrl: "https://example.com/pay", status: "due", overdue: false, subject: "Je termijnbedrag", receivedAt: Date().addingTimeInterval(-7200), thread: threads[5]),
        Invoice(vendor: "Studio Lars Visser", amountCents: 84_700, currency: "EUR", dueDate: "2026-11-05", invoiceNumber: "F-204", payUrl: nil, status: "due", overdue: true, subject: "Factuur website", receivedAt: Date().addingTimeInterval(-9 * 86_400), thread: threads[2]),
        Invoice(vendor: "Bibliotheek", amountCents: 4_500, currency: "EUR", dueDate: nil, invoiceNumber: nil, payUrl: nil, status: "paid", overdue: false, subject: "Betaling ontvangen", receivedAt: Date().addingTimeInterval(-12 * 86_400), thread: threads[7]),
        Invoice(vendor: "Telefoon & Co", amountCents: 2_250, currency: "EUR", dueDate: nil, invoiceNumber: nil, payUrl: nil, status: "auto", overdue: false, subject: "Je maandfactuur", receivedAt: Date().addingTimeInterval(-15 * 86_400), thread: nil),
    ]

    static let senders = [
        Sender(email: "nieuws@winkel.example", name: "Winkel Nieuwsbrief", messages: 48, unread: 31, conversations: 48, latest: Date(), providerMessageId: "p1", thread: threads[1]),
        Sender(email: "noreply@gemeente.example", name: "Gemeente Voorbeeldstad", messages: 12, unread: 0, conversations: 9, latest: Date(), providerMessageId: "p2", thread: threads[3]),
        Sender(email: "service@energie.example", name: "Energie Direct", messages: 7, unread: 2, conversations: 7, latest: Date(), providerMessageId: "p3", thread: threads[5]),
    ]

    static let waiting = [
        Sender(email: "lotte@ontwerpbureau.example", name: "Lotte van Dijk", messages: 1, unread: 1, conversations: 1, latest: Date().addingTimeInterval(-1800), providerMessageId: "w1", thread: threads[0]),
        Sender(email: "aanbieding@deals.example", name: "Deals van de dag", messages: 3, unread: 3, conversations: 3, latest: Date().addingTimeInterval(-7200), providerMessageId: "w2", thread: threads[1]),
        Sender(email: "info@sportclub.example", name: nil, messages: 1, unread: 0, conversations: 1, latest: Date().addingTimeInterval(-86_400), providerMessageId: "w3", thread: threads[4]),
    ]

    static let todoLists = [
        TodoList(id: "l1", name: "Deze week", workspaceId: "w1", workspaceName: "Privé"),
        TodoList(id: "l2", name: "Later", workspaceId: "w1", workspaceName: "Privé"),
        TodoList(id: "l3", name: "Klanten", workspaceId: "w2", workspaceName: "Studio"),
    ]

    static let signatures = [MailSignature(id: "s1", name: "Werk", html: "<p>Groet,<br><strong>Sam de Vries</strong><br>Studio Voorbeeld</p>")]

    static let organizations = [
        Organization(id: "o1", name: "Sam de Vries", role: "owner", memberCount: 1, personal: true),
        Organization(id: "o2", name: "Studio Voorbeeld", role: "admin", memberCount: 4, personal: false),
    ]

    static let people = OrgPeople(
        members: [
            OrgMember(id: "m1", userId: "demo", name: "Sam de Vries", email: "sam@example.com", role: "owner"),
            OrgMember(id: "m2", userId: "u2", name: "Noor Jansen", email: "noor@example.com", role: "admin"),
            OrgMember(id: "m3", userId: "u3", name: "Lars Visser", email: "lars@example.com", role: "member"),
        ],
        invitations: [OrgInvitation(id: "i1", email: "marit@example.com", role: "member", expiresAt: Date().addingTimeInterval(5 * 86_400))]
    )

    static let billing = Billing(
        enabled: true, prices: .init(currency: "eur", monthly: 2500, yearly: 24000), trialDays: 14, trialAvailable: false,
        subscription: .init(status: "trialing", interval: "month", seats: 1, periodEnd: Date().addingTimeInterval(9 * 86_400), trialEnd: Date().addingTimeInterval(9 * 86_400), endsAtPeriodEnd: false)
    )

    static let summary = MailSummary(kind: "summary", code: nil, summary: "Vraagt of het voorstel past en wil het daarna in de agenda zetten. Verwacht een kort antwoord.")
}
