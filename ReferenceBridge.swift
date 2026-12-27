import WebKit

// Only processes data sent by this editor. No library access or clipboard
// access. Work off the UI thread, including when an excerpt spans many fields.
final class ReferenceBridge: NSObject, WKScriptMessageHandlerWithReply {
    private let queue = DispatchQueue(label:"com.local.virtue.references", qos:.userInitiated)

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage,
                               replyHandler: @escaping (Any?, String?) -> Void) {
        guard message.frameInfo.isMainFrame, let json = message.body as? String else {
            replyHandler(nil,"Invalid reference request")
            return
        }
        queue.async {
            let result = EditorSnapshots.referenceRequest(Data(json.utf8)).flatMap { String(data:$0,encoding:.utf8) }
            DispatchQueue.main.async { replyHandler(result ?? "null",nil) }
        }
    }
}
