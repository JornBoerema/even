import SwiftUI

/// Evi's mark with eyes that move (`components/face.tsx`): they blink now and
/// then, and while Evi thinks they look about.
struct EviFace: View {
    var size: CGFloat = 32
    var thinking = false

    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var blink = false
    @State private var look: CGFloat = 0

    var body: some View {
        RoundedRectangle(cornerRadius: size * 9 / 32, style: .continuous)
            .fill(LinearGradient(
                stops: [
                    .init(color: Color(red: 1, green: 0.69, blue: 0.44), location: 0),
                    .init(color: Color(red: 0.94, green: 0.48, blue: 0.17), location: 0.55),
                    .init(color: Color(red: 0.79, green: 0.30, blue: 0.07), location: 1),
                ],
                startPoint: .topLeading, endPoint: .bottomTrailing
            ))
            .frame(width: size, height: size)
            .overlay {
                HStack(spacing: size * 4 / 32) {
                    eye
                    eye
                }
                .offset(x: look * size * 0.07)
            }
            .task(id: thinking) {
                guard !reduceMotion else { return }
                look = 0
                var glance: CGFloat = 1
                var untilBlink = Double.random(in: 1.6...3.4)
                while !Task.isCancelled {
                    let wait = thinking ? 0.6 : untilBlink
                    try? await Task.sleep(for: .seconds(wait))
                    if Task.isCancelled { return }
                    untilBlink -= wait
                    if thinking {
                        withAnimation(.easeInOut(duration: 0.45)) { look = glance }
                        glance = -glance
                    }
                    if untilBlink <= 0 {
                        withAnimation(.easeIn(duration: 0.07)) { blink = true }
                        try? await Task.sleep(for: .milliseconds(110))
                        withAnimation(.easeOut(duration: 0.12)) { blink = false }
                        untilBlink = Double.random(in: 2.4...5)
                    }
                }
            }
            .accessibilityHidden(true)
    }

    private var eye: some View {
        Capsule()
            .fill(Color(red: 1, green: 0.96, blue: 0.92))
            .frame(width: size * 3.4 / 32, height: size * 8 / 32)
            .scaleEffect(y: blink ? 0.12 : 1)
    }
}

/// Evi (`apps/evi-web/src/app.tsx`): the conversation, with the earlier ones
/// beside it on a tablet and in a sheet on a phone.
struct EviRoot: View {
    @Environment(EviStore.self) private var store
    @Environment(MailStore.self) private var mail
    @Environment(Navigator.self) private var navigator
    @Environment(\.horizontalSizeClass) private var sizeClass
    @State private var history = false

    var body: some View {
        Group {
            if sizeClass == .regular {
                NavigationSplitView {
                    EviChatList(inSheet: false)
                        .navigationSplitViewColumnWidth(min: 260, ideal: 300, max: 340)
                } detail: {
                    NavigationStack { conversation }
                }
            } else {
                NavigationStack { conversation }
                    .sheet(isPresented: $history) {
                        NavigationStack { EviChatList(inSheet: true) }
                            .environment(store)
                            .environment(mail)
                            .environment(navigator)
                    }
            }
        }
        .task {
            try? await Task.sleep(for: .seconds(1))
            if Demo.show == "evi-chats" { history = true }
        }
    }

    private var conversation: some View {
        EviConversation()
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                if sizeClass != .regular {
                    ToolbarItem(placement: .topBarLeading) {
                        Button { history = true } label: { Icon("menu-02", size: 22).foregroundStyle(Theme.foreground) }
                            .accessibilityLabel(t("Conversations", "Gesprekken"))
                    }
                }
                ToolbarItem(placement: .principal) {
                    Text(store.isNew ? "Evi" : store.chats.first { $0.id == store.current }?.title ?? "Evi")
                        .font(.inter(16, .semibold, relativeTo: .headline))
                        .foregroundStyle(Theme.foreground)
                        .lineLimit(1)
                        .frame(maxWidth: 220)
                }
                ToolbarItem(placement: .topBarTrailing) {
                    Button {
                        withAnimation(.spring(duration: 0.45, bounce: 0.12)) { store.startNew() }
                    } label: {
                        Icon("pencil-edit-02", size: 21).foregroundStyle(Theme.foreground)
                    }
                    .disabled(store.isNew && store.messages.isEmpty)
                    .accessibilityLabel(t("New conversation", "Nieuw gesprek"))
                }
            }
    }
}

