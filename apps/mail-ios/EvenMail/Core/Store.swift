import Foundation
import SwiftUI

/// What a list shows: conversations, and where the next page starts.
struct ThreadList {
    var threads: [MailThread] = []
    var cursor: String?
    var loaded = false
    var loading = false
    var loadingMore = false
    var error: String?
    /// When each snoozed conversation comes back, by its id.
    var until: [String: Date] = [:]
}

struct Toast: Identifiable, Equatable {
    let id = UUID()
    let message: String
    var isError = false
    var hasUndo = false

    static func == (a: Toast, b: Toast) -> Bool { a.id == b.id }
}

/// A draft as a list line; opening one starts the composer instead of the reader.
let draftPrefix = "draft:"

/// The mail of the signed-in user: mailboxes, lists, conversations and what is
/// done to them. The web keeps this in its query cache (`lib/mail.ts`); the
/// rules are the same: the screen changes first and the server after it.
@Observable
@MainActor
final class MailStore {
    let user: SessionUser

    var access: Access?
    var accessError: String?
    var accounts: [MailAccount] = []
    var accountsLoaded = false
    /// The mailbox the lists show; empty for all of them.
    var accountFilter = ""
    var lists: [String: ThreadList] = [:]
    var unreadCount = 0
    var snoozedCount = 0
    var preferences = MailPreferences()
    /// The screener: mail from someone new waits apart from the inbox. Kept beside the
    /// other settings, so saving those never sends an old answer for this one along.
    var screener = Demo.enabled
    /// How many senders wait for a decision.
    var screenerCount = 0
    var signatures: [MailSignature] = []
    /// Conversations pinned to the top of the inbox, for the mailbox shown.
    var pinned: [MailThread] = []
    var connections: [Connection] = []
    var scheduledCount = 0
    var syncing = false
    var syncFailed = false
    /// Messages fetched so far while a new mailbox's first sync runs.
    var syncStored: Int?
    var toast: Toast?
    /// Whether Moneybird can be connected on this server at all.
    var connectable: [String] = []
    /// Conversations ticked in the list, to act on together.
    var selected: Set<String> = []
    var selecting = false

    private var details: [String: ThreadDetail] = [:]
    private var summaries: [String: MailSummary] = [:]
    /// Moves that can still be taken back: what to send when the moment passes.
    private var pending: [UUID: () async -> Void] = [:]
    private var timers: [UUID: Task<Void, Never>] = [:]
    private var toastTimer: Task<Void, Never>?
    private var ticker: Task<Void, Never>?
    private var lastSync = Date.distantPast

    /// How long a move can be taken back before it reaches the provider (`UNDO_MS`).
    private let undoSeconds: UInt64 = 5

    init(user: SessionUser) {
        self.user = user
    }

    // MARK: Start

    func start() async {
        if Demo.enabled {
            access = Access(access: Demo.show != "no-access", requested: false)
            accounts = Demo.accounts
            accountsLoaded = true
            lists[key(.inbox)] = ThreadList(threads: Demo.threads, loaded: true)
            unreadCount = Demo.threads.filter { !$0.isRead }.count
            signatures = Demo.signatures
            connectable = ["moneybird"]
            return
        }
        await checkAccess()
        guard access?.access == true else { return }
        async let accounts: Void = loadAccounts()
        async let preferences: Void = loadPreferences()
        async let first: Void = load(.inbox)
        _ = await (accounts, preferences, first)
        await refreshCounts()
        await sync()
        watch()
    }

    func checkAccess() async {
        do {
            access = try await API.get("/api/access/mail")
            accessError = nil
        } catch {
            accessError = errorText(error)
        }
    }

    func requestAccess() async {
        do { access = try await API.post("/api/access/mail/request") } catch { show(error) }
    }

    private struct Accounts: Decodable { let accounts: [MailAccount] }
    private struct Preferences: Decodable {
        let preferences: MailPreferences?
        let screener: Bool

        private enum CodingKeys: String, CodingKey { case preferences }
        private struct Screening: Decodable { let screener: Bool? }

        init(from decoder: Decoder) throws {
            let container = try decoder.container(keyedBy: CodingKeys.self)
            preferences = try container.decodeIfPresent(MailPreferences.self, forKey: .preferences)
            screener = (try container.decodeIfPresent(Screening.self, forKey: .preferences))?.screener ?? false
        }
    }
    private struct Signatures: Decodable { let signatures: [MailSignature] }

    /// The signature a mailbox adds to new mail or to replies, if it has one.
    func signature(for account: MailAccount?, reply: Bool) -> MailSignature? {
        let id = reply ? account?.signatures?.replyId : account?.signatures?.newId
        return signatures.first { $0.id == id }
    }

    /// The mailboxes the lists show: not the ones hidden in the settings.
    var shownAccounts: [MailAccount] { accounts.filter { !$0.isHidden } }

