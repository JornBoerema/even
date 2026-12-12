import Foundation
import SwiftUI

// Evi, the assistant (`apps/evi-web/src/lib/chats.ts`, `apps/api/src/evi`):
// conversations with a language model, kept per person. What Evi makes or finds
// comes back as cards under its answer.

struct ChatSummary: Codable, Identifiable, Hashable {
    let id: String
    var title: String
    var updatedAt: Date
}

/// A mail Evi found or read; the answer points at it as [n].
struct ChatSource: Codable, Hashable, Identifiable {
    var n: Int
    let messageId: String
    let accountId: String
    let subject: String
    let from: String
    let date: String

    var id: Int { n }
}

/// A mail Evi wrote for the person to send from the conversation (`EviDraft`).
struct MailDraft: Codable, Hashable {
    struct Reply: Codable, Hashable {
        let messageId: String
        let providerMessageId: String
        let threadId: String
    }

    let id: String
    var accountId: String
    var from: String
    var to: [MailAddress]
    var cc: [MailAddress]
    var subject: String
    var body: String
    var reply: Reply?
    var status: String
    var sentAt: String?

    var sent: Bool { status == "sent" }
}

struct TaskItem: Codable, Hashable, Identifiable {
    let id: String
    var title: String
    var completed: Bool
    let listId: String
    let listName: String
}

/// Tasks Evi added (with a way to take them back), or found and shows to tick off.
struct TasksWidget: Codable, Hashable {
    let id: String
    let mode: String
    var items: [TaskItem]
    var removed: Bool?
}

/// A note Evi wrote, added to, or points at.
struct NoteWidget: Codable, Hashable {
    let id: String
    let mode: String
    let noteId: String
    let title: String
    let markdown: String
}

/// An event Evi proposes; added to the calendar from the card, never by Evi itself.
struct EventWidget: Codable, Hashable {
    let id: String
    var status: String
    let accountId: String
    let calendarId: String
    let calendarName: String
    var title: String
    /// Local wall time "2026-11-16T09:30", or a date when all day (end exclusive).
    let start: String
    let end: String
    let allDay: Bool
    let timeZone: String
    var location: String
    let description: String
    let attendees: [PlanPerson]
    var eventId: String?

    var added: Bool { status == "added" }
}

struct AgendaEvent: Codable, Hashable, Identifiable {
    let eventId: String
    let accountId: String
    let calendarId: String
    let title: String
    let start: String
    let end: String
    let allDay: Bool
    let location: String?
    let color: String?

    private enum CodingKeys: String, CodingKey { case eventId = "id", accountId, calendarId, title, start, end, allDay, location, color }

    var id: String { "\(accountId):\(calendarId):\(eventId)" }
}

/// A stretch of the agenda, as it was when Evi read it.
struct AgendaWidget: Codable, Hashable {
    let id: String
    /// Dates in the person's time zone, `to` included.
    let from: String
    let to: String
    let timeZone: String
    let events: [AgendaEvent]
}

/// An event as it was or became, enough to put it back.
struct EventSnapshot: Codable, Hashable {
    let accountId: String
    let calendarId: String
    let calendarName: String
    let eventId: String
    let title: String
    let start: String
    let end: String
    let allDay: Bool
    let location: String
    let description: String
    let attendees: [PlanPerson]

    var key: String { "\(accountId):\(calendarId):\(eventId)" }
}

/// An event Evi changed, moved to another calendar or deleted. Done at once and
/// taken back from the card, unless other people are invited: then it asks first.
struct ChangeWidget: Codable, Hashable {
    let id: String
    let action: String
    var status: String
    let timeZone: String
    let before: EventSnapshot
    let after: EventSnapshot?
    let guests: Bool
    let series: Bool?
    let invitation: Bool?
}

/// What Evi made or found in an answer, shown as a card under it (`EviWidget`).
enum ChatWidget: Decodable, Hashable, Identifiable {
    case mail(MailDraft)
    case tasks(TasksWidget)
    case note(NoteWidget)
    case event(EventWidget)
    case agenda(AgendaWidget)
    case change(ChangeWidget)
    /// A kind this version doesn't know yet.
    case unknown(String)

