import CommuteKit
import SwiftUI

struct ScheduleView: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        NavigationStack {
            List(model.plan?.days ?? [], id: \.date) { d in
                VStack(alignment: .leading, spacing: 4) {
                    HStack {
                        Text(Self.day(d.date)).monospacedDigit()
                        Text(d.code).bold()
                        if let s = d.start?.date, let e = d.end?.date {
                            Text("\(s.formatted(date: .omitted, time: .shortened))~\(e.formatted(date: .omitted, time: .shortened))").foregroundStyle(.secondary)
                        }
                    }
                    if let l = d.leaveAt?.date { Label("\(l.formatted(date: .omitted, time: .shortened)) 출발", systemImage: "figure.walk").font(.subheadline) }
                    if !d.crew.isEmpty { Text("같은 시간: \(d.crew.joined(separator: ", "))").font(.caption).foregroundStyle(.secondary) }
                }
                .foregroundStyle(d.isWorkday ? .primary : .secondary)
            }
            .overlay { if model.plan?.days.isEmpty ?? true { ContentUnavailableView("일정이 없어요", systemImage: "calendar", description: Text("설정 탭에서 근무표를 올려 주세요.")) } }
            .refreshable { await model.refresh() }
            .navigationTitle("2주 일정")
        }
    }

    // "2026-12-01" → "12/1 (화)"
    static func day(_ ymd: String) -> String {
        let f = DateFormatter(); f.locale = Locale(identifier: "ko_KR"); f.timeZone = TimeZone(identifier: "Asia/Seoul"); f.dateFormat = "yyyy-MM-dd"
        guard let d = f.date(from: ymd) else { return ymd }
        f.dateFormat = "M/d (E)"
        return f.string(from: d)
    }
}
