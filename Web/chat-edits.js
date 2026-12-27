'use strict';

// Bind a proposal to the exact piece of writing the person selected. A later edit
// invalidates the proposal even if the same sentence also occurs elsewhere.
function chatEditTarget(entryId, passages, replacing) {
    if (!replacing) {
        const entry = entries.find(e => e.id === entryId);
        return entry && {entry,journalId};
    }
    if (passages.length !== 1 || passages[0].segments.length !== 1 || passages[0].journalId !== journalId) return null;
    const passage = passages[0], segment = passage.segments[0];
    const entry = entries.find(e => e.id === passage.entryId);
    if (!entry) return null;
    const host = section(entry.id)?.querySelector('[data-field="'+CSS.escape(segment.fieldId)+'"]');
    if (!host) return null;
    const content = chatFieldContents(host).text;
    if (!segment.raw || content.slice(segment.start,segment.end) !== segment.raw) return null;
    return {entry,journalId,host,content,segment};
}

function applyChatWriting(target, text) {
    if (!target || target.journalId !== journalId || !entries.includes(target.entry) || !text.trim()) return false;
    const {entry,host,segment} = target;
    if (segment) {
        if (!host.isConnected || section(entry.id)?.querySelector('[data-field="'+CSS.escape(segment.fieldId)+'"]') !== host) return false;
        const {text:now,positions} = chatFieldContents(host);
        if (now !== target.content) return false;
        const start = runBoundary(positions,segment.start), end = runBoundary(positions,segment.end);
        if (!start || !end) return false;
        host.focus({preventScroll:true});
        getSelection().setBaseAndExtent(...start,...end);
        post({op:'structuralUndoBoundary',journalId});
        const ok = document.execCommand('insertText',false,segment.fieldId === 'title' ? text.replace(/[\r\n]+/g,' ') : text);
        post({op:'structuralUndoBoundary',journalId});
        return ok;
    }
    const last = entry.blocks.at(-1);
    if (last?.type === 'text' && !last.quote && !bulletDepth(last) && !last.text) {
        const empty = section(entry.id).querySelector('[data-field="'+CSS.escape(last.id)+'"]');
        if (!empty) return false;
        empty.focus({preventScroll:true});
        getSelection().collapse(empty,0);
        post({op:'structuralUndoBoundary',journalId});
        const ok = document.execCommand('insertText',false,text);
        post({op:'structuralUndoBoundary',journalId});
        return ok;
    }
    const block = paragraph(text), stamp = localWritingTime();
    block.writingTimes = [[0,text.length,stamp]];
    const editor = field(entry,block);
    return performUndoableEdit(() => {
        const index = entry.blocks.indexOf(block);
        if (index < 0) return;
        entry.blocks.splice(index,1);
        // Keep the native editing host alive so Redo can replay later typing.
        editor.hidden = true;
        editor.classList.remove('prose');
        delete editor.dataset.field;
        save();
        if (!el('searchBar').hidden) scan();
    }, () => {
        const article = section(entry.id);
        if (!article || !entries.includes(entry)) return;
        entry.blocks.push(block);
        if (!editor.isConnected) article.append(editor);
        editor.hidden = false;
        editor.classList.add('prose');
        editor.dataset.field = block.id;
        recordWritingStart(entry,stamp);
        editor.focus({preventScroll:true});
        getSelection().collapse(editor,editor.childNodes.length);
        editor.scrollIntoView({block:'nearest'});
        save();
        if (!el('searchBar').hidden) scan();
    }, () => { if (editor.hidden) editor.remove(); });
}
