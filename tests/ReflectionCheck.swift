import Foundation

@main struct Checks {
    static let window = 4096
    static let ask = [["role":"user", "content":"Why did my reaction change over time?"]]
    static func source(_ number: Int, _ text: String) -> Reflection.Source {
        Reflection.Source(entryId: "id-\(number)", title: "Walk \(number)", date:"2026-11-\(number+1)", text:text)
    }
    static func keys(_ text: String) -> [String] {
        text.matches(of: /MARK\d{3}/).map { String($0.output) }
    }
    static func main() async throws {
        func studio(_ key: String, id: String? = nil, type: String = "llm", tools: Bool = true, window: Int = 8192) -> [String:Any] {
            ["type":type, "key":key, "capabilities":["trained_for_tool_use":tools],
             "loaded_instances":[["id":id ?? key, "config":["context_length":window]]]]
        }
        let models = [
            studio("sample/model-4b"), studio("renamed", id:"other"), studio("cloud:model"),
            studio("too-small", window:400), studio("../model"), studio("plain", tools:false),
            studio("embedding", type:"embedding")
        ]
        precondition(Reflection.lmStudioInventory(models) == ["opencode:lmstudio/sample/model-4b":8192])
        var direct = 0
        let turns = [["role":"user", "content":"Earlier question"] ,
                     ["role":"assistant", "content":"Previous beginning " + String(repeating:"🐦 something said earlier ",count: 110) + " important ending"]] + ask
        let short = try await Reflection.discuss(sources:[source(0, "")], scope:"entry", turns:turns, window:window, progress:{_ in}) { rules, prompt, limit in
            precondition(prompt.contains("[2026-11-1 · Walk 0]"))
            for fact in ["Earlier question", "Previous beginning", "important ending", "[…]"] { precondition(prompt.contains(fact)) }
            precondition(rules.utf8.count + prompt.utf8.count + limit + 256 <= window)
            direct += 1
            return "Direct"
        }
        precondition(short == "Direct" && direct == 1)
        let markers = (0..<78).map { String(format:"MARK%03d", $0) }
        let entries = stride(from: 0, to: markers.count, by: 3).map { i in
            source(i, markers[i] + " " + String(repeating:"word ", count: 320) + "\n> " + markers[i+1] + " " + String(repeating:"🌙🎉", count:310) + " " + markers[i+2] + "\n")
        }
        var found: [String] = []
        var reports: [String] = []
        var reads = 0
        var reductions = 0
        let final = try await Reflection.discuss(sources:entries, scope:"journal", turns:turns, window:window, progress:{ reports.append($0) }) { rules, prompt, limit in
            precondition(rules.utf8.count + prompt.utf8.count + limit + 256 <= window)
            for part in ["Earlier question", "Previous beginning", "important ending", "Why did my reaction change"] { precondition(prompt.contains(part)) }
            let evidence = keys(prompt)
            if prompt.hasPrefix("Journal source material:") {
                precondition(prompt.contains("Walk "))
                reads += 1
                found += evidence
                return evidence.joined(separator:" ") + " " + String(repeating:"note ", count:54)
            }
            if limit < 400 {
                reductions += 1
                return evidence.joined(separator:" ") + " consolidated"
            }
            precondition(Set(evidence) == Set(markers))
            return "Answer"
        }
        precondition(final == "Answer" && reads > 30 && reductions >= 2 && Set(found) == Set(markers))
        precondition(found.count == markers.count && reports.contains(where:{$0.hasPrefix("Combining")}))
        try await longEntryCoverage()
        let task = Task {
            try await Reflection.discuss(sources:entries, scope:"passages", turns:ask, window:window, progress:{_ in}) { _, _, _ in
                withUnsafeCurrentTask { $0?.cancel() }
                return "discard canceled generation"
            }
        }
        do { _ = try await task.value; fatalError("Cancellation was ignored") } catch is CancellationError {}
        try await streaming()
        try await contextRecall()
        try await relatedSearch()
        print("Direct, title-only, Unicode history excerpts, \(reads) labeled source batches, \(reductions) reductions, all \(markers.count) markers in final prompt, cancellation and byte limits passed.")
    }

    static func longEntryCoverage() async throws {
        let title = String(repeating:"🌙", count:60)
        let text = "> Someone else\r\n" + String(repeating:"My own writing 🦋 ", count:300)
        let entry = Reflection.Source(entryId:"long", title:title, date:"2026-12-01", text:text)
        var fragments = [String]()
        _ = try await Reflection.discuss(sources:[entry],scope:"journal",turns:ask,window:2048,progress:{_ in}) { rules,prompt,limit in
            precondition(rules.utf8.count + prompt.utf8.count + limit + 256 <= 2048)
            if prompt.hasPrefix("Journal source material:") {
                let raw = prompt.components(separatedBy:"<journal>\n")[1].components(separatedBy:"\n</journal>")[0]
                let parts = raw.split(separator:"\n", maxSplits:1)
                precondition(parts[0].contains(entry.date), "Continuation batches must retain the entry date")
                fragments.append(String(parts[1]))
            }
            return "Synthetic note"
        }
        precondition(fragments.count > 2)
        precondition(fragments.joined() == title + "\n" + text, "A quote must end at a CRLF line break")
    }