    private enum CodingKeys: String, CodingKey { case kind, id }

    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        // Widgets kept before there were other kinds than mail have no kind.
        let kind = try container.decodeIfPresent(String.self, forKey: .kind) ?? "mail"
        switch kind {
        case "mail": self = .mail(try MailDraft(from: decoder))
        case "tasks": self = .tasks(try TasksWidget(from: decoder))
        case "note": self = .note(try NoteWidget(from: decoder))
        case "event": self = .event(try EventWidget(from: decoder))
        case "agenda": self = .agenda(try AgendaWidget(from: decoder))
        case "change": self = .change(try ChangeWidget(from: decoder))
        default: self = .unknown((try? container.decode(String.self, forKey: .id)) ?? UUID().uuidString)
        }
    }

    var id: String {
        switch self {
        case .mail(let widget): widget.id
        case .tasks(let widget): widget.id
        case .note(let widget): widget.id
        case .event(let widget): widget.id
        case .agenda(let widget): widget.id
        case .change(let widget): widget.id
        case .unknown(let id): id
        }
    }
}

/// A card that can't be read doesn't take the answer down with it.
private struct Lenient<Value: Decodable>: Decodable {
    let value: Value?

    init(from decoder: Decoder) throws { value = try? Value(from: decoder) }
}

struct ChatMessage: Decodable, Identifiable, Hashable {
    let id: String
    let role: String
    var content: String
    var sources: [ChatSource]
    var widgets: [ChatWidget]

    var fromUser: Bool { role == "user" }

    private enum CodingKeys: String, CodingKey { case id, role, content, sources, widgets }

    init(id: String = UUID().uuidString.lowercased(), role: String, content: String, sources: [ChatSource] = [], widgets: [ChatWidget] = []) {
        self.id = id
        self.role = role
        self.content = content
        self.sources = sources
        self.widgets = widgets
    }

    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        id = try container.decode(String.self, forKey: .id)
        role = try container.decode(String.self, forKey: .role)
        content = try container.decodeIfPresent(String.self, forKey: .content) ?? ""
        sources = (try? container.decodeIfPresent([ChatSource].self, forKey: .sources)) ?? []
        widgets = ((try? container.decodeIfPresent([Lenient<ChatWidget>].self, forKey: .widgets)) ?? []).compactMap(\.value)
    }
}

/// The answer while it is written.
struct EviReply: Equatable {
    enum Status { case waiting, writing, failed, stopped }

    var status: Status
    var text = ""
    /// What Evi is looking up before it answers.
    var activity: String?
    var query: String?
    var sources: [ChatSource] = []
    var widgets: [ChatWidget] = []
    var error: String?

    var busy: Bool { status == .waiting || status == .writing }
}

/// How much of the month's allowance is used (`GET /api/evi/usage`).
struct EviAllowance: Decodable {
    let spentMicros: Double
    let limitMicros: Double
    let chatLimitMicros: Double
    let resetsAt: Date
}

/// A mailbox Evi may read or not, and how much of it is read.
struct EviMailbox: Decodable, Identifiable {
    let accountId: String
    let email: String
    var enabled: Bool
    let total: Int
    var indexed: Int

    var id: String { accountId }
}

/// The answer with the mails it points at numbered 1, 2, 3 in the order they are
/// first cited, and those mails alone (as the server keeps it).
func renumberSources(_ text: String, _ sources: [ChatSource]) -> (text: String, sources: [ChatSource]) {
    guard !sources.isEmpty else { return (text, []) }
    let known = Dictionary(sources.map { ($0.n, $0) }, uniquingKeysWith: { first, _ in first })
    var order: [Int: Int] = [:]
    var cited: [ChatSource] = []
    for match in text.matches(of: #/\[(\d{1,2})\]/#) {
        guard let n = Int(match.1), let source = known[n], order[n] == nil else { continue }
        order[n] = order.count + 1
        var next = source
        next.n = order[n]!
        cited.append(next)
    }
    let renumbered = text.replacing(#/\[(\d{1,2})\](?!\()/#) { match in
        Int(match.1).flatMap { order[$0] }.map { "[\($0)]" } ?? String(match.0)
    }
    return (renumbered, cited)
}

@Observable
@MainActor
final class EviStore {
    let user: SessionUser

    var chats: [ChatSummary] = []
    var chatsLoaded = false
    /// The conversation on screen. A new one has its id before its first message.
    private(set) var current = UUID().uuidString.lowercased()
    private(set) var isNew = true
    /// Messages per conversation, as far as they were read.
    private(set) var threads: [String: [ChatMessage]] = [:]
    private(set) var loading: Set<String> = []
    private(set) var gone: Set<String> = []
    /// Answers being written, per conversation: one keeps coming in while another is open.
    private(set) var replies: [String: EviReply] = [:]
    /// Says what happened, through the app's toast.
    var notify: (Toast) -> Void = { _ in }
    /// Which calendars show and where new events go, for Evi to work with them as the person sees them.
    var calendars: () -> (shown: [String: Bool], defaultKey: String?) = { ([:], nil) }

