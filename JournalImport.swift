import Foundation
import CryptoKit

struct JournalImportReview: Codable {
    let sourceName: String
    let stats: [String: Int]
    let warnings, limitations: [String]
    let coverage: [String: Int]
    var checks: [String]? = nil

    struct Annotation: Codable, Equatable {
        let kind, entryID: String
        var blockID: String? = nil
        var date: String
        var page: Int? = nil
        var src, mediaType, name: String?
    }

    // nil identifies a report from before entry and block anchors were saved.
    var annotations: [Annotation]? = nil

    private typealias Record = JournalImport.Entry

    // Build from the final blocks after Pages recovery. Only references and media
    // metadata go into the report, never the body, drawing labels or chart data.
    mutating func annotate(_ entries: [JournalImport.Entry], recovery: ImportDiagrams.Recovery? = nil) {
        let missing = Dictionary(grouping:recovery?.missing ?? [], by: \.entryID)
        var result = [Annotation]()
        for entry in entries {
            guard let id = entry["id"] as? String, let date = entry["date"] as? String else { continue }
            let group = date.isEmpty ? entry["title"] as? String ?? "" : ""
            let clips = group == "Recovered media" && coverage["recoveredMedia",default:0] > 0
            if date.isEmpty && !["Recovered media","Recovered pages","Recovered charts","Recovered drawings"].contains(group) {
                result.append(Annotation(kind:"undated", entryID:id, date:date))
            }
            if entry["reviewHeading"] as? Bool == true {
                result.append(Annotation(kind:"reviewHeading",entryID:id,date:date))
            }
            for marker in missing[id] ?? [] {
                result.append(Annotation(kind:"missingDrawing", entryID:id, blockID:marker.blockID, date:date))
            }
            for block in entry["blocks"] as? [Record] ?? [] {
                guard let blockID = block["id"] as? String else { continue }
                if let src = block["preview"] as? String, block["type"] as? String == "chart" {
                    let page = block["previewPage"] as? Int
                    let capture = recovery?.images[src]
                    guard page != nil || capture != nil || (recovery == nil && stats["charts",default:0] > 0) else { continue }
                    result.append(Annotation(kind:page == nil ? "chart" : "sourcePage", entryID:id, blockID:blockID,
                                             date:date, page:page ?? capture?.page, src:src, mediaType:"image"))
                }
                guard block["type"] as? String == "media" else { continue }
                for item in block["items"] as? [Record] ?? [] {
                    guard let src = item["src"] as? String, let type = item["type"] as? String else { continue }
                    let name = item["name"] as? String
                    var kind: String, page: Int?
                    if clips && (type == "audio" || type == "video") { kind = "recoveredMedia" }
                    else if let capture = recovery?.images[src] { kind = capture.kind; page = capture.page }
                    else if recovery == nil, type == "image", let name {
                        // Legacy reports predate anchors. Only recognize generated
                        // captions corroborated by this document's inventory.
                        let prefix = "Original Pages page "
                        if name.hasPrefix(prefix), stats["sourcePagesRecovered",default:0] > 0,
                           let number = Int(name.dropFirst(prefix.count)), number > 0 {
                            kind = "sourcePage"; page = number
                        } else if name == "Diagram", stats["diagrams",default:0] > 0 { kind = "diagram" }
                        else if name == "Chart", stats["charts",default:0] > 0 { kind = "chart" }
                        else { continue }
                    } else { continue }
                    result.append(Annotation(kind:kind, entryID:id, blockID:blockID, date:date,
                                             page:page, src:src, mediaType:type, name:name))
                }
            }
        }
        annotations = result
    }

    func resolvingAnnotations(in entries: [JournalImport.Entry]) -> JournalImportReview {
        var report = self
        guard let annotations else {
            if stats["matchedHeadings"] == nil { report.annotate(entries) }
            return report
        }
        // Restore assigns fresh attachment names. Resolve from live block IDs,
        // so deleting a clip never resurrects an orphaned file via a stale path.
        let targets = Set(annotations.map(\.entryID))
        var dates = [String:String]()
        var blocks = [String:[String:Record]]()
        for entry in entries {
            guard let id = entry["id"] as? String, targets.contains(id) else { continue }
            dates[id] = entry["date"] as? String
            for block in entry["blocks"] as? [Record] ?? [] {
                guard let key = block["id"] as? String else { continue }
                blocks[id,default:[:]][key] = block
            }
        }
        report.annotations = annotations.compactMap { saved -> Annotation? in
            var item = saved
            item.date = dates[saved.entryID] ?? item.date
            if item.kind == "undated" && !item.date.isEmpty { return nil }
            if item.kind == "reviewHeading" && dates[saved.entryID] == nil { return nil }
            item.src = nil
            guard let key = saved.blockID, let block = blocks[saved.entryID]?[key] else { return item }
            if block["type"] as? String == "chart", saved.mediaType == "image" {
                item.src = block["preview"] as? String
            } else if block["type"] as? String == "media" {
                let matches = (block["items"] as? [Record] ?? []).filter {
                    $0["type"] as? String == saved.mediaType && $0["name"] as? String == saved.name
                }
                if matches.count == 1 { item.src = matches[0]["src"] as? String }
            }
            return item
        }
        return report
    }

