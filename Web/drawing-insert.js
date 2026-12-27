'use strict';

// Use the same local media path as imported images. Only the file reference
// belongs in the editor, its undo history, and subsequent autosaves.
let pendingDrawing = null;
function finishDrawing(requestId,item) {
    if (!pendingDrawing || pendingDrawing.id !== requestId) return;
    const request = pendingDrawing;
    pendingDrawing = null;
    clearTimeout(request.timer);
    request.resolve(item?.type === 'image' && attachmentSource(item.src) ? item : null);
}

function openDrawing() {
    const entry = current(), journal = journalId;
    if (!entry || journalChangePending || document.querySelector('dialog[open]')) return;
    const original = document.activeElement, selection = bodyBookmark();
    const following = nextBlockForInsertion(entry);
    const valid = () => journalId === journal && entries.includes(entry) && !journalChangePending &&
        (!following || entry.blocks.includes(following));
    let saved;
    const opened = VirtueDrawing.open({
        async onSave(png) {
            if (!valid() || pendingDrawing) return false;
            const id = uid();
            saved = await new Promise(resolve => {
                pendingDrawing = {id,resolve,timer:setTimeout(()=>finishDrawing(id,null),15000)};
                post({op:'saveDrawing',journalId:journal,entryId:entry.id,requestId:id,png});
            });
            return !!saved && valid();
        },
        onClose() {
            post({op:'drawingMode',open:false,journalId:journal});
            if (pendingDrawing) finishDrawing(pendingDrawing.id,null);
            if (!valid()) return;
            if (!saved) {
                if (!restoreBookmark(selection) && original.isConnected) original.focus({preventScroll:true});
                return;
            }
            insertEmbeddedBlock(entry,following,{type:'media',id:uid(),items:[saved]},selection);
        }
    });
    if (opened) post({op:'drawingMode',open:true,journalId:journal});
}

el('insert-drawing').onclick = openDrawing;