    private struct HiddenChange: Encodable { let hidden: Bool }

    /// Hides a mailbox from the lists, or shows it again, on every device. It stays connected and keeps syncing.
    func setHidden(_ account: MailAccount, _ hidden: Bool) {
        guard let index = accounts.firstIndex(where: { $0.id == account.id }) else { return }
        let before = accounts[index].hidden
        accounts[index].hidden = hidden
        if hidden, accountFilter == account.id { accountFilter = "" }
        guard !Demo.enabled else { return }
        Task {
            do {
                try await API.run("/api/mail/accounts/\(account.id)", HiddenChange(hidden: hidden), method: "PATCH")
                // The shared lists and counts are the server's, so they are read again.
                lists = lists.filter { !$0.key.hasPrefix("|") }
                await load(.inbox)
                await refreshCounts()
            } catch {
                if let index = accounts.firstIndex(where: { $0.id == account.id }) { accounts[index].hidden = before }
                show(error)
            }
        }
    }

    private struct NotifyChange: Encodable { let notify: Bool }

    /// Turns notifications for one mailbox on or off, on every device of the account.
    func setNotify(_ account: MailAccount, _ on: Bool) {
        guard let index = accounts.firstIndex(where: { $0.id == account.id }) else { return }
        let before = accounts[index].notify
        accounts[index].notify = on
        guard !Demo.enabled else { return }
        Task {
            do {
                try await API.run("/api/mail/accounts/\(account.id)", NotifyChange(notify: on), method: "PATCH")
            } catch {
                if let index = accounts.firstIndex(where: { $0.id == account.id }) { accounts[index].notify = before }
                show(error)
            }
        }
    }

    func loadAccounts() async {
        guard !Demo.enabled else { return }
        do {
            let answer: Accounts = try await API.get("/api/mail/accounts")
            accounts = answer.accounts
            accountsLoaded = true
            if !accountFilter.isEmpty, !accounts.contains(where: { $0.id == accountFilter }) { accountFilter = "" }
        } catch {
            if !accountsLoaded { show(error) }
        }
    }

    private func loadPreferences() async {
        if let answer: Preferences = try? await API.get("/api/mail/preferences") {
            if let saved = answer.preferences { preferences = saved }
            screener = answer.screener
        }
        if let answer: Signatures = try? await API.get("/api/mail/signatures") { signatures = answer.signatures }
        await loadConnections()
    }

    func loadConnections() async {
        guard !Demo.enabled else { return }
        if let answer: Connections = try? await API.get("/api/connections") {
            connections = answer.connections
            connectable = answer.available ?? []
        }
    }

    func loadSignatures() async {
        guard !Demo.enabled else { return }
        if let answer: Signatures = try? await API.get("/api/mail/signatures") { signatures = answer.signatures }
    }

    private struct Connections: Decodable {
        let connections: [Connection]
        let available: [String]?
    }
    private struct Threads: Decodable { let threads: [MailThread] }
    private struct ScheduledList: Decodable { let scheduled: [ScheduledMail] }

    /// Moneybird when it is connected and usable.
    var moneybird: Connection? { connections.first { $0.provider == "moneybird" && $0.status == "active" } }

    /// The places of the sidebar: in the order set on the web, without the
    /// hidden ones and the features that are turned off.
    var places: [Place] { mainPlaces + morePlaces }

    /// The layout as the sidebar editor shows it, complete: every place once.
    var layout: MailPreferences.Sidebar {
        let saved = preferences.sidebar ?? .init(main: Place.defaultMain.map(\.rawValue), more: Place.defaultMore.map(\.rawValue), hidden: [])
        var seen: Set<String> = []
        func clean(_ list: [String]) -> [String] { list.filter { Place(rawValue: $0) != nil && seen.insert($0).inserted } }
        var layout = MailPreferences.Sidebar(main: clean(saved.main), more: clean(saved.more), hidden: clean(saved.hidden))
        for place in Place.allCases where !seen.contains(place.rawValue) {
            if Place.defaultMore.contains(place) { layout.more.append(place.rawValue) } else { layout.main.append(place.rawValue) }
        }
        return layout
    }

    private func enabled(_ place: Place) -> Bool {
        switch place {
        case .parcels: preferences.parcels != false
        case .invoices: preferences.invoices != false
        case .senders: preferences.senders != false
        case .screener: screener
        default: true
        }
    }

    var mainPlaces: [Place] { layout.main.compactMap(Place.init(rawValue:)).filter(enabled) }
    /// The places kept a little out of the way, under "More".
    var morePlaces: [Place] { layout.more.compactMap(Place.init(rawValue:)).filter(enabled) }

    // MARK: Pins

    var pinsEnabled: Bool { preferences.pins != false }
    var todosEnabled: Bool { Switches.todo && preferences.todos != false }

