import Foundation

struct APIError: LocalizedError {
    let message: String
    let status: Int
    /// Better Auth's own name for what went wrong, such as `INVALID_PASSWORD`.
    var code: String?
    /// The organization shown has no plan (`needsPlan`), or the app is invite-only.
    var noAccess = false
    var needsPlan = false
    /// Gmail is by invitation for now.
    var gmailInvite = false

    var errorDescription: String? { message }
}

extension Notification.Name {
    /// The API no longer knows the session: back to the sign-in screen.
    static let signedOut = Notification.Name("even.signedOut")
}

/// The Even API with the session token (`apps/mail-web/src/lib/api.ts`).
enum API {
    static let baseURL: URL = {
        let environment = ProcessInfo.processInfo.environment["EVEN_API_URL"]
        return URL(string: environment ?? "https://api.jornboerema.nl")!
    }()

    static let authURL: URL = {
        let environment = ProcessInfo.processInfo.environment["EVEN_AUTH_URL"]
        return URL(string: environment ?? "https://app.jornboerema.nl")!
    }()

    /// Writes are refused without a known origin (the API's CSRF guard for
    /// cookies). A native app has none, so it names the Even app's, as the
    /// desktop apps do; the bearer token is what actually signs it in.
    private static let origin = "tauri://localhost"

    /// Test runs must never change the real account: with `EVEN_BLOCK_WRITES=1`
    /// everything but reading is answered locally as if it had worked.
    static let blocksWrites = ProcessInfo.processInfo.environment["EVEN_BLOCK_WRITES"] == "1"

    /// The organization whose mail is shown, sent along as the web does
    /// (`X-Even-Organization`); without it the API takes the session's own.
    nonisolated(unsafe) static var organizationId: String?

    private static let session: URLSession = {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.requestCachePolicy = .reloadIgnoringLocalCacheData
        configuration.httpCookieStorage = nil
        configuration.httpShouldSetCookies = false
        configuration.timeoutIntervalForRequest = 60
        return URLSession(configuration: configuration)
    }()

    static let decoder: JSONDecoder = {
        let decoder = JSONDecoder()
        let withFraction = ISO8601DateFormatter()
        withFraction.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        let plain = ISO8601DateFormatter()
        decoder.dateDecodingStrategy = .custom { decoder in
            let text = try decoder.singleValueContainer().decode(String.self)
            if let date = withFraction.date(from: text) ?? plain.date(from: text) { return date }
            throw DecodingError.dataCorrupted(.init(codingPath: decoder.codingPath, debugDescription: "Not a date: \(text)"))
        }
        return decoder
    }()

    static let encoder: JSONEncoder = {
        let encoder = JSONEncoder()
        encoder.dateEncodingStrategy = .custom { date, encoder in
            let formatter = ISO8601DateFormatter()
            formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
            var container = encoder.singleValueContainer()
            try container.encode(formatter.string(from: date))
        }
        return encoder
    }()

    struct Empty: Codable {}

    /// Which app this is and in which version, so the API can refuse one that is too old (426).
    static let client = "ios/\(Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? "0")"

    static func request(_ path: String, method: String = "GET", body: (any Encodable)? = nil, token: String? = Keychain.token) -> URLRequest {
        var request = URLRequest(url: URL(string: baseURL.absoluteString + path)!)
        request.httpMethod = method
        request.setValue(origin, forHTTPHeaderField: "Origin")
        request.setValue(Prefs.shared.languageCode, forHTTPHeaderField: "Accept-Language")
        request.setValue(client, forHTTPHeaderField: "X-Even-Client")
        if let token { request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization") }
        if let organizationId { request.setValue(organizationId, forHTTPHeaderField: "X-Even-Organization") }
        if let body {
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            request.httpBody = try? encoder.encode(body)
        }
        return request
    }

    /// The raw answer; throws the API's own message when it refuses.
    static func send(_ request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        if blocksWrites, request.httpMethod != "GET" {
            let response = HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: nil, headerFields: nil)!
            return (Data("{}".utf8), response)
        }
        // A screen that goes away takes its task with it, and SwiftUI builds a
        // pushed screen twice: the request must outlive the task that asked, or a
        // list opens on "cancelled". What comes back is simply not looked at.
        let (data, response) = try await Task.detached { try await session.data(for: request) }.value
        guard let http = response as? HTTPURLResponse else { throw APIError(message: t("No answer", "Geen antwoord"), status: 0) }
        guard (200..<300).contains(http.statusCode) else {
            // Signing in and inviting answer 401 for their own reasons.
            let path = request.url?.path ?? ""
            if http.statusCode == 401, !path.hasPrefix("/api/auth/"), path != "/api/workspaces" {
                NotificationCenter.default.post(name: .signedOut, object: nil)
            }
            throw failure(data, http.statusCode)
        }
        return (data, http)
    }

    private struct Failure: Decodable {
        let error: String?
        let message: String?
        let code: String?
        let noAccess: Bool?
        let needsPlan: Bool?
        let gmailInvite: Bool?
    }