/// One conversation, or a new one: then a greeting with the field in the middle,
/// which glides down to its place once the first question is asked.
struct EviConversation: View {
    @Environment(EviStore.self) private var store
    @Environment(Navigator.self) private var navigator
    @State private var text = ""
    @State private var position = ScrollPosition(edge: .bottom)
    @State private var following = true
    @State private var showDown = false
    /// What was there on opening shows at once; what is added afterwards moves in.
    @State private var seen: Set<String> = []
    @State private var seenFor = ""
    @State private var source: ChatSource?
    @FocusState private var focused: Bool

    var body: some View {
        let empty = store.isEmpty
        VStack(spacing: 0) {
            if store.isGone {
                gone
            } else {
                if empty {
                    Spacer(minLength: 0)
                    Greeting(name: store.user.name)
                        .padding(.bottom, 26)
                        .transition(.opacity.combined(with: .scale(scale: 0.96)).combined(with: .offset(y: -12)))
                } else {
                    thread.transition(.opacity)
                }
                dock(empty: empty)
                if empty {
                    Spacer(minLength: 0)
                    Spacer(minLength: 0)
                }
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(Theme.background.ignoresSafeArea())
        .animation(.spring(duration: 0.5, bounce: 0.14), value: empty)
        .onChange(of: store.current, initial: true) { _, id in
            // Another conversation: what it holds is simply there.
            seenFor = ""
            following = true
            position = ScrollPosition(edge: .bottom)
            remember(id)
        }
        .onChange(of: store.isLoading) { _, _ in remember(store.current) }
        .sheet(item: $source) { source in
            SourceSheet(source: source)
                .environment(navigator)
                .presentationDetents([.medium, .large])
                .presentationDragIndicator(.visible)
        }
    }

    private func remember(_ id: String) {
        guard seenFor != id, !store.isLoading else { return }
        seenFor = id
        seen = Set(store.messages.map(\.id))
    }

    // MARK: The conversation

    private var thread: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 24) {
                if store.isLoading {
                    LoadingDots().frame(maxWidth: .infinity).padding(.top, 60)
                } else {
                    ForEach(store.messages) { message in
                        MessageView(chatId: store.current, message: message, animate: !seen.contains(message.id)) { source = $0 }
                            .equatable()
                    }
                }
                if let reply = store.reply {
                    LiveReply(chatId: store.current, reply: reply) { source = $0 }
                    if reply.status == .failed || reply.status == .stopped {
                        Ended(reply: reply, canRetry: store.messages.last?.fromUser == true) {
                            store.clearReply()
                            following = true
                            store.send()
                        }
                    }
                }
            }
            .padding(.horizontal, 18)
            .padding(.top, 16)
            .padding(.bottom, 20)
            .frame(maxWidth: 720, alignment: .leading)
            .frame(maxWidth: .infinity)
        }
        .scrollPosition($position)
        .defaultScrollAnchor(.bottom, for: .initialOffset)
        .defaultScrollAnchor(.top, for: .alignment)
        .scrollDismissesKeyboard(.interactively)
        // Follows the answer as it grows, unless you scrolled up to read.
        .onScrollGeometryChange(for: CGFloat.self) { geometry in
            geometry.contentSize.height
        } action: { _, _ in
            if following { position.scrollTo(edge: .bottom) }
        }
        .onScrollGeometryChange(for: CGFloat.self) { geometry in
            geometry.contentSize.height - geometry.contentOffset.y - geometry.containerSize.height + geometry.contentInsets.bottom
        } action: { _, distance in
            let near = distance < 96
            if near != following { following = near }
            let far = distance > 220
            if far != showDown { withAnimation(.snappy(duration: 0.2)) { showDown = far } }
        }
    }

    private var gone: some View {
        EmptyState(icon: "bubble-chat", title: t("This conversation is gone", "Dit gesprek bestaat niet meer"), text: t("It may have been deleted on another device.", "Misschien is het op een ander apparaat verwijderd.")) {
            OutlineButton(title: t("Start a new conversation", "Begin een nieuw gesprek")) { store.startNew() }.frame(maxWidth: 260)
        }
    }

    // MARK: The field

    private func dock(empty: Bool) -> some View {
        VStack(spacing: 10) {
            Composer(text: $text, focused: $focused, busy: store.busy, replying: !empty, onSend: send) { store.stop() }
            if empty {
                Suggestions { prompt in
                    text = prompt
                    focused = true
                }
            } else {
                Text(t("Evi can make mistakes. Check what matters.", "Evi kan fouten maken. Controleer wat belangrijk is."))
                    .font(.inter(11.5, relativeTo: .caption2))
                    .foregroundStyle(Theme.mutedForeground)
                    .transition(.opacity)
            }
        }
        .padding(.horizontal, 14)
        .padding(.top, 6)
        .padding(.bottom, 8)
        .frame(maxWidth: 720)
        .frame(maxWidth: .infinity)
        .overlay(alignment: .top) {
            if showDown, !empty {
                Button {
                    following = true
                    withAnimation(.snappy(duration: 0.3)) { position.scrollTo(edge: .bottom) }
                } label: {
                    Icon("arrow-down-02", size: 18)
                        .foregroundStyle(Theme.foreground)
                        .frame(width: 36, height: 36)
                        .background(Theme.card, in: Circle())
                        .overlay(Circle().strokeBorder(Theme.border))
                        .shadow(color: .black.opacity(0.1), radius: 8, y: 3)
                }
                .buttonStyle(PressStyle())
                .offset(y: -46)
                .transition(.opacity.combined(with: .scale(scale: 0.8)))
                .accessibilityLabel(t("To the newest message", "Naar het nieuwste bericht"))
            }
        }
    }

    private func send() {
        let question = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !question.isEmpty, !store.busy else { return }
        text = ""
        store.clearReply()
        following = true
        UIImpactFeedbackGenerator(style: .light).impactOccurred()
        withAnimation(.spring(duration: 0.5, bounce: 0.14)) { store.send(question) }
        position.scrollTo(edge: .bottom)
    }
}