    func loadPins() async {
        guard !Demo.enabled, pinsEnabled else { return }
        let query = accountFilter.isEmpty ? "" : "?account=\(accountFilter.queryEncoded)"
        if let answer: Threads = try? await API.get("/api/mail/pins\(query)") { pinned = answer.threads }
    }

    private struct PinBody: Encodable { let pinned: Bool }

    /// Pins or unpins, moving the line at once.
    func pin(_ thread: MailThread, _ on: Bool) {
        withAnimation(.snappy(duration: 0.28)) {
            pinned.removeAll { $0.id == thread.id }
            if on { pinned = (pinned + [thread]).sorted { $0.receivedAt > $1.receivedAt } }
        }
        guard !Demo.enabled else { return }
        Task {
            do { try await API.run("/api/mail/threads/\(thread.id.queryEncoded)/pin", PinBody(pinned: on)) } catch { show(error) }
            await loadPins()
        }
    }

    func account(_ id: String) -> MailAccount? { accounts.first { $0.id == id } }

    /// The mailbox new mail is written from: the one shown, or the first.
    var defaultAccount: MailAccount? {
        account(accountFilter) ?? accounts.first(where: \.isActive) ?? accounts.first
    }

    // MARK: Lists

    func key(_ place: Place) -> String { "\(accountFilter)|\(place.rawValue)" }

    func list(_ place: Place) -> ThreadList { lists[key(place)] ?? ThreadList() }

    private func place(of key: String) -> Place {
        Place(rawValue: String(key.split(separator: "|", omittingEmptySubsequences: false).last ?? "")) ?? .inbox
    }

    private func listPath(_ place: Place, cursor: String? = nil) -> String {
        var query: [String] = []
        if let folder = place.folder { query.append("folder=\(folder)") }
        if !accountFilter.isEmpty { query.append("account=\(accountFilter.queryEncoded)") }
        if let cursor { query.append("cursor=\(cursor.queryEncoded)") }
        return "/api/mail/threads" + (query.isEmpty ? "" : "?" + query.joined(separator: "&"))
    }

    /// Loads a list's first page. Further pages already shown stay below it.
    func load(_ place: Place) async {
        guard !Demo.enabled, !place.isSpecial else { return }
        if place == .inbox { Task { await loadPins() } }
        let key = key(place)
        let filter = accountFilter
        var current = lists[key] ?? ThreadList()
        guard !current.loading else { return }
        current.loading = true
        lists[key] = current
        do {
            var next = lists[key] ?? ThreadList()
            switch place {
            case .snoozed:
                let answer: Snoozes = try await API.get("/api/mail/snoozes")
                let shown = answer.snoozed.filter { filter.isEmpty || $0.thread.accountId == filter }
                next.threads = shown.map(\.thread)
                next.until = Dictionary(shown.map { ($0.thread.id, $0.until) }, uniquingKeysWith: { first, _ in first })
                next.cursor = nil
                snoozedCount = answer.snoozed.count
            case .drafts:
                let answer: DraftList = try await API.get("/api/mail/drafts")
                next.threads = answer.drafts.filter { filter.isEmpty || $0.accountId == filter }.map(MailThread.init(draft:))
                next.cursor = nil
            default:
                let page: ThreadsPage = try await API.get(listPath(place))
                let fresh = Set(page.threads.map(\.id))
                // Pages loaded before stay, below what the first page now holds.
                let oldest = page.threads.last?.receivedAt ?? .distantPast
                let rest = next.cursor == nil && next.loaded && next.threads.count <= page.threads.count
                    ? []
                    : next.threads.filter { !fresh.contains($0.id) && $0.receivedAt < oldest }
                next.threads = page.threads + rest
                if rest.isEmpty { next.cursor = page.nextCursor }
            }
            next.loaded = true
            next.loading = false
            next.error = nil
            // A move still waiting must not come back with the fresh list.
            next.threads.removeAll { leaving.contains($0.id) }
            lists[key] = next
        } catch {
            var failed = lists[key] ?? ThreadList()
            failed.loading = false
            failed.error = failed.loaded ? nil : errorText(error)
            lists[key] = failed
        }
    }

    func loadMore(_ place: Place) async {
        let key = key(place)
        guard var current = lists[key], let cursor = current.cursor, !current.loadingMore else { return }
        current.loadingMore = true
        lists[key] = current
        let page: ThreadsPage? = try? await API.get(listPath(place, cursor: cursor))
        guard var next = lists[key] else { return }
        next.loadingMore = false
        if let page {
            let known = Set(next.threads.map(\.id))
            next.threads += page.threads.filter { !known.contains($0.id) }
            next.cursor = page.nextCursor
        }
        lists[key] = next
    }

