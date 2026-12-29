'use strict';

const bookmarkOrigins = new WeakMap();
const bookmarkEdits = new WeakMap();
const bookmarkPaint = new Map();
const bookmarkDialog = el('bookmark-dialog');
const bookmarkQuery = el('bookmark-query');
const bookmarkList = el('bookmark-list');
const bookmarkScope = el('bookmark-scope'), bookmarkMessage = el('bookmark-message');
let shownBookmarks = [], chosenBookmark = 0;
let otherBookmarks = [], bookmarkRequest = null, bookmarkIndex = null;
let savedKind = 'all', revisitDraft = null, savedBrowserSelection = null;
const bookmarkRowHeight = 82, bookmarkWindowThreshold = 40;
const bookmarkDates = new Intl.DateTimeFormat('en-US',{month:'short',day:'numeric',year:'numeric'});
const mountedBookmarks = new Map();

function sliceBookmarkOrigin(source, part, offset) {
    bookmarkOrigins.set(part,{source,offset});
}

function remapBookmarkBlocks(entry, removed, added, origins = bookmarkOrigins) {
    if (!entry.bookmarks?.length) return;
    for (const mark of entry.bookmarks) {
        const mapped = [];
        for (const seg of mark.segments) {
            const old = removed.find(b => b.id === seg.fieldId);
            if (!old) { mapped.push(seg); continue; }
            for (const part of added) {
                const next = origins.get(part), prior = origins.get(old);
                let shift;
                if (next?.source === old) shift = -next.offset;
                else if (prior?.source === part) shift = prior.offset;
                else continue;
                const start = Math.max(0,seg.start + shift), end = Math.min(part.text.length,seg.end + shift);
                if (start >= end) continue;
                const last = mapped.at(-1);
                if (last?.fieldId === part.id && last.end === start) {
                    last.end = end; last.raw = part.text.slice(last.start,end);
                } else mapped.push({fieldId:part.id,start,end,raw:part.text.slice(start,end)});
            }
        }
        mark.segments = mapped;
    }
    entry.bookmarks = entry.bookmarks.filter(m => m.segments.length);
}

// Anchor the bookmark to surviving characters. Insertions at an exterior edge
// stay outside the mark. Interior edits follow the passage.
function bookmarkOffsets(entry, fieldId) {
    return (entry.bookmarks || []).flatMap(mark => mark.segments.filter(s => s.fieldId === fieldId)
        .map(s => ({id:mark.id,start:s.start,end:s.end,...(mark.kind==='revisit'
            ? {kind:'revisit',note:mark.note,resolved:mark.resolved} : {})})));
}

function restoreBookmarkOffsets(entry, fieldId, offsets, text) {
    const marks = entry.bookmarks ||= [];
    for (const mark of marks) mark.segments = mark.segments.filter(s => s.fieldId !== fieldId);
    for (const item of offsets) {
        let mark = marks.find(m => m.id === item.id);
        if (!mark) {
            mark = {id:item.id,segments:[]};
            if (item.kind==='revisit') Object.assign(mark,{kind:item.kind,note:item.note,resolved:item.resolved});
            marks.push(mark);
        }
        mark.segments.push({fieldId,start:item.start,end:item.end,raw:text.slice(item.start,item.end)});
    }
    const order = new Map([['title',0], ...entry.blocks.map((block,i) => [block.id,i+1])]);
    entry.bookmarks = marks.filter(m => m.segments.length);
    for (const mark of entry.bookmarks)
        mark.segments.sort((a,b) => order.get(a.fieldId) - order.get(b.fieldId) || a.start - b.start);
}
function editBookmarks(entry, field, before, after, inputTarget, type) {
    if (before === after) return;
    const fieldId = field.dataset.field;
    const prior = bookmarkOffsets(entry,fieldId);
    const history = bookmarkEdits.get(field) || {steps:[],cursor:0};
    if (!prior.length && !history.steps.length) return;
    const fingerprint = writingFingerprint(after);
    if (type === 'historyUndo' || type === 'historyRedo') {
        const undo = type === 'historyUndo';
        let index = history.cursor;
        while (undo ? index > 0 : index < history.steps.length) {
            const step = history.steps[undo ? --index : index++];
            if ((undo ? step.before : step.after) !== fingerprint) continue;
            restoreBookmarkOffsets(entry,fieldId,undo ? step.prior : step.next,after);
            history.cursor = index;
            return;
        }
    }
    const [start,removed,inserted] = writingChange(before,after,inputTarget), end = start + removed;
    for (const mark of entry.bookmarks || []) {
        for (const seg of mark.segments) {
            if (seg.fieldId !== fieldId) continue;
            const left = seg.start, right = seg.end;
            if (right <= start) continue;
            if (left >= end) {
                seg.start += inserted - removed;
                seg.end += inserted - removed;
            } else {
                seg.start = Math.min(start,left);
                seg.end = right > end ? right + inserted - removed : start + inserted;
            }
            seg.raw = after.slice(seg.start,seg.end);
        }
        mark.segments = mark.segments.filter(s => s.end > s.start);
    }
    entry.bookmarks = (entry.bookmarks || []).filter(m => m.segments.length);
    if (type === 'historyUndo' || type === 'historyRedo') { bookmarkEdits.delete(field); return; }
    history.steps.splice(history.cursor);
    history.steps.push({before:writingFingerprint(before),after:fingerprint,prior,next:bookmarkOffsets(entry,fieldId)});
    if (history.steps.length > 256) history.steps.shift();
    history.cursor = history.steps.length;
    bookmarkEdits.set(field,history);
}

