import Foundation

@main struct LocalModelCheck {
    struct Example {
        let sources: [Reflection.Source]
        let question, followUp: String
        let expected: [String], followUpExpected: String
    }
    static let examples = [
        Example(sources:[
            .init(entryId:"sample1",title:"At the creek",date:"2026-01-01",text:"I saw a blue heron at the creek."),
            .init(entryId:"sample2",title:"After the snow",date:"2026-01-02",text:"I saw a snowy owl in the birch tree.")],
            question:"Which two birds did I see? Name both and include the dates.",
            followUp:"Which bird did I see first? Reply with its name and the date.",
            expected:["heron","owl"], followUpExpected:"heron"),
        Example(sources:[
            .init(entryId:"kitchen1",title:"Saturday class",date:"2026-04-11",text:"I learned to make gnocchi in a cooking class."),
            .init(entryId:"kitchen2",title:"Sunday baking",date:"2026-04-12",text:"Mara came over and we baked focaccia together.")],
            question:"Which two foods did I make that weekend?",
            followUp:"Who joined me for the second one?",
            expected:["gnocchi","focaccia"], followUpExpected:"Mara")
    ]

    static func related(_ model: String) async throws {
        let source = Reflection.Source(entryId:"today", title:"My turn at the microphone", date:"2026-09-01",
                                      text:"I am afraid of standing in front of an audience again. My voice goes quiet when everyone looks at me.")
        let past = Reflection.Source(entryId:"past", title:"Before the presentation", date:"2026-03-01",
                                    text:"Public speaking gives me stage fright. I might enroll in a class, but I have not signed up.")
        let outcome = Reflection.Source(entryId:"outcome", title:"After the presentation", date:"2026-03-06",
                                       text:"I dealt with my stage fright about public speaking by rehearsing the presentation with Dana. I gave it on Friday.")
        let unrelated = Reflection.Source(entryId:"baking",title:"Saturday",date:"2026-06-06",text:"I made a pie with cranberries.")
        let question = [["role":"user", "content":"Find similar thoughts in older entries. What did I actually do? Did I enroll in a class?"]]
        let response = try await Reflection.relatedReply(model:model, sources:[source,past,outcome,unrelated], anchorID:source.entryId, turns:question) { _ in }
        print("Related answer: " + response.answer + "\nPassages: " + response.sources.map(\.entryId).joined(separator:", "))
        guard response.sources.contains(where:{ $0.entryId == "outcome" }), !response.sources.contains(where:{ $0.entryId == "baking" }),
              response.answer.localizedCaseInsensitiveContains("Dana"),
              !response.answer.localizedCaseInsensitiveContains("actually enroll"),
              !response.answer.localizedCaseInsensitiveContains("enrolled in a class") else {
            throw NSError(domain:"Virtue.LiveSearchCheck",code:1,userInfo:[NSLocalizedDescriptionKey:"The recorded outcome was missing."])
        }
        let followUp = [["role":"user", "content":"I thought about enrolling for help with public speaking. Did I actually take a class?"]]
        let missing = try await Reflection.relatedReply(model:model,sources:[source,past],anchorID:source.entryId,turns:followUp) { _ in }
        print("Unrecorded outcome: " + missing.answer)
        guard missing.sources.contains(where: { $0.entryId == "past" }),
              missing.answer.contains("couldn’t verify") else {
            throw NSError(domain:"Virtue.LiveSearchCheck",code:2,userInfo:[NSLocalizedDescriptionKey:"The model did not distinguish a possible class from attending it."])
        }
        let who = try await Reflection.relatedReply(model:model,sources:[source,past,outcome],anchorID:source.entryId,turns:[
            ["role":"user","content":"Which past entry described public speaking?"], ["role":"assistant","content":"You wrote about a presentation."],
            ["role":"user","content":"Who did I rehearse with on that occasion?"]]) { _ in }
        print("Follow-up about a person: " + who.answer)
        let personal = try await Reflection.relatedReply(model:model,sources:[source],anchorID:source.entryId,
            turns:[["role":"user","content":"What happens to my voice when people look at me?"]]) { _ in }
        print("Pinned-entry answer: " + personal.answer)
        guard who.answer.localizedCaseInsensitiveContains("Dana"), personal.answer.localizedCaseInsensitiveContains("quiet"),
              ![response,who,personal].contains(where:{ $0.answer.hasPrefix("Related writing") }), personal.sources.first?.entryId == source.entryId else {
            throw NSError(domain:"Virtue.LiveSearchCheck",code:3,userInfo:[NSLocalizedDescriptionKey:"The search scope did not answer a factual follow-up or a question about the pinned entry."])
        }
        let perspective = try await Reflection.relatedReply(model:model,sources:[source,past,outcome],anchorID:source.entryId,
            turns:[["role":"user","content":"What pattern do you notice across these entries about public speaking? Give me a possible reading based on what I wrote."]]) { _ in }
        print("Perspective: " + perspective.answer)
        let reading = perspective.answer.lowercased()
        guard !reading.hasPrefix("related writing"), !perspective.sources.isEmpty,
              ["stage fright","presentation","audience","speaking","quiet","dana"].contains(where:reading.contains),
              ["may","might","perhaps","seems","possib","suggest","could"].contains(where:reading.contains) else {
            throw NSError(domain:"Virtue.LiveSearchCheck",code:4,userInfo:[NSLocalizedDescriptionKey:"The interpretation failed to connect a tentative reading to the writing."])
        }
        print("PASS live \(model): related answers, missing outcomes, person follow-up, pinned-entry questions and grounded perspective")
    }

