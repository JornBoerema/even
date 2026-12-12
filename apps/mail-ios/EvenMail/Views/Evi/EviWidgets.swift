import SwiftUI

/// A card for what Evi made or found, by its kind (`components/widgets.tsx`).
struct WidgetView: View {
    let chatId: String
    let widget: ChatWidget

    var body: some View {
        switch widget {
        case .mail(let draft): DraftCard(chatId: chatId, draft: draft)
        case .tasks(let tasks): TasksCard(chatId: chatId, widget: tasks)
        case .note(let note): NoteCard(widget: note)
        case .event(let event): EventCard(chatId: chatId, widget: event)
        case .agenda(let agenda): AgendaCard(widget: agenda)
        case .change(let change): ChangeCard(chatId: chatId, widget: change)
        case .unknown: EmptyView()
        }
    }
}

/// A button the size of a card's foot.
struct SmallButton: View {
    enum Style { case primary, outline, ghost, destructive }

    let title: String
    var icon: String?
    var style: Style = .primary
    var busy = false
    var disabled = false
    let action: () -> Void

    var body: some View {
        let filled = style == .primary || style == .destructive
        Button(action: action) {
            HStack(spacing: 6) {
                if busy { ProgressView().controlSize(.small).tint(filled ? Theme.primaryForeground : Theme.foreground) } else if let icon { Icon(icon, size: 16) }
                Text(title).font(.inter(14, .medium, relativeTo: .subheadline)).lineLimit(1)
            }
            .foregroundStyle(filled ? Theme.primaryForeground : Theme.foreground)
            .padding(.horizontal, 13)
            .frame(height: 36)
            .background {
                switch style {
                case .primary: Capsule().fill(Theme.primary)
                case .destructive: Capsule().fill(Theme.destructive)
                case .outline: Capsule().fill(Theme.background).overlay(Capsule().strokeBorder(Theme.border))
                case .ghost: Capsule().fill(Color.clear)
                }
            }
            .opacity(disabled ? 0.45 : 1)
            .contentShape(Capsule())
        }
        .buttonStyle(PressStyle())
        .disabled(busy || disabled)
    }
}

/// What a card is and where it stands, with its small actions (undo, open) on
/// the right; under it the thing itself, and a foot for the one thing to press.
private struct WidgetCard<Actions: View, Content: View, Foot: View>: View {
    let icon: String
    let title: String
    var status: String?
    var done = false
    var gone = false
    @ViewBuilder var actions: Actions
    @ViewBuilder var content: Content
    @ViewBuilder var foot: Foot

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 10) {
                Icon(done ? "tick-02" : icon, size: 17)
                    .foregroundStyle(done ? Theme.accentText : Theme.mutedForeground)
                    .frame(width: 32, height: 32)
                    .background(Theme.background, in: RoundedRectangle(cornerRadius: 9, style: .continuous))
                    .overlay(RoundedRectangle(cornerRadius: 9, style: .continuous).strokeBorder(Theme.border))
                    .contentTransition(.opacity)
                VStack(alignment: .leading, spacing: 1) {
                    Text(title)
                        .font(.inter(14.5, .semibold, relativeTo: .subheadline))
                        .foregroundStyle(Theme.foreground)
                    if let status, !status.isEmpty {
                        Text(status)
                            .font(.inter(12.5, relativeTo: .caption))
                            .foregroundStyle(Theme.mutedForeground)
                    }
                }
                .lineLimit(1)
                Spacer(minLength: 4)
                actions
            }
            .padding(.leading, 10)
            .padding(.trailing, 4)
            .frame(minHeight: 52)
            content
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(Theme.background, in: RoundedRectangle(cornerRadius: 11, style: .continuous))
                .overlay(RoundedRectangle(cornerRadius: 11, style: .continuous).strokeBorder(Theme.border))
                .padding(.horizontal, 5)
                .padding(.bottom, 5)
            foot
        }
        .background(Theme.sidebar, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 16, style: .continuous).strokeBorder(Theme.border))
        .opacity(gone ? 0.6 : 1)
        .animation(.snappy(duration: 0.25), value: done)
        .animation(.snappy(duration: 0.25), value: gone)
        .accessibilityElement(children: .contain)
    }
}