private struct Greeting: View {
    let name: String?

    var body: some View {
        let first = name?.split(separator: " ").first.map(String.init) ?? ""
        let hour = Calendar.current.component(.hour, from: Date())
        let hello: String = if hour < 6 {
            first.isEmpty ? t("Still awake?", "Nog wakker?") : t("Still awake, \(first)?", "Nog wakker, \(first)?")
        } else if hour < 12 {
            first.isEmpty ? t("Good morning", "Goedemorgen") : t("Good morning, \(first)", "Goedemorgen, \(first)")
        } else if hour < 18 {
            first.isEmpty ? t("Good afternoon", "Goedemiddag") : t("Good afternoon, \(first)", "Goedemiddag, \(first)")
        } else {
            first.isEmpty ? t("Good evening", "Goedenavond") : t("Good evening, \(first)", "Goedenavond, \(first)")
        }
        VStack(spacing: 0) {
            EviFace(size: 56)
                .shadow(color: Color(red: 0.94, green: 0.48, blue: 0.17).opacity(0.3), radius: 18, y: 8)
                .padding(.bottom, 20)
            Text(hello)
                .font(.inter(27, .semibold, relativeTo: .title))
                .tracking(-0.6)
                .foregroundStyle(Theme.foreground)
                .multilineTextAlignment(.center)
            Text(t("What can I help you with?", "Waar kan ik je mee helpen?"))
                .font(.inter(16))
                .foregroundStyle(Theme.mutedForeground)
                .padding(.top, 6)
        }
        .padding(.horizontal, 24)
    }
}

/// Where you write to Evi (`components/composer.tsx`).
private struct Composer: View {
    @Binding var text: String
    var focused: FocusState<Bool>.Binding
    let busy: Bool
    /// There is a conversation already.
    let replying: Bool
    let onSend: () -> Void
    let onStop: () -> Void

    var body: some View {
        let ready = !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && !busy
        HStack(alignment: .bottom, spacing: 6) {
            TextField(
                "", text: $text,
                prompt: Text(replying ? t("Reply to Evi", "Antwoord Evi") : t("Ask Evi anything", "Vraag Evi wat je wilt")).foregroundStyle(Theme.mutedForeground),
                axis: .vertical
            )
            .font(.inter(16))
            .foregroundStyle(Theme.foreground)
            .lineLimit(1...7)
            .focused(focused)
            .padding(.leading, 16)
            .padding(.vertical, 13)
            .accessibilityLabel(t("Ask Evi anything", "Vraag Evi wat je wilt"))
            Button(action: busy ? onStop : onSend) {
                Icon(busy ? "stop" : "arrow-up-02", size: busy ? 15 : 19)
                    .foregroundStyle(ready || busy ? Theme.primaryForeground : Theme.mutedForeground)
                    .frame(width: 36, height: 36)
                    .background(ready || busy ? Theme.primary : Theme.muted, in: Circle())
                    .contentTransition(.opacity)
            }
            .buttonStyle(PressStyle())
            .disabled(!ready && !busy)
            .padding(6)
            .animation(.snappy(duration: 0.18), value: ready)
            .animation(.snappy(duration: 0.18), value: busy)
            .accessibilityLabel(busy ? t("Stop", "Stoppen") : t("Send", "Versturen"))
        }
        .background(Theme.card, in: RoundedRectangle(cornerRadius: 24, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 24, style: .continuous).strokeBorder(focused.wrappedValue ? Theme.mutedForeground.opacity(0.45) : Theme.border))
        .shadow(color: .black.opacity(0.06), radius: 14, y: 4)
        .animation(.snappy(duration: 0.18), value: focused.wrappedValue)
        .contentShape(RoundedRectangle(cornerRadius: 24, style: .continuous))
        .onTapGesture { focused.wrappedValue = true }
    }
}

