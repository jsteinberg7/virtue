'use strict';

(() => {
    const trigger = el('insert-menu-button'), menu = el('insert-menu');
    const items = [...menu.querySelectorAll('button')];
    const isOpen = () => menu.matches(':popover-open');
    function position() {
        const rect = trigger.getBoundingClientRect();
        menu.style.left = Math.max(10,Math.min(rect.left,innerWidth-menu.offsetWidth-10))+'px';
        menu.style.top = rect.bottom+6+'px';
    }
    let insertion;
    function writingPosition(editor) {
        if (!editor.isContentEditable || !section(active)?.contains(editor)) return null;
        const range = insertionRange(editor,null);
        return range ? {field:editor,range:range.cloneRange()} : null;
    }
    // WebKit clears the selection before blur on keyboard focus changes.
    document.addEventListener('selectionchange',()=>{
        if (document.activeElement.isContentEditable) insertion = writingPosition(document.activeElement);
    });
    document.addEventListener('focusin',event=>{
        if (!event.target.closest('main > header')) insertion = null;
    });
    function open(index) {
        insertion = writingPosition(document.activeElement) || insertion;
        for (const item of items) {
            item.querySelector('kbd').textContent = shortcutLabel(shortcutBinding(item.dataset.shortcut));
        }
        menu.showPopover();
        position();
        if (index != null) items[index].focus({preventScroll:true});
    }
    // A mouse click should leave the insertion point and selection intact.
    for (const control of [trigger,menu]) control.addEventListener('mousedown',event=>{
        if (event.button===0) event.preventDefault();
    });
    trigger.onclick = event => {
        event.preventDefault();
        if (isOpen()) menu.hidePopover();
        else open(event.detail ? null : 0);
    };
    menu.addEventListener('beforetoggle',event=>{
        trigger.setAttribute('aria-expanded',String(event.newState==='open'));
        if (event.newState==='closed') insertion = null;
    });
    menu.addEventListener('click',event=>{
        if (!event.target.closest('button') || !isOpen()) return;
        const saved = insertion;
        menu.hidePopover();
        if (saved && section(active)?.contains(saved.field)) restoreBookmark(saved);
    },true);
    window.addEventListener('resize',()=>{ if (isOpen()) position(); });
    document.addEventListener('keydown',event=>{
        const key = event.key;
        if (!isOpen()) {
            if (event.target===trigger && (key==='ArrowDown' || key==='ArrowUp')) {
                event.preventDefault();
                open(key==='ArrowDown' ? 0 : items.length-1);
            }
            return;
        }
        if (event.isComposing) return;
        const index = items.indexOf(document.activeElement);
        if (key==='Escape' || key==='Tab' || event.metaKey || event.ctrlKey) {
            menu.hidePopover();
            if (key==='Escape') {
                event.preventDefault();
                event.stopPropagation();
                if (index>=0) trigger.focus({preventScroll:true});
            }
            return;
        }
        if (!['ArrowDown','ArrowUp','Home','End'].includes(key)) return;
        event.preventDefault();
        event.stopPropagation();
        const next = key==='Home' ? 0 : key==='End' ? items.length-1 :
            key==='ArrowDown' ? (index+1)%items.length : index<=0 ? items.length-1 : index-1;
        items[next].focus({preventScroll:true});
    },true);
})();