    private var running: [String: Task<Void, Never>] = [:]

    init(user: SessionUser) {
        self.user = user
    }

    var messages: [ChatMessage] { threads[current] ?? [] }
    var reply: EviReply? { replies[current] }
    var busy: Bool { reply?.busy == true }
    var isLoading: Bool { loading.contains(current) }
    var isGone: Bool { gone.contains(current) }
    /// Nothing asked yet: the greeting shows.
    var isEmpty: Bool { messages.isEmpty && reply == nil && !isLoading }

    // MARK: Conversations

    private struct Chats: Decodable { let chats: [ChatSummary] }
    private struct Chat: Decodable { let messages: [ChatMessage] }

    func start() async {
        if Demo.enabled {
            chats = Demo.eviChats
            chatsLoaded = true
            threads[Demo.eviChats[0].id] = Demo.eviMessages
            if Demo.show == "evi-chat" || Demo.show == "evi-cards" { open(Demo.eviChats[0].id) }
            if Demo.show == "evi-thinking" {
                open(Demo.eviChats[0].id)
                threads[current] = [Demo.eviMessages[0]]
                replies[current] = EviReply(status: .waiting, activity: "calendar")
            }
            return
        }
        await loadChats()
    }

    func loadChats() async {
        guard !Demo.enabled else { return }
        do {
            let answer: Chats = try await API.get("/api/evi/chats")
            chats = answer.chats
        } catch {
            if !chatsLoaded { notify(Toast(message: errorText(error), isError: true)) }
        }
        chatsLoaded = true
    }

    func startNew() {
        guard !isNew || !messages.isEmpty else { return }
        current = UUID().uuidString.lowercased()
        isNew = true
    }

    func open(_ id: String) {
        guard id != current else { return }
        current = id
        isNew = false
        // A conversation only changes here: what was read is what there is.
        guard threads[id] == nil, !Demo.enabled else { return }
        loading.insert(id)
        Task {
            defer { loading.remove(id) }
            do {
                let chat: Chat = try await API.get("/api/evi/chats/\(id)")
                if threads[id] == nil { threads[id] = chat.messages }
            } catch let error as APIError where error.status == 404 {
                gone.insert(id)
            } catch {
                notify(Toast(message: errorText(error), isError: true))
                if current == id { startNew() }
            }
        }
    }

    private struct Rename: Encodable { let title: String }

    func rename(_ chat: ChatSummary, to title: String) {
        let title = title.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !title.isEmpty, let index = chats.firstIndex(where: { $0.id == chat.id }) else { return }
        chats[index].title = title
        guard !Demo.enabled else { return }
        Task {
            do { try await API.run("/api/evi/chats/\(chat.id)", Rename(title: title), method: "PATCH") } catch {
                notify(Toast(message: errorText(error), isError: true))
                await loadChats()
            }
        }
    }

    func delete(_ chat: ChatSummary) {
        stop(chat.id)
        chats.removeAll { $0.id == chat.id }
        threads[chat.id] = nil
        if current == chat.id { startNew() }
        notify(Toast(message: t("Conversation deleted", "Gesprek verwijderd")))
        guard !Demo.enabled else { return }
        Task {
            do { try await API.run("/api/evi/chats/\(chat.id)", method: "DELETE") } catch {
                notify(Toast(message: errorText(error), isError: true))
                await loadChats()
            }
        }
    }

    // MARK: Answers as they are written

    private struct Ask: Encodable {
        let content: String?
        let timeZone: String
        let shownCalendars: [String: Bool]?
        let defaultCalendar: String?
    }

    /// One line of the answer stream.
    private struct ReplyEvent: Decodable {
        let type: String
        let text: String?
        let status: String?
        let query: String?
        let widget: ChatWidget?
        let sources: [ChatSource]?

        private enum CodingKeys: String, CodingKey { case type, text, status, query, widget, sources }

        init(from decoder: Decoder) throws {
            let container = try decoder.container(keyedBy: CodingKeys.self)
            type = try container.decode(String.self, forKey: .type)
            text = try? container.decodeIfPresent(String.self, forKey: .text)
            status = try? container.decodeIfPresent(String.self, forKey: .status)
            query = try? container.decodeIfPresent(String.self, forKey: .query)
            widget = try? container.decodeIfPresent(ChatWidget.self, forKey: .widget)
            sources = try? container.decodeIfPresent([ChatSource].self, forKey: .sources)
        }
    }

