import AlarmKit
import BackgroundTasks
import CommuteKit
import Foundation

/// The app's state. The plan is cached on disk, and alarms are scheduled from it, so they ring without the network.
@Observable @MainActor
final class AppModel {
    nonisolated static let refreshTask = "plan-refresh" // also in CommuteAlarm-Info.plist
    private static let dir = URL.applicationSupportDirectory
    /// launch argument `-server https://…staging…` points a dev build at staging
    static let base = UserDefaults.standard.string(forKey: "server").flatMap(URL.init(string:)) ?? APIClient.production

    var token: String? = Keychain.token
    var me: Me?
    var plan: Plan?
    var commute: Commute?
    var error: String?
    var alarmAuth = AlarmManager.shared.authorizationState
    private let cache = PlanCache(url: dir.appending(path: "plan.json"))
    private let alarms = AlarmSync(store: dir.appending(path: "scheduled.json"))
    private var api: APIClient { APIClient(base: Self.base, token: token) }

    init() {
        try? FileManager.default.createDirectory(at: Self.dir, withIntermediateDirectories: true)
        plan = cache.load()
        #if DEBUG
        if let t = UserDefaults.standard.string(forKey: "token") { token = t } // `-token …` for simulator checks
        #endif
    }

    /// Bark set on the account = the server rings this person; one channel per person, so the app stays quiet
    var appRings: Bool { me.map { $0.barkKey == nil } ?? false }
    var nextAlarm: AlarmRequest? { plan.flatMap { Alarms.desired(from: $0, now: .now).first } }

    func login(link: String) async {
        guard let t = APIClient.token(fromLink: link) else { error = "설정 링크 전체를 붙여넣어 주세요 (https://…?t=…)"; return }
        await enter(t) { try await APIClient(base: Self.base, token: t).me() }
    }

    func signup(invite: String, name: String) async {
        do {
            let t = try await APIClient(base: Self.base, token: nil).signup(invite: invite.trimmingCharacters(in: .whitespaces), name: name)
            await enter(t) { try await APIClient(base: Self.base, token: t).me() }
        } catch { self.error = Self.message(error) }
    }

    private func enter(_ t: String, check: () async throws -> Me) async {
        do {
            me = try await check()
            token = t; Keychain.token = t; error = nil
            await refresh()
        } catch { self.error = Self.message(error) }
    }

    func refresh() async {
        guard token != nil else { return }
        do {
            async let m = api.me(), p = api.plan()
            let (newMe, newPlan) = try await (m, p)
            me = newMe; plan = newPlan
            try? cache.save(newPlan)
            error = nil
        } catch let e as APIError where e.status == 401 {
            await signOut(); error = "로그인이 풀렸어요. 설정 링크로 다시 들어와 주세요"; return
        } catch {
            self.error = Self.message(error) // offline: the cached plan and the alarms already scheduled stay
        }
        await syncAlarms()
        commute = try? await api.commute()
    }

    func syncAlarms() async {
        alarmAuth = AlarmManager.shared.authorizationState
        guard let me else { return } // unknown channel (offline at launch): leave what's scheduled alone
        do {
            if me.barkKey != nil { try alarms.clear() }
            else if let plan, alarmAuth == .authorized { try await alarms.apply(plan) }
        } catch { self.error = "알람 예약 실패: \(error.localizedDescription)" }
    }

    /// ask for alarm permission and, if the account still uses Bark, move it to this app
    func useAppAlarms() async {
        do {
            alarmAuth = try await AlarmManager.shared.requestAuthorization()
            guard alarmAuth == .authorized else { error = "설정 > 근무 알람에서 알람을 허용해 주세요"; return }
            if let m = me, m.barkKey != nil { me = try await api.setBarkKey(nil, on: m) }
            await syncAlarms()
        } catch { self.error = Self.message(error) }
    }

    func deleteAccount() async {
        do { try await api.deleteAccount(); await signOut() } catch { self.error = Self.message(error) }
    }

    func signOut() async {
        try? alarms.clear()
        try? FileManager.default.removeItem(at: cache.url)
        Keychain.token = nil
        token = nil; me = nil; plan = nil; commute = nil
    }

    nonisolated func scheduleBackgroundRefresh() {
        let r = BGAppRefreshTaskRequest(identifier: Self.refreshTask)
        r.earliestBeginDate = .now.addingTimeInterval(6 * 3600)
        try? BGTaskScheduler.shared.submit(r)
    }

    static func message(_ e: Error) -> String {
        if let e = e as? APIError { return e.message }
        if e is URLError { return "인터넷 연결을 확인해 주세요" }
        return e.localizedDescription
    }
}
