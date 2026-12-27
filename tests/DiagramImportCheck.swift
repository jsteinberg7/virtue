import AppKit
import CoreText
import PDFKit

@main
struct DiagramImportCheck {
    typealias Record = [String: Any]

    static func main() throws {
        let files = FileManager.default
        let scratch = files.temporaryDirectory.appendingPathComponent("virtue-diagram-check-" + UUID().uuidString)
        let attachments = scratch.appendingPathComponent("attachments")
        try files.createDirectory(at: attachments, withIntermediateDirectories: true,
                                  attributes: [.posixPermissions: 0o700])
        defer { try? files.removeItem(at: scratch) }

        func text(_ id: String, _ value: String) -> Record {
            ["id": id, "type": "text", "text": value]
        }
        let original: [Record] = [["id": "entry", "title": "An afternoon", "date": "2024-02-05", "blocks": [
            text("before", "I walked uphill."), text("west", "West"), text("east", "East"),
            text("after", "The trail ended at the shore."), text("ambiguous", "Note")
        ]]]
        let markers: [Record] = [
            ["entryId": "entry", "blockId": "west", "blockIds": ["west", "east"], "labels": ["West", "East"]],
            ["entryId": "entry", "blockId": "ambiguous", "blockIds": ["ambiguous"], "labels": ["Note"]]
        ]
        func restore() -> (blocks: [Record], entries: [Record], stats: [String: Int], warnings: [String]) {
            var entries = original, warnings: [String] = [], stats = ["photos": 0]
            ImportDiagrams.restore(in: scratch, markers: markers, entries: &entries, warnings: &warnings, stats: &stats)
            return (entries[0]["blocks"] as! [Record], entries, stats, warnings)
        }
        let fallback = restore()
        precondition(fallback.blocks.compactMap { $0["id"] as? String } == ["before", "west", "east", "after", "ambiguous"])
        precondition(fallback.stats["diagrams", default: 0] == 0 && !fallback.warnings.isEmpty)
        precondition(fallback.warnings[0].contains("2024-02-05") && !fallback.warnings[0].contains("West"))

        let pdf = scratch.appendingPathComponent("diagrams.pdf")
        makePDF(at: pdf)
        try checkClips(in: scratch)
        let geometry: [[Any]] = [
            [1, 60, 130, 100, 42, "West"], [1, 160, 150, 24, 2, ""], [1, 184, 130, 100, 42, "East"],
            [1, 60, 300, 40, 25, "Note"], [1, 240, 300, 40, 25, "Note"]
        ]
        let plist = try PropertyListSerialization.data(fromPropertyList: geometry, format: .binary, options: 0)
        try plist.write(to: scratch.appendingPathComponent("diagram-geometry.plist"))
        let result = restore()
        precondition(result.blocks.count == 4 && result.stats["diagrams"] == 3)
        precondition(result.stats["drawingGroups"] == 3 && result.stats["drawingsPlaced"] == 1 &&
                     result.stats["drawingsUnplaced"] == 2 && result.stats["drawingsUnavailable"] == 0 &&
                     result.stats["drawingFallbacks"] == 1)
        precondition(result.warnings.count == 2 && result.warnings.contains { $0.contains("placeholders") })
        guard result.entries.count == 2, let supplemental = result.entries.last,
              supplemental["title"] as? String == "Recovered drawings", supplemental["date"] as? String == "",
              let saved = supplemental["blocks"] as? [Record], saved.count == 5 else {
            fatalError("Both drawings with ambiguous positions must survive in an undated entry")
        }
        precondition(saved.compactMap { $0["text"] as? String } == ["Page 1", "Page 1", ""])
        var paths = Set<String>()
        for index in [1, 3] {
            guard saved[index]["type"] as? String == "media", let items = saved[index]["items"] as? [Record],
                  items.count == 1, items[0]["name"] as? String == "Diagram", let src = items[0]["src"] as? String,
                  paths.insert(src).inserted, src.hasPrefix("../media/"),
                  let data = try? Data(contentsOf: attachments.appendingPathComponent(String(src.dropFirst(9)))),
                  NSBitmapImageRep(data: data) != nil else { fatalError("Each unplaced drawing needs its own readable crop") }
        }
        precondition(result.blocks.compactMap { $0["text"] as? String } ==
                     ["I walked uphill.", "The trail ended at the shore.", "Note"])
        guard result.blocks[1]["type"] as? String == "media",
              let items = result.blocks[1]["items"] as? [Record], items.count == 1,
              items[0]["type"] as? String == "image", let src = items[0]["src"] as? String,
              src.hasPrefix("../media/"),
              let imageBytes = try? Data(contentsOf: attachments.appendingPathComponent(String(src.dropFirst("../media/".count)))),
              let image = NSBitmapImageRep(data: imageBytes)
        else { fatalError("The diagram must become a readable local image in its original position") }
        var red = 0, blue = 0, green = 0
        for y in stride(from: 0, to: image.pixelsHigh, by: max(1, image.pixelsHigh / 80)) {
            for x in stride(from: 0, to: image.pixelsWide, by: max(1, image.pixelsWide / 160)) {
                guard let color = image.colorAt(x: x, y: y)?.usingColorSpace(.sRGB) else { continue }
                if color.redComponent > 0.8 && color.greenComponent < 0.3 && color.blueComponent < 0.3 { red += 1 }
                if color.redComponent < 0.3 && color.greenComponent < 0.3 && color.blueComponent > 0.8 { blue += 1 }
                if color.redComponent < 0.3 && color.greenComponent > 0.8 && color.blueComponent < 0.3 { green += 1 }
            }
        }
        precondition(red > 15 && blue > 15 && green == 0, "The crop includes both colored nodes and excludes the unrelated page art")
        // One source group, captured in place, with an unrelated Word fallback marker.
        let confirmed = Array(geometry.prefix(3))
        let geometryURL = scratch.appendingPathComponent("diagram-geometry.plist")
        try PropertyListSerialization.data(fromPropertyList: confirmed, format: .binary, options: 0).write(to: geometryURL)
        let allPlaced = restore()
        precondition(allPlaced.entries.count == 1 && allPlaced.stats["drawingsPlaced"] == 1)
        precondition(allPlaced.warnings.count == 1 && allPlaced.warnings[0].contains("Word drawing placeholders"))
        precondition(allPlaced.warnings[0].contains("2024-02-05") && allPlaced.stats["emptyDrawingFallbacks"] == 0)

        let outsidePage: [[Any]] = [[1, 700, 800, 20, 20, "Outside"]]
        try PropertyListSerialization.data(fromPropertyList: outsidePage, format: .binary, options: 0).write(to: geometryURL)
        let unavailable = restore()
        precondition(unavailable.entries.count == 2 && unavailable.stats["drawingPagesRecovered"] == 1 &&
                     unavailable.stats["diagrams"] == 0 && unavailable.entries[1]["title"] as? String == "Recovered pages")
        precondition(unavailable.warnings.contains { $0.contains("saved in full") })
        try checkPageFallback(in: scratch)
        try checkSplitDiagram(in: scratch)
        try checkCharts(in: scratch, unrelatedRaster: imageBytes)
        print("PASS diagram crops, chart recovery, adjacent prose, duplicate prevention and fallback")
    }