function paintBookmarks(entry) {
    for (const [range,group] of bookmarkPaint.get(entry.id) || []) group.delete(range);
    const ranges = [], cache = new Map(), article = section(entry.id);
    for (const mark of entry.bookmarks || []) {
        const name = mark.kind==='revisit' ? (mark.resolved ? 'resolved-revisits' : 'revisits') : 'bookmarks';
        let highlight = CSS.highlights.get(name);
        if (!highlight) {
            highlight = new Highlight();
            highlight.priority = name==='bookmarks' ? -2 : -1;
            CSS.highlights.set(name,highlight);
        }
        for (const seg of mark.segments) {
            if (!cache.has(seg.fieldId)) {
                const field = article?.querySelector('[data-field="' + CSS.escape(seg.fieldId) + '"]');
                cache.set(seg.fieldId,field ? chatFieldContents(field) : null);
            }
            const content = cache.get(seg.fieldId);
            if (!content || content.text.slice(seg.start,seg.end) !== seg.raw) continue;
            const from = runBoundary(content.positions,seg.start), to = runBoundary(content.positions,seg.end);
            if (!from || !to) continue;
            // Edits already remap and repaint these offsets. Thousands of live DOM ranges
            // also make WebKit update every bookmark while typing in unrelated inputs.
            const range = new StaticRange({startContainer:from[0],startOffset:from[1],endContainer:to[0],endOffset:to[1]});
            ranges.push([range,highlight,mark]); highlight.add(range);
        }
    }
    if (ranges.length) bookmarkPaint.set(entry.id,ranges);
    else bookmarkPaint.delete(entry.id);
}

function resetBookmarkPaint() {
    closeHighlightActions();
    if (bookmarkDialog.open) closeBookmarks();
    CSS.highlights.delete('bookmarks');
    CSS.highlights.delete('revisits');
    CSS.highlights.delete('resolved-revisits');
    bookmarkPaint.clear();
    for (const entry of entries) if (entry.bookmarks?.length) paintBookmarks(entry);
}

function marksChanged(entry) {
    closeHighlightActions();
    paintBookmarks(entry);
    document.dispatchEvent(new CustomEvent('virtue-bookmarks-changed',{detail:entry.id}));
}

