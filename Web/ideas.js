'use strict';

// The quote is regular entry text. Derive its links from the editor so undo,
// deleting an entry, and restoring a backup never need a second write.
const ideas = {
    rows:[], links:new Map(), selected:new Set(), history:false,
    busy:null, owner:null, paired:false, error:''
};
const ideaPanel = el('ideas-panel'), ideaInput = el('idea-input'), ideaSearch = el('idea-search');
const ideaDates = new Intl.DateTimeFormat(undefined,{dateStyle:'medium',timeStyle:'short'});

function resetIdeas() {
    ideas.rows=[]; ideas.links.clear(); ideas.selected.clear();
    ideas.busy=null; ideas.paired=false; ideas.error='';
    refreshPhoneSetting();
    ideaInput.value=''; ideaInput.readOnly=false; el('idea-add').disabled=true;
    closeIdeaPanel();
}

function refreshIdeaLinks(typedEntry) {
    if (typedEntry || !ideas.rows.length && !ideas.links.size) {
        if (!typedEntry) paintIdeaCount();
        return;
    }
    ideas.links.clear();
    for (const entry of entries) {
        for (const block of entry.blocks) {
            if (!block.ideaId || !block.quote || !block.text.trim()) continue;
            if (!ideas.links.has(block.ideaId)) ideas.links.set(block.ideaId,new Map());
            ideas.links.get(block.ideaId).set(entry,block);
        }
    }
    paintIdeaCount();
}
function ideaInHistory(row) { return row.archived || ideas.links.has(row.id); }

function paintIdeaCount() {
    const count=ideas.rows.filter(row=>!ideaInHistory(row)).length;
    const sidebar=el('ideas-sidebar');
    sidebar.hidden=!count;
    sidebar.querySelector('span').textContent=String(count);
    if (ideaPanel.hidden) el('ideas-toggle').textContent=count ? 'Ideas · '+count : 'Ideas';
}

function decorateIdeaQuote(field,block) {
    // Keep the source label out of the editable DOM, copy, search and word counts.
    field.dataset.ideaId=block.ideaId;
    field.setAttribute('aria-label','Idea quote. Command Return opens the original idea.');
    field.setAttribute('aria-keyshortcuts','Meta+Enter');
    field.addEventListener('mousedown',event=>{
        const bounds=field.getBoundingClientRect();
        if (event.button!==0 || event.clientY-bounds.top>23 || event.clientX-bounds.left>100) return;
        event.preventDefault();
        openIdeas(block.ideaId);
    });
    field.addEventListener('keydown',event=>{
        if (event.metaKey && event.key==='Enter' && !event.isComposing) {
            event.preventDefault(); event.stopImmediatePropagation();
            openIdeas(block.ideaId);
        }
    },true);
}

function closeIdeaPanel() {
    ideaPanel.hidden=true;
    ideas.selected.clear(); ideas.owner=null; ideaSearch.value='';
    el('idea-list').replaceChildren();
    el('ideas-toggle').dataset.tip='Ideas';
    paintIdeaCount();
}

function openIdeas(id=null) {
    if (!journalId || journalChangePending || revisitDraft) return;
    if (!bookmarkDialog.open) {
        savedBrowserSelection=savedSelection();
        bookmarkDialog.showModal();
    }
    clearOtherBookmarks();
    el('bookmark-browser').hidden=true;
    el('revisit-form').hidden=true;
    el('bookmark-title').textContent='Ideas';
    const toggle=el('ideas-toggle');
    toggle.hidden=false; toggle.textContent='Saved'; toggle.dataset.tip='Show saved passages';
    ideaPanel.hidden=false;
    ideas.owner=current();
    const source=id && ideas.rows.find(row=>row.id===id);
    ideas.selected.clear();
    ideas.history=!!source && ideaInHistory(source);
    ideaSearch.value='';
    if (source) ideas.selected.add(id);
    renderIdeas();
    if (id) {
        const found=el('idea-list').querySelector('[aria-pressed=true]');
        if (found) { found.focus(); found.scrollIntoView({block:'nearest'}); }
        else showIdeaMessage('The original idea is unavailable. The quote is still in this entry.');
    } else ideaInput.focus();
    if (ideas.paired || ideas.error) post({op:'ideas',action:'list',journalId});
}

