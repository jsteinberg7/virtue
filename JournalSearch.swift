import Foundation

/// A read-only search over the snapshot of the active journal supplied by chat.
enum JournalSearch {
    private struct Passage {
        let source: Int
        let text: Substring
        let words: Set<String>
    }

    private struct Hit {
        let passage: Int
        let score: Double
    }

    static func day(_ isoDate: String) -> Int? {
        let fields = isoDate.split(separator:"-", omittingEmptySubsequences:false)
        guard fields.count == 3, fields[0].count == 4, (1...2).contains(fields[1].count), (1...2).contains(fields[2].count),
              fields.allSatisfy({ $0.utf8.allSatisfy { (48...57).contains($0) } }),
              let year = Int(fields[0]), year > 0, let month = Int(fields[1]), (1...12).contains(month),
              let day = Int(fields[2]) else { return nil }
        let leap = year % 4 == 0 && (year % 100 != 0 || year % 400 == 0)
        let lengths = [31,leap ? 29 : 28,31,30,31,30,31,31,30,31,30,31]
        guard (1...lengths[month-1]).contains(day) else { return nil }
        return year * 10000 + month * 100 + day
    }

    private static let common = Set("""
        a about above across after again all also am an and any are as at be because been before being both but by can cannot
        could current day did do does doing down each else end ended entries entry even ever everything feel feeling felt
        find first for from get getting had has have he her here him his how i if in into is it its it's journal just keep
        kind last like look looking lot many me might more most much my myself no not now of off on once one only or other our
        out over own past really said same say see she should similar so some something still such than that that's the
        their them then there these they thing things think thinking this those thought thoughts through time times to
        today too up us used very want was we well went were what when where whether which while who why will with would
        write writing you your i'm i'd i've i'll don't didn't can't won't wasn't isn't it's i'll we're we've that's there's
        """.split(whereSeparator: \.isWhitespace).map(String.init))

    private static func words(_ text: String, each: @escaping (String) -> Void) {
        // Foundation's word boundaries also segment writing systems without spaces.
        let folded = text.folding(options: [.diacriticInsensitive, .caseInsensitive], locale: Locale(identifier:"en_US_POSIX"))
            .replacingOccurrences(of:"’", with:"'")
        folded.enumerateSubstrings(in: folded.startIndex..<folded.endIndex, options: .byWords) { token, _, _, _ in
            guard var token, token.contains(where: \.isLetter),
                  token.count > 1 || token.unicodeScalars.first!.value >= 0x2E80 else { return }
            if token.count > 4 && token.hasSuffix("s") && !token.hasSuffix("ss") &&
                !token.hasSuffix("us") && !token.hasSuffix("is") { token.removeLast() }
            guard !common.contains(token) else { return }
            each(token)
        }
    }

    // Overlap long paragraphs so a match at a window boundary retains its context.
    // Keep each excerpt verbatim, including quote marks and paragraph breaks.
    private static func excerpts(_ text: String, each: (Substring) throws -> Void) throws {
        var start = text.startIndex
        while start < text.endIndex {
            try Task.checkCancellation()
            let tail = text[start...]
            let maximum = tail.index(start, offsetBy: 520, limitedBy: text.endIndex) ?? text.endIndex
            var end = maximum
            if maximum < text.endIndex {
                let minimum = text.index(maximum, offsetBy: -175)
                let lastPart = text[minimum..<maximum]
                if let boundary = lastPart.lastIndex(where: { ".!?。！？\n".contains($0) }) ?? lastPart.lastIndex(where: \.isWhitespace) {
                    end = text.index(after: boundary)
                }
            }
            var slice = text[start..<end]
            while slice.first?.isWhitespace == true { slice = slice.dropFirst() }
            while slice.last?.isWhitespace == true { slice = slice.dropLast() }
            if !slice.isEmpty { try each(slice) }
            if end == text.endIndex { break }
            let overlap = text.index(end, offsetBy: -76)
            let nextWord = text[overlap..<end].firstIndex(where: \.isWhitespace)
            start = nextWord.map { text.index(after: $0) } ?? overlap
        }
    }

