import CommuteKit
import SwiftUI

struct HomeView: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        NavigationStack {
            List {
                if let e = model.error { Section { Label(e, systemImage: "exclamationmark.triangle").foregroundStyle(.orange) } }
                AlarmSection()
                if let c = model.commute { CommuteSections(c: c) }
            }
            .refreshable { await model.refresh() }
            .navigationTitle(model.me.map { "\($0.name)님의 출근" } ?? "출근")
        }
    }
}

private struct AlarmSection: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        Section("다음 알람") {
            if model.me?.barkKey != nil {
                Text("지금은 Bark 앱으로 알림이 와요.")
                Button("이 앱 알람으로 바꾸기") { Task { await model.useAppAlarms() } }
                Text("앱 알람은 서버나 인터넷이 끊겨도 무음 모드를 뚫고 울려요. 실시간 버스를 보고 출발 시각을 당겨 주는 알림은 아직 Bark에서만 돼요.")
                    .font(.footnote).foregroundStyle(.secondary)
            } else if model.alarmAuth != .authorized {
                Button("알람 켜기") { Task { await model.useAppAlarms() } }
            } else if let a = model.nextAlarm {
                VStack(alignment: .leading, spacing: 4) {
                    Text(a.fireAt, format: .dateTime.month().day().weekday().hour().minute()).font(.title2.bold().monospacedDigit())
                    Text(a.title).font(.headline)
                    Text(a.subtitle).foregroundStyle(.secondary)
                }
            } else {
                Text("2주 안에 근무가 없어요. 설정 탭에서 근무표를 올려 주세요.").foregroundStyle(.secondary)
            }
        }
    }
}

private struct CommuteSections: View {
    let c: Commute

    var body: some View {
        if let s = c.shift {
            Section("출근길 · \(s.code) \(s.start.date.formatted(date: .omitted, time: .shortened))") {
                switch c.go {
                case .error(let e): Text(e).foregroundStyle(.secondary)
                case .buses(let planned, let buses):
                    if buses.isEmpty { Text("오는 버스가 없어요").foregroundStyle(.secondary) }
                    ForEach(buses.prefix(5), id: \.self) { b in
                        BusRow(b: b, note: planned ? leaveNote(b) : nil)
                    }
                case nil: Text("경로가 없어요. 설정 탭에서 추가해 주세요.").foregroundStyle(.secondary)
                }
            }
            if case .buses(let buses)? = c.back, !buses.isEmpty {
                Section("퇴근길") { ForEach(buses.prefix(3), id: \.self) { BusRow(b: $0, note: nil) } }
            }
            if !c.crew.isEmpty {
                Section("같이 근무") {
                    ForEach(c.crew, id: \.self) { g in
                        LabeledContent {
                            Text(g.names.joined(separator: ", ")).multilineTextAlignment(.trailing)
                        } label: {
                            Text("\(g.code) \(g.start ?? "")~\(g.end ?? "")").fontWeight(g.same ? .bold : .regular)
                        }
                    }
                }
            }
        }
    }

    private func leaveNote(_ b: Commute.Bus) -> String? {
        guard b.catchable == true, let l = b.leaveAt?.date else { return "놓쳐요" }
        let t = l.formatted(date: .omitted, time: .shortened)
        return b.onTime == false ? "\(t) 출발 · 지각" : "\(t) 출발"
    }
}

private struct BusRow: View {
    let b: Commute.Bus
    let note: String?
    var body: some View {
        HStack {
            Text(b.route).font(.headline.monospacedDigit()).frame(minWidth: 44, alignment: .leading)
            VStack(alignment: .leading) {
                Text("\(b.mins)분 뒤").monospacedDigit()
                Text(b.stopName).font(.caption).foregroundStyle(.secondary)
            }
            Spacer()
            if let note { Text(note).font(.subheadline).foregroundStyle(b.best == true ? .orange : .secondary) }
        }
        .fontWeight(b.best == true ? .semibold : nil)
    }
}