    func refreshCounts() async {
        guard !Demo.enabled else { return }
        if let unread: UnreadSummary = try? await API.get("/api/mail/unread") { unreadCount = unread.count }
        if let snoozes: Snoozes = try? await API.get("/api/mail/snoozes") { snoozedCount = snoozes.snoozed.count }
        if let answer: ScheduledList = try? await API.get("/api/mail/scheduled") { scheduledCount = answer.scheduled.count }
        if screener, let answer: Waiting = try? await API.get("/api/mail/screener") { screenerCount = answer.senders.count } else if !screener { screenerCount = 0 }
    }

    // MARK: Screener

    private struct Waiting: Decodable { let senders: [Sender] }
    private struct ScreenerChange: Encodable { let screener: Bool }
    private struct Decision: Encodable {
        let email: String
        let decision: String
    }
    private struct Round: Decodable {
        let handled: Int
        let remaining: Int
    }

    /// Turns the screener on or off, the screen first; the inbox and its count follow.
    func setScreener(_ on: Bool) {
        let before = screener
        screener = on
        guard !Demo.enabled else { return }
        Task {
            do {
                try await API.run("/api/mail/preferences", ScreenerChange(screener: on), method: "PATCH")
                await load(.inbox)
                await refreshCounts()
            } catch {
                screener = before
                show(error)
            }
        }
    }

    /// Lets a sender in ("allowed"), blocks them ("blocked") or takes a decision
    /// back ("forget"). Blocking also puts away what they sent, in rounds the API
    /// can finish in time (`useScreenerDecision` in `lib/screener.ts`).
    func decide(_ decision: String, email: String, name: String) async -> Bool {
        if Demo.enabled {
            presentDecision(decision, name: name)
            return true
        }
        do {
            while true {
                let round: Round = try await API.post("/api/mail/screener/decision", Decision(email: email, decision: decision))
                if round.remaining == 0 { break }
                // A round that got nowhere won't do better next time; the block itself stands.
                if round.handled == 0 {
                    throw APIError(message: t("Blocked, but not all of their mail was put away; try again for the rest.", "Geblokkeerd, maar niet al hun mail is opgeborgen; probeer het nog eens voor de rest."), status: 0)
                }
            }
            presentDecision(decision, name: name)
            await load(.inbox)
            await refreshCounts()
            return true
        } catch {
            show(error)
            return false
        }
    }

    private func presentDecision(_ decision: String, name: String) {
        switch decision {
        case "allowed": present(Toast(message: t("\(name) goes to your inbox from now on", "\(name) komt voortaan in je inbox")))
        case "blocked": present(Toast(message: t("\(name) is blocked", "\(name) is geblokkeerd")))
        default: break
        }
    }

    // MARK: Sync

    /// Asks the server to fetch what is new for every active mailbox. New mail
    /// normally arrives there through webhooks; this is the safety net, and what
    /// pulling the list down does.
    func sync() async {
        guard !Demo.enabled, !syncing else { return }
        syncing = true
        lastSync = Date()
        var failed = false
        await withTaskGroup(of: Bool.self) { group in
            for account in accounts where account.isActive {
                group.addTask { [weak self] in
                    // Each call does what fits in one run; `done` says it caught up.
                    // A new mailbox takes many rounds: its mail shows as it comes in.
                    for _ in 0..<200 {
                        guard let result: SyncResult = try? await API.post("/api/mail/accounts/\(account.id)/sync") else { return false }
                        if result.done || result.rateLimited { return true }
                        await self?.progressed(result)
                        if result.busy { try? await Task.sleep(nanoseconds: 3_000_000_000) }
                    }
                    return true
                }
            }
            for await ok in group where !ok { failed = true }
        }
        syncing = false
        syncStored = nil
        syncFailed = failed && !API.blocksWrites
    }

    /// A round of a longer sync brought something: the list shows it.
    private func progressed(_ result: SyncResult) async {
        if let stored = result.stored { syncStored = stored }
        if result.changed > 0 || result.busy {
            await load(shownPlace)
            if shownPlace != .inbox { await load(.inbox) }
        }
    }

    /// Without a live connection the phone looks again now and then while open.
    private func watch() {
        ticker?.cancel()
        ticker = Task { [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(nanoseconds: 45_000_000_000)
                guard let self, !Task.isCancelled else { return }
                await self.tick()
            }
        }
    }

    private var active = true
    private(set) var shownPlace: Place = .inbox

    func showing(_ place: Place) { shownPlace = place }

    private func tick() async {
        guard active else { return }
        if Date().timeIntervalSince(lastSync) > 5 * 60 { await sync() }
        await load(shownPlace)
        await refreshCounts()
    }

    /// The app came to the front, or left it.
    func setActive(_ active: Bool) async {
        self.active = active
        guard !Demo.enabled else { return }
        if active {
            guard accountsLoaded else { return }
            await loadAccounts()
            await sync()
            await load(shownPlace)
            await refreshCounts()
        } else {
            // Leaving doesn't take anything back: what was waiting goes now.
            await flush()
        }
    }

