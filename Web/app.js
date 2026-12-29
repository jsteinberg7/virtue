'use strict';
const el = id => document.getElementById(id);
const node = (tag, cls) => Object.assign(document.createElement(tag), {className: cls || ''});
const post = data => window.webkit.messageHandlers.journal.postMessage(data);
let entries = [], active, target, hits = [], at = 0;
let emptyJournalDraft = false;
let newEntryPageId = null;
const uid = () => crypto.randomUUID();
const paragraph = text => ({id:uid(), type:'text', text});
let lastDraftCreation=0;
function blankEntry() {
    lastDraftCreation=Math.max(Date.now(),lastDraftCreation+1);
    return {id:uid(),date:dateKey(new Date()),awaitingWriting:true,draftCreatedAt:lastDraftCreation,title:'',blocks:[paragraph('')]};
}
const fmt = (date, options) => new Date(date+'T12:00:00').toLocaleDateString('en-US',options);
function dateKey(date) {return [date.getFullYear(),String(date.getMonth()+1).padStart(2,'0'),String(date.getDate()).padStart(2,'0')].join('-')}
function samples() {
    const rows = [
        ['The long way home','We missed the turn for the highway and stayed on the coast. At the overlook, we passed the thermos back and forth until the coffee went cold.','I want to remember the sound more than the view. Gravel under our shoes, then nothing but the water.'],
        ['A table by the window','The corner café was almost empty. I took the table by the window and watched the rain draw little maps on the glass.'],
        ['Side B','Found the record we played on the coast last summer. I forgot how long the silence is between the first two tracks.'],
        ['Dinner for four','There were only three chairs, so the kitchen stool came out again. Nobody seemed to notice.'],
        ['After the rain','The path was muddy and the dog found every puddle. Back home, four little paw prints dried on the kitchen tiles.'],
        ['A small repair','The blue cup is glued back together. It holds pencils now.'],
        ['First light','Took a coat and walked to the coast before breakfast. I had the whole stretch of sand to myself.']
    ];
    return rows.map(([title, first, last], i) => {
        const day = new Date();day.setDate(day.getDate()-i);
        const blocks=[paragraph(first)];
        if(!i) blocks.push({id:uid(),type:'media',items:['coast','shore'].map((name,i)=>({type:'image',src:'photos/'+name+'.jpg',name:i?'Water at the edge of the shore':'Big Sur coastline'}))},paragraph(last));
        return {id:uid(),date:dateKey(day),title,blocks};
    });
}
let storageProtection = 'Unencrypted';
function setStorageProtection(protectedLibrary) {
    storageProtection = protectedLibrary ? 'Encrypted' : 'Unencrypted';
    el('status').textContent = storageProtection;
}
let saveTimer, saveRevision = 0;
// During typing, serialize only entries whose editor fields changed. A
// structural edit or an explicit retry always rebuilds the entire snapshot.
let serializedEntries = new WeakMap();
function editorSnapshot() {
    if (emptyJournalDraft) return '[]';
    return '['+entries.map(entry=>{
        let json=serializedEntries.get(entry);
        if (json===undefined) {
            json=JSON.stringify(entry);
            serializedEntries.set(entry,json);
        }
        return json;
    }).join(',')+']';
}
function flushJournalSave(force = false) {
    if (!saveTimer && !force || (emptyJournalDraft && !saveRevision) || !journalId) return;
    clearTimeout(saveTimer);
    saveTimer = null;
    if (force) serializedEntries=new WeakMap();
    post({op:'save',snapshot:editorSnapshot(),journalId,revision:saveRevision});
}
function save(typedEntry) {
    if (emptyJournalDraft) el('index').classList.remove('draft-only');
    emptyJournalDraft = false;
    scheduleJournalSave(typedEntry);
}
function scheduleJournalSave(typedEntry) {
    refreshReferences(typedEntry);
    refreshIdeaLinks(typedEntry);
    if (typedEntry) serializedEntries.delete(typedEntry);
    else serializedEntries=new WeakMap();
    saveRevision++;
    scheduleCounts();
    // At most one whole-library bridge copy per short burst of typing.
    if (!saveTimer) saveTimer = setTimeout(flushJournalSave,150);
}
function saveStatus(ok,revision,id) {
    if (revision != null && (id !== journalId || revision !== saveRevision)) return;
    const warning = el('focus-save-error');
    if (warning.hidden !== ok) warning.hidden = ok;
}
el('retry-save').onclick = () => flushJournalSave(true);
document.addEventListener('visibilitychange',()=>{ if (document.hidden) flushJournalSave(); });
window.addEventListener('blur',()=>flushJournalSave());
function current(){return entries.find(e=>e.id===active)}
function section(id){return document.getElementById('entry-'+id)}
let selectedEntryScrollTop = null;
let openingArticle = null;
let newEntryViewport = null;
function alignNewEntryPage() {
    const stream = el('stream');
    section(active).scrollIntoView({block:'start',inline:'nearest'});
    selectedEntryScrollTop=stream.scrollTop;
    newEntryViewport=journalIsFocused() ? null : {width:stream.clientWidth,height:stream.clientHeight};
}
function realignResizedPage() {
    if (!newEntryViewport) return false;
    const stream=el('stream');
    if (newEntryViewport.width===stream.clientWidth && newEntryViewport.height===stream.clientHeight) return false;
    // A reflow can move the draft and clamp scrollTop before WebKit delivers the resize.
    alignNewEntryPage();
    return true;
}
new ResizeObserver(realignResizedPage).observe(el('stream'));
// Each zoom rewraps all earlier entries. Keep a DOM position and its height
// in the reading pane rather than a pixel offset into the whole journal.
let journalZoomAnchor = null;
function captureJournalZoom() {
    const stream = el('stream'), view = stream.getBoundingClientRect();
    if (!view.height || !section(active) || newEntryViewport) return;
    const remember = (target, fraction, y) => {
        journalZoomAnchor = {target, fraction, height:(y-view.top)/view.height, active};
    };
    const selection = getSelection(), field = document.activeElement;
    if (field.matches('[data-field]') && field.contains(selection.focusNode)) {
        const caret = document.createRange();
        caret.setStart(selection.focusNode,selection.focusOffset);
        caret.collapse(true);
        const rect = caret.getBoundingClientRect(), y = rect.top + rect.height/2;
        if (rect.height && y >= view.top && y <= view.bottom) return remember(caret,.5,y);
    }
    const x = view.left + view.width/2, y = view.top + view.height/2;
    const line = document.caretRangeFromPoint(x,y);
    if (line && el('entries').contains(line.startContainer)) {
        const rect = line.getBoundingClientRect(), middle = rect.top + rect.height/2;
        if (rect.height && Math.abs(middle-y)<32) return remember(line,.5,middle);
    }
    // Photos, blank lines and modal overlays may have no hit-testable text.
    // Locate the block geometrically without scanning a long journal.
    function blockAt(parent) {
        const blocks = parent.children;
        let lo = 0, hi = blocks.length;
        while (lo < hi) {
            const mid = (lo+hi) >>> 1;
            if (blocks[mid].getBoundingClientRect().bottom < y) lo = mid+1;
            else hi = mid;
        }
        return blocks[lo] || parent.lastElementChild || parent;
    }
    const article = journalIsFocused() ? section(active) : blockAt(el('entries'));
    const block = blockAt(article), rect = block.getBoundingClientRect();
    const fraction = rect.height ? Math.max(0,Math.min(1,(y-rect.top)/rect.height)) : 0;
    remember(block,fraction,rect.top + fraction*rect.height);
}
function restoreJournalZoom() {
    const anchor = journalZoomAnchor;
    if (!anchor) return;
    const stream = el('stream');
    function align() {
        if (anchor !== journalZoomAnchor || anchor.active !== active) return;
        const rect = anchor.target.getBoundingClientRect(), view = stream.getBoundingClientRect();
        if (rect.height && view.height) {
            stream.scrollTop += rect.top + anchor.fraction*rect.height - view.top - anchor.height*view.height;
            selectedEntryScrollTop = stream.scrollTop;
            revealIndexRow();
        }
    }
    align();
    // Sidebar, chat and minimap widths can settle in the next resize cycle.
    requestAnimationFrame(()=>requestAnimationFrame(()=>{
        if (anchor !== journalZoomAnchor) return;
        align();
        journalZoomAnchor = null;
    }));
}
function markIndexRow(id, selected) {
    const row = el('index-entry-'+id);
    if (!row) return;
    row.classList.toggle('active',selected);
    if (selected) row.setAttribute('aria-current','true');
    else row.removeAttribute('aria-current');
}
function revealIndexRow(row = el('index-entry-'+active)) {
    const list = el('index');
    if (!row || !list.clientHeight || !list.clientWidth) return;
    const view = list.getBoundingClientRect(), item = row.getBoundingClientRect();
    // Move only the index, including when it becomes a horizontal strip at narrow widths.
    function nearest(start,end,first,last) {
        if (start < first && end < last) return Math.max(start-first,end-last);
        if (start > first && end > last) return Math.min(start-first,end-last);
        return 0;
    }
    const left = view.left + list.clientLeft, top = view.top + list.clientTop;
    const dx = nearest(item.left,item.right,left,left+list.clientWidth);
    const dy = nearest(item.top,item.bottom,top,top+list.clientHeight);
    if (dx || dy) list.scrollBy(dx,dy);
}
function select(id){
    if(id===active)return;
    openingArticle=null;
    newEntryViewport=null;
    section(active)?.classList.remove('current-entry');
    markIndexRow(active,false);
    active=id;target=null;section(id)?.classList.add('current-entry');markIndexRow(id,true);scheduleCounts();
    revealIndexRow();
    window.chatActiveEntryChanged?.(id);
    scheduleEntryPlayer();
}
function openIndexRow(row) {
    const id = row.dataset.id;
    row.focus({preventScroll:true});
    if (id===active) revealIndexRow(row);
    else select(id);
    scrollToEntry(id);
}
function scrollToEntry(id) {
    section(id).scrollIntoView({block:'start',inline:'nearest'});
    // Several short entries can share the last viewport. Keep the chosen row until the reader scrolls.
    selectedEntryScrollTop = el('stream').scrollTop;
}
// WebKit lays out earlier photos and videos as they load, even offscreen.
function alignOpeningEntry(event) {
    if (!openingArticle || journalIsFocused() || !openingArticle.contains(document.activeElement) ||
        el('stream').scrollTop!==selectedEntryScrollTop) return;
    if (event.target.compareDocumentPosition(openingArticle) & Node.DOCUMENT_POSITION_FOLLOWING)
        scrollToEntry(active);
}
el('entries').addEventListener('load',alignOpeningEntry,true);
el('entries').addEventListener('loadedmetadata',alignOpeningEntry,true);
for (const type of ['pointerdown','keydown','wheel','beforeinput']) {
    document.addEventListener(type,()=>{
        openingArticle = null;
        journalZoomAnchor = null;
    },{capture:true,passive:true});
}
let timelineOrder = 'oldest';
let displayedEntries = [];
function getTimelineOrder() { return timelineOrder; }
function validEntryDate(value) {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return '';
    const day = new Date(value+'T00:00:00Z');
    return Number.isFinite(day.getTime()) && day.toISOString().slice(0,10)===value ? value : '';
}
const indexYear = entry => validEntryDate(entry.date).slice(0,4);
function timelineKey(entry) {
    const day = validEntryDate(entry.date);
    if (!day) return '';
    if (entry.awaitingWriting) return day+'~'+(Number.isSafeInteger(entry.draftCreatedAt) ? String(entry.draftCreatedAt).padStart(16,'0') : '');
    const stamp = /^(\d{4}-\d{2}-\d{2})T([01]\d|2[0-3]):([0-5]\d)(?::([0-5]\d)(?:\.(\d{1,9}))?)?(?:Z|[+-]\d{2}:\d{2})?$/.exec(entry.writtenAt || '');
    if (!stamp || stamp[1]!==day) return day;
    return day+'T'+stamp[2]+stamp[3]+(stamp[4] || '00')+(stamp[5] || '').padEnd(9,'0');
}
function compareTimelineKeys(a,b,order) {
    if (a===b) return 0;
    if (!a || !b) return a ? -1 : 1;
    return (a<b ? -1 : 1)*(order==='oldest' ? 1 : -1);
}
function orderedTimelineEntries(source,order) {
    // The file keeps its original sequence. Stable sort retains ties in source order.
    return source.map(entry=>({entry,key:timelineKey(entry)}))
        .sort((a,b)=>compareTimelineKeys(a.key,b.key,order)).map(row=>row.entry);
}
function sortTimelineEntries() {
    displayedEntries=orderedTimelineEntries(entries,timelineOrder);
    return displayedEntries;
}
function newestTimelineEntry() {
    let newest=entries[0], newestKey=timelineKey(newest);
    for (let i=1;i<entries.length;i++) {
        const key=timelineKey(entries[i]);
        if (compareTimelineKeys(key,newestKey,'newest') < 0) {
            newest=entries[i];
            newestKey=key;
        }
    }
    return newest;
}
function storeTimelineEntry(entry) {
    const previous=entries.indexOf(entry);
    const others=previous<0 ? entries : entries.filter((_,i)=>i!==previous);
    const keys=others.map(timelineKey);
    const monotonic=order=>keys.every((key,i)=>!i || compareTimelineKeys(keys[i-1],key,order)<=0);
    const order=monotonic('oldest') ? 'oldest' : monotonic('newest') ? 'newest' : null;
    if (!order) {
        if (previous<0) entries.push(entry);
        return;
    }
    const key=timelineKey(entry);
    const before=keys.findIndex((other,i)=>{
        const cmp=compareTimelineKeys(key,other,order);
        return cmp<0 || (cmp===0 && previous>=0 && i>=previous);
    });
    const next=before<0 ? others.length : before;
    if (previous===next) return;
    if (previous>=0) entries.splice(previous,1);
    entries.splice(next,0,entry);
}
const indexDate = new Intl.DateTimeFormat('en-US',{month:'short',day:'numeric'});

