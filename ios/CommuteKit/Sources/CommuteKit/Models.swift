// API shapes, mirroring api.json (server/src/api.ts). Times are epoch milliseconds as the server sends them;
// the `…Date` helpers turn them into Dates. Tests decode real server responses (Tests/…/Fixtures, `npm run fixtures`).
import Foundation

public typealias Millis = Int64
extension Millis {
    public var date: Date { Date(timeIntervalSince1970: TimeInterval(self) / 1000) }
}

public struct LatLng: Codable, Hashable, Sendable { public var lat: Double; public var lng: Double }

public struct ShiftCode: Codable, Hashable, Sendable {
    public var code: String
    public var start: String? // "HH:MM", nil on days off
    public var end: String?
    public init(code: String, start: String?, end: String?) { self.code = code; self.start = start; self.end = end }
    // the server wants start/end present even when null; Swift would drop nil
    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(code, forKey: .code); try c.encode(start, forKey: .start); try c.encode(end, forKey: .end)
    }
}

public struct GoOption: Codable, Hashable, Sendable {
    public var stop: String
    public var routes: [String] // empty = any route
    public var walk: Int
    public var ride: Int
    public var walkAfter: Int
    public var dest: String?
    public var name: String
}

public struct BackOption: Codable, Hashable, Sendable {
    public var stop: String
    public var routes: [String]
    public var walk: Int
    public var name: String
}

/// GET /api/me
public struct Me: Codable, Sendable {
    public var name: String
    public var shifts: [ShiftCode]
    public var days: [String: String] // date → code
    public var team: [String: [String: String]] // date → coworker → code
    public var wake: Bool
    public var alarmBefore: Int
    public var recheck: Int
    public var margin: Int
    public var home: LatLng?
    public var work: LatLng?
    public var go: [GoOption]
    public var back: [BackOption]
    public var barkKey: String?
    public var calendarUrl: String
    public var busUrl: String
}

/// GET /api/plan: the next 14 days, scheduled on the phone so alarms ring without the server
public struct Plan: Codable, Hashable, Sendable {
    public var generated: Millis
    public var days: [Day]

    public struct Day: Codable, Hashable, Sendable {
        public var date: String
        public var code: String
        public var start: Millis?
        public var end: Millis?
        public var wakeAt: Millis?
        public var leaveAt: Millis?
        public var leaveFrom: LeaveFrom?
        public var crew: [String] // coworkers on the same code
        public var isWorkday: Bool { start != nil }
    }
    public struct LeaveFrom: Codable, Hashable, Sendable { public var stop: String; public var name: String; public var walk: Int }
}

/// GET /api/commute: the next shift with live buses
public struct Commute: Codable, Sendable {
    public var now: Millis
    public var shift: Shift?
    public var go: Go?
    public var back: Back?
    public var crew: [CrewGroup]

    public struct Shift: Codable, Sendable { public var date: String; public var code: String; public var start: Millis; public var end: Millis }

    public struct Bus: Codable, Sendable, Hashable {
        public var route: String
        public var mins: Int
        public var remain: Int?
        public var stop: String
        public var stopName: String
        // go only
        public var busAt: Millis?
        public var leaveAt: Millis?
        public var onTime: Bool?
        public var catchable: Bool?
        public var best: Bool?
    }

    /// the server sends either {error} or the buses
    public enum Go: Codable, Sendable {
        case error(String)
        case buses(planned: Bool, [Bus])
        public init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: Keys.self)
            if let e = try c.decodeIfPresent(String.self, forKey: .error) { self = .error(e); return }
            self = .buses(planned: try c.decode(Bool.self, forKey: .planned), try c.decode([Bus].self, forKey: .buses))
        }
        public func encode(to encoder: Encoder) throws {
            var c = encoder.container(keyedBy: Keys.self)
            switch self {
            case .error(let e): try c.encode(e, forKey: .error)
            case .buses(let planned, let buses): try c.encode(planned, forKey: .planned); try c.encode(buses, forKey: .buses)
            }
        }
        enum Keys: String, CodingKey { case error, planned, buses }
        public var best: Bus? { if case .buses(_, let b) = self { b.first { $0.best == true } } else { nil } }
    }
    public enum Back: Codable, Sendable {
        case error(String)
        case buses([Bus])
        public init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: Keys.self)
            if let e = try c.decodeIfPresent(String.self, forKey: .error) { self = .error(e); return }
            self = .buses(try c.decode([Bus].self, forKey: .buses))
        }
        public func encode(to encoder: Encoder) throws {
            var c = encoder.container(keyedBy: Keys.self)
            switch self {
            case .error(let e): try c.encode(e, forKey: .error)
            case .buses(let b): try c.encode(b, forKey: .buses)
            }
        }
        enum Keys: String, CodingKey { case error, buses }
    }
}

public struct CrewGroup: Codable, Hashable, Sendable {
    public var code: String
    public var start: String?
    public var end: String?
    public var names: [String]
    public var same: Bool // same code as me
}
