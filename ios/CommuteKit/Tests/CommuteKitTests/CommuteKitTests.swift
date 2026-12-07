import Foundation
import Testing
@testable import CommuteKit

// Fixtures are real server responses (`npm run fixtures`): if the server changes a shape, these fail.
func fixture<T: Decodable>(_ name: String) throws -> T {
    let url = try #require(Bundle.module.url(forResource: name, withExtension: "json", subdirectory: "Fixtures"))
    return try JSONDecoder().decode(T.self, from: Data(contentsOf: url))
}
let kst = { () -> Calendar in var c = Calendar(identifier: .gregorian); c.timeZone = TimeZone(identifier: "Asia/Seoul")!; return c }()
func at(_ y: Int, _ mo: Int, _ d: Int, _ h: Int, _ mi: Int) -> Date { kst.date(from: DateComponents(year: y, month: mo, day: d, hour: h, minute: mi))! }

@Test func decodesServerResponses() throws {
    let me: Me = try fixture("me")
    #expect(me.name == "주원")
    #expect(me.go.first?.dest == "405000153")
    #expect(me.team["2026-12-01"]?["유하늘"] == "H18")
    #expect(me.shifts.contains(ShiftCode(code: "휴", start: nil, end: nil)))

    let commute: Commute = try fixture("commute")
    #expect(commute.shift?.code == "H18")
    #expect(commute.go?.best?.route == "316")
    #expect(commute.crew.first { $0.same }?.names == ["유하늘"])
    if case .buses(let back)? = commute.back { #expect(!back.isEmpty) } else { Issue.record("back buses missing") }
}

@Test func alarmsComeFromThePlan() throws {
    let plan: Plan = try fixture("plan")
    let alarms = Alarms.desired(from: plan, now: plan.generated.date)
    #expect(alarms.map(\.key) == ["leave-2026-12-01", "leave-2026-12-03"]) // wake-up alarm is off; Dec 2 is a day off
    #expect(alarms[0].fireAt == at(2026, 12, 1, 7, 4)) // 08:00 − (10 margin + 3 walk + 42 measured ride + 1)
    #expect(alarms[0].subtitle == "제주시청까지 3분 · H18 08:00 출근")
    #expect(Alarms.desired(from: plan, now: at(2026, 12, 1, 7, 5)).map(\.key) == ["leave-2026-12-03"]) // past alarms drop out
}

@Test func onlyChangesAreRescheduled() throws {
    let plan: Plan = try fixture("plan")
    let now = plan.generated.date
    let current = Alarms.desired(from: plan, now: now)
    #expect(Alarms.diff(desired: current, scheduled: current).add.isEmpty)

    var moved = plan
    moved.days[0].leaveAt = moved.days[0].leaveAt.map { $0 + 5 * 60_000 } // the server learned buses run late
    let d = Alarms.diff(desired: Alarms.desired(from: moved, now: now), scheduled: current)
    #expect(d.add.map(\.key) == ["leave-2026-12-01"])
    #expect(d.cancel.map(\.key) == ["leave-2026-12-01"])
    #expect(d.add[0].id == d.cancel[0].id) // same alarm identity, new time
}

@Test func cacheSurvivesARestart() throws {
    let plan: Plan = try fixture("plan")
    let cache = PlanCache(url: FileManager.default.temporaryDirectory.appending(path: "plan-\(UUID()).json"))
    #expect(cache.load() == nil)
    try cache.save(plan)
    #expect(cache.load() == plan)
}

@Test func settingsBodyKeepsNullsAndLinkGivesToken() throws {
    var me: Me = try fixture("me")
    me.barkKey = nil; me.home = nil
    let sent = try JSONSerialization.jsonObject(with: JSONEncoder().encode(APIClient.SettingsBody(me: me))) as! [String: Any]
    #expect(Set(sent.keys) == ["shifts", "wake", "alarmBefore", "recheck", "margin", "home", "work", "go", "back", "barkKey"])
    #expect(sent["barkKey"] is NSNull && sent["home"] is NSNull)
    let off = (sent["shifts"] as! [[String: Any]]).first { $0["code"] as? String == "휴" }!
    #expect(off["start"] is NSNull && off["end"] is NSNull)

    #expect(APIClient.token(fromLink: " https://x.dev/?t=abcdefghijklmnop_-12 \n") == "abcdefghijklmnop_-12")
    #expect(APIClient.token(fromLink: "https://x.dev/?t=short") == nil)
    #expect(APIClient.token(fromLink: "abcdefghijklmnop") == nil)

    let a = AlarmRequest(key: "wake-2026-12-01", kind: .wake, fireAt: at(2026, 12, 1, 6, 0), title: "t", subtitle: "s")
    #expect(try JSONDecoder().decode([AlarmRequest].self, from: JSONEncoder().encode([a])) == [a])
}
