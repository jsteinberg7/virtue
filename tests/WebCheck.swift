import AppKit
import ObjectiveC.runtime
import WebKit

// WebKit reads +[NSEvent pressedMouseButtons] while converting a local NSEvent.
// As in WebKitTestRunner's Mac EventSenderProxy, supply the fixture's button state
// during dispatch. Both implementations live for the lifetime of this test process.
private final class FixtureMouse: NSObject {
    @objc class func leftHeld() -> UInt { 1 }
    @objc class func released() -> UInt { 0 }

    static func dispatch(pressed: Bool, _ send: () -> Void) {
        let getter = class_getClassMethod(NSEvent.self, #selector(getter: NSEvent.pressedMouseButtons))!
        let fixture = class_getClassMethod(self, pressed ? #selector(leftHeld) : #selector(released))!
        let original = method_setImplementation(getter, method_getImplementation(fixture))
        defer { method_setImplementation(getter, original) }
        send()
    }
}

// Run each JavaScript file as an async function body on a fresh, ephemeral editor.
// No production data path, model, or system network handler is registered.
private let testEnvironment = #"""
(() => {
    const native = window.webkit.messageHandlers.virtueTestControl;
    const messages = [];
    const journal = window.webkit.messageHandlers.journal;
    const proto = Object.getPrototypeOf(journal);
    const original = proto.postMessage;
    proto.postMessage = function(message) {
        if (this === journal) {
            messages.push(structuredClone(message));
            if (message.op === 'startAgentTurn' && !window.virtueTest.manualAgent) {
                window.virtueTest.modelInput(message,true);
            }
        }
        return original.call(this,message);
    };
    window.assert = (ok,message) => {
        if (!ok) throw Error(message || 'Assertion failed');
        native.postMessage({op:'stage',name:message || 'assertion'});
    };
    // WebKit suspends display refresh callbacks for a locked or occluded window.
    // Keep the real DOM, layout, canvas and mouse handlers; advance one cohort of
    // animation callbacks per native test tick only when no display frame exists.
    const requestFrame = requestAnimationFrame.bind(window), cancelFrame = cancelAnimationFrame.bind(window);
    const pending = new Map();
    window.requestAnimationFrame = callback => {
        const id = requestFrame(time => { if (pending.delete(id)) callback(time); });
        pending.set(id,callback);
        return id;
    };
    window.cancelAnimationFrame = id => { pending.delete(id); cancelFrame(id); };
    window.frames = async (count = 2) => {
        for (let i=0;i<count;i++) {
            await native.postMessage({op:'frameTick'});
            document.body.getBoundingClientRect();
            for (const [id,callback] of [...pending]) {
                if (pending.delete(id)) { cancelFrame(id); callback(performance.now()); }
            }
        }
    };
    window.virtueTest = {
        messages, clearMessages() { messages.length=0; },
        // Model callbacks are driven explicitly in WebKit UI tests. The packaged
        // smoke test exercises the real SDK and both local providers.
        modelInput(turn,readAttachments) {
            if (!window.isCurrentChatAgentTurn(turn.id)) return;
            const metadata=JSON.parse(turn.context);
            const pins=metadata.scope!=='chat' || metadata.attachedChats.length;
            const data=readAttachments && pins ? window.chatReviewAttachments(turn.id) : {scope:'chat',sources:[]};
            const input={op:'fixtureContext',id:turn.id,journalId:turn.journalId,model:turn.model,...data,
                turns:[...turn.turns,{role:'user',content:turn.question}]};
            messages.push(input);
            return input;
        },
        reply(id,text,ok=true) { window.finishSDKJournalTurn(id,ok ? {answer:text} : {error:text}); },
        beginChatTurn(question) {
            this.manualAgent=true;
            const input=document.querySelector('#reflection textarea'), start=messages.length;
            input.value=question;
            input.dispatchEvent(new Event('input',{bubbles:true}));
            input.form.requestSubmit();
            const submissions=messages.slice(start).filter(m=>m.op==='startAgentTurn');
            assert(submissions.length===1 && submissions[0].question===question,
                'The SDK receives the complete user message exactly once');
            return submissions[0];
        },
        async requestChatTool(turn,tool,args={}) {
            const start=messages.length;
            const result=window.runSDKJournalTool(turn.id,tool,args);
            result.catch(()=>{}); // Several tests intentionally cancel a pending callback.
            await frames(1);
            const calls=messages.slice(start).filter(m=>m.op==='chatAgentTool');
            assert(calls.length===1 && calls[0].name===tool && calls[0].requestId===turn.id,
                'The SDK calls '+tool+' for its active turn');
            return {...calls[0],result};
        },
        async completeChatTool(turn,call,nativeResult) {
            const {native,result}=await window.dispatchVirtueTool(call.name,call.args,call.journalId,call.requestId,call.callId,turn.question);
            assert(!native || nativeResult!==undefined,'The fixture must supply an explicit result for native '+call.name);
            window.chatAgentToolResult(call.callId,call.requestId,call.journalId,{ok:true,result:native ? nativeResult : result});
            const json=await call.result;
            return {...turn,results:[{tool:call.name,result:json}]};
        },
        key: (character, {shift = false} = {}) => native.postMessage({op:'key',character,shift}),
        dominantColor: rect => native.postMessage({op:'dominantColor',x:rect.x,y:rect.y,width:rect.width,height:rect.height}),
        history: async action => {
            // WebKit delivers the editing command's undo registration to AppKit asynchronously.
            await frames();
            await native.postMessage({op:'history',action});
            await frames();
        },
        appearance: async mode => { await native.postMessage({op:'appearance',mode}); await frames(); },
        pageZoom: async percent => {
            captureJournalZoom();
            await native.postMessage({op:'pageZoom',percent});
            setZoomPercent(percent,percent>75,percent<200);
            await frames(3);
        },
        mouse: async (type,x,y) => {
            const eventName = {down:'pointerdown',drag:'pointermove',up:'pointerup'}[type];
            let delivered = false;
            let lastPoint = 'none';
            const expectedButtons = type === 'up' ? 0 : 1;
            const track = e => {
                if (!e.isTrusted) return;
                lastPoint = Math.round(e.clientX) + ', ' + Math.round(e.clientY) + ' (buttons ' + e.buttons + ')';
                if (Math.abs(e.clientX-x)<=2 && Math.abs(e.clientY-y)<=2 && e.buttons===expectedButtons) delivered = true;
            };
            window.addEventListener(eventName,track,true);
            try {
                await native.postMessage({op:'mouse',type,x,y});
                // AppKit returns before the WebKit process dispatches the pointer event.
                const until = performance.now()+5000;
                while (!delivered && performance.now()<until) await frames(1);
                if (!delivered) throw Error('Expected '+eventName+' at '+Math.round(x)+', '+Math.round(y)+'; received '+lastPoint);
                await frames();
            } finally { window.removeEventListener(eventName,track,true); }
        }
    };
})();
"""#

// Keep WebKit timers running when the display sleeps. Only simulate focus
// for the caret paint check. The app and window stay in the background.
private final class WebFixtureWindow: NSWindow {
    var simulateFocus = false
    override var isKeyWindow: Bool { simulateFocus || super.isKeyWindow }
    override var occlusionState: NSWindow.OcclusionState { .visible }
}

@main final class WebCheck: NSObject, NSApplicationDelegate, NSWindowDelegate, WKNavigationDelegate, WKScriptMessageHandlerWithReply {
    private let editHistory = EditorUndoManager()
    func windowWillReturnUndoManager(_ window: NSWindow) -> UndoManager? { editHistory }
    private var window: WebFixtureWindow!
    private var web: WKWebView!
    private var scripts = Array(CommandLine.arguments.dropFirst(2))
    private var current = ""
    private var stage = "starting"
    private var timeout: Timer?
    private var soundtrackFixture: URL?
    private weak var mouseTarget: NSView?
    private var mouseEventNumber = 0
    static func main() {
        guard CommandLine.arguments.count >= 3 else { fail("Usage: WebCheck WEB_DIRECTORY TEST.js [TEST.js …]") }
        let app = NSApplication.shared, driver = WebCheck()
        app.delegate = driver
        BackgroundTestUI.configure(app)
        withExtendedLifetime(driver) { app.run() }
    }
    private static func fail(_ text: String) -> Never {
        FileHandle.standardError.write(Data(("FAIL " + text + "\n").utf8))
        exit(1)
    }
    func applicationDidFinishLaunching(_ notification: Notification) {
        window = WebFixtureWindow(contentRect:NSRect(x:80,y:80,width:940,height:600),styleMask:[.titled,.closable],backing:.buffered,defer:false)
        window.title = "Virtue editor tests"
        window.delegate = self
        BackgroundTestUI.show(window)
        print("WebKit tests run in the background with input directed to the fixture view.")
        fflush(stdout)
        runNext()
    }
    private func runNext() {
        timeout?.invalidate()
        if let root = soundtrackFixture {
            try? FileManager.default.removeItem(at: root)
            soundtrackFixture = nil
        }
        guard !scripts.isEmpty else { exit(0) }
        current = scripts.removeFirst()
        window.simulateFocus = current.hasSuffix("zen-caret-paint-check.js")
        editHistory.removeAllActions()
        stage = "loading page"
        window.appearance = NSAppearance(named:.darkAqua)
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        config.userContentController.addScriptMessageHandler(self,contentWorld:.page,name:"virtueTestControl")
        config.userContentController.addScriptMessageHandler(self,contentWorld:.page,name:"journal")
        var dir = URL(fileURLWithPath:CommandLine.arguments[1],isDirectory:true)
        var accessRoot = dir
        if current.hasSuffix("/soundtrack-check.js") {
            let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
            let media = root.appendingPathComponent("media")
            do {
                try FileManager.default.createDirectory(at:media,withIntermediateDirectories:true)
                let assets = root.appendingPathComponent("Web")
                try FileManager.default.copyItem(at:dir,to:assets)
                // Two seconds of silent 8 kHz unsigned PCM, inside this disposable library.
                var wave = Data([82,73,70,70,164,62,0,0,87,65,86,69,102,109,116,32,16,0,0,0,
                                 1,0,1,0,64,31,0,0,64,31,0,0,1,0,8,0,100,97,116,97,128,62,0,0])
                wave.append(Data(repeating:128,count:16000))
                try wave.write(to:media.appendingPathComponent("silence.wav"))
                dir = assets
                accessRoot = root
                soundtrackFixture = root
                config.mediaTypesRequiringUserActionForPlayback = []
            } catch { Self.fail("Could not prepare soundtrack fixture: " + error.localizedDescription) }
        }
        guard let catalog = try? String(contentsOf:dir.appendingPathComponent("shortcuts.json"),encoding:.utf8) else {
            Self.fail("Missing shortcut catalog")
        }
        let environment = "window.virtueShortcutCatalog = " + catalog + ";window.virtueShortcutOverrides = {};\n" + testEnvironment
        config.userContentController.addScriptMessageHandler(ReferenceBridge(), contentWorld:.page, name:"references")
        config.userContentController.addUserScript(WKUserScript(source:environment,injectionTime:.atDocumentStart,forMainFrameOnly:true))
        web = WKWebView(frame:.zero,configuration:config)
        web.navigationDelegate = self
        window.contentView = web
        window.makeFirstResponder(web)
        web.loadFileURL(dir.appendingPathComponent("index.html"),allowingReadAccessTo:accessRoot)
        timeout = Timer.scheduledTimer(withTimeInterval:45,repeats:false) { [weak self] _ in
            guard let self else { return }
            Self.fail(self.current + " timed out after " + self.stage + " (window visible: " +
                      String(self.window.occlusionState.contains(.visible)) + ", key: " + String(self.window.isKeyWindow) + ")")
        }
    }
    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        guard let frame = action.targetFrame, let url = action.request.url else { decisionHandler(.cancel); return }
        decisionHandler((frame.isMainFrame && url.isFileURL) || url.absoluteString == "about:blank" ? .allow : .cancel)
    }
    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        guard webView === web else { return }
        stage = "starting fixture"
        do {
            let script = try String(contentsOfFile:current,encoding:.utf8)
            web.callAsyncJavaScript(script,arguments:[:],in:nil,in:.page) { [self] result in
                do {
                    let value = try result.get()
                    if let boolean = value as? Bool, !boolean { Self.fail(current + " returned false") }
                    print("PASS " + current + ((value as? String).map { "  " + $0 } ?? ""))
                    fflush(stdout)
                    web.configuration.userContentController.removeScriptMessageHandler(forName:"virtueTestControl",contentWorld:.page)
                    web.configuration.userContentController.removeScriptMessageHandler(forName:"journal",contentWorld:.page)
                    runNext()
                } catch { Self.fail(current + " " + String(describing:error)) }
            }
        } catch { Self.fail(current + " " + error.localizedDescription) }
    }
    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        Self.fail(current + " " + error.localizedDescription)
    }
    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) { Self.fail(current + " web process terminated") }
    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage,
                               replyHandler: @escaping (Any?,String?) -> Void) {
        guard message.frameInfo.isMainFrame, let data=message.body as? [String:Any] else { replyHandler(nil,"Invalid test message"); return }
        if message.name == "journal" {
            if data["op"] as? String == "structuralUndoBoundary" { editHistory.separateNextEdit = true }
            replyHandler(true,nil)
            return
        }
        switch data["op"] as? String {
        case "history":
            guard let action = data["action"] as? String, ["undo","redo"].contains(action), web.undoManager === editHistory,
                  action == "undo" ? editHistory.canUndo : editHistory.canRedo else { replyHandler(nil,"No native history action"); return }
            let menu = NSMenu(title:"Edit")
            let item = menu.addItem(withTitle:action, action:NSSelectorFromString(action + ":"), keyEquivalent:"z")
            let modifiers: NSEvent.ModifierFlags = action == "undo" ? [.command] : [.command,.shift]
            item.keyEquivalentModifierMask = modifiers
            // A background fixture is never the application's key window.
            item.target = window
            guard let key = NSEvent.keyEvent(with:.keyDown,location:.zero,modifierFlags:modifiers,
                        timestamp:ProcessInfo.processInfo.systemUptime,windowNumber:window.windowNumber,
                        context:nil,characters:"z",charactersIgnoringModifiers:"z",isARepeat:false,keyCode:6),
                  menu.performKeyEquivalent(with:key) else { replyHandler(nil,"Missing native key equivalent for " + action); return }
            replyHandler(true,nil)
            return
        case "key":
            let flags: NSEvent.ModifierFlags = data["shift"] as? Bool == true ? [.shift] : []
            let navigation: [String:(String,UInt16)] = [
                "ArrowUp":("\u{F700}",126),"ArrowDown":("\u{F701}",125),
                "ArrowLeft":("\u{F702}",123),"ArrowRight":("\u{F703}",124),"Escape":("\u{1B}",53),
                "Home":("\u{F729}",115),"End":("\u{F72B}",119),"Backspace":("\u{7F}",51)
            ]
            guard let input = data["character"] as? String, input.utf8.count == 1 || navigation[input] != nil else {
                replyHandler(nil,"Invalid fixture key"); return
            }
            let (character,code) = navigation[input] ?? (input,input == "\r" ? 36 : 0)
            guard let key = NSEvent.keyEvent(with:.keyDown,location:.zero,modifierFlags:flags,
                    timestamp:ProcessInfo.processInfo.systemUptime,windowNumber:window.windowNumber,context:nil,
                    characters:character,charactersIgnoringModifiers:character,isARepeat:false,keyCode:code) else {
                replyHandler(nil,"Invalid fixture key"); return
            }
            web.keyDown(with:key)
        case "dominantColor":
            guard let x = data["x"] as? Double, let y = data["y"] as? Double,
                  let width = data["width"] as? Double, let height = data["height"] as? Double,
                  width > 0, height > 0, width <= 200, height <= 80 else {
                replyHandler(nil,"Invalid fixture snapshot region"); return
            }
            let options = WKSnapshotConfiguration()
            options.rect = CGRect(x:x,y:y,width:width,height:height).integral
            web.takeSnapshot(with:options) { image,error in
                guard let tiff = image?.tiffRepresentation, let bitmap = NSBitmapImageRep(data:tiff) else {
                    replyHandler(nil,error?.localizedDescription ?? "Empty fixture snapshot"); return
                }
                var colors = [UInt32:Int]()
                for row in 0..<bitmap.pixelsHigh {
                    for col in 0..<bitmap.pixelsWide {
                        guard let color = bitmap.colorAt(x:col,y:row)?.usingColorSpace(.sRGB) else { continue }
                        let rgb = [color.redComponent,color.greenComponent,color.blueComponent]
                            .reduce(UInt32.zero) { ($0 << 8) | UInt32((min(1,max(0,$1))*255).rounded()) }
                        colors[rgb,default:0] += 1
                    }
                }
                guard let dominant = colors.max(by:{ $0.value < $1.value }) else {
                    replyHandler(nil,"No pixels in fixture snapshot"); return
                }
                replyHandler(String(format:"#%06x",dominant.key),nil)
            }
            return
        case "frameTick":
            DispatchQueue.main.asyncAfter(deadline:.now()+0.025) { replyHandler(true,nil) }
            return
        case "stage":
            stage = data["name"] as? String ?? stage
        case "appearance":
            guard let mode = data["mode"] as? String, ["dark","light"].contains(mode) else { replyHandler(nil,"Unknown appearance"); return }
            window.appearance = NSAppearance(named: mode == "light" ? .aqua : .darkAqua)
        case "pageZoom":
            guard let percent = data["percent"] as? Int, (75...200).contains(percent) else { replyHandler(nil,"Invalid page zoom"); return }
            web.pageZoom = CGFloat(percent) / 100
        case "mouse":
            let types: [String:NSEvent.EventType] = ["down":.leftMouseDown,"drag":.leftMouseDragged,"up":.leftMouseUp]
            guard let name = data["type"] as? String, let type = types[name],
                  let x = data["x"] as? Double, let y = data["y"] as? Double else { replyHandler(nil,"Invalid pointer event"); return }
            let point = web.convert(NSPoint(x:x,y:web.isFlipped ? y : web.bounds.height-y),to:nil)
            mouseEventNumber += 1
            guard let event = NSEvent.mouseEvent(with:type,location:point,modifierFlags:[],timestamp:ProcessInfo.processInfo.systemUptime,
                windowNumber:window.windowNumber,context:nil,eventNumber:mouseEventNumber,clickCount:1,pressure:type == .leftMouseUp ? 0 : 1)
            else { replyHandler(nil,"Could not create pointer event"); return }
            stage = "native pointer " + name
            // A background window does not receive system mouse events.
            // Address the same AppKit event to this test web view only.
            if type == .leftMouseDown { mouseTarget = web.hitTest(web.convert(point,from:nil)) }
            guard let view = mouseTarget else { replyHandler(nil,"Pointer missed the test web view"); return }
            FixtureMouse.dispatch(pressed:type != .leftMouseUp) {
                switch type {
                case .leftMouseDown: view.mouseDown(with:event)
                case .leftMouseDragged: view.mouseDragged(with:event)
                case .leftMouseUp: view.mouseUp(with:event); mouseTarget = nil
                default: break
                }
            }
        default: replyHandler(nil,"Unknown test operation"); return
        }
        replyHandler(true,nil)
    }
}