// Moving the focus to an undo marker or a dialog must not lose the passage.
function savedSelection() {
    if (bookmarkDialog.open && savedBrowserSelection) return savedBrowserSelection;
    const field=document.activeElement, selection=getSelection();
    const range=selection.rangeCount && el('entries').contains(selection.anchorNode) && selection.getRangeAt(0);
    const backward=range && selection.anchorNode===range.endContainer && selection.anchorOffset===range.endOffset;
    // A live Range drifts when typing replaces the marked text. Save logical
    // offsets so undo can recover both ends even after text nodes are split.
    function endpoint(node,offset,side) {
        const host=(node.nodeType===Node.ELEMENT_NODE ? node : node.parentElement)?.closest('[data-field]');
        const info=writingFields.get(host);
        if (!info) return ()=>({node,offset});
        const text=info.block ? info.block.text : info.entry.title;
        const index=writingFieldOffsets(host,range,text.length)[side];
        return ()=>passagePoint(host,index);
    }
    const start=range && endpoint(range.startContainer,range.startOffset,0);
    const end=range && endpoint(range.endContainer,range.endOffset,1);
    return ()=>{
        if (bookmarkDialog.open) {
            (revisitDraft ? el('revisit-question') : bookmarkQuery).focus({preventScroll:true});
            return;
        }
        if (field?.isConnected) field.focus({preventScroll:true});
        if (!start) return;
        const a=start(), b=end();
        if (!a.node.isConnected || !b.node.isConnected) return;
        if (a.field && b.field) setPassageRange(backward ? b : a,backward ? a : b);
        else {
            const restored=new Range();
            restored.setStart(a.node,Math.min(a.offset,a.node.childNodes.length));
            restored.setEnd(b.node,Math.min(b.offset,b.node.childNodes.length));
            selection.removeAllRanges(); selection.addRange(restored);
        }
        refreshFormatBar();
    };
}

// A single native undo step even for a selection spanning multiple entries.
// Only snapshot the affected marks. Text undo can reconstruct a mark with a
// new object identity, so find it by ID when replaying a change.
function changeSavedPassages(changes,restore=savedSelection()) {
    const edits=changes.map(({entry,existing,next})=>({
        entry, mark:existing || next, before:structuredClone(existing), after:structuredClone(next),
        index:existing ? entry.bookmarks.indexOf(existing) : entry.bookmarks?.length || 0
    }));
    function apply(undo) {
        if (!edits.every(({entry})=>entries.includes(entry))) return;
        for (const {entry,mark,before,after,index} of edits) {
            const list=entry.bookmarks ||= [], at=list.findIndex(m=>m.id===mark.id);
            const value=undo ? before : after;
            if (value) {
                const target=at<0 ? mark : list[at];
                delete target.note;
                delete target.resolved;
                Object.assign(target,structuredClone(value));
                if (at<0) list.splice(index,0,target);
            } else if (at>=0) list.splice(at,1);
            marksChanged(entry);
        }
        restore();
        save();
    }
    const host=bookmarkDialog.open ? bookmarkDialog : document.body;
    if (!performUndoableEdit(()=>apply(true),()=>apply(false),null,host)) apply(false);
}

function selectedSavedPassages(kind) {
    return chatSelection().map(p => {
        const entry = entries.find(e => e.id === p.entryId);
        const existing = entry.bookmarks?.find(m => (m.kind==='revisit' ? 'revisit' : 'highlight')===kind && m.segments.length === p.segments.length &&
            m.segments.every((s,i) => s.fieldId === p.segments[i].fieldId && s.start === p.segments[i].start && s.end === p.segments[i].end));
        return {entry,existing,segments:p.segments};
    });
}
function togglePassageBookmark() {
    const picks=selectedSavedPassages('highlight');
    if (!picks.length) { openBookmarks(); return; }
    const remove = picks.every(p => p.existing);
    changeSavedPassages(picks.filter(p=>remove || !p.existing).map(({entry,existing,segments})=>({
        entry,existing,next:remove ? null : {id:uid(),segments}
    })));
    el('bookmark-status').textContent = remove ? 'Highlight removed' : 'Passage highlighted';
}