    func refresh(_ place: Place) async {
        await sync()
        await load(place)
        await refreshCounts()
    }

    // MARK: Actions

    /// Ids on their way out of the lists, so a reload doesn't bring them back.
    private var leaving: Set<String> = []

    private struct ActionBody: Encodable { let action: String }
    private struct SnoozeBody: Encodable { let until: Date }

    /// Acts on conversations shown in `place`. Moves wait a moment so they can be
    /// taken back; marks and stars go at once.
    func act(_ action: ThreadAction, on threads: [MailThread], in place: Place, until: Date? = nil) {
        let ids = threads.map(\.id).filter { !$0.hasPrefix(draftPrefix) }
        guard !ids.isEmpty else { return }
        let moves = until != nil || [.archive, .trash, .inbox, .spam, .delete].contains(action)
        if until != nil || [.archive, .trash, .spam, .delete].contains(action) { pinned.removeAll { ids.contains($0.id) } }
        for index in pinned.indices where ids.contains(pinned[index].id) {
            switch action {
            case .read: pinned[index].isRead = true
            case .unread: pinned[index].isRead = false
            case .star: pinned[index].isStarred = true
            case .unstar: pinned[index].isStarred = false
            default: break
            }
        }
        withAnimation(.snappy(duration: 0.25)) {
            for key in lists.keys {
                guard var list = lists[key] else { continue }
                let leaves = until != nil || self.place(of: key).leaves(action)
                if leaves {
                    list.threads.removeAll { ids.contains($0.id) }
                } else {
                    for index in list.threads.indices where ids.contains(list.threads[index].id) {
                        switch action {
                        case .read: list.threads[index].isRead = true
                        case .unread: list.threads[index].isRead = false
                        case .star: list.threads[index].isStarred = true
                        case .unstar: list.threads[index].isStarred = false
                        default: break
                        }
                    }
                }
                lists[key] = list
            }
        }
        if action == .read || action == .unread {
            let change = threads.filter { $0.isRead != (action == .read) }.count
            unreadCount = max(0, unreadCount + (action == .read ? -change : change))
        }
        let send: () async -> Void = { [weak self] in
            guard !Demo.enabled else { return }
            await withTaskGroup(of: Error?.self) { group in
                for id in ids {
                    group.addTask {
                        do {
                            if let until { try await API.run(conversationPath(id, "/snooze"), SnoozeBody(until: until)) }
                            else { try await API.run(conversationPath(id, "/actions"), ActionBody(action: action.rawValue)) }
                            return nil
                        } catch { return error }
                    }
                }
                for await error in group {
                    if let error { await self?.failed(error) }
                }
            }
            await self?.settled(ids)
        }

        guard moves else {
            Task { await send() }
            return
        }
        leaving.formUnion(ids)
        let message: String
        if let until {
            let moment = formatMoment(until)
            message = t("Snoozed until \(moment)", "Uitgesteld tot \(moment)")
        } else {
            message = doneMessage(action, count: ids.count)
        }
        let toast = Toast(message: message, hasUndo: true)
        let id = toast.id
        pending[id] = send
        timers[id] = Task { [weak self] in
            try? await Task.sleep(nanoseconds: (self?.undoSeconds ?? 5) * 1_000_000_000)
            guard !Task.isCancelled else { return }
            await self?.go(id)
        }
        present(toast)
    }

    private func doneMessage(_ action: ThreadAction, count: Int) -> String {
        let many = count > 1
        switch action {
        case .archive: return many ? t("\(count) conversations archived", "\(count) gesprekken gearchiveerd") : t("Archived", "Gearchiveerd")
        case .trash: return many ? t("\(count) conversations moved to trash", "\(count) gesprekken naar prullenbak") : t("Moved to trash", "Naar prullenbak verplaatst")
        case .inbox: return many ? t("\(count) conversations moved to inbox", "\(count) gesprekken naar inbox") : t("Moved to inbox", "Naar inbox verplaatst")
        case .spam: return many ? t("\(count) conversations reported as spam", "\(count) gesprekken als spam gemeld") : t("Reported as spam", "Als spam gemeld")
        case .delete: return many ? t("\(count) conversations deleted", "\(count) gesprekken verwijderd") : t("Deleted for good", "Definitief verwijderd")
        default: return ""
        }
    }

    private func go(_ id: UUID) async {
        timers[id] = nil
        guard let send = pending.removeValue(forKey: id) else { return }
        if toast?.id == id { dismissToast() }
        await send()
    }

    /// Takes back the move the toast speaks of: nothing was sent, so the lists
    /// simply come back from the server.
    func undo(_ toast: Toast) {
        timers.removeValue(forKey: toast.id)?.cancel()
        guard pending.removeValue(forKey: toast.id) != nil else { return }
        dismissToast()
        leaving.removeAll()
        Task {
            await load(shownPlace)
            await refreshCounts()
        }
    }