    /// Sends a question (or, without one, asks again for the last) and reads the
    /// answer as it is written. The conversation is made on its first message.
    func send(_ content: String? = nil) {
        let id = current
        guard running[id] == nil else { return }
        if let content {
            threads[id, default: []].append(ChatMessage(role: "user", content: content))
            touch(id, title: content)
            isNew = false
        }
        replies[id] = EviReply(status: .waiting)
        running[id] = Task { [weak self] in
            await self?.read(id, content: content)
            self?.running[id] = nil
        }
    }

    func stop(_ id: String? = nil) {
        running[id ?? current]?.cancel()
    }

    /// Forgets an ended answer's note (failed, stopped), once something new happens.
    func clearReply() {
        if running[current] == nil { replies[current] = nil }
    }

    private func read(_ id: String, content: String?) async {
        var reply = EviReply(status: .waiting)
        func answer() -> ChatMessage {
            let cited = renumberSources(reply.text.trimmingCharacters(in: .whitespacesAndNewlines), reply.sources)
            return ChatMessage(role: "assistant", content: cited.text, sources: cited.sources, widgets: reply.widgets)
        }
        var written: Bool { !reply.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || !reply.widgets.isEmpty }
        do {
            if Demo.enabled {
                try await Task.sleep(for: .milliseconds(900))
                for word in Demo.eviAnswer.split(separator: " ", omittingEmptySubsequences: false) {
                    reply.text += (reply.text.isEmpty ? "" : " ") + word
                    reply.status = .writing
                    replies[id] = reply
                    try await Task.sleep(for: .milliseconds(45))
                }
            } else {
                let place = calendars()
                let body = Ask(
                    content: content, timeZone: TimeZone.current.identifier,
                    shownCalendars: place.shown.isEmpty ? nil : place.shown, defaultCalendar: place.defaultKey
                )
                let decoder = JSONDecoder()
                for try await line in API.lines("/api/evi/chats/\(id)/reply", body) {
                    guard let event = try? decoder.decode(ReplyEvent.self, from: Data(line.utf8)) else { continue }
                    switch event.type {
                    case "text":
                        reply.text += event.text ?? ""
                        reply.activity = nil
                    // A lead-in before looking something up is taken back.
                    case "discard": reply.text = ""
                    case "status":
                        reply.activity = event.status
                        reply.query = event.query
                    case "sources": reply.sources = event.sources ?? []
                    case "widget":
                        if let widget = event.widget { reply.widgets.append(widget) }
                        reply.activity = nil
                    default: break
                    }
                    reply.status = written ? .writing : .waiting
                    replies[id] = reply
                }
            }
            try Task.checkCancellation()
            guard written else { throw APIError(message: t("Evi couldn't answer just now.", "Evi kon nu even niet antwoorden."), status: 0) }
            threads[id, default: []].append(answer())
            replies[id] = nil
        } catch {
            if Task.isCancelled || error is CancellationError {
                // What was written so far stays, here as on the server.
                if written {
                    threads[id, default: []].append(answer())
                    replies[id] = nil
                } else {
                    replies[id] = EviReply(status: .stopped)
                }
            } else {
                if written { threads[id, default: []].append(answer()) }
                replies[id] = EviReply(status: .failed, error: (error as? APIError)?.message ?? (error is URLError ? errorText(error) : nil))
            }
        }
        await loadChats()
    }

    /// The conversation moves to the top of the list; a new one appears there at once.
    private func touch(_ id: String, title: String) {
        let line = title.split(whereSeparator: \.isWhitespace).joined(separator: " ")
        let short = line.count > 60 ? String(line.prefix(57)).trimmingCharacters(in: .whitespaces) + "…" : line
        let existing = chats.first { $0.id == id }
        chats.removeAll { $0.id == id }
        chats.insert(ChatSummary(id: id, title: existing?.title ?? short, updatedAt: Date()), at: 0)
    }

    // MARK: Cards

    /// Changes a card here at once, in whichever answer holds it.
    func change(_ widgetId: String, in chatId: String, _ edit: (inout ChatWidget) -> Void) {
        guard var messages = threads[chatId] else { return }
        for index in messages.indices {
            guard let at = messages[index].widgets.firstIndex(where: { $0.id == widgetId }) else { continue }
            edit(&messages[index].widgets[at])
        }
        threads[chatId] = messages
    }