function revisitSelection() {
    const picks=selectedSavedPassages('revisit');
    if (!picks.length) { openBookmarks('open'); return; }
    if (bookmarkDialog.open) return;
    revisitDraft={journalId,picks,restore:savedSelection()};
    el('ideas-toggle').hidden=true;
    el('bookmark-title').textContent='Revisit passage';
    el('bookmark-browser').hidden=true;
    el('revisit-form').hidden=false;
    el('revisit-excerpt').textContent=picks[0].segments[0].raw.slice(0,200);
    const question=el('revisit-question');
    question.value=picks.length===1 ? picks[0].existing?.note || '' : '';
    bookmarkDialog.showModal();
    question.focus();
}
el('revisit-form').onsubmit=event=>{
    event.preventDefault();
    if (!revisitDraft || revisitDraft.journalId!==journalId) return;
    const {picks,restore}=revisitDraft, note=el('revisit-question').value.trim().slice(0,500);
    for (const {entry,segments,existing} of picks) {
        if (!entries.includes(entry) || (existing && !entry.bookmarks?.includes(existing)) || !segments.every(s=>{
            const text=s.fieldId==='title' ? entry.title : entry.blocks.find(b=>b.id===s.fieldId)?.text;
            return text?.slice(s.start,s.end)===s.raw;
        })) {
            bookmarkMessage.hidden=false;
            bookmarkMessage.textContent='The passage changed. Select it again.';
            return;
        }
    }
    const changes=picks.map(({entry,existing,segments})=>{
        const next=existing ? {...existing} : {id:uid(),kind:'revisit',segments};
        next.resolved=false;
        if (note) next.note=note;
        else if (picks.length===1) delete next.note;
        return {entry,existing,next};
    });
    closeBookmarks();
    changeSavedPassages(changes,restore);
    el('bookmark-status').textContent='Revisit saved';
};
function openBookmarks(kind='all') {
    if (bookmarkDialog.open) return;
    savedBrowserSelection=savedSelection();
    el('bookmark-browser').hidden=false;
    el('revisit-form').hidden=true;
    el('ideas-toggle').hidden=false;
    el('bookmark-title').textContent='Saved';
    setSavedKind(typeof kind==='string' ? kind : 'all');
    bookmarkQuery.value = '';
    bookmarkScope.value = 'current';
    chosenBookmark = 0;
    bookmarkIndex = null;
    bookmarkDialog.showModal();
    renderBookmarks();
    bookmarkQuery.focus();
}

function clearOtherBookmarks() {
    if (bookmarkRequest) post({op:'cancelBookmarks',id:bookmarkRequest,journalId});
    bookmarkRequest = null;
    otherBookmarks = [];
    bookmarkMessage.textContent = '';
    bookmarkMessage.hidden = true;
}

function clearBookmarkResults() {
    closeIdeaPanel();
    savedBrowserSelection=null;
    revisitDraft=null;
    el('revisit-excerpt').textContent='';
    el('revisit-question').value='';
    clearOtherBookmarks();
    bookmarkScope.value = 'current';
    bookmarkQuery.value = '';
    shownBookmarks = [];
    chosenBookmark = 0;
    bookmarkIndex = null;
    mountedBookmarks.clear();
    bookmarkList.replaceChildren();
    bookmarkList.classList.remove('windowed');
    bookmarkList.style.removeProperty('--bookmark-before');
    bookmarkList.style.removeProperty('--bookmark-after');
}

function closeBookmarks() {
    const restore=bookmarkDialog.open && savedBrowserSelection;
    if (bookmarkDialog.open) bookmarkDialog.close();
    clearBookmarkResults();
    if (restore) restore();
}

bookmarkScope.onchange = () => {
    clearOtherBookmarks();
    chosenBookmark = 0;
    if (bookmarkScope.value === 'all') {
        bookmarkRequest = uid();
        bookmarkMessage.textContent = 'Loading saved passages…';
        bookmarkMessage.hidden = false;
        post({op:'listBookmarks',id:bookmarkRequest,journalId});
    }
    bookmarkIndex = null;
    renderBookmarks();
    bookmarkQuery.focus();
};

function receiveLibraryBookmarks(requestId, rows, errorText) {
    if (!bookmarkDialog.open || bookmarkScope.value !== 'all' || !bookmarkRequest || requestId !== bookmarkRequest) return;
    bookmarkRequest = null;
    otherBookmarks = rows;
    bookmarkIndex = null;
    bookmarkMessage.textContent = errorText || '';
    bookmarkMessage.hidden = !errorText;
    renderBookmarks();
}