/// A few things to start from; picking one puts its opening in the field.
private struct Suggestions: View {
    let pick: (String) -> Void

    @State private var shown = false

    private var options: [(String, String)] {
        [
            (t("What's on today?", "Wat staat er vandaag?"), t("What is on my calendar today?", "Wat staat er vandaag in mijn agenda?")),
            (t("Write a mail", "Mail schrijven"), t("Help me write a short, friendly mail that ", "Help me een korte, vriendelijke mail te schrijven die ")),
            (t("Find in my mail", "Zoeken in mijn mail"), t("Look in my mail for ", "Zoek in mijn mail naar ")),
            (t("Plan something", "Iets inplannen"), t("Put an appointment in my calendar: ", "Zet een afspraak in mijn agenda: ")),
        ]
    }

    var body: some View {
        ScrollView(.horizontal) {
            HStack(spacing: 8) {
                ForEach(Array(options.enumerated()), id: \.offset) { index, option in
                    Button { pick(option.1) } label: {
                        Text(option.0)
                            .font(.inter(14, .medium, relativeTo: .subheadline))
                            .foregroundStyle(Theme.foreground)
                            .padding(.horizontal, 14)
                            .frame(height: 38)
                            .background(Theme.background, in: Capsule())
                            .overlay(Capsule().strokeBorder(Theme.border))
                    }
                    .buttonStyle(PressStyle())
                    .opacity(shown ? 1 : 0)
                    .offset(y: shown ? 0 : 8)
                    .animation(.spring(duration: 0.45, bounce: 0.2).delay(0.12 + Double(index) * 0.05), value: shown)
                }
            }
            .padding(.horizontal, 2)
            .padding(.vertical, 2)
        }
        .scrollIndicators(.hidden)
        .scrollClipDisabled()
        .onAppear { shown = true }
        .transition(.opacity)
    }
}

private struct LoadingDots: View {
    @State private var on = false

    var body: some View {
        HStack(spacing: 6) {
            ForEach(0..<3, id: \.self) { index in
                Circle()
                    .fill(Theme.mutedForeground)
                    .frame(width: 7, height: 7)
                    .opacity(on ? 0.9 : 0.25)
                    .animation(.easeInOut(duration: 0.6).repeatForever().delay(Double(index) * 0.18), value: on)
            }
        }
        .onAppear { on = true }
        .accessibilityLabel(t("Loading…", "Laden…"))
    }
}

// MARK: Messages

private struct MessageView: View, Equatable {
    let chatId: String
    let message: ChatMessage
    let animate: Bool
    let open: (ChatSource) -> Void

    @State private var shown = false

    static func == (a: MessageView, b: MessageView) -> Bool {
        a.message == b.message && a.chatId == b.chatId && a.animate == b.animate
    }

