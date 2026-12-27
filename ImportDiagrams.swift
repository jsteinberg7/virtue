import PDFKit
import ImageIO
import UniformTypeIdentifiers

enum ImportDiagrams {
    typealias Record = [String: Any]

    private struct Drawing {
        let box: CGRect
        let label: String
    }

    private enum ConnectorEvidence {
        case none, visible, visibleAndReported
    }

    private struct Group {
        let page: Int
        var box: CGRect
        var labels: Set<String>
        var chart = false
        var recovered = false
        var soleChart = false
        var connector = ConnectorEvidence.none

        func pdfBox(on page: PDFPage) -> CGRect {
            let bounds = page.bounds(for: .mediaBox)
            return CGRect(x: bounds.minX + box.minX, y: bounds.maxY - box.maxY,
                          width: box.width, height: box.height)
        }
    }

    private static func normalized(_ text: String) -> String {
        text.lowercased().filter { !$0.isWhitespace }
    }

    private struct FallbackPage {
        var drawingRows = 0, chartRows = 0, connectors = 0
        var drawingLabels = Set<String>()
    }

    private static func groups(in scratch: URL, document: PDFDocument, pageFallbacks: inout [Int: FallbackPage]) -> [Group] {
        let path = scratch.appendingPathComponent("diagram-geometry.plist")
        guard let size = try? path.resourceValues(forKeys: [.fileSizeKey]).fileSize, size <= 32 << 20,
              let data = try? Data(contentsOf: path),
              let rows = try? PropertyListSerialization.propertyList(from: data, format: nil) as? [[Any]] else { return [] }
        var drawings = [Int: [Drawing]]()
        var result = [Group]()
        for row in rows {
            let chart = row.count == 7 && row[6] as? String == "chart"
            let line = row.count == 7 && row[6] as? String == "line"
            guard row.count == 6 || chart || line, let page = row[0] as? Int, page > 0, page <= document.pageCount,
                  let x = row[1] as? Double, let y = row[2] as? Double, let w = row[3] as? Double,
                  let h = row[4] as? Double, let label = row[5] as? String,
                  let pdfPage = document.page(at: page - 1) else { continue }
            let box = CGRect(x: x, y: y, width: w, height: h)
            // A line with identical endpoints is exported as a 1-point square at the origin.
            // A genuine horizontal or vertical connector still has a measurable long edge.
            let pageArea = CGRect(origin: .zero, size: pdfPage.bounds(for: .mediaBox).size)
            let visible = pageArea.intersection(box)
            guard [x, y, w, h].allSatisfy({ $0.isFinite && abs($0) < 100_000 }),
                  w > 0, h > 0, pdfPage.rotation == 0,
                  !visible.isNull, max(visible.width, visible.height) > 1 else {
                if chart {
                    pageFallbacks[page, default: FallbackPage()].chartRows += 1
                } else {
                    pageFallbacks[page, default: FallbackPage()].drawingRows += 1
                    if line || (x == -0.5 && y == -0.5 && w == 1 && h == 1 && label.isEmpty) {
                        pageFallbacks[page]?.connectors += 1
                    }
                    if !label.isEmpty { pageFallbacks[page]?.drawingLabels.insert(normalized(label)) }
                }
                continue
            }
            if chart {
                result.append(Group(page: page, box: box, labels: label.isEmpty ? [] : [normalized(label)], chart: true))
            } else {
                drawings[page, default: []].append(Drawing(box: box, label: normalized(label)))
            }
        }
        for (page, objects) in drawings where objects.count <= 4096 {
            var unseen = Set(objects.indices)
            while let first = unseen.popFirst() {
                var group = Group(page: page, box: objects[first].box, labels: [])
                var stack = [first]
                while let index = stack.popLast() {
                    let drawing = objects[index]
                    if !drawing.label.isEmpty { group.labels.insert(drawing.label) }
                    group.box = group.box.union(drawing.box)
                    // Touching shapes and the connectors between them share a single crop.
                    let reach = drawing.box.insetBy(dx: -12, dy: -12)
                    let neighbors = unseen.filter { reach.intersects(objects[$0].box) }
                    unseen.subtract(neighbors)
                    stack.append(contentsOf: neighbors)
                }
                result.append(group)
            }
        }
        return result
    }

    // Pages sometimes knows which page owns an object but reports a zero-sized
    // frame. Check alternate source coordinates against a small page raster
    // before replacing the full-page safety copy with a crop.
    private struct PageInk {
        let pixels: CGContext
        let scale: CGFloat
        let area: CGRect

        init?(_ page: PDFPage) {
            guard let ref = page.pageRef, page.rotation == 0 else { return nil }
            let bounds = ref.getBoxRect(.mediaBox)
            let longest = max(bounds.width, bounds.height)
            guard longest.isFinite, longest <= 4000, min(bounds.width, bounds.height) >= 16 else { return nil }
            area = CGRect(origin: .zero, size: bounds.size)
            scale = min(2, 1200 / longest)
            let w = Int(ceil(bounds.width * scale)), h = Int(ceil(bounds.height * scale))
            guard let ctx = CGContext(data: nil, width: w, height: h, bitsPerComponent: 8, bytesPerRow: 0,
                                      space: CGColorSpaceCreateDeviceGray(), bitmapInfo: CGImageAlphaInfo.none.rawValue)
            else { return nil }
            ctx.setFillColor(gray: 1, alpha: 1)
            ctx.fill(CGRect(x: 0, y: 0, width: w, height: h))
            ctx.translateBy(x: 0, y: CGFloat(h))
            ctx.scaleBy(x: scale, y: scale)
            ctx.translateBy(x: -bounds.minX, y: -bounds.maxY)
            ctx.drawPDFPage(ref)
            ctx.flush()
            // A dark paper color is a background, not a page-sized drawing.
            // Normalize the detection mask only. Output keeps the original colors.
            if let data = ctx.data?.assumingMemoryBound(to: UInt8.self) {
                let stride = ctx.bytesPerRow
                var samples = [Int]()
                for i in 1...32 {
                    let x = i * (w - 1) / 33, y = i * (h - 1) / 33
                    samples += [Int(data[stride + x]), Int(data[(h - 2) * stride + x]),
                                Int(data[y * stride + 1]), Int(data[y * stride + w - 2])]
                }
                let paper = samples.sorted()[samples.count / 2]
                if paper < 238 && samples.filter({ abs($0 - paper) <= 6 }).count >= 112 {
                    for y in 0..<h {
                        let row = data.advanced(by: y * stride)
                        for x in 0..<w { row[x] = UInt8(255 - abs(Int(row[x]) - paper)) }
                    }
                }
            }
            pixels = ctx
        }

