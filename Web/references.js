'use strict';

// The Rust core owns the persisted anchor format, excerpt matching and graph.
// The editor sends only the fields involved in a quote, never the whole journal.
async function referenceRequest(request) {
    try {
        const result = await window.webkit.messageHandlers.references.postMessage(JSON.stringify(request));
        return JSON.parse(result);
    } catch { return null; }
}

const referenceState = {
    revision:0, session:0, incoming:new Map(), timers:new Map(), copied:new Map(), notice:null
};

function resetReferences() {
    referenceState.session++;
    referenceState.revision++;
    referenceState.copied.clear();
    referenceState.incoming.clear();
    for (const timer of referenceState.timers.values()) clearTimeout(timer);
    referenceState.timers.clear();
    el('reference-picker')?.remove();
    referenceState.notice?.remove();
}

function referenceNotice(message) {
    referenceState.notice?.remove();
    const notice = node('div','reference-notice');
    notice.setAttribute('role','status');
    notice.textContent = message;
    referenceState.notice = notice;
    document.body.append(notice);
    setTimeout(()=>notice.remove(),3000);
}

function copyReference(requirePassage = false) {
    const selection = chatSelection();
    if (selection.length > 1) return referenceNotice('Select a passage from one entry.');
    if (requirePassage && !selection.length) return referenceNotice('Select the passage again.');
    const entryId = selection[0]?.entryId ?? active;
    if (!entryId || emptyJournalDraft || journalChangePending) return;
    const token = uid(), session = referenceState.session;
    const segments = selection[0]?.segments || [];
    return referenceRequest({op:'make',entryId,segments}).then(anchor=>{
        if (referenceState.session!==session || journalChangePending) return;
        if (!anchor) return referenceNotice('Couldn’t link this passage. Try selecting it again.');
        referenceState.copied.set(token,anchor);
        post({op:'copyReference',journalId,token});
    });
}

function referenceCopied(token,copied) {
    if (!referenceState.copied.has(token)) return;
    if (!copied) referenceState.copied.delete(token);
    referenceNotice(copied ? 'Link copied. Paste into another entry in this journal.' : 'Couldn’t copy the link.');
}

function insertReference(entry,following,anchor,selection) {
    if (!entries.includes(entry) || journalChangePending || !anchor ||
        !entries.some(e=>e.id===anchor.entryId) || following && !entry.blocks.includes(following)) {
        return referenceNotice('This link is unavailable.');
    }
    if (entry.id===anchor.entryId) return referenceNotice('Paste this link in a different entry.');
    insertEmbeddedBlock(entry,following,{type:'reference',id:uid(),target:anchor},selection);
}

function openEntryReference() {
    const entry = current();
    if (!entry || journalChangePending) return;
    const following = nextBlockForInsertion(entry), selection = bodyBookmark();
    openReferencePicker(async source=>{
        const anchor = await referenceRequest({op:'make',entryId:source.id,segments:[]});
        if (current()===entry) insertReference(entry,following,anchor,selection);
    },entry.id);
}

el('insert-reference').onclick = openEntryReference;
el('formatReference').onclick = ()=>copyReference(true);
window.addEventListener('paste',event=>{
    if (!event.target.closest?.('#entries [data-field]') || event.defaultPrevented) return;
    const token = /^virtue:\/\/reference\/([\da-f-]{36})$/i.exec(event.clipboardData?.getData('text/plain')?.trim())?.[1];
    if (!token) return;
    event.preventDefault();
    event.stopPropagation();
    const anchor = referenceState.copied.get(token);
    if (!anchor) return referenceNotice('Copy the link again from this open journal.');
    const entry = current();
    if (entry && section(entry.id)?.contains(event.target))
        insertReference(entry,nextBlockForInsertion(entry),anchor,bodyBookmark());
},true);

