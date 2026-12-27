import AppKit

// A private fixture window can receive local synthetic events while the user's desktop remains in the background.
private final class FixtureWindow: NSWindow {
    override var isKeyWindow: Bool { true }
}

@main
struct ShortcutCheck {
    static func main() throws {
        let app = NSApplication.shared
        BackgroundTestUI.configure(app)
        let window = FixtureWindow(contentRect:NSRect(x:0,y:0,width:200,height:100),styleMask:.borderless,backing:.buffered,defer:false)
        let suite = "Virtue.ShortcutTests." + UUID().uuidString
        let defaults = UserDefaults(suiteName:suite)!
        defer { defaults.removePersistentDomain(forName:suite) }
        let catalog = URL(fileURLWithPath:CommandLine.arguments[1])
        let shortcuts = try KeyboardShortcuts(catalogURL:catalog, defaults:defaults)
        let item = NSMenuItem(title:"Find…",action:nil,keyEquivalent:"")
        shortcuts.bind(item,to:"find")
        precondition(item.keyEquivalent == "f" && item.keyEquivalentModifierMask == [.command])
        let quote = NSMenuItem()
        shortcuts.bind(quote,to:"quote")
        precondition(quote.keyEquivalent == "9" && quote.keyEquivalentModifierMask == [.command,.shift])
        let zoom = NSMenuItem()
        shortcuts.bind(zoom,to:"zoom-in")
        precondition(zoom.keyEquivalent == "+" && zoom.keyEquivalentModifierMask == [.command])

        var results = [String](), changes = 0
        func edit(_ action:String, _ id:String) {
            shortcuts.edit(action,id:id,window:window,onResult:{ _, error in results.append(error) },onChange:{ changes += 1 })
        }
        func press(_ key:String,_ keyCode:UInt16,_ modifiers:NSEvent.ModifierFlags) {
            let event = NSEvent.keyEvent(with:.keyDown, location:.zero, modifierFlags:modifiers, timestamp:ProcessInfo.processInfo.systemUptime,
                windowNumber:window.windowNumber,context:nil,characters:key,charactersIgnoringModifiers:key,isARepeat:false,keyCode:keyCode)!
            app.sendEvent(event)
        }
        edit("record","find")
        press("j",38,[.command])
        precondition(results.last?.contains("Switch journal") == true && changes == 0, "The occupied shortcut must stay in recording mode")
        press("k",40,[.control,.option])
        precondition(results.last == "" && changes == 1 && shortcuts.overrides["find"] == "Control+Alt+K", "Recording should accept the next available chord")
        precondition(item.keyEquivalent == "k" && item.keyEquivalentModifierMask == [.control,.option])
        let reopened = try KeyboardShortcuts(catalogURL:catalog,defaults:defaults)
        precondition(reopened.overrides == shortcuts.overrides, "Saved shortcuts must survive relaunch")
        edit("clear","find")
        precondition(shortcuts.overrides["find"] == "" && item.keyEquivalent.isEmpty)
        edit("record","jump")
        press("f",3,[.command])
        edit("reset","find")
        precondition(results.last?.contains("Go to entry") == true && item.keyEquivalent.isEmpty, "Reset cannot steal a reassigned shortcut")
        edit("reset","jump")
        edit("reset","find")
        precondition(shortcuts.overrides.isEmpty && item.keyEquivalent == "f")

        edit("record","jump")
        press("=",24,[.command])
        precondition(results.last?.contains("Zoom in") == true)
        press("9",25,[.command,.shift])
        precondition(results.last?.contains("Block quote") == true)
        press("x",7,[])
        precondition(results.last?.contains("function key") == true)
        press("\u{1B}",53,[])
        precondition(results.last == "" && shortcuts.overrides.isEmpty, "Escape cancels assignment")
        edit("record","jump")
        NotificationCenter.default.post(name:NSWindow.didResignKeyNotification,object:window)
        let ended = results.count
        precondition(results.last == "" && shortcuts.overrides.isEmpty)
        press("k",40,[.control,.option])
        precondition(results.count == ended && shortcuts.overrides.isEmpty, "Blur removes the key monitor")
        precondition(shortcuts.assign(binding:"Meta+F", to:"jump")?.contains("Find") == true)
        precondition(shortcuts.assign(binding:"R", to:"jump") != nil && shortcuts.assign(binding:"Meta+J", to:"unknown") != nil)
        precondition(shortcuts.assign(binding:"Control+Alt+K", to:"jump") == nil && shortcuts.overrides["jump"] == "Control+Alt+K")
        precondition(shortcuts.assign(binding:"", to:"jump") == nil && shortcuts.overrides["jump"] == nil)
        precondition(shortcuts.assign(binding:"", to:"find") == nil && shortcuts.overrides["find"] == "")
        print("PASS local shortcut recording, conflict retry, menu rebinding, persistence, clear/reset, aliases, cancellation and window isolation")
    }
}