        // Bitmap rows and Pages coordinates both start at the top left.
        func ink(in rect: CGRect) -> CGRect? {
            guard let data = pixels.data?.assumingMemoryBound(to: UInt8.self) else { return nil }
            let clip = area.intersection(rect)
            guard !clip.isEmpty else { return nil }
            let x0 = max(0, Int(floor(clip.minX * scale))), x1 = min(pixels.width, Int(ceil(clip.maxX * scale)))
            let y0 = max(0, Int(floor(clip.minY * scale))), y1 = min(pixels.height, Int(ceil(clip.maxY * scale)))
            var left = x1, right = x0, top = y1, bottom = y0
            let stride = pixels.bytesPerRow
            for y in y0..<y1 {
                let row = data.advanced(by: y * stride)
                for x in x0..<x1 where row[x] < 238 {
                    left = min(left, x)
                    right = max(right, x + 1)
                    top = min(top, y)
                    bottom = y + 1
                }
            }
            guard right > left else { return nil }
            return CGRect(x: CGFloat(left)/scale, y: CGFloat(top)/scale,
                          width: CGFloat(right-left)/scale, height: CGFloat(bottom-top)/scale)
        }

        func verifies(_ box: CGRect) -> Bool {
            guard area.contains(box), box.width >= 12, box.height >= 12,
                  let content = ink(in: box.insetBy(dx: -5, dy: -5)),
                  box.insetBy(dx: -3, dy: -3).contains(content) else { return false }
            return content.width >= box.width * 0.5 && content.height >= box.height * 0.5
        }

        // A solid rule or filled shape distinguishes an illustration from
        // ordinary paragraphs that happen to have the requested dimensions.
        func hasRule(in rect: CGRect) -> Bool {
            guard area.contains(rect), let data = pixels.data?.assumingMemoryBound(to: UInt8.self) else { return false }
            let x0 = Int(floor(rect.minX * scale)), x1 = min(pixels.width, Int(ceil(rect.maxX * scale)))
            let y0 = Int(floor(rect.minY * scale)), y1 = min(pixels.height, Int(ceil(rect.maxY * scale)))
            let threshold = Int(ceil(26 * scale))
            var vertical = Array(repeating: 0, count: x1 - x0)
            for y in y0..<y1 {
                var horizontal = 0
                let row = data.advanced(by: y * pixels.bytesPerRow)
                for x in x0..<x1 {
                    if row[x] < 238 {
                        horizontal += 1
                        vertical[x-x0] += 1
                        if horizontal >= threshold || vertical[x-x0] >= threshold { return true }
                    } else {
                        horizontal = 0
                        vertical[x-x0] = 0
                    }
                }
            }
            return false
        }

        // Connected ink survives a PDF text layer that interleaves side-by-side
        // labels. Keep thin arrows as well as boxes, and ignore normal glyphs.
        func figureParts() -> [CGRect] {
            guard let data = pixels.data?.assumingMemoryBound(to: UInt8.self) else { return [] }
            let w = pixels.width, h = pixels.height, stride = w + 2
            var mask = [UInt8](repeating: 0, count: stride * (h + 2))
            for y in 0..<h {
                let row = data.advanced(by: y * pixels.bytesPerRow)
                for x in 0..<w where row[x] < 238 { mask[(y + 1) * stride + x + 1] = 1 }
            }
            let neighbors = [-stride-1, -stride, -stride+1, -1, 1, stride-1, stride, stride+1]
            var pending = [Int](), parts = [CGRect]()
            for start in mask.indices where mask[start] != 0 {
                var left = w, right = 0, top = h, bottom = 0
                pending.append(start)
                mask[start] = 0
                while let index = pending.popLast() {
                    let x = index % stride, y = index / stride
                    left = min(left, x - 1); right = max(right, x)
                    top = min(top, y - 1); bottom = max(bottom, y)
                    for offset in neighbors where mask[index + offset] != 0 {
                        mask[index + offset] = 0
                        pending.append(index + offset)
                    }
                }
                let rect = CGRect(x: CGFloat(left)/scale, y: CGFloat(top)/scale,
                                  width: CGFloat(right-left)/scale, height: CGFloat(bottom-top)/scale)
                if max(rect.width,rect.height) >= 26 || min(rect.width,rect.height) >= 16 {
                    parts.append(rect)
                    if parts.count > 64 { return [] }
                }
            }
            return parts
        }

        // Join nearby parts, including connectors separated by a small gap.
        // Text in the final crop must still agree with the source drawing.
        func figureClusters() -> [[CGRect]] {
            var parts = figureParts(), clusters = [[CGRect]]()
            while let first = parts.popLast() {
                var cluster = [first], offset = 0
                while offset < cluster.count {
                    let reach = cluster[offset].insetBy(dx: -24, dy: -24)
                    for index in parts.indices.reversed() where reach.intersects(parts[index]) {
                        cluster.append(parts.remove(at: index))
                    }
                    offset += 1
                }
                if cluster.count >= 2 { clusters.append(cluster) }
            }
            return clusters
        }

        // A paragraph-relative Word anchor gives dimensions but no page origin.
        // Consider only isolated bands of visible content, with whitespace on
        // both sides. Never choose between two equally plausible objects.
        func bands() -> [CGRect] {
            var result = [CGRect](), current = CGRect.null
            for y in 0..<Int(ceil(area.height)) {
                guard let line = ink(in: CGRect(x: 0, y: CGFloat(y), width: area.width, height: 1)) else { continue }
                if !current.isNull && line.minY - current.maxY > 5 {
                    result.append(current)
                    current = .null
                }
                current = current.union(line)
            }
            if !current.isNull { result.append(current) }
            return result.filter { $0.width >= 36 && $0.height >= 30 }
        }
    }

    private static func connectedBounds(_ records: [Record], key: String) -> CGRect? {
        guard !records.isEmpty, records.count <= 128 else { return nil }
        var boxes = [CGRect]()
        for record in records {
            guard let v = (record[key] as? [NSNumber])?.map(\.doubleValue), v.count == 4,
                  v.allSatisfy({ $0.isFinite && $0 >= 0 && $0 < 100_000 }), v[2] > 0, v[3] > 0 else { return nil }
            boxes.append(CGRect(x: v[0], y: v[1], width: v[2], height: v[3]))
        }
        var connected = [boxes.removeLast()]
        while !boxes.isEmpty {
            guard let next = boxes.firstIndex(where: { box in
                connected.contains { $0.insetBy(dx: -12, dy: -12).intersects(box) }
            }) else { return nil }
            connected.append(boxes.remove(at: next))
        }
        return connected.reduce(CGRect.null) { $0.union($1) }
    }