function jumpToStoredBookmark(entryId,bookmarkId) {
    const entry = entries.find(e => e.id === entryId);
    const mark = entry?.bookmarks?.find(m => m.id === bookmarkId);
    if (mark) {
        if (journalIsFocused() && active !== entryId) toggleJournalFocus();
        if (showChatPassage({entryId,journalId,segments:mark.segments})) return true;
    }
    openBookmarks();
    bookmarkMessage.textContent = 'This saved passage is no longer available.';
    bookmarkMessage.hidden = false;
    el('bookmark-empty').hidden = true;
    return false;
}

function jumpBookmark(item) {
    closeBookmarks();
    if (item.journalId === journalId) jumpToStoredBookmark(item.entryId,item.bookmarkId);
    else requestJournalChange({op:'switchJournal',id:item.journalId,fromJournalId:journalId,
        bookmark:{entryId:item.entryId,bookmarkId:item.bookmarkId}});
}

function indexBookmarks() {
    const rows = [], journalName = el('journal-label').textContent;
    for (const entry of entries) {
        for (const mark of entry.bookmarks || []) {
            rows.push({journalId,journalName,entryId:entry.id,title:entry.title,date:entry.date,bookmarkId:mark.id,
                excerpt:mark.segments.map(s => s.raw).join(' '),kind:mark.kind,note:mark.note,resolved:mark.resolved,entry,mark});
        }
    }
    if (bookmarkScope.value === 'all') for (const item of otherBookmarks) rows.push(item);
    return rows.map(item=>({...item,
        group:item.kind==='revisit' ? (item.resolved===true || item.resolved==='true' ? 'resolved' : 'open') : 'highlight',
        search:[item.journalName,item.title,item.date,item.excerpt,item.note].join(' ').toLocaleLowerCase()}));
}

function showInSaved(mark) {
    openBookmarks();
    const i = shownBookmarks.findIndex(item=>item.mark===mark);
    if (i>=0) chooseBookmark(i,true);
}

function updateSavedPassage(entry, mark, action) {
    if (!entry.bookmarks?.includes(mark)) return;
    const next=action==='remove' ? null : {...mark,resolved:!mark.resolved};
    changeSavedPassages([{entry,existing:mark,next}]);
}

function bookmarkRow(item) {
    const row = node('div','bookmark-result'), go = node('button','bookmark-go');
    const title = node('small'), excerpt = node('span');
    const label = item.title || 'Untitled entry', day = new Date(item.date+'T12:00:00');
    title.textContent = (bookmarkScope.value === 'all' ? item.journalName+' · ' : '') + label + ' · ' +
        (Number.isFinite(day.getTime()) ? bookmarkDates.format(day) : 'Invalid Date');
    excerpt.textContent = item.excerpt;
    go.append(title,excerpt);
    if (item.group!=='highlight') {
        const note=node('small','saved-revisit-note');
        row.classList.add('saved-revisit');
        note.textContent=(item.group==='resolved' ? 'Resolved' : 'Revisit')+(item.note ? ' · '+item.note : '');
        go.append(note);
    }
    go.onclick = ()=>jumpBookmark(item);
    go.onfocus = ()=>chooseBookmark(Number(row.dataset.index),false);
    row.setAttribute('role','listitem');
    row.append(go);
    if (item.entry && item.journalId === journalId) {
        if (item.group!=='highlight') {
            const state=node('button','saved-toggle');
            const resolved=item.group==='resolved';
            state.type='button'; state.textContent=resolved ? 'Reopen' : 'Resolve';
            state.setAttribute('aria-label',state.textContent+' revisit in '+label);
            state.onclick=()=>{
                updateSavedPassage(item.entry,item.mark,'toggle');
                bookmarkQuery.focus();
            };
            row.append(state);
        }
        const del = node('button','bookmark-remove');
        del.type = 'button'; del.textContent = '×'; del.dataset.tip = 'Remove saved passage';
        del.setAttribute('aria-label','Remove saved passage from '+label);
        del.onclick = ()=>{
            updateSavedPassage(item.entry,item.mark,'remove');
            bookmarkQuery.focus();
        };
        row.append(del);
    }
    return row;
}

