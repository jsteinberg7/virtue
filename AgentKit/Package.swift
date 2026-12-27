// swift-tools-version: 6.3
import PackageDescription

let package = Package(
    name: "VirtueAgentKit",
    platforms: [.macOS(.v26)],
    products: [
        .library(name: "VirtueAgentKit", type: .static, targets: ["VirtueAgentKit"])
    ],
    dependencies: [
        .package(url: "https://github.com/mattt/AnyLanguageModel", exact: "1.5.0"),
        .package(url: "https://github.com/apple/swift-http-types", exact: "1.8.0")
    ],
    targets: [
        .target(
            name: "VirtueAgentKit",
            dependencies: [
                .product(name: "AnyLanguageModel", package: "AnyLanguageModel"),
                .product(name: "HTTPTypes", package: "swift-http-types"),
                .product(name: "HTTPTypesFoundation", package: "swift-http-types")
            ]
        ),
        .testTarget(name: "VirtueAgentKitTests", dependencies: ["VirtueAgentKit"])
    ]
)