    static func checkClips(in scratch: URL) throws {
        let geometry = scratch.appendingPathComponent("clip-geometry.plist")
        defer { try? FileManager.default.removeItem(at:geometry) }
        let before: Record = ["id":"before","type":"text","text":"I counted the boats each afternoon."]
        let after: Record = ["id":"after","type":"text","text":"Friday was the busiest day."]
        let blank: Record = ["id":"blank","type":"text","text":""]
        func clip(_ kind: String, _ name: String) -> Record {
            ["id":kind,"type":"media","items":[["type":kind,"name":name,"src":"../media/" + name]]]
        }
        let movie = clip("video","Lake.mov"), audio = clip("audio","Birds.m4a")
        let videoRow: [Any] = [1,48,350,20,35,"video","Lake.mov"]
        let audioRow: [Any] = [1,48,350,20,35,"audio","Birds.m4a"]
        func check(_ rows: [[Any]], _ clips: [Record], _ expected: String? = nil, duplicate: Bool = false) throws {
            try PropertyListSerialization.data(fromPropertyList:rows, format:.binary, options:0).write(to:geometry)
            var entries: [Record] = [["id":"entry","blocks":[before,after]]]
            if duplicate { entries.append(["id":"other","blocks":[before,after]]) }
            entries.append(["id":"clips","title":"Recovered media","date":"","blocks":clips + [blank]])
            var stats = [String:Int](), warnings = ["Exported clips placed in the undated Recovered media entry because their original positions were unavailable (\(clips.count))."]
            ImportDiagrams.restore(in:scratch, markers:[], entries:&entries, warnings:&warnings, stats:&stats)
            let body = entries[0]["blocks"] as! [Record]
            precondition(body.compactMap { $0["id"] as? String } == ["before",expected,"after"].compactMap { $0 })
            precondition(stats["clipsPlaced",default:0] == (expected == nil ? 0 : 1))
            let left = clips.filter { ($0["id"] as? String) != expected }
            if left.isEmpty { precondition(entries.count == 1 && warnings.isEmpty) }
            else {
                let saved = entries.last!["blocks"] as! [Record]
                precondition((saved as NSArray).isEqual(to:left + [blank]) && warnings.count == 1)
            }
        }
        try check([videoRow], [movie], "video")
        try check([audioRow], [movie,audio], "audio")
        try check([videoRow,videoRow], [movie])
        try check([videoRow,audioRow], [movie,audio])
        try check([videoRow], [movie], duplicate:true)
        try check([[1,0,0,0,0,"video","Lake.mov"]], [movie])
        try check([[1,48,350,20,35,"video","Rock.mov"]], [movie])
    }


