import AppKit

@main
struct MediaFilePickerCheck {
    @MainActor static func main() {
        let app = NSApplication.shared
        BackgroundTestUI.configure(app)
        let window = BackgroundTestWindow(contentRect:NSRect(x:-4000,y:-4000,width:640,height:480),styleMask:[.titled],backing:.buffered,defer:false)
        BackgroundTestUI.show(window)
        let fixture = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try! FileManager.default.createDirectory(at:fixture, withIntermediateDirectories:false)
        defer { try? FileManager.default.removeItem(at:fixture) }
        let picker = MediaFilePicker()
        precondition(picker.panel == nil && window.attachedSheet == nil, "Opening an editor must not launch a file service")
        let preparationStart = ProcessInfo.processInfo.systemUptime
        let prepared = picker.prepare(audioOnly:true)
        let preparation = Int((ProcessInfo.processInfo.systemUptime-preparationStart)*1000)
        BackgroundTestUI.prepare(prepared)
        prepared.directoryURL = fixture
        precondition(window.attachedSheet == nil && !prepared.isVisible && !prepared.allowsMultipleSelection)
        precondition(prepared.allowedContentTypes == [.audio] && picker.prepare(audioOnly:true) === prepared)
        var attempts = 0, latencies = [Int]()
        func choose() {
            let start = ProcessInfo.processInfo.systemUptime
            let song = attempts != 1
            picker.choose(in: window,audioOnly:song) { urls in
                precondition(urls.isEmpty)
                attempts += 1
                if attempts < 3 { DispatchQueue.main.asyncAfter(deadline:.now()+0.1) { choose() } }
                else { app.stop(nil) }
            }
            precondition(picker.panel === prepared && window.attachedSheet === prepared && prepared.isVisible)
            precondition(prepared.alphaValue == 0 && !app.isActive, "The file picker must stay in the background")
            precondition(prepared.allowsMultipleSelection == !song)
            precondition(song ? prepared.allowedContentTypes == [.audio] : prepared.allowedContentTypes.contains(.image))
            latencies.append(Int((ProcessInfo.processInfo.systemUptime-start)*1000))
            DispatchQueue.main.asyncAfter(deadline:.now()+0.1) { prepared.cancel(nil) }
        }
        DispatchQueue.main.async { choose() }
        app.run()
        picker.clear()
        precondition(picker.panel == nil && attempts == 3)
        print("PASS audio panel prepared in \(preparation) ms before the click, sheet reused for audio and general files, cancellation and release. Click to attached sheet \(latencies) ms.")
    }
}
