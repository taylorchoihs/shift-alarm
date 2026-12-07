import AlarmKit
import CommuteKit
import SwiftUI

struct AlarmMeta: AlarmMetadata {}

/// Hands CommuteKit's alarm list to AlarmKit, changing only what moved. What we scheduled is kept on disk
/// because AlarmKit only tells us ids and times, not our titles.
struct AlarmSync {
    var store: URL

    func apply(_ plan: Plan, now: Date = .now) async throws {
        let m = AlarmManager.shared
        let live = Set(try m.alarms.map(\.id))
        let saved = load().filter { live.contains($0.id) }
        // ours but untracked (store lost): cancel, so nothing rings twice; they come back through `add`
        for id in live.subtracting(saved.map(\.id)) { try? m.cancel(id: id) }
        let (add, cancel) = Alarms.diff(desired: Alarms.desired(from: plan, now: now), scheduled: saved)
        var kept = saved
        for a in cancel { try? m.cancel(id: a.id); kept.removeAll { $0 == a } }
        for a in add {
            let alert = AlarmPresentation.Alert(title: LocalizedStringResource(stringLiteral: "\(a.title) · \(a.subtitle)"))
            let attrs = AlarmAttributes<AlarmMeta>(presentation: AlarmPresentation(alert: alert), tintColor: .orange)
            _ = try await m.schedule(id: a.id, configuration: .alarm(schedule: .fixed(a.fireAt), attributes: attrs))
            kept.append(a)
            save(kept) // after each one: a failure halfway still leaves an accurate record
        }
        save(kept)
    }

    func clear() throws {
        for a in try AlarmManager.shared.alarms { try? AlarmManager.shared.cancel(id: a.id) }
        save([])
    }

    private func load() -> [AlarmRequest] { (try? Data(contentsOf: store)).flatMap { try? JSONDecoder().decode([AlarmRequest].self, from: $0) } ?? [] }
    private func save(_ a: [AlarmRequest]) { try? JSONEncoder().encode(a).write(to: store, options: .atomic) }
}