    static func checkPageFallback(in scratch: URL) throws {
        // Pages can report zero-sized shapes and charts plus a 1-point origin square for their connector.
        let shapes: [[Any]] = [[1,0,0,0,0,"West"], [1,0,0,0,0,"East"], [1,-0.5,-0.5,1,1,""]]
        let charts: [[Any]] = [[1,0,0,0,0,"","chart"]]
        let text: Record = ["id":"text", "type":"text", "text":"Original words and labels"]
        let data: Record = ["id":"chart", "type":"chart", "series":[["name":"Boats","values":[2,4]]]]
        let other: Record = ["id":"poster", "type":"media", "items":[["type":"image","src":"../media/other.png"]]]
        let marker: Record = ["entryId":"entry","blockId":"text","blockIds":["text"],"labels":["West"]]
        let chart: Record = ["entryId":"entry","blockId":"chart","kind":"chart"]
        func run(_ geometry: [[Any]], _ markers: [Record], _ source: [Record],
                 sourceGeometry: [Record] = []) throws -> ([Record],[String:Int],[String]) {
            try PropertyListSerialization.data(fromPropertyList: geometry, format: .binary, options: 0)
                .write(to: scratch.appendingPathComponent("diagram-geometry.plist"))
            var entries: [Record] = [["id":"entry","date":"2024-02-05","blocks":source]], warnings = [String](), stats = [String:Int]()
            ImportDiagrams.restore(in: scratch, markers: markers, entries: &entries, warnings: &warnings,
                                   stats: &stats, sourceGeometry: sourceGeometry)
            return (entries,stats,warnings)
        }
        func blocks(_ e: Record) -> [Record] { e["blocks"] as! [Record] }
        func sourceImage(_ src: String) throws -> NSBitmapImageRep {
            precondition(src.hasPrefix("../media/"))
            let url = scratch.appendingPathComponent("attachments").appendingPathComponent(String(src.dropFirst(9)))
            guard let image = NSBitmapImageRep(data: try Data(contentsOf: url)) else { fatalError("Missing source image") }
            return image
        }
        func pageImage(_ src: String) throws {
            let image = try sourceImage(src)
            precondition(image.pixelsWide == 1200 && image.pixelsHigh == 1500)
            var green = 0, blue = 0
            for y in stride(from: 0, to: image.pixelsHigh, by: 15) {
                for x in stride(from: 0, to: image.pixelsWide, by: 15) {
                    guard let c = image.colorAt(x: x, y: y)?.usingColorSpace(.sRGB) else { continue }
                    if c.greenComponent > 0.8 && c.blueComponent < 0.3 && c.redComponent < 0.3 { green += 1 }
                    if c.blueComponent > 0.8 && c.greenComponent < 0.3 && c.redComponent < 0.3 { blue += 1 }
                }
            }
            precondition(green > 10 && blue > 10, "The full page must show the original art far from the origin")
        }
        let (drawn, ds, dw) = try run(shapes, [marker,marker], [text])
        let body = blocks(drawn[0])
        precondition(drawn.count == 1 && body.count == 2 && body[1]["text"] as? String == text["text"] as? String)
        precondition(ds["diagrams"] == 0 && ds["sourcePagesRecovered"] == 1 && ds["drawingPagesRecovered"] == 1)
        precondition(dw.count == 1 && dw[0].contains("saved in full") && dw[0].contains("Page 1"))
        precondition(ds["drawingFallbacks"] == 0)
        let item = (body[0]["items"] as! [Record])[0]
        precondition(item["name"] as? String == "Original Pages page 1")
        try pageImage(item["src"] as! String)
        let (both, cs, _) = try run(shapes + charts, [chart, marker], [text, data, other])
        let original = blocks(both[0])
        precondition(both.count == 1 && original.count == 3 && original[0]["id"] as? String == "text")
        precondition(cs["sourcePagesRecovered"] == 1 && cs["chartPagesRecovered"] == 1 && cs["drawingPagesRecovered"] == 1)
        precondition(original[1]["previewPage"] as? Int == 1 && original[1]["series"] != nil && original[2]["id"] as? String == "poster")
        try pageImage(original[1]["preview"] as! String)
        let posterMarker: Record = ["entryId":"entry","blockId":"poster","kind":"chart"]
        let (unplaced, _, _) = try run(charts, [posterMarker], [text,other])
        precondition(unplaced.count == 2 && unplaced[1]["title"] as? String == "Recovered pages" && unplaced[1]["date"] as? String == "")
        precondition(blocks(unplaced[0]).count == 2 && blocks(unplaced[0])[1]["preview"] == nil)
        let recovered = blocks(unplaced[1])
        precondition(recovered.count == 3 && recovered[0]["text"] as? String == "Page 1")
        try pageImage((recovered[1]["items"] as! [Record])[0]["src"] as! String)

        let blank: Record = ["id":"blank","type":"text","text":""]
        let empty: Record = ["entryId":"entry","blockId":"blank","blockIds":["blank"],"labels":[String](),
                             "empty":true,"countedEmpty":true]
        let (_, mixed, notes) = try run(shapes + [[2,0,0,0,0,""]], [marker,empty], [text,blank])
        precondition(mixed["sourcePagesRecovered"] == 2 && mixed["drawingFallbacks"] == 1 &&
                     mixed["emptyDrawingFallbacks"] == 1)
        precondition(notes.contains { $0.contains("Page 1") && !$0.contains("Recovered pages") })
        precondition(notes.contains { $0.contains("Page 2") && $0.contains("Recovered pages") })
        precondition(notes.contains { $0.contains("2024-02-05") && $0.contains("empty") && $0.contains("already includes 1") })
        precondition(!notes.joined().contains("was kept"))
        precondition(!notes.joined().contains("Original words") && !notes.joined().contains("West"))

        func checkPreview(_ marker: Record, sourceGeometry: [Record] = [], fullPage: Bool = false) throws {
            let (entries, stats, _) = try run(charts, [marker], [text,data], sourceGeometry: sourceGeometry)
            let body = blocks(entries[0])
            precondition(entries.count == 1 && body.compactMap { $0["id"] as? String } == ["text","chart"])
            let block = body[1]
            precondition(block["type"] as? String == "chart" &&
                         (block["series"] as? [Record])?.first?["values"] as? [Int] == [2,4])
            let src = block["preview"] as! String
            if fullPage {
                precondition(block["previewPage"] as? Int == 1 && stats["sourcePagesRecovered"] == 1)
                try pageImage(src)
                return
            }
            precondition(block["previewPage"] == nil && stats["sourcePagesRecovered", default:0] == 0)
            let wordKey = marker["labels"] == nil ? "wordObjectCrops" : "labeledObjectCrops"
            precondition(stats[sourceGeometry.isEmpty ? wordKey : "pagesObjectCrops"] == 1)
            let image = try sourceImage(src)
            precondition(image.pixelsWide < 500 && image.pixelsHigh < 250)
            // The PDF has three purple bars with different heights. Check each column
            // for ink so the shortest bar counts even if the crop includes padding.
            var bars = 0, inBar = false
            for x in 0..<image.pixelsWide {
                let purple = stride(from: 0, to: image.pixelsHigh, by: 4).contains { y in
                    guard let c = image.colorAt(x: x, y: y)?.usingColorSpace(.sRGB) else { return false }
                    return c.redComponent > 0.4 && c.greenComponent < 0.3 && c.blueComponent > 0.7
                }
                if purple && !inBar { bars += 1 }
                inBar = purple
            }
            precondition(bars == 3, "Chart crops must include all three bars")
        }
        let bounds: [Double] = [65,350,170,55]
        try checkPreview(chart, sourceGeometry: [["page":1,"kind":"chart","bounds":bounds]])
        var bounded = chart, sized = chart
        bounded["objectBounds"] = bounds
        sized["objectSize"] = [118.0,52.0]
        try checkPreview(bounded)
        try checkPreview(sized)
        try checkPreview(chart, fullPage:true)
        // Two identical candidates on the same page are not a unique match.
        let twinCharts: [[Any]] = [[3,0,0,0,0,"","chart"]]
        let (twins, twinStats, _) = try run(twinCharts, [sized], [text,data])
        precondition(twinStats["sourcePagesRecovered"] == 1 && twinStats["wordObjectCrops"] == nil)
        precondition(blocks(twins[0])[1]["previewPage"] as? Int == 3)
        let invalid: [[Double]] = [[600,350,170,55], [215,30,125,60], [-10,350,215,55], [65,350,108,55]]
        for bad in invalid {
            try checkPreview(chart, sourceGeometry: [["page":1,"kind":"chart","bounds":bad]], fullPage:true)
        }

        var labeled = marker
        labeled["labels"] = ["West", "East"]
        let (labeledDiagram, byLabel, _) = try run(shapes, [labeled], [text])
        precondition(byLabel["labeledObjectCrops"] == 1 && byLabel["sourcePagesRecovered"] == nil)
        precondition(blocks(labeledDiagram[0]).last?["text"] as? String == text["text"] as? String)
        var namedChart = chart
        namedChart["labels"] = ["Boats"]
        try checkPreview(namedChart)
        namedChart["labels"] = ["Trains"]
        try checkPreview(namedChart, fullPage:true)

        // The original page can be black with white prose and a white chart.
        // A stale Word extent must not prevent an independent label match.
        var nightChart = chart, nightData = data
        nightData["series"] = [["name":"Boats", "labels":["Tue","Wed"], "values":[2,4]]]
        nightChart["labels"] = ["Boats"]
        nightChart["objectSize"] = [21,10]
        let darkChart: [[Any]] = [[4,0,0,0,0,"","chart"]]
        let (night, ns, _) = try run(darkChart, [nightChart], [text,nightData])
        precondition(ns["labeledObjectCrops"] == 1 && ns["sourcePagesRecovered"] == nil)
        let art = try sourceImage(blocks(night[0])[1]["preview"] as! String)
        precondition(art.pixelsWide == 420 && art.pixelsHigh == 260)
        let noMatch = try run(darkChart, [chart], [text,nightData])
        let full = try sourceImage(blocks(noMatch.0[0])[1]["preview"] as! String)
        precondition(full.pixelsWide == 1200 && full.pixelsHigh == 1500)
        let corner = full.colorAt(x: 40, y: 40)!.usingColorSpace(.sRGB)!
        precondition(corner.redComponent < 0.1, "Full-page image should fill the 3x canvas")
        var grouped = labeled
        grouped["objectBounds"] = [60,130,224,42]
        let darkShapes: [[Any]] = [[4,0,0,0,0,"West"], [4,0,0,0,0,"East"]]
        let (_, groupStats, _) = try run(darkShapes, [grouped], [text])
        precondition(groupStats["wordObjectCrops"] == 1 && groupStats["sourcePagesRecovered"] == nil)

        let boxes: [[Double]] = [[60,130,100,42], [160,150,24,2], [184,130,100,42]]
        let geometry: [Record] = boxes.map {
            ["page":1,"kind":"drawing","bounds":$0]
        }
        let (diagram, counts, _) = try run(shapes, [marker], [text], sourceGeometry:geometry)
        let placed = blocks(diagram[0])
        precondition(diagram.count == 1 && placed.count == 2 && counts["diagrams"] == 1 &&
                     counts["sourcePagesRecovered", default:0] == 0)
        precondition(placed[1]["id"] as? String == "text" && placed[1]["text"] as? String == text["text"] as? String)
        let crop = try sourceImage((placed[0]["items"] as! [Record])[0]["src"] as! String)
        precondition(crop.pixelsWide < 600 && crop.pixelsHigh < 200)
        let left = crop.colorAt(x: crop.pixelsWide / 8, y: crop.pixelsHigh / 3)!.usingColorSpace(.sRGB)!
        let right = crop.colorAt(x: 7 * crop.pixelsWide / 8, y: crop.pixelsHigh / 3)!.usingColorSpace(.sRGB)!
        precondition(left.redComponent > 0.8 && left.blueComponent < 0.3 &&
                     right.redComponent < 0.3 && right.blueComponent > 0.8, "Both connected nodes share one crop")
    }

