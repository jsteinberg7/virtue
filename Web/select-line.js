'use strict';

function passagePoint(field,index) {
    const [node,offset]=textPoint(field,index);
    return {field,node,offset};
}

// A logical line ends at a newline or the next paragraph. Its trailing break
// makes the next invocation extend the selection without extra editor state.
function selectJournalLine() {
    const selection=getSelection(), activeField=document.activeElement;
    const context=writingFields.get(activeField);
    if (!context || !selection.rangeCount) return;
    if (!context.block) {
        selection.selectAllChildren(activeField);
        return;
    }
    const range=selection.getRangeAt(0);
    const first=proseAt(range.startContainer), last=proseAt(range.endContainer);
    const firstInfo=writingFields.get(first), lastInfo=writingFields.get(last);
    if (firstInfo?.entry!==context.entry || lastInfo?.entry!==context.entry) return;
    const [start]=writingFieldOffsets(first,range,firstInfo.block.text.length);
    const [,end]=writingFieldOffsets(last,range,lastInfo.block.text.length);
    if (start==null || end==null) return;
    const lineStart=firstInfo.block.text.slice(0,start).lastIndexOf('\n')+1;
    const nextBreak=lastInfo.block.text.indexOf('\n',end);
    let focus=passagePoint(last,nextBreak<0 ? lastInfo.block.text.length : nextBreak+1);
    if (nextBreak<0) {
        // Do not include a neighboring table cell or embedded object just to
        // select a line ending. Repeating the command can still extend past it.
        let next=last.nextElementSibling;
        while (next?.hidden) next=next.nextElementSibling;
        if (next?.matches('.prose[data-field]')) focus=passagePoint(next,0);
        else if (!range.collapsed && start===lineStart && end===lastInfo.block.text.length) {
            const fields=[...last.closest('article').querySelectorAll('.prose[data-field]')];
            const following=fields[fields.indexOf(last)+1];
            if (following) {
                const text=writingFields.get(following).block.text;
                const newline=text.indexOf('\n');
                focus=passagePoint(following,newline<0 ? text.length : newline+1);
            }
        }
    }
    setPassageRange(passagePoint(first,lineStart),focus);
    const edge=document.createRange();
    edge.setStart(focus.node,focus.offset);
    edge.collapse(true);
    const stream=el('stream'), bounds=stream.getBoundingClientRect();
    const rect=edge.getBoundingClientRect();
    const bottom=rect.height ? rect.bottom : focus.field.getBoundingClientRect().top;
    if (bottom>bounds.bottom-12) stream.scrollTop+=bottom-bounds.bottom+12;
}