function paintBookmarkRows() {
    if (!bookmarkDialog.open || revisitDraft) return;
    const count = shownBookmarks.length, windowed = count > bookmarkWindowThreshold;
    const visibleRows = Math.ceil(Math.min(innerHeight*.56,440)/bookmarkRowHeight);
    const first = windowed ? Math.max(0, Math.min(count-visibleRows,Math.floor(bookmarkList.scrollTop/bookmarkRowHeight))-3) : 0;
    const end = windowed ? Math.min(count, first+visibleRows+7) : count;
    bookmarkList.classList.toggle('windowed', windowed);
    bookmarkList.style.setProperty('--bookmark-before',(first*bookmarkRowHeight)+'px');
    bookmarkList.style.setProperty('--bookmark-after',((count-end)*bookmarkRowHeight)+'px');
    const visible = new Set(shownBookmarks.slice(first,end));
    for (const [item,row] of mountedBookmarks) {
        if (!visible.has(item)) {
            if (row.contains(document.activeElement)) bookmarkQuery.focus({preventScroll:true});
            row.remove(); mountedBookmarks.delete(item);
        }
    }
    let next = null;
    for (let i=end-1;i>=first;i--) {
        const item = shownBookmarks[i];
        let row = mountedBookmarks.get(item);
        if (!row) { row=bookmarkRow(item); mountedBookmarks.set(item,row); }
        if (row.dataset.index !== String(i)) {
            row.dataset.index = i;
            row.firstChild.id = 'bookmark-result-'+i;
            row.setAttribute('aria-posinset',String(i+1));
        }
        if (row.getAttribute('aria-setsize') !== String(count)) row.setAttribute('aria-setsize',String(count));
        row.classList.toggle('chosen',i===chosenBookmark);
        if (row.parentNode!==bookmarkList || row.nextSibling!==next) bookmarkList.insertBefore(row,next);
        next = row;
    }
}

function renderBookmarks() {
    const words = bookmarkQuery.value.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
    bookmarkIndex ||= indexBookmarks();
    shownBookmarks = !words.length && savedKind==='all' ? bookmarkIndex :
        bookmarkIndex.filter(item=>(savedKind==='all' || savedKind===item.group) && words.every(word=>item.search.includes(word)));
    chosenBookmark = Math.max(0,Math.min(shownBookmarks.length-1,chosenBookmark));
    paintBookmarkRows();
    const binding = shortcutLabel(shortcutBinding('bookmark'));
    el('bookmark-empty').textContent = words.length ? 'No matching saved passages.' : savedKind==='open' ? 'No open revisits.' :
        savedKind==='resolved' ? 'No resolved revisits.' :
        binding ? 'Select a passage and press ' + binding + ' to highlight it.' : 'Select a passage and choose Highlight selection.';
    el('bookmark-empty').hidden = shownBookmarks.length > 0 || !bookmarkMessage.hidden;
}
function setSavedKind(value) {
    savedKind=value;
    for (const button of bookmarkDialog.querySelectorAll('[data-saved-kind]'))
        button.setAttribute('aria-pressed',String(button.dataset.savedKind===value));
}
for (const button of bookmarkDialog.querySelectorAll('[data-saved-kind]')) button.onclick=()=>{
    setSavedKind(button.dataset.savedKind); chosenBookmark=0; bookmarkList.scrollTop=0; renderBookmarks();
};
function chooseBookmark(i,scroll) {
    if (!shownBookmarks.length) return;
    chosenBookmark = (i + shownBookmarks.length) % shownBookmarks.length;
    if (scroll && shownBookmarks.length > bookmarkWindowThreshold) {
        const top=chosenBookmark*bookmarkRowHeight, bottom=top+bookmarkRowHeight;
        if (top<bookmarkList.scrollTop) bookmarkList.scrollTop=top;
        else if (bottom>bookmarkList.scrollTop+bookmarkList.clientHeight) bookmarkList.scrollTop=bottom-bookmarkList.clientHeight;
    }
    paintBookmarkRows();
    if (scroll) mountedBookmarks.get(shownBookmarks[chosenBookmark])?.scrollIntoView({block:'nearest'});
}
bookmarkList.setAttribute('role','list');
bookmarkList.style.setProperty('--bookmark-row-height',bookmarkRowHeight+'px');
bookmarkList.addEventListener('scroll',paintBookmarkRows,{passive:true});
new ResizeObserver(paintBookmarkRows).observe(bookmarkList);
document.addEventListener('virtue-bookmarks-changed',()=>{
    if (bookmarkDialog.open && !revisitDraft) { bookmarkIndex=null; renderBookmarks(); }
});
bookmarkQuery.oninput = () => { chosenBookmark=0; bookmarkList.scrollTop=0; renderBookmarks(); };
bookmarkQuery.onkeydown = event => {
    if (event.isComposing || !shownBookmarks.length) return;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault(); chooseBookmark(chosenBookmark + (event.key === 'ArrowDown' ? 1 : -1),true);
    } else if (event.key === 'Enter') {
        event.preventDefault(); jumpBookmark(shownBookmarks[chosenBookmark]);
    }
};
el('bookmark-close').onclick = closeBookmarks;
bookmarkDialog.addEventListener('cancel', event => { event.preventDefault(); closeBookmarks(); });
bookmarkDialog.addEventListener('close', () => { if (!bookmarkDialog.open) clearBookmarkResults(); });
window.addEventListener('pagehide',clearBookmarkResults);
el('bookmarks-open').onclick = openBookmarks;
el('formatBookmarkPassage').onclick = () => {
    if (restoreBookmark(formatBookmark)) togglePassageBookmark();
};
el('formatShowSaved').onclick = () => {
    if (restoreBookmark(formatBookmark)) showInSaved(selectedSavedPassages('highlight')[0]?.existing);
};
el('formatRevisit').onclick = () => {
    if (restoreBookmark(formatBookmark)) revisitSelection();
};

