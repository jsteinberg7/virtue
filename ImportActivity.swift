import AppKit

/// A sheet for the actual stages of a document conversion. Pages has no reliable
/// percentage estimate, so mark completed steps and time the outstanding work.
@MainActor final class ImportActivity: NSObject {
    typealias Step = JournalImport.Step
    let panel: NSPanel
    let cancellation = Progress(totalUnitCount:1)
    private let steps: [Step]
    private let help = NSTextField(wrappingLabelWithString:"")
    private let elapsed = NSTextField(labelWithString:"0:00")
    private let spinner = NSProgressIndicator()
    private let cancelButton = NSButton(title:"Cancel",target:nil,action:nil)
    private let pagesButton = NSButton(title:"Show Pages",target:nil,action:nil)
    private var rows = [(NSImageView,NSTextField)]()
    private var timer: Timer?
    private let start = ProcessInfo.processInfo.systemUptime
    private var current: Step?
    private let saving: Bool

    init(source: String, destination: String?, saving: Bool = false, verifying: Bool = false) {
        self.saving = saving
        let pages = (source as NSString).pathExtension.lowercased() == "pages"
        steps = saving ? [.save,.cleanup] : [.prepare] + (pages ? [.pages] : []) + [.read,.verify] + (destination == nil ? [] : [.compare])
        let height = 192 + CGFloat(steps.count)*28
        panel = NSPanel(contentRect:NSRect(x:0,y:0,width:454,height:height),
                        styleMask:[.titled,.fullSizeContentView],backing:.buffered,defer:false)
        super.init()
        panel.titlebarAppearsTransparent = true
        panel.titleVisibility = .hidden
        panel.isReleasedWhenClosed = false
        panel.title = saving ? "Saving journal" : destination.map { (verifying ? "Verify “" : "Update “") + $0 + "”" } ?? "Import as new journal"
        let view = panel.contentView!
        func place(_ item:NSView, _ x:CGFloat, _ top:CGFloat, _ width:CGFloat, _ h:CGFloat) {
            item.frame = NSRect(x:x,y:height-top-h,width:width,height:h)
            view.addSubview(item)
        }
        let title = NSTextField(labelWithString:panel.title)
        title.font = .systemFont(ofSize:17,weight:.semibold)
        title.lineBreakMode = .byTruncatingTail
        place(title,22,19,340,24)
        elapsed.font = .monospacedDigitSystemFont(ofSize:12,weight:.regular)
        elapsed.textColor = .secondaryLabelColor
        elapsed.alignment = .right
        place(elapsed,353,23,77,19)
        let file = NSTextField(labelWithString:source)
        file.lineBreakMode = .byTruncatingMiddle
        file.textColor = .secondaryLabelColor
        place(file,22,46,408,18)
        let divider = NSBox()
        divider.boxType = .separator
        place(divider,24,77,406,1)
        for (i,step) in steps.enumerated() {
            let y = 94 + CGFloat(i)*28
            let icon = NSImageView()
            let label = NSTextField(labelWithString:step.rawValue)
            place(icon,24,y,16,16)
            place(label,49,y-1,380,20)
            rows.append((icon,label))
        }
        spinner.style = .spinning
        spinner.controlSize = .small
        spinner.isIndeterminate = true
        place(spinner,24,94,16,16)
        help.textColor = .secondaryLabelColor
        help.font = .systemFont(ofSize:12)
        place(help,22,height-91,410,38)
        cancelButton.target = self
        cancelButton.action = #selector(cancel)
        cancelButton.keyEquivalent = "\u{1b}"
        cancelButton.isHidden = saving
        pagesButton.target = self
        pagesButton.action = #selector(showPages)
        place(cancelButton,340,height-46,96,32)
        place(pagesButton,16,height-46,124,32)
        update(steps[0],saving ? "Saving entries and attachments" : "Preparing a private workspace")
    }

    func present(on window:NSWindow) {
        if testing { BackgroundTestUI.prepare(panel) }
        window.beginSheet(panel)
        spinner.startAnimation(nil)
        let timer = Timer(timeInterval:1,repeats:true) { [weak self] _ in
            MainActor.assumeIsolated {
                guard let self else { return }
                let seconds = Int(ProcessInfo.processInfo.systemUptime - self.start)
                self.elapsed.stringValue = String(format:"%d:%02d",seconds/60,seconds%60)
                self.refreshPagesButton()
            }
        }
        RunLoop.main.add(timer,forMode:.common)
        self.timer = timer
    }

    private var pagesApp: NSRunningApplication? {
        NSWorkspace.shared.runningApplications.first {
            $0.bundleIdentifier == "com.apple.Pages" || $0.bundleIdentifier == "com.apple.iWork.Pages"
        }
    }
    private func refreshPagesButton() {
        pagesButton.isHidden = current != .pages || testing || pagesApp == nil
    }
    @objc private func showPages() { _ = pagesApp?.activate() }
    @objc func cancel() {
        guard !saving, !cancellation.isCancelled else { return }
        cancellation.cancel()
        cancelButton.isEnabled = false
        cancelButton.title = "Canceling…"
        help.stringValue = current == .pages
            ? "Waiting for Pages to finish its current step. If a password prompt is open in Pages, click Cancel there too."
            : "Stopping the import and removing temporary files."
    }

    func update(_ step: Step, _ detail: String) {
        guard !cancellation.isCancelled, let selected = steps.firstIndex(of:step) else { return }
        current = step
        refreshPagesButton()
        for (index,row) in rows.enumerated() {
            let (icon,label) = row
            let done = index < selected
            icon.isHidden = index == selected
            if icon.isHidden { spinner.setFrameOrigin(icon.frame.origin) }
            icon.image = NSImage(systemSymbolName:done ? "checkmark.circle.fill" : "circle",
                                 accessibilityDescription:done ? "Complete" : "Pending")
            icon.contentTintColor = done ? .controlAccentColor : .tertiaryLabelColor
            label.stringValue = index == selected ? detail + "…" : steps[index].rawValue
            label.font = .systemFont(ofSize:13,weight:index == selected ? .semibold : .regular)
            label.textColor = index == selected ? .labelColor : .secondaryLabelColor
        }
        if saving {
            help.stringValue = "Virtue will open the journal when saving is complete."
        } else if step == .pages || (step == .prepare && steps.contains(.pages)) {
            help.stringValue = "Keep Pages and the temporary copy open until export finishes. Enter the document password in Pages if asked."
        } else {
            help.stringValue = "You’ll review the results before anything is added to your library."
        }
    }

    func dismiss() {
        timer?.invalidate()
        timer = nil
        spinner.stopAnimation(nil)
        panel.sheetParent?.endSheet(panel)
    }
}