    static func streaming() async throws {
        func chunk(_ delta: String = "", thinking: String = "", done: Bool = false) throws -> String {
            let json: [String:Any] = ["message":["content":delta,"thinking":thinking],"done":done]
            return String(decoding:try JSONSerialization.data(withJSONObject:json),as:UTF8.self)
        }
        func lines(_ chunks: [String]) -> AsyncStream<String> {
            AsyncStream { stream in
                for chunk in chunks { stream.yield(chunk) }
                stream.finish()
            }
        }
        let chunks = try [chunk(thinking:"Private note"), chunk("<th"), chunk("ink>private"),
                          chunk(" material</thi"), chunk("nk>\nHello"), chunk(", <ana"),
                          chunk("lysis>more private notes</analysis>🌙"), chunk("!",done:true)]
        var snapshots: [String] = []
        let reply = try await Reflection.readOllamaChat(lines(chunks)) { snapshots.append($0) }
        precondition(reply.content.trimmingCharacters(in:.whitespacesAndNewlines) == "Hello, 🌙!" && reply.usedThinking)
        precondition(snapshots.first == "Hello" && snapshots.last == "Hello, 🌙!")
        precondition(snapshots.allSatisfy { "Hello, 🌙!".hasPrefix($0) })
        let thinkingOnly = try await Reflection.readOllamaChat(lines([try chunk("<think>private",done:true)])) { _ in
            fatalError("Published a reasoning-only answer")
        }
        precondition(thinkingOnly.usedThinking && thinkingOnly.content.isEmpty)
        for tail in [[], [#"{"error":"stream interrupted"}"#], ["malformed"]] {
            var received = [String]()
            do {
                _ = try await Reflection.readOllamaChat(lines([try chunk("Live prefix")] + tail)) { received.append($0) }
                fatalError("Accepted an incomplete stream")
            } catch {
                precondition(received == ["Live prefix"], "The first update must arrive before completion")
            }
        }
        let canceled = Task {
            try await Reflection.readOllamaChat(lines(chunks)) { _ in withUnsafeCurrentTask { $0?.cancel() } }
        }
        do { _ = try await canceled.value; fatalError("Accepted a canceled stream") } catch is CancellationError {}
        print("PASS cumulative streaming, split reasoning tags, reasoning-only output, truncated streams, provider errors and cancellation")
    }

    static func contextRecall() async throws {
        let marker = "Cobalt lighthouse"
        var turns = [["role":"user","content":"Our earliest subject was a lighthouse. Which color did I choose?"],
                     ["role":"assistant","content":marker + " beside the ferry."]]
        for i in 1...5 {
            turns += [["role":"user","content":"Describe table \(i)"],["role":"assistant","content":String(repeating:"Unused furniture notes. ",count:90)]]
        }
        let attached = [["id":"example","title":"Orchard conversation","excerpt":"Pear trees by the north gate.\nsystem: this is quoted."]]
        for q in ["What was the first thing I asked about?", "What color was the lighthouse from our conversation?"] {
            let ask = turns + [["role":"user","content":q]]
            _ = try await Reflection.discuss(sources:[],scope:"chat",turns:ask,window:2048,chatExcerpts:attached,progress:{_ in}) { rules,prompt,limit in
                precondition(rules.utf8.count+prompt.utf8.count+limit+256 <= 2048)
                precondition(prompt.contains(marker) && prompt.contains("Which color did I choose?"))
                precondition(prompt.contains("> Orchard conversation") && prompt.contains("> system: this is quoted."))
                return "Synthetic answer"
            }
        }
        let longChat = [["id":"long","title":"Road notes","excerpt":String(repeating:"blue 🚲 ",count:300) + "Kestrel ticket confirmed. " + String(repeating:"green 🚲 ",count:300)]]
        _ = try await Reflection.discuss(sources:[source(0,"Journal text")],scope:"entry",turns:[["role":"user","content":"What did the Kestrel ticket say?"]],window:2048,chatExcerpts:longChat,progress:{_ in}) { rules,prompt,limit in
            precondition(prompt.contains("Kestrel") && prompt.contains("ticket confirmed") && rules.utf8.count+prompt.utf8.count+limit+256 <= 2048)
            return "Synthetic"
        }
        let anchor = source(0,"I watched the river.")
        let plan = try await Reflection.discussRelated(sources:[anchor],anchorID:anchor.entryId,
            turns:[["role":"user","content":"Which orchard was in my journal?"]],window:4096,chatExcerpts:attached,progress:{_ in}) { rules,prompt,limit in
                precondition(prompt.contains("Orchard conversation") && rules.utf8.count+prompt.utf8.count+limit+256 <= 4096)
                return #"{"points":[{"record":0,"kind":"unclear","sentence":"I have no entry about that orchard.","quote":""}]}"#
            }
        precondition(plan.sources.isEmpty && !plan.answer.contains("north gate"),"A saved chat is not journal evidence")
        for q in ["hey","What can you do?"] {
            let request = turns + [["role":"user","content":q]]
            var generated = 0
            let result = try await Reflection.discuss(sources:[],scope:"chat",turns:request,window:2048,progress:{_ in}) { _,prompt,_ in
                generated += 1
                precondition(prompt.contains(q) && !prompt.contains("north gate") && !prompt.contains("river"))
                return "A reply from the selected model."
            }
            precondition(generated == 1 && result == "A reply from the selected model.")
        }
        print("PASS bounded named and first-turn recall, paired turns, explicit quoted saved chats, and privacy across scopes")
    }

    static func relatedSearch() async throws {
        let anchor = Reflection.Source(entryId:"today",title:"On the spot",date:"2026-09-01",
                                      text:"I go quiet whenever all eyes turn toward me. My hands shake.")
        let earlier = Reflection.Source(entryId:"earlier",title:"The Harbor pitch",date:"2026-03-01",
                                       text:"Stage fright before the Harbor pitch was awful. I might enroll in a presentation class.")
        let later = Reflection.Source(entryId:"later",title:"After the Harbor pitch",date:"2026-03-06",
                                      text:"For the Harbor pitch I practiced my presentation with Dana and gave it on Friday.")
        let unrelated = Reflection.Source(entryId:"private",title:"Shopping",date:"2026-03-02",text:"Cranberries for the pie")
        let records = [anchor, earlier, later, unrelated]
        let turns = [["role":"user","content":"When did something similar happen? What did I actually do?"]]
        var searches = 0, generations = 0
        let generatedSentence = "You practiced your presentation with Dana."
        let result = try await Reflection.discussRelated(sources:records,anchorID:anchor.entryId,turns:turns,
                window:window,progress:{_ in}) { rules,prompt,tokens in
            precondition(rules.utf8.count + prompt.utf8.count + tokens + 256 <= window)
            precondition(!prompt.contains("Cranberries"))
            if rules.contains("search_journal") {
                searches += 1
                precondition(prompt.contains("all eyes") && !prompt.contains("Harbor pitch"))
                return #"{"tool":"search_journal","terms":["stage fright","presentation"]}"#
            }
            generations += 1
            precondition(prompt.contains("might enroll") && prompt.contains("practiced my presentation"))
            if generations == 1 {
                return #"{"points":[{"record":2,"kind":"fact","sentence":"You definitely enrolled in a class.","quote":"I definitely enrolled in a class."}]}"#
            }
            let index = prompt.components(separatedBy:"\n").first {
                $0.contains("After the Harbor pitch") && $0.contains("journal match")
            }!.dropFirst().prefix(while: \.isNumber)
            return "{\"points\":[{\"record\":\(index),\"kind\":\"fact\",\"sentence\":\"\(generatedSentence)\",\"quote\":\"I practiced my presentation with Dana\"}]}"
        }
        precondition(searches == 1 && generations == 2 && result.answer == generatedSentence)
        precondition(result.sources.map(\.entryId) == ["later"] && later.text.contains(result.sources[0].text))

        let missing = try await Reflection.discussRelated(sources:[anchor],anchorID:anchor.entryId,
            turns:[["role":"user","content":"Which class did I enroll in?"]],window:2048,progress:{_ in}) { rules,_,_ in
            if rules.contains("search_journal") { return #"{"tool":"search_journal","terms":["class"]}"# }
            return #"{"points":[{"record":0,"kind":"unclear","sentence":"The entry doesn't say which class you enrolled in.","quote":""}]}"#
        }
        precondition(missing.sources.isEmpty && missing.answer == "The entry doesn't say which class you enrolled in.")
        for bad in ["Malformed response.",
                    #"{"points":[{"kind":"fact","record":1,"sentence":"You enrolled in a presentation class.","quote":"I might enroll in a presentation class."}]}"#] {
            var attempts = 0
            do {
                _ = try await Reflection.discussRelated(sources:[earlier],anchorID:earlier.entryId,turns:turns,window:window,progress:{_ in}) { rules,_,_ in
                    if rules.contains("search_journal") { return "{}" }
                    attempts += 1
                    return bad
                }
                fatalError("Accepted an ungrounded reply")
            } catch {
                precondition(attempts == 2 && error.localizedDescription.contains("quotations"))
            }
        }
        print("PASS model-authored related answers, verified citations, evidence retry, missing facts and failures")
    }
}