// Keep the editor's caret in place. Only inspect painted ranges on a single click,
// never on pointer movement, typing or selection changes.
const highlightActions = node('div');
highlightActions.id = 'highlight-actions';
highlightActions.hidden = true;
highlightActions.setAttribute('role','group');
highlightActions.setAttribute('aria-label','Highlight actions');
highlightActions.onmousedown = event => { if (!event.button) event.preventDefault(); };
document.body.append(highlightActions);
let highlightCaret;

function closeHighlightActions() {
    if (highlightActions.hidden) return;
    const restore = highlightActions.contains(document.activeElement);
    highlightActions.hidden = true;
    if (restore) restoreBookmark(highlightCaret);
    highlightActions.replaceChildren();
    highlightCaret = null;
}

function clickedBookmarks(entry,field,x,y) {
    const painted = bookmarkPaint.get(entry.id);
    if (!painted) return [];
    const matches = new Set();
    if (CSS.highlights.highlightsFromPoint) {
        const hits = new Set(CSS.highlights.highlightsFromPoint(x,y).flatMap(hit=>hit.ranges));
        for (const [range,,mark] of painted) if (hits.has(range)) matches.add(mark);
    } else {
        const range = new Range();
        for (const [part,,mark] of painted) {
            if (!field.contains(part.startContainer)) continue;
            range.setStart(part.startContainer,part.startOffset);
            range.setEnd(part.endContainer,part.endOffset);
            if ([...range.getClientRects()].some(r=>x>=r.left && x<r.right && y>=r.top && y<r.bottom)) matches.add(mark);
        }
    }
    return [...matches];
}

// Bold and link boundaries can split a single imported color into several runs.
function sourceHighlightSegment(field,source) {
    const positions = new Map(), runs = readRuns(field,positions);
    const offset = positions.get(source)?.[0], color = highlightColor(source.dataset.highlightColor);
    let start=0, raw='';
    for (const run of runs) {
        if (run.highlightColor === color) raw += run.text;
        else {
            if (start + raw.length > offset) break;
            start += raw.length + run.text.length;
            raw = '';
        }
    }
    if (raw.trim()) return {fieldId:field.dataset.field,start,end:start+raw.length,raw};
}

function highlightActionRow(label,icon,detail) {
    const row = node('div','highlight-action-row'), title = node('strong');
    row.setAttribute('role','group');
    row.setAttribute('aria-label',label+(detail ? ' '+detail : ''));
    title.append(el(icon).querySelector('svg').cloneNode(true),label);
    row.append(title);
    if (detail) {
        const note = node('div','highlight-detail');
        note.textContent = detail;
        row.append(note);
    }
    highlightActions.append(row);
    return (text,action)=>{
        const button = node('button');
        button.textContent = text;
        button.onclick = event => {
            if (event.detail>1 || !highlightCaret?.field.isConnected) return;
            closeHighlightActions();
            action();
        };
        row.append(button);
    };
}

