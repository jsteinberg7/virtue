import Foundation

@main
struct JournalSearchCheck {
    static func main() async throws {
        typealias Source = Reflection.Source
        precondition(JournalSearch.day("2024-2-29") == 20240229 && JournalSearch.day("2025-02-29") == nil)
        precondition(JournalSearch.day("2026-2-30") == nil && JournalSearch.day("2026--1-4") == nil)
        let anchor = Source(entryId:"today",title:"Career uncertainty",date:"2026-12-08",
                            text:"I'm wondering if leaving my secure position for a creative career is worth the risk.")
        let dilemma = Source(entryId:"offer",title:"Orchard ceramics residency",date:"2023-04-01",
                             text:"I could leave my secure position for a stretch of pottery. It feels like a risky career change.")
        let outcome = Source(entryId:"accept",title:"Signed",date:"2023-04-12",
                             text:"I signed the Orchard residency paperwork and paid the deposit. My first ceramics class starts Monday.")
        let unrelated = Source(entryId:"meal",title:"Dinner",date:"2023-04-02",text:"We ate beans and rice outside.")
        let corpus = [anchor,unrelated,outcome,dilemma]
        let question = "When have I had a similar thought, and what did I end up doing?"
        let found = try JournalSearch.find(in:corpus, anchorID:anchor.entryId, question:question)
        precondition(found.map(\.entryId) == ["offer","accept"], "Find both the dilemma and its recorded follow-up")
        precondition(found.allSatisfy { result in corpus.first { $0.entryId == result.entryId }?.text.contains(result.text) == true })
        let outdated = Source(entryId:"old",title:"A list",date:"2022-01-01",text:outcome.text)
        let old = try JournalSearch.find(in:[anchor,dilemma,outdated,unrelated], anchorID:"today", question:question)
        precondition(!old.contains { $0.entryId == "old" }, "An older unrelated record cannot qualify as a later follow-up")

        let french = Source(entryId:"fr",title:"Au jardin",date:"2025-01-01",text:"J’ai planté du basilic et du thym près du marché.")
        let japanese = Source(entryId:"ja",title:"休日",date:"2025-02-01",text:"植物園で桜の写真を撮りました。")
        for (term,expected) in [("marche","fr"),("桜","ja")] {
            let references = try JournalSearch.find(in:[anchor,french,japanese], anchorID:"today", question:question, terms:[term])
            precondition(references.first?.entryId == expected, "Localized terms and query expansion should find their source")
        }
        let missing = try JournalSearch.find(in:[anchor,unrelated], anchorID:anchor.entryId, question:question)
        precondition(missing.isEmpty, "Date adjacency alone is insufficient")
        let missingAnchor = try JournalSearch.find(in:corpus, anchorID:"other-journal", question:question)
        precondition(missingAnchor.isEmpty)

        let background = "lantern moon window street gravel river table fence shoe ceiling "
        var large = (0..<250).map { i in
            Source(entryId:"bulk-\(i)",title:"",date:"2020-01-01",text:String(repeating:background,count:100))
        }
        let long = large[170]
        large[170] = Source(entryId:long.entryId,title:long.title,date:long.date,
                            text:long.text + " I submitted my signed Orchard residency paperwork.")
        let overview = ContinuousClock.now
        let longMatches = try JournalSearch.find(in:[anchor] + large, anchorID:"today", question:question, terms:["orchard residency"])
        let duration = overview.duration(to:.now)
        precondition(longMatches.first?.entryId == "bulk-170" && longMatches.first?.text.contains("signed Orchard") == true)
        precondition(longMatches[0].text.count <= 520)
        let canceled = Task {
            withUnsafeCurrentTask { $0?.cancel() }
            return try JournalSearch.find(in:corpus, anchorID:"today", question:question)
        }
        do { _ = try await canceled.value; fatalError("Search ignored cancellation") } catch is CancellationError {}
        print("PASS exact supporting passages, later decisions, bare matches, multilingual terms, journal isolation, cancellation, 250,000 words in \(duration)")
    }
}
