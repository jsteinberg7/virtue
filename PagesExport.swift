import AppKit

enum PagesExport {
    struct ConversionError: LocalizedError {
        enum Recovery { case retry, cancelled, fallback }
        let recovery: Recovery
        let errorDescription: String?

        init(_ explanation: String, recovery: Recovery = .fallback) {
            self.recovery = recovery
            errorDescription = explanation
        }

        static let cancelled = ConversionError("The Pages import was canceled.", recovery: .cancelled)

        static func scriptFailure(_ diagnostic: String) -> ConversionError {
            // osascript appends the numeric error to a localized message that can contain private text.
            let suffix = diagnostic.trimmingCharacters(in: .whitespacesAndNewlines).split(separator: "(").last
            let code = suffix.flatMap { $0.last == ")" ? Int($0.dropLast()) : nil }
            let fallback = "In Pages, choose File → Export To → Word, then import the .docx file."
            switch code {
            case -128, -1711:
                return .cancelled
            case -600, -609, -1719, -1728:
                return ConversionError("Virtue lost access to the import copy. Try again and keep Pages and the copy open until the preview appears.", recovery: .retry)
            case -1712:
                return ConversionError("Pages timed out. Try again and enter the document password in Pages if prompted. \(fallback)", recovery: .retry)
            case -1743, -1744:
                return ConversionError("Virtue doesn’t have permission to control Pages. Allow access in System Settings → Privacy & Security → Automation. \(fallback)")
            default:
                return ConversionError("Pages couldn’t convert the document. \(fallback)")
            }
        }
    }

    static func wordDocument(at url: URL) throws -> URL {
        let keys: [URLResourceKey] = [.isSymbolicLinkKey, .isDirectoryKey, .isRegularFileKey]
        func kind(_ item: URL) throws -> URLResourceValues {
            let values = try item.resourceValues(forKeys: Set(keys))
            guard values.isSymbolicLink != true else { throw ConversionError("The Word export contains a symbolic link.") }
            return values
        }
        func resolve(_ item: URL, allowWrapper: Bool) throws -> URL {
            let values = try kind(item)
            if values.isRegularFile == true { return item }
            guard values.isDirectory == true else { throw ConversionError("Choose a Word document to import.") }
            let children = try FileManager.default.contentsOfDirectory(at: item, includingPropertiesForKeys: keys)
            let documents = children.filter { $0.pathExtension.lowercased() == "docx" }
            if let word = children.first(where: { $0.lastPathComponent == "word" }), try kind(word).isDirectory == true {
                let parts = try FileManager.default.contentsOfDirectory(at: word, includingPropertiesForKeys: keys)
                if let body = parts.first(where: { $0.lastPathComponent == "document.xml" }), try kind(body).isRegularFile == true {
                    guard documents.isEmpty else { throw ConversionError("The Word export contains more than one document.") }
                    return item
                }
            }
            if documents.count > 1 { throw ConversionError("The Word export contains several documents. Select the .docx file you want to import.") }
            if allowWrapper, let document = documents.first { return try resolve(document, allowWrapper: false) }
            throw ConversionError("The export folder contains no readable Word document. In Pages, choose File → Export To → Word and select the exported .docx file.")
        }
        return try resolve(url, allowWrapper: true)
    }

