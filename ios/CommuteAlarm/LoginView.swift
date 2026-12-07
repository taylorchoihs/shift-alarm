import SwiftUI

struct LoginView: View {
    @Environment(AppModel.self) private var model
    @State private var link = ""
    @State private var invite = ""
    @State private var name = ""
    @State private var busy = false

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    TextField("https://…?t=…", text: $link).textInputAutocapitalization(.never).autocorrectionDisabled()
                    Button("설정 링크로 들어가기") { run { await model.login(link: link) } }.disabled(link.isEmpty)
                } header: { Text("이미 쓰고 있어요") } footer: { Text("웹 설정 페이지 주소를 그대로 붙여넣어 주세요.") }
                Section("처음이에요") {
                    TextField("초대 코드", text: $invite).textInputAutocapitalization(.never).autocorrectionDisabled()
                    TextField("이름", text: $name)
                    Button("가입하기") { run { await model.signup(invite: invite, name: name) } }.disabled(invite.isEmpty || name.isEmpty)
                }
                if let e = model.error { Section { Text(e).foregroundStyle(.red) } }
            }
            .disabled(busy)
            .navigationTitle("근무 알람")
        }
    }

    private func run(_ f: @escaping () async -> Void) { busy = true; Task { await f(); busy = false } }
}