private extension WidgetCard where Foot == EmptyView {
    init(icon: String, title: String, status: String? = nil, done: Bool = false, gone: Bool = false, @ViewBuilder actions: () -> Actions, @ViewBuilder content: () -> Content) {
        self.init(icon: icon, title: title, status: status, done: done, gone: gone, actions: actions, content: content) { EmptyView() }
    }
}

private struct CardAction: View {
    let icon: String
    let label: String
    var disabled = false
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            Icon(icon, size: 18)
                .foregroundStyle(Theme.mutedForeground)
                .frame(width: 40, height: 44)
                .contentShape(Rectangle())
        }
        .buttonStyle(PressStyle())
        .disabled(disabled)
        .accessibilityLabel(label)
    }
}

/// The foot of a card: what to press, at the right.
private struct CardFoot<Content: View>: View {
    @ViewBuilder var content: Content

    var body: some View {
        HStack(spacing: 6) {
            Spacer(minLength: 0)
            content
        }
        .padding(.horizontal, 8)
        .padding(.bottom, 8)
        .padding(.top, 3)
    }
}

/// A wall time as the cards carry it, read as written.
private func whenText(_ start: String, _ end: String, allDay: Bool) -> String {
    guard let from = PlanTime.readWall(start), let to = PlanTime.readWall(end) else { return "" }
    return PlanTime.when(from: from, to: to, allDay: allDay).capitalizedFirst
}

// MARK: A mail Evi wrote

/// A mail Evi wrote, to change and send from the conversation
/// (`components/draft-card.tsx`). It goes out through the mail app's own send
/// route, and only when the person presses send.
private struct DraftCard: View {
    let chatId: String
    let draft: MailDraft

    @Environment(EviStore.self) private var evi
    @Environment(MailStore.self) private var mail
    @Environment(Navigator.self) private var navigator
    @State private var accountId: String
    @State private var to: String
    @State private var subject: String
    @State private var text: String
    @State private var busy: String?

    init(chatId: String, draft: MailDraft) {
        self.chatId = chatId
        self.draft = draft
        _accountId = State(initialValue: draft.accountId)
        _to = State(initialValue: draft.to.map { $0.name?.isEmpty == false ? "\($0.name!) <\($0.email)>" : $0.email }.joined(separator: ", "))
        _subject = State(initialValue: draft.subject)
        _text = State(initialValue: draft.body)
    }

    private var senders: [MailAccount] { mail.accounts.filter { $0.isActive && !$0.isSplit } }
    private var account: MailAccount? { mail.account(accountId) }
    private var isReply: Bool { draft.reply != nil }
    private var signature: MailSignature? { mail.signature(for: account, reply: isReply) }

    /// "Anna <anna@x.nl>, piet@y.nl" as addresses, or nil when one of them isn't an address.
    private var recipients: [MailAddress]? {
        let parts = to.split(whereSeparator: { $0 == "," || $0 == ";" }).map { $0.trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty }
        let parsed = parts.compactMap(parseAddress)
        return parsed.count == parts.count && !parsed.isEmpty ? parsed : nil
    }

    private var ready: Bool {
        recipients != nil && !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && account != nil
    }