function indexGroup(year) {
    const group = node('div','index-year'), heading = node('h2');
    group.dataset.year = year;
    heading.id = 'index-year-' + (year || 'undated');
    heading.textContent = year || 'Undated';
    group.setAttribute('role','group');
    group.setAttribute('aria-labelledby',heading.id);
    group.append(heading);
    return group;
}

function updateIndexDate(row, entry, year) {
    const day = new Date(entry.date+'T12:00:00');
    row.firstElementChild.textContent = year && Number.isFinite(day.getTime()) ? indexDate.format(day) : '';
}

function indexRow(entry, year) {
    const row = node('button'), title = node('strong');
    row.dataset.id = entry.id;
    row.id = 'index-entry-' + entry.id;
    title.textContent = entry.title || 'Untitled';
    row.append(node('small'),title);
    updateIndexDate(row,entry,year);
    row.onclick = () => openIndexRow(row);
    return entryIndexItem(row,entry);
}

function renderIndex(ordered, reuseRows=false){
    const list = document.createDocumentFragment();
    const index=el('index');
    index.classList.toggle('draft-only',emptyJournalDraft);
    const focused=index.contains(document.activeElement) ? document.activeElement : null;
    let group;
    for (const entry of ordered) {
        const year = indexYear(entry);
        if (!group || group.dataset.year !== year) {
            group = indexGroup(year);
            list.append(group);
        }
        group.append((reuseRows && el('index-entry-'+entry.id)?.parentElement) || indexRow(entry,year));
    }
    index.replaceChildren(list);
    if (focused?.isConnected) focused.focus({preventScroll:true});
    markIndexRow(active,true);
}