el('ideas-sidebar').onclick=el('insert-idea').onclick=()=>openIdeas();
el('ideas-toggle').onclick=()=>{
    if (ideaPanel.hidden) { openIdeas(); return; }
    closeIdeaPanel();
    clearOtherBookmarks();
    el('bookmark-title').textContent='Saved';
    el('bookmark-browser').hidden=false;
    bookmarkScope.value='current'; bookmarkQuery.value='';
    setSavedKind('all'); bookmarkIndex=null; chosenBookmark=0;
    renderBookmarks(); bookmarkQuery.focus();
};

function showIdeaMessage(message) {
    bookmarkMessage.hidden=!message;
    bookmarkMessage.textContent=message;
}

function receiveIdeaState(state) {
    if (state.journalId!==journalId) return;
    const pending=ideas.busy;
    if (state.request && state.request!==pending?.request) return;
    ideas.paired=state.paired===true;
    refreshPhoneSetting();
    ideas.error=state.error || '';
    if (state.request && pending) {
        ideas.busy=null;
        ideaInput.readOnly=false;
        if (!state.error) {
            if (pending.action==='capture') {
                ideaInput.value=''; ideaSearch.value=''; ideas.history=false;
                if (!ideaPanel.hidden) ideaInput.focus();
            }
            ideas.selected.clear();
        }
    }
    if (Array.isArray(state.items)) {
        ideas.rows=state.items.sort((a,b)=>Date.parse(b.createdAt)-Date.parse(a.createdAt));
        refreshIdeaLinks();
    }
    if (!ideaPanel.hidden) renderIdeas();
    else if (state.error && state.request) referenceNotice(state.error);
}

function changeIdea(action,fields) {
    if (ideas.busy || journalChangePending || ideaPanel.hidden) return;
    const request=uid();
    ideas.busy={action,request};
    ideaInput.readOnly=true;
    updateIdeaActions();
    post({op:'ideas',journalId,action,request,...fields});
}

function updateIdeaActions() {
    const rows=ideas.rows.filter(row=>ideas.selected.has(row.id));
    const single=rows.length===1 && rows[0];
    const archive=el('idea-archive');
    archive.hidden=!single || ideas.links.has(single.id) && !single.archived;
    archive.textContent=single?.archived ? 'Restore' : 'Archive';
    archive.disabled=!!ideas.busy;
    const duplicate=rows.some(row=>ideas.links.get(row.id)?.has(ideas.owner));
    el('idea-quote').hidden=!rows.length || duplicate;
    el('idea-write').hidden=!rows.length;
    el('idea-add').disabled=!!ideas.busy || !ideaInput.value.trim();
    el('idea-quote').disabled=el('idea-write').disabled=!!ideas.busy;
}
function renderIdeas() {
    showIdeaMessage(ideas.error);
    const list=el('idea-list'), q=ideaSearch.value.trim().toLocaleLowerCase();
    el('idea-waiting').setAttribute('aria-pressed',String(!ideas.history));
    el('idea-history').setAttribute('aria-pressed',String(ideas.history));
    const fragment=document.createDocumentFragment();
    for (const row of ideas.rows) {
        if (ideaInHistory(row)!==ideas.history || !row.text.toLocaleLowerCase().includes(q)) continue;
        const item=node('div','idea-item'), button=node('button','idea-pick');
        const time=node('small'), text=node('span');
        const links=ideas.links.get(row.id);
        time.textContent=ideaDates.format(new Date(row.createdAt))+(row.archived ? ' · Archived' : '');
        text.textContent=row.text;
        button.append(time,text);
        button.setAttribute('aria-pressed',String(ideas.selected.has(row.id)));
        button.onclick=()=>{
            if (ideas.selected.has(row.id)) ideas.selected.delete(row.id);
            else ideas.selected.add(row.id);
            button.setAttribute('aria-pressed',String(ideas.selected.has(row.id)));
            updateIdeaActions();
        };
        item.append(button);
        for (const [entry,block] of links || []) {
            const link=node('button','idea-link');
            link.textContent='↗ '+(entry.title || 'Untitled')+(entry.date ? ' · '+entry.date : '');
            link.onclick=()=>{
                closeBookmarks();
                jumpToEntry(entry.id);
                const source=section(entry.id)?.querySelector('[data-field="'+CSS.escape(block.id)+'"]');
                source?.focus({preventScroll:true}); source?.scrollIntoView({block:'center'});
            };
            item.append(link);
        }
        fragment.append(item);
    }
    if (!fragment.childElementCount) {
        const empty=node('p');
        empty.textContent=q ? 'No matching ideas.' : ideas.history ?
            'Quoted and archived ideas will appear here.' : 'Save a thought for your next entry.';
        fragment.append(empty);
    }
    list.replaceChildren(fragment);
    updateIdeaActions();
}