    var body: some View {
        Group {
            if message.fromUser {
                Text(message.content)
                    .font(.inter(16))
                    .foregroundStyle(Theme.foreground)
                    .lineSpacing(3)
                    .textSelection(.enabled)
                    .padding(.horizontal, 15)
                    .padding(.vertical, 10)
                    .background(Theme.muted, in: UnevenRoundedRectangle(topLeadingRadius: 20, bottomLeadingRadius: 20, bottomTrailingRadius: 6, topTrailingRadius: 20, style: .continuous))
                    .padding(.leading, 44)
                    .frame(maxWidth: .infinity, alignment: .trailing)
                    .contextMenu {
                        Button { UIPasteboard.general.string = message.content } label: { Label(t("Copy", "Kopiëren"), systemImage: "doc.on.doc") }
                    }
            } else {
                VStack(alignment: .leading, spacing: 14) {
                    if !message.content.isEmpty {
                        MarkdownView(text: EviLinks.cite(message.content, message.sources))
                            .equatable()
                            .textSelection(.enabled)
                    }
                    ForEach(message.widgets) { widget in WidgetView(chatId: chatId, widget: widget) }
                    if !message.sources.isEmpty { SourceList(sources: message.sources, open: open) }
                    if !message.content.isEmpty { CopyButton(text: message.content) }
                }
                .environment(\.openURL, OpenURLAction { url in
                    guard url.scheme == EviLinks.sourceScheme else { return .systemAction }
                    if let n = Int(url.absoluteString.dropFirst(EviLinks.sourceScheme.count + 1)), let source = message.sources.first(where: { $0.n == n }) { open(source) }
                    return .handled
                })
            }
        }
        .opacity(animate && !shown ? 0 : 1)
        .offset(y: animate && !shown ? 10 : 0)
        .onAppear {
            guard animate, !shown else { return }
            withAnimation(.spring(duration: 0.4, bounce: 0.1)) { shown = true }
        }
    }
}

private struct CopyButton: View {
    let text: String
    @State private var copied = false

    var body: some View {
        Button {
            UIPasteboard.general.string = text
            withAnimation(.snappy(duration: 0.15)) { copied = true }
            Task {
                try? await Task.sleep(for: .seconds(1.5))
                withAnimation(.snappy(duration: 0.15)) { copied = false }
            }
        } label: {
            Icon(copied ? "tick-02" : "copy-01", size: 16)
                .foregroundStyle(Theme.mutedForeground)
                .frame(width: 32, height: 32)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .padding(.leading, -8)
        .padding(.top, -6)
        .accessibilityLabel(copied ? t("Copied", "Gekopieerd") : t("Copy", "Kopiëren"))
    }
}

/// Text that arrives in bursts, shown at an even pace (`lib/smooth.ts`): a few
/// characters a step, quicker the further behind it is.
private struct SmoothText<Content: View>: View {
    let text: String
    @ViewBuilder let content: (String) -> Content

    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var shown = 0
    @State private var target = Target()

    private final class Target {
        var count = 0
    }

    var body: some View {
        content(reduceMotion ? text : String(text.prefix(shown)))
            .onChange(of: text, initial: true) { _, next in
                target.count = next.count
                // Text taken back (a lead-in before looking something up) starts over.
                if shown > next.count { shown = next.count }
            }
            .task {
                var last = Date()
                while !Task.isCancelled {
                    try? await Task.sleep(for: .milliseconds(33))
                    let now = Date()
                    let behind = target.count - shown
                    if behind > 0 {
                        // About 90 characters a second at rest, catching up within half a second.
                        let perMs = max(0.09, Double(behind) / 500)
                        let elapsed = min(now.timeIntervalSince(last) * 1000, 60)
                        shown = min(target.count, shown + max(1, Int((perMs * elapsed).rounded())))
                    }
                    last = now
                }
            }
    }
}

/// The answer while it is written.
private struct LiveReply: View {
    let chatId: String
    let reply: EviReply
    let open: (ChatSource) -> Void

    private var label: String {
        switch reply.activity {
        case "searching":
            if let query = reply.query, !query.isEmpty { return t("Searching your mail for “\(query)”", "Zoekt in je mail naar “\(query)”") }
            return t("Searching your mail", "Zoekt in je mail")
        case "reading": return t("Reading your mail", "Leest je mail")
        case "writing": return t("Writing your mail", "Schrijft je mail")
        case "tasks": return t("Looking at your tasks", "Bekijkt je taken")
        case "addingTasks": return t("Adding your tasks", "Zet je taken erbij")
        case "notes": return t("Searching your notes", "Doorzoekt je notities")
        case "writingNote": return t("Writing the note", "Schrijft de notitie")
        case "calendar": return t("Looking at your calendar", "Bekijkt je agenda")
        case "planning": return t("Planning the event", "Plant de afspraak")
        case "changingEvent": return t("Changing your calendar", "Past je agenda aan")
        default: return t("Evi is thinking", "Evi denkt na")
        }
    }