function positionIndexEntry(entry,next) {
    const year = indexYear(entry), index = el('index');
    const item=el('index-entry-'+entry.id)?.parentElement || indexRow(entry,year);
    const row=item.firstElementChild;
    const oldGroup=item.parentElement, nextRow=next && el('index-entry-'+next.id)?.parentElement;
    let group=el('index-year-'+(year || 'undated'))?.parentElement;
    if (!group) {
        group=indexGroup(year);
        index.insertBefore(group,nextRow?.parentElement || null);
    }
    const before=nextRow?.parentElement===group ? nextRow : null;
    if (item.parentElement!==group || item.nextElementSibling!==before) {
        const focused=row===document.activeElement;
        group.insertBefore(item,before);
        if (focused) row.focus({preventScroll:true});
    }
    if (oldGroup && oldGroup!==group && oldGroup.childElementCount===1) oldGroup.remove();
    updateIndexDate(row,entry,year);
    markIndexRow(entry.id,entry.id===active);
}
function arrangeArticles(ordered) {
    // Keep the current editing host attached. Moving siblings preserves WebKit's
    // selection and native undo, including on systems without Element.moveBefore.
    const stream=el('entries'), pivot=ordered.findIndex(entry=>entry.id===active);
    function place(article,before) {
        if (article===before || article.nextElementSibling===before) return;
        if (stream.moveBefore) stream.moveBefore(article,before);
        else stream.insertBefore(article,before);
    }
    let before=section(active);
    for (let i=pivot-1;i>=0;i--) {
        const article=section(ordered[i].id);
        place(article,before); before=article;
    }
    let previous=section(active);
    for (let i=pivot+1;i<ordered.length;i++) {
        const article=section(ordered[i].id);
        place(article,previous.nextElementSibling); previous=article;
    }
}
function holdTimelinePosition(change) {
    const anchor=section(active);
    const top=anchor.getBoundingClientRect().top;
    const focused=document.activeElement;
    const selection=getSelection(), {anchorNode,anchorOffset,focusNode,focusOffset}=selection;
    change();
    if (focused?.isConnected && focused!==document.activeElement) focused.focus({preventScroll:true});
    if (anchorNode?.isConnected && focusNode?.isConnected &&
        (selection.anchorNode!==anchorNode || selection.anchorOffset!==anchorOffset || selection.focusNode!==focusNode || selection.focusOffset!==focusOffset))
        selection.setBaseAndExtent(anchorNode,anchorOffset,focusNode,focusOffset);
    const stream=el('stream');
    stream.scrollTop+=anchor.getBoundingClientRect().top-top;
    selectedEntryScrollTop=stream.scrollTop;
    revealIndexRow();
    if (!el('searchBar').hidden) scan();
}
function updateIndexEntry(entry) {
    const ordered=sortTimelineEntries(), next=ordered[ordered.indexOf(entry)+1];
    const article=section(entry.id);
    if (article && article.nextElementSibling!==(next ? section(next.id) : null)) {
        holdTimelinePosition(()=>{
            arrangeArticles(ordered);
            positionIndexEntry(entry,next);
        });
    } else positionIndexEntry(entry,next);
}
function setTimelineOrder(order) {
    if (!['oldest','newest'].includes(order) || timelineOrder===order) return;
    timelineOrder=order;
    if (!active || !section(active)) return;
    const ordered=sortTimelineEntries();
    holdTimelinePosition(()=>{
        arrangeArticles(ordered);
        renderIndex(ordered,true);
    });
}
el('index').addEventListener('keydown',event=>{
    if (event.defaultPrevented || event.isComposing || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const row = event.target.closest('.index-item')?.firstElementChild;
    if (!row) return;
    if (event.key==='Backspace' || event.key==='Delete') {
        event.preventDefault();
        if (!event.repeat) confirmEntryDeletion(entries.find(e=>e.id===row.dataset.id));
        return;
    }
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
    event.preventDefault();
    const index = displayedEntries.findIndex(e=>e.id===row.dataset.id);
    const next = displayedEntries[index+(event.key==='ArrowDown' ? 1 : -1)];
    if (next) openIndexRow(el('index-entry-'+next.id));
});
function field(e,b){
    const title=!b, quote=b?.quote === true, n=node(title?'h1':quote?'blockquote':'div',title?'':quote?'prose quote':'prose');
    writingFields.set(n,{entry:e,block:b});
    const coloredTitle=title && Array.isArray(e.titleRuns);
    n.contentEditable=title?'plaintext-only':'true';n.setAttribute('role','textbox');n.setAttribute('aria-label',title?'Entry title':quote?'Quote':'Entry text');
    if(title || quote)n.dataset.placeholder=title?'Untitled':'Quote…';
    n.dataset.field=b?.id||'title';
    if(coloredTitle)renderTextBlock(n,{text:e.title,runs:e.titleRuns});
    else if(title)n.textContent=e.title;
    else renderTextBlock(n,b);
    if (b?.ideaId && quote) decorateIdeaQuote(n,b);
    if (bulletDepth(b)) renderBullet(n,b);
    n.onfocus=()=>{select(e.id);target=b?.id||null};
    n.onbeforeinput = event => captureWritingTarget(n,event);
    n.oninput = event => {
        const before = title ? e.title : b.text;
        if (title) {
            if(coloredTitle)storeTitleRuns(e,n);
            else e.title=n.textContent ? n.innerText : '';
            // WebKit leaves a caret <br> on deletion. Keep it intact for native undo.
            n.toggleAttribute('data-cleared',!e.title);
            el('index-entry-'+e.id).querySelector('strong').textContent=e.title || 'Untitled';
        } else {
            storeRuns(b,readRuns(n));
            if (b.ideaId && !!before.trim() !== !!b.text.trim()) refreshIdeaLinks();
        }
        if (e.bookmarks?.length || bookmarkEdits.has(n)) {
            editBookmarks(e,n,before,title ? e.title : b.text,writingTargets.get(n),event.inputType);
            marksChanged(e);
        }
        recordWritingEdit(e,b,n,before,title ? e.title : b.text,event.inputType);
        save(e);
        if (!el('searchBar').hidden) scan();
    };
    n.onpaste=ev=>{
        ev.preventDefault();const text=ev.clipboardData.getData('text/plain');
        const song = !title && !quote && musicLink(text);
        const range = song && insertionRange(n, null);
        if (range) {
            if (range.collapsed) {
                const track = {type:'song', url:song.url.href, id:uid()};
                insertBlock(e,track,b.id);
                fillAttachedSong(e,track,track.url);
            }
            else document.execCommand('createLink', false, song.url.href);
            return;
        }
        if(title)document.execCommand('insertText',false,text.replace(/[\r\n]+/g,' '));else pasteProse(text);
    };
    if(title)n.onkeydown=ev=>{if(ev.key==='Enter'){ev.preventDefault();section(e.id).querySelector('.prose').focus()}};
    return n;
}
// Each title and paragraph is an independent editing host. WebKit handles movement
// within a host; at its visual edge we carry the same horizontal position forward.
let arrowColumn = null;
function adjacentField(origin, down) {
    const cell=origin.closest('.journal-table td,.journal-table th');
    if (cell) {
        const fields=Array.from(cell.querySelectorAll('[data-field]'));
        const next=fields[fields.indexOf(origin)+(down ? 1 : -1)];
        if (next) return next;
        const table=cell.closest('table'), row=cell.parentElement.sectionRowIndex+(down ? cell.rowSpan : -1);
        if (row>=0 && row<table.rows.length) {
            const column=Number(cell.dataset.column);
            const sameColumn=Array.from(table.querySelectorAll('[data-column]')).find(candidate=>{
                const top=candidate.parentElement.sectionRowIndex, left=Number(candidate.dataset.column);
                return row>=top && row<top+candidate.rowSpan && column>=left && column<left+candidate.colSpan;
            });
            const hosts=sameColumn?.querySelectorAll('[data-field]');
            if (hosts?.length) return down ? hosts[0] : hosts[hosts.length-1];
        }
        const hosts=table.querySelectorAll('[data-field]');
        if (hosts.length) origin=down ? hosts[hosts.length-1] : hosts[0];
    }
    const scope = journalIsFocused() ? origin.closest('article') : el('entries');
    const fields = document.createTreeWalker(scope, NodeFilter.SHOW_ELEMENT, {
        acceptNode: n => n.hasAttribute('data-field') ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP
    });
    fields.currentNode = origin;
    return down ? fields.nextNode() : fields.previousNode();
}
function caretBox(range, field) {
    const rect = range.getBoundingClientRect();
    if (rect.height) return rect;
    // WebKit sometimes places the caret in a block node next to a line break.
    const container = range.startContainer;
    if (container.nodeType === Node.ELEMENT_NODE) {
        const following = container.childNodes[range.startOffset];
        const previous = container.childNodes[range.startOffset - 1];
        if (following || previous) {
            const adjacent = document.createRange();
            adjacent.selectNode(following || previous);
            const boxes = adjacent.getClientRects();
            const box = following ? boxes[0] : boxes[boxes.length - 1];
            if (box?.height) return {left:following ? box.left : box.right, top:box.top, height:box.height};
        }
    }
    return (container.parentElement?.closest('div[contenteditable] div') || field).getBoundingClientRect();
}
function navigateEditor(event) {
    if (event.defaultPrevented || event.isComposing || event.shiftKey || event.altKey ||
        event.metaKey || event.ctrlKey || !['ArrowUp','ArrowDown'].includes(event.key)) {
        arrowColumn = null;
        return;
    }
    const origin = event.target.closest('[data-field],.gallery');
    if (!origin || (origin.matches('.gallery') && event.target !== origin)) return;
    const down = event.key === 'ArrowDown';
    const bounds = origin.getBoundingClientRect();
    if (origin.hasAttribute('data-field')) {
        const sel = getSelection();
        if (!sel.rangeCount || !sel.isCollapsed || !origin.contains(sel.focusNode)) return;
        const caret = caretBox(sel.getRangeAt(0), origin);
        if (arrowColumn === null) arrowColumn = caret.left;
        const lineHeight = parseFloat(getComputedStyle(origin).lineHeight);
        const mid = caret.top + caret.height / 2;
        if (down ? mid < bounds.bottom - lineHeight : mid > bounds.top + lineHeight) return;
    } else if (arrowColumn === null) arrowColumn = bounds.left;

    const next = adjacentField(origin, down);
    if (!next) return;
    event.preventDefault();
    const stream = el('stream');
    const view = stream.getBoundingClientRect();
    const lineHeight = parseFloat(getComputedStyle(next).lineHeight);
    const edgeY = () => {
        const box = next.getBoundingClientRect();
        return down ? box.top + lineHeight / 2 : box.bottom - lineHeight / 2;
    };
    // Hit testing needs a visible line even when a video or a large gallery spans screens.
    const y = edgeY();
    if (y < view.top + lineHeight) stream.scrollTop += y - view.top - lineHeight;
    else if (y > view.bottom - lineHeight) stream.scrollTop += y - view.bottom + lineHeight;
    next.focus({preventScroll:true});
    const nextBox = next.getBoundingClientRect();
    const x = Math.max(nextBox.left + 1, Math.min(arrowColumn, nextBox.right - 1));
    let placement = document.caretRangeFromPoint(x, edgeY());
    if (!placement || !next.contains(placement.startContainer)) {
        placement = document.createRange();
        placement.selectNodeContents(next);
        placement.collapse(down);
    }
    getSelection().removeAllRanges();
    getSelection().addRange(placement);
}
el('entries').addEventListener('keydown',navigateEditor);
document.addEventListener('pointerdown',()=>{arrowColumn=null},true);
document.addEventListener('focusin',event=>{
    if (!event.target.closest('#entries')) arrowColumn=null;
});
// Saved journals and backup files are data. Only render the two bundled images
// and individual files in this library's media directory.
function attachmentSource(path) {
    if (path === 'photos/coast.jpg' || path === 'photos/shore.jpg') return path;
    if (typeof path !== 'string' || !path.startsWith('../media/')) return null;
    const name = path.slice('../media/'.length);
    if (!name || name.startsWith('.') || /[\/\\\x00-\x1f\x7f]/.test(name)) return null;
    return '../media/' + encodeURIComponent(name);
}

function renderEntry(e){
    const a=node('article');a.id='entry-'+e.id;a.dataset.id=e.id;
    a.classList.toggle('current-entry',e.id===active);
    if (e.id===newEntryPageId) a.classList.add('new-entry-page');
    const d=node('time');renderWritingDate(d,e);
    a.append(d,entryAttachmentButton(e),entrySoundtrack(e),field(e));a.addEventListener('pointerdown',()=>select(e.id),true);
    for(let i=0;i<e.blocks.length;){
        const b=e.blocks[i++], cell=tableCellInfo(b);
        if (cell) {
            const group=[b];
            while (i<e.blocks.length && tableCellInfo(e.blocks[i])?.id===cell.id) group.push(e.blocks[i++]);
            a.append(makeJournalTable(e,group));
        } else {
            const host=renderEntryBlock(e,b);
            if (host) a.append(host);
        }
    }
    return a;
}
function renderEntryBlock(entry,block) {
    if (block.type==='text') return field(entry,block);
    if (block.type==='timeBreak') return renderTimeBreak(entry,block);
    if (block.type==='reference') return renderReference(entry,block);
    if (block.type==='chart') return renderImportedChart(block);
    if (block.type==='song') return renderSong(entry,block);
    if (block.type==='media' && Array.isArray(block.items)) return renderMediaGallery(entry,block);
}
function renderMediaFigure(e,b,m) {
    const type = m?.type, src = attachmentSource(m?.src);
    const tag = type === 'image' ? 'img' : type === 'audio' || type === 'video' ? type : null;
    const f=node('figure',type==='image'?'':'wide');
    const x=node('button','remove');x.textContent='×';x.setAttribute('aria-label','Remove '+(m?.name || 'attachment'));
    x.onclick=()=>removeInlineMedia(e,b,m);
    if (type === 'audio' && m.soundtrack === true && src && !m.href) {
        f.classList.add('inline-soundtrack');
        f.append(localSoundtrack(e,m,false),x);
        return f;
    }
    const media = node(tag && src ? tag : 'span');
    if (tag && src) {
        media.src=src;
        if (type==='image') media.alt=m.name || 'Image';
        else { media.controls=true; media.preload='metadata'; }
    } else media.textContent = 'Attachment unavailable';
    if(type==='audio' && src){
        f.classList.add('audio-attachment');
        const caption=node('figcaption');caption.dataset.searchable='';caption.textContent=m.name||'Audio recording';f.append(caption);
        media.setAttribute('aria-label',caption.textContent);
    }
    const href = !/[\\\x00-\x1f\x7f]/.test(m?.href || '') && webLink(m?.href);
    if (href) {
        const open = node('button','media-link');
        open.type = 'button';
        const label = node('span');
        label.textContent = 'Open ' + new URL(href).hostname;
        open.onclick = () => post({op:'openLink',url:href});
        if (tag === 'img') open.append(media);
        else f.append(media);
        open.append(label);
        f.append(open,x);
    } else if (tag==='img' && src) {
        const open=node('button','media-preview-open');
        open.type='button';
        open.setAttribute('aria-label','View '+(m.name || 'photo'));
        open.onclick=()=>openPhotoGallery(e,b.items.filter(item=>item.type==='image'),m,open,false);
        open.append(media); f.append(open,x);
    } else f.append(media,x);
    return f;
}
function renderMediaGallery(entry,block) {
    const gallery = node('div','gallery');
    gallery.dataset.block = block.id;
    gallery.tabIndex = -1;
    gallery.onclick = event => { if (event.target.tagName === 'IMG' && !event.target.closest('button')) gallery.focus({preventScroll:true}); };
    gallery.append(...block.items.map(item => renderMediaFigure(entry,block,item)));
    if (isRecoveredItem(entry,block)) {
        const move = node('button','move-recovered');
        move.textContent = 'Move to entry…';
        move.onclick = () => chooseRecoveryDestination(entry.id,block.id);
        gallery.append(move);
    }
    return gallery;
}
function removeInlineMedia(entry,block,item) {
    const index = block.items.indexOf(item), blockIndex = entry.blocks.indexOf(block);
    if (index < 0 || blockIndex < 0) return;
    const following = entry.blocks[blockIndex + 1];
    const elementFor = (article,b) => b && article.querySelector('[data-field="'+CSS.escape(b.id)+'"],[data-block="'+CSS.escape(b.id)+'"]');
    function change(restore) {
        const article = section(entry.id);
        if (!article || !entries.includes(entry)) return;
        let gallery = elementFor(article,block);
        const at = block.items.indexOf(item);
        if (restore) {
            if (at !== -1) return;
            const where = Math.min(index,block.items.length);
            block.items.splice(where,0,item);
            if (!entry.blocks.includes(block)) {
                const next = entry.blocks.indexOf(following);
                const slot = next >= 0 ? next : Math.min(blockIndex,entry.blocks.length);
                const nextNode = elementFor(article,entry.blocks[slot]);
                entry.blocks.splice(slot,0,block);
                gallery = renderMediaGallery(entry,block);
                const cell = block.table && article.querySelector('[data-table-id="'+CSS.escape(block.table.id)+'"] table')?.rows[block.table.row]
                    ?.querySelector('[data-column="'+block.table.column+'"]');
                if (cell) cell.insertBefore(gallery,nextNode?.parentElement===cell ? nextNode : null);
                else article.insertBefore(gallery,nextNode?.closest('.journal-table') || nextNode || null);
            } else if (gallery) gallery.insertBefore(renderMediaFigure(entry,block,item),gallery.children[where] || null);
            gallery?.focus({preventScroll:true});
        } else {
            const blockAt = entry.blocks.indexOf(block);
            if (at < 0 || blockAt < 0) return;
            block.items.splice(at,1);
            const figure = gallery?.children[at];
            if (figure) {
                unloadLocalMedia(figure);
                figure.remove();
            }
            if (!block.items.length) {
                entry.blocks.splice(blockAt,1);
                gallery?.remove();
                gallery = null;
            }
            (gallery || elementFor(article,following) || article.querySelector('h1'))?.focus({preventScroll:true});
        }
        if (!el('searchBar').hidden) scan();
        save();
    }
    performUndoableEdit(() => change(true),() => change(false));
}
function refresh(e){
    const aligned=newEntryViewport && e.id===active && el('stream').scrollTop===selectedEntryScrollTop;
    section(e.id).replaceWith(renderEntry(e));
    if (aligned) alignNewEntryPage();
    if(e.id===active)scheduleEntryPlayer();
    if(e.bookmarks?.length)marksChanged(e);
    if(!el('searchBar').hidden)scan();
}
function insertionRange(field, point){
    if(!field)return null;
    const selection=getSelection();
    const r=point ? document.caretRangeFromPoint(...point) : selection.rangeCount ? selection.getRangeAt(0) : null;
    if(!r||!field.contains(r.startContainer)||!field.contains(r.endContainer))return null;
    return r;
}
function insertBlock(e,block,anchor,point=null){
    const index=e.blocks.findIndex(b=>b.id===anchor);
    const field=Array.from(section(e.id).querySelectorAll('.prose')).find(n=>n.dataset.field===anchor);
    const caret=insertionRange(field,point);
    if(caret&&index>=0){
        const before=caret.cloneRange(), after=caret.cloneRange();
        before.selectNodeContents(field);before.setEnd(caret.startContainer,caret.startOffset);
        after.selectNodeContents(field);after.setStart(caret.endContainer,caret.endOffset);
        const slice = r => storeRuns(paragraph(''),readRuns(r.cloneContents()));
        const left=slice(before), right=slice(after);
        if (e.blocks[index].table) {
            left.table = right.table = block.table = e.blocks[index].table;
        }
        copyWritingTimes(e.blocks[index],left,0);
        copyWritingTimes(e.blocks[index],right,e.blocks[index].text.length-right.text.length);
        const depth = bulletDepth(e.blocks[index]);
        if (depth) left.bulletDepth = right.bulletDepth = depth;
        if (e.blocks[index].quote) {
            if (left.text) left.quote = true;
            if (right.text) right.quote = true;
        }
        const parts=[];
        if(left.text.length)parts.push(left);
        parts.push(block);
        if(right.text.length||index===e.blocks.length-1||block.table)parts.push(right);
        remapBookmarkBlocks(e,[e.blocks[index]],parts);
        e.blocks.splice(index,1,...parts);
    }else{
        const offset=anchor==='title'?0:index<0?e.blocks.length:index+1;
        if (index>=0 && e.blocks[index].table) block.table=e.blocks[index].table;
        e.blocks.splice(offset,0,block);
    }
    if(e.blocks.at(-1).type!=='text')e.blocks.push(paragraph(''));
    recordWritingStart(e);
    refresh(e);
    const tail = e.blocks.slice(e.blocks.indexOf(block)+1).find(b=>b.type==='text');
    if(tail){
        const body=section(e.id).querySelector('[data-field="'+CSS.escape(tail.id)+'"]');
        body.focus({preventScroll:true});
        getSelection().collapse(body,0);
        body.scrollIntoView({block:'nearest',inline:'nearest'});
    }
    save();
}
function insertMedia(items,point){
    let e=current(), anchor=target;
    if(point){
        const n=document.elementFromPoint(...point), a=n?.closest('article');
        if(a){select(a.dataset.id);e=current();anchor=n.closest('[data-field]')?.dataset.field||n.closest('[data-block]')?.dataset.block;}
    }
    insertBlock(e,{id:uid(),type:'media',items},anchor,point);
}
let searchScope = 'journal', searchEntry = null, searchReturnFocus = null;
let hitGroups = [], hitArticles = [], resultPage = -1, matchLength = 0;
let searchFields = new WeakMap(), previousFindRange = null, highlightFrame = 0;
const searchSelector = '[data-field],[data-searchable]';
const searchStream = el('stream');
const findChanges = new MutationObserver(records => {
    if (invalidateFindFields(records) && !el('searchBar').hidden && el('query').value) scan();
});
function invalidateFindFields(records) {
    let changed = false;
    for (const record of records) {
        const target = record.target.nodeType === Node.TEXT_NODE ? record.target.parentElement : record.target;
        const field = target?.closest(searchSelector);
        if (field) { searchFields.delete(field); changed = true; }
        else if (record.type === 'childList') {
            for (const item of [...record.addedNodes,...record.removedNodes]) {
                if (item.nodeType === Node.ELEMENT_NODE && (item.matches(searchSelector) || item.querySelector(searchSelector))) {
                    changed = true; break;
                }
            }
        }
    }
    return changed;
}
const resultsPerPage = 40;

function openFind(scope = 'journal') {
    if (scope === 'journal' && journalIsFocused()) toggleJournalFocus();
    const field = document.activeElement.closest('article');
    if (el('searchBar').hidden) searchReturnFocus = document.activeElement;
    searchScope = scope;
    searchEntry = field?.dataset.id || active;
    el('searchScope').value = scope;
    const label = scope === 'entry' ? 'Find in entry' : 'Search journal';
    el('query').placeholder = label;
    el('query').setAttribute('aria-label', label);
    el('searchBar').hidden = false;
    el('query').focus();
    el('query').select();
    findChanges.observe(el('entries'),{childList:true,characterData:true,subtree:true});
    scan(true);
}

// Map rendered text back to DOM offsets so a word split over adjacent text
// nodes (a common effect of editing) still produces a single highlight.
function findFieldText(field) {
    let content = searchFields.get(field);
    if (content) return content;
    let text = '';
    const spans = [];
    function breakLine() { if (text && !text.endsWith('\n')) text += '\n'; }
    function read(n) {
        if (n.nodeType === Node.TEXT_NODE && n.length) {
            spans.push({n, start:text.length, end:text.length+n.length});
            text += n.data;
        } else if (n.nodeType === Node.ELEMENT_NODE) {
            const block = n !== field && ['DIV','P','LI'].includes(n.tagName);
            if (block || n.tagName === 'BR') breakLine();
            for (const child of n.childNodes) read(child);
            if (block) breakLine();
        }
    }
    read(field);
    content = {text,spans};
    searchFields.set(field,content);
    return content;
}

function firstFindIndex(start,end,accept) {
    while (start < end) {
        const mid = (start+end) >>> 1;
        if (accept(mid)) end = mid;
        else start = mid+1;
    }
    return start;
}
function findGroup(i) {
    return hitGroups[firstFindIndex(0,hitGroups.length,g=>hitGroups[g].end>i)];
}
function findRange(i, group=findGroup(i), fixed=false) {
    const start = hits[i], end = start + matchLength, spans = group.spans;
    const left = firstFindIndex(0,spans.length,s=>spans[s].end>start);
    const right = firstFindIndex(left,spans.length,s=>spans[s].end>=end);
    const bounds = {startContainer:spans[left].n,startOffset:start-spans[left].start,
        endContainer:spans[right].n,endOffset:end-spans[right].start};
    if (fixed) return new StaticRange(bounds);
    const range = new Range();
    range.setStart(bounds.startContainer,bounds.startOffset);
    range.setEnd(bounds.endContainer,bounds.endOffset);
    return range;
}
function indexOfFindRange(range) {
    if (!range?.startContainer.isConnected) return -1;
    const field = range.startContainer.parentElement?.closest(searchSelector);
    const group = hitGroups.find(g=>g.field===field);
    if (!group) return -1;
    const span = group.spans.find(s=>s.n===range.startContainer);
    if (!span) return -1;
    const offset = span.start+range.startOffset;
    const i = firstFindIndex(group.first,group.end,i=>hits[i]>=offset);
    return i<group.end && hits[i]===offset ? i : -1;
}

function scan(scroll = false) {
    invalidateFindFields(findChanges.takeRecords());
    hits = []; hitGroups = []; hitArticles = []; at = 0; resultPage = -1;
    const query = el('query').value;
    matchLength = query.length;
    if (query) {
        const pattern = new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g,'\\$&'),'giu');
        const articles = searchScope === 'journal' ? el('entries').children : [section(searchEntry)].filter(Boolean);
        for (const article of articles) {
            const firstGroup = hitGroups.length;
            for (const field of article.querySelectorAll(searchSelector)) {
                const content = findFieldText(field), first = hits.length;
                let match;
                while ((match = pattern.exec(content.text)) !== null) hits.push(match.index);
                if (hits.length > first) hitGroups.push({...content,field,article,first,end:hits.length});
            }
            if (hitGroups.length > firstGroup) hitArticles.push({article,first:firstGroup,end:hitGroups.length});
        }
    }
    paint(scroll);
}

