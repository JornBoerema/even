import Foundation

/// Made-up calendars and conversations with Evi, for screenshots and for trying
/// the screens without an account (`EVEN_DEMO=1`).
extension Demo {
    static let planAccounts = [
        PlanAccount(id: "a1", provider: "gmail", email: "sam@example.com", color: 0, state: "ok", calendars: [
            PlanCalendar(id: "c1", accountId: "a1", name: "Sam de Vries", color: nil, canEdit: true, primary: true, shownByDefault: true),
            PlanCalendar(id: "c2", accountId: "a1", name: "Gezin", color: "#33b679", canEdit: true, primary: false, shownByDefault: true),
            PlanCalendar(id: "c3", accountId: "a1", name: "Feestdagen", color: "#8e24aa", canEdit: false, primary: false, shownByDefault: true),
        ]),
        PlanAccount(id: "a2", provider: "outlook", email: "sam@studio.example", color: 1, state: "ok", calendars: [
            PlanCalendar(id: "c4", accountId: "a2", name: "Studio", color: nil, canEdit: true, primary: true, shownByDefault: true),
        ]),
        PlanAccount(id: "even", provider: "even", email: "", color: 0, state: "ok", calendars: [
            PlanCalendar(id: "o1", accountId: "even", name: "Persoonlijk", color: "#4f8fe6", canEdit: true, primary: true, shownByDefault: true),
            PlanCalendar(id: "o2", accountId: "even", name: "Werk", color: "#e2567f", canEdit: true, primary: false, shownByDefault: true),
        ]),
    ]

    private static func event(_ id: Int, _ account: String, _ calendar: String, _ title: String, day: Int, at start: Double, hours: Double, location: String? = nil, guests: [PlanAttendee] = [], answer: String? = nil, meeting: Bool = false, repeats: Bool = false) -> PlanEvent {
        let from = PlanTime.at(Int(start * 60), on: PlanTime.add(day, to: PlanTime.startOfDay(Date())))
        return PlanEvent(
            eventId: "e\(id)", accountId: account, calendarId: calendar, title: title, from: from, to: from.addingTimeInterval(hours * 3600),
            location: location, description: guests.isEmpty ? nil : "We lopen het voorstel door en verdelen wie wat oppakt voor de oplevering.",
            organizer: guests.first { $0.organizer }.map { PlanPerson(email: $0.email, name: $0.name) }, isOrganizer: answer == nil,
            attendees: guests, myResponse: answer, recurring: repeats, meetingUrl: meeting ? "https://meet.example.com/abc" : nil
        )
    }

    private static func allDay(_ id: Int, _ calendar: String, _ title: String, day: Int, days: Int = 1) -> PlanEvent {
        let from = PlanTime.add(day, to: PlanTime.startOfDay(Date()))
        return PlanEvent(eventId: "d\(id)", accountId: "a1", calendarId: calendar, title: title, from: from, to: PlanTime.add(days, to: from), allDay: true, canEdit: calendar != "c3")
    }

    private static let team = [
        PlanAttendee(email: "noor@example.com", name: "Noor Jansen", response: "accepted", organizer: true, isSelf: false, optional: false),
        PlanAttendee(email: "sam@studio.example", name: "Sam de Vries", response: "accepted", organizer: false, isSelf: true, optional: false),
        PlanAttendee(email: "lars@example.com", name: "Lars Visser", response: "tentative", organizer: false, isSelf: false, optional: false),
        PlanAttendee(email: "marit@example.com", name: "Marit de Boer", response: "needsAction", organizer: false, isSelf: false, optional: true),
    ]

    static let planEvents: [PlanEvent] = [
        allDay(1, "c2", "Verjaardag Joris", day: 0),
        event(1, "a2", "c4", "Weekstart", day: 0, at: 9, hours: 0.5, meeting: true, repeats: true),
        event(2, "a2", "c4", "Offerte website doorlopen", day: 0, at: 10, hours: 1.5, location: "Studio, vergaderruimte 2", guests: team, answer: "accepted", meeting: true),
        event(3, "a1", "c1", "Lunch met Marit", day: 0, at: 12.5, hours: 1, location: "Café De Hoek"),
        event(4, "a2", "c4", "Ontwerpreview", day: 0, at: 14, hours: 1, guests: Array(team.prefix(3)), answer: "needsAction"),
        event(5, "a2", "c4", "Klantgesprek Bakkerij", day: 0, at: 14.5, hours: 1),
        event(6, "a1", "c2", "Zwemles ophalen", day: 0, at: 16.5, hours: 0.75),
        event(7, "a1", "c1", "Hardlopen", day: 0, at: 19, hours: 1),
        event(8, "a2", "c4", "Weekstart", day: 1, at: 9, hours: 0.5, repeats: true),
        event(9, "a1", "c1", "Tandarts", day: 1, at: 11, hours: 0.75, location: "Dorpsstraat 12"),
        event(10, "a2", "c4", "Sprintplanning", day: 1, at: 13, hours: 2, guests: team, answer: "accepted"),
        event(11, "a2", "c4", "Oplevering fase 1", day: 2, at: 10, hours: 1),
        event(12, "a1", "c2", "Ouderavond", day: 2, at: 19.5, hours: 1.5, location: "Basisschool De Linde"),
        event(13, "a2", "c4", "Borrel", day: 3, at: 16.5, hours: 1.5, answer: "declined"),
        allDay(2, "c1", "Weekend Texel", day: 4, days: 2),
        event(14, "a2", "c4", "Weekstart", day: -1, at: 9, hours: 0.5, repeats: true),
        event(15, "a1", "c1", "Fiets ophalen", day: -1, at: 17, hours: 0.5, location: "Fietsenmaker Rap"),
        event(16, "a2", "c4", "Kwartaalcijfers", day: -2, at: 15, hours: 1),
        event(17, "a2", "c4", "Kennismaking Lotte", day: 6, at: 11, hours: 1, meeting: true),
        allDay(3, "c3", "Eerste Kerstdag", day: 13),
        event(18, "a1", "c2", "Schoolvoorstelling", day: 8, at: 14, hours: 2),
    ]