    static func checkSplitDiagram(in scratch: URL) throws {
        let shapes: [[Any]] = [
            [5,0,0,0,0,"Start"], [5,0,0,0,0,"Sunrise"], [5,0,0,0,0,"Return by the old bridge"]
        ]
        func text(_ id: String, _ value: String) -> Record {
            ["id":id, "type":"text", "text":value]
        }
        let start = text("start", "Start"), sunrise = text("sunrise", "Sunrise")
        let route = text("route", "Return by the old bridge"), connector = text("arrow", "")
        let left: Record = ["entryId":"walk", "blockId":"start", "blockIds":["start","sunrise"],
                            "labels":["Start","Sunrise"]]
        let right: Record = ["entryId":"walk", "blockId":"route", "blockIds":["route"],
                             "labels":["Return by the old bridge"]]
        func empty(_ id: String) -> Record {
            ["entryId":"walk", "blockId":id, "blockIds":[id], "labels":[String](), "empty":true, "countedEmpty":true]
        }
        let arrow = empty("arrow")
        let before: Record = ["id":"before", "blocks":[text("a", "Yesterday the trail was muddy.")]]
        let after: Record = ["id":"after", "blocks":[text("b", "The next day we packed lunch.")]]
        func check(_ blocks: [Record], _ markers: [Record], missing: [String],
                   line: [Any] = [5,-0.5,-0.5,1,1,""]) throws {
            try PropertyListSerialization.data(fromPropertyList: line.isEmpty ? shapes : shapes + [line], format: .binary, options: 0)
                .write(to: scratch.appendingPathComponent("diagram-geometry.plist"))
            var entries = [before, ["id":"walk", "date":"2024-01-15", "blocks":blocks], after]
            var stats = [String:Int](), warnings = [String]()
            let recovered = ImportDiagrams.restore(in: scratch, markers: markers, entries: &entries,
                                                   warnings: &warnings, stats: &stats)
            precondition(stats["diagrams"] == 1 && stats["drawingsPlaced"] == 1 && stats["sourcePagesRecovered"] == nil,
                         "One isolated drawing should replace the full page")
            precondition(entries.count == 3 && (entries[0] as NSDictionary).isEqual(to: before) &&
                         (entries[2] as NSDictionary).isEqual(to: after))
            let body = entries[1]["blocks"] as! [Record]
            precondition(body.first?["type"] as? String == "media" &&
                         (Array(body.dropFirst()) as NSArray).isEqual(to: blocks), "Keep every editable label and placeholder")
            precondition(recovered.missing.map(\.blockID) == missing && stats["emptyDrawingFallbacks"] == missing.count,
                         "Expected unresolved placeholders \(missing), got \(recovered.missing)")
            precondition(missing.isEmpty ? warnings.isEmpty : warnings.count == 1 && warnings[0].contains("empty"))
            guard missing.isEmpty else { return }
            let item = (body[0]["items"] as! [Record])[0], src = item["src"] as! String
            precondition(recovered.images.count == 1 && recovered.images[src]?.kind == "diagram" && recovered.images[src]?.page == 5)
            let file = scratch.appendingPathComponent("attachments").appendingPathComponent(String(src.dropFirst(9)))
            let image = NSBitmapImageRep(data: try Data(contentsOf: file))!
            // The 296 × 85 pt drawing gets five points of padding at 2×. Sample the
            // white margins of all three boxes and both ends of the blue arrow.
            precondition((610...614).contains(image.pixelsWide) && (188...192).contains(image.pixelsHigh))
            func color(_ x: Int, _ y: Int) -> NSColor {
                image.colorAt(x: x, y: y)!.usingColorSpace(.sRGB)!
            }
            for (x,y) in [(115,25), (100,144), (590,110)] {
                precondition(color(x,y).redComponent > 0.9)
            }
            for (x,y) in [(14,90), (354,84)] {
                let ink = color(x,y)
                precondition(ink.blueComponent > 0.8 && ink.redComponent < 0.3)
            }
        }
        try check([start,sunrise,connector,route], [left,arrow,right], missing: [])
        try check([start,sunrise,route,connector], [left,right,arrow], missing: [], line: [5,0,0,0,0,"","line"])
        try check([start,sunrise,route,text("aside","A different drawing."),connector],
                  [left,right,arrow], missing: ["arrow"])
        // Word can anchor floating objects on separate blank paragraphs.
        // These are only ignored during matching. They stay in the journal.
        let space = text("space", " ")
        var newline = text("break", "\n")
        newline["runs"] = [["text":"\n", "softBreak":true]]
        let spaced = [start,sunrise,space,route,newline,connector]
        try check(spaced, [left,right,arrow], missing: [])
        var typedLine = arrow, rectangle = arrow
        typedLine["connector"] = true
        rectangle["connector"] = false
        try check(spaced, [left,right,rectangle], missing: ["arrow"])
        // A grouped line can be missing from Pages' list. Require the
        // Word shape type as well as the single visible line in this case.
        try check(spaced, [left,right,typedLine], missing: [], line: [])
        try check(spaced, [left,right,arrow], missing: ["arrow"], line: [])
        try check([start,sunrise,route,connector,newline,text("other","")],
                  [left,right,typedLine,empty("other")], missing: ["arrow","other"])
        // Nearby prose can identify the same PDF page without identifying this connector.
        var unrelated = arrow
        unrelated["contextBefore"] = "The next day we packed lunch."
        try check([start,sunrise,route,text("aside","The next day we packed lunch."),connector],
                  [left,right,unrelated], missing: ["arrow"])
        // One connector cannot identify which of two adjacent empty markers to resolve.
        try check([start,sunrise,connector,text("other",""),route],
                  [left,arrow,empty("other"),right], missing: ["arrow","other"])
    }

