'use strict';
const formatBar = el('formatBar');
const linkDialog = el('linkDialog');
let formatBookmark = null, linkBookmark = null, savedLinkUrl = '';

function bodyBookmark() {
    const sel = getSelection();
    if (!sel.rangeCount) return null;
    const range = sel.getRangeAt(0);
    const field = (range.startContainer.nodeType === Node.ELEMENT_NODE ?
        range.startContainer : range.startContainer.parentElement)?.closest('.prose');
    if (!field || !field.contains(range.endContainer)) return null;
    return {field, range:range.cloneRange()};
}

function restoreBookmark(bookmark) {
    if (!bookmark?.field.isConnected || !bookmark.field.contains(bookmark.range.commonAncestorContainer)) return false;
    const sel = getSelection();
    const current = sel.rangeCount && sel.getRangeAt(0);
    if (current && bookmark.field.contains(document.activeElement) &&
        current.startContainer === bookmark.range.startContainer && current.startOffset === bookmark.range.startOffset &&
        current.endContainer === bookmark.range.endContainer && current.endOffset === bookmark.range.endOffset) return true;
    bookmark.field.focus({preventScroll:true});
    sel.removeAllRanges();
    sel.addRange(bookmark.range);
    return true;
}

function selectionToolbarBounds(range) {
    // Measuring an extended Range asks WebKit for every line box in the passage.
    // The toolbar only needs the first and last lines, even for Select All.
    function edge(start) {
        const caret = range.cloneRange();
        caret.collapse(start);
        const rect = caret.getBoundingClientRect();
        if (rect.height) return rect;
        // A boundary on an element (e.g. selectNodeContents) may have no caret rectangle.
        const container = caret.startContainer, offset = caret.startOffset;
        if (container.nodeType !== Node.ELEMENT_NODE) return container.parentElement.getBoundingClientRect();
        const next = container.childNodes[offset], previous = container.childNodes[offset-1];
        const child = start ? next || previous : previous || next;
        const box = (child?.nodeType === Node.ELEMENT_NODE ? child : container).getBoundingClientRect();
        const y = child && child === previous ? box.bottom : box.top;
        return {left:box.left, right:box.right, top:y, bottom:y};
    }
    const from = edge(true), to = edge(false);
    return {top:Math.min(from.top,to.top),bottom:Math.max(from.bottom,to.bottom),
            left:Math.min(from.left,to.left),right:Math.max(from.right,to.right)};
}

function selectionMatchesBookmark(range) {
    if (!bookmarkPaint.size) return false;
    let previous, candidates = [], matched = 0;
    // Mirror the bookmark command: each selected passage must match a complete bookmark in its entry.
    for (const field of fieldsInWritingRange(range)) {
        const {entry,block} = writingFields.get(field);
        const text = (block ? block.text : entry.title) || '';
        const [start,end] = writingFieldOffsets(field,range,text.length);
        if (start == null || end == null || start >= end || !/\S/.test(text.slice(start,end))) continue;
        if (entry !== previous) {
            if (previous && !candidates.some(mark => mark.segments.length === matched)) return false;
            candidates = (entry.bookmarks || []).filter(mark=>mark.kind!=='revisit');
            previous = entry;
            matched = 0;
        }
        candidates = candidates.filter(mark => {
            const segment = mark.segments[matched];
            return segment && segment.fieldId === field.dataset.field && segment.start === start && segment.end === end;
        });
        if (!candidates.length) return false;
        matched++;
    }
    return matched > 0 && candidates.some(m => m.segments.length === matched);
}