ideaInput.oninput=updateIdeaActions;
ideaInput.onkeydown=event=>{
    if (event.key==='Enter' && !event.shiftKey && !event.isComposing) {
        event.preventDefault();
        if (!el('idea-add').disabled) el('idea-form').requestSubmit();
    }
};
el('idea-form').onsubmit=event=>{
    event.preventDefault();
    const text=ideaInput.value.trim();
    if (text) changeIdea('capture',{id:uid().toLowerCase(),text});
};
function refreshPhoneSetting() {
    const encrypted=storageProtection==='Encrypted';
    const label=ideas.paired ? 'Manage iPhone…' : 'Pair iPhone…';
    el('idea-phone').textContent=label;
    el('settings-phone').textContent=encrypted ? label : 'Set password…';
    el('settings-phone-status').textContent=!encrypted ? 'Set a library password before pairing your iPhone.' :
        ideas.paired ? 'This journal receives encrypted ideas from your iPhone.' :
        'Pair your iPhone to send encrypted ideas to this journal.';
}
function pairIdeaPhone() {
    if (journalId && !journalChangePending) post({op:'ideas',action:'pair',journalId});
}
el('idea-phone').onclick=pairIdeaPhone;
el('settings-phone').onclick=()=>{
    if (storageProtection!=='Encrypted') { runStorageAction('protect'); return; }
    closeSettings();
    pairIdeaPhone();
};
el('idea-archive').onclick=()=>{
    const row=ideas.rows.find(row=>ideas.selected.has(row.id));
    if (row) changeIdea('archive',{id:row.id,archived:!row.archived});
};
function showIdeaGroup(history) {
    ideas.history=history;
    ideas.selected.clear();
    renderIdeas();
    el('idea-list').scrollTop=0;
}
el('idea-waiting').onclick=()=>showIdeaGroup(false);
el('idea-history').onclick=()=>showIdeaGroup(true);
ideaSearch.oninput=()=>showIdeaGroup(ideas.history);

function quoteIdeas(create) {
    const rows=[...ideas.selected].map(id=>ideas.rows.find(row=>row.id===id)).filter(Boolean);
    if (!rows.length || ideas.busy || journalChangePending || current()!==ideas.owner) return;
    if (!create && rows.some(row=>ideas.links.get(row.id)?.has(ideas.owner))) return;
    closeBookmarks();
    if (create) el('newEntry').click();
    const entry=current();
    const following=create ? entry.blocks[0] : nextBlockForInsertion(entry);
    const blocks=rows.map(row=>({...paragraph(row.text),quote:true,ideaId:row.id}));
    insertEmbeddedBlocks(entry,following,blocks,bodyBookmark());
}
el('idea-write').onclick=()=>quoteIdeas(true);
el('idea-quote').onclick=()=>quoteIdeas(false);
