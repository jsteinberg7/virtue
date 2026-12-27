import Foundation

// WebKit can register independent DOM edits within the same AppKit event group.
// Separate structural actions at registration so every Undo has real work to do.
final class EditorUndoManager: UndoManager {
    var separateNextEdit = false

    override func registerUndo(withTarget target: Any, selector: Selector, object: Any?) {
        if !isUndoing && !isRedoing {
            if separateNextEdit && groupsByEvent && groupingLevel == 1 {
                endUndoGrouping()
                beginUndoGrouping()
            }
            separateNextEdit = false
        }
        super.registerUndo(withTarget:target, selector:selector, object:object)
    }

    override func removeAllActions() {
        separateNextEdit = false
        super.removeAllActions()
    }
}
