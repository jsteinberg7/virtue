'use strict';

const zenExit = el('zen-exit');
function journalIsFocused() { return document.body.classList.contains('focus-mode'); }

// Return creates sibling divs inside a single field. An import can instead
// create separate fields. Ignore blank lines in both representations.
function atZenWritingEnd(field, selection, typing) {
    let node=selection.focusNode;
    if (!selection.isCollapsed || !field.contains(node)) return false;
    const offset=selection.focusOffset;
    if (node.nodeType===Node.TEXT_NODE && offset<node.length && /\S/u.test(node.data.slice(offset))) return false;
    function hasMore(next) {
        for (;next;next=next.nextSibling) {
            if (next.nodeType===Node.TEXT_NODE) {
                if (/\S/u.test(next.data)) return true;
            } else if (next.nodeType===Node.ELEMENT_NODE) {
                if (typing && next.matches('div,p')) break;
                if (!next.matches('br,div,p,span,b,strong,i,em,a,mark,u,s') || hasMore(next.firstChild)) return true;
            }
        }
        return false;
    }
    if (node.nodeType===Node.ELEMENT_NODE && hasMore(node.childNodes[offset])) return false;
    for (;node!==field;node=node.parentNode) if (hasMore(node.nextSibling)) return false;
    return true;
}

function hasOnlyBlankParagraphsAfter({entry,block}) {
    for (let i=entry.blocks.length-1;i>=0;i--) {
        const next=entry.blocks[i];
        if (next===block) return true;
        if (next.type!=='text' || next.table || next.text.trim()) return false;
    }
    return !block; // The title precedes every paragraph.
}

// Appending to an earlier paragraph is writing too. Keep that position quiet
// until the user moves the insertion point to edit somewhere else.
let zenTypedPoint=null;
function updateZenCaret(event) {
    if (!journalIsFocused()) return;
    const field=document.activeElement, info=writingFields.get(field);
    if (!info) return;
    const selection=getSelection();
    if (event?.type==='input' && event.target===field && event.inputType?.startsWith('insert')) {
        zenTypedPoint={node:selection.focusNode,offset:selection.focusOffset};
        field.toggleAttribute('data-zen-typing',true);
    } else if (!selection.isCollapsed || !zenTypedPoint || zenTypedPoint.node!==selection.focusNode || zenTypedPoint.offset!==selection.focusOffset) {
        zenTypedPoint=null;
    }
    const typing=!!zenTypedPoint;
    field.toggleAttribute('data-zen-end', atZenWritingEnd(field,selection,typing) && (typing || hasOnlyBlankParagraphsAfter(info)));
}
document.addEventListener('selectionchange',updateZenCaret);
el('entries').addEventListener('focusin',()=>{
    if (!journalIsFocused()) return;
    updateZenCaret();
    // Bullet and quote conversions restore their selection just after focus().
    queueMicrotask(updateZenCaret);
});
el('entries').addEventListener('input',updateZenCaret);
el('entries').addEventListener('focusout',event=>{
    zenTypedPoint=null;
    event.target.removeAttribute('data-zen-end');
    event.target.removeAttribute('data-zen-typing');
});