    private static func refine(_ fallbacks: inout [Int: FallbackPage], objects: inout [Group],
                               sourceGeometry: [Record], markers: [Record], chartMarkers: [Record],
                               document: PDFDocument, entries: [Record], stats: inout [String:Int]) {
        guard !fallbacks.isEmpty else { return }
        let singleChart = chartMarkers.count == 1 && !objects.contains(where: { $0.chart }) &&
            fallbacks.values.reduce(0) { $0 + $1.chartRows } == 1
        var categories = Set<String>()
        if singleChart, let entryID = chartMarkers[0]["entryId"] as? String, let blockID = chartMarkers[0]["blockId"] as? String,
           let blocks = entries.first(where: { $0["id"] as? String == entryID })?["blocks"] as? [Record],
           let series = blocks.first(where: { $0["id"] as? String == blockID })?["series"] as? [Record] {
            for row in series {
                for name in row["labels"] as? [String] ?? [] where categories.count < 256 {
                    let label = normalized(name)
                    if !label.isEmpty && label.contains(where: \.isLetter) { categories.insert(label) }
                }
            }
        }
        let source = Dictionary(grouping: sourceGeometry) { $0["page"] as? Int ?? 0 }
        let drawingHints = markers.compactMap { marker -> (Set<String>,Record)? in
            let labels = Set((marker["labels"] as? [String] ?? []).map(normalized).filter { !$0.isEmpty })
            guard !labels.isEmpty, !objects.contains(where: { !$0.chart && labels.isSubset(of: $0.labels) }),
                  fallbacks.values.filter({ labels.isSubset(of: $0.drawingLabels) }).count == 1 else { return nil }
            return (labels, marker)
        }
        for number in fallbacks.keys.sorted() {
            guard var missing = fallbacks[number], let page = document.page(at: number - 1),
                  let ink = PageInk(page) else { continue }
            for chart in [true, false] {
                let count = chart ? missing.chartRows : missing.drawingRows
                guard count > 0, (!chart || count == 1),
                      !objects.contains(where: { $0.page == number && $0.chart == chart }) else { continue }
                let native = (source[number] ?? []).filter { $0["kind"] as? String == (chart ? "chart" : "drawing") }
                let labels: Set<String> = chart ? [] : missing.drawingLabels
                let hints = chart ? (singleChart ? chartMarkers : []) :
                    drawingHints.filter { $0.0.isSubset(of: labels) }.map { $0.1 }
                let exported = Set(hints.flatMap { $0["labels"] as? [String] ?? [] }.map(normalized).filter { !$0.isEmpty })
                func caption(_ box: CGRect) -> String {
                    let bounds = Group(page: number, box: box, labels: []).pdfBox(on: page)
                    return normalized(page.selection(for: bounds)?.string ?? "")
                }
                func matches(_ box: CGRect) -> Bool {
                    guard ink.verifies(box) else { return false }
                    if labels.isEmpty { return true }
                    let content = caption(box)
                    return labels.allSatisfy { content.contains($0) }
                }
                // Pages counts one row per group label. Word can supply one
                // rectangle for the entire group, including its connectors.
                let grouped = !chart && hints.count == 1 && labels.count >= 2 && labels == exported
                var box: CGRect?
                var origin = "pagesObjectCrops"
                if native.count == count, let rect = connectedBounds(native, key: "bounds"), matches(rect) {
                    box = rect
                } else if hints.count == count || grouped, let rect = connectedBounds(hints, key: "objectBounds"), matches(rect) {
                    box = rect
                    origin = "wordObjectCrops"
                } else if hints.count == 1, count == 1 || grouped, let size = (hints[0]["objectSize"] as? [NSNumber])?.map(\.doubleValue),
                          size.count == 2, size.allSatisfy({ $0.isFinite && $0 > 0 }) {
                    let candidates = ink.bands().filter {
                        abs($0.width - size[0]) <= max(2, size[0] * 0.06) &&
                        abs($0.height - size[1]) <= max(2, size[1] * 0.06) && matches($0) && ink.hasRule(in: $0)
                    }
                    if candidates.count == 1 { box = candidates[0] }
                    origin = "wordObjectCrops"
                }
                // Protected packages can lack readable coordinates in both sources.
                // Require matching source labels and no unrelated words in the band.
                // Word positions can be stale after reflow. Test independent
                // source labels even when a size or position was supplied.
                let labelEvidence = chart ? exported.contains(where: { $0.count >= 5 }) :
                    (labels.count >= 2 && (exported == labels || exported.contains(where: { $0.count >= 10 })))
                if box == nil, labelEvidence {
                    let candidates = ink.bands().filter { rect in
                        guard ink.verifies(rect), ink.hasRule(in: rect) else { return false }
                        var remaining = caption(rect)
                        for label in (chart ? exported : labels).sorted(by: { $0.count > $1.count }) {
                            guard let range = remaining.range(of: label) else { return false }
                            remaining.removeSubrange(range)
                        }
                        if chart {
                            for category in categories.sorted(by: { $0.count > $1.count }) {
                                if let range = remaining.range(of: category) { remaining.removeSubrange(range) }
                            }
                            return remaining.filter(\.isNumber).count >= 3 &&
                                remaining.allSatisfy { $0.isNumber || ".,%+-−".contains($0) }
                        }
                        return remaining.isEmpty
                    }
                    if candidates.count == 1 { box = candidates[0] }
                    origin = "labeledObjectCrops"
                }
                // Individual labels may be split between lines or interwoven
                // across text boxes, and narrow boxes can hide overflow. Compare
                // visible letters against the labels without consuming prose.
                var connector = ConnectorEvidence.none
                if !chart, missing.connectors <= 1, labels.count >= 2, !exported.isEmpty,
                   labels.count <= 64, labels.joined().utf16.count <= 4096 {
                    let letters = { (s: String) in s.filter { $0.isLetter || $0.isNumber } }
                    let sourceLetters = letters(labels.joined())
                    let candidates = ink.figureClusters().compactMap { parts -> CGRect? in
                        let rect = parts.reduce(CGRect.null) { $0.union($1) }
                        guard ink.verifies(rect) else { return nil }
                        let arrows = parts.filter { part in
                            part.width >= 36 && part.width > 3 * part.height &&
                                letters(caption(part)).isEmpty
                        }
                        guard arrows.count == 1 else { return nil }
                        let visible = letters(caption(rect))
                        guard visible.count >= 8, visible.count <= sourceLetters.count else { return nil }
                        if visible.sorted() != sourceLetters.sorted() {
                            // Only accept clipped labels with a long, intact
                            // anchor and independent evidence for other shapes.
                            guard parts.count >= labels.count, visible.count * 2 >= sourceLetters.count,
                                  exported.map(letters).contains(where: { $0.count >= 10 && visible.contains($0) })
                            else { return nil }
                            var available = sourceLetters.reduce(into:[Character:Int]()) { $0[$1,default:0] += 1 }
                            for char in visible {
                                guard available[char,default:0] > 0 else { return nil }
                                available[char]! -= 1
                            }
                        }
                        return rect
                    }
                    if candidates.count == 1 {
                        box = candidates[0]
                        let reported = missing.connectors == 1 || (count == labels.count + 1 && exported == labels)
                        connector = reported ? .visibleAndReported : .visible
                        origin = "connectedDrawingCrops"
                    } else if !candidates.isEmpty {
                        box = nil
                    }
                }
                guard let box else { continue }
                objects.append(Group(page: number, box: box, labels: labels, chart: chart, recovered: true,
                                     soleChart: chart && singleChart, connector: connector))
                stats[origin, default: 0] += 1
                if chart { missing.chartRows = 0 }
                else { missing.drawingRows = 0; missing.drawingLabels.removeAll() }
            }
            fallbacks[number] = missing.chartRows + missing.drawingRows == 0 ? nil : missing
        }
    }