// The match index covers the entire journal. WebKit only needs highlight
// ranges for text that can be painted, including when a single field spans pages.
function paintFindHighlights() {
    if (el('searchBar').hidden) return;
    const highlight = new Highlight();
    const addGroup = (group,top,bottom) => {
        let first = group.first, end = group.end;
        if (hits.length > 256) {
            const rect = group.field.getBoundingClientRect();
            if (rect.bottom < top || rect.top > bottom || !rect.height) return;
            if (rect.top < top) first = firstFindIndex(first,end,i=>findRange(i,group).getBoundingClientRect().bottom>=top);
            if (rect.bottom > bottom) end = firstFindIndex(first,end,i=>findRange(i,group).getBoundingClientRect().top>bottom);
        }
        for (let i=first;i<end;i++) highlight.add(findRange(i,group,true));
    };
    if (hits.length <= 256) {
        for (const group of hitGroups) addGroup(group);
    } else {
        const viewport = searchStream.getBoundingClientRect(), top = viewport.top-100, bottom = viewport.bottom+100;
        let a = firstFindIndex(0,hitArticles.length,i=>hitArticles[i].article.getBoundingClientRect().bottom>=top);
        for (; a<hitArticles.length; a++) {
            const item = hitArticles[a];
            if (item.article.getBoundingClientRect().top > bottom) break;
            for (let g=item.first;g<item.end;g++) addGroup(hitGroups[g],top,bottom);
        }
    }
    CSS.highlights.set('hits',highlight);
}
function scheduleFindHighlights() {
    if (hits.length <= 256 || highlightFrame || el('searchBar').hidden) return;
    highlightFrame = requestAnimationFrame(()=>{ highlightFrame=0; paintFindHighlights(); });
}
searchStream.addEventListener('scroll',scheduleFindHighlights,{passive:true});
new ResizeObserver(scheduleFindHighlights).observe(searchStream);
el('entries').addEventListener('load',scheduleFindHighlights,true);