    static func find(in sources: [Reflection.Source], anchorID: String, question: String,
                     terms: [String] = [], limit: Int = 6) throws -> [Reflection.Source] {
        try Task.checkCancellation()
        guard limit > 0, let anchor = sources.first(where: { $0.entryId == anchorID }) else { return [] }
        let limit = min(limit, 12)
        var passages: [Passage] = []
        var titles: [Int:Set<String>] = [:], frequency: [String:Int] = [:], dates: [Int:Int] = [:]
        var seen: Set<String> = [anchorID]
        for (index, source) in sources.enumerated() {
            try Task.checkCancellation()
            guard seen.insert(source.entryId).inserted else { continue }
            var title = Set<String>()
            words(source.title) { title.insert($0) }
            titles[index] = title
            dates[index] = day(source.date)
            var inEntry = title
            try excerpts(source.text) { excerpt in
                var tokens = Set<String>()
                words(String(excerpt)) { tokens.insert($0) }
                inEntry.formUnion(tokens)
                passages.append(Passage(source:index, text:excerpt, words:tokens))
            }
            for token in inEntry { frequency[token, default:0] += 1 }
        }
        guard !passages.isEmpty else { return [] }
        func rarity(_ token: String) -> Double {
            log(1 + Double(titles.count + 1) / Double((frequency[token] ?? 0) + 1))
        }
        var weights: [String:Double] = [:]
        func weigh(_ text: String, weight: Double) {
            words(text) { token in
                guard frequency[token] != nil else { return }
                weights[token] = max(weights[token] ?? 0, weight)
            }
        }
        // Scan the complete anchor, even when it is one very long imported entry.
        try excerpts(anchor.text) { weigh(String($0), weight:1) }
        weigh(anchor.title, weight:2)
        weigh(question, weight:2.4)
        for term in terms.prefix(16) { weigh(String(term.prefix(160)), weight:1.8) }
        guard !weights.isEmpty else { return [] }
        for token in weights.keys { weights[token]! *= rarity(token) }
        let keywords = weights.sorted { $0.value == $1.value ? $0.key < $1.key : $0.value > $1.value }.prefix(40)
        var byEntry: [Int:Hit] = [:]
        func contributions(_ keys: [(key:String,value:Double)], _ p: Passage) -> Double {
            var score = 0.0
            for (term,weight) in keys {
                if p.words.contains(term) { score += weight }
                if titles[p.source]?.contains(term) == true { score += weight * 0.65 }
            }
            return score
        }
        let weighted = Array(keywords)
        for (index,p) in passages.enumerated() {
            try Task.checkCancellation()
            let score = contributions(weighted, p)
            if score > (byEntry[p.source]?.score ?? 0) { byEntry[p.source] = Hit(passage:index, score:score) }
        }
        let ranked = byEntry.values.sorted { $0.score == $1.score ? $0.passage < $1.passage : $0.score > $1.score }
        guard let best = ranked.first else { return [] }
        var matches: [Int] = [], included = Set<Int>()
        func include(_ hit: Hit) {
            let index = passages[hit.passage].source
            if matches.count < limit && included.insert(index).inserted { matches.append(hit.passage) }
        }
        let strongest = ranked.prefix { $0.score >= best.score * 0.22 }
        for hit in strongest.prefix((limit + 1) / 2) { include(hit) }

        // A later record may name the earlier episode (a project or a person) without
        // repeating the original question. Date alone never qualifies an entry.
        let pivots = matches
        for pivot in pivots where matches.count < limit {
            try Task.checkCancellation()
            let earlier = passages[pivot], title = titles[earlier.source] ?? []
            guard let earlierDate = dates[earlier.source] else { continue }
            let terms = earlier.words.union(title).filter { term in
                let count = frequency[term] ?? 0
                return count >= 2 && count <= max(2, titles.count / 4)
            }.sorted { a,b in
                if title.contains(a) != title.contains(b) { return title.contains(a) }
                return frequency[a] == frequency[b] ? a < b : frequency[a]! < frequency[b]!
            }.prefix(24)
            guard !terms.isEmpty else { continue }
            var followUp: Hit?
            for (index,p) in passages.enumerated() {
                try Task.checkCancellation()
                guard !included.contains(p.source), let date = dates[p.source], date > earlierDate else { continue }
                var shared = 0, score = 0.0, sharedTitle = false
                for term in terms where p.words.contains(term) || titles[p.source]?.contains(term) == true {
                    shared += 1
                    sharedTitle = sharedTitle || title.contains(term) || titles[p.source]?.contains(term) == true
                    score += rarity(term)
                }
                guard shared >= 2 || sharedTitle else { continue }
                if score > (followUp?.score ?? 0) { followUp = Hit(passage:index, score:score) }
            }
            if let followUp { include(followUp) }
        }
        for hit in strongest where matches.count < limit { include(hit) }
        return matches.map { index in
            let p = passages[index], source = sources[p.source]
            return Reflection.Source(entryId:source.entryId, title:source.title, date:source.date, text:String(p.text))
        }
    }
}