el('entries').addEventListener('click',event=>{
    const field = event.target.closest('[data-field]');
    if (!field || event.button || event.detail>1 || event.metaKey || event.ctrlKey || event.shiftKey ||
        event.altKey || journalIsFocused() || !getSelection().isCollapsed) return;
    if (!field.contains(getSelection().anchorNode)) return;
    const {entry} = writingFields.get(field);
    const source = event.target.closest('mark[data-highlight-color]');
    const marks = clickedBookmarks(entry,field,event.clientX,event.clientY);
    if (marks.length || source) showHighlightActions(field,entry,source,marks,event.clientX);
});

function showHighlightActions(field,entry,source,marks,x) {
    for (const mark of marks) {
        const revisit = mark.kind==='revisit';
        const status = revisit ? (mark.resolved ? 'Resolved' : 'Revisit') : 'Highlighted';
        const detail = mark.note || (marks.length>1 ? mark.segments[0].raw.slice(0,140) : '');
        const add = highlightActionRow(status,revisit ? 'formatRevisit' : 'formatBookmarkPassage',detail);
        add('Show in Saved',()=>showInSaved(mark));
        if (revisit) add(mark.resolved ? 'Reopen' : 'Resolve',()=>updateSavedPassage(entry,mark,'toggle'));
        else add(source ? 'Unsave' : 'Remove highlight',()=>{
            updateSavedPassage(entry,mark,'remove');
            el('bookmark-status').textContent = source ? 'Removed from Saved' : 'Highlight removed';
        });
    }
    if (source && !marks.some(m=>m.kind!=='revisit')) {
        const segment = sourceHighlightSegment(field,source);
        if (segment) {
            const add = highlightActionRow('Imported','formatBookmarkPassage');
            add('Save highlight',()=>{
                const mark = {id:uid(),segments:[segment]};
                changeSavedPassages([{entry,next:mark}]);
                el('bookmark-status').textContent = 'Highlight saved';
                showHighlightActions(field,entry,source,[...marks,mark],x);
            });
        }
    }
    if (!highlightActions.childElementCount) return;
    const range = getSelection().getRangeAt(0).cloneRange();
    highlightCaret = {field,range};
    const rect = range.getBoundingClientRect(), stream = el('stream').getBoundingClientRect();
    highlightActions.style.maxWidth = (stream.width-12)+'px';
    highlightActions.hidden = false;
    const width = highlightActions.offsetWidth, height = highlightActions.offsetHeight;
    const above = rect.top-height-6;
    highlightActions.style.left = Math.max(stream.left+6,Math.min(x-width/2,stream.right-width-6))+'px';
    highlightActions.style.top = Math.max(stream.top,above>=stream.top ? above : Math.min(rect.bottom+6,stream.bottom-height))+'px';
}

function dismissHighlightActions(event) {
    if (!highlightActions.hidden && !highlightActions.contains(event.target)) closeHighlightActions();
}
document.addEventListener('pointerdown',dismissHighlightActions,true);
document.addEventListener('focusin',dismissHighlightActions);
window.addEventListener('keydown',event=>{
    if (highlightActions.hidden) return;
    if (event.key==='Escape') {
        event.preventDefault();
        event.stopImmediatePropagation();
        closeHighlightActions();
    } else if (event.key!=='Tab') dismissHighlightActions(event);
},true);
el('entries').addEventListener('keydown',event=>{
    if (!highlightActions.hidden && event.key==='Tab' && !event.defaultPrevented && !event.shiftKey) {
        event.preventDefault();
        highlightActions.querySelector('button').focus({preventScroll:true});
    }
});
el('entries').addEventListener('beforeinput',closeHighlightActions,true);
el('stream').addEventListener('scroll',closeHighlightActions,{passive:true});
window.addEventListener('resize',closeHighlightActions);
window.addEventListener('blur',closeHighlightActions);
