'use strict';

function renderTimeBreak(entry,block) {
    const divider=node('div','time-break'), label=node('span'), remove=node('button');
    divider.dataset.block=block.id;
    const full=typeof block.at==='string' && writingTimeLabel(block.at);
    label.textContent=full ? (block.at.startsWith(entry.date+'T') ? writingClock(block.at,false).clock : full) : 'Time break';
    if (full) label.title=full;
    remove.type='button';
    remove.setAttribute('aria-label','Remove time break');
    remove.dataset.tip='Remove time break';
    remove.textContent='×';
    remove.onmousedown=event=>event.preventDefault();
    remove.onclick=()=>removeEmbeddedBlock(entry,block,divider);
    divider.append(label,remove);
    return divider;
}

function insertTimeBreak() {
    const entry=current();
    if (!entry || journalChangePending) return;
    // From the sidebar or title, continue at the end of the entry.
    const tail=entry.blocks.at(-1);
    const following=target ? nextBlockForInsertion(entry) :
        tail?.type==='text' && !tail.text && !tail.table ? tail : null;
    const slot=following ? entry.blocks.indexOf(following) : entry.blocks.length;
    if (!slot || !entry.blocks.slice(0,slot).some(b=>b.type!=='text' || b.text.trim()))
        return referenceNotice('Write something before adding a time break.');
    if (following?.type==='timeBreak' || entry.blocks[slot-1].type==='timeBreak') return;
    const divider={type:'timeBreak',id:uid(),at:localWritingTime()};
    insertEmbeddedBlock(entry,following,divider,bodyBookmark());
}
el('insert-time-break').onclick=insertTimeBreak;

// Read the existing writing spans on return, never on each keystroke. A later
// edit near the beginning of a paragraph may be the most recent timestamp.
function lastWritingMoment(entry) {
    let latest=0;
    for (const block of entry.blocks) {
        if (block.type!=='text') continue;
        for (const span of block.writingTimes || []) {
            const stamp=span[2];
            if (typeof stamp==='string' && stamp.startsWith(entry.date+'T')) {
                const ms=Date.parse(stamp);
                if (ms>latest) latest=ms;
            }
        }
    }
    return latest;
}

(()=>{
    const gap=30*60*1000;
    const lastEdit=new WeakMap();
    const suggestion=node('div','time-break-suggestion'), add=node('button');
    add.type='button';
    add.setAttribute('aria-label','Insert a time break');
    add.onmousedown=event=>event.preventDefault();
    suggestion.append(add);
    let pending=null;
    function hide() {
        pending=null;
        suggestion.remove();
    }
    function dismiss() {
        if (pending) lastEdit.set(pending.entry,Date.now());
        hide();
    }
    function offer() {
        hide();
        const info=writingFields.get(document.activeElement);
        if (!info?.block || info.block.table || journalChangePending) return;
        const {entry}=info, now=new Date();
        if (entry.id!==active || entry.date!==dateKey(now) || !hasOnlyBlankParagraphsAfter(info)) return;
        if (!lastEdit.has(entry)) lastEdit.set(entry,lastWritingMoment(entry));
        const previous=lastEdit.get(entry);
        if (!previous || now.getTime()-previous<gap || !atZenWritingEnd(document.activeElement,getSelection(),false)) return;
        const last=entry.blocks.findLast(b=>b.type!=='text' || b.text.trim());
        if (!last || last.type==='timeBreak') return;
        pending=info;
        add.textContent='+ Time break · '+writingClock(localWritingTime(now),false).clock;
        section(entry.id).append(suggestion);
    }
    add.onclick=()=>{
        if (!pending || pending.entry!==current()) return hide();
        target=pending.block.id;
        dismiss();
        insertTimeBreak();
    };
    const stream=el('entries');
    stream.addEventListener('input',event=>{
        const info=writingFields.get(event.target);
        if (info) lastEdit.set(info.entry,Date.now());
        hide();
    });
    stream.addEventListener('focusin',event=>{
        if (event.target!==add) requestAnimationFrame(offer);
    });
    stream.addEventListener('pointerup',event=>{
        if (event.target.closest('.prose')) requestAnimationFrame(offer);
    });
    stream.addEventListener('keyup',event=>{
        if (['End','ArrowDown','ArrowRight'].includes(event.key)) offer();
    });
    window.addEventListener('focus',()=>requestAnimationFrame(offer));
    window.addEventListener('blur',hide);
    document.addEventListener('focusin',event=>{
        if (pending && event.target!==add && writingFields.get(event.target)!==pending) hide();
    });
    document.addEventListener('selectionchange',()=>{
        if (pending && document.activeElement!==add && !atZenWritingEnd(document.activeElement,getSelection(),false)) hide();
    });
    document.addEventListener('keydown',event=>{
        if (!pending || event.key!=='Escape' || event.isComposing) return;
        event.preventDefault();
        dismiss();
    },true);

    // Backspace from the paragraph after a break removes just the divider.
    stream.addEventListener('keydown',event=>{
        if (event.key!=='Backspace' || event.defaultPrevented || event.isComposing ||
            event.metaKey || event.altKey || event.ctrlKey || event.shiftKey) return;
        const info=writingFields.get(event.target), selection=getSelection();
        if (!info?.block || !selection.isCollapsed || selection.anchorOffset!==0) return;
        const {entry,block}=info;
        const prior=entry.blocks[entry.blocks.indexOf(block)-1];
        if (prior?.type!=='timeBreak' || quoteContext()?.start!==0) return;
        const host=section(entry.id).querySelector('.time-break[data-block="'+CSS.escape(prior.id)+'"]');
        if (!host) return;
        event.preventDefault();
        const caret=bodyBookmark();
        removeEmbeddedBlock(entry,prior,host);
        restoreBookmark(caret);
    },true);
})();