    private static func render(_ group: Group, document: PDFDocument, at destination: URL, fullPage: Bool = false) -> Bool {
        guard let page = document.page(at: group.page - 1)?.pageRef, fullPage || page.rotationAngle == 0 else { return false }
        let pageBox = page.getBoxRect(.mediaBox)
        let box = CGRect(x: pageBox.minX + group.box.minX, y: pageBox.maxY - group.box.maxY,
                         width: group.box.width, height: group.box.height)
        guard fullPage || pageBox.intersects(box) else { return false }
        let padding: CGFloat = group.chart && !group.recovered ? 0 : 5
        let crop = fullPage ? pageBox : box.insetBy(dx: -padding, dy: -padding).intersection(pageBox)
        guard crop.width.isFinite, crop.height.isFinite, crop.width > 0, crop.height > 0 else { return false }
        let rotated = fullPage && page.rotationAngle % 180 != 0
        let scale = min(fullPage ? 3 : 2, (fullPage ? 3600 : 2400) / max(crop.width, crop.height))
        let width = Int(ceil((rotated ? crop.height : crop.width) * scale))
        let height = Int(ceil((rotated ? crop.width : crop.height) * scale))
        guard width > 0, height > 0,
              let context = CGContext(data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: 0,
                                      space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue)
        else { return false }
        context.setFillColor(CGColor(gray: 1, alpha: 1))
        context.fill(CGRect(x: 0, y: 0, width: width, height: height))
        if fullPage {
            // getDrawingTransform fits down but never enlarges a page. Apply
            // the bitmap scale separately or the page occupies only its center.
            context.scaleBy(x: scale, y: scale)
            let target = CGRect(x: 0, y: 0, width: rotated ? crop.height : crop.width,
                                height: rotated ? crop.width : crop.height)
            context.concatenate(page.getDrawingTransform(.mediaBox, rect: target, rotate: 0, preserveAspectRatio: true))
        } else {
            context.scaleBy(x: scale, y: scale)
            context.translateBy(x: -crop.minX, y: -crop.minY)
        }
        context.drawPDFPage(page)
        guard let image = context.makeImage(),
              let output = CGImageDestinationCreateWithURL(destination as CFURL, UTType.png.identifier as CFString, 1, nil)
        else { return false }
        CGImageDestinationAddImage(output, image, nil)
        return CGImageDestinationFinalize(output)
    }

    // These references are for the import report. Never retain the text/labels
    // used to match drawings or add report fields to editable journal blocks.
    struct Recovery {
        var images = [String:(kind:String, page:Int)]()
        var missing = [(entryID:String, blockID:String)]()
        mutating func recordMissing(_ markers: [Record]) {
            for marker in markers {
                if let entry = marker["entryId"] as? String, let block = marker["blockId"] as? String {
                    missing.append((entry,block))
                }
            }
        }
    }

