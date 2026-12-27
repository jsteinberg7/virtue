import Foundation

@main
struct ImportCheck {
    static func main() throws {
        let files = FileManager.default
        let directory = files.temporaryDirectory.appendingPathComponent("virtue-import-test-" + UUID().uuidString)
        defer { try? files.removeItem(at:directory) }
        let word = directory.appendingPathComponent("word")
        let media = directory.appendingPathComponent("library/media")
        let scratch = directory.appendingPathComponent("private-scratch")
        let rels = word.appendingPathComponent("_rels")
        let photos = word.appendingPathComponent("media")
        for url in [rels,photos,media,scratch] {
            try files.createDirectory(at:url,withIntermediateDirectories:true,attributes:[.posixPermissions:0o700])
        }
        let review = JournalImportReview(sourceName:"Fixture.pages", stats:["entries":325,"pagesBodyMatched":1],
            warnings:["Word drawing placeholders left empty because no Pages image matched (1). Check the original for 2024-01-09."],
            limitations:["Formatting may differ in 18,107 text runs."],
            coverage:["emptyDrawings":1, "recoveredMedia":1, "headers":1, "comments":1, "chartWorkbooks":1])
        let brief = review.summarySections.map { $0.1 }.joined(separator:" ")
        precondition(brief.contains("2024-01-09") && brief.contains("Recovered media") && brief.contains("Excel") && brief.count < 300)
        precondition(!brief.contains("missing drawing") && review.sections.contains { $0.1.contains(review.warnings[0]) })
        precondition(!brief.contains("18,107") && review.sections.contains { $0.1.contains("18,107") })
        var annotated = review
        annotated.annotations = [.init(kind:"missingDrawing",entryID:"fixture",date:"2024-01-09")]
        precondition(!annotated.summarySections.contains { $0.0 == "Worth checking" })
        precondition(annotated.sections.contains { $0.1.contains(review.warnings[0]) })
        let partial = JournalImportReview(sourceName:review.sourceName, stats:["drawingFallbacks":2],
            warnings:review.warnings, limitations:[], coverage:[:], annotations:annotated.annotations)
        precondition(partial.summarySections.contains { $0.1.contains("Check drawings") })
        let separate = JournalImportReview(sourceName:review.sourceName, stats:["drawingFallbacks":1],
            warnings:review.warnings, limitations:[], coverage:["unknownGraphics":1,"missingMedia":1], annotations:annotated.annotations)
        let checks = separate.summarySections.first { $0.0 == "Worth checking" }?.1 ?? ""
        precondition(checks.contains("Check drawings") && checks.contains("missing media") && !checks.contains("2024-01-09"))
        let lost = JournalImportReview(sourceName:"Fixture.pages", stats:review.stats, warnings:[], limitations:[], coverage:["unreadText":1])
        precondition(lost.summarySections[0].1.contains("missing") && !lost.summarySections[0].1.contains("matched"))
        try checkAnnotations(in:directory.appendingPathComponent("review"))
        try checkPagesInventory(in: directory)
        try checkPagesInterruptions(in: directory)
        let xml = """
        <w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"><w:body>
        <w:p><w:r><w:rPr><w:highlight w:val="darkBlue"/></w:rPr><w:t>Harbor</w:t></w:r><w:r><w:t> (Tuesday, February 3rd, 2026, at 9:15 PM):</w:t></w:r></w:p>
        <w:p><w:r><w:t>The tide is un</w:t></w:r>
        <w:r><w:drawing><wp:anchor><wp:wrapSquare wrapText="bothSides"/><a:graphic><a:graphicData><a:blip r:embed="photo"/></a:graphicData></a:graphic></wp:anchor></w:drawing></w:r>
        <w:r><w:rPr><w:highlight w:val="yellow"/></w:rPr><w:t>predictable</w:t></w:r><w:r><w:rPr><w:shd w:fill="00CCFF"/></w:rPr><w:t> today.</w:t></w:r></w:p>
        <w:tbl><w:tr><w:trPr><w:tblHeader/></w:trPr><w:tc><w:tcPr><w:gridSpan w:val="2"/><w:shd w:fill="ABCDEF"/></w:tcPr>
        <w:p><w:r><w:rPr><w:highlight w:val="darkMagenta"/></w:rPr><w:t>Harbor chart</w:t></w:r></w:p></w:tc></w:tr></w:tbl>
        <w:p><w:r><w:t>Harbor log 🌊</w:t><w:br/><w:t xml:space="preserve">  [ToDo] Recheck the tide 🌊 at noon.  </w:t></w:r></w:p>
        </w:body></w:document>
        """
        try Data(xml.utf8).write(to:word.appendingPathComponent("document.xml"))
        try Data(#"<w:footnotes xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:footnote w:id="1"><w:p><w:r><w:t>Synthetic footnote.</w:t></w:r></w:p></w:footnote></w:footnotes>"#.utf8).write(to:word.appendingPathComponent("footnotes.xml"))
        let rel = #"<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="photo" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/photo.png"/></Relationships>"#
        try Data(rel.utf8).write(to:rels.appendingPathComponent("document.xml.rels"))
        let image = Data([137,80,78,71,13,10,26,10,0,0,0,0])
        try image.write(to:photos.appendingPathComponent("photo.png"))
        let doc = directory.appendingPathComponent("fixture.docx")
        let zip = Process()
        zip.executableURL = URL(fileURLWithPath:"/usr/bin/zip")
        zip.currentDirectoryURL = directory
        zip.arguments = ["-q","-r",doc.path,"word"]
        try zip.run(); zip.waitUntilExit(); precondition(zip.terminationStatus == 0)
        let original = try Data(contentsOf:doc)
        let parser = URL(fileURLWithPath:CommandLine.arguments[1]).standardizedFileURL
        var stopped = false
        do {
            _ = try JournalImport.prepare(doc,parser:parser,scratchParent:scratch,report:{ step,_ in
                if step == .read { stopped = true }
            },cancelled:{ stopped })
            fatalError("Canceled parsing must stop before preview")
        } catch is CancellationError {}
        let leftovers = try files.contentsOfDirectory(atPath:scratch.path)
        precondition(leftovers.isEmpty, "Cancel left temporary files")
        var steps = [JournalImport.Step]()
        let prepared = try JournalImport.prepare(doc,parser:parser,scratchParent:scratch,report:{ step,_ in steps.append(step) })
        precondition(steps == [.prepare,.read,.verify])
        do {
            try prepared.commitAsNew(mediaDirectory:media) { data in
                let incoming = try JSONSerialization.jsonObject(with:data) as! [JournalImport.Entry]
                precondition(incoming.count == 1 && incoming[0]["importReview"] != nil)
                throw CocoaError(.fileWriteOutOfSpace)
            }
            fatalError("Failed catalog write incorrectly succeeded")
        } catch let error as CocoaError where error.code == .fileWriteOutOfSpace {}
        let rolledBack = try files.contentsOfDirectory(atPath:media.path)
        precondition(rolledBack.isEmpty,"Unpublished import left media behind")
        defer { prepared.discard() }
        precondition(prepared.scratch.deletingLastPathComponent().standardizedFileURL.path == scratch.standardizedFileURL.path)
        let journal = media.deletingLastPathComponent().appendingPathComponent("entries.json")
        try Data(#"[{"id":"existing","title":"Later entry","date":"2026-08-01","blocks":[{"id":"later","type":"text","text":"The summer was quiet."}]}]"#.utf8).write(to:journal)
        let saved = try prepared.commit(journal:journal,mediaDirectory:media)
        guard saved.count == 2, saved[1]["id"] as? String == "existing", saved[0]["title"] as? String == "Harbor",
              saved[0]["writtenAt"] as? String == "2026-02-03T21:15",
              let blocks = saved[0]["blocks"] as? [[String:Any]], blocks.first?["text"] as? String == "The tide is unpredictable today.",
              let block = blocks.dropFirst().first, block["type"] as? String == "media",
              let items = block["items"] as? [[String:Any]], let path = items.first?["src"] as? String,
              try Data(contentsOf:media.appendingPathComponent(String(path.dropFirst(9)))) == image else {
            fatalError("Import did not preserve the date, original entry or attachment")
        }
        let snapshot = try Data(contentsOf:journal)
        let persisted = try JSONSerialization.jsonObject(with:snapshot) as? [[String:Any]]
        guard let report = persisted?.first?["importReview"] as? [String: Any],
              persisted?.first?["importedAt"] is Double,
              report["sourceName"] as? String == "fixture.docx",
              report["warnings"] as? [String] == prepared.review.warnings,
              prepared.review.warnings.contains(where: { $0.localizedCaseInsensitiveContains("footnote") }),
              report["coverage"] as? [String: Int] == prepared.review.coverage,
              report["limitations"] as? [String] == prepared.review.limitations,
              !prepared.review.limitations.isEmpty, !prepared.review.countSummary.isEmpty else {
            fatalError("The saved review must match the preview, including known omissions and unverified details")
        }
        guard let titleRuns = persisted?.first?["titleRuns"] as? [[String:String]],
              titleRuns == [["text":"Harbor", "highlightColor":"#000080"]],
              let reopenedBlocks = persisted?.first?["blocks"] as? [[String:Any]],
              let bodyRuns = reopenedBlocks.first?["runs"] as? [[String:Any]],
              bodyRuns.last?["highlightColor"] as? String == "#00CCFF" else {
            fatalError("Body and title source colors must survive committing and reopening the import")
        }
        guard let cell = reopenedBlocks.first(where: { $0["text"] as? String == "Harbor chart" }),
              let table = cell["table"] as? [String:Any], table["header"] as? Bool == true,
              table["colSpan"] as? Int == 2, table["fill"] as? String == "#ABCDEF",
              let cellRuns = cell["runs"] as? [[String:Any]], cellRuns.first?["highlightColor"] as? String == "#800080"
        else { fatalError("Merged table cells, their fills, and their text colors must round-trip together") }
        guard let previewMarks = prepared.entries.first?["bookmarks"] as? [[String:Any]], previewMarks.count == 2,
              let marks = persisted?.first?["bookmarks"] as? NSArray, marks.isEqual(to:previewMarks),
              let highlight = previewMarks.first(where: { $0["kind"] as? String != "revisit" }),
              let markID = highlight["id"] as? String, !markID.isEmpty,
              let segments = highlight["segments"] as? [[String:Any]], segments.count == 1,
              let blockID = blocks.first?["id"] as? String, segments[0]["fieldId"] as? String == blockID,
              segments[0]["start"] as? Int == 14, segments[0]["end"] as? Int == 25,
              segments[0]["raw"] as? String == "predictable" else {
            fatalError("The imported highlight must point to the same passage after saving and reopening the journal")
        }
        let task = "[ToDo] Recheck the tide 🌊 at noon."
        guard prepared.stats["highlights"] == 1, prepared.stats["revisits"] == 1,
              let revisit = previewMarks.first(where: { $0["kind"] as? String == "revisit" }),
              revisit["resolved"] as? Bool == false, let revisitID = revisit["id"] as? String, revisitID != markID,
              let passages = revisit["segments"] as? [[String:Any]], passages.count == 1,
              let passage = passages.first, passage["raw"] as? String == task,
              let fieldID = passage["fieldId"] as? String,
              let body = reopenedBlocks.first(where: { $0["id"] as? String == fieldID })?["text"] as? String,
              let start = passage["start"] as? Int, let end = passage["end"] as? Int,
              NSRange(location:start,length:end-start) == (body as NSString).range(of:task)
        else { fatalError("The saved TODO must be an open revisit on the exact imported line") }
        let fresh = try JournalImport.prepare(doc, parser:parser, scratchParent:scratch)
        let comparison = try fresh.compare(to:persisted!,mediaDirectory:media)
        precondition(comparison.sameSource && comparison.matched == 1 && comparison.extra == 1 && comparison.files == 1)
        var edited = persisted![0]
        var changed = reopenedBlocks
        changed[0]["text"] = "Private changed text"
        changed[changed.firstIndex { $0["table"] != nil }!]["table"] = nil
        edited["blocks"] = changed
        edited["bookmarks"] = []
        edited["importFingerprint"] = nil
        let diff = try fresh.compare(to:[edited],mediaDirectory:media)
        precondition(diff.matched == 0 && !diff.sameSource && diff.media.isEmpty)
        precondition(diff.text == ["2026-02-03"] && diff.layout == diff.text && diff.marks == diff.text)
        precondition(!diff.sections.contains { $0.1.contains("Private") || $0.1.contains("Harbor") })
        let repeated = try fresh.compare(to:[edited,saved[0]],mediaDirectory:media)
        precondition(repeated.matched == 1 && repeated.extra == 1)
        let unmatched = try fresh.compare(to:[saved[1]],mediaDirectory:media)
        precondition(unmatched.missing == diff.text && unmatched.extra == 1)
        let file = media.appendingPathComponent(String(path.dropFirst(9)))
        try Data(repeating:1,count:image.count).write(to:file)
        let tampered = try fresh.compare(to:saved,mediaDirectory:media)
        precondition(tampered.media == diff.text && tampered.matched == 0)
        try files.removeItem(at:file)
        let absent = try fresh.compare(to:saved,mediaDirectory:media)
        precondition(absent.media == diff.text && absent.matched == 0 && absent.files == 0)
        try files.createSymbolicLink(at:file,withDestinationURL:photos.appendingPathComponent("photo.png"))
        let link = try fresh.compare(to:saved,mediaDirectory:media)
        precondition(link.media == diff.text && link.files == 0)
        try files.removeItem(at:file)
        try image.write(to:file)
        do {
            _ = try fresh.compare(to:saved,mediaDirectory:media,cancelled:{ true })
            fatalError("Canceled verification must stop")
        } catch is CancellationError {}
        var numbered = saved[0], numberedBlocks = reopenedBlocks
        numberedBlocks[0]["text"] = "3. " + (numberedBlocks[0]["text"] as! String)
        numbered["blocks"] = numberedBlocks
        let numberedID = numberedBlocks[0]["id"] as! String
        var listImport = JournalImport(scratch:prepared.scratch, entries:[numbered], review:prepared.review,
                                       fingerprint:prepared.fingerprint, generatedLabels:[numberedID:"3. "])
        let restoredMarker = try listImport.compare(to:saved,mediaDirectory:media)
        precondition(restoredMarker.text.isEmpty && restoredMarker.lists == diff.text && restoredMarker.matched == 0)
        listImport.generatedLabels = [:]
        let manualNumber = try listImport.compare(to:saved,mediaDirectory:media)
        precondition(manualNumber.text == diff.text && manualNumber.lists.isEmpty)
        fresh.discard()
        print("PASS read-only verification with new IDs, changed text, table, marks, extra and missing entries, duplicate headings, tampered, absent and linked attachments")
        if CommandLine.arguments.count > 2 {
            try snapshot.write(to: URL(fileURLWithPath: CommandLine.arguments[2]))
        }
        do {
            _ = try prepared.commit(journal:journal,mediaDirectory:media)
            fatalError("Imported the same file twice")
        } catch {}
        let afterRetry = try Data(contentsOf:journal), source = try Data(contentsOf:doc)
        precondition(afterRetry == snapshot && source == original)
        prepared.discard()
        precondition(!files.fileExists(atPath:prepared.scratch.path))
        try checkPagesExports(doc:doc, word:word, parser:parser, scratch:scratch, photo:image)
        try checkAdditions(in:directory.appendingPathComponent("incremental"))
        print("PASS native DOCX preview, Pages export wrappers and expanded packages, rejection cleanup, attachment bytes, incremental imports and duplicate protection")
    }

    static func checkAnnotations(in folder: URL) throws {
        typealias Entry = JournalImport.Entry
        let files = FileManager.default
        let directory = folder.appendingPathComponent("attachments")
        try files.createDirectory(at:directory, withIntermediateDirectories:true)
        let source = directory.appendingPathComponent("clip.mov")
        try Data([1]).write(to:source)
        func clips(_ file:String) -> Entry {
            let video: Entry = ["type":"video", "src":"../media/" + file, "name":"Departure.mov"]
            let audio: Entry = ["type":"audio", "src":"../media/sound.aac", "name":"Arrival.aac"]
            let blocks: [Entry] = [["id":"a","type":"media","items":[video]],["id":"b","type":"media","items":[audio]]]
            return ["id":"clips","title":"Recovered media","date":"","blocks":blocks]
        }
        let blocks: [Entry] = [
            ["id":"title-placeholder","type":"text","text":"private fixture body"],
            ["id":"chart","type":"chart","preview":"../media/chart.png","series":[]],
            ["id":"fallback","type":"chart","preview":"../media/page.png","previewPage":17,"series":[]],
            ["id":"diagram","type":"media","items":[["name":"Diagram","src":"../media/diagram.png","type":"image"]]]
        ]
        let written: Entry = ["id":"main","date":"2024-04-17","title":"private fixture heading","blocks":blocks]
        let undated: Entry = ["id":"unsure","date":"","title":"Heading (Wednesday,","blocks":[]]
        let entries = [written,undated,clips("clip.mov")]
        let legacy = JournalImportReview(sourceName:"Fixture.pages",stats:["entries":3,"charts":2,"diagrams":1,"sourcePagesRecovered":1],
            warnings:["Page 17 was saved in full."],limitations:[],coverage:["recoveredMedia":2,"incompleteHeadings":1])
        var review = legacy
        var recovery = ImportDiagrams.Recovery()
        recovery.images = ["../media/chart.png":("chart",14),"../media/page.png":("sourcePage",17),"../media/diagram.png":("diagram",18)]
        recovery.missing = [("main","title-placeholder")]
        review.annotate(entries,recovery:recovery)
        var titleReview = review
        titleReview.annotate([["id":"long","date":"2026-01-01","reviewHeading":true,
            "title":"Synthetic private heading","blocks":[["type":"text","text":"Synthetic private writing"]]]])
        precondition(titleReview.annotations == [.init(kind:"reviewHeading",entryID:"long",date:"2026-01-01")])
        precondition(titleReview.resolvingAnnotations(in:[]).annotations?.isEmpty == true)
        let notes = review.annotations!
        precondition(notes.map(\.kind) == ["missingDrawing","chart","sourcePage","diagram","undated","recoveredMedia","recoveredMedia"])
        precondition(notes.compactMap(\.page) == [14,17,18] && notes.first?.blockID == "title-placeholder")
        precondition(notes.last?.name == "Arrival.aac" && notes.last?.mediaType == "audio")
        precondition(review.annotationGroups.contains([notes[0],notes[2],notes[3]]))
        precondition(review.annotationGroups.contains([notes[1]]))
        var alternate = review
        // The same date alone doesn't link entries. A removed image can't be previewed either.
        let other = JournalImportReview.Annotation(kind:"missingDrawing",entryID:"other",date:notes[0].date)
        alternate.annotations = [other,notes[2],notes[3]]
        precondition(alternate.annotationGroups == [[other],[notes[2]],[notes[3]]])
        alternate.annotations = [notes[3],notes[0]]
        precondition(alternate.annotationGroups == [[notes[0],notes[3]]])
        precondition(alternate.resolvingAnnotations(in:[]).annotationGroups.allSatisfy { $0.count == 1 })
        alternate.annotations?[0].date = ""
        precondition(alternate.annotationGroups.allSatisfy { $0.count == 1 })
        alternate.annotations = [notes[2],notes[0],notes[0]]
        precondition(alternate.annotationGroups == [[notes[0],notes[0],notes[2]]])
        precondition(alternate.resolvingAnnotations(in:[]).annotationGroups.allSatisfy { $0.count == 1 })
        let video = notes[5]
        precondition(video.name == "Departure.mov" && video.src == "../media/clip.mov")
        var corrected = undated
        corrected["date"] = "2026-12-01"
        for previous in [review,legacy] {
            let current = previous.resolvingAnnotations(in:[written,corrected,clips("clip.mov")])
            precondition(current.annotations?.contains(where:{ $0.kind == "undated" }) == false)
            precondition(!current.summarySections.contains { $0.1.contains("Review entry dates") })
        }
        let historic = legacy.resolvingAnnotations(in:entries).annotations!
        precondition(historic.contains(video) && historic.contains { $0.page == 17 })
        precondition(!review.summarySections.contains { $0.1.contains("Find moved clips") || $0.1.contains("Page 17") })
        let preview = JournalImport(scratch:folder,entries:entries,review:review,fingerprint:"test")
        let media = folder.appendingPathComponent("media")
        try files.createDirectory(at:media,withIntermediateDirectories:true)
        try preview.commitAsNew(mediaDirectory:media) { data in
            let saved = try JSONSerialization.jsonObject(with:data) as! [Entry]
            let payload = try JSONSerialization.data(withJSONObject:saved[0]["importReview"]!)
            precondition(!String(decoding:payload,as:UTF8.self).contains("private fixture"))
            let report = try JSONDecoder().decode(JournalImportReview.self,from:payload)
            precondition(report.annotations == notes)
            let renamed = report.resolvingAnnotations(in:[clips("restored.mov")]).annotations!
            precondition(renamed[5].src == "../media/restored.mov" && renamed[1].src == nil)
            precondition(report.resolvingAnnotations(in:[written]).annotations![5].src == nil)
        }
        precondition(files.fileExists(atPath:media.appendingPathComponent("clip.mov").path))
        print("PASS recovered clips, page and drawing references, date warnings and history after remapping or deletion")
    }

    static func checkAdditions(in folder: URL) throws {
        typealias Entry = JournalImport.Entry
        let files = FileManager.default
        let journal = folder.appendingPathComponent("entries.json")
        let media = folder.appendingPathComponent("media")
        try files.createDirectory(at:media, withIntermediateDirectories:true)
        func entry(_ id: String, _ day: String, _ title: String, photo: String? = nil) -> Entry {
            var blocks: [Entry] = [["id":id + "-text", "type":"text", "text":id]]
            if let photo {
                blocks.append(["id":id + "-image", "type":"media", "items":[["type":"image", "src":"../media/" + photo]]])
            }
            return ["id":id, "date":"2026-02-" + day, "title":title, "blocks":blocks]
        }
        func preview(_ entries: [Entry], fingerprint: String = "revision") -> JournalImport {
            let review = JournalImportReview(sourceName:"Harbor.docx", stats:["entries":entries.count],
                warnings:[], limitations:[], coverage:[:], annotations:entries.map {
                    .init(kind:"missingDrawing",entryID:$0["id"] as! String,date:$0["date"] as! String)
                })
            return JournalImport(scratch:folder.appendingPathComponent(fingerprint), entries:entries,
                                 review:review, fingerprint:fingerprint)
        }
        let initial = preview([entry("local", "01", "Low tide", photo:"original.png"),
                               entry("second", "03", "Pier")], fingerprint:"original")
        try files.createDirectory(at:initial.attachments, withIntermediateDirectories:true)
        try Data([1]).write(to:initial.attachments.appendingPathComponent("original.png"))
        let current = try initial.commit(journal:journal, mediaDirectory:media)
        let first = entry("source", "01", "  LOW   tide ", photo:"skipped.png")
        let second = entry("again", "03", "Pier")
        let third = entry("third", "04", "Sail", photo:"new.png")
        let fourth = entry("fourth", "05", "Shore")
        let revision = preview([second, first, third, fourth])
        try files.createDirectory(at:revision.attachments, withIntermediateDirectories:true)
        try Data([1]).write(to:revision.attachments.appendingPathComponent("skipped.png"))
        try Data([2]).write(to:revision.attachments.appendingPathComponent("new.png"))

        func reject(_ entries: [Entry], _ reason: String) {
            do {
                _ = try preview(entries).additions(to:current)
                fatalError("Accepted an ambiguous update: \(reason)")
            } catch {}
        }
        reject([first, second], "nothing new")
        reject([first, third], "missing history")
        reject([first, entry("changed", "03", "Dock"), third], "changed title")
        reject([first, entry("changed", "02", "Pier"), third], "changed date")
        reject([first, second, entry("gap", "02", "Gulls"), third], "backdated addition")
        reject([first, second, entry("same", "03", "Gulls"), third], "addition on the last imported date")
        reject([first, second, third, entry("copy", "04", "Sail")], "duplicate new heading")

        let single = preview([first,second,third])
        let baseline = single.scratch.appendingPathComponent("pages-body.utf8")
        try Data("Earlier text. Heading\nth ird\n".utf8).write(to:baseline)
        let verified = try single.additions(to:current)
        precondition(verified.stats["newTextMatched"] == 1)
        try Data("third, followed by missed text".utf8).write(to:baseline)
        let truncated = try single.additions(to:current)
        precondition(truncated.stats["newTextMatched"] == nil)
        let additions = try revision.additions(to:current)
        precondition(additions.entries.compactMap { $0["id"] as? String } == ["third", "fourth"])
        precondition(additions.review.stats["entries"] == 2)
        precondition(additions.review.annotations?.map(\.entryID) == ["third","fourth"])

        let changed = try JSONSerialization.data(withJSONObject:current + [entry("concurrent", "04", "Sail")])
        try changed.write(to:journal)
        do {
            _ = try additions.commit(journal:journal, mediaDirectory:media)
            fatalError("A stale import preview duplicated a newly saved entry")
        } catch {}
        guard try Data(contentsOf:journal) == changed, try files.contentsOfDirectory(atPath:media.path) == ["original.png"]
        else { fatalError("A rejected update altered the journal or media") }

        try JSONSerialization.data(withJSONObject:current).write(to:journal)
        _ = try additions.commit(journal:journal, mediaDirectory:media)
        guard let saved = try JSONSerialization.jsonObject(with:Data(contentsOf:journal)) as? [Entry],
              saved.count == 4, NSArray(array:Array(saved.suffix(2))).isEqual(to:current),
              let report = saved.first?["importReview"] as? Entry, let stats = report["stats"] as? [String:Int],
              stats["entries"] == 2, try files.contentsOfDirectory(atPath:media.path).sorted() == ["new.png", "original.png"],
              try Data(contentsOf:media.appendingPathComponent("new.png")) == Data([2])
        else { fatalError("An incremental import must preserve local edits and copy only new media") }
    }

    static func checkPagesInterruptions(in directory: URL) throws {
        typealias Failure = PagesExport.ConversionError
        for code in [-600, -609, -1719, -1728, -1712] {
            let failure = Failure.scriptFailure("Private title (-128) (\(code))\n")
            precondition(failure.recovery == .retry && !failure.localizedDescription.contains("Private title"))
        }
        for code in [-128, -1711] {
            precondition(Failure.scriptFailure("Canceled (\(code))").recovery == .cancelled)
        }
        for code in [-1743, -1744, -10000] {
            let failure = Failure.scriptFailure("Error (\(code))")
            precondition(failure.recovery == .fallback && failure.localizedDescription.contains(".docx"))
        }
        let closed = Process()
        closed.executableURL = URL(fileURLWithPath: "/usr/bin/osascript")
        closed.arguments = ["-e", "error number -1728"]
        do {
            try PagesExport.runExport(closed, in: directory, progress: { _ in }, cancelled: { false })
            fatalError("Missing Pages document was accepted")
        } catch let failure as Failure {
            precondition(failure.recovery == .retry)
        }

        // A stand-in for osascript waits for the cancellation marker before closing the copy.
        let task = Process()
        task.executableURL = URL(fileURLWithPath: "/bin/sh")
        task.arguments = ["-c", """
            printf 'Exporting to Word' > "$1"
            for i in 1 2 3 4 5 6 7 8 9 10; do
                if test -f "$2"; then printf closed > "$1"; exit 0; fi
                sleep 0.2
            done
            exit 1
            """, "synthetic-export"]
        var stages = [String]()
        do {
            try PagesExport.runExport(task, in: directory, progress: { stages.append($0) },
                                      cancelled: { stages.last == "Exporting to Word" })
            fatalError("Canceled Pages export was accepted")
        } catch let failure as Failure {
            precondition(failure.recovery == .cancelled)
        }
        let last = try String(contentsOf: directory.appendingPathComponent("stage"), encoding: .utf8)
        precondition(stages == ["Opening the copy in Pages", "Exporting to Word"] && last == "closed")
        precondition(!task.isRunning)
    }

    static func checkPagesInventory(in directory: URL) throws {
        let folder = directory.appendingPathComponent("inventory")
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: false)
        let inventory = folder.appendingPathComponent("pages-inventory.plist")
        let imported = ["photos": 2, "videos": 1, "audio": 1, "tables": 1, "charts": 1]
        let bodyResult = "Pages body text matched the Word export after whitespace normalization."
        for result in [0, 1] {
            let report = JournalImportReview(sourceName: "Fixture.pages", stats: ["entries": 1, "pagesBodyMatched": result, "sourcePagesRecovered": result + 1],
                                             warnings: [], limitations: [], coverage: [:])
            precondition(report.sections[0].1.contains(bodyResult) == (result == 1))
            precondition(report.countSummary.contains(result == 0 ? "1 source page" : "2 source pages"))
        }
        var checked = JournalImportReview(sourceName: "Fixture.pages", stats: imported, warnings: [], limitations: [], coverage: [:])
        let older = try JSONEncoder().encode(checked)
        let reopened = try JSONDecoder().decode(JournalImportReview.self, from: older)
        precondition(!reopened.sections.contains(where: { $0.0 == "Checks completed" }))
        checked.checks = ["Attachment bytes matched the fixture."]
        let verified = try JSONDecoder().decode(JournalImportReview.self, from: JSONEncoder().encode(checked))
        precondition(verified.sections.contains(where: { $0.0 == "Checks completed" && $0.1 == checked.checks?.first }))
        func compare(_ original: [String: Int]?) throws -> (warnings: [String], limitations: [String]) {
            if let original { try PropertyListEncoder().encode(original).write(to: inventory) }
            var warnings: [String] = [], limitations: [String] = []
            PagesExport.reviewInventory(in: folder, stats: imported, warnings: &warnings, limitations: &limitations)
            return (warnings, limitations)
        }
        let absent = try compare(nil)
        precondition(absent.warnings.isEmpty && absent.limitations.count == 1 &&
                     absent.limitations[0].contains("images") && absent.limitations[0].contains("charts"))

        var counts = imported
        counts["videos"] = 3
        counts.removeValue(forKey: "audio")
        counts["drawingItems"] = 1
        let partial = try compare(counts)
        precondition(partial.warnings.count == 1 && partial.warnings[0].contains("3 movies") &&
                     partial.warnings[0].contains("imported 1"))
        precondition(partial.limitations.count == 2 && partial.limitations.contains(where: { $0.contains("audio clips") }) &&
                     partial.limitations.contains(where: { $0.contains("drawing objects") }))

        counts = imported
        counts["drawingItems"] = 1
        try Data().write(to: folder.appendingPathComponent("diagrams.pdf"))
        let missingGeometry = try compare(counts)
        precondition(missingGeometry.warnings.isEmpty && missingGeometry.limitations.count == 1 &&
                     missingGeometry.limitations[0].contains("drawing objects"))
        counts["drawingItems"] = 0
        let matched = try compare(counts)
        precondition(matched.warnings.isEmpty && matched.limitations.isEmpty)
    }

    static func checkPagesExports(doc:URL, word:URL, parser:URL, scratch:URL, photo:Data) throws {
        let files = FileManager.default
        let directory = doc.deletingLastPathComponent()
        let wrapper = directory.appendingPathComponent("Export.docx")
        let inner = wrapper.appendingPathComponent("Exported Journal.docx")
        let original = try Data(contentsOf:doc)
        func checkPreview(_ source:URL) throws {
            let preview = try JournalImport.prepare(source, parser:parser, scratchParent:scratch)
            defer { preview.discard() }
            let attachments = try files.contentsOfDirectory(at:preview.attachments, includingPropertiesForKeys:nil)
            guard preview.entries.count == 1, preview.entries.first?["title"] as? String == "Harbor",
                  preview.entries.first?["writtenAt"] as? String == "2026-02-03T21:15",
                  let blocks = preview.entries.first?["blocks"] as? [[String:Any]],
                  blocks.first?["text"] as? String == "The tide is unpredictable today.",
                  attachments.count == 1, try Data(contentsOf:attachments[0]) == photo else {
                fatalError("The exported journal lost a dated entry or its photograph")
            }
        }
        func checkRejected(_ source:URL) throws {
            do {
                _ = try JournalImport.prepare(source, parser:parser, scratchParent:scratch)
                fatalError("Unexpectedly accepted \(source.lastPathComponent)")
            } catch {}
            let leftovers = try files.contentsOfDirectory(atPath:scratch.path)
            precondition(leftovers.isEmpty, "An unsuccessful import left scratch files behind")
        }
        try files.createDirectory(at:wrapper, withIntermediateDirectories:false)
        try files.copyItem(at:doc, to:inner)
        try checkPreview(wrapper)
        let afterPreview = try Data(contentsOf:inner)
        precondition(afterPreview == original, "The importer altered the wrapped document")

        let extra = wrapper.appendingPathComponent("Second.docx")
        try files.copyItem(at:doc, to:extra)
        try checkRejected(wrapper)
        try files.removeItem(at:extra)
        try files.removeItem(at:inner)
        try checkRejected(wrapper)

        try files.createSymbolicLink(at:inner, withDestinationURL:doc)
        do {
            _ = try PagesExport.wordDocument(at:wrapper)
            fatalError("Pages export resolution followed a symbolic link")
        } catch {}
        try checkRejected(wrapper)
        let target = try Data(contentsOf:doc)
        precondition(target == original)
        try files.removeItem(at:inner)

        try files.createDirectory(at:inner, withIntermediateDirectories:false)
        let expandedWord = inner.appendingPathComponent("word")
        try files.copyItem(at:word, to:expandedWord)
        try checkPreview(inner)
        try checkPreview(wrapper)
        precondition(files.contentsEqual(atPath:word.path, andPath:expandedWord.path), "The importer altered the expanded original")
        try Data("<broken>".utf8).write(to:expandedWord.appendingPathComponent("document.xml"))
        try checkRejected(wrapper)
    }
}