    var body: some View {
        if reply.status == .waiting {
            HStack(spacing: 10) {
                EviFace(size: 24, thinking: true)
                Text(label)
                    .font(.inter(15, relativeTo: .subheadline))
                    .foregroundStyle(Theme.mutedForeground)
                    .lineLimit(2)
                    .id(label)
                    .transition(.opacity.combined(with: .offset(y: 6)))
            }
            .animation(.snappy(duration: 0.25), value: label)
            .transition(.opacity)
            .accessibilityElement(children: .combine)
        } else if reply.status == .writing {
            VStack(alignment: .leading, spacing: 14) {
                SmoothText(text: reply.text) { shown in
                    // Numbered as it will be kept: 1, 2, 3 in the order they are cited.
                    let live = renumberSources(shown, reply.sources)
                    if !live.text.isEmpty { MarkdownView(text: EviLinks.cite(live.text, live.sources)) }
                }
                ForEach(reply.widgets) { widget in
                    WidgetView(chatId: chatId, widget: widget).transition(.opacity.combined(with: .offset(y: 8)))
                }
            }
            .animation(.spring(duration: 0.4, bounce: 0.1), value: reply.widgets.count)
            .environment(\.openURL, OpenURLAction { url in
                guard url.scheme == EviLinks.sourceScheme else { return .systemAction }
                let live = renumberSources(reply.text, reply.sources)
                if let n = Int(url.absoluteString.dropFirst(EviLinks.sourceScheme.count + 1)), let source = live.sources.first(where: { $0.n == n }) { open(source) }
                return .handled
            })
        }
    }
}

/// An answer that ended without being whole: stopped by hand, or failed.
private struct Ended: View {
    let reply: EviReply
    let canRetry: Bool
    let retry: () -> Void

    var body: some View {
        let failed = reply.status == .failed
        HStack(spacing: 10) {
            if failed { Icon("alert-02", size: 16) }
            Text(failed ? reply.error ?? t("Evi couldn't answer just now.", "Evi kon nu even niet antwoorden.") : t("Stopped", "Gestopt"))
                .font(.inter(14, relativeTo: .subheadline))
            Spacer(minLength: 8)
            if canRetry {
                SmallButton(title: t("Try again", "Opnieuw proberen"), icon: "refresh", style: .outline, action: retry)
            }
        }
        .foregroundStyle(failed ? Theme.destructive : Theme.mutedForeground)
        .transition(.opacity)
    }
}

// MARK: Sources

/// The mails an answer points at, to look at one.
private struct SourceList: View {
    let sources: [ChatSource]
    let open: (ChatSource) -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(t("Sources", "Bronnen"))
                .font(.inter(12.5, .medium, relativeTo: .caption))
                .foregroundStyle(Theme.mutedForeground)
            ScrollView(.horizontal) {
                HStack(spacing: 8) {
                    ForEach(sources) { source in
                        Button { open(source) } label: {
                            HStack(spacing: 8) {
                                Text("\(source.n)")
                                    .font(.inter(11.5, .semibold, relativeTo: .caption2))
                                    .monospacedDigit()
                                    .foregroundStyle(Theme.accentText)
                                    .frame(width: 20, height: 20)
                                    .background(Theme.muted, in: Circle())
                                VStack(alignment: .leading, spacing: 0) {
                                    Text(source.subject.isEmpty ? t("(no subject)", "(geen onderwerp)") : source.subject)
                                        .font(.inter(13.5, .medium, relativeTo: .footnote))
                                        .foregroundStyle(Theme.foreground)
                                    Text(source.from)
                                        .font(.inter(12, relativeTo: .caption))
                                        .foregroundStyle(Theme.mutedForeground)
                                }
                                .lineLimit(1)
                            }
                            .padding(.leading, 8)
                            .padding(.trailing, 12)
                            .frame(maxWidth: 230, minHeight: 46, alignment: .leading)
                            .background(Theme.background, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                            .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous).strokeBorder(Theme.border))
                        }
                        .buttonStyle(PressStyle())
                    }
                }
                .padding(.vertical, 1)
            }
            .scrollIndicators(.hidden)
            .scrollClipDisabled()
        }
    }
}

/// A mail Evi pointed at, for a quick look before opening it in the mail app
/// (`components/sources.tsx`).
private struct SourceSheet: View {
    let source: ChatSource

