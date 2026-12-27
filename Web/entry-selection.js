'use strict';

// Keep the native editing and typing history of each field. A normal WebKit
// drag cannot leave its editing host, even for two adjacent list items.
function proseAt(node) {
    const element = node?.nodeType === Node.ELEMENT_NODE ? node : node?.parentElement;
    return element?.closest('.prose[data-field]');
}

function selectCurrentEntry() {
    const field = proseAt(document.activeElement);
    if (!field || !writingFields.has(field)) return false;
    const article = field.closest('article');
    const range = document.createRange();
    range.selectNodeContents(article);
    range.setStartAfter(article.querySelector('[data-field="title"]'));
    const selection = getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    return true;
}

function setPassageRange(anchor, focus, dragging=false) {
    // While the mouse button is held, WebKit keeps reapplying its native
    // one-host limit. Only the two endpoint fields need to be read-only.
    if (dragging || anchor.field!==focus.field)
        anchor.field.style.webkitUserModify=focus.field.style.webkitUserModify='read-only';
    try {
        getSelection().setBaseAndExtent(anchor.node,anchor.offset,focus.node,focus.offset);
    } finally {
        if (!dragging) anchor.field.style.webkitUserModify=focus.field.style.webkitUserModify='';
    }
}

(function trackPassageDrag() {
    const stream = el('stream');
    let drag, frame;
    function stop(commit=false) {
        cancelAnimationFrame(frame);
        const current=drag;
        drag=null;
        if (!current?.crossed) return;
        const {anchor,focus}=current;
        stream.classList.remove('selecting-passage');
        anchor.field.style.webkitUserModify='';
        if (focus) focus.field.style.webkitUserModify='';
        if (commit && anchor.node.isConnected && focus?.node.isConnected) {
            anchor.field.focus({preventScroll:true});
            setPassageRange(anchor,focus);
            refreshFormatBar();
        }
    }
    function hit(x,y) {
        const caret = document.caretRangeFromPoint(x,y);
        const field = proseAt(caret?.startContainer);
        if (field) return {field,node:caret.startContainer,offset:caret.startOffset};
    }
    function targetPoint(x,y) {
        const {article,anchor} = drag;
        const point = hit(x,y);
        if (point && article.contains(point.field)) return point;
        // A pointer in the gaps, over a picture or beyond this entry should
        // select up to the nearest text edge, never a title or another entry.
        const fields = drag.fields ??= [...article.querySelectorAll('.prose[data-field]')];
        let lo=0, hi=fields.length;
        while (lo<hi) {
            const mid=(lo+hi)>>1;
            if (fields[mid].getBoundingClientRect().bottom < y) lo=mid+1;
            else hi=mid;
        }
        const next=fields[lo], prev=fields[lo-1];
        if (next) {
            const rect=next.getBoundingClientRect();
            if (y >= rect.top) {
                const clamped=hit(Math.max(rect.left+1,Math.min(x,rect.right-1)),y);
                if (clamped?.field===next) return clamped;
            }
            if (!prev || rect.top-y < y-prev.getBoundingClientRect().bottom)
                return {field:next,node:next,offset:0};
        }
        const field=prev || anchor.field;
        return {field,node:field,offset:field.childNodes.length};
    }
    function extend(scroll) {
        if (!drag?.anchor.node.isConnected) return stop();
        const {x,y,anchor,article}=drag;
        const bounds=stream.getBoundingClientRect();
        const edge=Math.min(32,bounds.height/5);
        const dy=y<bounds.top+edge ? y-bounds.top-edge : y>bounds.bottom-edge ? y-bounds.bottom+edge : 0;
        if (scroll && dy) {
            const box=article.getBoundingClientRect();
            if (dy<0 ? box.top<bounds.top : box.bottom>bounds.bottom) {
                const before=stream.scrollTop;
                stream.scrollTop += Math.sign(dy)*Math.min(28,Math.ceil(Math.abs(dy)/2));
                if (stream.scrollTop!==before) frame=requestAnimationFrame(()=>extend(true));
            }
        }
        const point=targetPoint(Math.max(bounds.left+1,Math.min(x,bounds.right-1)),
            Math.max(bounds.top+1,Math.min(y,bounds.bottom-1)));
        if (drag.focus && drag.focus.field!==point.field) drag.focus.field.style.webkitUserModify='';
        drag.focus=point;
        setPassageRange(anchor,point,true);
    }
    el('entries').addEventListener('mousedown',event=>{
        stop();
        if (event.button || event.detail>1 || event.shiftKey || event.ctrlKey || event.metaKey || event.altKey) return;
        const anchor=hit(event.clientX,event.clientY);
        if (!anchor || anchor.field!==proseAt(event.target)) return;
        drag={anchor,article:anchor.field.closest('article')};
    },true);
    document.addEventListener('mousemove',event=>{
        if (!drag) return;
        if (!(event.buttons&1)) return stop();
        if (!drag.crossed && proseAt(event.target)===drag.anchor.field) return;
        event.preventDefault();
        if (!drag.crossed) {
            drag.crossed=true;
            stream.classList.add('selecting-passage');
            formatBar.hidden=true;
        }
        drag.x=event.clientX;
        drag.y=event.clientY;
        cancelAnimationFrame(frame);
        extend(true);
    },true);
    document.addEventListener('mouseup',event=>{
        if (drag?.crossed) {
            event.preventDefault();
            drag.x=event.clientX;
            drag.y=event.clientY;
            extend(false);
        }
        stop(true);
    },true);
    window.addEventListener('blur',()=>stop());
    document.addEventListener('pointercancel',()=>stop());
})();

