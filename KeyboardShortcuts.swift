import AppKit

final class KeyboardShortcuts {
    let catalog: [[String:String]]
    private(set) var overrides: [String:String]
    var menuItems: [String:NSMenuItem] = [:]
    private let defaults: UserDefaults
    private let original: [String:String]
    private static let preference = "keyboardShortcutOverrides"
    private var monitor: Any?
    var isRecording: Bool { monitor != nil }
    private var resignObserver: NSObjectProtocol?
    private var recordingFinished: ((String) -> Void)?

    private struct Chord {
        let key: String
        let modifiers: NSEvent.ModifierFlags
        private static let modifierNames: [(String,NSEvent.ModifierFlags)] = [
            ("Control",.control), ("Alt",.option), ("Shift",.shift), ("Meta",.command)
        ]
        private static let specialKeys = [
            "Space":" ", "Tab":"\t", "Enter":"\r", "Plus":"+",
            "ArrowUp":"\u{F700}", "ArrowDown":"\u{F701}", "ArrowLeft":"\u{F702}", "ArrowRight":"\u{F703}"
        ]

        var text: String { (Self.modifierNames.compactMap { modifiers.contains($0.1) ? $0.0 : nil } + [key]).joined(separator:"+") }
        var equivalent: String {
            if let value = Self.specialKeys[key] { return value }
            if let number = Self.functionNumber(key) { return String(UnicodeScalar(Int(NSEvent.SpecialKey.f1.rawValue) + number - 1)!) }
            return key.lowercased()
        }
        private static func functionNumber(_ key: String) -> Int? {
            guard key.first == "F", let n = Int(key.dropFirst()), (1...19).contains(n), key == "F" + String(n) else { return nil }
            return n
        }
        init?(key: String, modifiers: NSEvent.ModifierFlags) {
            let function = Self.functionNumber(key) != nil
            let printable = key.utf8.count == 1 && (33...126).contains(key.utf8.first!) && key != "+"
            guard function || printable || Self.specialKeys[key] != nil,
                  function || !modifiers.intersection([.command,.control,.option]).isEmpty else { return nil }
            self.key = printable ? key.uppercased() : key
            self.modifiers = modifiers.intersection([.command,.control,.option,.shift])
        }
        init?(_ text: String) {
            let parts = text.components(separatedBy:"+")
            guard let key = parts.last else { return nil }
            var flags = NSEvent.ModifierFlags()
            for name in parts.dropLast() {
                guard let match = Self.modifierNames.first(where:{ $0.0 == name }), !flags.contains(match.1) else { return nil }
                flags.insert(match.1)
            }
            self.init(key:key, modifiers:flags)
        }
        init?(character: String, modifiers: NSEvent.ModifierFlags) {
            var name = character
            if let special = Self.specialKeys.first(where:{ $0.value == character }) { name = special.key }
            else if character == "\u{3}" { name = "Enter" }
            else if character == "\u{19}" { name = "Tab" }
            else if character.unicodeScalars.count == 1, let value = character.unicodeScalars.first?.value {
                let number = Int(value) - Int(NSEvent.SpecialKey.f1.rawValue) + 1
                if (1...19).contains(number) { name = "F" + String(number) }
            }
            self.init(key:name, modifiers:modifiers)
        }
    }

    init(catalogURL: URL, defaults: UserDefaults) throws {
        self.defaults = defaults
        catalog = try JSONDecoder().decode([[String:String]].self, from:Data(contentsOf:catalogURL))
        var bindings = [String:String]()
        for row in catalog {
            guard let id = row["id"], !id.isEmpty, bindings[id] == nil,
                  let label = row["label"], !label.isEmpty, let binding = row["binding"],
                  binding.isEmpty || Chord(binding)?.text == binding else { throw CocoaError(.fileReadCorruptFile) }
            bindings[id] = binding
        }
        original = bindings
        let stored = defaults.dictionary(forKey:Self.preference) as? [String:String] ?? [:]
        overrides = stored.filter { id, value in
            bindings[id] != nil && bindings[id] != value && (value.isEmpty || Chord(value)?.text == value)
        }
        // Reconcile obsolete assignments after a catalog update. A restored default can in turn occupy another chord.
        while true {
            let conflicts = overrides.keys.filter { id in
                guard let value = overrides[id], !value.isEmpty else { return false }
                return catalogConflict(value, for:id) != nil
            }
            if conflicts.isEmpty { break }
            for id in conflicts { overrides.removeValue(forKey:id) }
        }
    }

    func bind(_ item: NSMenuItem, to id: String) {
        guard original[id] != nil else { return }
        menuItems[id] = item
        let chord = Chord(overrides[id] ?? original[id] ?? "")
        item.keyEquivalent = chord?.equivalent ?? ""
        item.keyEquivalentModifierMask = chord?.modifiers ?? []
    }