    // A nearby image isn't proof of a match. Keep separate jump targets
    // for the unmatched marker and every preview from the same entry.
    var annotationGroups: [[Annotation]] {
        func drawingPreview(_ item:Annotation) -> Bool {
            (item.kind == "sourcePage" || (item.kind == "diagram" && !item.date.isEmpty)) &&
                item.src?.isEmpty == false && item.mediaType == "image"
        }
        let all = annotations ?? []
        let drawings = Dictionary(grouping:all.filter { $0.kind == "missingDrawing" && !$0.entryID.isEmpty }, by: \.entryID)
        let previews = Dictionary(grouping:all.filter(drawingPreview), by: \.entryID)
        var groups = all.filter { $0.kind == "recoveredMedia" }.map { [$0] }
        var grouped = Set<String>()
        for item in all where item.kind != "recoveredMedia" {
            if item.kind == "missingDrawing" || drawingPreview(item),
               let warnings = drawings[item.entryID], let images = previews[item.entryID] {
                if grouped.insert(item.entryID).inserted { groups.append(warnings + images) }
            } else {
                groups.append([item])
            }
        }
        return groups
    }

    var countSummary: String {
        [("entries", "entry", "entries"), ("paragraphs", "paragraph", "paragraphs"),
         ("photos", "photo", "photos"), ("videos", "video", "videos"), ("audio", "audio file", "audio files"),
         ("tables", "table", "tables"), ("charts", "chart", "charts"), ("diagrams", "diagram", "diagrams"),
         ("sourcePagesRecovered", "source page", "source pages"),
         ("highlights", "saved highlight", "saved highlights"), ("revisits", "open revisit", "open revisits")]
            .compactMap { key, one, many -> String? in
                guard let count = stats[key], count > 0 else { return nil }
                return "\(count) \(count == 1 ? one : many)"
            }.joined(separator: ", ")
    }