    var body: some View {
        let sent = draft.sent
        WidgetCard(
            icon: "mail-01", title: sent ? t("Sent", "Verzonden") : isReply ? t("Reply", "Antwoord") : t("New mail", "Nieuwe mail"),
            status: sent ? sentText : t("Draft, not sent yet", "Concept, nog niet verzonden"), done: sent
        ) {
            CardAction(icon: "copy-01", label: t("Copy", "Kopiëren")) {
                UIPasteboard.general.string = text
                evi.notify(Toast(message: t("Copied", "Gekopieerd")))
            }
        } content: {
            VStack(alignment: .leading, spacing: 0) {
                if senders.count > 1, !sent {
                    row(t("From", "Van")) {
                        Menu {
                            ForEach(senders) { sender in
                                Button { accountId = sender.id } label: {
                                    if sender.id == accountId { Label(sender.email, systemImage: "checkmark") } else { Text(sender.email) }
                                }
                            }
                        } label: {
                            HStack(spacing: 4) {
                                Text(account?.email ?? draft.from).font(.inter(15, relativeTo: .subheadline)).foregroundStyle(Theme.foreground).lineLimit(1)
                                Icon("unfold-more", size: 14).foregroundStyle(Theme.mutedForeground)
                                Spacer(minLength: 0)
                            }
                            .contentShape(Rectangle())
                        }
                    }
                    divider
                }
                row(t("To", "Aan")) {
                    TextField("", text: $to)
                        .keyboardType(.emailAddress)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                }
                divider
                if !isReply || sent {
                    row(t("Subject", "Onderwerp")) { TextField("", text: $subject) }
                    divider
                }
                TextField("", text: $text, axis: .vertical)
                    .font(.inter(15.5))
                    .foregroundStyle(Theme.foreground)
                    .lineSpacing(3)
                    .padding(.horizontal, 12)
                    .padding(.vertical, 11)
                    .accessibilityLabel(t("Text of the mail", "Tekst van de mail"))
                if let signature, !sent {
                    divider
                    Text(t("Your signature “\(signature.name)” goes under it.", "Je handtekening “\(signature.name)” komt eronder."))
                        .font(.inter(12.5, relativeTo: .caption))
                        .foregroundStyle(Theme.mutedForeground)
                        .padding(.horizontal, 12)
                        .padding(.vertical, 9)
                }
            }
            .disabled(sent || busy != nil)
        } foot: {
            if !sent {
                CardFoot {
                    SmallButton(title: t("Open in mail", "Openen in mail"), style: .ghost, busy: busy == "opening", disabled: account == nil || busy != nil) { Task { await openInMail() } }
                    SmallButton(title: t("Send", "Versturen"), icon: "sent", busy: busy == "sending", disabled: !ready || busy != nil) { Task { await send() } }
                }
            }
        }
        .task { if mail.signatures.isEmpty { await mail.loadSignatures() } }
    }

    private var sentText: String? {
        guard let sentAt = draft.sentAt, let date = PlanTime.read(sentAt, allDay: false) else { return nil }
        return t("Sent at \(PlanTime.clock(date))", "Verzonden om \(PlanTime.clock(date))")
    }

    private var divider: some View { Rectangle().fill(Theme.border).frame(height: 1) }

    private func row<Content: View>(_ label: String, @ViewBuilder content: () -> Content) -> some View {
        HStack(spacing: 10) {
            Text(label).font(.inter(13.5, relativeTo: .footnote)).foregroundStyle(Theme.mutedForeground)
            content().font(.inter(15, relativeTo: .subheadline)).foregroundStyle(Theme.foreground)
        }
        .padding(.horizontal, 12)
        .frame(minHeight: 42)
    }

    private struct Outgoing: Encodable {
        var messageId: String?
        var to: [MailAddress]
        var cc: [MailAddress]
        var bcc: [MailAddress]?
        var subject: String?
        var text: String
        var html: String
        var attachments: [AttachmentRef] = []
        var inline: [InlineUpload]
        var draftId: String?
        var attachmentsChanged: Bool?
        var reply: SavedReply?
        /// Saving a draft: the API wants `draftId` named even when there is none yet.
        var isDraft = false

        struct SavedReply: Encodable { let threadId: String }

        private enum CodingKeys: String, CodingKey { case messageId, to, cc, bcc, subject, text, html, attachments, inline, draftId, attachmentsChanged, reply }

        func encode(to encoder: Encoder) throws {
            var container = encoder.container(keyedBy: CodingKeys.self)
            try container.encodeIfPresent(messageId, forKey: .messageId)
            try container.encode(to, forKey: .to)
            try container.encode(cc, forKey: .cc)
            try container.encodeIfPresent(bcc, forKey: .bcc)
            try container.encodeIfPresent(subject, forKey: .subject)
            try container.encode(text, forKey: .text)
            try container.encode(html, forKey: .html)
            try container.encode(attachments, forKey: .attachments)
            try container.encode(inline, forKey: .inline)
            if isDraft { try container.encode(draftId, forKey: .draftId) }
            try container.encodeIfPresent(attachmentsChanged, forKey: .attachmentsChanged)
            try container.encodeIfPresent(reply, forKey: .reply)
        }
    }