    @discardableResult
    static func restore(in scratch: URL, markers allMarkers: [Record], entries: inout [Record],
                        warnings: inout [String], stats: inout [String: Int], sourceGeometry: [Record] = []) -> Recovery {
        var recovery = Recovery()
        let pdf = scratch.appendingPathComponent("diagrams.pdf")
        let markers = allMarkers.filter { $0["kind"] as? String != "chart" }
        let chartMarkers = allMarkers.filter { $0["kind"] as? String == "chart" }
        guard FileManager.default.fileExists(atPath: pdf.path), let document = PDFDocument(url: pdf) else {
            reportFallbacks(markers, entries: entries, warnings: &warnings, stats: &stats)
            recovery.recordMissing(markers)
            return recovery
        }
        restoreClips(in: scratch, document: document, entries: &entries, warnings: &warnings, stats: &stats)
        var pageFallbacks = [Int: FallbackPage]()
        var objects = groups(in: scratch, document: document, pageFallbacks: &pageFallbacks)
        refine(&pageFallbacks, objects: &objects, sourceGeometry: sourceGeometry, markers: markers,
               chartMarkers: chartMarkers, document: document, entries: entries, stats: &stats)
        restoreCharts(objects.filter(\.chart), markers: chartMarkers, document: document, scratch: scratch,
                      entries: &entries, warnings: &warnings, stats: &stats, recovery: &recovery)
        let groups = objects.filter { !$0.chart }.sorted {
            ($0.page, $0.box.minY, $0.box.minX) < ($1.page, $1.box.minY, $1.box.minX)
        }
        stats["drawingGroups"] = groups.count
        var matches = [Int: [Int]](), pageText = [Int: String]()
        for (index, marker) in markers.enumerated() {
            let labels = Set((marker["labels"] as? [String] ?? []).map(normalized).filter { !$0.isEmpty })
            let context = ["contextBefore", "contextAfter"].compactMap { marker[$0] as? String }.map(normalized).filter { $0.count >= 8 }
            if !labels.isEmpty && pageFallbacks.values.contains(where: { labels.isSubset(of: $0.drawingLabels) }) { continue }
            let candidates = groups.indices.filter { i in
                if !labels.isEmpty { return labels.isSubset(of: groups[i].labels) }
                // Context on the same page doesn't distinguish multiple
                // empty Word objects. Use the contiguous marker check below.
                guard !context.isEmpty, !(groups[i].connector != .none && marker["empty"] as? Bool == true) else { return false }
                let page = groups[i].page
                if pageText[page] == nil { pageText[page] = normalized(document.page(at: page - 1)?.string ?? "") }
                return context.contains { pageText[page]!.contains($0) }
            }
            if candidates.count == 1 { matches[candidates[0], default: []].append(index) }
        }
        // Word may give the connector a blank block without a label. Require
        // one visible connector and exactly one matching blank within the
        // contiguous run of shape markers. Never match on entry date alone.
        let markerIDs = Set(allMarkers.flatMap { $0["blockIds"] as? [String] ?? [] })
        var connectorCandidates = [Int: [Int]]()
        for i in groups.indices where groups[i].connector != .none {
            let labeled = (matches[i] ?? []).filter { !(markers[$0]["labels"] as? [String] ?? []).isEmpty }
            guard let first = labeled.first, let entry = markers[first]["entryId"] as? String,
                  labeled.allSatisfy({ markers[$0]["entryId"] as? String == entry }),
                  let blocks = entries.first(where: { $0["id"] as? String == entry })?["blocks"] as? [Record]
            else { continue }
            let anchors = Set(labeled.flatMap { markers[$0]["blockIds"] as? [String] ?? [] })
            let blankIDs = markers.indices.filter { index in
                let marker = markers[index]
                return marker["entryId"] as? String == entry && marker["empty"] as? Bool == true &&
                       (marker["labels"] as? [String] ?? []).isEmpty
            }
            let blank = Set(blankIDs.compactMap { markers[$0]["blockId"] as? String })
            // Floating drawings can be anchored on separate empty lines. Ignore
            // only plain spacers for adjacency, never a marker or a table cell.
            let ids = blocks.compactMap { block -> String? in
                let id = block["id"] as? String ?? ""
                if !markerIDs.contains(id), block["type"] as? String == "text",
                   let text = block["text"] as? String, text.allSatisfy(\.isWhitespace),
                   block.keys.allSatisfy({ ["id","type","text","runs"].contains($0) }),
                   (block["runs"] as? [Record] ?? []).allSatisfy({ run in
                       run.keys.allSatisfy { $0 == "text" || $0 == "softBreak" }
                   }) { return nil }
                return id
            }
            guard let firstIndex = ids.firstIndex(where: anchors.contains),
                  let lastIndex = ids.lastIndex(where: anchors.contains) else { continue }
            var low = firstIndex, high = lastIndex
            while low > 0 && blank.contains(ids[low-1]) { low -= 1 }
            while high + 1 < ids.count && blank.contains(ids[high+1]) { high += 1 }
            let run = Set(ids[low...high])
            guard run.isSubset(of: anchors.union(blank)), run.intersection(blank).count == 1,
                  let markerIndex = blankIDs.first(where: { run.contains(markers[$0]["blockId"] as? String ?? "") }),
                  !matches.values.contains(where: { $0.contains(markerIndex) }) else { continue }
            // A grouped connector may be absent from the Pages object list.
            // Require Word to confirm the shape in that case. A known non-line
            // must never be satisfied by a nearby arrow.
            let line = markers[markerIndex]["connector"] as? Bool
            guard line == true || (line == nil && groups[i].connector == .visibleAndReported) else { continue }
            connectorCandidates[markerIndex,default:[]].append(i)
        }
        for (marker, candidates) in connectorCandidates where candidates.count == 1 {
            matches[candidates[0],default:[]].append(marker)
        }
        var matchedIDs = Set<String>(), placed = 0, unavailable = 0
        var unplaced = [Record]()
        for (groupID, group) in groups.enumerated() {
            let name = UUID().uuidString + ".png"
            let output = scratch.appendingPathComponent("attachments").appendingPathComponent(name)
            guard render(group, document: document, at: output) else {
                try? FileManager.default.removeItem(at: output)
                unavailable += 1
                continue
            }
            var image: Record = ["type": "media", "id": UUID().uuidString,
                                 "items": [["type": "image", "src": "../media/" + name, "name": "Diagram"]]]
            recovery.images["../media/" + name] = ("diagram",group.page)
            let records = (matches[groupID] ?? []).map { markers[$0] }
            let ids = Set(records.flatMap { $0["blockIds"] as? [String] ?? [] })
            guard let entryID = records.first?["entryId"] as? String,
                  records.allSatisfy({ $0["entryId"] as? String == entryID }),
                  let e = entries.firstIndex(where: { $0["id"] as? String == entryID }),
                  let blocks = entries[e]["blocks"] as? [Record],
                  !ids.isEmpty, ids.isSubset(of: Set(blocks.compactMap { $0["id"] as? String })),
                  let first = blocks.firstIndex(where: { ids.contains($0["id"] as? String ?? "") })
            else {
                unplaced.append(["type": "text", "id": UUID().uuidString, "text": "Page " + String(group.page)])
                unplaced.append(image)
                continue
            }
            // A shape can contain linked text or Saved passages. Retain those blocks alongside the diagram.
            let saved = (entries[e]["bookmarks"] as? [Record] ?? []).flatMap { $0["segments"] as? [Record] ?? [] }
            let savedIDs = Set(saved.compactMap { $0["fieldId"] as? String })
            image["table"] = blocks[first]["table"]
            var updated = [Record]()
            for (i, block) in blocks.enumerated() {
                if i == first { updated.append(image) }
                let id = block["id"] as? String ?? ""
                let hasFormatting = (block["runs"] as? [Record] ?? []).contains { $0["href"] != nil || $0["highlightColor"] != nil }
                if group.recovered || !ids.contains(id) || savedIDs.contains(id) || block["type"] as? String != "text" || hasFormatting { updated.append(block) }
            }
            if updated.last?["type"] as? String != "text" {
                updated.append(["id": UUID().uuidString, "type": "text", "text": ""])
            }
            entries[e]["blocks"] = updated
            matchedIDs.formUnion(ids)
            placed += 1
        }
        let captured = groups.count - unavailable
        let separatelySaved = captured - placed
        matchedIDs.formUnion(restorePages(pageFallbacks, objects: objects, markers: markers, chartMarkers: chartMarkers,
                                         document: document, scratch: scratch, entries: &entries, warnings: &warnings, stats: &stats, recovery: &recovery))
        if !unplaced.isEmpty {
            unplaced.append(["type": "text", "id": UUID().uuidString, "text": ""])
            entries.append(["id": UUID().uuidString, "date": "", "title": "Recovered drawings", "blocks": unplaced])
            warnings.append("Drawings saved with their original page numbers in the undated Recovered drawings entry (\(separatelySaved)). Their entry positions could not be confirmed.")
        }
        let recoveredEmpty = markers.filter {
            $0["countedEmpty"] as? Bool == true && matchedIDs.contains($0["blockId"] as? String ?? "")
        }.count
        if recoveredEmpty > 0 { stats["recoveredEmptyDrawings"] = recoveredEmpty }
        let unmatched = markers.filter { !matchedIDs.contains($0["blockId"] as? String ?? "") }
        reportFallbacks(unmatched, entries: entries, warnings: &warnings, stats: &stats)
        if unavailable > 0 {
            warnings.append("Pages drawing groups that could not be captured as images (\(unavailable)).")
        }
        if objects.isEmpty && pageFallbacks.isEmpty && allMarkers.isEmpty &&
            !FileManager.default.fileExists(atPath: scratch.appendingPathComponent("clip-geometry.plist").path) {
            warnings.append("The Pages drawing export contained no usable object geometry.")
        }
        stats["diagrams"] = captured
        stats["drawingsPlaced"] = placed
        stats["drawingsUnplaced"] = separatelySaved
        stats["drawingsUnavailable"] = unavailable
        recovery.recordMissing(unmatched)
        return recovery
    }
}