    var summarySections: [(String, String)] {
        func has(_ keys: String...) -> Bool { keys.contains { coverage[$0,default:0] > 0 } }
        let count = stats["entries",default:0]
        let heading = count == 1 ? "1 entry" : "\(count) entries"
        let textRisk = has("unreadText", "unmappedText", "subdocuments", "symbols")
        var status = "Open Details for the full report."
        if textRisk { status = "Some text may be missing. Compare the original before switching." }
        else if limitations.contains(where:{ $0.contains("main body text differs") }) {
            status = "The Word export differs from Pages. Compare the text before switching."
        } else if stats["newTextMatched"] == 1 { status = "The new paragraphs match the end of the Pages document." }
        else if stats["pagesBodyMatched"] == 1 { status = "Main text matched the Pages export. Check entry titles separately." }
        else if sourceName.lowercased().hasSuffix(".pages") { status = "Couldn’t verify the original Pages text. Check it before switching." }
        else if stats["verifiedTextCharacters"] != nil { status = "Converted text checked. Review dates and titles separately." }

        var actions = [String](), notes = [String]()
        // Incremental imports can have fewer warning rows than the source document.
        let drawingRows = annotations?.count { $0.kind == "missingDrawing" } ?? 0
        let fallbacks = stats["drawingFallbacks",default:0]
        if (drawingRows == 0 || drawingRows < fallbacks),
           let item = warnings.first(where: { $0.hasPrefix("Word drawing placeholders left empty") }) {
            let date = item.components(separatedBy:"Check the original for ").last ?? ""
            let when = date.range(of:"^[0-9]{4}-[0-9]{2}-[0-9]{2}",options:.regularExpression) != nil
                ? " for " + String(date.prefix(10)) : ""
            actions.append("Check drawings\(when) against the original.")
        } else if has("unknownGraphics","shapeAppearance") || max(coverage["emptyDrawings",default:0], fallbacks) > drawingRows {
            actions.append("Check drawings against the original.")
        }
        if has("missingMedia","unsupportedMedia","unsupportedClips","unresolvedMedia","externalMedia","storyMedia","emptyCharts","emptySeries")
            || warnings.contains(where: { $0.hasPrefix("Pages reports") || $0.contains("could not be rendered") || $0.contains("could not be captured") }) {
            actions.append("Check for missing media or charts in Details.")
        }
        if has("unlinkedParts") {
            let workbook = warnings.contains { $0.contains("files missing from the import (1 XLSX)") }
            actions.append(workbook ? "Check the original for an Excel workbook left out of the import." : "Check Details for files left out of the import.")
        }
        if warnings.contains(where: { $0.hasPrefix("No full date") }) {
            actions.append("No dated headings found. The importer used today’s date.")
        } else if annotations == nil && (has("incompleteHeadings") || warnings.contains(where: { $0.hasPrefix("Some titles") })) {
            actions.append("Review entry dates. Some headings couldn’t be dated.")
        }
        if has("unmappedRanges","unclosedBookmarks","unreadHighlights") { actions.append("Check saved highlights and bookmarks.") }
        let excluded = [("comments","comments"),("headers","headers"),("footers","footers"),("footnotes","footnotes"),
                        ("endnotes","endnotes"),("chartWorkbooks","Excel chart data files")].compactMap { has($0.0) ? $0.1 : nil }
        if !excluded.isEmpty { notes.append("Keep the original for " + excluded.formatted(.list(type:.and)) + ".") }
        if has("recoveredMedia") && annotations?.contains(where:{ $0.kind == "recoveredMedia" }) != true { notes.append("Find moved clips in Recovered media.") }
        let hasPageImages = annotations?.contains(where:{ $0.kind == "sourcePage" }) == true
        for warning in warnings where !hasPageImages && warning.contains("saved in full") {
            if let match = warning.range(of:"^Pages? [0-9]+(, [0-9]+)*",options:.regularExpression) {
                let pages = String(warning[match])
                if pages.count < 40 { notes.append(pages + (pages.hasPrefix("Pages ") ? " are saved as images." : " is saved as an image.")) }
            }
        }
        if has("listItems") { notes.append("Some list markers were dropped.") }
        if has("nestedTables","plainLinks","unresolvedLinks","unknownElements") { notes.append("See Details for other conversion changes.") }
        if actions.isEmpty && notes.isEmpty && !warnings.isEmpty && (annotations ?? []).isEmpty { actions.append("Open Details to review skipped or changed items.") }
        var result = [(heading, status)]
        if !actions.isEmpty {
            if actions.count > 3 { actions = Array(actions.prefix(2)) + ["Open Details for the remaining issues."] }
            result.append(("Worth checking", actions.map { "• " + $0 }.joined(separator:"\n")))
        }
        if !notes.isEmpty { result.append(("Good to know",notes.joined(separator:" "))) }
        return result
    }

    var sections: [(String, String)] {
        let content = stats["pagesBodyMatched"] == 1
            ? countSummary + "\n\nPages body text matched the Word export after whitespace normalization."
            : countSummary
        var sections = [("Imported content", content)]
        var completed = checks ?? []
        if let count = stats["verifiedTextCharacters"], count > 0 {
            completed.append("Traced \(count.formatted()) non-whitespace characters to converted fields before diagram recovery. This check excludes dated headings.")
        }
        if !completed.isEmpty {
            sections.append(("Checks completed", completed.joined(separator: "\n\n")))
        }
        sections.append(("Skipped or changed", warnings.isEmpty ? "The importer reported no changes or omissions." : warnings.joined(separator: "\n\n")))
        sections.append(("What to check in the original", limitations.joined(separator: "\n\n")))
        return sections
    }
}

struct JournalImport {
    typealias Entry = [String: Any]
    let scratch: URL
    var entries: [Entry]
    var review: JournalImportReview
    var stats: [String: Int] { review.stats }
    let fingerprint: String
    var generatedLabels: [String:String] = [:]
    var attachments: URL { scratch.appendingPathComponent("attachments") }
    private static func issue(_ message: String) -> NSError {
        NSError(domain: "Virtue.Import", code: 1, userInfo: [NSLocalizedDescriptionKey: message])
    }