    // Native object counts can expose losses before the Word parser ever sees the document.
    // Grouped items and poster images can differ between representations, so a mismatch
    // is evidence for review, never proof that a specific object was discarded.
    static func reviewInventory(in scratch: URL, stats: [String: Int], warnings: inout [String], limitations: inout [String]) {
        let names = [("photos", "images"), ("videos", "movies"), ("audio", "audio clips"),
                     ("tables", "tables"), ("charts", "charts")]
        let inventory = scratch.appendingPathComponent("pages-inventory.plist")
        let counts = (try? Data(contentsOf: inventory)).flatMap {
            (try? PropertyListSerialization.propertyList(from: $0, format: nil)) as? [String: Int]
        } ?? [:]
        var missing = [String]()
        for (key, name) in names {
            guard let source = counts[key], source >= 0 else { missing.append(name); continue }
            let imported = stats[key, default: 0]
            if imported < source {
                warnings.append("Pages reports \(source) \(name). Virtue imported \(imported) as \(name). Check the original for the difference.")
            }
        }
        if !missing.isEmpty {
            limitations.append("Original Pages counts could not be verified for " + missing.joined(separator: ", ") + ".")
        }
        if counts["drawingItems", default: 0] > 0 &&
            (!FileManager.default.fileExists(atPath: scratch.appendingPathComponent("diagrams.pdf").path) ||
             !FileManager.default.fileExists(atPath: scratch.appendingPathComponent("diagram-geometry.plist").path)) {
            limitations.append("Pages contains drawing objects. Their visual arrangement could not be verified against a Pages rendering.")
        }
    }