    private static func ago(_ hours: Double) -> Date { Date().addingTimeInterval(-hours * 3600) }

    static let eviChats = [
        ChatSummary(id: "11111111-1111-4111-8111-111111111111", title: "Wat staat er vandaag?", updatedAt: ago(0.2)),
        ChatSummary(id: "22222222-2222-4222-8222-222222222222", title: "Offerte van Lars samenvatten", updatedAt: ago(5)),
        ChatSummary(id: "33333333-3333-4333-8333-333333333333", title: "Mail aan de gemeente", updatedAt: ago(28)),
        ChatSummary(id: "44444444-4444-4444-8444-444444444444", title: "Boodschappen voor zaterdag", updatedAt: ago(72)),
        ChatSummary(id: "55555555-5555-4555-8555-555555555555", title: "Uitleg over btw-aangifte", updatedAt: ago(24 * 12)),
    ]

    private static var todayKey: String { PlanTime.dayKey(Date()) }
    private static func wall(_ hour: Double, day: Int = 0) -> String {
        PlanTime.wall(PlanTime.at(Int(hour * 60), on: PlanTime.add(day, to: PlanTime.startOfDay(Date()))))
    }
    private static func instant(_ hour: Double) -> String {
        PlanTime.instant(PlanTime.at(Int(hour * 60), on: PlanTime.startOfDay(Date())))
    }

    static var eviMessages: [ChatMessage] {
        let agenda = AgendaWidget(id: "w1", from: todayKey, to: todayKey, timeZone: PlanTime.zone, events: [
            AgendaEvent(eventId: "d1", accountId: "a1", calendarId: "c2", title: "Verjaardag Joris", start: todayKey, end: todayKey, allDay: true, location: nil, color: "#33b679"),
            AgendaEvent(eventId: "e1", accountId: "a2", calendarId: "c4", title: "Weekstart", start: instant(9), end: instant(9.5), allDay: false, location: nil, color: nil),
            AgendaEvent(eventId: "e2", accountId: "a2", calendarId: "c4", title: "Offerte website doorlopen", start: instant(10), end: instant(11.5), allDay: false, location: "Studio, vergaderruimte 2", color: nil),
            AgendaEvent(eventId: "e3", accountId: "a1", calendarId: "c1", title: "Lunch met Marit", start: instant(12.5), end: instant(13.5), allDay: false, location: "Café De Hoek", color: "#4285f4"),
        ])
        let event = EventWidget(
            id: "w2", status: "draft", accountId: "a1", calendarId: "c1", calendarName: "Sam de Vries", title: "Bellen met Lars over de offerte",
            start: wall(15.5, day: 1), end: wall(16, day: 1), allDay: false, timeZone: PlanTime.zone, location: "", description: "",
            attendees: [], eventId: nil
        )
        let draft = MailDraft(
            id: "w3", accountId: "a1", from: "sam@example.com", to: [MailAddress(name: "Lars Visser", email: "lars@example.com")], cc: [],
            subject: "Re: Offerte website", body: "Hoi Lars,\n\nDank voor de offerte. Ik loop hem vanochtend door met het team en bel je morgen om half vier over de laatste punten.\n\nGroet,\nSam",
            reply: nil, status: "draft", sentAt: nil
        )
        let tasks = TasksWidget(id: "w4", mode: "added", items: [
            TaskItem(id: "t1", title: "Offerte doorlezen voor het overleg", completed: true, listId: "l1", listName: "Deze week"),
            TaskItem(id: "t2", title: "Cadeau voor Joris meenemen", completed: false, listId: "l1", listName: "Deze week"),
        ], removed: nil)
        let source = ChatSource(n: 1, messageId: "m3", accountId: "a1", subject: "Re: Offerte website", from: "Lars Visser", date: PlanTime.instant(ago(1.5)))
        var messages = [
            ChatMessage(id: "q1", role: "user", content: "Wat staat er vandaag op de planning?"),
            ChatMessage(
                id: "r1", role: "assistant",
                content: "Je hebt een **volle ochtend**: om 10:00 loop je de offerte door met Noor en Lars, daarna lunch met Marit. Lars stuurde gisteren nog een aangepaste versie [1].\n\nVergeet de verjaardag van Joris niet.",
                sources: [source], widgets: [.agenda(agenda)]
            ),
        ]
        guard Demo.show == "evi-cards" else {
            messages += [
                ChatMessage(id: "q2", role: "user", content: "Plan morgen een belletje met Lars en mail hem dat ik bel."),
                ChatMessage(id: "r2", role: "assistant", content: "Ik heb een voorstel klaargezet voor morgen om half vier, en een korte mail aan Lars.", widgets: [.event(event), .mail(draft)]),
            ]
            return messages
        }
        return [
            ChatMessage(id: "q2", role: "user", content: "Zet de voorbereiding in mijn taken en mail Lars dat ik bel."),
            ChatMessage(id: "r2", role: "assistant", content: "Gedaan. De taken staan in **Deze week** en de mail staat klaar.", widgets: [.tasks(tasks), .mail(draft), .event(event)]),
        ]
    }

    static let eviAnswer = "Morgen is het rustiger. Je begint om 9:00 met de **weekstart**, om 11:00 heb je de tandarts en om 13:00 de sprintplanning.\n\n- Tussen 9:30 en 11:00 heb je ruimte\n- Na 15:00 is je middag vrij\n\nZal ik iets inplannen?"
}