    private static func fileDigest(_ url: URL, cancelled: () -> Bool = { false }) throws -> Data {
        let handle = try FileHandle(forReadingFrom: url)
        defer { try? handle.close() }
        var hash = SHA256()
        while let chunk = try handle.read(upToCount: 1 << 20), !chunk.isEmpty {
            if cancelled() { throw CancellationError() }
            hash.update(data: chunk)
        }
        return Data(hash.finalize())
    }

    private static func digest(_ url: URL) throws -> String {
        let keys: Set<URLResourceKey> = [.isRegularFileKey, .isDirectoryKey, .isSymbolicLinkKey]
        let values = try url.resourceValues(forKeys: keys)
        guard values.isSymbolicLink != true else { throw issue("Choose the document itself to import it.") }
        if values.isRegularFile == true { return try fileDigest(url).base64EncodedString() }
        guard values.isDirectory == true else { throw issue("The selected file is not a Pages or Word document.") }
        var hash = SHA256()
        func add(_ directory: URL) throws {
            for item in try FileManager.default.contentsOfDirectory(at: directory, includingPropertiesForKeys: Array(keys)).sorted(by: { $0.path < $1.path }) {
                let info = try item.resourceValues(forKeys: keys)
                guard info.isSymbolicLink != true else { throw issue("The document package contains a symbolic link. Export a fresh Word copy to import it.") }
                if info.isDirectory == true { try add(item) }
                else if info.isRegularFile == true {
                    hash.update(data: Data(item.path.dropFirst(url.path.count + 1).utf8))
                    hash.update(data: Data([0]))
                    hash.update(data: try fileDigest(item))
                } else { throw issue("Unsupported file inside the document package.") }
            }
        }
        try add(url)
        return Data(hash.finalize()).base64EncodedString()
    }

    enum Step: String {
        case prepare = "Prepare a private copy"
        case pages = "Export from Pages"
        case read = "Read entries and attachments"
        case verify = "Check for missing content"
        case compare = "Match existing entries"
        case save = "Save entries and attachments"
        case cleanup = "Remove temporary files"
    }
    typealias Report = (Step, String) -> Void