function entryPreview(entry) {
    let text = '';
    for (const block of entry.blocks) {
        if (block.type!=='text' || !block.text) continue;
        text += ' ' + block.text.slice(0,320).trim();
        if (text.length>=320) break;
    }
    return text.trim().slice(0,320);
}

async function resolveExcerpt(entry,anchor) {
    const wanted = new Set(anchor.segments.map(s=>s.fieldId));
    const fields = [];
    if (wanted.has('title')) fields.push({fieldId:'title',text:entry.title});
    for (const block of entry.blocks) {
        if (block.type==='text' && wanted.has(block.id)) fields.push({fieldId:block.id,text:block.text});
    }
    const positions = await referenceRequest({op:'resolve',anchor,fields});
    if (!positions) return null;
    const byId = new Map(fields.map(f=>[f.fieldId,f.text]));
    return positions.map(p=>({...p,raw:byId.get(p.fieldId).slice(p.start,p.end)}));
}

function renderReference(entry,block) {
    const card = node('div','entry-reference');
    card.dataset.block = block.id;
    card.tabIndex = -1;
    card.innerHTML = `
        <button class="reference-open" type="button" disabled>
            <span class="reference-heading">
                <svg class="icon" viewBox="0 0 20 20" aria-hidden="true"><path d="M7 3H4v14h3m6-14h3v14h-3M8 10h4m-2-2 2 2-2 2"/></svg>
                <strong>Entry reference</strong><span class="reference-date"></span>
                <svg class="icon" viewBox="0 0 20 20" aria-hidden="true"><path d="M5 15 15 5M6 5h9v9"/></svg>
            </span>
            <span class="reference-preview"></span>
        </button>
        <button class="reference-remove" type="button" data-tip="Remove reference" aria-label="Remove reference">×</button>`;
    card.querySelector('.reference-remove').onclick = ()=>removeReference(entry,block,card);
    return card;
}

function removeReference(entry,block,card) {
    const slot = entry.blocks.indexOf(block);
    if (slot<0 || !card.isConnected) return;
    const marker = document.createComment('');
    function remove() {
        const index = entry.blocks.indexOf(block);
        if (index<0) return;
        const host = referenceCard(entry.id,block.id);
        if (!host) return;
        host.replaceWith(marker);
        entry.blocks.splice(index,1);
        save();
    }
    function undo() {
        if (!marker.isConnected) return;
        entry.blocks.splice(slot,0,block);
        marker.replaceWith(renderReference(entry,block));
        save();
    }
    if (!performUndoableEdit(undo,remove,()=>marker.remove())) remove();
    flushJournalSave();
}

function referenceCard(entryId,blockId) {
    return section(entryId)?.querySelector('.entry-reference[data-block="'+CSS.escape(blockId)+'"]');
}

async function paintReference(edge) {
    const {card,source,anchor} = edge;
    const button = card.querySelector('.reference-open');
    const title = button.querySelector('strong'), preview = button.querySelector('.reference-preview');
    const version = edge.version = (edge.version || 0)+1;
    const {label,keys} = pickerLabel(source);
    title.textContent = label;
    button.querySelector('.reference-date').textContent = keys;
    button.disabled = false;
    const passage = anchor.segments.length>0;
    button.onclick = async ()=>{
        const segments = passage && await resolveExcerpt(source,anchor);
        if (!card.isConnected || !entries.includes(source) || journalChangePending) return;
        if (segments && showChatPassage({entryId:source.id,journalId,segments},true)) return;
        jumpToEntry(source.id);
        if (passage) referenceNotice('The passage changed. Opened the source entry.');
    };
    const segments = passage && await resolveExcerpt(source,anchor);
    if (edge.version!==version || edge.revision!==referenceState.revision || !card.isConnected) return;
    preview.textContent = passage ? (segments ? segments.map(s=>s.raw).join(' ').slice(0,320) :
        'Passage changed · Open entry') : entryPreview(source);
    preview.classList.toggle('excerpt',!!segments);
}

