import Foundation

extension JournalImport {
    private static func correctionIssue(_ message: String) -> NSError {
        NSError(domain:"Virtue.Import", code:2, userInfo:[NSLocalizedDescriptionKey:message])
    }

    private static func validDay(_ day: String) -> Bool {
        guard day.utf8.count == 10, !day.hasPrefix("0000-"),
              day.range(of:"^[0-9]{4}-[0-9]{2}-[0-9]{2}$", options:.regularExpression) != nil,
              let date = try? Date(day,strategy:.iso8601.year().month().day()) else { return false }
        // Parsing alone can normalize an invalid day into the following month.
        return date.formatted(.iso8601.year().month().day()) == day
    }

    // Match partialImportHeading / setImportedDay in Web/import-dates.js.
    // Never shorten a title at the expense of formatting or a saved range.
    private static func correctPartialHeading(_ entry: inout Entry) {
        guard let title = entry["title"] as? String, entry["writtenAt"] == nil else { return }
        let shorter: String
        if let match = title.wholeMatch(of: #/([\p{Lu}][\p{L}\p{M} ’'&‑-]{0,119})\(([0-9]{1,2})\/([0-9]{1,2})\):?/#),
           let month = Int(match.2), let day = Int(match.3),
           validDay(String(format:"2000-%02d-%02d",month,day)) {
            shorter = match.1.trimmingCharacters(in:.whitespaces)
        } else if let match = title.wholeMatch(of: #/(?i)([^\r\n\t()]{1,120})\h+\(\h*(?:Mon(?:day)?|Tue(?:sday)?|Wed(?:nesday)?|Thu(?:rsday)?|Fri(?:day)?|Sat(?:urday)?|Sun(?:day)?),/#) {
            shorter = match.1.trimmingCharacters(in:.whitespaces)
        } else { return }
        guard !shorter.isEmpty else { return }
        entry["inferredDateHeading"] = title
        guard entry["titleRuns"] == nil, entry["titleWritingTimes"] == nil else { return }
        for mark in entry["bookmarks"] as? [Entry] ?? [] {
            for segment in mark["segments"] as? [Entry] ?? [] where segment["fieldId"] as? String == "title" {
                guard let end = segment["end"] as? Int, end <= shorter.utf16.count else { return }
            }
        }
        entry["title"] = shorter
    }

    mutating func setImportDate(entryID: String, day: String) throws {
        guard Self.validDay(day) else { throw Self.correctionIssue("Choose a valid date.") }
        guard let index = entries.firstIndex(where:{ $0["id"] as? String == entryID }),
              let previous = entries[index]["date"] as? String,
              previous.isEmpty || entries[index]["inferredDateHeading"] != nil || entries[index]["importYearConfirmed"] as? Bool == true
        else { throw Self.correctionIssue("This heading isn’t available for date correction.") }
        var entry = entries[index]
        if previous.isEmpty { Self.correctPartialHeading(&entry) }
        entry["date"] = day
        if let stamp = entry["writtenAt"] as? String, stamp.hasPrefix(previous + "T") {
            entry["writtenAt"] = day + stamp.dropFirst(previous.count)
        }
        entry["importYearConfirmed"] = true
        if let originalHeadings {
            let key = try Heading(entry)
            guard let last = originalHeadings.map(\.date).max(), day > last,
                  !entries.indices.contains(where: { $0 != index && (try? Heading(entries[$0])) == key })
            else { throw Self.correctionIssue("Use a unique heading later than the last saved entry.") }
        }
        entries[index] = entry
        review.annotations = review.annotations?.compactMap { item in
            guard item.entryID == entryID else { return item }
            guard item.kind != "undated" else { return nil }
            var updated = item
            updated.date = day
            return updated
        }
        refreshCorrectionSummary()
    }

    private static let recoveryGroups = ["Recovered media":"recoveredMedia","Recovered drawings":"diagram",
                                         "Recovered pages":"sourcePage","Recovered charts":"chart"]

    private static func plain(_ block: Entry, text: String) -> Bool {
        block["type"] as? String == "text" && block["text"] as? String == text &&
            Set(block.keys).isSubset(of:["id","type","text"])
    }

    mutating func placeImportItem(entryID: String, blockID: String, destinationID: String) throws {
        guard entryID != destinationID,
              let source = entries.firstIndex(where:{ $0["id"] as? String == entryID }),
              let group = entries[source]["title"] as? String, let kind = Self.recoveryGroups[group],
              var blocks = entries[source]["blocks"] as? [Entry],
              let index = blocks.firstIndex(where:{ $0["id"] as? String == blockID }),
              blocks[index]["type"] as? String == "media", blocks[index]["table"] == nil,
              blocks[index]["recoveryPlaced"] as? Bool != true,
              let items = blocks[index]["items"] as? [Entry], items.count == 1,
              let path = items[0]["src"] as? String,
              let anchor = review.annotations?.first(where: { $0.entryID == entryID && $0.blockID == blockID && $0.kind == kind }),
              anchor.src == path, anchor.mediaType == items[0]["type"] as? String
        else { throw Self.correctionIssue("This recovered item isn’t available to move.") }
        guard let destination = entries.firstIndex(where:{ $0["id"] as? String == destinationID }),
              let day = entries[destination]["date"] as? String, Self.validDay(day),
              var target = entries[destination]["blocks"] as? [Entry],
              !target.contains(where:{ $0["id"] as? String == blockID })
        else { throw Self.correctionIssue("Choose another dated entry in this import.") }

        var block = blocks.remove(at:index)
        block["recoveryPlaced"] = true
        if let page = anchor.page, index > 0, Self.plain(blocks[index-1],text:"Page \(page)"),
           let labelID = blocks[index-1]["id"] as? String, generatedLabels[labelID] == nil {
            let saved = (entries[source]["bookmarks"] as? [Entry] ?? []).flatMap { $0["segments"] as? [Entry] ?? [] }
            if !saved.contains(where:{ $0["fieldId"] as? String == labelID }) { blocks.remove(at:index-1) }
        }
        let empty = { () -> Entry in ["id":UUID().uuidString,"type":"text","text":""] }
        if let last = target.last, last["type"] as? String == "text", last["table"] == nil, last["text"] as? String == "" {
            target.insert(block,at:target.count-1)
        } else {
            target.append(block)
            target.append(empty())
        }
        entries[destination]["blocks"] = target
        let retire = entries[source]["date"] as? String == "" &&
            Set(entries[source].keys).isSubset(of:["id","date","title","blocks"]) &&
            blocks.count <= 1 && blocks.allSatisfy { Self.plain($0,text:"") }
        if retire { entries.remove(at:source) }
        else { entries[source]["blocks"] = blocks.isEmpty ? [empty()] : blocks }
        review.annotations = review.annotations?.map { item in
            guard item.entryID == entryID && item.blockID == blockID else { return item }
            return .init(kind:item.kind,entryID:destinationID,blockID:blockID,date:day,
                         page:item.page,src:item.src,mediaType:item.mediaType,name:item.name)
        }
        refreshCorrectionSummary()
    }

    // Counts and destination hints describe the pending import. Keep the source
    // inventory and verification results intact when only placement changed.
    private mutating func refreshCorrectionSummary() {
        var counts = review.stats
        counts["entries"] = entries.count
        let warnings = review.warnings.filter { text in
            if text.hasPrefix("Some titles contain a month and day") || text.hasPrefix("Entries with incomplete date headings") {
                return review.annotations?.contains(where:{ $0.kind == "undated" }) != false
            }
            for group in Self.recoveryGroups.keys where text.contains("undated " + group + " entry") ||
                text.hasPrefix("Charts whose position") && text.contains(group) {
                return entries.contains { $0["title"] as? String == group }
            }
            return true
        }
        review = JournalImportReview(sourceName:review.sourceName,stats:counts,warnings:warnings,
            limitations:review.limitations,coverage:review.coverage,checks:review.checks,annotations:review.annotations)
    }
}