    static func prepare(_ source: URL, parser: URL, scratchParent: URL,
                        report: @escaping Report = { _,_ in }, cancelled: @escaping () -> Bool = { false }) throws -> JournalImport {
        func check() throws { if cancelled() { throw CancellationError() } }
        try check()
        let ext = source.pathExtension.lowercased()
        guard ["pages", "docx"].contains(ext) else { throw issue("Choose a .pages or .docx file.") }
        let scratch = scratchParent.appendingPathComponent("VirtueImport-" + UUID().uuidString, isDirectory: true)
        try FileManager.default.createDirectory(at: scratch, withIntermediateDirectories: false, attributes: [.posixPermissions: 0o700])
        do {
            let snapshot = scratch.appendingPathComponent("Selected." + ext)
            report(.prepare, "Copying the document")
            try FileManager.default.copyItem(at: source, to: snapshot)
            try check()
            let hash = try digest(snapshot)
            try check()
            let input: URL
            if ext == "pages" {
                report(.pages, "Opening a copy in Pages")
                input = try PagesExport.convert(snapshot, in:scratch, progress:{ report(.pages, $0) }, cancelled:cancelled)
            } else { input = try PagesExport.wordDocument(at:snapshot) }
            try check()
            report(.read, "Reading entries and attachments")
            let media = scratch.appendingPathComponent("attachments")
            let result = scratch.appendingPathComponent("result.json")
            let errors = scratch.appendingPathComponent("import.log")
            try Data().write(to: result); try Data().write(to: errors)
            let output = try FileHandle(forWritingTo: result)
            let log = try FileHandle(forWritingTo: errors)
            defer { try? output.close(); try? log.close() }
            let p = Process()
            p.executableURL = URL(fileURLWithPath: "/usr/bin/python3")
            p.arguments = ["-I", parser.path, input.path, media.path, "--title", source.deletingPathExtension().lastPathComponent]
            if ext == "pages" { p.arguments?.append(contentsOf: ["--preserve-diagrams", "--pages-export-media"]) }
            let counter = scratch.appendingPathComponent("paragraph-count")
            p.arguments?.append(contentsOf:["--progress",counter.path])
            p.standardOutput = output
            p.standardError = log
            let done = DispatchSemaphore(value:0)
            p.terminationHandler = { _ in done.signal() }
            try p.run()
            var previous = 0
            while done.wait(timeout:.now() + 0.2) == .timedOut {
                if cancelled() {
                    if p.isRunning { p.terminate() }
                    break
                }
                if let text = try? String(contentsOf:counter,encoding:.utf8), let count = Int(text), count > previous {
                    previous = count
                    report(.read, "Read " + count.formatted() + " paragraphs")
                }
            }
            p.waitUntilExit()
            try check()
            guard p.terminationStatus == 0 else {
                let message = (try? String(contentsOf: errors, encoding: .utf8))?.trimmingCharacters(in: .whitespacesAndNewlines)
                throw issue(message?.isEmpty == false ? String(message!.prefix(600)) : "The document could not be read.")
            }
            guard let object = try JSONSerialization.jsonObject(with: Data(contentsOf: result)) as? [String: Any],
                  let entries = object["entries"] as? [Entry],
                  let notes = object["warnings"] as? [String], let counts = object["stats"] as? [String: Int] else {
                throw issue("Virtue could not read the import preview.")
            }
            try check()
            report(.verify, "Checking " + entries.count.formatted() + (entries.count == 1 ? " entry" : " entries"))
            var warnings = notes, imported = entries, stats = counts
            var limitations = object["limitations"] as? [String] ?? []
            var recovery = ImportDiagrams.Recovery()
            if ext == "pages" {
                recovery = ImportDiagrams.restore(in: scratch, markers: object["diagrams"] as? [Entry] ?? [],
                                       entries: &imported, warnings: &warnings, stats: &stats,
                                       sourceGeometry: object["sourceGeometry"] as? [Entry] ?? [])
                PagesExport.reviewInventory(in: scratch, stats: stats, warnings: &warnings, limitations: &limitations)
                limitations.append("Pages can omit content when exporting to Word. Compare movies, audio and annotations with the original Pages document.")
            }
            try check()
            guard !imported.isEmpty else { throw issue("No editable text or recoverable charts were found in this document.") }
            stats["entries"] = imported.count
            limitations.append("Compare the original document with the imported entries to check wording, layout and formatting. These checks cannot confirm that every detail was preserved.")
            var coverage = object["coverage"] as? [String: Int] ?? [:]
            if let recovered = stats["recoveredEmptyDrawings"], let total = coverage["emptyDrawings"] {
                let remaining = max(0, total - recovered)
                coverage["emptyDrawings"] = remaining
                let prefix = "Word drawings or objects with no readable text, media or links"
                warnings.removeAll { $0.hasPrefix(prefix) }
                if remaining > 0 { warnings.append(prefix + " (\(remaining)).") }
            }
            if let placed = stats["clipsPlaced"] {
                coverage["recoveredMedia"] = max(0, coverage["recoveredMedia",default:0] - placed)
            }
            var review = JournalImportReview(sourceName: source.lastPathComponent, stats: stats, warnings: warnings,
                                             limitations: limitations, coverage: coverage)
            review.annotate(imported, recovery:recovery)
            // Keep the review anchored by ID without duplicating entry text.
            for i in imported.indices where imported[i]["reviewHeading"] != nil {
                imported[i].removeValue(forKey:"reviewHeading")
            }
            return JournalImport(scratch: scratch, entries: imported, review: review, fingerprint: hash,
                                 generatedLabels:object["generatedLabels"] as? [String:String] ?? [:])
        } catch {
            try? FileManager.default.removeItem(at: scratch)
            throw error
        }
    }

    struct Heading: Hashable {
        let date, title: String
        init(_ entry: Entry) throws {
            guard let day = entry["date"] as? String, let name = entry["title"] as? String,
                  day.range(of:"^[0-9]{4}-[0-9]{2}-[0-9]{2}$", options:.regularExpression) != nil,
                  (try? Date(day,strategy:.iso8601.year().month().day())) != nil else {
                throw issue("An entry has no reliable date. Check the headings before updating this journal.")
            }
            date = day
            title = name.split(whereSeparator: { $0.isWhitespace }).joined(separator:" ").lowercased()
        }
    }

    var originalHeadings: Set<Heading>? = nil
    var requiredMedia: Set<String>? = nil