private extension ImportDiagrams {
    static func reportFallbacks(_ markers: [Record], entries: [Record], warnings: inout [String], stats: inout [String: Int]) {
        let empty = markers.filter { $0["empty"] as? Bool == true }
        stats["drawingFallbacks"] = markers.count
        stats["emptyDrawingFallbacks"] = empty.count
        guard !markers.isEmpty else { return }
        func location(_ records: [Record]) -> String {
            let ids = Set(records.compactMap { $0["entryId"] as? String })
            let dates = Set(entries.compactMap { entry -> String? in
                guard let id = entry["id"] as? String, ids.contains(id), let date = entry["date"] as? String,
                      date.range(of: "^[0-9]{4}-[0-9]{2}-[0-9]{2}$", options: .regularExpression) != nil else { return nil }
                return date
            })
            return dates.isEmpty ? "" : " Check the original for " + dates.sorted().joined(separator: ", ") + "."
        }
        if !empty.isEmpty {
            let overlap = empty.filter { $0["countedEmpty"] as? Bool == true }.count
            let note = overlap == 0 ? "" : " The count of Word objects with no readable content already includes \(overlap) of these."
            warnings.append("Word drawing placeholders left empty because no Pages image matched (\(empty.count))." + note + location(empty))
        }
        let retained = markers.filter { $0["empty"] as? Bool != true }
        if !retained.isEmpty {
            warnings.append("Word drawing placeholders without a matching Pages image (\(retained.count)). Their imported content was kept." + location(retained))
        }
    }

    private static func restorePages(_ pages: [Int: FallbackPage], objects: [Group], markers: [Record], chartMarkers: [Record],
                                     document: PDFDocument, scratch: URL, entries: inout [Record],
                                     warnings: inout [String], stats: inout [String: Int], recovery: inout Recovery) -> Set<String> {
        guard !pages.isEmpty else { return [] }
        let totalCharts = objects.filter(\.chart).count + pages.values.reduce(0) { $0 + $1.chartRows }
        var anchored = [Int: [Record]]()
        for marker in markers {
            let labels = Set((marker["labels"] as? [String] ?? []).map(normalized).filter { !$0.isEmpty })
            guard !labels.isEmpty, !objects.contains(where: { !$0.chart && labels.isSubset(of: $0.labels) }) else { continue }
            let candidates = pages.keys.filter { labels.isSubset(of: pages[$0]!.drawingLabels) }
            if candidates.count == 1 { anchored[candidates[0], default: []].append(marker) }
        }
        var unplaced = [Record](), matchedIDs = Set<String>()
        var placed = [Int](), separate = [Int](), failed = [Int]()
        for number in pages.keys.sorted() {
            let page = pages[number]!
            let filename = UUID().uuidString + ".png"
            let output = scratch.appendingPathComponent("attachments").appendingPathComponent(filename)
            let group = Group(page: number, box: .zero, labels: [])
            guard render(group, document: document, at: output, fullPage: true) else {
                try? FileManager.default.removeItem(at: output)
                failed.append(number)
                continue
            }
            let src = "../media/" + filename
            recovery.images[src] = ("sourcePage",number)
            stats["sourcePagesRecovered", default: 0] += 1
            if page.drawingRows > 0 { stats["drawingPagesRecovered", default: 0] += 1 }
            if page.chartRows > 0 { stats["chartPagesRecovered", default: 0] += 1 }
            // A sole native chart and a sole Word chart identify the same document object.
            // A Word picture (even a chart poster) does not establish that identity.
            if page.chartRows == 1, totalCharts == 1, chartMarkers.count == 1,
               let entryID = chartMarkers[0]["entryId"] as? String, let id = chartMarkers[0]["blockId"] as? String,
               let e = entries.firstIndex(where: { $0["id"] as? String == entryID }),
               var blocks = entries[e]["blocks"] as? [Record],
               let b = blocks.firstIndex(where: { $0["id"] as? String == id && $0["type"] as? String == "chart" }) {
                blocks[b]["preview"] = src
                blocks[b]["previewPage"] = number
                entries[e]["blocks"] = blocks
                placed.append(number)
                continue
            }
            var image: Record = ["type": "media", "id": UUID().uuidString,
                                 "items": [["type": "image", "src": src, "name": "Original Pages page " + String(number)]]]
            let records = anchored[number] ?? []
            let ids = Set(records.compactMap { $0["blockId"] as? String })
            if let entryID = records.first?["entryId"] as? String, records.allSatisfy({ $0["entryId"] as? String == entryID }),
               let e = entries.firstIndex(where: { $0["id"] as? String == entryID }),
               var blocks = entries[e]["blocks"] as? [Record], !ids.isEmpty,
               ids.isSubset(of: Set(blocks.compactMap { $0["id"] as? String })),
               let b = blocks.firstIndex(where: { ids.contains($0["id"] as? String ?? "") }) {
                image["table"] = blocks[b]["table"]
                blocks.insert(image, at: b)
                entries[e]["blocks"] = blocks
                matchedIDs.formUnion(ids)
                placed.append(number)
            } else {
                separate.append(number)
                unplaced.append(["type": "text", "id": UUID().uuidString, "text": "Page " + String(number)])
                unplaced.append(image)
            }
        }
        if !unplaced.isEmpty {
            unplaced.append(["type": "text", "id": UUID().uuidString, "text": ""])
            entries.append(["id": UUID().uuidString, "date": "", "title": "Recovered pages", "blocks": unplaced])
        }
        func pageList(_ numbers: [Int]) -> String {
            (numbers.count == 1 ? "Page " : "Pages ") + numbers.map(String.init).joined(separator: ", ")
        }
        for (numbers, destination) in [(placed, "alongside the imported content"), (separate, "in the undated Recovered pages entry")] where !numbers.isEmpty {
            let verb = numbers.count == 1 ? "was" : "were"
            warnings.append("\(pageList(numbers)) \(verb) saved in full \(destination) because Pages supplied no usable bounds for some drawings or charts.")
        }
        if !failed.isEmpty { warnings.append("\(pageList(failed)) could not be rendered.") }
        return matchedIDs
    }

