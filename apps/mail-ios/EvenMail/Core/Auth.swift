import AuthenticationServices
import CryptoKit
import Foundation
import Network
import Security
import UIKit

/// The session token, kept in the keychain of this device only.
enum Keychain {
    private static let service = "nl.jornboerema.even.mail"
    private static let account = "session-token"
    /// A token handed in for a test run; never written to the keychain.
    private static let injected = ProcessInfo.processInfo.environment["EVEN_TOKEN"]
    private static var cached: String?

    static var token: String? {
        if let injected, !injected.isEmpty { return injected }
        if let cached { return cached }
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
            kSecReturnData as String: true,
            kSecMatchLimit as String: kSecMatchLimitOne,
        ]
        var item: CFTypeRef?
        guard SecItemCopyMatching(query as CFDictionary, &item) == errSecSuccess, let data = item as? Data else { return nil }
        cached = String(data: data, encoding: .utf8)
        return cached
    }

    static func store(_ token: String?) {
        cached = token
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
        ]
        SecItemDelete(query as CFDictionary)
        guard let token else { return }
        var item = query
        item[kSecValueData as String] = Data(token.utf8)
        item[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlock
        SecItemAdd(item as CFDictionary, nil)
    }
}

/// Who is signed in on this device.
@Observable
@MainActor
final class Session {
    enum State: Equatable {
        case loading
        case signedOut
        case signedIn(SessionUser)
    }

    var state: State = .loading
    var signingIn = false
    var error: String?
    /// New accounts walk through the first-run steps once (`user.onboardedAt`).
    var onboarded = true
    /// The organization the account last looked at, on any device.
    var activeOrganizationId: String?
    /// This session's own token, to tell this device apart in the list of devices.
    var token: String?
    /// Which other ways of signing in the account site offers.
    var providers: [String] = []

    private var flow: BrowserSignIn?
    private var observer: NSObjectProtocol?
    /// A password sign-in waiting for its second step: the cookie that names it.
    private var twoFactorCookie: String?

    init() {
        observer = NotificationCenter.default.addObserver(forName: .signedOut, object: nil, queue: .main) { [weak self] _ in
            Task { @MainActor in self?.forget() }
        }
    }

    var user: SessionUser? {
        if case .signedIn(let user) = state { return user }
        return nil
    }

    private struct Current: Decodable {
        let user: User
        let session: Info?

        struct Info: Decodable {
            let token: String?
            let activeOrganizationId: String?
        }

        struct User: Decodable {
            let id: String
            let email: String
            let name: String?
            let emailVerified: Bool?
            let twoFactorEnabled: Bool?
            /// Absent from an older API, where nobody had first-run steps.
            let onboarded: Bool

            enum Keys: String, CodingKey { case id, email, name, emailVerified, twoFactorEnabled, onboardedAt }

            init(from decoder: Decoder) throws {
                let values = try decoder.container(keyedBy: Keys.self)
                id = try values.decode(String.self, forKey: .id)
                email = try values.decode(String.self, forKey: .email)
                name = try values.decodeIfPresent(String.self, forKey: .name)
                emailVerified = try values.decodeIfPresent(Bool.self, forKey: .emailVerified)
                twoFactorEnabled = try values.decodeIfPresent(Bool.self, forKey: .twoFactorEnabled)
                onboarded = !values.contains(.onboardedAt) || (try? values.decodeNil(forKey: .onboardedAt)) == false
            }

            var plain: SessionUser {
                SessionUser(id: id, email: email, name: name, emailVerified: emailVerified, twoFactorEnabled: twoFactorEnabled)
            }
        }
    }

    /// Asks the API who the stored token belongs to.
    func restore() async {
        if Demo.enabled {
            onboarded = Demo.show != "welcome"
            state = Demo.show == "signin" ? .signedOut : .signedIn(Demo.user)
            return
        }
        guard Keychain.token != nil else {
            state = .signedOut
            return
        }
        do {
            try await read()
        } catch let failure as APIError where failure.status == 401 || failure.status == 403 {
            forget()
        } catch {
            // Offline or a passing fault: the token stays, and the screen offers to try again.
            self.error = errorText(error)
            state = .signedOut
        }
    }