    /// The text as mail, with the mailbox's signature under it when it has one.
    private func outgoing(signed: Bool) -> Outgoing {
        var body = text.trimmingCharacters(in: .whitespacesAndNewlines)
        var html = textToEmailHtml(body)
        var inline: [InlineUpload] = []
        if signed, let signature {
            let prepared = withInlineImages(signature.html)
            inline = prepared.inline
            body = "\(body)\n\n\(plainText(signature.html))"
            html += "<br>\(prepared.html)"
        }
        return Outgoing(to: recipients ?? [], cc: draft.cc, text: body, html: wrapEmailHtml(html), inline: inline)
    }

    private struct SentPatch: Encodable {
        let status = "sent"
        let accountId: String
        let from: String
        let to: [MailAddress]
        let cc: [MailAddress]
        let subject: String
        let body: String
    }

    private func send() async {
        guard ready, busy == nil, let account, let recipients else { return }
        busy = "sending"
        defer { busy = nil }
        var message = outgoing(signed: true)
        do {
            if !Demo.enabled {
                if let reply = draft.reply, accountId == draft.accountId {
                    message.messageId = reply.providerMessageId
                    try await API.run(conversationPath(reply.messageId, "/reply"), message)
                    mail.forget(detail: reply.messageId)
                } else {
                    message.bcc = []
                    message.subject = subject.trimmingCharacters(in: .whitespaces)
                    try await API.run("/api/mail/accounts/\(account.id.queryEncoded)/send", message)
                }
            }
            let body = text.trimmingCharacters(in: .whitespacesAndNewlines)
            let title = subject.trimmingCharacters(in: .whitespaces)
            evi.change(draft.id, in: chatId) { card in
                var next = draft
                next.status = "sent"
                next.accountId = account.id
                next.from = account.email
                next.to = recipients
                next.subject = title
                next.body = body
                next.sentAt = PlanTime.instant(Date())
                card = .mail(next)
            }
            UINotificationFeedbackGenerator().notificationOccurred(.success)
            evi.notify(Toast(message: t("Mail sent", "Mail verzonden")))
            await evi.keep(draft.id, in: chatId, SentPatch(accountId: account.id, from: account.email, to: recipients, cc: draft.cc, subject: title, body: body))
            mail.syncSoon()
        } catch {
            evi.notify(Toast(message: errorText(error), isError: true))
        }
    }

    private struct Saved: Decodable { let draftId: String }

    /// Saved as a draft in the mailbox, then opened in the composer to finish there.
    private func openInMail() async {
        guard busy == nil, let account else { return }
        busy = "opening"
        defer { busy = nil }
        var message = outgoing(signed: false)
        message.bcc = []
        message.subject = subject.trimmingCharacters(in: .whitespaces)
        message.isDraft = true
        message.attachmentsChanged = false
        if let reply = draft.reply, accountId == draft.accountId { message.reply = .init(threadId: reply.threadId) }
        do {
            guard !Demo.enabled else { return navigator.compose(draft: "demo", accountId: account.id) }
            let saved: Saved = try await API.post("/api/mail/accounts/\(account.id.queryEncoded)/drafts", message)
            navigator.compose(draft: saved.draftId, accountId: account.id)
        } catch {
            evi.notify(Toast(message: errorText(error), isError: true))
        }
    }
}

// MARK: Tasks: added by Evi, or found to tick off

private struct TasksCard: View {
    let chatId: String
    let widget: TasksWidget

    @Environment(EviStore.self) private var evi
    @State private var busy = false