    // Word sometimes exports the whole Pages chart as an ordinary image. Only
    // reuse it if its aspect ratio and sampled pixels match the original chart.
    static func thumbnail(at url: URL) -> (aspect: Double, pixels: [UInt8])? {
        guard let source = CGImageSourceCreateWithURL(url as CFURL, nil),
              let image = CGImageSourceCreateThumbnailAtIndex(source, 0, [
                kCGImageSourceCreateThumbnailFromImageAlways: true,
                kCGImageSourceCreateThumbnailWithTransform: true,
                kCGImageSourceThumbnailMaxPixelSize: 256
              ] as CFDictionary) else { return nil }
        var pixels = [UInt8](repeating: 255, count: 48*48*4)
        let drawn = pixels.withUnsafeMutableBytes { bytes -> Bool in
            guard let ctx = CGContext(data: bytes.baseAddress, width: 48, height: 48, bitsPerComponent: 8,
                                      bytesPerRow: 48*4, space: CGColorSpaceCreateDeviceRGB(),
                                      bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue) else { return false }
            ctx.interpolationQuality = .high
            ctx.draw(image, in: CGRect(x: 0, y: 0, width: 48, height: 48))
            return true
        }
        return drawn ? (Double(image.width)/Double(image.height), pixels) : nil
    }

    static func containsPoster(_ blocks: [Record], matching url: URL) -> Bool {
        let items = blocks.flatMap { $0["items"] as? [Record] ?? [] }.filter { $0["type"] as? String == "image" }
        guard !items.isEmpty, let sample = thumbnail(at: url) else { return false }
        for item in items {
            guard let src = item["src"] as? String, src.hasPrefix("../media/") else { continue }
            let name = String(src.dropFirst("../media/".count))
            guard !name.isEmpty, !name.contains("/"), name != ".", name != "..",
                  let other = thumbnail(at: url.deletingLastPathComponent().appendingPathComponent(name)),
                  abs(sample.aspect / other.aspect - 1) < 0.08 else { continue }
            var difference = 0, ink = 0
            for i in stride(from: 0, to: sample.pixels.count, by: 4) {
                for j in i..<(i+3) {
                    difference += abs(Int(sample.pixels[j]) - Int(other.pixels[j]))
                    ink += 255 - min(Int(sample.pixels[j]), Int(other.pixels[j]))
                }
            }
            if ink > 1000 && Double(difference) <= Double(ink)*0.12 { return true }
        }
        return false
    }

    // Pages can export playable files beside the Word document. Match each
    // original filename once, then independently verify the surrounding prose.
    static func restoreClips(in scratch: URL, document: PDFDocument, entries: inout [Record],
                             warnings: inout [String], stats: inout [String:Int]) {
        let file = scratch.appendingPathComponent("clip-geometry.plist")
        guard let last = entries.indices.last, entries[last]["title"] as? String == "Recovered media",
              entries[last]["date"] as? String == "", let recovered = entries[last]["blocks"] as? [Record],
              recovered.count > 1, recovered.last?["text"] as? String == "",
              let size = try? file.resourceValues(forKeys: [.fileSizeKey]).fileSize, size <= 8 << 20,
              let data = try? Data(contentsOf: file),
              let rows = try? PropertyListSerialization.propertyList(from: data, format: nil) as? [[Any]],
              rows.allSatisfy({ $0.count == 7 && $0[5] is String && $0[6] is String }) else { return }
        let byName = Dictionary(grouping: rows) { ($0[6] as! String).lowercased() }
        var text = [ChartText](), counts = [String:Int]()
        for (index, entry) in entries.enumerated() {
            for block in entry["blocks"] as? [Record] ?? [] {
                for item in block["items"] as? [Record] ?? [] {
                    if let name = item["name"] as? String { counts[name.lowercased(), default:0] += 1 }
                }
                if index != last, let id = block["id"] as? String, let body = block["text"] as? String,
                   !body.isEmpty, block["table"] == nil {
                    text.append(ChartText(entry:index, block:id, text:normalized(body)))
                }
            }
        }
        var targets = [String:[(Int,ChartGap)]]()
        for (i, block) in recovered.dropLast().enumerated() {
            guard block["type"] as? String == "media", let items = block["items"] as? [Record], items.count == 1,
                  let name = (items[0]["name"] as? String)?.lowercased(), !name.isEmpty, counts[name] == 1,
                  let matches = byName[name], matches.count == 1 else { continue }
            let row = matches[0]
            guard let kind = row[5] as? String, ["video","audio"].contains(kind), items[0]["type"] as? String == kind,
                  let n = row[0] as? Int, n > 0, n <= document.pageCount,
                  let page = document.page(at:n-1), page.rotation == 0,
                  let x = row[1] as? Double, let y = row[2] as? Double, let w = row[3] as? Double, let h = row[4] as? Double,
                  [x,y,w,h].allSatisfy(\.isFinite), w > 0, h > 0 else { continue }
            let box = Group(page:n, box:CGRect(x:x, y:y, width:w, height:h), labels:[]).pdfBox(on:page)
            let bounds = page.bounds(for:.mediaBox)
            guard bounds.contains(box), let selections = page.selection(for:bounds)?.selectionsByLine() else { continue }
            let lines = selections.map { ($0.bounds(for:page), normalized($0.string ?? "")) }
            guard !lines.contains(where: { $0.0.intersects(box) }),
                  let gap = chartGap(box, lines:lines.map { ($0.0, $0.1.count >= 8 ? $0.1 : "") }, text:text)
            else { continue }
            targets[gap.after, default:[]].append((i,gap))
        }
        var placed = Set<Int>()
        for matches in targets.values where matches.count == 1 {
            let (i,gap) = matches[0]
            guard var blocks = entries[gap.entry]["blocks"] as? [Record],
                  let before = blocks.firstIndex(where: { $0["id"] as? String == gap.before }),
                  let after = blocks.firstIndex(where: { $0["id"] as? String == gap.after }), before < after,
                  blocks[(before+1)..<after].allSatisfy({ block in
                      if block["type"] as? String == "text" { return block["text"] as? String == "" }
                      return (block["items"] as? [Record])?.allSatisfy { $0["type"] as? String == "image" } == true
                  }) else { continue }
            blocks.insert(recovered[i], at:after)
            entries[gap.entry]["blocks"] = blocks
            placed.insert(i)
        }
        guard !placed.isEmpty else { return }
        let remaining = recovered.count - 1 - placed.count
        if remaining == 0 { entries.removeLast() }
        else { entries[last]["blocks"] = recovered.indices.filter { !placed.contains($0) }.map { recovered[$0] } }
        stats["clipsPlaced"] = placed.count
        warnings.removeAll { $0.hasPrefix("Exported clips placed in the undated Recovered media entry") }
        if remaining > 0 { warnings.append("Clips with unconfirmed positions remain in Recovered media (\(remaining)).") }
    }


    struct ChartGap {
        let entry: Int
        let before, after: String
    }

    struct ChartText {
        let entry: Int
        let block: String
        let text: String
    }

