// swift-tools-version: 6.0

import PackageDescription

let package = Package(
    name: "UnharnessKit",
    platforms: [
        .iOS("26.0"),
        .macOS("26.0"),
    ],
    products: [
        .library(
            name: "UnharnessKit",
            targets: ["UnharnessKit"]
        ),
    ],
    targets: [
        .target(
            name: "UnharnessKit",
            swiftSettings: [
                .enableUpcomingFeature("ExistentialAny"),
            ]
        ),
        .testTarget(
            name: "UnharnessKitTests",
            dependencies: ["UnharnessKit"]
        ),
    ],
    swiftLanguageModes: [.v6]
)