    // Reconcile the original dated headings, not generated entry or attachment IDs.
    // A revised Pages export never overwrites edits made in Virtue.
    func additions(to current: [Entry]) throws -> JournalImport {
        let original = try Set(current.map(Heading.init))
        guard let last = original.map(\.date).max(), original.count == current.count else {
            throw Self.issue("Choose a journal with an existing import and unique dated headings.")
        }
        var seen = Set<Heading>(), added = [Entry]()
        for entry in entries {
            let key = try Heading(entry)
            guard seen.insert(key).inserted else { throw Self.issue("Two headings have the same title and date. The update was stopped to avoid duplicates.") }
            if original.contains(key) { continue }
            guard key.date > last else {
                throw Self.issue("An earlier heading changed or was added. Review the original before importing new entries.")
            }
            added.append(entry)
        }
        guard original.isSubset(of:seen) else { throw Self.issue("Some existing headings are missing from the selected document. Check which journal is open.") }
        guard !added.isEmpty else { throw Self.issue("There are no newer entries in this document.") }

        var counts = ["entries":added.count, "matchedHeadings":original.count]
        var media = Set<String>(), tables = Set<String>()
        func include(_ path: String) throws {
            let file = (path as NSString).lastPathComponent
            guard !file.isEmpty, file != ".", file != "..", path == "../media/" + file else {
                throw Self.issue("An imported attachment path is invalid.")
            }
            media.insert(file)
        }
        for entry in added {
            for mark in entry["bookmarks"] as? [Entry] ?? [] {
                counts[mark["kind"] as? String == "revisit" ? "revisits" : "highlights", default:0] += 1
            }
            guard let blocks = entry["blocks"] as? [Entry], !blocks.isEmpty else { throw Self.issue("A new entry has no content.") }
            for block in blocks {
                if let id = (block["table"] as? Entry)?["id"] as? String { tables.insert(id) }
                switch block["type"] as? String {
                case "text": counts["paragraphs",default:0] += 1
                case "chart":
                    counts["charts",default:0] += 1
                    if let path = block["preview"] as? String { try include(path) }
                case "media":
                    for item in block["items"] as? [Entry] ?? [] {
                        guard let path = item["src"] as? String else { throw Self.issue("A new attachment is missing.") }
                        try include(path)
                        let kind = item["type"] as? String
                        counts[kind == "video" ? "videos" : kind == "audio" ? "audio" : "photos",default:0] += 1
                    }
                default: throw Self.issue("The new entry contains an unsupported block.")
                }
            }
        }
        counts["tables"] = tables.count
        counts["pagesBodyMatched"] = stats["pagesBodyMatched"]
        var checks = ["Matched \(original.count) existing headings by date and title. Earlier entries and their attachments stay unchanged."]
        if added.count == 1, let lastID = entries.last?["id"] as? String, added[0]["id"] as? String == lastID,
           let baseline = try? String(contentsOf:scratch.appendingPathComponent("pages-body.utf8"),encoding:.utf8),
           let blocks = added[0]["blocks"] as? [Entry] {
            func normalized(_ s:String) -> String {
                s.precomposedStringWithCanonicalMapping.filter { !$0.isWhitespace && $0 != "\u{fffc}" }
            }
            let text = normalized(blocks.filter { $0["table"] == nil }.compactMap { $0["text"] as? String }.joined())
            if !text.isEmpty && normalized(baseline).hasSuffix(text) {
                counts["newTextMatched"] = 1
                checks.append("The imported paragraphs match the end of the Pages document after ignoring whitespace and object markers.")
            }
        }
        checks += review.checks ?? []
        let addedIDs = Set(added.compactMap { $0["id"] as? String })
        let annotations = review.annotations?.filter { addedIDs.contains($0.entryID) }
        let summary = JournalImportReview(sourceName:review.sourceName, stats:counts, warnings:review.warnings,
            limitations:["Warnings and limitations refer to the entire source document. This update imports only new entries."] + review.limitations,
            coverage:review.coverage, checks:checks, annotations:annotations)
        return JournalImport(scratch:scratch, entries:added, review:summary, fingerprint:fingerprint,
                             originalHeadings:original, requiredMedia:media)
    }

    func discard() { try? FileManager.default.removeItem(at: scratch) }

    func commit(journal: URL, mediaDirectory: URL) throws -> [Entry] {
        var current = [Entry]()
        if FileManager.default.fileExists(atPath:journal.path) {
            guard let saved = try JSONSerialization.jsonObject(with:Data(contentsOf:journal)) as? [Entry] else {
                throw Self.issue("The current journal could not be read.")
            }
            current = saved
        }
        if current.contains(where: { $0["importFingerprint"] as? String == fingerprint }) {
            throw Self.issue("This exact document has already been imported.")
        }
        if let originalHeadings {
            guard current.count == originalHeadings.count, try Set(current.map(Heading.init)) == originalHeadings else {
                throw Self.issue("The journal changed after preview. Check the updated journal and retry.")
            }
        }
        return try save(addingTo:current, mediaDirectory:mediaDirectory) { data in
            try data.write(to:journal,options:.atomic)
        }
    }