    static func checkCharts(in scratch: URL, unrelatedRaster: Data) throws {
        // A Pages chart exposes only its bounds. Its labels may exist solely in the exported PDF.
        let geometry: [[Any]] = [[1, 65, 350, 170, 55, "", "chart"]]
        let plist = try PropertyListSerialization.data(fromPropertyList: geometry, format: .binary, options: 0)
        try plist.write(to: scratch.appendingPathComponent("diagram-geometry.plist"))
        let before: Record = ["id": "before", "type": "text", "text": "I counted the boats each afternoon."]
        let after: Record = ["id": "after", "type": "text", "text": "Friday was the busiest day."]
        func entry(_ id: String, _ middle: [Record] = []) -> Record {
            ["id": id, "title": "At the marina", "date": "2024-02-05", "blocks": [before] + middle + [after]]
        }
        func restore(_ initial: [Record], markers: [Record] = [], charts: Int = 0) -> (entries: [Record], count: Int, warnings: [String]) {
            var entries = initial, warnings: [String] = [], stats = ["charts": charts]
            ImportDiagrams.restore(in: scratch, markers: markers, entries: &entries, warnings: &warnings, stats: &stats)
            return (entries, stats["charts"] ?? 0, warnings)
        }
        func blocks(_ entry: Record) -> [Record] { entry["blocks"] as! [Record] }
        func chartBytes(_ block: Record) throws -> Data {
            let image = (block["items"] as! [Record])[0]
            precondition(block["type"] as? String == "media" && image["name"] as? String == "Chart")
            let src = image["src"] as! String
            precondition(src.hasPrefix("../media/"))
            return try Data(contentsOf: scratch.appendingPathComponent("attachments").appendingPathComponent(String(src.dropFirst("../media/".count))))
        }

        let omitted = restore([entry("original")])
        precondition(omitted.entries.count == 1 && omitted.count == 1)
        let recovered = blocks(omitted.entries[0])
        precondition(recovered.count == 3 && recovered[0]["id"] as? String == "before" && recovered[2]["id"] as? String == "after")
        let raster = try chartBytes(recovered[1])
        guard let image = NSBitmapImageRep(data: raster) else { fatalError("Missing chart raster") }
        precondition(image.pixelsWide > image.pixelsHigh && image.pixelsWide > 100)
        let barColumns = (0..<image.pixelsWide).filter { x in
            guard let color = image.colorAt(x: x, y: image.pixelsHigh / 2)?.usingColorSpace(.sRGB) else { return false }
            return color.redComponent > 0.4 && color.greenComponent < 0.3 && color.blueComponent > 0.7
        }
        precondition(barColumns.count > 20, "The recovered image must include the original PDF bar colors")
        let existing: Record = ["id": "poster", "type": "media",
                                "items": [["type": "image", "src": "../media/poster.png", "name": "Exported image"]]]
        let poster = scratch.appendingPathComponent("attachments/poster.png")
        // First missing, then a different valid raster in the same Word position.
        for contents in [nil, unrelatedRaster] {
            if let contents { try contents.write(to: poster) }
            let different = restore([entry("original", [existing])])
            precondition(different.entries.count == 2 && different.count == 1 && !different.warnings.isEmpty)
            precondition(blocks(different.entries[0]).compactMap { $0["id"] as? String } == ["before", "poster", "after"])
            let recovered = different.entries.first { $0["title"] as? String == "Recovered charts" }!
            let images = blocks(recovered).filter { $0["type"] as? String == "media" }
            precondition(images.count == 1)
            _ = try chartBytes(images[0])
        }
        try raster.write(to: poster)
        let flattened = restore([entry("original", [existing])])
        precondition(flattened.entries.count == 1 && flattened.count == 1 && flattened.warnings.isEmpty)
        precondition(blocks(flattened.entries[0]).compactMap { $0["id"] as? String } == ["before", "poster", "after"],
                     "An exported image between the same paragraphs must not gain a duplicate")

        let series: [Record] = [["name": "Boats", "values": [2, 4, 5]]]
        let chart: Record = ["id": "data", "type": "chart", "chartType": "bar", "title": "",
                             "categories": ["Wednesday", "Thursday", "Friday"], "series": series]
        func marker(for id: String) -> Record {
            ["entryId": "original", "kind": "chart", "blockId": id, "blockIds": [id], "labels": []]
        }
        let known = restore([entry("original", [chart])], markers: [marker(for: "data")], charts: 1)
        let dataBlock = blocks(known.entries[0])[1]
        precondition(known.count == 1 && known.entries.count == 1 && blocks(known.entries[0]).count == 3)
        precondition(dataBlock["type"] as? String == "chart" &&
                     (dataBlock["series"] as? [Record])?.first?["values"] as? [Int] == [2, 4, 5])
        guard let preview = dataBlock["preview"] as? String, preview.hasPrefix("../media/") else {
            fatalError("A native chart should retain its data and gain the original PDF preview")
        }
        let previewURL = scratch.appendingPathComponent("attachments").appendingPathComponent(String(preview.dropFirst("../media/".count)))
        let previewData = try Data(contentsOf: previewURL)
        precondition(NSBitmapImageRep(data: previewData) != nil)
        let knownPoster = restore([entry("original", [existing])], markers: [marker(for: "poster")], charts: 1)
        precondition(knownPoster.count == 1 && knownPoster.entries.count == 1 &&
                     blocks(knownPoster.entries[0]).compactMap { $0["id"] as? String } == ["before", "poster", "after"])

        let ambiguous = restore([entry("first"), entry("second")])
        precondition(ambiguous.entries.count == 3 && ambiguous.count == 1 && !ambiguous.warnings.isEmpty)
        for item in ambiguous.entries where item["id"] as? String == "first" || item["id"] as? String == "second" {
            precondition(blocks(item).compactMap { $0["id"] as? String } == ["before", "after"])
        }
        let unplaced = ambiguous.entries.first { $0["title"] as? String == "Recovered charts" }!
        let saved = blocks(unplaced).filter { $0["type"] as? String == "media" }
        precondition(saved.count == 1)
        _ = try chartBytes(saved[0])

        let chartOnly = restore([])
        precondition(chartOnly.entries.count == 1 && chartOnly.count == 1)
        let onlyEntry = chartOnly.entries[0]
        precondition(onlyEntry["title"] as? String == "Recovered charts" && onlyEntry["date"] as? String == "")
        let onlyImages = blocks(onlyEntry).filter { $0["type"] as? String == "media" }
        precondition(onlyImages.count == 1)
        _ = try chartBytes(onlyImages[0])
    }

