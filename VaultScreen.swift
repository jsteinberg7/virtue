import AppKit
import QuartzCore

/// An opaque native cover; no journal content is needed to draw a locked window.
final class VaultScreen: NSView {
    private let content = NSStackView()
    private let mark: VaultStars

    init(status: String, working: Bool) {
        mark = VaultStars(working:working)
        super.init(frame:.zero)
        let title = NSTextField(wrappingLabelWithString:status)
        title.alignment = .center
        title.font = .systemFont(ofSize:28,weight:.semibold)
        title.textColor = .labelColor
        content.orientation = .vertical
        content.alignment = .centerX
        content.spacing = 12
        content.addArrangedSubview(mark)
        content.setCustomSpacing(19,after:mark)
        content.addArrangedSubview(title)
        content.setCustomSpacing(24,after:title)
        addSubview(content)
        content.translatesAutoresizingMaskIntoConstraints = false
        NSLayoutConstraint.activate([
            mark.widthAnchor.constraint(equalToConstant:76), mark.heightAnchor.constraint(equalToConstant:76),
            content.centerXAnchor.constraint(equalTo:centerXAnchor), content.centerYAnchor.constraint(equalTo:centerYAnchor),
            content.leadingAnchor.constraint(greaterThanOrEqualTo:leadingAnchor,constant:20),
            content.trailingAnchor.constraint(lessThanOrEqualTo:trailingAnchor,constant:-20),
            title.widthAnchor.constraint(lessThanOrEqualToConstant:450)
        ])
    }

    required init?(coder: NSCoder) { nil }
    override var isOpaque: Bool { true }
    override func viewDidChangeEffectiveAppearance() { super.viewDidChangeEffectiveAppearance(); needsDisplay=true }

    override func draw(_ dirtyRect: NSRect) {
        let dark = effectiveAppearance.bestMatch(from:[.darkAqua,.aqua]) == .darkAqua
        let base = NSColor(white:dark ? 0.061 : 0.962,alpha:1)
        base.setFill()
        dirtyRect.fill()
        NSGradient(starting:NSColor(white:dark ? 0.13 : 1,alpha:1),ending:base)?
            .draw(in:bounds,relativeCenterPosition:NSPoint(x:0,y:0.18))
    }

    func addButton(_ button: NSButton, symbol: String, secondary: Bool = false) {
        button.image = NSImage(systemSymbolName:symbol,accessibilityDescription:nil)
        button.imagePosition = .imageLeading
        button.imageHugsTitle = true
        button.bezelStyle = .rounded
        button.isBordered = !secondary
        button.controlSize = secondary ? .regular : .large
        button.font = .systemFont(ofSize:secondary ? 12 : 14,weight:.medium)
        if secondary { button.contentTintColor = .labelColor }
        content.addArrangedSubview(button)
        if !secondary { button.widthAnchor.constraint(greaterThanOrEqualToConstant:182).isActive=true }
    }

    func addNote(_ message: String) {
        let note = NSTextField(wrappingLabelWithString:message)
        note.alignment = .center
        note.textColor = .secondaryLabelColor
        content.addArrangedSubview(note)
        note.widthAnchor.constraint(lessThanOrEqualToConstant:310).isActive=true
    }
}

/// The four-point stars from Virtue's icon gently brighten in sequence while authentication runs.
private final class VaultStars: NSView {
    private let working: Bool
    private var stars: [CAShapeLayer] = []
    private var motionObservation: NSObjectProtocol?

    init(working: Bool) {
        self.working = working
        super.init(frame:NSRect(x:0,y:0,width:76,height:76))
        wantsLayer = true
        layer?.cornerRadius = 18
        layer?.cornerCurve = .continuous
        layer?.backgroundColor = NSColor(white:0.085,alpha:1).cgColor
        layer?.borderWidth = 1
        layer?.borderColor = NSColor(white:0.27,alpha:1).cgColor
        setAccessibilityElement(false)
        for (x,y,r) in [(20.0,57.0,2.4),(52,53,7.2),(32,40,2.9),(61,38,2.3),(19,27,2.4),(47,19,3.6)] {
            let star = CAShapeLayer(), path = CGMutablePath()
            path.move(to:CGPoint(x:x,y:y+r))
            for (dx,dy) in [(0.20,0.20),(1,0),(0.20,-0.20),(0,-1),(-0.20,-0.20),(-1,0),(-0.20,0.20)] {
                path.addLine(to:CGPoint(x:x+dx*r,y:y+dy*r))
            }
            path.closeSubpath()
            star.path = path
            star.fillColor = NSColor(white:0.96,alpha:1).cgColor
            layer?.addSublayer(star)
            stars.append(star)
        }
    }
    required init?(coder: NSCoder) { nil }
    override func viewDidMoveToWindow() {
        super.viewDidMoveToWindow()
        let center = NSWorkspace.shared.notificationCenter
        if let observation = motionObservation { center.removeObserver(observation); motionObservation=nil }
        if working, window != nil {
            motionObservation = center.addObserver(forName:NSWorkspace.accessibilityDisplayOptionsDidChangeNotification,
                                                    object:nil,queue:.main) { [weak self] _ in
                MainActor.assumeIsolated { self?.updateMotion() }
            }
        }
        updateMotion()
    }
    private func updateMotion() {
        let animate = working && window != nil && !NSWorkspace.shared.accessibilityDisplayShouldReduceMotion
        for (index,star) in stars.enumerated() {
            star.removeAnimation(forKey:"twinkle")
            guard animate else { continue }
            let pulse = CABasicAnimation(keyPath:"opacity")
            pulse.fromValue = 1; pulse.toValue = 0.38
            pulse.duration = 1.1; pulse.autoreverses = true; pulse.repeatCount = .infinity
            pulse.timeOffset = Double(index) * 0.28
            pulse.timingFunction = CAMediaTimingFunction(name:.easeInEaseOut)
            star.add(pulse,forKey:"twinkle")
        }
    }
}