    // Pages may omit a chart completely from its Word export. Locate its original
    // gap using the nearest printed lines above and below it on the PDF page.
    static func chartGap(_ box: CGRect, lines: [(CGRect,String)], text: [ChartText]) -> ChartGap? {
        let nearby = lines.filter { $0.0.maxX >= box.minX && $0.0.minX <= box.maxX }
        guard let above = nearby.filter({ $0.0.minY >= box.maxY - 1 }).min(by: { $0.0.minY < $1.0.minY }),
              let below = nearby.filter({ $0.0.maxY <= box.minY + 1 }).max(by: { $0.0.maxY < $1.0.maxY })
        else { return nil }
        let before = text.filter { $0.text.hasSuffix(above.1) }
        let after = text.filter { $0.text.hasPrefix(below.1) }
        guard before.count == 1, after.count == 1, before[0].entry == after[0].entry, before[0].block != after[0].block
        else { return nil }
        return ChartGap(entry: before[0].entry, before: before[0].block, after: after[0].block)
    }

    private static func restoreCharts(_ charts: [Group], markers: [Record], document: PDFDocument, scratch: URL,
                              entries: inout [Record], warnings: inout [String], stats: inout [String:Int], recovery: inout Recovery) {
        guard !charts.isEmpty else { return }
        let ordered = charts.sorted { ($0.page, $0.box.minY, $0.box.minX) < ($1.page, $1.box.minY, $1.box.minX) }
        var sourceText = [ChartText]()
        for (index, entry) in entries.enumerated() {
            for block in entry["blocks"] as? [Record] ?? [] {
                guard let id = block["id"] as? String, let body = block["text"] as? String, !body.isEmpty,
                      block["table"] == nil else { continue }
                sourceText.append(ChartText(entry: index, block: id, text: normalized(body)))
            }
        }
        var linesByPage = [Int:[(CGRect,String)]]()
        var gaps = [ChartGap?](), candidates = [[Int]]()
        for chart in ordered {
            guard let page = document.page(at: chart.page - 1), page.rotation == 0 else {
                gaps.append(nil); candidates.append([]); continue
            }
            let box = chart.pdfBox(on: page)
            if linesByPage[chart.page] == nil {
                let lines = page.selection(for: page.bounds(for: .mediaBox))?.selectionsByLine() ?? []
                linesByPage[chart.page] = lines.compactMap { line in
                    let value = normalized(line.string ?? "")
                    return value.count >= 8 ? (line.bounds(for: page),value) : nil
                }
            }
            let gap = chartGap(box, lines: linesByPage[chart.page] ?? [], text: sourceText)
            gaps.append(gap)
            let caption = normalized(page.selection(for: box)?.string ?? "")
            var neighboring = Set<String>()
            if let gap, let blocks = entries[gap.entry]["blocks"] as? [Record],
               let left = blocks.firstIndex(where: { $0["id"] as? String == gap.before }),
               let right = blocks.firstIndex(where: { $0["id"] as? String == gap.after }), left < right {
                neighboring = Set(blocks[(left+1)..<right].compactMap { $0["id"] as? String })
            }
            let inGap = markers.indices.filter { neighboring.contains(markers[$0]["blockId"] as? String ?? "") }
            let pool = inGap.isEmpty ? Array(markers.indices) : inGap
            let labeled = pool.filter { i in
                (markers[i]["labels"] as? [String] ?? []).map(normalized).contains {
                    !$0.isEmpty && (chart.labels.contains($0) || caption.contains($0))
                }
            }
            if chart.soleChart { candidates.append([0]) }
            else if !labeled.isEmpty { candidates.append(labeled) }
            else if !inGap.isEmpty { candidates.append(inGap) }
            else { candidates.append([]) }
        }
        var unplaced = [Record](), newIDs = Set<String>(), unavailable = 0
        let useCounts = candidates.flatMap { $0 }.reduce(into: [Int:Int]()) { $0[$1, default: 0] += 1 }
        for (i, chart) in ordered.enumerated() {
            let name = UUID().uuidString + ".png"
            let src = "../media/" + name
            let output = scratch.appendingPathComponent("attachments").appendingPathComponent(name)
            let hits = candidates[i]
            var destination: (entry: Int, block: Int)?
            if hits.count == 1, useCounts[hits[0]] == 1 {
                let marker = markers[hits[0]]
                if let entryID = marker["entryId"] as? String, let blockID = marker["blockId"] as? String,
                   let e = entries.firstIndex(where: { $0["id"] as? String == entryID }),
                   let blocks = entries[e]["blocks"] as? [Record],
                   let b = blocks.firstIndex(where: { $0["id"] as? String == blockID }) {
                    if blocks[b]["type"] as? String == "media" { continue } // Word supplied the poster.
                    if blocks[b]["type"] as? String == "chart" { destination = (e,b) }
                }
            }
            guard render(chart, document: document, at: output) else {
                try? FileManager.default.removeItem(at: output)
                unavailable += 1
                continue
            }
            recovery.images[src] = ("chart",chart.page)
            if let destination, var blocks = entries[destination.entry]["blocks"] as? [Record] {
                blocks[destination.block]["preview"] = src
                entries[destination.entry]["blocks"] = blocks
                continue
            }
            let id = UUID().uuidString
            let image: Record = ["id":id, "type":"media", "items":[["type":"image","name":"Chart","src":src]]]
            if hits.isEmpty, let gap = gaps[i], var blocks = entries[gap.entry]["blocks"] as? [Record],
               let left = blocks.firstIndex(where: { $0["id"] as? String == gap.before }),
               let right = blocks.firstIndex(where: { $0["id"] as? String == gap.after }), left < right {
                let between = blocks[(left+1)..<right]
                if containsPoster(between.filter { !newIDs.contains($0["id"] as? String ?? "") }, matching: output) {
                    try? FileManager.default.removeItem(at: output)
                    recovery.images.removeValue(forKey: src)
                    stats["charts", default: 0] += 1
                    continue
                }
                if between.allSatisfy({ block in
                   newIDs.contains(block["id"] as? String ?? "") ||
                       (block["type"] as? String == "text" && block["table"] == nil &&
                        (block["text"] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                }) {
                    blocks.insert(image, at: right)
                    entries[gap.entry]["blocks"] = blocks
                    newIDs.insert(id)
                    stats["charts", default: 0] += 1
                    continue
                }
            }
            unplaced.append(["type":"text","id":UUID().uuidString,"text":"Page " + String(chart.page)])
            unplaced.append(image)
            if hits.isEmpty { stats["charts", default: 0] += 1 }
        }
        if !unplaced.isEmpty {
            unplaced.append(["id": UUID().uuidString, "type":"text","text":""])
            entries.append(["id":UUID().uuidString,"date":"","title":"Recovered charts","blocks":unplaced])
            warnings.append("Charts whose position could not be confirmed appear in the Recovered charts entry with their source page numbers.")
        }
        if unavailable > 0 { warnings.append("A Pages chart could not be captured as an image. Any chart data in the Word export was kept.") }
    }
}