    /// Sends everything still waiting, now.
    func flush() async {
        for id in Array(pending.keys) {
            timers.removeValue(forKey: id)?.cancel()
            await go(id)
        }
    }

    private func settled(_ ids: [String]) async {
        leaving.subtract(ids)
        guard pending.isEmpty else { return }
        await refreshCounts()
        if shownPlace == .snoozed { await load(.snoozed) }
    }

    private func failed(_ error: Error) async {
        show(error)
        await load(shownPlace)
    }

    func unsnooze(_ thread: MailThread) async {
        withAnimation { lists[key(.snoozed)]?.threads.removeAll { $0.id == thread.id } }
        do {
            try await API.run(conversationPath(thread.id, "/snooze"), method: "DELETE")
            present(Toast(message: t("Back in the inbox", "Terug in de inbox")))
        } catch { show(error) }
        await load(.inbox)
        await refreshCounts()
    }

    // MARK: Reading

    func cachedDetail(_ id: String) -> ThreadDetail? { details[id] }

    func detail(_ id: String, fresh: Bool = false) async throws -> ThreadDetail {
        if Demo.enabled { return Demo.detail(id) }
        if !fresh, let kept = details[id] { return kept }
        let detail: ThreadDetail = try await API.get(conversationPath(id))
        // Kept in memory only, and only a handful: mail bodies are never stored.
        if details.count > 20 { details.removeAll() }
        details[id] = detail
        return detail
    }

    func summary(_ id: String) async -> MailSummary? {
        if Demo.enabled { return Demo.summary }
        // Each can be off on its own; with both off nothing is asked at all.
        let model = preferences.summaries != false
        let codes = preferences.codes != false
        guard model || codes else { return nil }
        if let kept = summaries[id] { return kept }
        let path = conversationPath(id, "/summary")
        let off = [model ? nil : "ai=0", codes ? nil : "codes=0"].compactMap { $0 }.joined(separator: "&")
        let url = off.isEmpty ? path : "\(path)\(path.contains("?") ? "&" : "?")\(off)"
        guard let summary: MailSummary = try? await API.get(url) else { return nil }
        summaries[id] = summary
        return summary
    }

    private struct Replies: Decodable { let replies: [ReplySuggestion] }

    /// Three replies to start from, when the newest message asks for an answer.
    func replies(_ id: String) async -> [ReplySuggestion] {
        if Demo.enabled { return Demo.replies }
        guard preferences.replySuggestions != false else { return [] }
        let answer: Replies? = try? await API.get(conversationPath(id, "/replies"))
        return answer?.replies ?? []
    }

    /// One message in the reader's language; asked for on request, never kept.
    func translation(thread: String, message: String) async throws -> MailTranslation {
        if Demo.enabled { return Demo.translation }
        let path = conversationPath(thread, "/translation")
        return try await API.get("\(path)\(path.contains("?") ? "&" : "?")message=\(message.queryEncoded)")
    }

    var aiWriting: Bool { preferences.aiWriting != false }

    private struct AttachmentBody: Encodable {
        let messageId: String
        let attachmentId: String
    }

    /// Downloads a file to a temporary place and answers where it is.
    func download(_ attachment: MailAttachment, message: MailMessage, thread: String) async throws -> URL {
        let data = try await API.bytes(conversationPath(thread, "/attachment"), AttachmentBody(messageId: message.id, attachmentId: attachment.id))
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        // Only the last part of the name: a stranger chose it.
        let name = attachment.name.split(whereSeparator: { $0 == "/" || $0 == "\\" }).last.map(String.init) ?? "file"
        let url = folder.appendingPathComponent(name)
        try data.write(to: url, options: .completeFileProtection)
        return url
    }

    func inlineImage(_ image: MailInlineImage, message: MailMessage, thread: String) async -> Data? {
        try? await API.bytes(conversationPath(thread, "/attachment"), AttachmentBody(messageId: message.id, attachmentId: image.id))
    }

    // MARK: Search

    func search(_ query: String) async throws -> [MailThread] {
        if Demo.enabled { return Demo.threads.filter { "\($0.subject) \($0.fromName ?? "")".localizedCaseInsensitiveContains(query) } }
        let result: SearchResult = try await API.get("/api/mail/search?q=\(query.queryEncoded)")
        return result.hits.map(MailThread.init(hit:))
    }

    private struct Contacts: Decodable { let contacts: [Contact] }

    func contacts(_ query: String) async -> [Contact] {
        guard !Demo.enabled else { return [] }
        let answer: Contacts? = try? await API.get("/api/mail/contacts?q=\(query.queryEncoded)")
        return answer?.contacts ?? []
    }

    // MARK: Writing