    /// Pass a private scratch directory and discard it (including exported media) after import.
    static func convert(_ source: URL, in workingDirectory: URL,
                        progress: @escaping (String) -> Void = { _ in },
                        cancelled: @escaping () -> Bool = { false }) throws -> URL {
        if cancelled() { throw ConversionError.cancelled }
        let fileManager = FileManager.default
        let bundleIDs = ["com.apple.Pages", "com.apple.iWork.Pages"]
        guard let pagesID = bundleIDs.first(where: {
            NSWorkspace.shared.urlForApplication(withBundleIdentifier: $0) != nil
        }) else {
            throw ConversionError("Pages must be installed to open this file. You can also export it as Word (.docx) from Pages and import that file.")
        }

        let scratch = workingDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
        try fileManager.createDirectory(at: scratch, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        let copy = scratch.appendingPathComponent("Virtue Import \(UUID().uuidString).pages")
        let word = scratch.appendingPathComponent("Export.docx")
        try fileManager.copyItem(at: source, to: copy)
        defer { try? fileManager.removeItem(at: copy) }

        // Only the trusted bundle identifier is interpolated into source code. Paths are arguments.
        let script = """
        use framework "AppKit"
        use scripting additions

        on boundsFor(drawing)
            tell application id "\(pagesID)"
                if class of drawing is line then
                    set {x1, y1} to start point of drawing
                    set {x2, y2} to end point of drawing
                    if x2 < x1 then set {x1, x2} to {x2, x1}
                    if y2 < y1 then set {y1, y2} to {y2, y1}
                    try
                        -- Elbow connectors may extend beyond their endpoints.
                        set {px, py} to position of drawing
                        set rightEdge to px + (width of drawing)
                        set bottomEdge to py + (height of drawing)
                        if px < x1 then set x1 to px
                        if py < y1 then set y1 to py
                        if rightEdge > x2 then set x2 to rightEdge
                        if bottomEdge > y2 then set y2 to bottomEdge
                    end try
                    -- Keep horizontal, vertical and zero-length connectors measurable.
                    return {x1 - 0.5, y1 - 0.5, x2 - x1 + 1, y2 - y1 + 1}
                end if
                set {x, y} to position of drawing
                set w to width of drawing
                set h to height of drawing
                -- Charts expose only the inherited iWork item geometry.
                if class of drawing is chart then return {x, y, w, h}
                set angle to rotation of drawing
            end tell
            if angle mod 180 is not 0 then
                set acuteAngle to angle mod 180
                if acuteAngle > 90 then set acuteAngle to 180 - acuteAngle
                set rotationMatrix to current application's NSAffineTransform's transform()
                rotationMatrix's rotateByDegrees:acuteAngle
                set horizontal to rotationMatrix's transformSize:{w, 0}
                set vertical to rotationMatrix's transformSize:{0, h}
                set rotatedWidth to (horizontal's |width|) - (vertical's |width|)
                set rotatedHeight to (horizontal's |height|) + (vertical's |height|)
                -- Also include the original bounds when Pages reports the post-rotation size.
                if rotatedWidth > w then
                    set x to x - (rotatedWidth - w) / 2
                    set w to rotatedWidth
                end if
                if rotatedHeight > h then
                    set y to y - (rotatedHeight - h) / 2
                    set h to rotatedHeight
                end if
            end if
            return {x, y, w, h}
        end boundsFor

        on drawingInfo(drawing)
            tell application id "\(pagesID)"
                if class of drawing is chart then return {{}, 1}
                if class of drawing is group then
                    -- A group with photos cannot safely be cropped at its outer bounds.
                    if (exists image 1 of drawing) or (exists movie 1 of drawing) then return missing value
                    set labels to {}
                    set chartCount to count of charts of drawing
                    set children to (get every shape of drawing) & (get every text item of drawing) & (get every group of drawing)
                    repeat with child in children
                        set childInfo to my drawingInfo(contents of child)
                        if childInfo is missing value then return missing value
                        set {childLabels, childCharts} to childInfo
                        set chartCount to chartCount + childCharts
                        set labels to labels & childLabels
                    end repeat
                    -- Multiple charts don't have distinct page coordinates inside this group.
                    if chartCount > 1 then return missing value
                    return {labels, chartCount}
                end if
                if class of drawing is not line then
                    try
                        set fillStyle to background fill type of drawing
                        if fillStyle is image fill or fillStyle is advanced image fill then return missing value
                    end try
                    try
                        return {{(object text of drawing as text)}, 0}
                    end try
                end if
                return {{}, 0}
            end tell
        end drawingInfo

        on addDrawings(drawings, pageIndex, captureRows)
            repeat with drawing in drawings
                try
                    set info to my drawingInfo(contents of drawing)
                    try
                        set box to my boundsFor(contents of drawing)
                        if box contains missing value then set box to {0, 0, 0, 0}
                    on error reason number code
                        if code is in {-128, -1711, -600} then error reason number code
                        -- Keep the source page and labels available for alternate geometry.
                        set box to {0, 0, 0, 0}
                    end try
                    if info is not missing value then
                        set {labels, chartCount} to info
                        set isConnector to false
                        tell application id "\(pagesID)" to set isConnector to (class of (contents of drawing) is line)
                        if isConnector then
                            captureRows's addObject:({pageIndex} & box & {"", "line"})
                        else if chartCount = 1 then
                            set chartLabel to ""
                            if (count of labels) = 1 then set chartLabel to item 1 of labels
                            captureRows's addObject:({pageIndex} & box & {chartLabel, "chart"})
                        else
                            if labels is {} then set labels to {""}
                            repeat with labelText in labels
                                captureRows's addObject:({pageIndex} & box & {contents of labelText})
                            end repeat
                        end if
                    end if
                end try
            end repeat
        end addDrawings

        on saveBodyBaseline(importedDocument, baselinePath)
            tell application id "\(pagesID)" to set sourceText to body text of importedDocument as text
            set baseline to current application's NSString's stringWithString:sourceText
            baseline's writeToFile:baselinePath atomically:true encoding:(current application's NSUTF8StringEncoding) |error|:(missing value)
        end saveBodyBaseline

        on saveInventory(importedDocument, inventoryPath)
            set inventory to current application's NSMutableDictionary's dictionary()
            tell application id "\(pagesID)"
                try
                    (inventory's setObject:(count images of importedDocument) forKey:"photos")
                end try
                try
                    (inventory's setObject:(count movies of importedDocument) forKey:"videos")
                end try
                try
                    (inventory's setObject:(count audio clips of importedDocument) forKey:"audio")
                end try
                try
                    (inventory's setObject:(count tables of importedDocument) forKey:"tables")
                end try
                try
                    (inventory's setObject:(count charts of importedDocument) forKey:"charts")
                end try
                try
                    set drawingCount to (count shapes of importedDocument) + (count text items of importedDocument) + (count lines of importedDocument) + (count groups of importedDocument) + (count charts of importedDocument)
                    (inventory's setObject:drawingCount forKey:"drawingItems")
                end try
            end tell
            inventory's writeToFile:inventoryPath atomically:true
        end saveInventory

        on checkCancellation(cancelPath)
            if (current application's NSFileManager's defaultManager()'s fileExistsAtPath:cancelPath) as boolean then error number -128
        end checkCancellation

        on verifyCopy(importedDocument, sourceFile)
            if application id "\(pagesID)" is not running then error number -600
            tell application id "\(pagesID)"
                if importedDocument is missing value then error number -1728
                if (file of importedDocument as alias) is not sourceFile then error number -1728
            end tell
        end verifyCopy

        on closeCopy(importedDocument, sourceFile)
            my verifyCopy(importedDocument, sourceFile)
            tell application id "\(pagesID)" to close importedDocument saving no
        end closeCopy

        on beginStage(stageName, argv, importedDocument, sourceFile)
            my checkCancellation(item 8 of argv)
            my verifyCopy(importedDocument, sourceFile)
            set statusText to current application's NSString's stringWithString:stageName
            statusText's writeToFile:(item 7 of argv) atomically:true encoding:(current application's NSUTF8StringEncoding) |error|:(missing value)
        end beginStage

        on addClips(clipItems, pageIndex, mediaKind, clipRows)
            repeat with mediaItem in clipItems
                tell application id "\(pagesID)"
                    set clipName to file name of mediaItem
                    if clipName is missing value then return
                    if class of clipName is not text then set clipName to POSIX path of clipName
                    set {x, y} to position of mediaItem
                    set w to width of mediaItem
                    set h to height of mediaItem
                end tell
                set leaf to (current application's NSString's stringWithString:clipName)'s lastPathComponent()
                clipRows's addObject:({pageIndex, x, y, w, h, mediaKind, leaf})
            end repeat
        end addClips

        on exportDiagrams(importedDocument, pdfFile, geometryPath, clipPath, cancelPath)
            tell application id "\(pagesID)"
                set clipCount to 0
                try
                    set clipCount to (count movies of importedDocument) + (count audio clips of importedDocument)
                end try
                if clipCount = 0 and not ((exists chart 1 of importedDocument) or (exists shape 1 of importedDocument) or (exists text item 1 of importedDocument) or (exists line 1 of importedDocument) or (exists group 1 of importedDocument)) then return
                export importedDocument to pdfFile as PDF
                set captureRows to current application's NSMutableArray's array()
                set clipRows to current application's NSMutableArray's array()
                set pageIndex to 0
                repeat with sheet in (get every page of importedDocument)
                    my checkCancellation(cancelPath)
                    if application id "\(pagesID)" is not running then error number -600
                    set pageIndex to pageIndex + 1
                    if clipCount > 0 then
                        try
                            my addClips((get every movie of sheet), pageIndex, "video", clipRows)
                            my addClips((get every audio clip of sheet), pageIndex, "audio", clipRows)
                        end try
                    end if
                    try
                        my addDrawings((get every chart of sheet), pageIndex, captureRows)
                    end try
                    try
                        my addDrawings((get every shape of sheet), pageIndex, captureRows)
                    end try
                    try
                        my addDrawings((get every text item of sheet), pageIndex, captureRows)
                    end try
                    try
                        my addDrawings((get every line of sheet), pageIndex, captureRows)
                    end try
                    try
                        my addDrawings((get every group of sheet), pageIndex, captureRows)
                    end try
                end repeat
            end tell
            if (captureRows's |count|()) > 0 then captureRows's writeToFile:geometryPath atomically:true
            -- An omitted item could make a duplicate filename look unique.
            if clipCount > 0 and (clipRows's |count|()) = clipCount then clipRows's writeToFile:clipPath atomically:true
        end exportDiagrams

        on run argv
            set sourceFile to (POSIX file (item 1 of argv)) as alias
            set destinationFile to POSIX file (item 2 of argv)
            set pdfFile to POSIX file (item 3 of argv)
            set geometryPath to item 4 of argv
            with timeout of 180 seconds
                my checkCancellation(item 8 of argv)
                tell application id "\(pagesID)" to set importedDocument to open sourceFile
                try
                    my beginStage("Exporting to Word", argv, importedDocument, sourceFile)
                    tell application id "\(pagesID)" to export importedDocument to destinationFile as Microsoft Word
                    my beginStage("Checking document text", argv, importedDocument, sourceFile)
                    try
                        my saveBodyBaseline(importedDocument, item 6 of argv)
                    end try
                    my beginStage("Counting media and tables", argv, importedDocument, sourceFile)
                    try
                        my saveInventory(importedDocument, item 5 of argv)
                    end try
                    my beginStage("Checking drawings, charts and clips", argv, importedDocument, sourceFile)
                    try
                        set clipPath to ((current application's NSString's stringWithString:geometryPath)'s stringByDeletingLastPathComponent())'s stringByAppendingPathComponent:"clip-geometry.plist"
                        my exportDiagrams(importedDocument, pdfFile, geometryPath, clipPath, item 8 of argv)
                    on error reason number code
                        -- A missing rendering is optional. A canceled PDF export stops the import.
                        if code is in {-128, -1711} then error reason number code
                    end try
                on error reason number code
                    try
                        my closeCopy(importedDocument, sourceFile)
                    end try
                    error reason number code
                end try
                my closeCopy(importedDocument, sourceFile)
            end timeout
        end run
        """
        let task = Process()
        task.executableURL = URL(fileURLWithPath: "/usr/bin/osascript")
        task.arguments = ["-e", script, copy.path, word.path,
                          workingDirectory.appendingPathComponent("diagrams.pdf").path,
                          workingDirectory.appendingPathComponent("diagram-geometry.plist").path,
                          workingDirectory.appendingPathComponent("pages-inventory.plist").path,
                          workingDirectory.appendingPathComponent("pages-body.utf8").path]
        try runExport(task, in: scratch, progress: progress, cancelled: cancelled)
        guard fileManager.fileExists(atPath: word.path) else { throw ConversionError.scriptFailure("") }
        return try wordDocument(at: word)
    }

    static func runExport(_ task: Process, in scratch: URL, progress: (String) -> Void, cancelled: () -> Bool) throws {
        let status = scratch.appendingPathComponent("stage")
        let cancel = scratch.appendingPathComponent("cancel")
        task.arguments = (task.arguments ?? []) + [status.path, cancel.path]
        // Keep stderr off the UI and drain it without blocking the cancellation checks.
        let log = scratch.appendingPathComponent("script-errors")
        try Data().write(to: log)
        let errors = try FileHandle(forUpdating: log)
        defer { try? errors.close() }
        try FileManager.default.removeItem(at: log)
        task.standardError = errors
        task.standardOutput = FileHandle.nullDevice
        let done = DispatchSemaphore(value: 0)
        task.terminationHandler = { _ in done.signal() }
        var stage = "Opening the copy in Pages"
        progress(stage)
        if cancelled() { throw ConversionError.cancelled }
        try task.run()
        // Killing osascript would skip closing the copy. Let Pages finish its current event first.
        var stopping = false
        while done.wait(timeout: .now() + 0.15) == .timedOut {
            if stopping || cancelled() {
                stopping = true
                if FileManager.default.createFile(atPath: cancel.path, contents: nil) { break }
            } else if let next = try? String(contentsOf: status, encoding: .utf8), next != stage {
                stage = next
                progress(stage)
            }
        }
        task.waitUntilExit()
        if stopping || cancelled() { throw ConversionError.cancelled }
        if task.terminationStatus != 0 {
            try errors.seek(toOffset: 0)
            throw ConversionError.scriptFailure(String(decoding: errors.readDataToEndOfFile(), as: UTF8.self))
        }
    }
}