    var body: some View {
        let removed = widget.removed == true
        let added = widget.mode == "added"
        let lists = Set(widget.items.map(\.listId))
        let listName = lists.count == 1 ? widget.items.first?.listName : nil
        let open = widget.items.filter { !$0.completed }.count
        let title = removed
            ? t("Tasks taken back", "Taken teruggedraaid")
            : added ? (widget.items.count == 1 ? t("Task added", "Taak toegevoegd") : t("\(widget.items.count) tasks added", "\(widget.items.count) taken toegevoegd")) : t("Tasks", "Taken")
        let status: String? = removed ? nil : listName.map { added ? t("In \($0)", "In \($0)") : $0 } ?? t("\(open) open", "\(open) open")
        WidgetCard(icon: "check-list", title: title, status: status, gone: removed) {
            if !removed, added {
                CardAction(icon: "undo-02", label: t("Undo", "Ongedaan maken"), disabled: busy) {
                    busy = true
                    Task {
                        await evi.removeTasks(widget, in: chatId)
                        busy = false
                    }
                }
            }
        } content: {
            if !removed {
                VStack(alignment: .leading, spacing: 0) {
                    ForEach(widget.items) { item in
                        Button {
                            UIImpactFeedbackGenerator(style: .light).impactOccurred()
                            withAnimation(.snappy(duration: 0.2)) { evi.toggle(item, of: widget, in: chatId) }
                        } label: {
                            HStack(spacing: 11) {
                                RoundedRectangle(cornerRadius: 6, style: .continuous)
                                    .fill(item.completed ? Theme.primary : .clear)
                                    .overlay(RoundedRectangle(cornerRadius: 6, style: .continuous).strokeBorder(item.completed ? Theme.primary : Theme.input, lineWidth: 1.5))
                                    .overlay { if item.completed { Icon("tick-02", size: 14).foregroundStyle(Theme.primaryForeground) } }
                                    .frame(width: 21, height: 21)
                                Text(item.title)
                                    .font(.inter(15.5))
                                    .strikethrough(item.completed)
                                    .foregroundStyle(item.completed ? Theme.mutedForeground : Theme.foreground)
                                    .multilineTextAlignment(.leading)
                                Spacer(minLength: 6)
                                if listName == nil {
                                    Text(item.listName).font(.inter(12.5, relativeTo: .caption)).foregroundStyle(Theme.mutedForeground).lineLimit(1)
                                }
                            }
                            .padding(.horizontal, 12)
                            .padding(.vertical, 9)
                            .frame(minHeight: 44)
                            .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        .accessibilityAddTraits(item.completed ? .isSelected : [])
                    }
                }
                .padding(.vertical, 3)
            }
        }
    }
}

// MARK: A note Evi wrote, added to or found

private struct NoteCard: View {
    let widget: NoteWidget

    var body: some View {
        let status = widget.mode == "created" ? t("New note", "Nieuwe notitie") : widget.mode == "added" ? t("Added to the note", "Aangevuld in de notitie") : t("Note", "Notitie")
        WidgetCard(icon: "note-01", title: widget.title.isEmpty ? t("Note", "Notitie") : widget.title, status: status) {
            EmptyView()
        } content: {
            if !widget.markdown.isEmpty {
                MarkdownView(text: widget.markdown, size: 15)
                    .padding(.horizontal, 12)
                    .padding(.vertical, 11)
            }
        }
    }
}

// MARK: An event Evi proposes, added from the card

private struct EventCard: View {
    let chatId: String
    let widget: EventWidget

    @Environment(EviStore.self) private var evi
    @Environment(PlanStore.self) private var plan
    @Environment(Navigator.self) private var navigator
    @State private var title: String
    @State private var location: String
    @State private var busy = false

    init(chatId: String, widget: EventWidget) {
        self.chatId = chatId
        self.widget = widget
        _title = State(initialValue: widget.title)
        _location = State(initialValue: widget.location)
    }