    /// Keeps what the person did with a card (a mail sent, a task ticked, an
    /// event added), so it shows that way next time.
    func keep(_ widgetId: String, in chatId: String, _ patch: some Encodable) async {
        guard !Demo.enabled else { return }
        try? await API.run("/api/evi/chats/\(chatId)/widgets/\(widgetId.queryEncoded)", patch)
    }

    private struct Operation: Encodable { let op: String }
    private struct Changed: Decodable { let widget: ChangeWidget }

    /// A change Evi made to an event, confirmed, cancelled or taken back from
    /// its card. The server does it and answers the card as it stands now.
    func apply(_ op: String, to widget: ChangeWidget, in chatId: String) async throws {
        if Demo.enabled {
            change(widget.id, in: chatId) { item in
                var next = widget
                next.status = op == "undo" ? "undone" : op == "cancel" ? "cancelled" : "done"
                item = .change(next)
            }
            return
        }
        let answer: Changed = try await API.post("/api/evi/chats/\(chatId)/changes/\(widget.id.queryEncoded)", Operation(op: op))
        change(widget.id, in: chatId) { $0 = .change(answer.widget) }
    }

    // MARK: Tasks

    private struct TodoUpdate: Encodable {
        let type = "update-todo"
        let id: String
        let completed: Bool
    }
    private struct TodoDelete: Encodable {
        let type = "delete-todo"
        let id: String
    }
    struct TasksPatch: Encodable {
        struct Item: Encodable {
            let id: String
            let title: String
            let completed: Bool
        }
        var items: [Item]?
        var removed: Bool?
    }

    func toggle(_ item: TaskItem, of widget: TasksWidget, in chatId: String) {
        let completed = !item.completed
        func set(_ value: Bool) {
            change(widget.id, in: chatId) { card in
                guard case .tasks(var tasks) = card, let index = tasks.items.firstIndex(where: { $0.id == item.id }) else { return }
                tasks.items[index].completed = value
                card = .tasks(tasks)
            }
        }
        set(completed)
        guard !Demo.enabled else { return }
        Task {
            do {
                try await API.run("/api/workspace", TodoUpdate(id: item.id, completed: completed))
                await keep(widget.id, in: chatId, TasksPatch(items: [.init(id: item.id, title: item.title, completed: completed)]))
            } catch {
                set(item.completed)
                notify(Toast(message: errorText(error), isError: true))
            }
        }
    }

    /// Takes back what Evi added: the tasks go, the card says so.
    func removeTasks(_ widget: TasksWidget, in chatId: String) async {
        if !Demo.enabled {
            for item in widget.items { try? await API.run("/api/workspace", TodoDelete(id: item.id)) }
            await keep(widget.id, in: chatId, TasksPatch(removed: true))
        }
        change(widget.id, in: chatId) { card in
            guard case .tasks(var tasks) = card else { return }
            tasks.removed = true
            card = .tasks(tasks)
        }
        notify(Toast(message: t("Tasks removed", "Taken verwijderd")))
    }

    // MARK: Usage and reading mail

    func usage() async throws -> EviAllowance {
        if Demo.enabled {
            return EviAllowance(spentMicros: 1_300_000, limitMicros: 5_000_000, chatLimitMicros: 4_000_000, resetsAt: Date().addingTimeInterval(19 * 86_400))
        }
        return try await API.get("/api/evi/usage")
    }

    private struct Mailboxes: Decodable { let mailboxes: [EviMailbox] }
    private struct Reading: Encodable { let enabled: Bool }

    func mailboxes() async throws -> [EviMailbox] {
        if Demo.enabled {
            return [
                EviMailbox(accountId: "a1", email: "sam@example.com", enabled: true, total: 4210, indexed: 4210),
                EviMailbox(accountId: "a2", email: "sam@studio.example", enabled: true, total: 1890, indexed: 1240),
            ]
        }
        let answer: Mailboxes = try await API.get("/api/mail/evi-index")
        return answer.mailboxes
    }

    /// Allowing keeps the mailbox's text for Evi; stopping deletes it at once.
    func setReading(_ accountId: String, _ enabled: Bool) async throws {
        guard !Demo.enabled else { return }
        try await API.run("/api/mail/accounts/\(accountId.queryEncoded)/evi-index", Reading(enabled: enabled), method: "PUT")
    }
}

/// A mail Evi pointed at, from the text kept for Evi (`GET /api/evi/mail/:id`).
struct MailPreview: Decodable {
    let messageId: String
    let subject: String
    let fromName: String?
    let fromEmail: String?
    let to: String?
    let date: Date
    let body: String
}