// Normalize Cmd+A and a drag to one body selection. Leave native selections
// in a single paragraph, a title, a dialog or another input alone.
function selectedPassage() {
    const range=journalTextRange();
    if (!range) return;
    const activeField=proseAt(document.activeElement);
    const entry=writingFields.get(activeField)?.entry;
    if (!entry) return;
    const article=activeField.closest('article');
    if (range.startContainer===article && range.endContainer===article &&
        range.endOffset===article.childNodes.length &&
        article.childNodes[range.startOffset-1]?.dataset?.field==='title') return {entry,whole:true};
    const a=proseAt(range.startContainer), b=proseAt(range.endContainer);
    if (!a || !b || a===b || !article.contains(a) || !article.contains(b)) return;
    const first=writingFields.get(a)?.block, last=writingFields.get(b)?.block;
    if (!first || !last) return;
    const [start]=writingFieldOffsets(a,range,first.text.length);
    const [,end]=writingFieldOffsets(b,range,last.text.length);
    if (start==null || end==null) return;
    const whole=first===entry.blocks[0] && last===entry.blocks.at(-1) && start===0 && end===last.text.length;
    return {entry,first,last,start,end,whole};
}

function passageText({entry,whole,first,last,start,end}) {
    const blocks=whole ? entry.blocks : entry.blocks.slice(entry.blocks.indexOf(first),entry.blocks.indexOf(last)+1);
    const lines=[];
    let previousCell;
    for (const block of blocks) {
        if (block.type!=='text') continue;
        const from=block===first ? start : 0;
        const text=block.text.slice(from,block===last ? end : undefined);
        const depth=bulletDepth(block);
        const line=depth && !from && !(block===last && end===0 && !whole) ? '  '.repeat(Math.min(depth-1,100))+'• '+text : text;
        const cell=tableCellInfo(block);
        if (cell && cell.id===previousCell?.id && cell.row===previousCell.row && cell.column!==previousCell.column)
            lines[lines.length-1]+='\t'+line;
        else lines.push(line);
        previousCell=cell;
    }
    return lines.join('\n');
}

function editPassage({entry,whole,first,last,start,end},text='') {
    if (!whole) return replaceSelectedPassage(entry,first,start,last,end,text);
    const block=entry.blocks[0];
    if (entry.blocks.length===1 && block.type==='text' && !block.text && !block.quote && !block.table && !bulletDepth(block)) {
        getSelection().collapse(document.activeElement,0);
        if (text) document.execCommand('insertText',false,text);
        return;
    }
    clearEntryBody(entry,text);
}

for (const kind of ['copy','cut','paste']) document.addEventListener(kind,event=>{
    if (event.defaultPrevented || !event.clipboardData) return;
    const passage=selectedPassage();
    if (!passage) return;
    event.preventDefault();
    event.stopPropagation();
    if (kind==='paste') {
        const text=event.clipboardData.getData('text/plain');
        if (text) editPassage(passage,text.replace(/\r\n?/g,'\n'));
    } else {
        event.clipboardData.setData('text/plain',passageText(passage));
        if (kind==='cut') editPassage(passage);
    }
},true);

function editBodySelection(event) {
    if (event.defaultPrevented || event.isComposing || onboarding || recordingShortcut) return;
    if (getSelection().isCollapsed) return;
    let text='';
    if (event.type==='keydown') {
        if (event.key==='Enter') text='\n';
        // WebKit skips beforeinput for an article-level Cmd+A range.
        else if (!event.metaKey && !event.ctrlKey && [...event.key].length===1) text=event.key;
        else if (!['Backspace','Delete'].includes(event.key)) return;
    } else if (event.inputType==='insertText' && event.data) text=event.data;
    else if (['insertParagraph','insertLineBreak'].includes(event.inputType)) text='\n';
    else if (!event.inputType?.startsWith('delete')) return;
    const passage=selectedPassage();
    if (!passage) return;
    event.preventDefault();
    event.stopPropagation();
    editPassage(passage,text);
}
document.addEventListener('keydown',editBodySelection,true);
document.addEventListener('beforeinput',editBodySelection,true);
