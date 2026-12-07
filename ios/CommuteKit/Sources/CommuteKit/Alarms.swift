// Which alarms the phone should have scheduled, from the last plan it fetched. Pure: the app hands the result to AlarmKit.
// The plan is cached on disk, so alarms are re-derived (and keep ringing) even when the server or network is down.
import CryptoKit
import Foundation

public struct AlarmRequest: Hashable, Codable, Sendable { // Codable: the app keeps what it scheduled on disk
    public enum Kind: String, Codable, Sendable { case wake, leave }
    public var key: String // "leave-2026-12-01": stable across refreshes
    public var kind: Kind
    public var fireAt: Date
    public var title: String
    public var subtitle: String

    /// AlarmKit wants a UUID; derive it from the key so the same alarm keeps the same id
    public var id: UUID {
        var b = Array(SHA256.hash(data: Data(key.utf8)).prefix(16))
        b[6] = (b[6] & 0x0F) | 0x50; b[8] = (b[8] & 0x3F) | 0x80 // name-based UUID bits
        return UUID(uuid: (b[0], b[1], b[2], b[3], b[4], b[5], b[6], b[7], b[8], b[9], b[10], b[11], b[12], b[13], b[14], b[15]))
    }
}

public enum Alarms {
    /// future alarms for every working day in the plan
    public static func desired(from plan: Plan, now: Date) -> [AlarmRequest] {
        plan.days.flatMap { d -> [AlarmRequest] in
            guard let start = d.start?.date else { return [] }
            let shift = "\(d.code) \(clock(start)) 출근"
            var out: [AlarmRequest] = []
            if let w = d.wakeAt?.date { out.append(.init(key: "wake-\(d.date)", kind: .wake, fireAt: w, title: "⏰ \(shift)", subtitle: "일어날 시간이에요")) }
            if let l = d.leaveAt?.date {
                let from = d.leaveFrom.map { "\($0.name)까지 \($0.walk)분 · " } ?? ""
                out.append(.init(key: "leave-\(d.date)", kind: .leave, fireAt: l, title: "🏃 지금 나가세요", subtitle: "\(from)\(shift)"))
            }
            return out
        }
        .filter { $0.fireAt > now }
        .sorted { $0.fireAt < $1.fireAt }
    }

    /// what to change: a moved alarm is cancelled and scheduled again
    public static func diff(desired: [AlarmRequest], scheduled: [AlarmRequest]) -> (add: [AlarmRequest], cancel: [AlarmRequest]) {
        let want = Set(desired), have = Set(scheduled)
        return (desired.filter { !have.contains($0) }, scheduled.filter { !want.contains($0) })
    }

    static func clock(_ d: Date) -> String {
        var cal = Calendar(identifier: .gregorian)
        cal.timeZone = TimeZone(identifier: "Asia/Seoul")!
        let c = cal.dateComponents([.hour, .minute], from: d)
        return String(format: "%02d:%02d", c.hour!, c.minute!)
    }
}

/// the last plan, on disk
public struct PlanCache: Sendable {
    public var url: URL
    public init(url: URL) { self.url = url }
    public func load() -> Plan? { (try? Data(contentsOf: url)).flatMap { try? JSONDecoder().decode(Plan.self, from: $0) } }
    public func save(_ plan: Plan) throws { try JSONEncoder().encode(plan).write(to: url, options: .atomic) }
}