    /// Reads the account again, after something about it changed.
    func refresh() async {
        guard !Demo.enabled else { return }
        try? await read()
    }

    private func read() async throws {
        // Better Auth answers `null` for a session it no longer knows.
        let current: Current? = try await API.get("/api/auth/get-session")
        guard let current else { return forget() }
        onboarded = current.user.onboarded
        activeOrganizationId = current.session?.activeOrganizationId
        token = current.session?.token
        state = .signedIn(current.user.plain)
    }

    func finishedOnboarding() { onboarded = true }

    private struct Providers: Decodable { let providers: [String] }

    func loadProviders() async {
        guard !Demo.enabled, providers.isEmpty else { return }
        if let answer: Providers = try? await API.get("/api/auth/sign-in/providers") { providers = answer.providers }
    }

    // MARK: Signing in with a password

    enum Step: Equatable {
        case done
        /// The account asks for a code from an authenticator app.
        case twoFactor
        /// The address still has to be confirmed; a new mail is on its way.
        case verify
    }

    private struct Credentials: Encodable {
        let email: String
        let password: String
    }

    private struct SignedIn: Decodable {
        let twoFactorRedirect: Bool?
    }

    func signIn(email: String, password: String) async -> Step? {
        await attempt {
            let request = API.request("/api/auth/sign-in/email", method: "POST", body: Credentials(email: email, password: password), token: nil)
            do {
                let (data, response) = try await API.send(request)
                if (try? JSONDecoder().decode(SignedIn.self, from: data))?.twoFactorRedirect == true {
                    // The second step is tied to this first one by a cookie only.
                    let cookies = HTTPCookie.cookies(withResponseHeaderFields: response.allHeaderFields as? [String: String] ?? [:], for: API.baseURL)
                    self.twoFactorCookie = cookies.map { "\($0.name)=\($0.value)" }.joined(separator: "; ")
                    return .twoFactor
                }
                try await self.accept(response)
                return .done
            } catch let failure as APIError where failure.code == "EMAIL_NOT_VERIFIED" {
                return .verify
            } catch let failure as APIError where failure.code == "INVALID_EMAIL_OR_PASSWORD" {
                throw APIError(message: t("That e-mail address or password isn't right.", "Dat e-mailadres of wachtwoord klopt niet."), status: 401)
            }
        }
    }

    private struct Code: Encodable { let code: String }

    func verifyTwoFactor(code: String, backup: Bool) async -> Step? {
        await attempt {
            var request = API.request("/api/auth/two-factor/\(backup ? "verify-backup-code" : "verify-totp")", method: "POST", body: Code(code: code), token: nil)
            if let cookie = self.twoFactorCookie { request.setValue(cookie, forHTTPHeaderField: "Cookie") }
            do {
                let (_, response) = try await API.send(request)
                try await self.accept(response)
                self.twoFactorCookie = nil
                return .done
            } catch let failure as APIError where failure.code == "INVALID_CODE" || failure.code == "INVALID_BACKUP_CODE" {
                throw APIError(message: t("That code isn't right.", "Die code klopt niet."), status: 400)
            }
        }
    }

    private struct NewAccount: Encodable {
        let name: String
        let email: String
        let password: String
        let callbackURL: String
    }

    /// Makes an account. Nobody is signed in yet: the address is confirmed first.
    func signUp(name: String, email: String, password: String) async -> Step? {
        await attempt {
            let body = NewAccount(name: name, email: email, password: password, callbackURL: "\(API.authURL.absoluteString)/login")
            do {
                try await API.run("/api/auth/sign-up/email", body)
            } catch let failure as APIError where failure.code == "USER_ALREADY_EXISTS" || failure.code == "USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL" {
                throw APIError(message: t("There's already an account with that address. Sign in instead.", "Er is al een account met dat adres. Log in."), status: 422)
            }
            return .verify
        }
    }

    private struct Reset: Encodable {
        let email: String
        let redirectTo: String
    }