    func commitAsNew(mediaDirectory: URL, publish: (Data) throws -> Void) throws {
        guard originalHeadings == nil else { throw Self.issue("An update requires the original journal.") }
        _ = try save(addingTo:[], mediaDirectory:mediaDirectory, publish:publish)
    }

    private func save(addingTo current: [Entry], mediaDirectory: URL, publish: (Data) throws -> Void) throws -> [Entry] {
        var incoming = entries
        incoming[0]["importFingerprint"] = fingerprint
        incoming[0]["importedAt"] = Date().timeIntervalSince1970
        incoming[0]["importReview"] = try JSONSerialization.jsonObject(with: JSONEncoder().encode(review))
        let all = incoming + current
        let data = try JSONSerialization.data(withJSONObject: all)
        let files = FileManager.default
        let staged = mediaDirectory.appendingPathComponent(".import-" + UUID().uuidString)
        // Stage on the destination volume so a partial cross-volume copy never becomes a journal attachment.
        defer { try? files.removeItem(at: staged) }
        if let requiredMedia {
            try files.createDirectory(at:staged, withIntermediateDirectories:false, attributes:[.posixPermissions:0o700])
            for filename in requiredMedia {
                let source = attachments.appendingPathComponent(filename)
                let values = try source.resourceValues(forKeys:[.isSymbolicLinkKey,.isRegularFileKey])
                guard values.isRegularFile == true, values.isSymbolicLink != true else { throw Self.issue("An attachment is unavailable.") }
                try files.copyItem(at:source, to:staged.appendingPathComponent(filename))
            }
        } else {
            try files.copyItem(at: attachments, to: staged)
        }
        var copied = [URL]()
        do {
            for file in try files.contentsOfDirectory(at: staged, includingPropertiesForKeys: nil) {
                let dest = mediaDirectory.appendingPathComponent(file.lastPathComponent)
                try files.moveItem(at: file, to: dest)
                copied.append(dest)
            }
            try publish(data)
        } catch {
            for file in copied { try? FileManager.default.removeItem(at: file) }
            throw error
        }
        return all
    }
}

// Compare only fields produced by the importer. IDs and attachment filenames are
// generated afresh on every export, even when nothing in the source changed.
extension JournalImport {
    struct Comparison {
        var matched = 0, extra = 0, files = 0
        var lists = [String]()
        var missing = [String](), text = [String](), layout = [String](), media = [String](), marks = [String]()
        let total: Int
        let sameSource: Bool
        var headline: String {
            matched == total ? "Saved entries match the fresh import" : "Some entries need review"
        }
        var sections: [(String, String)] {
            let source = sameSource ? "The source file matches a recorded import." :
                "This file differs from the recorded source or there is no source record. Changes since import can explain differences."
            var sections = [("Saved journal", "\(matched) of \(total) entries matched. " + (files == 1 ? "Compared one attachment by content." : "Compared \(files) attachments by content.") + "\n\n" + source)]
            for (name, days) in [("Date or title missing or changed",missing), ("Paragraph or cell text differs",text),
                                  ("List markers differ",lists), ("Formatting, time, tables, charts or links differ",layout),
                                  ("Attachments changed or unavailable",media), ("Highlights or revisits differ",marks)] where !days.isEmpty {
                let dates = Array(Set(days)).sorted()
                sections.append(("\(name) (\(days.count))", dates.joined(separator:", ")))
            }
            if extra > 0 {
                sections.append(("Other saved entries (\(extra))", "These had no corresponding heading in the fresh import. They may be later writing or renamed entries."))
            }
            sections.append(("What this verifies", "This compares dates, titles, paragraphs, tables, charts, inline attachments and saved marks. The same content can be missing from both exports. Check the warnings below and keep the original document."))
            return sections
        }
    }

    private struct ImportKey: Hashable {
        let date, title: String
        init(_ entry: Entry) {
            date = entry["date"] as? String ?? ""
            title = entry["title"] as? String ?? ""
        }
    }

