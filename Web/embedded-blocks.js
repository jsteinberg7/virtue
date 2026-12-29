'use strict';

function nextBlockForInsertion(entry) {
    const anchor = entry.blocks.find(block => block.id === target);
    // Keep the paragraph (including links, highlights and writing times)
    // intact, even if the picker opened with text selected.
    let index = anchor ? entry.blocks.indexOf(anchor) + 1 : 0;
    if (anchor?.table) {
        while (entry.blocks[index]?.table?.id === anchor.table.id) index++;
    } else if (anchor?.type === 'text' && !anchor.text) index--;
    return entry.blocks[index];
}

// Share one insertion and undo boundary for drawings and entry references.
function insertEmbeddedBlock(entry,following,block,selection) {
    return insertEmbeddedBlocks(entry,following,[block],selection);
}

function insertEmbeddedBlocks(entry,following,blocks,selection,focusEditor=true) {
    const tail = following ? null : paragraph('');
    function change(add) {
        const article = section(entry.id);
        if (!article || !entries.includes(entry)) return;
        const element = b => article.querySelector('[data-field="'+CSS.escape(b.id)+'"],[data-block="'+CSS.escape(b.id)+'"]');
        if (add) {
            const slot = following ? entry.blocks.indexOf(following) : entry.blocks.length;
            if (slot < 0 || blocks.some(block=>entry.blocks.includes(block))) return;
            const next = following && element(following);
            const embeds = blocks.map(block=>renderEntryBlock(entry,block));
            const fragment=document.createDocumentFragment();
            fragment.append(...embeds);
            article.insertBefore(fragment,next?.closest('.journal-table') || next || null);
            entry.blocks.splice(slot,0,...blocks);
            const embed=embeds.at(-1);
            if (tail) {
                entry.blocks.push(tail);
                embed.after(field(entry,tail));
            }
            recordWritingStart(entry);
            const focus = tail ? element(tail) : next;
            if (focusEditor && focus?.isContentEditable) {
                focus.focus({preventScroll:true});
                getSelection().collapse(focus,0);
            } else if (focusEditor) embed.focus({preventScroll:true});
            if (focusEditor) embed.scrollIntoView({block:'nearest'});
        } else {
            for (const block of blocks) {
                const at = entry.blocks.indexOf(block);
                if (at<0) continue;
                element(block)?.remove();
                entry.blocks.splice(at,1);
            }
            if (tail && !tail.text && entry.blocks.includes(tail)) {
                element(tail)?.remove();
                entry.blocks.splice(entry.blocks.indexOf(tail),1);
            }
            if (focusEditor && !restoreBookmark(selection)) article.querySelector('h1').focus({preventScroll:true});
        }
        if (!el('searchBar').hidden) scan();
        save();
    }
    const previous=document.activeElement;
    if (!performUndoableEdit(()=>change(false),()=>change(true))) {
        if (!focusEditor) throw Error('Couldn’t register undo. No links were added.');
        change(true);
    }
    if (!focusEditor && previous?.isConnected) previous.focus({preventScroll:true});
    flushJournalSave();
}

function removeEmbeddedBlock(entry,block,card) {
    const slot = entry.blocks.indexOf(block);
    if (slot<0 || !card.isConnected) return;
    const marker = document.createComment('');
    function remove() {
        const index = entry.blocks.indexOf(block);
        if (index<0) return;
        const host = section(entry.id)?.querySelector('[data-block="'+CSS.escape(block.id)+'"]');
        if (!host) return;
        host.replaceWith(marker);
        entry.blocks.splice(index,1);
        save();
    }
    function undo() {
        if (!marker.isConnected) return;
        entry.blocks.splice(slot,0,block);
        marker.replaceWith(renderEntryBlock(entry,block));
        save();
    }
    if (!performUndoableEdit(undo,remove,()=>marker.remove())) remove();
    flushJournalSave();
}