    /// Syncs these mailboxes a moment after sending, so the message is in Sent (`syncSoon`).
    func syncSoon() {
        Task {
            try? await Task.sleep(nanoseconds: 2_500_000_000)
            await sync()
            await load(shownPlace)
        }
    }

    func forget(detail id: String) { details[id] = nil }

    // MARK: Selecting several

    func toggle(_ thread: MailThread) {
        if selected.contains(thread.id) { selected.remove(thread.id) } else { selected.insert(thread.id) }
    }

    func stopSelecting() {
        selecting = false
        selected = []
    }

    // MARK: Mailboxes

    private struct ConnectStart: Encodable {
        let returnTo = "ios"
        /// The address of a mailbox shared with whoever signs in.
        var shared: String?
    }
    private struct SplitStart: Encodable { let email: String }
    private struct ConnectURL: Decodable { let url: String }
    private struct ConnectFinish: Encodable {
        let state: String
        let code: String
    }

    private var flow: WebFlow?

    /// Connects (or reconnects) a mailbox: the provider's own page in a browser
    /// sheet, finished here. Answers whether a mailbox was connected; a refusal
    /// comes back as the error to show.
    func connect(_ provider: MailProvider, shared: String? = nil) async throws -> Bool {
        let start: ConnectURL = try await API.post("/api/mail/connect/\(provider.rawValue)", ConnectStart(shared: shared))
        guard let url = URL(string: start.url) else { throw APIError(message: connectErrorText("failed"), status: 0) }
        let flow = WebFlow()
        self.flow = flow
        defer { self.flow = nil }
        guard let answer = try await flow.run(url) else { return false }
        if let code = answer["error"] { throw APIError(message: connectErrorText(code), status: 0, code: code) }
        guard let state = answer["state"], let code = answer["code"] else { throw APIError(message: connectErrorText("failed"), status: 0) }
        do {
            try await API.run("/api/mail/connect/\(provider.rawValue)/finish", ConnectFinish(state: state, code: code))
        } catch let failure as APIError {
            throw APIError(message: connectErrorText(failure.code ?? "failed"), status: failure.status, code: failure.code)
        }
        await loadAccounts()
        Task {
            await sync()
            await load(.inbox)
            await refreshCounts()
        }
        return true
    }

    func connectMoneybird() async throws -> Bool {
        let start: ConnectURL = try await API.post("/api/connections/moneybird/connect", ConnectStart())
        guard let url = URL(string: start.url) else { throw APIError(message: connectErrorText("failed"), status: 0) }
        let flow = WebFlow()
        self.flow = flow
        defer { self.flow = nil }
        guard let answer = try await flow.run(url) else { return false }
        guard answer["error"] == nil, let state = answer["state"], let code = answer["code"] else {
            throw APIError(message: t("Moneybird wasn't connected.", "Moneybird is niet gekoppeld."), status: 0)
        }
        try await API.run("/api/connections/moneybird/finish", ConnectFinish(state: state, code: code))
        await loadConnections()
        return true
    }

    private struct AdministrationChoice: Encodable { let administrationId: String? }

    func setMoneybirdDefault(_ id: String?) async {
        do {
            // An explicit null means: ask each time.
            var request = API.request("/api/connections/moneybird", method: "PATCH")
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            request.httpBody = Data((id.map { "{\"administrationId\":\"\($0)\"}" } ?? "{\"administrationId\":null}").utf8)
            _ = try await API.send(request)
        } catch { show(error) }
        await loadConnections()
    }

    func disconnectMoneybird() async {
        do { try await API.run("/api/connections/moneybird", method: "DELETE") } catch { show(error) }
        await loadConnections()
    }

    /// Splits an address (a group, a distribution list, an alias) off a mailbox,
    /// so mail that came in on it shows as a mailbox of its own.
    func split(_ account: MailAccount, address: String) async throws {
        try await API.run("/api/mail/accounts/\(account.id)/splits", SplitStart(email: address))
        lists = [:]
        await loadAccounts()
        await load(shownPlace)
        await refreshCounts()
    }

    func disconnect(_ account: MailAccount) async {
        do {
            try await API.run("/api/mail/accounts/\(account.id)", method: "DELETE")
            if accountFilter == account.id { accountFilter = "" }
            lists = [:]
            await loadAccounts()
            await load(shownPlace)
            await refreshCounts()
        } catch { show(error) }
    }

    private struct ColorChange: Encodable { let color: Int }

    func setColor(_ account: MailAccount, _ color: Int) {
        guard let index = accounts.firstIndex(where: { $0.id == account.id }) else { return }
        accounts[index].color = color
        guard !Demo.enabled else { return }
        Task {
            do { try await API.run("/api/mail/accounts/\(account.id)", ColorChange(color: color), method: "PATCH") } catch { show(error) }
        }
    }

