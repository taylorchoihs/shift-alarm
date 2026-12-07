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

    /// the login token inside a pasted settings link (https://…/?t=<token>)
    public static func token(fromLink link: String) -> String? {
        let t = URLComponents(string: link.trimmingCharacters(in: .whitespacesAndNewlines))?.queryItems?.first { $0.name == "t" }?.value
        return t.flatMap { $0.range(of: "^[A-Za-z0-9_-]{16,}$", options: .regularExpression) != nil ? $0 : nil }
    }
    /// set or clear the Bark key; the server only takes the whole settings object, so the rest of `me` is sent back as is
    public func setBarkKey(_ key: String?, on me: Me) async throws -> Me {
        var m = me; m.barkKey = key
        return try await send("PUT", "api/me/settings", body: SettingsBody(me: m))
    }
    /// PUT /api/me/settings: every field present, nulls included
    struct SettingsBody: Encodable {
        var me: Me
        enum Key: String, CodingKey { case shifts, wake, alarmBefore, recheck, margin, home, work, go, back, barkKey }
        func encode(to encoder: any Encoder) throws {
            var c = encoder.container(keyedBy: Key.self)
            try c.encode(me.shifts, forKey: .shifts); try c.encode(me.wake, forKey: .wake)
            try c.encode(me.alarmBefore, forKey: .alarmBefore); try c.encode(me.recheck, forKey: .recheck); try c.encode(me.margin, forKey: .margin)
            try c.encode(me.home, forKey: .home); try c.encode(me.work, forKey: .work)
            try c.encode(me.go, forKey: .go); try c.encode(me.back, forKey: .back); try c.encode(me.barkKey, forKey: .barkKey)
        }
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