    @Environment(Navigator.self) private var navigator
    @Environment(\.dismiss) private var dismiss
    @State private var mail: MailPreview?
    @State private var missing = false

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                VStack(alignment: .leading, spacing: 6) {
                    Text(source.subject.isEmpty ? t("(no subject)", "(geen onderwerp)") : source.subject)
                        .font(.inter(20, .semibold, relativeTo: .title3))
                        .tracking(-0.3)
                        .foregroundStyle(Theme.foreground)
                        .fixedSize(horizontal: false, vertical: true)
                    Text([mail?.fromName ?? source.from, mail.map { longDate($0.date) }].compactMap { $0 }.joined(separator: " · "))
                        .font(.inter(14, relativeTo: .subheadline))
                        .foregroundStyle(Theme.mutedForeground)
                    if let to = mail?.to, !to.isEmpty {
                        Text("\(t("To", "Aan")): \(to)")
                            .font(.inter(13, relativeTo: .footnote))
                            .foregroundStyle(Theme.mutedForeground)
                            .lineLimit(2)
                    }
                }
                if let mail {
                    Text(mail.body.trimmingCharacters(in: .whitespacesAndNewlines))
                        .font(.inter(15.5))
                        .foregroundStyle(Theme.foreground)
                        .lineSpacing(4)
                        .textSelection(.enabled)
                        .fixedSize(horizontal: false, vertical: true)
                } else if missing {
                    Text(t("This mail can't be shown here any more. It may still be in your mail.", "Deze mail is hier niet meer te zien. Misschien wel in je mail."))
                        .font(.inter(15, relativeTo: .subheadline))
                        .foregroundStyle(Theme.mutedForeground)
                } else {
                    LoadingDots().frame(maxWidth: .infinity).padding(.vertical, 30)
                }
            }
            .padding(.horizontal, 20)
            .padding(.top, 26)
            .padding(.bottom, 16)
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .safeAreaInset(edge: .bottom, spacing: 0) {
            OutlineButton(title: t("Open in mail", "Openen in mail"), icon: "arrow-up-right-01") {
                dismiss()
                navigator.openMail(id: source.messageId, accountId: source.accountId, subject: source.subject, from: source.from)
            }
            .padding(.horizontal, 20)
            .padding(.vertical, 12)
            .background(Theme.background)
        }
        .background(Theme.background)
        .task {
            if Demo.enabled {
                mail = MailPreview(messageId: source.messageId, subject: source.subject, fromName: source.from, fromEmail: nil, to: "sam@example.com", date: Date().addingTimeInterval(-7200), body: Demo.threads[2].snippet + "\n\nLaat je het even weten? Dan zet ik het in de agenda.\n\nGroet,\nLars")
                return
            }
            do { mail = try await API.get("/api/evi/mail/\(source.messageId.queryEncoded)") } catch { missing = true }
        }
    }
}

// MARK: Earlier conversations

/// The conversations so far, newest first, by when they were last used
/// (`components/sidebar.tsx`).
struct EviChatList: View {
    let inSheet: Bool

    @Environment(EviStore.self) private var store
    @Environment(Navigator.self) private var navigator
    @Environment(\.dismiss) private var dismiss
    @State private var renaming: ChatSummary?
    @State private var name = ""

    private var groups: [(String, [ChatSummary])] {
        let calendar = Calendar.current
        let today = calendar.startOfDay(for: Date())
        func age(_ chat: ChatSummary) -> Int {
            calendar.dateComponents([.day], from: calendar.startOfDay(for: chat.updatedAt), to: today).day ?? 0
        }
        let titles = [t("Today", "Vandaag"), t("Yesterday", "Gisteren"), t("Last 7 days", "Afgelopen 7 dagen"), t("Last 30 days", "Afgelopen 30 dagen"), t("Older", "Ouder")]
        var lists: [[ChatSummary]] = Array(repeating: [], count: 5)
        for chat in store.chats {
            let days = age(chat)
            lists[days <= 0 ? 0 : days == 1 ? 1 : days < 7 ? 2 : days < 30 ? 3 : 4].append(chat)
        }
        return zip(titles, lists).filter { !$0.1.isEmpty }.map { ($0.0, $0.1) }
    }

