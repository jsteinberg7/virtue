import AppKit

extension App: NSWindowDelegate {
    func requestFocus(_ enabled: Bool) {
        focusRequested = enabled
        guard !testing else { return }
        UserDefaults.standard.set(enabled, forKey:"launchInFocus")
        if enabled && !changingFullscreen && window.styleMask.contains(.fullScreen) && !focusOwnsFullscreen && presentationBeforeFocus == nil {
            presentationBeforeFocus = NSApp.presentationOptions
            NSApp.presentationOptions = focusPresentation(NSApp.presentationOptions)
        } else if !enabled, let previous = presentationBeforeFocus {
            NSApp.presentationOptions = previous
            presentationBeforeFocus = nil
        }
        syncFocusWindow()
    }

    // A window that was already full screen stays that way when the editor leaves Focus.
    private func syncFocusWindow() {
        guard !changingFullscreen else { return }
        let full = window.styleMask.contains(.fullScreen)
        if focusRequested && !full {
            focusOwnsFullscreen = true
        } else if !focusRequested && full && focusOwnsFullscreen {
            focusOwnsFullscreen = false
        } else { return }
        changingFullscreen = true
        window.toggleFullScreen(nil)
    }

    private func focusPresentation(_ options: NSApplication.PresentationOptions) -> NSApplication.PresentationOptions {
        options.subtracting([.autoHideMenuBar,.autoHideDock]).union([.fullScreen,.hideMenuBar,.hideDock,.autoHideToolbar])
    }
    func window(_ window: NSWindow, willUseFullScreenPresentationOptions proposedOptions: NSApplication.PresentationOptions) -> NSApplication.PresentationOptions {
        focusRequested ? focusPresentation(proposedOptions) : proposedOptions
    }
    func windowWillEnterFullScreen(_ notification: Notification) {
        guard notification.object as? NSWindow === window else { return }
        changingFullscreen = true
    }
    func windowDidEnterFullScreen(_ notification: Notification) {
        guard notification.object as? NSWindow === window else { return }
        changingFullscreen = false
        syncFocusWindow()
        touchIDUnlock.checkForeground()
    }
    func windowWillExitFullScreen(_ notification: Notification) {
        guard notification.object as? NSWindow === window else { return }
        changingFullscreen = true
        presentationBeforeFocus = nil
        // Escape or the green window button may exit macOS full screen before WebKit sees a key.
        if focusRequested {
            focusRequested = false
            if !testing { UserDefaults.standard.set(false, forKey:"launchInFocus") }
            web.evaluateJavaScript("window.exitJournalFocus?.()")
        }
    }
    func windowDidExitFullScreen(_ notification: Notification) {
        guard notification.object as? NSWindow === window else { return }
        changingFullscreen = false
        focusOwnsFullscreen = false
        syncFocusWindow()
        touchIDUnlock.checkForeground()
    }
    func windowDidFailToEnterFullScreen(_ window: NSWindow) {
        guard window === self.window else { return }
        changingFullscreen = false
        focusOwnsFullscreen = false
        touchIDUnlock.checkForeground()
    }
    func windowDidFailToExitFullScreen(_ window: NSWindow) {
        guard window === self.window else { return }
        changingFullscreen = false
        focusOwnsFullscreen = false
        touchIDUnlock.checkForeground()
    }
}