    static func stream(_ model: String) async throws {
        let request = [["role":"user","content":"Write three short sentences about a blue heron walking beside a river."]]
        var snapshots: [String] = []
        let answer = try await Reflection.reply(model:model,sources:[],scope:"chat",turns:request,
                                                onText:{ snapshots.append($0) },progress:{ _ in })
        guard snapshots.count >= 2, snapshots.last == answer, snapshots.first != answer,
              snapshots.allSatisfy({ answer.hasPrefix($0) }), !answer.contains("<think>") else {
            throw NSError(domain:"Virtue.LiveStreamCheck",code:1,
                          userInfo:[NSLocalizedDescriptionKey:"Expected a partial answer before the complete reply."])
        }
        print("PASS live \(model): \(snapshots.count) cumulative updates for \(answer.count) characters of synthetic chat")
    }

    static func main() async {
        do {
            guard let name = CommandLine.arguments.dropFirst().first else { print("Pass a local model name."); exit(1) }
            let models = await Reflection.models()
            guard models.contains(name) else { print("SKIP live \(name): unavailable in Virtue’s local model picker."); return }
            if !CommandLine.arguments.contains("--related-only") { try await stream(name) }
            if CommandLine.arguments.contains("--stream-only") { return }
            try await related(name)
            if CommandLine.arguments.contains("--related-only") { return }
            for example in examples {
                var turns = [["role":"user","content":example.question]]
                let first = try await Reflection.reply(model:name, sources:example.sources, scope:"journal", turns:turns) { _ in }
                turns.append(["role":"assistant","content":first])
                turns.append(["role":"user","content":example.followUp])
                let next = try await Reflection.reply(model:name, sources:example.sources, scope:"passages", turns:turns) { _ in }
                print("Journal: " + first)
                print("Follow-up with passages: " + next)
                guard example.expected.allSatisfy({ first.localizedCaseInsensitiveContains($0) }),
                      next.localizedCaseInsensitiveContains(example.followUpExpected),
                      first.trimmingCharacters(in:.whitespacesAndNewlines) != next.trimmingCharacters(in:.whitespacesAndNewlines) else {
                    print("FAIL live \(name): missing expected journal details."); exit(2)
                }
            }
            print("PASS live \(name): both journals and their follow-ups.")
        } catch { print("FAIL:",error.localizedDescription); exit(1) }
    }
}