    /// Mails a link that sets a new password on the account site.
    func requestReset(email: String) async -> Bool {
        await attempt {
            try await API.run("/api/auth/request-password-reset", Reset(email: email, redirectTo: "\(API.authURL.absoluteString)/reset-password"))
            return .done
        } != nil
    }

    private func attempt(_ work: @escaping () async throws -> Step) async -> Step? {
        guard !signingIn else { return nil }
        signingIn = true
        error = nil
        defer { signingIn = false }
        do { return try await work() } catch {
            self.error = errorText(error)
            return nil
        }
    }

    /// Keeps the token an answer carries and reads who it belongs to.
    private func accept(_ response: HTTPURLResponse) async throws {
        guard let token = response.value(forHTTPHeaderField: "set-auth-token"), !token.isEmpty else {
            throw APIError(message: t("Signing in failed. Try again.", "Inloggen is mislukt. Probeer het opnieuw."), status: 0)
        }
        Keychain.store(token)
        try await read()
    }

    /// An answer that replaced the session (a new password does) carries the new token.
    func keepToken(from response: HTTPURLResponse) {
        if let token = response.value(forHTTPHeaderField: "set-auth-token"), !token.isEmpty { Keychain.store(token) }
    }

    /// Signs in through the account site in the browser, as the desktop app does:
    /// for Google, Microsoft, Apple and passkeys, which live there.
    func signIn() async {
        guard !signingIn else { return }
        signingIn = true
        error = nil
        defer { signingIn = false; flow = nil }
        do {
            let flow = BrowserSignIn()
            self.flow = flow
            _ = try await flow.run()
            try await read()
        } catch is CancellationError {
            // Closed the browser: nothing to say.
        } catch {
            self.error = errorText(error)
        }
    }

    func signOut() async {
        // While the session still stands: this device stops getting this account's mail.
        await Push.shared.stop()
        try? await API.run("/api/auth/sign-out")
        forget()
    }

    /// The account is gone, or signed out elsewhere.
    func forget() {
        Keychain.store(nil)
        API.organizationId = nil
        activeOrganizationId = nil
        token = nil
        onboarded = true
        state = .signedOut
    }
}

/// The browser sign-in of `packages/auth/src/desktop-sign-in.ts`: the account
/// site, already signed in or signing in there, hands a one-time code to this
/// app on 127.0.0.1, and the app trades code and PKCE verifier for a session of
/// its own. Every sign-in method the account site gains works here unchanged.
@MainActor
final class BrowserSignIn: NSObject, ASWebAuthenticationPresentationContextProviding {
    private let verifier = BrowserSignIn.random(48)
    private let state = BrowserSignIn.random(24)
    private var listener: NWListener?
    private var web: ASWebAuthenticationSession?

    func run() async throws -> SessionUser {
        defer { listener?.cancel() }
        let port = try await listen()
        let query = try await browse(port: port)
        let params = Dictionary(uniqueKeysWithValues: (URLComponents(string: "?\(query)")?.queryItems ?? []).map { ($0.name, $0.value ?? "") })
        guard params["state"] == state, let code = params["code"], !code.isEmpty else {
            throw APIError(message: t("Signing in failed. Try again.", "Inloggen is mislukt. Probeer het opnieuw."), status: 0)
        }
        return try await exchange(code: code)
    }

    private var answered: ((Result<String, Error>) -> Void)?