    private struct Snapshot {
        var paragraphs = [String]()
        var labels = [Int:String]()
        var bullets = [Int:Int]()
        var layout = [Entry]()
        var marks = [Entry]()
        var paths = [String]()
        init(_ entry: Entry, generatedLabels: [String:String] = [:]) {
            var tables = [String:Int](), fields = ["title":-1]
            layout.append(entry.filter { ["titleRuns","writtenAt"].contains($0.key) })
            for var block in entry["blocks"] as? [Entry] ?? [] {
                if let id = block.removeValue(forKey:"id") as? String {
                    fields[id] = layout.count
                    if let label = generatedLabels[id] { labels[paragraphs.count] = label }
                }
                if let depth = block.removeValue(forKey:"bulletDepth") as? Int { bullets[layout.count] = depth }
                if let text = block.removeValue(forKey:"text") as? String { paragraphs.append(text) }
                if var table = block["table"] as? Entry, let id = table["id"] as? String {
                    if tables[id] == nil { tables[id] = tables.count }
                    table["id"] = tables[id]
                    block["table"] = table
                }
                if let path = block.removeValue(forKey:"preview") as? String {
                    block["preview"] = paths.count
                    paths.append(path)
                }
                if let items = block["items"] as? [Entry] {
                    block["items"] = items.map { item -> Entry in
                        paths.append(item["src"] as? String ?? "")
                        return item.filter { ["type","href"].contains($0.key) }
                    }
                }
                layout.append(block)
            }
            for mark in entry["bookmarks"] as? [Entry] ?? [] {
                let segments = (mark["segments"] as? [Entry] ?? []).map { item -> Entry in
                    var segment = item
                    segment["fieldId"] = fields[item["fieldId"] as? String ?? ""] ?? -2
                    return segment
                }
                marks.append(["kind":mark["kind"] as? String ?? "highlight", "segments":segments])
            }
        }
    }

    func compare(to saved: [Entry], mediaDirectory: URL, cancelled: () -> Bool = { false }) throws -> Comparison {
        var result = Comparison(total:entries.count, sameSource:saved.contains { $0["importFingerprint"] as? String == fingerprint })
        var remaining = Dictionary(grouping:saved, by:ImportKey.init)
        var digests = [URL:Data]()
        func digest(_ path:String, in folder: URL) throws -> Data? {
            let name = (path as NSString).lastPathComponent
            guard !name.isEmpty, name != ".", name != "..", !name.contains("\0"), path == "../media/" + name else { return nil }
            let url = folder.appendingPathComponent(name)
            if let cached = digests[url] { return cached }
            guard (try? folder.resourceValues(forKeys:[.isSymbolicLinkKey]))?.isSymbolicLink == false,
                  let values = try? url.resourceValues(forKeys:[.isRegularFileKey,.isSymbolicLinkKey]),
                  values.isRegularFile == true, values.isSymbolicLink == false else { return nil }
            do {
                let hash = try Self.fileDigest(url, cancelled:cancelled)
                digests[url] = hash
                return hash
            } catch is CancellationError { throw CancellationError() }
              catch { return nil }
        }
        for entry in entries {
            if cancelled() { throw CancellationError() }
            let key = ImportKey(entry)
            let day = key.date.range(of:"^[0-9]{4}-[0-9]{2}-[0-9]{2}$",options:.regularExpression) == nil ? "Undated" : key.date
            guard let choices = remaining[key], !choices.isEmpty else { result.missing.append(day); continue }
            let expected = Snapshot(entry, generatedLabels:generatedLabels)
            let index = choices.count == 1 ? 0 : choices.firstIndex { Snapshot($0).paragraphs == expected.paragraphs } ?? 0
            let found = Snapshot(choices[index])
            remaining[key]?.remove(at:index)
            var equal = true
            // Only strip a prefix created by this export. Digits typed by the author
            // must always count as a text change.
            var changedLists = expected.bullets != found.bullets
            var changedText = expected.paragraphs.count != found.paragraphs.count
            for (i,pair) in zip(expected.paragraphs,found.paragraphs).enumerated() where pair.0 != pair.1 {
                if let label = expected.labels[i], pair.0 == label + pair.1 { changedLists = true }
                else { changedText = true }
            }
            if changedText { result.text.append(day); equal = false }
            if changedLists { result.lists.append(day); equal = false }
            if !(expected.layout as NSArray).isEqual(to:found.layout) { result.layout.append(day); equal = false }
            if !(expected.marks as NSArray).isEqual(to:found.marks) { result.marks.append(day); equal = false }
            var filesEqual = expected.paths.count == found.paths.count
            for (a,b) in zip(expected.paths,found.paths) {
                guard let original = try digest(a,in:attachments), let copy = try digest(b,in:mediaDirectory) else {
                    filesEqual = false
                    continue
                }
                result.files += 1
                if original != copy { filesEqual = false }
            }
            if !filesEqual { result.media.append(day); equal = false }
            if equal { result.matched += 1 }
        }
        result.extra = remaining.values.reduce(0) { $0 + $1.count }
        return result
    }
}