    var body: some View {
        let added = widget.added
        WidgetCard(
            icon: "calendar-add-01", title: added ? t("In your calendar", "In je agenda gezet") : t("New event", "Nieuwe afspraak"),
            status: added ? widget.calendarName : t("For \(widget.calendarName), not added yet", "Voor \(widget.calendarName), nog niet toegevoegd"), done: added
        ) {
            CardAction(icon: "arrow-up-right-01", label: t("Open in calendar", "Openen in agenda")) {
                navigator.openPlan(plan, day: widget.start, event: widget.eventId.map { "\(widget.accountId):\(widget.calendarId):\($0)" })
            }
        } content: {
            VStack(alignment: .leading, spacing: 8) {
                TextField("", text: $title, prompt: Text(t("Title", "Titel")).foregroundStyle(Theme.mutedForeground))
                    .font(.inter(17, .semibold, relativeTo: .headline))
                    .foregroundStyle(Theme.foreground)
                    .disabled(added)
                Text(whenText(widget.start, widget.end, allDay: widget.allDay))
                    .font(.inter(14.5, relativeTo: .subheadline))
                    .foregroundStyle(Theme.foreground)
                if !location.isEmpty || !added {
                    HStack(spacing: 8) {
                        Icon("location-01", size: 16).foregroundStyle(Theme.mutedForeground)
                        TextField("", text: $location, prompt: Text(t("Add a location", "Locatie toevoegen")).foregroundStyle(Theme.mutedForeground))
                            .font(.inter(14.5, relativeTo: .subheadline))
                            .foregroundStyle(Theme.foreground)
                            .disabled(added)
                    }
                }
                if !widget.attendees.isEmpty {
                    HStack(alignment: .top, spacing: 8) {
                        Icon("user-multiple", size: 16).foregroundStyle(Theme.mutedForeground)
                        Text(widget.attendees.map(\.label).joined(separator: ", "))
                            .font(.inter(14.5, relativeTo: .subheadline))
                            .foregroundStyle(Theme.foreground)
                    }
                }
                if !widget.description.isEmpty {
                    Text(widget.description)
                        .font(.inter(13.5, relativeTo: .footnote))
                        .foregroundStyle(Theme.mutedForeground)
                        .lineLimit(4)
                }
            }
            .padding(.horizontal, 12)
            .padding(.vertical, 11)
        } foot: {
            if !added {
                CardFoot {
                    SmallButton(title: busy ? t("Adding…", "Toevoegen…") : t("Add to calendar", "Zet in agenda"), icon: "calendar-add-01", busy: busy, disabled: title.trimmingCharacters(in: .whitespaces).isEmpty) {
                        Task { await add() }
                    }
                }
            }
        }
    }

    private struct AddedPatch: Encodable {
        let status = "added"
        let eventId: String
        let accountId: String
        let calendarId: String
        let calendarName: String
        let title: String
        let start: String
        let end: String
        let allDay: Bool
        let location: String
        let description: String
    }

    private func add() async {
        guard !busy else { return }
        busy = true
        defer { busy = false }
        let name = title.trimmingCharacters(in: .whitespaces)
        let place = location.trimmingCharacters(in: .whitespaces)
        do {
            let event = try await plan.create(
                accountId: widget.accountId, calendarId: widget.calendarId,
                EventInput(title: name, start: widget.start, end: widget.end, allDay: widget.allDay, timeZone: widget.timeZone, location: place, description: widget.description, attendees: widget.attendees)
            )
            withAnimation(.snappy(duration: 0.25)) {
                evi.change(widget.id, in: chatId) { card in
                    var next = widget
                    next.status = "added"
                    next.title = name
                    next.location = place
                    next.eventId = event?.eventId
                    card = .event(next)
                }
            }
            UINotificationFeedbackGenerator().notificationOccurred(.success)
            evi.notify(Toast(message: t("Event added", "Afspraak toegevoegd")))
            if let event {
                await evi.keep(widget.id, in: chatId, AddedPatch(
                    eventId: event.eventId, accountId: widget.accountId, calendarId: widget.calendarId, calendarName: widget.calendarName,
                    title: name, start: widget.start, end: widget.end, allDay: widget.allDay, location: place, description: widget.description
                ))
            }
        } catch {
            evi.notify(Toast(message: errorText(error), isError: true))
        }
    }
}

// MARK: An event Evi changed, moved or deleted

private struct ChangeCard: View {
    let chatId: String
    let widget: ChangeWidget

    @Environment(EviStore.self) private var evi
    @Environment(PlanStore.self) private var plan
    @Environment(Navigator.self) private var navigator
    @State private var busy = false

