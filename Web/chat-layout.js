'use strict';

(() => {
    const panel=el('reflection'), opener=el('reflect'), sidebar=el('journal-sidebar');
    const head=panel.querySelector('.reflect-head'), fold=node('button','chat-collapse'), handle=node('div');
    fold.type='button';
    fold.setAttribute('aria-label','Collapse chat');
    fold.setAttribute('aria-controls','reflection');
    fold.dataset.tip='Collapse chat';
    fold.innerHTML='<svg class="icon" viewBox="0 0 20 20" aria-hidden="true"><rect x="2" y="3" width="16" height="14" rx="2"/><path d="M12.5 3v14m-6.8-10 3 3-3 3"/></svg>';
    head.append(fold);
    handle.id='chat-resizer';
    handle.tabIndex=0;
    handle.setAttribute('role','separator');
    handle.setAttribute('aria-label','Chat panel width');
    handle.setAttribute('aria-controls','reflection');
    handle.setAttribute('aria-orientation','vertical');
    handle.setAttribute('aria-valuemin','280');
    handle.setAttribute('aria-valuemax','720');
    handle.setAttribute('aria-valuenow','320');
    handle.setAttribute('aria-description','Drag or use the arrow keys to resize. Drag to the right edge to collapse. Double-click or press Return for the default width.');
    handle.dataset.tip='Resize chat · Double-click to reset';
    panel.append(handle);

    let preferred=null, collapsedJournal=null;
    function limit() {
        const available=document.body.clientWidth;
        if (getComputedStyle(panel).position==='absolute') return Math.min(720,Math.round(available*.92));
        return Math.max(280, Math.min(720,available - sidebar.offsetWidth - 340));
    }
    function measure() {
        const max=limit();
        panel.style.setProperty('--chat-max',max+'px');
        handle.setAttribute('aria-valuemin',Math.min(280,max));
        handle.setAttribute('aria-valuemax',max);
        const width=Math.round(panel.getBoundingClientRect().width);
        if (width) {
            handle.setAttribute('aria-valuenow',width);
            handle.setAttribute('aria-valuetext',width+' pixels wide');
        }
    }
    window.setChatPanelWidth = value => {
        if (value!==null && (!Number.isInteger(value) || value<280 || value>720)) return;
        preferred=value;
        if (value===null) panel.style.removeProperty('--chat-width');
        else panel.style.setProperty('--chat-width',value+'px');
        measure();
    };
    function commit(width) {
        const changed=preferred!==width;
        window.setChatPanelWidth(width);
        if (changed) post({op:'chatPanelWidth',width});
    }
    window.resetChatPanelCollapse = () => {
        collapsedJournal=null;
        opener.dataset.tip='Chat';
        opener.setAttribute('aria-label','Chat');
    };
    window.isChatCollapsed = () => Boolean(collapsedJournal && collapsedJournal===journalId && panel.hidden);
    function collapse() {
        if (panel.hidden || !journalId) return;
        collapsedJournal=journalId;
        panel.hidden=true;
        opener.setAttribute('aria-expanded','false');
        opener.setAttribute('aria-label','Expand chat');
        opener.dataset.tip='Expand chat';
        opener.focus({preventScroll:true});
    }
    window.resumeCollapsedChat = () => {
        if (!window.isChatCollapsed()) return false;
        if (journalIsFocused()) toggleJournalFocus();
        window.resetChatPanelCollapse();
        panel.hidden=false;
        opener.setAttribute('aria-expanded','true');
        panel.querySelector('textarea').focus({preventScroll:true});
        return true;
    };
    fold.onclick=collapse;
    bindPanelDivider(handle,panel,{
        direction:-1,min:280,max:limit,collapseAt:120,
        preview:width => panel.style.setProperty('--chat-width',width+'px'),
        commit,restore:() => window.setChatPanelWidth(preferred),collapse
    });
    const observer=new ResizeObserver(measure);
    for (const target of [document.body,panel,sidebar]) observer.observe(target);
})();
