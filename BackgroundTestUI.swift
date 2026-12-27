import AppKit

final class BackgroundTestWindow: NSWindow {
    override func beginSheet(_ sheetWindow: NSWindow, completionHandler handler: ((NSApplication.ModalResponse) -> Void)? = nil) {
        BackgroundTestUI.prepare(sheetWindow)
        super.beginSheet(sheetWindow, completionHandler: handler)
    }
}

/// Presentation for test processes only. The normal application owns its own window policy.
@MainActor enum BackgroundTestUI {
    static func configure(_ app: NSApplication) {
        app.setActivationPolicy(.prohibited)
        // A sheet or modal alert must not silently reintroduce focus stealing.
        _ = NotificationCenter.default.addObserver(forName: NSApplication.didBecomeActiveNotification,
                                                   object: app, queue: .main) { _ in
            FileHandle.standardError.write(Data("FAIL a background test activated its application.\n".utf8))
            exit(1)
        }
    }

    static func prepare(_ window: NSWindow) {
        window.alphaValue = 0
        window.ignoresMouseEvents = true
        window.animationBehavior = .none
        window.isRestorable = false
        window.isExcludedFromWindowsMenu = true
        window.collectionBehavior = [.stationary, .ignoresCycle, .fullScreenNone]
        // Displays can be arranged on either side of the primary display.
        let left = NSScreen.screens.map { $0.frame.minX }.min() ?? 0
        window.setFrameOrigin(NSPoint(x: left - window.frame.width - 100, y: 0))
    }

    static func show(_ window: NSWindow) {
        prepare(window)
        // AppKit still lays out the invisible window for real mouse, sheet, and rendering tests.
        window.orderBack(nil)
    }
}