    var body: some View {
        let action = widget.action
        let before = widget.before
        let after = widget.after ?? before
        let pending = widget.status == "pending"
        let done = widget.status == "done"
        // What the calendar holds now: the new event once done, the old one otherwise.
        let shown = done ? after : before
        let gone = (action == "delete" && done) || widget.status == "cancelled"
        let canUndo = done && widget.series != true && widget.invitation != true
        let timeChanged = action != "delete" && (before.start != after.start || before.end != after.end || before.allDay != after.allDay)
        WidgetCard(
            icon: action == "delete" ? "calendar-remove-01" : "calendar-03", title: title(after),
            status: done && !canUndo ? "\(shown.calendarName) · \(t("Can't be undone", "Kan niet ongedaan worden"))" : shown.calendarName,
            done: done, gone: gone
        ) {
            if canUndo { CardAction(icon: "undo-02", label: t("Undo", "Ongedaan maken"), disabled: busy) { run("undo") } }
            CardAction(icon: "arrow-up-right-01", label: t("Open in calendar", "Openen in agenda")) {
                navigator.openPlan(plan, day: shown.start, event: gone ? nil : shown.key)
            }
        } content: {
            VStack(alignment: .leading, spacing: 5) {
                Text(after.title.isEmpty ? t("(no title)", "(geen titel)") : after.title)
                    .font(.inter(17, .semibold, relativeTo: .headline))
                    .strikethrough(action == "delete" && done)
                    .foregroundStyle(Theme.foreground)
                if after.title != before.title { was(before.title.isEmpty ? t("(no title)", "(geen titel)") : before.title) }
                Text(whenText(after.start, after.end, allDay: after.allDay))
                    .font(.inter(14.5, relativeTo: .subheadline))
                    .foregroundStyle(Theme.foreground)
                    .padding(.top, 2)
                if timeChanged { was(whenText(before.start, before.end, allDay: before.allDay)) }
                if !after.location.isEmpty {
                    HStack(spacing: 8) {
                        Icon("location-01", size: 16).foregroundStyle(Theme.mutedForeground)
                        Text(after.location).font(.inter(14.5, relativeTo: .subheadline)).foregroundStyle(Theme.foreground)
                    }
                    .padding(.top, 2)
                }
                if !before.attendees.isEmpty {
                    HStack(alignment: .top, spacing: 8) {
                        Icon("user-multiple", size: 16).foregroundStyle(Theme.mutedForeground)
                        Text(before.attendees.map(\.label).joined(separator: ", ")).font(.inter(14.5, relativeTo: .subheadline)).foregroundStyle(Theme.foreground)
                    }
                    .padding(.top, 2)
                }
            }
            .padding(.horizontal, 12)
            .padding(.vertical, 11)
        } foot: {
            if pending {
                VStack(alignment: .leading, spacing: 4) {
                    if widget.guests {
                        Text(before.attendees.count == 1 ? t("The guest gets a mail about it.", "De gast krijgt daar een mail over.") : t("\(before.attendees.count) guests get a mail about it.", "\(before.attendees.count) gasten krijgen daar een mail over."))
                            .font(.inter(12.5, relativeTo: .caption))
                            .foregroundStyle(Theme.mutedForeground)
                            .padding(.horizontal, 12)
                    }
                    CardFoot {
                        SmallButton(title: t("Cancel", "Annuleren"), style: .ghost, disabled: busy) { run("cancel") }
                        SmallButton(
                            title: action == "delete" ? t("Delete", "Verwijderen") : action == "move" ? t("Move", "Verplaatsen") : t("Change", "Aanpassen"),
                            style: action == "delete" ? .destructive : .primary, busy: busy
                        ) { run("confirm") }
                    }
                }
            }
        }
    }

    private func was(_ text: String) -> some View {
        Text(text)
            .font(.inter(13.5, relativeTo: .footnote))
            .strikethrough()
            .foregroundStyle(Theme.mutedForeground)
    }

    private func title(_ after: EventSnapshot) -> String {
        switch (widget.status, widget.action) {
        case ("pending", "delete"): t("Delete event?", "Afspraak verwijderen?")
        case ("pending", "move"): t("Move to \(after.calendarName)?", "Verplaatsen naar \(after.calendarName)?")
        case ("pending", _): t("Change event?", "Afspraak aanpassen?")
        case ("undone", _): t("Taken back", "Teruggedraaid")
        case ("cancelled", _): t("Not done", "Niet gedaan")
        case (_, "delete"): t("Event deleted", "Afspraak verwijderd")
        case (_, "move"): t("Moved to \(after.calendarName)", "Verplaatst naar \(after.calendarName)")
        default: t("Event changed", "Afspraak aangepast")
        }
    }