function refreshFormatBar() {
    if (el('stream').classList.contains('selecting-passage')) return;
    const focused = document.activeElement;
    if (formatBar.contains(focused)) return;
    const inEditor = focused === document.body || el('entries').contains(focused);
    const range = inEditor && journalTextRange();
    if (!range || [...document.getElementsByTagName('dialog')].some(dialog => dialog.open)) {
        if (!formatBar.hidden) formatBar.hidden = true;
        return;
    }
    const rect = selectionToolbarBounds(range), stream = el('stream').getBoundingClientRect();
    if (rect.bottom < stream.top || rect.top > stream.bottom) { formatBar.hidden=true; return; }
    const bookmark = bodyBookmark();
    formatBookmark = bookmark || {field:el('entries'), range:range.cloneRange()};
    formatBar.hidden = false;
    for (const button of formatBar.querySelectorAll('button:not(#formatReference):not(#formatChat):not(#formatTime):not(#formatBookmarkPassage):not(#formatShowSaved):not(#formatRevisit)')) button.hidden = !bookmark;
    const pressed = selectionMatchesBookmark(range);
    el('formatBookmarkPassage').setAttribute('aria-pressed',String(pressed));
    el('formatBookmarkPassage').dataset.tip = pressed ? 'Remove highlight' : 'Highlight selection';
    el('formatBookmarkPassage').setAttribute('aria-label',el('formatBookmarkPassage').dataset.tip);
    el('formatShowSaved').hidden = !pressed;
    if (bookmark) {
        el('formatBold').setAttribute('aria-pressed', String(document.queryCommandState('bold')));
        el('formatItalic').setAttribute('aria-pressed', String(document.queryCommandState('italic')));
        el('formatQuote').setAttribute('aria-pressed', String(bookmark.field.classList.contains('quote')));
    }
    const x = (rect.left+rect.right-formatBar.offsetWidth)/2;
    formatBar.style.left = Math.round(Math.max(stream.left+4,Math.min(x,stream.right-formatBar.offsetWidth-4)))+'px';
    const above = rect.top - formatBar.offsetHeight - 6;
    formatBar.style.top = Math.round(above < stream.top ? Math.min(rect.bottom+6,stream.bottom-formatBar.offsetHeight) : above)+'px';
}
document.addEventListener('selectionchange',refreshFormatBar);
document.addEventListener('focusin',refreshFormatBar);
el('stream').addEventListener('scroll',refreshFormatBar,{passive:true});
window.addEventListener('resize',refreshFormatBar);
formatBar.onmousedown = e=>{if(e.button===0)e.preventDefault()};
el('formatChat').onclick = ()=>{
    if (restoreBookmark(formatBookmark)) window.addSelectionToChat();
};
for(const [id,kind] of [['formatBold','bold'],['formatItalic','italic'],['formatLink','link'],['formatQuote','quote']]) {
    el(id).onclick = ()=>{ if(restoreBookmark(formatBookmark)) formatCommand(kind) };
}

function formatCommand(kind) {
    if (kind === 'quote') { toggleQuote(); refreshFormatBar(); return; }
    if (!document.activeElement?.closest('.prose')) return;
    if(kind!=='link') { virtueFormat(kind);refreshFormatBar();return; }
    linkBookmark=bodyBookmark();
    if(!linkBookmark)return;
    const target=virtueLinkTarget();
    if(!target){linkBookmark=null;return}
    savedLinkUrl=target.url||'';
    el('linkHeading').textContent=savedLinkUrl?'Edit link':'Add link';
    el('removeLink').hidden=!savedLinkUrl;
    el('openLink').hidden=!savedLinkUrl;
    el('linkUrl').value=savedLinkUrl;
    el('linkError').textContent='';
    el('linkUrl').removeAttribute('aria-invalid');
    formatBar.hidden=true;
    linkDialog.showModal();
    el('linkUrl').focus();
    el('linkUrl').select();
}

function closeLink() {
    linkDialog.close();
    restoreBookmark(linkBookmark);
    linkBookmark=null;
}
el('linkForm').onsubmit = e=>{
    e.preventDefault();
    const value=webLink(el('linkUrl').value.trim());
    if(!value){el('linkError').textContent='Enter an http:// or https:// address.';el('linkUrl').setAttribute('aria-invalid','true');el('linkUrl').focus();return}
    closeLink();virtueSetLink(value);refreshFormatBar();
};
el('linkUrl').oninput=()=>{el('linkError').textContent='';el('linkUrl').removeAttribute('aria-invalid')};
el('removeLink').onclick=()=>{closeLink();virtueSetLink('');refreshFormatBar()};
el('openLink').onclick=()=>{const url=webLink(savedLinkUrl);if(url)post({op:'openLink',url})};
el('cancelLink').onclick=closeLink;
linkDialog.addEventListener('cancel', e=>{e.preventDefault();closeLink()});
