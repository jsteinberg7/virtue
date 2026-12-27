import Foundation

enum ChatToolRouter {
    private static func matches(_ text: String, _ pattern: String) -> Bool {
        text.range(of:pattern,options:[.regularExpression,.caseInsensitive]) != nil
    }
    private static func imperative(_ request: String) -> String {
        request.trimmingCharacters(in:.whitespacesAndNewlines).lowercased()
            .replacingOccurrences(of:#"^(?:(?:hey|hi)[, ]+)?(?:(?:can|could|would|will) (?:you|u) (?:please )?|please )?"#,
                                  with:"",options:.regularExpression)
    }

    // run_command and set_setting are two ways to request the same change.
    // Always check the requested direction, including for the queued native flows.
    private static let settingCommands: [String:(key:String,value:String)] = {
        var commands = [
            "touch-id-enable":("touchID","true"), "touch-id-disable":("touchID","false"),
            "count-scope-entry":("countScope","entry"), "count-scope-journal":("countScope","journal"),
            "timeline-oldest":("timelineOrder","oldest"), "timeline-newest":("timelineOrder","newest"),
            "appearance-light":("appearance","light"), "appearance-dark":("appearance","dark"),
            "appearance-system":("appearance","system"), "zoom-reset":("zoom","100")
        ]
        for (prefix,key) in ["automatic-backups":"automaticBackups","local-agent":"localAgent","wpm":"wpm",
                             "word-count":"wordCount","page-count":"pageCount","song-players":"songPlayers",
                             "photo-suggestions":"photoSuggestions"] {
            commands[prefix + "-on"] = (key,"true")
            commands[prefix + "-off"] = (key,"false")
        }
        return commands
    }()
    private static let nativeSettings = ["touchID","automaticBackups","localAgent"]
    private static let storageRequests = [
        "storage-change-password": #"(?:change|update|replace) (?:(?:my|the) )?(?:(?:virtue|library|journal|app|vault) )?password"#,
        "storage-protect": #"(?:(?:password[ -]protect|encrypt) (?:(?:my|the|this) )?(?:virtue|library|journal|vault)|(?:set|set up|add|create) (?:a |my |the )?(?:library |journal |virtue )?password)"#,
        "storage-lock": #"lock (?:(?:my|the|this) )?(?:virtue|library|journal|vault|app)"#,
        "storage-backup": #"(?:back ?up (?:(?:my|the|this) )?(?:virtue|library|journal|vault)|(?:make|create|save|export) (?:an? )?(?:encrypted )?(?:library |journal )?backup)"#,
        "automatic-backups-retry": #"retry (?:my |the )?(?:automatic )?(?:icloud )?backups?(?: again)?"#,
        "automatic-backups-repair": #"repair (?:my |the )?(?:automatic )?(?:icloud )?backups?(?: setup)?"#,
        "automatic-backups-reveal": #"(?:show|reveal) (?:my |the )?(?:latest )?(?:icloud )?backups? in finder"#,
        "storage-restore": #"(?:restore|recover) (?:(?:(?:my|the|this) )?(?:library |journal )?from )?(?:(?:my|the|a) )?(?:library |journal )?backup"#
    ]