    private static func failure(_ data: Data, _ status: Int) -> APIError {
        let failure = try? JSONDecoder().decode(Failure.self, from: data)
        let fallback = status == 429
            ? t("Too many tries. Wait a moment.", "Te vaak geprobeerd. Wacht even.")
            : HTTPURLResponse.localizedString(forStatusCode: status)
        return APIError(
            message: failure?.error ?? failure?.message ?? fallback, status: status, code: failure?.code,
            noAccess: failure?.noAccess ?? false, needsPlan: failure?.needsPlan ?? false, gmailInvite: failure?.gmailInvite ?? false
        )
    }

    static func get<T: Decodable>(_ path: String) async throws -> T {
        let (data, _) = try await send(request(path))
        return try decoder.decode(T.self, from: data)
    }

    @discardableResult
    static func post<T: Decodable>(_ path: String, _ body: (any Encodable)? = nil, method: String = "POST") async throws -> T {
        let (data, _) = try await send(request(path, method: method, body: body ?? Empty()))
        return try decoder.decode(T.self, from: data)
    }

    /// A write whose answer doesn't matter.
    static func run(_ path: String, _ body: (any Encodable)? = nil, method: String = "POST") async throws {
        _ = try await send(request(path, method: method, body: body ?? Empty()))
    }

    /// Text as it is written: everything so far, each time more of it arrives.
    static func stream(_ path: String, _ body: any Encodable) -> AsyncThrowingStream<String, Error> {
        AsyncThrowingStream { continuation in
            let task = Task {
                do {
                    var request = request(path, method: "POST", body: body)
                    request.timeoutInterval = 120
                    let (bytes, response) = try await session.bytes(for: request)
                    guard let http = response as? HTTPURLResponse else { throw APIError(message: t("No answer", "Geen antwoord"), status: 0) }
                    var data = Data()
                    guard (200..<300).contains(http.statusCode) else {
                        for try await byte in bytes { data.append(byte) }
                        let failure = try? JSONDecoder().decode(Failure.self, from: data)
                        throw APIError(message: failure?.error ?? failure?.message ?? HTTPURLResponse.localizedString(forStatusCode: http.statusCode), status: http.statusCode)
                    }
                    for try await byte in bytes {
                        data.append(byte)
                        // Whole words at a time; a character cut in half waits for its rest.
                        if byte == 0x20 || byte == 0x0A, let text = String(data: data, encoding: .utf8) { continuation.yield(text) }
                    }
                    continuation.yield(String(decoding: data, as: UTF8.self))
                    continuation.finish()
                } catch {
                    continuation.finish(throwing: error)
                }
            }
            continuation.onTermination = { _ in task.cancel() }
        }
    }

    /// An answer that comes one line at a time (Evi's, as JSON per line), each
    /// line as soon as it is there.
    static func lines(_ path: String, _ body: any Encodable) -> AsyncThrowingStream<String, Error> {
        AsyncThrowingStream { continuation in
            let task = Task {
                do {
                    var request = request(path, method: "POST", body: body)
                    request.timeoutInterval = 180
                    let (bytes, response) = try await session.bytes(for: request)
                    guard let http = response as? HTTPURLResponse else { throw APIError(message: t("No answer", "Geen antwoord"), status: 0) }
                    guard (200..<300).contains(http.statusCode) else {
                        var data = Data()
                        for try await byte in bytes { data.append(byte) }
                        if http.statusCode == 401 { NotificationCenter.default.post(name: .signedOut, object: nil) }
                        throw failure(data, http.statusCode)
                    }
                    for try await line in bytes.lines { continuation.yield(line) }
                    continuation.finish()
                } catch {
                    continuation.finish(throwing: error)
                }
            }
            continuation.onTermination = { _ in task.cancel() }
        }
    }

    /// Raw bytes, for one chunk of a file.
    static func upload(_ path: String, _ data: Data) async throws {
        var request = request(path, method: "PUT")
        request.setValue("application/octet-stream", forHTTPHeaderField: "Content-Type")
        request.httpBody = data
        request.timeoutInterval = 120
        _ = try await send(request)
    }

    /// Binary answers, such as attachments.
    static func bytes(_ path: String, _ body: any Encodable) async throws -> Data {
        var request = request(path, method: "POST", body: body)
        request.timeoutInterval = 120
        // Reading an attachment is a POST (ids outgrow a URL) but changes nothing.
        let (data, response) = try await Task.detached { try await session.data(for: request) }.value
        guard let http = response as? HTTPURLResponse, (200..<300).contains(http.statusCode) else {
            throw APIError(message: t("Could not download the file", "Bestand downloaden lukte niet"), status: (response as? HTTPURLResponse)?.statusCode ?? 0)
        }
        return data
    }
}

func errorText(_ error: Error) -> String {
    if let api = error as? APIError { return api.message }
    switch (error as? URLError)?.code {
    case .notConnectedToInternet, .networkConnectionLost, .dataNotAllowed: return t("No internet connection", "Geen internetverbinding")
    case .timedOut: return t("That took too long. Try again.", "Dat duurde te lang. Probeer het opnieuw.")
    case .cannotFindHost, .cannotConnectToHost, .dnsLookupFailed: return t("Even can't be reached right now.", "Even is nu niet bereikbaar.")
    default: return error.localizedDescription
    }
}

extension String {
    /// For a value inside a query string.
    var queryEncoded: String {
        var allowed = CharacterSet.alphanumerics
        allowed.insert(charactersIn: "-._~")
        return addingPercentEncoding(withAllowedCharacters: allowed) ?? self
    }
}
