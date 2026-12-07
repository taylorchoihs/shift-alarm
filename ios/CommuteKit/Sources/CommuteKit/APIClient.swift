import Foundation

public struct APIError: Error, Equatable, Sendable {
    public var status: Int
    public var message: String // the server's Korean message, safe to show
}

/// The server's JSON API. The token is the account's login token (keep it in the Keychain).
public struct APIClient: Sendable {
    public static let production = URL(string: "https://commute-alarm.example.workers.dev")!
    public var base: URL
    public var token: String?
    var session: URLSession

    public init(base: URL = production, token: String?, session: URLSession = .shared) {
        self.base = base; self.token = token; self.session = session
    }

    public func me() async throws -> Me { try await send("GET", "api/me") }
    public func plan() async throws -> Plan { try await send("GET", "api/plan") }
    public func commute() async throws -> Commute { try await send("GET", "api/commute") }
    public func deleteAccount() async throws { let _: Empty = try await send("DELETE", "api/me") }
    /// a new account from an invite code; returns its login token
    public func signup(invite: String, name: String) async throws -> String {
        struct Out: Decodable { var token: String }
        let out: Out = try await send("POST", "api/signup", body: ["invite": invite, "name": name])
        return out.token
    }

    struct Empty: Decodable {}
    struct ErrorOut: Decodable { var error: String }
    func send<T: Decodable>(_ method: String, _ path: String, body: (any Encodable)? = nil) async throws -> T {
        var req = URLRequest(url: base.appending(path: path))
        req.httpMethod = method
        if let token { req.setValue("Bearer \(token)", forHTTPHeaderField: "authorization") }
        if let body {
            req.httpBody = try JSONEncoder().encode(body)
            req.setValue("application/json", forHTTPHeaderField: "content-type")
        }
        let (data, response) = try await session.data(for: req)
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        guard (200..<300).contains(status) else {
            throw APIError(status: status, message: (try? JSONDecoder().decode(ErrorOut.self, from: data))?.error ?? "서버 오류 \(status)")
        }
        if status == 204 || T.self == Empty.self { return Empty() as! T }
        return try JSONDecoder().decode(T.self, from: data)
    }
}