function setJournalFocus(enabled, notifyNative) {
    if (enabled === journalIsFocused() || !current()) return;
    if (!el('searchBar').hidden) closeFind();
    countSettings.open = false;

    const article = section(active), stream = el('stream'), selection = getSelection();
    const focusNode = selection.focusNode;
    const selected = (focusNode?.nodeType === Node.ELEMENT_NODE ? focusNode : focusNode?.parentElement)?.closest('[data-field]');
    const inside = selected && article.contains(selected) && selected.contains(selection.anchorNode);
    const field = inside ? selected : article.querySelector('.prose') || article.querySelector('h1');
    const caret = document.createRange();
    if (inside) caret.setStart(selection.focusNode,selection.focusOffset);
    else caret.selectNodeContents(field);
    caret.collapse(true);
    const caretRect = () => {
        const rect = caret.getBoundingClientRect();
        return rect.height ? rect : field.getBoundingClientRect();
    };
    const previousTop = caretRect().top - stream.getBoundingClientRect().top;
    const wantedTop = previousTop >= 0 && previousTop < stream.clientHeight
        ? previousTop : Math.min(110, stream.clientHeight / 3);

    document.body.classList.toggle('focus-mode',enabled);
    if (enabled) newEntryViewport=null;
    if (enabled && openSongPlayer?.automatic) closeSongPlayer();
    if (!enabled) scheduleEntryPlayer();
    zenExit.classList.remove('revealed');
    selectedEntryScrollTop = null;
    el('focusMode').setAttribute('aria-pressed',String(enabled));
    if (document.activeElement !== field && !document.querySelector('dialog[open]')) {
        const {anchorNode,anchorOffset,focusNode,focusOffset} = selection;
        field.focus({preventScroll:true});
        if (inside) selection.setBaseAndExtent(anchorNode,anchorOffset,focusNode,focusOffset);
    }
    if (!inside) {
        selection.removeAllRanges();
        selection.addRange(caret);
    }
    if (enabled) updateZenCaret();
    else {
        zenTypedPoint=null;
        field.removeAttribute('data-zen-end');
        field.removeAttribute('data-zen-typing');
    }
    stream.scrollTop += caretRect().top - stream.getBoundingClientRect().top - wantedTop;
    if (!enabled) {
        // On returning to the stream, keep the active entry at least partly in the top reading line.
        const entryTop = article.getBoundingClientRect().top - stream.getBoundingClientRect().top;
        if (entryTop > 60) stream.scrollTop += entryTop;
        // A short final entry can share a viewport with the preceding one. Ignore the
        // scroll event caused by restoring the layout until the reader scrolls again.
        selectedEntryScrollTop = stream.scrollTop;
        revealIndexRow();
        refreshFormatBar();
    }
    if (notifyNative) post({op:'focusMode',enabled});
}

function enterJournalFocus() { setJournalFocus(true,true); }
function exitJournalFocus() { setJournalFocus(false,false); }
function toggleJournalFocus() { setJournalFocus(!journalIsFocused(),true); }

function newFocusedEntry() {
    el('newEntry').click();
    const body = section(active).querySelector('.prose');
    body.focus({preventScroll:true});
    getSelection().collapse(body,0);
    enterJournalFocus();
}

el('focusMode').addEventListener('mousedown', event => {
    if (event.button === 0) event.preventDefault();
});
el('focusMode').onclick = toggleJournalFocus;
zenExit.onmousedown = event => { if (event.button === 0) event.preventDefault(); };
zenExit.onclick = toggleJournalFocus;

function trackZenPointer(event) {
    if (!journalIsFocused() || event.pointerType === 'touch') return;
    document.activeElement?.removeAttribute('data-zen-typing');
    const open = zenExit.classList.contains('revealed');
    // Once revealed, leave a full-width corridor from the edge to the button.
    // Moving down into the page or selecting text hides it immediately.
    const bottom = open ? zenExit.getBoundingClientRect().bottom + 16 : 32;
    zenExit.classList.toggle('revealed',event.buttons === 0 && event.clientY <= bottom);
}
document.addEventListener('pointermove',trackZenPointer,{passive:true});
document.addEventListener('pointerout',event => {
    if (!event.relatedTarget && journalIsFocused()) {
        // Keep the button visible if the pointer crossed the top into macOS's display inset.
        zenExit.classList.toggle('revealed',event.buttons === 0 && event.clientY <= 32);
    }
});
window.addEventListener('blur',() => zenExit.classList.remove('revealed'));
el('stream').addEventListener('click', event => {
    if (!journalIsFocused() || !event.target.matches('#stream,#entries,article')) return;
    const body = section(active).querySelector('.prose:last-child');
    if (!body || !getSelection().isCollapsed) return;
    body.focus({preventScroll:true});
    getSelection().selectAllChildren(body);
    getSelection().collapseToEnd();
});
document.addEventListener('keydown', event => {
    if (!journalIsFocused()) return;
    zenExit.classList.remove('revealed');
    if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing || document.querySelector('dialog[open]')) return;
    event.preventDefault();
    toggleJournalFocus();
});
