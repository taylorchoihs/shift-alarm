import CommuteKit
import SwiftUI

struct SettingsView: View {
    @Environment(AppModel.self) private var model
    @State private var confirmDelete = false

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    // shortcut: schedule, roster photos and routes are edited on the web page; native screens come later
                    if let t = model.token, let url = URL(string: "\(AppModel.base.absoluteString)/?t=\(t)") {
                        Link("근무표 · 출퇴근 경로 설정 열기", destination: url)
                    }
                } footer: { Text("사파리에서 열려요. 저장한 뒤 이 앱으로 돌아오면 알람이 새로 맞춰져요.") }
                if let me = model.me {
                    Section("링크") {
                        if let u = URL(string: me.calendarUrl) { Link("아이폰 캘린더에 근무 구독", destination: u) }
                        if let u = URL(string: me.busUrl) { Link("실시간 버스 페이지", destination: u) }
                    }
                }
                Section {
                    Button("로그아웃") { Task { await model.signOut() } }
                    Button("계정 삭제", role: .destructive) { confirmDelete = true }
                } footer: { Text("로그아웃하면 이 폰의 알람도 모두 꺼져요.") }
            }
            .navigationTitle("설정")
            .confirmationDialog("계정과 저장된 일정이 모두 지워져요", isPresented: $confirmDelete, titleVisibility: .visible) {
                Button("계정 삭제", role: .destructive) { Task { await model.deleteAccount() } }
            }
        }
    }
}