    // Resolve only an unambiguous, standalone command from the user's own message.
    // The usual tool authorization runs again at dispatch. Never parse model prose.
    static func directSettingTool(_ question:String) -> (name:String,args:[String:String])? {
        let s = settingRequest(question)
        guard matches(s,#"^(?:enable|disable|turn|set|switch|show|hide|change|use|zoom|reset|allow|disallow|repair|retry|encrypt|lock|update|back up|restore|activate|display|stop|start|sort|put|indent|suggest)\b"#) else { return nil }
        // A request for information is not a request to change the display.
        if matches(s,#"^(?:show|display|suggest)\b"#) { return nil }
        var candidates = Array(settingCommands.values)
        for key in ["paragraphIndent","minimap"] {
            candidates += [(key,"true"),(key,"false")]
        }
        candidates += ["75","80","90","110","125","150","175","200"].map { ("zoom",$0) }
        let changes = candidates.filter { key,value in
            matchesSetting(key,value:value,key == "countScope" ? settingRequest(question,keepScope:true) : s)
        }
        if changes.count==1, let (key,value)=changes.first {
            return ("set_setting",["key":key,"value":value])
        }
        guard changes.isEmpty else { return nil }
        let commands = storageRequests.keys.filter { allowsSettingCommand($0,request:question)==true }
        if commands.count==1, let id=commands.first {
            return ("run_command",["id":id])
        }
        return nil
    }

    static func requiresInAppRequest(_ tool:String, args:[String:Any]) -> Bool {
        if tool == "run_js" { return true }
        if tool == "set_setting", let key = args["key"] as? String { return nativeSettings.contains(key) }
        guard tool == "run_command", let id = args["id"] as? String else { return false }
        return storageRequests[id] != nil || settingCommands[id].map { nativeSettings.contains($0.key) } == true
    }

    private static func settingRequest(_ request:String, keepScope:Bool = false) -> String {
        guard request.utf8.count <= 1200 else { return "" }
        let normalized = request.lowercased().split(whereSeparator:\.isWhitespace).joined(separator:" ")
        if normalized.hasSuffix("?"), !matches(normalized,#"^(?:(?:hi|hey)[, ]+)?(?:can|could|would|will) (?:u|you)\b"#) { return "" }
        let s = normalized
            .replacingOccurrences(of:#"^(?:(?:hi|hey)[, ]+)?(?:(?:can|could|would|will) (?:u|you) )?(?:please |pls )?"#,with:"",options:.regularExpression)
            .replacingOccurrences(of:#"(?: for me)?(?: now)?(?:,? (?:please|pls))?[.!?]*$"#,with:"",options:.regularExpression)
        if keepScope { return s }
        return s.replacingOccurrences(of:#"(?: for me)? (?:in|for|on) (?:my |this |the )?(?:virtue|journal|app|library)$"#,with:"",options:.regularExpression)
    }

    // nil leaves unrelated commands to the ordinary catalog resolver. A denied
    // setting must never fall through to the more permissive command planner.
    static func allowsSettingCommand(_ id:String, request:String) -> Bool? {
        if let (key,value) = settingCommands[id] { return allowsSetting(key,value:value,request:request) }
        let s = settingRequest(request)
        if let pattern = storageRequests[id] { return matches(s,"^" + pattern + "$") }
        let open = #"^(?:open|show|go to|bring up) (?:me )?(?:the |my )?"#
        switch id {
        case "settings": return matches(s,open + #"(?:app |virtue )?(?:settings|preferences)$"#)
        case "touch-id": return matches(s,open + #"(?:touch ?id|fingerprint|biometric) (?:settings|preferences)$"#)
        case "automatic-backups": return matches(s,open + #"(?:automatic )?(?:icloud )?backups? (?:settings|preferences)$"#)
        case "counts": return matches(s,open + #"(?:word and page counts|(?:word |page )?counts? settings|typing speed settings)$"#)
        case "keyboard-shortcuts": return matches(s,open + #"(?:keyboard )?(?:shortcuts|keybindings|hotkeys)$"#)
        case "minimap": return matches(s,#"^toggle (?:the )?mini[ -]?map$"#)
        case "paragraphIndent": return matches(s,#"^toggle (?:the )?(?:first[ -]line )?(?:paragraph )?indent(?:ation)?$"#)
        case "zoom-in": return matches(s,#"^(?:zoom in|(?:increase|raise) (?:the )?(?:zoom|text size|font size)|make (?:the )?text (?:bigger|larger))$"#)
        case "zoom-out": return matches(s,#"^(?:zoom out|(?:decrease|lower) (?:the )?(?:zoom|text size|font size)|make (?:the )?text smaller)$"#)
        default: return nil
        }
    }

    static func allowsSetting(_ key:String, value:String, request:String, catalog:[[String:String]] = []) -> Bool {
        if let id = exactCommand(request,catalog:catalog), let command = settingCommands[id] {
            return command == (key,value)
        }
        let s = settingRequest(request,keepScope:key == "countScope")
        if matchesSetting(key,value:value,s) { return true }
        // Multiple display changes may be requested together. Security and storage
        // actions always require a standalone request for that exact action.
        let actions = "(?:show|display|hide|turn|switch|set|enable|disable|change|use|zoom|sort|put)"
        guard !nativeSettings.contains(key), matches(s,"^" + actions + #"\b"#),
              !matches(s,#"\b(?:if|not|never|without|don['’]t|example|hypothetical)\b"#) else { return false }
        let clauses = s.replacingOccurrences(of:#",? and (?:then )?(?="# + actions + ")",with:",",options:.regularExpression)
            .split(separator:",")
        return clauses.count > 1 && clauses.contains { matchesSetting(key,value:value,$0.trimmingCharacters(in:.whitespaces)) }
    }

    private static func matchesSetting(_ key:String, value:String, _ s:String) -> Bool {
        guard !s.isEmpty, ["appearance","zoom","timelineOrder","countScope"].contains(key) ||
                value == "true" || value == "false" else { return false }
        func toggle(_ target:String) -> Bool {
            let on = value == "true"
            let action = on ? "enable|turn on|switch on|set up|setup|activate|allow" : "disable|turn off|switch off|deactivate|disallow|stop allowing|stop using|revoke"
            let state = on ? "on|enabled" : "off|disabled"
            let subject = #"(?:(?:my|the|virtue['’]s) )?(?:"# + target + ")"
            if matches(s,"^(?:" + action + ") " + subject + "$") ||
                matches(s,"^(?:turn|switch|set) " + subject + " (?:to )?(?:" + state + ")$") { return true }
            guard !nativeSettings.contains(key) else { return false }
            let display = on ? "show|display|start showing|add|use|i want to see|i’d like to see" : "hide|stop showing|remove"
            return matches(s,"^(?:" + display + "|toggle) " + subject + "(?: (?:in|on) (?:the )?(?:footer|status bar|editor|entries))?$")
        }
        switch key {
        case "touchID":
            return toggle(#"(?:touch ?id|fingerprint|biometrics?)(?: (?:login|unlock|authentication|access))?"#)
        case "automaticBackups":
            return toggle(#"(?:(?:automatic |auto[ -]?)(?:icloud )?|icloud (?:automatic )?)backups?"#)
        case "localAgent":
            return toggle(#"(?:local agents?|cli|command[ -]line)(?: access)?"#)
        case "wpm": return toggle(#"(?:live )?(?:wpm|words per minute|(?:typing|writing) speed)(?: indicator| counter| display| meter| \(wpm\))?"#)
        case "wordCount": return toggle(#"word[ -]?(?:count(?:er)?s?|and page counts?)"#)
        case "pageCount": return toggle(#"(?:estimated )?(?:word and )?page[ -]?count(?:er)?s?"#)
        case "minimap": return toggle(#"mini[ -]?map"#)
        case "paragraphIndent":
            return toggle(#"(?:first[ -]line )?(?:paragraph )?indent(?:ation|s|ing)?"#) ||
                matches(s,(value == "true" ? "^indent " : "^stop indenting ") + #"(?:the first line of )?(?:my |new )?paragraphs$"#)
        case "songPlayers": return toggle(#"(?:embedded )?(?:song|music|audio) players?"#)
        case "photoSuggestions":
            return toggle(#"(?:photo|picture|image) suggestions?"#) ||
                value == "false" && matches(s,#"^stop suggesting photos(?: from the entry date)?$"#)
        case "appearance":
            guard ["light","dark","system"].contains(value) else { return false }
            let theme = value == "system" ? "(?:system|macos|automatic)" : value
            return matches(s,#"^(?:switch|change|set|use|turn on|enable|make|match|follow|go)(?: (?:to|the|my|a|it|app|virtue|interface|journal|theme|appearance|mode|color scheme))* "# + theme + #"(?: (?:mode|theme|appearance|color scheme))?$"#)
        case "zoom":
            guard ["75","80","90","100","110","125","150","175","200"].contains(value) else { return false }
            return value == "100" && matches(s,#"^(?:reset (?:the )?zoom|actual size)$"#) ||
                matches(s,#"^(?:(?:set|change|increase|decrease) (?:the )?)?(?:editor |text )?(?:zoom|font size|text size)(?: level)?(?: to)? "# + value + #"(?: ?%| percent)?$"#)
        case "timelineOrder":
            guard ["oldest","newest"].contains(value) else { return false }
            if matches(s,#"^(?:show|display|list) "#), !matches(s,#" (?:first|at the top|order)$"#) { return false }
            let order = value == "newest" ? "newest|latest|most recent|descending|reverse chronological" : "oldest|earliest|ascending|chronological"
            return matches(s,#"^(?:sort|order|arrange|set|switch|change|show|put|display|list)(?: (?:my|the|entries|timeline|by|date|order|to|in))* (?:"# + order + #")(?: entries)?(?: first| order| at the top)?$"#)
        case "countScope":
            guard ["entry","journal"].contains(value), matches(s,#"\bcounts?\b"#) else { return false }
            let scope = value == "entry" ? "(?:this |current |active |per )?entry" : "(?:whole |entire |full )?journal"
            return matches(s,#"^(?:set|switch|change|use|show|display|count)(?: (?:the|my|words?|pages?|and|counts?|scope|to|for|in|across))+ "# + scope + #"(?: only)?$"#)
        default: return false
        }
    }

    // A command label is authoritative only when it is the entire request. A quoted
    // label in prose or in a previous chat turn must never become an editor action.
    static func exactCommand(_ request: String, catalog: [[String:String]]) -> String? {
        guard !catalog.isEmpty, request.utf8.count <= 1200 else { return nil }
        let raw = request.trimmingCharacters(in:.whitespacesAndNewlines)
        var name = imperative(raw)
        let invocation = name.hasPrefix("/app ") || name.hasPrefix("/command ")
        if invocation { name = String(name.drop(while: { !$0.isWhitespace })).trimmingCharacters(in:.whitespaces) }
        let runPrefix = #"^run\s+(?:(?:the\s+)?(?:app\s+)?command\s+)?"#
        let run = matches(name,runPrefix)
        if run { name = name.replacingOccurrences(of:runPrefix,with:"",options:.regularExpression) }
        if name.hasSuffix("?"), !invocation, !run, !matches(raw,#"^(?:(?:hi|hey)[, ]+)?(?:can|could|will|would) you\b"#) { return nil }
        name = name.replacingOccurrences(of:#"[.!?]+$"#,with:"",options:.regularExpression).trimmingCharacters(in:.whitespaces)
        if run || invocation, let first = name.first, let last = name.last,
           [(Character("\""),Character("\"")),(Character("“"),Character("”")),(Character("'"),Character("'"))].contains(where:{ $0 == (first,last) }), name.count > 2 {
            name = String(name.dropFirst().dropLast())
        }
        name = name.split(whereSeparator: \.isWhitespace).joined(separator:" ")
        guard !name.isEmpty else { return nil }
        return catalog.first { row in
            row["runnable"] != "false" && (row["label"]?.lowercased() == name ||
                (run || invocation) && row["id"]?.lowercased() == name)
        }?["id"]
    }

    // A numbered reply can authorize an append only when the writer specifies
    // the destination and the immediately preceding answer offered that draft.
    static func draftFollowUpTarget(request:String, previousAssistant:String?) -> String? {
        guard request.utf8.count <= 1200, let answer = previousAssistant,
              !answer.contains("~~~"), !answer.contains("```") else { return nil }
        let s = imperative(request)
        guard !matches(s,#"\b(?:if|not|never|without|don['’]t|hypothetically|example)\b"#),
              let action = s.wholeMatch(of:#/do (?:(?:step|option|number) )?#?([1-9][0-9]?)(?: for me)? (?:as part of|in|into) (.+?) (?:journal )?entry(?: from your (?:prev|previous|last) (?:msg|message|answer|reply))?[.!?]*/#)
        else { return nil }
        let lines = answer.replacingOccurrences(of:"**",with:"").split(whereSeparator:\.isNewline)
        let items = lines.compactMap { line -> Substring? in
            guard let item = line.wholeMatch(of:#/ {0,3}([0-9]+)[.)]\h+(.+)/#), item.1 == action.1 else { return nil }
            return item.2
        }
        guard items.count == 1,
              matches(String(items[0]),#"^(?:reflect(?:ion)?:\s+)?(?:i (?:can|could|will) )?(?:draft|write|compose)\s+\S"#) else { return nil }
        if ["this","the current","my current","the open","the active"].contains(action.2) { return "this" }
        guard let title = action.2.wholeMatch(of:#/(?:(?:the|my) )?["“]?([\p{L}\p{N}][\p{L}\p{N}\p{M} '’&-]*)["”]?/#),
              !["this","the","my","current","open","active","that"].contains(title.1) else { return nil }
        return String(title.1)
    }

    static func allowsMutation(tool: String, request: String, catalog: [[String:String]] = []) -> Bool {
        let s = imperative(request)
        guard !matches(s,#"\b(?:without (?:making (?:any )?changes|applying|changing)|(?:do not|don['’]t|never) (?:actually )?(?:apply|perform|change|run|open|close|edit|rewrite|execute|do (?:it|this)|make (?:any )?changes)|(?:as (?:an? )?(?:example|hypothetical)|hypothetically)|if (?:i|we|you) (?:were|wanted|asked))\b"#) else { return false }
        switch tool {
        case "commands":
            if exactCommand(request,catalog:catalog) != nil { return true }
            if !catalog.isEmpty, matches(s,#"^(?:/(?:app|command)\s+)?run\s+(?:(?:the\s+)?(?:app\s+)?command\s+)?"#) { return false }
            return matches(s,#"^/(?:app|command)\s+(?:open|set|switch|change|toggle|bind|rebind|remap|clear|reset|run|enable|disable|turn|zoom)\b"#) ||
                matches(s,#"^(?:(?:switch|change|set|use|turn on|enable)\b.{0,75}\b(?:dark|light|system)\b|(?:bind|rebind|remap)\s+.+\s+to\s+.+|(?:set|change|reset|clear)\s+(?:(?:my|the) )?(?:keyboard shortcut|shortcut|keybind)\b|(?:open|show)\s+(?:(?:the|my) )?(?:settings|preferences|bookmarks|command palette|keyboard shortcuts|chat history)\b|(?:enter|leave|enable|disable|toggle|turn on|turn off)\s+(?:(?:the|my) )?(?:zen mode|minimap|sidebar|word count)\b|zoom (?:in|out|to|by)\b|run (?:the |an? )?(?:app )?command\s+\S)"#)
        case "draft":
            return matches(s,#"^(?:/write\s+|(?:write|draft|compose)\s+(?:(?:me|us)\s+)?(?:a |an |one |some |my |the |two |three |something |this (?:as|in|into)\b|a few ))"#)
        case "edit":
            return matches(s,#"^(?:/edit\s+|(?:edit|rewrite|revise|proofread|rephrase|shorten|tighten|polish|replace|simplify|fix)\s+(?:this|these|my|the|that|what i|selected)\b|make (?:this|the selection|the selected (?:text|passage|writing)) (?:shorter|clearer|longer|more concise|less formal)\b)"#)
        default: return false
        }
    }
}