    private func run(_ op: String) {
        guard !busy else { return }
        busy = true
        Task {
            defer { busy = false }
            do {
                try await evi.apply(op, to: widget, in: chatId)
                if op == "undo" { evi.notify(Toast(message: t("Taken back", "Teruggedraaid"))) }
                if op == "confirm" { evi.notify(Toast(message: t("Done", "Gedaan"))) }
                // The calendar shows it as it is now.
                await plan.reload()
            } catch {
                evi.notify(Toast(message: errorText(error), isError: true))
            }
        }
    }
}

// MARK: A stretch of the agenda

private struct AgendaCard: View {
    let widget: AgendaWidget

    @Environment(PlanStore.self) private var plan
    @Environment(Navigator.self) private var navigator

    /// The day an event falls on here, as YYYY-MM-DD.
    private func day(_ event: AgendaEvent) -> String {
        if event.allDay { return String(event.start.prefix(10)) }
        return PlanTime.read(event.start, allDay: false).map(PlanTime.dayKey) ?? String(event.start.prefix(10))
    }

    private var days: [(String, [AgendaEvent])] {
        var order: [String] = []
        var lists: [String: [AgendaEvent]] = [:]
        for event in widget.events {
            // Events running into the stretch from before count on its first day.
            let key = max(day(event), widget.from)
            if lists[key] == nil { order.append(key) }
            lists[key, default: []].append(event)
        }
        return order.map { ($0, lists[$0] ?? []) }
    }

    private func name(_ key: String) -> String {
        PlanTime.day(key).map { PlanTime.shortDay($0).capitalizedFirst } ?? key
    }

    var body: some View {
        let single = widget.from == widget.to
        WidgetCard(icon: "calendar-03", title: t("Calendar", "Agenda"), status: single ? name(widget.from) : "\(name(widget.from)) – \(name(widget.to))") {
            CardAction(icon: "arrow-up-right-01", label: t("Open in calendar", "Openen in agenda")) { navigator.openPlan(plan, day: widget.from) }
        } content: {
            if widget.events.isEmpty {
                Text(t("Nothing planned.", "Niets gepland."))
                    .font(.inter(14.5, relativeTo: .subheadline))
                    .foregroundStyle(Theme.mutedForeground)
                    .padding(.horizontal, 12)
                    .padding(.vertical, 12)
            } else {
                VStack(alignment: .leading, spacing: 0) {
                    ForEach(days, id: \.0) { key, events in
                        if !single {
                            Text(name(key))
                                .font(.inter(12.5, .medium, relativeTo: .caption))
                                .foregroundStyle(Theme.mutedForeground)
                                .padding(.horizontal, 12)
                                .padding(.top, 10)
                                .padding(.bottom, 2)
                        }
                        ForEach(events) { event in
                            Button { navigator.openPlan(plan, day: key, event: event.id) } label: {
                                HStack(alignment: .firstTextBaseline, spacing: 10) {
                                    Text(event.allDay ? t("All day", "Hele dag") : PlanTime.read(event.start, allDay: false).map(PlanTime.clock) ?? "")
                                        .font(.inter(13.5, relativeTo: .footnote))
                                        .monospacedDigit()
                                        .foregroundStyle(Theme.mutedForeground)
                                        .frame(width: 64, alignment: .leading)
                                    Circle()
                                        .fill(Color(hex: event.color) ?? Theme.accountColor(0))
                                        .frame(width: 8, height: 8)
                                        .alignmentGuide(.firstTextBaseline) { $0[.bottom] + 3 }
                                    VStack(alignment: .leading, spacing: 1) {
                                        Text(event.title.isEmpty ? t("(no title)", "(geen titel)") : event.title)
                                            .font(.inter(15, .medium, relativeTo: .subheadline))
                                            .foregroundStyle(Theme.foreground)
                                            .multilineTextAlignment(.leading)
                                        if let location = event.location, !location.isEmpty {
                                            Text(location).font(.inter(12.5, relativeTo: .caption)).foregroundStyle(Theme.mutedForeground).lineLimit(1)
                                        }
                                    }
                                    Spacer(minLength: 0)
                                }
                                .padding(.horizontal, 12)
                                .padding(.vertical, 8)
                                .contentShape(Rectangle())
                            }
                            .buttonStyle(RowPressStyle())
                        }
                    }
                }
                .padding(.vertical, 3)
                .clipShape(RoundedRectangle(cornerRadius: 11, style: .continuous))
            }
        }
    }
}