function renderResults() {
    const list = el('searchResults');
    list.hidden = el('searchBar').hidden || searchScope !== 'journal' || hits.length === 0;
    if (list.hidden) { list.replaceChildren(); return; }
    const page = Math.floor(at/resultsPerPage);
    if (page !== resultPage) {
        resultPage = page;
        const rows = [];
        let prevArticle;
        for (let i = page*resultsPerPage; i < Math.min((page+1)*resultsPerPage, hits.length); i++) {
            const {article,text} = findGroup(i), start = hits[i], end = start+matchLength;
            if (article !== prevArticle) {
                const group = node('div','result-group');
                group.textContent = (article.querySelector('h1').textContent || 'Untitled') + ' · ' + article.querySelector('time').dateTime;
                rows.push(group);
                prevArticle = article;
            }
            const row = node('button','result-line');
            row.dataset.hit = i;
            const mark = node('mark');
            mark.textContent = text.slice(start,end);
            const leftLimit = Math.max(0,start-32), after = text.slice(end,end+56);
            const left = leftLimit + text.slice(leftLimit,start).lastIndexOf('\n') + 1;
            const nextBreak = after.indexOf('\n'), right = end + (nextBreak<0 ? after.length : nextBreak);
            row.append((left>0?'…':'') + text.slice(left,start),mark,text.slice(end,right) + (right<text.length?'…':''));
            row.onclick = () => {at=i; paint(true); el('query').focus({preventScroll:true})};
            rows.push(row);
        }
        if (hits.length > resultsPerPage) {
            for (const [offset,label] of [[-1,'Previous results'],[1,'More results']]) {
                const firstIndex=(page+offset)*resultsPerPage;
                if (firstIndex<0 || firstIndex>=hits.length) continue;
                const more=node('button','result-page');
                more.textContent=label;
                more.onclick=()=>{at=firstIndex;paint(true);el('query').focus({preventScroll:true})};
                rows.push(more);
            }
        }
        list.replaceChildren(...rows);
    }
    list.querySelector('[aria-current]')?.removeAttribute('aria-current');
    const selected=list.querySelector('[data-hit="'+at+'"]');
    selected?.setAttribute('aria-current','true');
    if (selected) {
        const bounds=list.getBoundingClientRect(), item=selected.getBoundingClientRect();
        if(item.top < bounds.top) list.scrollTop += item.top - bounds.top;
        else if(item.bottom > bounds.bottom) list.scrollTop += item.bottom - bounds.bottom;
    }
}

