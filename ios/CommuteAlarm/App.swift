import BackgroundTasks
import CommuteKit
import SwiftUI

@main
struct CommuteAlarmApp: App {
    @State private var model = AppModel()
    @Environment(\.scenePhase) private var phase

    var body: some Scene {
        WindowGroup {
            RootView().environment(model)
                .onChange(of: phase, initial: true) { _, p in
                    if p == .active { Task { await model.refresh() } }
                    if p == .background { model.scheduleBackgroundRefresh() }
                }
        }
        // re-fetch the plan while the app is closed, so the 14 days of alarms keep rolling forward
        .backgroundTask(.appRefresh(AppModel.refreshTask)) {
            await model.refresh()
            await model.scheduleBackgroundRefresh()
        }
    }
}

struct RootView: View {
    @Environment(AppModel.self) private var model
    var body: some View {
        if model.token == nil {
            LoginView()
        } else {
            TabView {
                Tab("오늘", systemImage: "bus") { HomeView() }
                Tab("일정", systemImage: "calendar") { ScheduleView() }
                Tab("설정", systemImage: "gearshape") { SettingsView() }
            }
        }
    }
}