    /// Which signature a mailbox adds to new mail and to replies. Both keys go
    /// along, so "none" is said out loud.
    func setSignatures(_ account: MailAccount, new: String?, reply: String?) {
        guard let index = accounts.firstIndex(where: { $0.id == account.id }) else { return }
        accounts[index].signatures = .init(newId: new, replyId: reply)
        guard !Demo.enabled else { return }
        Task {
            do {
                func value(_ id: String?) -> String { id.map { "\"\($0)\"" } ?? "null" }
                var request = API.request("/api/mail/accounts/\(account.id)", method: "PATCH")
                request.setValue("application/json", forHTTPHeaderField: "Content-Type")
                request.httpBody = Data("{\"signatureNewId\":\(value(new)),\"signatureReplyId\":\(value(reply))}".utf8)
                _ = try await API.send(request)
            } catch { show(error) }
        }
    }

    // MARK: Signatures

    private struct SignatureBody: Encodable {
        let name: String
        let html: String
    }

    func saveSignature(id: String?, name: String, html: String) async throws -> MailSignature {
        if Demo.enabled { return MailSignature(id: id ?? UUID().uuidString, name: name, html: html) }
        if let id {
            try await API.run("/api/mail/signatures/\(id)", SignatureBody(name: name, html: html), method: "PATCH")
            await loadSignatures()
            return MailSignature(id: id, name: name, html: html)
        }
        let made: MailSignature = try await API.post("/api/mail/signatures", SignatureBody(name: name, html: html))
        await loadSignatures()
        return made
    }

    func deleteSignature(_ signature: MailSignature) async {
        signatures.removeAll { $0.id == signature.id }
        guard !Demo.enabled else { return }
        do { try await API.run("/api/mail/signatures/\(signature.id)", method: "DELETE") } catch { show(error) }
        await loadSignatures()
        await loadAccounts()
    }

    // MARK: Preferences

    /// Saves what changed, the screen first (`lib/preferences.ts`).
    func save(_ change: (inout MailPreferences) -> Void) {
        let before = preferences
        change(&preferences)
        guard !Demo.enabled else { return }
        let now = preferences
        Task {
            do {
                let answer: Preferences = try await API.post("/api/mail/preferences", now, method: "PATCH")
                // Something newer may have been chosen meanwhile; only the server's
                // tidied sidebar is worth taking over.
                if preferences.sidebar == now.sidebar, let saved = answer.preferences { preferences.sidebar = saved.sidebar }
            } catch {
                preferences = before
                show(error)
            }
        }
    }

    // MARK: Emptying the trash

    private struct Emptied: Decodable {
        let deleted: Int
        let done: Bool
    }

    /// Only Outlook can delete for good (`components/empty-trash.tsx`).
    var emptiableAccounts: [MailAccount] {
        // A split-off address shares its mailbox's trash, which is emptied from the mailbox.
        accounts.filter { $0.isActive && !$0.isSplit && $0.canDeleteForever && (accountFilter.isEmpty || $0.id == accountFilter) }
    }

    func emptyTrash() async {
        var total = 0
        do {
            for account in emptiableAccounts {
                for _ in 0..<100 {
                    let round: Emptied = try await API.post("/api/mail/accounts/\(account.id)/trash/empty")
                    total += round.deleted
                    if round.done { break }
                }
            }
            present(Toast(message: t("Trash emptied", "Prullenbak geleegd")))
        } catch { show(error) }
        lists[key(.trash)] = nil
        await load(.trash)
    }

    // MARK: Toasts

    func present(_ toast: Toast) {
        toastTimer?.cancel()
        withAnimation(.snappy(duration: 0.25)) { self.toast = toast }
        let seconds: UInt64 = toast.hasUndo ? undoSeconds : 3
        toastTimer = Task { [weak self] in
            try? await Task.sleep(nanoseconds: seconds * 1_000_000_000)
            guard !Task.isCancelled else { return }
            if self?.toast?.id == toast.id { self?.dismissToast() }
        }
    }

    func dismissToast() {
        withAnimation(.snappy(duration: 0.25)) { toast = nil }
    }

    func show(_ error: Error) {
        present(Toast(message: errorText(error), isError: true))
    }

    func stop() {
        ticker?.cancel()
        toastTimer?.cancel()
    }
}

extension MailThread {
    init(draft: MailDraftLine) {
        self.init(
            id: "\(draftPrefix)\(draft.accountId):\(draft.id)",
            accountId: draft.accountId,
            subject: draft.subject,
            snippet: draft.snippet,
            fromName: nil,
            fromEmail: nil,
            receivedAt: draft.updatedAt,
            isRead: true,
            isStarred: false,
            hasAttachments: draft.hasAttachments,
            messageCount: 1,
            to: draft.to
        )
    }

    /// The provider's draft id, when this line is a draft.
    var draftId: String? {
        guard id.hasPrefix(draftPrefix) else { return nil }
        return String(id.dropFirst(draftPrefix.count + accountId.count + 1))
    }
}
