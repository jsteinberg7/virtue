import Foundation

@main
struct AppCommandCheck {
    static func main() async throws {
        let commands = [["id":"appearance-dark","label":"Use dark appearance","binding":""],
                        ["id":"appearance-light","label":"Use light appearance","binding":""],
                        ["id":"appearance-system","label":"Use system appearance","binding":""],
                        ["id":"palette","label":"Command palette","binding":"Meta+P"],
                        ["id":"focus","label":"Toggle Zen mode","binding":"Shift+Meta+D"],
                        ["id":"storage-lock","label":"Lock library","binding":"","runnable":"false","rebindable":"false"]]
        for (request, expected) in [
            ("switch to dark mode", ["action":"run","id":"appearance-dark"]),
            ("use system theme", ["action":"run","id":"appearance-system"]),
            ("switch the theme to light", ["action":"run","id":"appearance-light"]),
            ("open command palette", ["action":"run","id":"palette"]),
            ("bind command palette to Command+Shift+K", ["action":"setShortcut","id":"palette","binding":"Shift+Meta+K"]),
            ("assign ⌥⌘9 to Zen mode", ["action":"setShortcut","id":"focus","binding":"Alt+Meta+9"]),
            ("reset the shortcut for Zen mode", ["action":"resetShortcut","id":"focus"]),
            ("remove the keybind for command palette", ["action":"clearShortcut","id":"palette"]),
            ("list commands", ["action":"list"])
        ] {
            let response = try await Reflection.planAppCommand(model:"", request:request, commands:commands)
            precondition(response == expected, "Wrong command for \(request): \(response)")
        }
        let info = try await Reflection.planAppCommand(model:"", request:"what's the shortcut for command palette?", commands:commands)
        precondition(info["action"] == "help" && info["message"]?.contains("Meta+P") == true)
        for request in ["lock library", "bind lock library to Ctrl+B", "bind command palette to K",
                        "set a theme to amber", "rewrite the journal", "what if I want to open the palette?"] {
            let response = try await Reflection.planAppCommand(model:"",request:request,commands:commands)
            precondition(response["action"] == "help", request)
        }
        do {
            _ = try await Reflection.draft(model:"", request:"Shorten",text:String(repeating:"x",count:20000),replacing:true)
            fatalError("Oversized selection must fail before model use")
        } catch { precondition(error.localizedDescription.contains("shorter")) }
        let source = Reflection.Source(entryId:"one", title:"Track practice", date:"2026-05-01",
                                       text:"I met Rowan at the copper fountain after track practice.")
        let greeting = [["role":"user","content":"Hey there, can we talk for a minute?"]]
        _ = try await Reflection.discuss(sources:[],scope:"chat",turns:greeting,window:4096,progress:{ _ in }) { _, prompt, _ in
            precondition(!prompt.contains("Rowan") && !prompt.contains("fountain") && !prompt.contains("<journal>"))
            return "Of course. What’s on your mind?"
        }
        _ = try await Reflection.discuss(sources:[source],scope:"journal",turns:greeting,window:4096,progress:{ _ in }) { _, prompt, _ in
            precondition(prompt.contains("Rowan") && prompt.contains("copper fountain"))
            return "You met Rowan after track practice."
        }
        let conversation = [["role":"user","content":"I might take a walk."],["role":"assistant","content":"Where would you go?"],
                            ["role":"user","content":"What did you just ask?"]]
        _ = try await Reflection.discuss(sources:[],scope:"chat",turns:conversation,window:4096,progress:{_ in}) { _, prompt, _ in
            precondition(prompt.contains("Where would you go?") && !prompt.contains("<journal>"))
            return "I asked where you would go."
        }
        print("PASS deterministic theme and shortcut controls, binding lookup, discovery, scoped actions and writing bounds")
        if let model = CommandLine.arguments.dropFirst().first {
            let planned = try await Reflection.planAppCommand(model:model, request:"Please switch my journal interface to a light color scheme.", commands:commands)
            precondition(planned["id"] == "appearance-light" && planned["action"] == "run", "Local command plan: \(planned)")
            let text = try await Reflection.draft(model:model,request:"Make this sentence more concise, retaining Mara and the red bridge.",
                                                   text:"Mara and I took a walk together across the red bridge.",replacing:true)
            precondition(text.localizedCaseInsensitiveContains("Mara") && text.localizedCaseInsensitiveContains("bridge") &&
                         text.localizedCaseInsensitiveContains("red"), "Local writing proposal: \(text)")
            let hello = try await Reflection.reply(model:model,sources:[source],scope:"journal",turns:greeting,progress:{ _ in })
            precondition(!hello.isEmpty && hello.count < 300 && !hello.localizedCaseInsensitiveContains("evidence") &&
                         !hello.localizedCaseInsensitiveContains("Rowan") && !hello.localizedCaseInsensitiveContains("fountain"))
            let followUp = greeting + [["role":"assistant","content":hello],["role":"user","content":"Who did I meet after practice?"]]
            let answer = try await Reflection.reply(model:model,sources:[source],scope:"journal",turns:followUp,progress:{ _ in })
            precondition(answer.localizedCaseInsensitiveContains("Rowan"), "Context after a friendly opener: \(answer)")
            print("PASS live greeting and journal follow-up. Greeting: \(hello) Follow-up: \(answer)")
            print("PASS live \(model) catalog tool and preview-only drafting")
        }
    }
}