    /// Opens a loopback port and answers with the port it got.
    private func listen() async throws -> UInt16 {
        let parameters = NWParameters.tcp
        parameters.requiredInterfaceType = .loopback
        parameters.allowLocalEndpointReuse = true
        let listener = try NWListener(using: parameters)
        self.listener = listener
        listener.newConnectionHandler = { [weak self] connection in
            connection.start(queue: .main)
            connection.receive(minimumIncompleteLength: 1, maximumLength: 8192) { data, _, _, _ in
                let request = String(data: data ?? Data(), encoding: .utf8) ?? ""
                // "GET /callback?code=…&state=… HTTP/1.1"
                let target = request.split(separator: " ").dropFirst().first.map(String.init) ?? ""
                let query = target.hasPrefix("/callback?") ? String(target.dropFirst("/callback?".count)) : nil
                let done = "\(API.authURL.absoluteString)/desktop/done"
                let response = query == nil
                    ? "HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
                    : "HTTP/1.1 302 Found\r\nLocation: \(done)\r\nCache-Control: no-store\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
                connection.send(content: Data(response.utf8), completion: .contentProcessed { _ in connection.cancel() })
                if let query {
                    Task { @MainActor in self?.finish(.success(query)) }
                }
            }
        }
        return try await withCheckedThrowingContinuation { continuation in
            var resumed = false
            listener.stateUpdateHandler = { state in
                guard !resumed else { return }
                switch state {
                case .ready:
                    resumed = true
                    if let port = listener.port?.rawValue { continuation.resume(returning: port) }
                    else { continuation.resume(throwing: APIError(message: "No port", status: 0)) }
                case .failed(let error):
                    resumed = true
                    continuation.resume(throwing: error)
                default:
                    break
                }
            }
            listener.start(queue: .main)
        }
    }

    /// Shows the account site and waits for the code to arrive on the port.
    private func browse(port: UInt16) async throws -> String {
        var components = URLComponents(url: API.authURL.appendingPathComponent("desktop"), resolvingAgainstBaseURL: false)!
        components.queryItems = [
            URLQueryItem(name: "port", value: String(port)),
            URLQueryItem(name: "state", value: state),
            URLQueryItem(name: "challenge", value: BrowserSignIn.challenge(for: verifier)),
        ]
        return try await withCheckedThrowingContinuation { continuation in
            answered = { result in continuation.resume(with: result) }
            // The code comes in on the port, never through this scheme; closing
            // the sheet by hand is the only thing reported here.
            let web = ASWebAuthenticationSession(url: components.url!, callback: .customScheme("evenmail")) { [weak self] _, _ in
                Task { @MainActor in self?.finish(.failure(CancellationError())) }
            }
            web.presentationContextProvider = self
            // Shares Safari's session, so someone already signed in only confirms.
            web.prefersEphemeralWebBrowserSession = false
            self.web = web
            if !web.start() { finish(.failure(APIError(message: t("Could not open the browser", "De browser openen lukte niet"), status: 0))) }
        }
    }

    private func finish(_ result: Result<String, Error>) {
        guard let answered else { return }
        self.answered = nil
        if case .success = result { web?.cancel() }
        web = nil
        answered(result)
    }

    private struct Exchange: Encodable {
        let code: String
        let verifier: String
    }

    private struct Exchanged: Decodable {
        let user: SessionUser
    }

    private func exchange(code: String) async throws -> SessionUser {
        let request = API.request("/api/auth/desktop/token", method: "POST", body: Exchange(code: code, verifier: verifier), token: nil)
        let (data, response) = try await API.send(request)
        guard let token = response.value(forHTTPHeaderField: "set-auth-token"), !token.isEmpty else {
            throw APIError(message: t("Signing in failed. Try again.", "Inloggen is mislukt. Probeer het opnieuw."), status: 0)
        }
        Keychain.store(token)
        return try API.decoder.decode(Exchanged.self, from: data).user
    }

    nonisolated func presentationAnchor(for session: ASWebAuthenticationSession) -> ASPresentationAnchor {
        MainActor.assumeIsolated {
            let scenes = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
            return scenes.flatMap(\.windows).first(where: \.isKeyWindow) ?? ASPresentationAnchor()
        }
    }

    /// PKCE values: unreserved characters only.
    private static func random(_ bytes: Int) -> String {
        var data = Data(count: bytes)
        _ = data.withUnsafeMutableBytes { SecRandomCopyBytes(kSecRandomDefault, bytes, $0.baseAddress!) }
        return base64Url(data)
    }

    private static func challenge(for verifier: String) -> String {
        base64Url(Data(SHA256.hash(data: Data(verifier.utf8))))
    }

    private static func base64Url(_ data: Data) -> String {
        data.base64EncodedString()
            .replacingOccurrences(of: "+", with: "-")
            .replacingOccurrences(of: "/", with: "_")
            .replacingOccurrences(of: "=", with: "")
    }
}