    var body: some View {
        List {
            Button {
                withAnimation(.spring(duration: 0.45, bounce: 0.12)) { store.startNew() }
                if inSheet { dismiss() }
            } label: {
                HStack(spacing: 10) {
                    Icon("pencil-edit-02", size: 19)
                    Text(t("New conversation", "Nieuw gesprek")).font(.inter(16, .medium))
                    Spacer(minLength: 0)
                }
                .foregroundStyle(Theme.foreground)
                .padding(.horizontal, 14)
                .frame(minHeight: 46)
                .background(Theme.background, in: RoundedRectangle(cornerRadius: Theme.radius, style: .continuous))
                .overlay(RoundedRectangle(cornerRadius: Theme.radius, style: .continuous).strokeBorder(Theme.border))
                .contentShape(Rectangle())
            }
            .buttonStyle(PressStyle())
            .plainRow()
            .padding(.top, 8)
            .padding(.bottom, 6)

            if store.chatsLoaded, store.chats.isEmpty {
                VStack(spacing: 6) {
                    EviFace(size: 36).padding(.bottom, 8)
                    Text(t("No conversations yet", "Nog geen gesprekken")).font(.inter(16, .medium)).foregroundStyle(Theme.foreground)
                    Text(t("Ask Evi something and it shows up here.", "Vraag Evi iets, dan komt het hier te staan."))
                        .font(.inter(14, relativeTo: .subheadline))
                        .foregroundStyle(Theme.mutedForeground)
                        .multilineTextAlignment(.center)
                }
                .frame(maxWidth: .infinity)
                .padding(.top, 60)
                .plainRow()
            }

            ForEach(groups, id: \.0) { title, chats in
                Text(title)
                    .font(.inter(13, relativeTo: .footnote))
                    .foregroundStyle(Theme.mutedForeground)
                    .padding(.leading, 12)
                    .padding(.top, 18)
                    .padding(.bottom, 4)
                    .plainRow()
                    .accessibilityAddTraits(.isHeader)
                ForEach(chats) { chat in row(chat) }
            }
        }
        .listStyle(.plain)
        .environment(\.defaultMinListRowHeight, 0)
        .scrollContentBackground(.hidden)
        .background(Theme.sidebar)
        .navigationTitle(t("Conversations", "Gesprekken"))
        .navigationBarTitleDisplayMode(.inline)
        .toolbarBackground(Theme.sidebar, for: .navigationBar)
        .toolbar {
            if inSheet {
                ToolbarItem(placement: .confirmationAction) {
                    Button(t("Done", "Klaar")) { dismiss() }.fontWeight(.semibold).foregroundStyle(Theme.foreground)
                }
            }
        }
        .safeAreaInset(edge: .bottom, spacing: 0) {
            AccountBar {
                if inSheet {
                    dismiss()
                    // The settings come up once this sheet is down.
                    Task {
                        try? await Task.sleep(for: .milliseconds(450))
                        navigator.openSettings()
                    }
                } else {
                    navigator.openSettings()
                }
            }
        }
        .refreshable { await store.loadChats() }
        .alert(t("Rename", "Naam wijzigen"), isPresented: Binding(get: { renaming != nil }, set: { if !$0 { renaming = nil } })) {
            TextField(t("Name", "Naam"), text: $name)
            Button(t("Cancel", "Annuleren"), role: .cancel) {}
            Button(t("Save", "Opslaan")) { if let renaming { store.rename(renaming, to: name) } }
        }
    }

    private func row(_ chat: ChatSummary) -> some View {
        let selected = !store.isNew && store.current == chat.id
        return Button {
            store.open(chat.id)
            if inSheet { dismiss() }
        } label: {
            Text(chat.title.isEmpty ? t("New conversation", "Nieuw gesprek") : chat.title)
                .font(.inter(16, selected ? .medium : .regular))
                .foregroundStyle(Theme.foreground)
                .lineLimit(1)
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.horizontal, 12)
                .frame(minHeight: 46)
                .background(selected ? Theme.accent : .clear, in: RoundedRectangle(cornerRadius: Theme.radius, style: .continuous))
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .plainRow()
        .swipeActions(edge: .trailing) {
            Button(role: .destructive) { store.delete(chat) } label: { Label(t("Delete", "Verwijderen"), systemImage: "trash") }
            Button {
                name = chat.title
                renaming = chat
            } label: { Label(t("Rename", "Naam wijzigen"), systemImage: "pencil") }
                .tint(Theme.mutedForeground)
        }
        .contextMenu {
            Button {
                name = chat.title
                renaming = chat
            } label: { Label(t("Rename", "Naam wijzigen"), systemImage: "pencil") }
            Button(role: .destructive) { store.delete(chat) } label: { Label(t("Delete", "Verwijderen"), systemImage: "trash") }
        }
        .accessibilityAddTraits(selected ? .isSelected : [])
    }
}

private extension View {
    /// A list row that draws nothing of its own.
    func plainRow() -> some View {
        listRowSeparator(.hidden)
            .listRowInsets(EdgeInsets(top: 1, leading: 12, bottom: 1, trailing: 12))
            .listRowBackground(Color.clear)
    }
}
