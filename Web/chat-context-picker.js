'use strict';

// Journal text stays in the editor. Entry search only reads titles and dates.
function attachChatContextPicker(panel, {entry, selection, journal}) {
    const get = s => panel.querySelector(s), picker = get('#chat-context-picker'), toggle = get('#chat-context-toggle');
    const query = get('#chat-context-query'), entriesList = get('.chat-pick-entries'), box = get('textarea');
    let selected = [], mention = null;
    function close(focus = false) {
        picker.hidden = true;
        toggle.setAttribute('aria-expanded','false');
        selected = [];
        mention = null;
        if (focus) box.focus({preventScroll:true});
    }
    function choose(callback) {
        if (mention && box.value === mention.value) {
            box.setRangeText('',mention.start,mention.start+1,'end');
            box.dispatchEvent(new Event('input',{bubbles:true}));
        }
        close(true);
        callback();
    }
    function render() {
        const text = query.value.trim().toLocaleLowerCase();
        const list = document.createDocumentFragment();
        const current = entries.find(e => e.id===active);
        const add = get('.chat-add-entry');
        add.disabled = !current || emptyJournalDraft;
        add.querySelector('small').textContent = add.disabled ? '' : current.title || current.date;
        get('.chat-add-selection').disabled = !selected.length;
        for (const button of picker.querySelectorAll('[data-context-label]'))
            button.hidden = Boolean(text && !button.dataset.contextLabel.includes(text));
        let count = 0;
        for (const e of displayedEntries) {
            if (emptyJournalDraft || (!text && e.id===active) || ![e.title || '',e.date || ''].join(' ').toLocaleLowerCase().includes(text)) continue;
            const button=node('button','chat-pick-entry'), title=node('span'), date=node('small');
            button.type='button'; button.dataset.entryId=e.id;
            title.textContent=e.title || 'Untitled'; date.textContent=e.date;
            button.append(title,date); button.onclick=()=>choose(()=>entry(e.id));
            list.append(button);
            if (++count===30) break;
        }
        entriesList.replaceChildren(list);
        get('.chat-pick-empty').hidden = count>0 || Boolean(picker.querySelector('[data-context-label]:not([hidden])'));
    }
    function open(marker = null) {
        selected = chatSelection();
        mention = marker;
        query.value=''; render(); picker.hidden=false;
        toggle.setAttribute('aria-expanded','true');
        query.focus({preventScroll:true});
    }
    toggle.onmousedown = event => event.preventDefault();
    toggle.onclick = () => picker.hidden ? open() : close(true);
    get('.chat-add-entry').onclick=()=>choose(()=>entry(active));
    get('.chat-add-journal').onclick=()=>choose(journal);
    get('.chat-add-selection').onclick=()=>{ const copy=selected; choose(()=>selection(copy)); };
    get('.chat-add-saved').onclick=()=>choose(()=>window.pickChatForContext?.());
    query.oninput=render;
    picker.onkeydown = event => {
        if (event.isComposing) return;
        const buttons=[...picker.querySelectorAll('button:not([hidden]):enabled')];
        if (event.key==='Escape') { event.preventDefault(); close(true); }
        else if (['ArrowDown','ArrowUp'].includes(event.key) && buttons.length) {
            event.preventDefault(); const i=buttons.indexOf(document.activeElement);
            const n=i<0 ? (event.key==='ArrowDown' ? 0 : buttons.length-1) : (i+(event.key==='ArrowDown'?1:-1)+buttons.length)%buttons.length;
            buttons[n].focus();
        } else if (event.key==='Enter' && document.activeElement===query) { event.preventDefault(); buttons[0]?.click(); }
        event.stopPropagation();
    };
    // Schedule after draft listeners and IME composition have applied the user's text.
    box.addEventListener('input',event=>{
        const end=box.selectionStart;
        if (!event.isComposing && picker.hidden && end===box.selectionEnd && /(?:^|\s)@$/.test(box.value.slice(0,end)))
            open({value:box.value,start:end-1});
    });
    document.addEventListener('pointerdown',event => {
        if (!picker.hidden && !picker.contains(event.target) && !toggle.contains(event.target)) close();
    });
    picker.addEventListener('focusout',event => { if (event.relatedTarget && !picker.contains(event.relatedTarget) && event.relatedTarget!==toggle) close(); });
    return close;
}