function showBacklinks(id,edges) {
    const article = section(id);
    const button = node('button','reference-backlinks');
    button.type = 'button';
    button.textContent = '↙ ' + edges.length;
    button.dataset.tip = 'Referenced by';
    button.setAttribute('aria-label','Show '+edges.length+' incoming '+(edges.length===1?'link':'links'));
    article.querySelector('h1').before(button);
    const jump = edge=>{
        const {from,card} = edge;
        if (!card.isConnected) return;
        select(from.id);
        card.querySelector('.reference-open').focus({preventScroll:true});
        card.scrollIntoView({block:'center'});
        selectedEntryScrollTop = el('stream').scrollTop;
    };
    button.onclick = ()=>{
        if (edges.length===1) return jump(edges[0]);
        const list = node('div','reference-sources');
        list.popover = 'auto';
        const heading = node('strong');
        heading.textContent = 'Referenced by';
        list.append(heading);
        for (const edge of edges) {
            const row = node('button'), {label,keys} = pickerLabel(edge.from);
            const heading = node('span');
            heading.textContent = label+' · '+keys;
            row.append(heading);
            const context = node('small');
            context.textContent = edge.card.querySelector('.reference-preview').textContent;
            if (context.textContent) row.append(context);
            row.onclick = ()=>{ list.hidePopover(); jump(edge); };
            list.append(row);
        }
        list.ontoggle = ()=>{ if (!list.matches(':popover-open')) list.remove(); };
        button.after(list);
        list.showPopover();
        const rect = button.getBoundingClientRect();
        list.style.left = Math.max(8,Math.min(innerWidth-list.offsetWidth-8,rect.left))+'px';
        list.style.top = Math.max(8,Math.min(innerHeight-list.offsetHeight-8,rect.bottom+4))+'px';
        list.querySelector('button').focus({preventScroll:true});
    };
}

// Typing affects only incoming previews. Rebuild the reverse index on
// structural edits, including undo and restore, from IDs and anchors alone.
async function refreshReferences(typedEntry) {
    const {incoming,timers} = referenceState;
    if (typedEntry) {
        const id = typedEntry.id;
        if (!incoming.has(id)) return;
        clearTimeout(timers.get(id));
        timers.set(id,setTimeout(()=>{
            timers.delete(id);
            incoming.get(id)?.forEach(paintReference);
        },160));
        return;
    }
    const revision = ++referenceState.revision;
    if (!incoming.size && !el('entries').getElementsByClassName('entry-reference').length) return;
    incoming.clear();
    for (const item of el('entries').querySelectorAll('.reference-backlinks,.reference-sources')) item.remove();
    const missing = new Set(el('entries').querySelectorAll('.entry-reference'));
    if (!missing.size) return;
    const byId = new Map(entries.map(e=>[e.id,e]));
    const nodes = entries.map(e=>({id:e.id,links:e.blocks.filter(b=>b.type==='reference')}));
    const index = await referenceRequest({op:'index',nodes});
    if (revision!==referenceState.revision) return;
    for (const [id,links] of Object.entries(index || {})) {
        const source = byId.get(id), edges = [];
        for (const link of links) {
            const from = byId.get(link.from), card = referenceCard(link.from,link.block);
            const anchor = from?.blocks.find(b=>b.id===link.block)?.target;
            if (!card || !source || !anchor) continue;
            missing.delete(card);
            const edge = {card,source,from,anchor,revision};
            edges.push(edge);
            paintReference(edge);
        }
        if (edges.length) incoming.set(id,edges);
    }
    for (const card of missing) {
        const button = card.querySelector('.reference-open');
        button.disabled = true;
        button.onclick = null;
        button.querySelector('strong').textContent = 'Entry unavailable';
        button.querySelector('.reference-date').textContent = '';
        button.querySelector('.reference-preview').textContent = '';
    }
    for (const [id,edges] of incoming) showBacklinks(id,edges);
}