    static func makePDF(at url: URL) {
        var page = CGRect(x: 0, y: 0, width: 400, height: 500)
        let context = CGContext(url as CFURL, mediaBox: &page, nil)!
        context.beginPDFPage(nil)
        func label(_ value: String, x: CGFloat, y: CGFloat, color: NSColor = .black) {
            let attributes: [NSAttributedString.Key: Any] = [.font: NSFont.systemFont(ofSize: 12), .foregroundColor: color]
            let line = CTLineCreateWithAttributedString(NSAttributedString(string: value, attributes: attributes))
            context.textPosition = CGPoint(x: x, y: page.height - y)
            CTLineDraw(line, context)
        }
        context.setFillColor(CGColor(gray: 1, alpha: 1))
        context.fill(page)
        for (x, color, name) in [(60, NSColor.red, "West"), (184, NSColor.blue, "East")] {
            context.setFillColor(color.cgColor)
            context.fill(CGRect(x: x, y: 328, width: 100, height: 42))
            label(name, x: CGFloat(x + 24), y: 156)
        }
        context.setFillColor(CGColor(gray: 0, alpha: 1))
        context.fill(CGRect(x: 160, y: 348, width: 24, height: 2))
        context.setFillColor(NSColor.green.cgColor)
        context.fill(CGRect(x: 55, y: 30, width: 280, height: 50))
        label("I walked uphill.", x: 50, y: 70)
        label("The trail ended at the shore.", x: 50, y: 235)
        label("Note", x: 60, y: 315)
        label("Note", x: 240, y: 315)
        label("I counted the boats each afternoon.", x: 45, y: 338)
        for (x, height) in [(70, 23), (117, 40), (164, 52)] {
            context.setFillColor(CGColor(srgbRed: 0.6, green: 0.1, blue: 0.9, alpha: 1))
            context.fill(CGRect(x: x, y: 98, width: 24, height: height))
        }
        label("Boats 123", x: 76, y: 380)
        label("Friday was the busiest day.", x: 45, y: 420)
        context.endPDFPage()
        context.beginPDFPage(nil)
        label("Another page.", x: 45, y: 70)
        context.endPDFPage()
        context.beginPDFPage(nil)
        context.setFillColor(CGColor(gray: 0, alpha: 1))
        for y in [100, 300] { context.fill(CGRect(x: 120, y: y, width: 118, height: 52)) }
        context.endPDFPage()
        context.beginPDFPage(nil)
        context.setFillColor(CGColor(gray: 0, alpha: 1))
        context.fill(page)
        context.setFillColor(CGColor(gray: 1, alpha: 1))
        context.fill(CGRect(x: 60, y: 328, width: 224, height: 42))
        label("West", x: 86, y: 156)
        label("East", x: 198, y: 156)
        context.setFillColor(CGColor(gray: 1, alpha: 1))
        context.fill(CGRect(x: 100, y: 100, width: 200, height: 120))
        label("Boats 123 Tue Wed", x: 130, y: 330)
        let prose = NSAttributedString(string: "A sentence from the next paragraph.",
            attributes: [.font: NSFont.systemFont(ofSize: 12), .foregroundColor: NSColor.white])
        context.textPosition = CGPoint(x: 55, y: 60)
        CTLineDraw(CTLineCreateWithAttributedString(prose), context)
        context.endPDFPage()
        context.beginPDFPage(nil)
        context.setFillColor(NSColor.black.cgColor)
        context.fill(page)
        label("Yesterday the trail was muddy.", x: 50, y: 140, color: .white)
        context.setFillColor(NSColor.white.cgColor)
        context.fill(CGRect(x: 100, y: 276, width: 76, height: 22))
        context.fill(CGRect(x: 90, y: 220, width: 110, height: 20))
        context.fill(CGRect(x: 244, y: 213, width: 104, height: 57))
        context.setFillColor(CGColor(srgbRed: 0, green: 0.5, blue: 1, alpha: 1))
        context.fill(CGRect(x: 52, y: 257, width: 170, height: 2))
        context.move(to: CGPoint(x: 220, y: 252))
        context.addLine(to: CGPoint(x: 232, y: 258))
        context.addLine(to: CGPoint(x: 220, y: 264))
        context.fillPath()
        label("Start", x: 118, y: 217)
        label("Return by", x: 255, y: 249)
        label("Sunrise", x: 115, y: 274)
        label("the old bridge", x: 255, y: 274)
        label("The next day we packed lunch.", x: 50, y: 350, color: .white)
        context.endPDFPage()
        context.closePDF()
    }
}