function paint(scroll) {
    renderResults();
    CSS.highlights.delete('current');
    el('count').textContent=hits.length?(at+1)+' of '+hits.length:el('query').value?'0 matches':'';
    el('prev').disabled=el('next').disabled=!hits.length;
    if(!hits.length){ CSS.highlights.delete('hits'); return; }
    const group=findGroup(at), r=findRange(at,group), one = new Highlight(r);
    one.priority = 1;
    CSS.highlights.set('current',one);
    if(scroll){
        const s=el('stream'), rect=r.getBoundingClientRect(); s.scrollTop+=rect.top-s.getBoundingClientRect().top-s.clientHeight*.35;
        select(group.article.dataset.id);
    }
    paintFindHighlights();
}
function step(by){if(hits.length){at=(at+hits.length+by)%hits.length;paint(true)}}
function resetFind() {
    el('searchBar').hidden=true;el('searchResults').hidden=true;
    el('searchResults').replaceChildren();
    findChanges.disconnect();
    cancelAnimationFrame(highlightFrame); highlightFrame=0;
    CSS.highlights.delete('hits');CSS.highlights.delete('current');
    hits=[]; hitGroups=[]; hitArticles=[]; at=0;
    searchFields=new WeakMap(); previousFindRange=null; searchReturnFocus=null; searchEntry=null;
}
function closeFind({preserveFocus = false} = {}){
    const r=hits.length ? findRange(at) : null, returnFocus=searchReturnFocus;
    resetFind(); previousFindRange=r;
    if (preserveFocus) return;
    if(r?.startContainer.isConnected){
        const match=r.startContainer.parentElement;
        const control=match.closest('[data-field],.song-open:enabled,.gallery') || match.closest('.song-card')?.querySelector('.song-edit') || returnFocus;
        control?.focus({preventScroll:true});
        const sel=getSelection();sel.removeAllRanges();sel.addRange(r);
    } else if (returnFocus?.isConnected) returnFocus.focus({preventScroll:true});
}
el('searchScope').onchange=()=>openFind(el('searchScope').value);
el('find').onclick=()=>openFind();el('closeFind').onclick=closeFind;
el('query').oninput=()=>scan(true);
el('next').onclick=()=>step(1);el('prev').onclick=()=>step(-1);
el('query').onkeydown=e=>{
    if(e.key==='Enter' && !e.isComposing){e.preventDefault();step(e.shiftKey?-1:1)}
};
document.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing || el('searchBar').hidden) return;
    if (document.querySelector('dialog[open]')) return;
    event.preventDefault();
    const inFind = el('searchBar').contains(event.target) || el('searchResults').contains(event.target);
    closeFind({preserveFocus: !inFind});
});
el('entries').addEventListener('focusin', e => {
    const article=e.target.closest('article');
    if (article && !el('searchBar').hidden && searchScope==='entry' && searchEntry!==article.dataset.id) {
        searchEntry=article.dataset.id; scan();
    }
});
el('newEntry').onclick=()=>{
    if (!emptyJournalDraft) {
        const entry=blankEntry();
        storeTimelineEntry(entry);
        const ordered=sortTimelineEntries(), next=ordered[ordered.indexOf(entry)+1];
        el('entries').insertBefore(renderEntry(entry),next ? section(next.id) : null);
        positionIndexEntry(entry,next);
        select(entry.id);
        save();
    }
    const article=section(active);
    section(newEntryPageId)?.classList.remove('new-entry-page');
    newEntryPageId=active;
    article.classList.add('new-entry-page');
    article.querySelector(journalIsFocused()?'.prose':'h1').focus({preventScroll:true});
    alignNewEntryPage();
    revealIndexRow();
};
el('stream').addEventListener('scroll',event=>{
    const stream = event.currentTarget;
    if (journalZoomAnchor || journalIsFocused() || stream.scrollTop === selectedEntryScrollTop || realignResizedPage()) return;
    openingArticle=null;
    newEntryViewport=null;
    selectedEntryScrollTop = null;
    const articles = el('entries').children;
    // A short final entry may never reach the reading line.
    if (stream.scrollTop > 0 && stream.scrollHeight-stream.clientHeight-stream.scrollTop <= 1 && articles.length) {
        select(articles[articles.length-1].dataset.id);
        return;
    }
    const line=stream.getBoundingClientRect().top+60;
    let lo = 0, hi = articles.length;
    while (lo < hi) {
        const mid = Math.floor((lo+hi)/2);
        if (articles[mid].getBoundingClientRect().bottom > line) hi = mid;
        else lo = mid+1;
    }
    if (lo < articles.length) select(articles[lo].dataset.id);
});
function start(data){
    if (el('delete-entry-dialog').open) el('delete-entry-dialog').close();
    journalZoomAnchor = null;
    resetFind(); el('query').value='';
    window.resetChatSession?.();
    closeSongPlayer();
    stopServicePlayback();
    resetSongDialog();
    resetSongMetadataRequests();
    closePhotoGallery(false);
    resetEntryAttachments();
    selectedEntryScrollTop = null;
    newEntryPageId = null;
    newEntryViewport = null;
    clearTimeout(saveTimer); saveTimer = null; saveRevision = 0;
    serializedEntries=new WeakMap();
    resetStructuralHistory();
    entries=data===null?samples():data;
    emptyJournalDraft=entries.length===0;
    if(emptyJournalDraft)entries=[blankEntry()];
    const repairedDates=repairImportedDates(entries);
    const ordered=sortTimelineEntries();
    active=(timelineOrder==='newest' ? ordered[0] : newestTimelineEntry()).id;
    resetReferences();
    el('entries').replaceChildren(...ordered.map(renderEntry));
    refreshReferences();
    renderIndex(ordered);
    resetBookmarkPaint();
    scheduleEntryPlayer();
    const article=section(active);
    openingArticle=article;
    const field=article.querySelector('.prose') || article.querySelector('h1');
    field.focus({preventScroll:true});
    const range=document.createRange();
    range.selectNodeContents(field);
    range.collapse(false);
    getSelection().removeAllRanges();
    getSelection().addRange(range);
    scrollToEntry(active);
    revealIndexRow();
    if(data===null || repairedDates)save();
    scheduleCounts();
}
function smokeTest(){
    openFind('entry');el('query').value='coast';scan();
    if(hits.length!==1)throw Error('Entry search did not stay in the first entry');
    openFind('journal');
    if(hits.length!==3)throw Error('Incorrect journal-wide find count: '+hits.length);
    step(-1);if(el('count').textContent!=='3 of 3')throw Error('Backward wrap failed');
    step(1);if(el('count').textContent!=='1 of 3')throw Error('Forward wrap failed');
    closeFind();el('newEntry').click();const e=current();const p=section(e.id).querySelector('.prose');p.focus();
    const clip=new DataTransfer();clip.setData('text/html','<b style="font-size:32px">hello</b>');clip.setData('text/plain','hello');
    p.dispatchEvent(new ClipboardEvent('paste',{clipboardData:clip,bubbles:true,cancelable:true}));
    if(e.blocks[0].text!=='hello'||p.querySelector('b'))throw Error('Plain paste failed');
    const range=document.createRange();range.setStart(p.firstChild,2);range.collapse(true);getSelection().removeAllRanges();getSelection().addRange(range);
    insertMedia([{type:'image',src:'photos/coast.jpg',name:'Coast'}],null);
    if(!section(e.id).querySelector('img'))throw Error('Media insertion failed');
    if(e.blocks[0].text!=='he'||e.blocks[2].text!=='llo')throw Error('Inline insertion failed');
    if(!toggleQuote() || !e.blocks[2].quote || !section(e.id).querySelector('.prose.quote'))throw Error('Quote format failed');
    if(!toggleQuote() || e.blocks[2].quote || e.blocks[2].text!=='llo')throw Error('Quote toggle lost text');
    return 'PASS';
}
