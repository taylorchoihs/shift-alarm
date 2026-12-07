// swift-tools-version:6.0
// The iPhone app's non-UI core: API models and client, offline plan cache, which alarms to schedule.
// Builds and tests on macOS without Xcode (`npm run test:ios`); the app target (SwiftUI + AlarmKit) links it.
import PackageDescription

let package = Package(
    name: "CommuteKit",
    platforms: [.iOS(.v18), .macOS(.v15)], // the package uses no iOS 26 API; the app target (AlarmKit) requires iOS 26 itself
    products: [.library(name: "CommuteKit", targets: ["CommuteKit"])],
    targets: [
        .target(name: "CommuteKit"),
        .testTarget(name: "CommuteKitTests", dependencies: ["CommuteKit"], resources: [.copy("Fixtures")]),
    ]
)