    private func aliases(_ value: String, for id: String) -> Set<String> {
        if id == "zoom-in", value == "Meta+Plus" { return ["Meta+Plus","Meta+=","Shift+Meta+="] }
        return [value]
    }
    private func catalogConflict(_ value: String, for id: String) -> String? {
        let keys = aliases(value, for:id)
        return catalog.first { row in
            guard let other = row["id"], other != id, let binding = overrides[other] ?? original[other], !binding.isEmpty else { return false }
            return !keys.isDisjoint(with:aliases(binding, for:other))
        }?["label"]
    }
    private func menuConflict(_ value: String, for id: String) -> String? {
        let keys = aliases(value, for:id)
        let managed = Set(menuItems.values.map(ObjectIdentifier.init))
        var items = NSApp?.mainMenu?.items ?? []
        while let item = items.popLast() {
            if let submenu = item.submenu { items.append(contentsOf:submenu.items) }
            guard !managed.contains(ObjectIdentifier(item)), !item.keyEquivalent.isEmpty else { continue }
            var flags = item.keyEquivalentModifierMask
            if item.keyEquivalent.lowercased() != item.keyEquivalent { flags.insert(.shift) }
            if let chord = Chord(character:item.keyEquivalent, modifiers:flags), keys.contains(chord.text) { return item.title }
        }
        return nil
    }

    // An empty override clears a default shortcut. Removing the override restores it.
    private func set(_ binding: String, for id: String) -> String? {
        if !binding.isEmpty, let other = catalogConflict(binding, for:id) ?? menuConflict(binding, for:id) {
            return "That shortcut is assigned to “" + other + "”."
        }
        if binding == original[id] { overrides.removeValue(forKey:id) }
        else { overrides[id] = binding }
        defaults.set(overrides, forKey:Self.preference)
        if let item = menuItems[id] { bind(item, to:id) }
        return nil
    }

    func edit(_ action: String, id: String, window: NSWindow, onResult: @escaping (String,String) -> Void, onChange: @escaping () -> Void) {
        cancelRecording()
        if action == "cancel" { return }
        guard let binding = original[id] else { onResult(id,"Unknown command."); return }
        if action == "reset" || action == "clear" {
            let error = set(action == "reset" ? binding : "", for:id)
            if error == nil { onChange() }
            onResult(id,error ?? "")
            return
        }
        guard action == "record", window.isKeyWindow else { onResult(id,"Select the shortcut again in the active window."); return }
        recordingFinished = { onResult(id,$0) }
        resignObserver = NotificationCenter.default.addObserver(forName:NSWindow.didResignKeyNotification, object:window, queue:.main) { [weak self] _ in
            self?.cancelRecording()
        }
        monitor = NSEvent.addLocalMonitorForEvents(matching:.keyDown) { [weak self, weak window] event in
            guard let self, let window, window.isKeyWindow, event.window == nil || event.window === window else { return event }
            if event.isARepeat { return nil }
            if event.keyCode == 53 { self.cancelRecording(); return nil }
            if let error = self.assign(event, to:id) { onResult(id,error) }
            else { onChange(); self.finishRecording("") }
            return nil
        }
        if monitor == nil { finishRecording("Couldn’t start recording. Try again.") }
    }

    func assign(_ event: NSEvent, to id: String) -> String? {
        guard event.type == .keyDown, original[id] != nil else { return "Choose a command and press a shortcut." }
        let base = event.characters(byApplyingModifiers:[]) ?? event.charactersIgnoringModifiers ?? ""
        guard let chord = Chord(character:base, modifiers:event.modifierFlags) else {
            return "Use Command, Control, or Option with a key, or press a function key."
        }
        return set(chord.text, for:id)
    }

    func assign(binding: String, to id: String) -> String? {
        guard original[id] != nil else { return "Choose a known command." }
        if binding.isEmpty { return set("", for:id) }
        guard let chord = Chord(binding), chord.text == binding else {
            return "Use Command, Control, or Option with a key, or choose a function key."
        }
        return set(chord.text, for:id)
    }

    private func finishRecording(_ message: String) {
        if let monitor { NSEvent.removeMonitor(monitor); self.monitor = nil }
        if let resignObserver { NotificationCenter.default.removeObserver(resignObserver); self.resignObserver = nil }
        let callback = recordingFinished
        recordingFinished = nil
        callback?(message)
    }
    func cancelRecording() { finishRecording("") }
    deinit {
        if let monitor { NSEvent.removeMonitor(monitor) }
        if let resignObserver { NotificationCenter.default.removeObserver(resignObserver) }
    }
}
