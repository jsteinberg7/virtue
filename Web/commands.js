'use strict';

const commandDialog = el('commandDialog');
const commandQuery = el('commandQuery');
const commandResults = el('commandResults');
function preferenceCommands(prefix,key,label,keywords) {
    return ['on','off'].map(state => ({
        id:prefix+'-'+state, label:'Turn '+state+' '+label, keywords,
        run:() => setVirtueSetting(key,state === 'on')
    }));
}

const journalCommands = [
    {id:'settings', label:'Open settings…', keywords:'preferences options configuration', run:() => openSettings()},
    {id:'sidebar', get label() { return sidebarCollapsed ? 'Show sidebar' : 'Hide sidebar'; }, keywords:'journal entries sidebar collapse expand toggle navigation', available:() => !journalIsFocused(), run:() => toggleSidebar()},
    {id:'keyboard-shortcuts', label:'Keyboard shortcuts…', keywords:'settings hotkeys keybindings customize remap', run:() => openKeyboardShortcuts()},
    {id:'zoom-in', label:'Zoom in', keywords:'increase font size text larger magnification', run:() => requestZoom('in')},
    {id:'zoom-out', label:'Zoom out', keywords:'decrease font size text smaller magnification', run:() => requestZoom('out')},
    {id:'zoom-reset', label:'Reset zoom', keywords:'actual size font text default 100%', run:() => requestZoom('reset')},
    ...['system','light','dark'].map(choice => ({
        id:'appearance-' + choice, label:'Use ' + choice + ' appearance',
        keywords:'theme color colour mode ' + (choice === 'system' ? 'automatic match macOS' : ''), run:() => setVirtueSetting('appearance',choice)
    })),
    ...['oldest','newest'].map(order => ({
        id:'timeline-' + order, label:'Show ' + order + ' entries first',
        keywords:'timeline order sort chronological date sidebar', run:() => setVirtueSetting('timelineOrder',order)
    })),
    {id:'storage-protect', label:'Password protect library…', keywords:'security encrypt lock vault password', available:() => storageProtection !== 'Encrypted', run:() => runStorageAction('protect')},
    {id:'storage-lock', label:'Lock library', keywords:'security encrypted password vault privacy', available:() => storageProtection === 'Encrypted', run:() => runStorageAction('lock')},
    {id:'storage-change-password', label:'Change library password…', keywords:'security encryption vault privacy update', available:() => storageProtection === 'Encrypted', run:() => runStorageAction('changePassword')},
    {id:'touch-id', label:'Touch ID settings…', keywords:'unlock fingerprint biometric biometrics touchid password security privacy', run:() => showSetting('Touch ID')},
    {id:'iphone-settings', label:'iPhone capture settings…', keywords:'pair manage disconnect encrypted phone', run:() => showSetting('iPhone')},
    {id:'touch-id-enable', label:'Turn on Touch ID…', keywords:'enable set up unlock fingerprint biometrics touchid', run:() => post({op:'touchID',action:'setup'})},
    ...[
        ['touch-id-disable','Turn off Touch ID…','disable unlock fingerprint biometrics touchid'],
        ['automatic-backups-on','Turn on automatic iCloud backups…','enable set up encrypted writing session backup'],
        ['automatic-backups-off','Turn off automatic iCloud backups…','disable writing session backup'],
        ['local-agent-on','Turn on local agent access…','enable allow local agents CLI command line automation'],
        ['local-agent-off','Turn off local agent access','disable local agents CLI command line automation']
    ].map(([id,label,keywords]) => ({id,label,keywords,run:() => post({op:'sensitiveSetting',id,journalId})})),
    {id:'storage-backup', label:'Back up library…', keywords:'backup export encrypted copy disk image', run:() => runStorageAction('backup')},
    ...[
        ['retry','Retry iCloud backup','retry'],
        ['repair','Repair iCloud backup setup…','setup'],
        ['reveal','Show iCloud backup in Finder','reveal']
    ].map(([action,label,button]) => {
        const control=()=>el('automatic-backup-'+button);
        return {id:'automatic-backups-'+action,label,keywords:'automatic iCloud backup',
            available:()=>nativeSettings.automaticBackups && !control().hidden && !control().disabled,
            run:()=>control().click()};
    }),
    {id:'automatic-backups', label:'Automatic iCloud backups…', keywords:'settings cloud drive backup back up encrypted writing session restore recovery', run:() => showSetting('iCloud')},
    {id:'storage-restore', label:'Restore library backup…', keywords:'recover import disk image backup', run:() => runStorageAction('restore')},
    {id:'bookmark', label:'Highlight selection', keywords:'bookmark highlight save passage finding', run:() => togglePassageBookmark()},
    {id:'revisit', label:'Revisit selection…', keywords:'save passage question follow up later open resolved', run:() => revisitSelection()},
    {id:'ideas', label:'Capture an idea…', keywords:'ideas thoughts write later saved inbox quote phone iPhone', run:() => openIdeas()},
    {id:'bookmarks', label:'Show Saved…', keywords:'bookmarks saved passages highlights findings revisits', run:() => openBookmarks()},
    {id:'select-line', label:'Select line', keywords:'select current line extend paragraph bullet',
        available:() => writingFields.has(commandDialog.open ? editorFocus : document.activeElement), run:() => selectJournalLine()},
    {id:'bold', label:'Bold', keywords:'format text emphasis strong', run:() => formatCommand('bold')},
    {id:'italic', label:'Italic', keywords:'format text emphasis', run:() => formatCommand('italic')},
    {id:'link', label:'Add or edit link…', keywords:'format text URL hyperlink', run:() => formatCommand('link')},
    {id:'quote', label:'Block quote', keywords:'blockquote quotation format paragraph', run:() => formatCommand('quote')},
    {id:'bullet', label:'Bulleted list', keywords:'list item nested indent unordered bullet', run:() => toggleBulletList()},
    {id:'time-break', label:'Insert time break', keywords:'later today return continue timestamp divider pause writing session', run:()=>insertTimeBreak()},
    {id:'reference', label:'Insert entry reference…', keywords:'link journal previous entry mention backlink', run:()=>openEntryReference()},
    {id:'copy-reference', label:'Copy entry or passage link', keywords:'excerpt reference quote selection', run:()=>copyReference()},
    {id:'drawing', label:'Draw…', keywords:'insert drawing freehand sketch pen annotation', run:openDrawing},
    {id:'table', label:'Insert table', keywords:'add rows columns grid cells', run:() => insertJournalTable()},
    ...['row','column'].map(axis => ({
        id:'table-add-'+axis, label:'Add table '+axis, keywords:'insert append grid cells',
        available:() => !!current()?.blocks.find(b=>b.id===target)?.table,
        run:() => extendJournalTable(current(),current().blocks.find(b=>b.id===target).table.id,axis)
    })),
    {id:'table-delete', label:'Delete table', keywords:'remove grid rows columns',
        available:() => !!current()?.blocks.find(b=>b.id===target)?.table,
        run:() => deleteJournalTable(current(),current().blocks.find(b=>b.id===target).table.id)},
    {id:'paragraphIndent', get label() { return document.documentElement.classList.contains('flush-paragraphs') ? 'Indent first line of paragraphs' : 'Turn off first-line paragraph indent'; }, keywords:'indentation paragraph first line writing appearance', run:() => setVirtueSetting('paragraphIndent',!virtueSettingsSnapshot().paragraphIndent)},
    {id:'new', label:'New entry', keywords:'add create write', run:() => el('newEntry').click()},
    {id:'delete-entry', label:'Delete entry…', keywords:'remove trash delete entry', available:() => !emptyJournalDraft && !!current(), run:() => confirmEntryDeletion(current())},
    {id:'newFocus', label:'New Zen entry', keywords:'focus blank page distraction free writing', run:() => newFocusedEntry()},
    {id:'focus', get label() { return journalIsFocused() ? 'Exit Zen mode' : 'Enter Zen mode'; }, keywords:'focus fullscreen distraction free writing', run:() => toggleJournalFocus()},
    {id:'jump', label:'Go to entry…', keywords:'quick open date title', run:() => showPalette(true)},
    {id:'journals', label:'Switch journal…', keywords:'open personal business notebook', run:() => showJournalPicker()},
    {id:'newJournal', label:'New journal…', keywords:'create notebook', run:() => showNewJournalForm()},
    {id:'manage-journals', label:'Manage journals…', keywords:'rename edit name archive restore delete remove hide unarchive notebook', run:() => showJournalManagement()},
    {id:'import-new', label:'Import new entries into current journal…', keywords:'update pages word docx sync newer additions', run:() => post({op:'importNew',journalId})},
    {id:'import', label:'Import as new journal…', keywords:'open pages word docx transfer', run:() => post({op:'import',journalId})},
    {id:'verify-import', label:'Verify import…', keywords:'compare journal original pages word docx verify missing', run:() => {
        flushJournalSave();
        post({op:'verifyImport',journalId});
    }},
    {id:'review-headings', label:'Review possible headings', keywords:'import missed missing dates titles formatting split paragraphs pages word', run:() => showPalette(false,possibleJournalHeadings())},
    {id:'import-reviews', label:'Import reviews…', keywords:'history document skipped missing changed limitations word pages recovered media recovery video audio charts drawings',
        run:() => post({op:'importReviews', journalId, records:importReviewRecords()})},
    {id:'media', label:'Insert inline media…', keywords:'add insert photo video audio file paragraph', run:() => el('attach').click()},
    {id:'entry-attachments', label:'Entry photos and files…', keywords:'entry attachments attach media link apple photos copy files photo video audio gallery', run:() => showEntryAttachments(current())},
    {id:'song', label:'Add song…', keywords:'attach to entry inline music link Amazon Spotify Apple soundtrack', run:() => showSongDialog()},
    ...preferenceCommands('song-players','songPlayers','song players','music soundtrack embedded player in entries'),
    ...preferenceCommands('photo-suggestions','photoSuggestions','photo suggestions','photos same day entry date attachments'),
    {id:'reflect', label:'Chat', keywords:'ai chat local model ask passage reflect', run:() => window.openReflect()},
    {id:'find', label:'Find…', keywords:'search text journal', run:() => openFind()},
    {id:'findEntry', label:'Find in this entry', keywords:'search text local', run:() => openFind('entry')},
    {id:'globalFind', label:'Search all entries in this journal', keywords:'find global journal all occurrences', run:() => openFind('journal')},
    {id:'minimap', get label() { return el('minimap').hidden ? 'Show minimap' : 'Hide minimap'; }, keywords:'map overview scroll bookmarks', run:() => setVirtueSetting('minimap',el('minimap').hidden)},
    {id:'writingTimes', label:'Show writing times', keywords:'when timestamp selected text date cursor entry started', run:() => showWritingTimes()},
    {id:'counts', label:'Word and page counts', keywords:'words pages statistics writing length estimate typing speed wpm', run:() => openCountSettings()},
    ...preferenceCommands('word-count','wordCount','word count','words statistics writing length footer'),
    ...preferenceCommands('page-count','pageCount','page count','estimated pages statistics writing length footer'),
    ...preferenceCommands('wpm','wpm','live typing speed (WPM)','words per minute writing speed footer'),
    ...['entry','journal'].map(scope => ({
        id:'count-scope-'+scope, label:'Count words and pages in ' + (scope === 'entry' ? 'this entry' : 'the whole journal'),
        keywords:'count scope word count page count statistics', run:() => setVirtueSetting('countScope',scope)
    })),
    {id:'next', label:'Next match', keywords:'find result forward', run:() => goToMatch(1)},
    {id:'prev', label:'Previous match', keywords:'find result backward', run:() => goToMatch(-1)}
];

let pickerItems = [];
let pickerIndex = 0;
let entryPicker = false;
let headingReview = null;
let recoveryMove = null;
let editorFocus, editorRange;
const pickerEntryLabels = new WeakMap();
const pickerDateFormat = new Intl.DateTimeFormat('en-US',{timeZone:'UTC',month:'short',day:'numeric',year:'numeric'});

function pickerLabel(entry) {
    const label = entry.title || 'Untitled';
    let cached = pickerEntryLabels.get(entry);
    if (!cached || cached.date !== entry.date || cached.label !== label) {
        const day = new Date(entry.date + 'T12:00:00Z');
        const keys = Number.isFinite(day.getTime()) ? pickerDateFormat.format(day) : 'Undated';
        cached = {label, keys, date:entry.date, search:(label+' '+keys+' '+entry.date).toLocaleLowerCase()};
        pickerEntryLabels.set(entry,cached);
    }
    return cached;
}

function goToMatch(direction) {
    if (!el('searchBar').hidden) { step(direction); return; }
    const previous = previousFindRange;
    openFind(journalIsFocused() ? 'entry' : searchScope);
    if (!hits.length) return;
    const oldIndex = indexOfFindRange(previous);
    if (oldIndex >= 0) { at = oldIndex; step(direction); }
    else { at = direction > 0 ? 0 : hits.length - 1; paint(true); }
}

function commandBlocked(id) {
    if (el('reference-picker')?.open) return true;
    if (el('delete-entry-dialog').open) return true;
    if (window.VirtueDrawing?.isOpen()) return true;
    if (el('chat-history')?.open) return true;
    if (el('shortcut-dialog').open) return id !== 'keyboard-shortcuts';
    if (el('bookmark-dialog').open) return true;
    if (el('entry-attachments-dialog').open || el('photo-gallery').open) return true;
    if (el('settings').open) return id !== 'settings' && id !== 'keyboard-shortcuts';
    if (el('linkDialog').open || songDialog.open) return true;
    return journalDialog.open && id !== 'journals' && id !== 'newJournal' && id !== 'manage-journals';
}

// Called by both the macOS menu and the web keyboard handler.
function command(id) {
    if (onboarding) return;
    if (id === 'paletteAll') id = 'palette';
    if (id.startsWith('zoom-') && document.querySelector('dialog[open]:not(#commandDialog)')) { requestZoom(id.slice(5)); return; }
    if (el('chat-history')?.open && id === 'find') { el('chat-history-search').focus(); el('chat-history-search').select(); return; }
    if (el('bookmark-dialog').open && !el('ideas-panel').hidden && id === 'find') {
        el('idea-search').focus(); el('idea-search').select(); return;
    }
    if (el('bookmark-dialog').open && !el('bookmark-browser').hidden && id === 'find') {
        el('bookmark-query').focus(); el('bookmark-query').select(); return;
    }
    if (el('shortcut-dialog').open && id === 'find') { el('shortcut-search').focus(); el('shortcut-search').select(); return; }
    if (el('settings').open && id === 'find') { openSettings(); return; }
    if (commandBlocked(id)) return;
    if (id === 'save') { flushJournalSave(true); return; }
    if (id === 'palette' || id === 'jump') {
        showPalette(id === 'jump');
        return;
    }
    const item = journalCommands.find(c => c.id === id);
    if (!item || item.available && !item.available()) return;
    if (commandDialog.open) dismissPalette();
    if (journalIsFocused() && id === 'counts') toggleJournalFocus();
    item.run();
}

function chooseRecoveryDestination(entryID,blockID) {
    const source = entries.find(entry => entry.id === entryID);
    const block = source?.blocks.find(item => item.id === blockID);
    if (!isRecoveredItem(source,block) || document.querySelector('dialog[open]')) return false;
    showPalette(true,null,{entryID,blockID,src:block.items[0].src});
    return true;
}

function showPalette(jumpOnly, headings=null, move=null) {
    recoveryMove = move;
    entryPicker = jumpOnly;
    headingReview = headings;
    if (!commandDialog.open) {
        editorFocus = document.activeElement;
        const selection = getSelection();
        editorRange = editorFocus?.isContentEditable && selection.rangeCount
            ? selection.getRangeAt(0).cloneRange() : null;
        commandDialog.showModal();
    }
    el('palette-action').textContent = move ? 'Move' : 'Open';
    commandQuery.placeholder = move ? 'Find an entry by title or date…' : headings ? 'Filter possible headings by text or entry…' : jumpOnly ? 'Go to an entry by title or date…' : 'Find a command or entry…';
    commandQuery.setAttribute('aria-label', commandQuery.placeholder);
    commandDialog.setAttribute('aria-label', move ? 'Move to entry' : headings ? 'Review possible headings' : jumpOnly ? 'Go to entry' : 'Command palette');
    commandQuery.value = '';
    renderPicker();
    commandQuery.focus();
}

function dismissPalette() {
    commandDialog.close();
    if (headingReview || recoveryMove) {
        recoveryMove = null;
        headingReview = null;
        pickerItems = [];
        commandResults.replaceChildren();
    }
    if (editorFocus?.isConnected) editorFocus.focus({preventScroll:true});
    if (editorRange?.startContainer.isConnected) {
        const selection = getSelection();
        selection.removeAllRanges();
        selection.addRange(editorRange);
    }
    editorRange = null;
}

// Backup restore can rename files. Resolve the actual local attachments by block ID
// without sending journal prose, ordinary titles or web links to the review UI.
function importReviewEntry(entry, anchors) {
    const blocks = [];
    const local = path => typeof path === 'string' && path.startsWith('../media/') && attachmentSource(path);
    for (const block of entry.blocks) {
        const {id,type,preview,previewPage,items} = block;
        if (anchors && !anchors.has(id)) continue;
        if (type === 'media' && Array.isArray(items)) {
            const media = items.filter(item => local(item?.src) && ['image','video','audio'].includes(item.type))
                .map(({src,type,name}) => typeof name === 'string' ? {src,type,name} : {src,type});
            const linked = {id,type,items:media};
            if (isRecoveredItem(entry,block)) linked.movable = true;
            blocks.push(linked);
        } else if (type === 'chart') {
            const chart = {id,type};
            if (local(preview)) chart.preview = preview;
            if (Number.isInteger(previewPage)) chart.previewPage = previewPage;
            blocks.push(chart);
        } else if (anchors && type === 'text') blocks.push({id,type});
    }
    const result = {id:entry.id, date:validEntryDate(entry.date), blocks};
    if (!result.date) {
        if (recoveryGroups.has(entry.title)) result.title = entry.title;
        else if (entry.title) result.undatedTitle = entry.title;
    }
    return result;
}

function importReviewRecords() {
    const byID = new Map(entries.map(entry => [entry.id,entry]));
    const records = [];
    for (const [index,entry] of entries.entries()) {
        if (!entry.importFingerprint) continue;
        const review = entry.importReview ?? null, targets = [];
        if (Array.isArray(review?.annotations)) {
            const anchors = new Map();
            for (const item of review.annotations) {
                if (!item || typeof item.entryID !== 'string' || !byID.has(item.entryID)) continue;
                if (!anchors.has(item.entryID)) anchors.set(item.entryID,new Set());
                if (item.blockID) anchors.get(item.entryID).add(item.blockID);
            }
            for (const [id,blocks] of anchors) targets.push(importReviewEntry(byID.get(id),blocks));
        } else if (review) {
            // Legacy imports stored the original sequence and count, before timeline sorting.
            const count = review.stats?.entries;
            const end = Number.isInteger(count) && count > 0 ? Math.min(index+count,entries.length) : entries.length;
            for (let i=index;i<end;i++) {
                if (i !== index && entries[i].importFingerprint) break;
                targets.push(importReviewEntry(entries[i]));
            }
        }
        records.push({review,date:entry.importedAt ?? null,entries:targets});
    }
    return records.sort((a,b) => (b.date || 0) - (a.date || 0));
}

function jumpToImportItem(entryID,blockID = null) {
    if (typeof entryID !== 'string' || !entryID || document.querySelector('dialog[open]')) return false;
    const article = section(entryID);
    if (!article) return false;
    let block;
    if (blockID !== null) {
        if (typeof blockID !== 'string' || !blockID) return false;
        const id = CSS.escape(blockID);
        block = article.querySelector('[data-block="'+id+'"],.prose[data-field="'+id+'"]');
        if (!block) return false;
    }
    if (!el('searchBar').hidden) closeFind({preserveFocus:true});
    if (journalIsFocused() && active !== entryID) toggleJournalFocus();
    openingArticle = journalZoomAnchor = newEntryViewport = null;
    if (active === entryID) revealIndexRow();
    if (!block) jumpToEntry(entryID);
    else {
        select(entryID);
        if (block.matches('.imported-chart')) block.tabIndex = -1;
        block.focus({preventScroll:true});
        block.scrollIntoView({block:'center',inline:'nearest'});
        selectedEntryScrollTop = el('stream').scrollTop;
    }
    return true;
}

function jumpToEntry(id) {
    const article = section(id);
    if (!article) return;
    select(id);
    article.scrollIntoView({block:'start'});
    article.querySelector('h1').focus({preventScroll:true});
    selectedEntryScrollTop = el('stream').scrollTop;
}

function renderHeadingPage(items,offset=0) {
    const end = Math.min(offset+resultsPerPage,items.length);
    const rows = items.slice(offset,end).map(item => ({...item, keys:pickerLabel(item.entry).keys}));
    if (end<items.length) rows.push({label:'More headings',page:()=>renderHeadingPage(items,end)});
    if (offset) rows.push({label:'Previous headings',page:()=>renderHeadingPage(items,offset-resultsPerPage)});
    const title = 'Possible headings · '+(offset+1)+'–'+end+' of '+items.length;
    renderPickerGroups([[title,rows]],headingReview.length ? 'No matching headings' : 'No possible headings found in this journal.');
}

function renderMovePage(rows, offset=0) {
    const page = rows.slice(offset,offset+resultsPerPage);
    if (offset+resultsPerPage < rows.length) page.push({label:'More entries',page:()=>renderMovePage(rows,offset+resultsPerPage)});
    if (offset) page.push({label:'Previous entries',page:()=>renderMovePage(rows,offset-resultsPerPage)});
    renderPickerGroups([['Move to end of entry',page]],'No matching dated entries');
}

function renderPicker() {
    const words = commandQuery.value.toLocaleLowerCase().trim().split(/\s+/).filter(Boolean);
    const groups = [];
    const matches = text => words.every(word => text.includes(word));
    if (headingReview) {
        renderHeadingPage(words.length ? headingReview.filter(item =>
            matches(item.label.toLocaleLowerCase()+' '+pickerLabel(item.entry).search)) : headingReview);
        return;
    }
    if (!entryPicker) {
        groups.push(['Commands',journalCommands.filter(c => (!c.available || c.available()) && matches((c.label+' '+c.keywords).toLocaleLowerCase()))]);
    }
    const matchingEntries = [];
    for (const entry of displayedEntries) {
        if (recoveryMove && (entry.id === recoveryMove.entryID || !validEntryDate(entry.date) || recoveryGroups.has(entry.title))) continue;
        const {label,keys,search} = pickerLabel(entry);
        if (matches(search)) {
            matchingEntries.push({label,keys,entryId:entry.id});
            if (!recoveryMove && matchingEntries.length === 60) break;
        }
    }
    if (recoveryMove) return renderMovePage(matchingEntries);
    groups.push(['Entries',matchingEntries]);
    renderPickerGroups(groups);
}

function renderPickerGroups(groups,emptyLabel='No matches') {
    pickerItems = [];
    pickerIndex = 0;
    const elements = [];
    for (const [title,items] of groups) {
        if (!items.length) continue;
        const heading = node('div','palette-group');
        heading.textContent = title;
        heading.setAttribute('role','presentation');
        elements.push(heading);
        for (const item of items) {
            const index = pickerItems.push(item) - 1;
            const row = node('div','palette-result');
            row.id = 'palette-result-'+index;
            row.setAttribute('role','option');
            row.setAttribute('aria-selected', String(index === 0));
            const name = node('span'), keys = node('kbd');
            name.textContent = item.label;
            keys.textContent = item.id ? shortcutLabel(shortcutBinding(item.id)) : item.keys || '';
            if (item.passage) {
                const source = node('small');
                source.textContent = pickerLabel(item.entry).label;
                name.append(source);
                row.title = item.label;
            }
            row.append(name,keys);
            row.onmousemove = () => chooseRow(index,false);
            row.onmousedown = e => e.preventDefault();
            row.onclick = () => runRow(index);
            elements.push(row);
        }
    }
    if (!elements.length) {
        const empty = node('div','palette-empty');
        empty.textContent = emptyLabel;
        elements.push(empty);
    }
    commandResults.replaceChildren(...elements);
    commandResults.scrollTop = 0;
    if (pickerItems.length) commandQuery.setAttribute('aria-activedescendant','palette-result-0');
    else commandQuery.removeAttribute('aria-activedescendant');
}

function chooseRow(index,scroll) {
    if (!pickerItems.length) return;
    el('palette-result-'+pickerIndex).setAttribute('aria-selected','false');
    pickerIndex = (index+pickerItems.length)%pickerItems.length;
    const row = el('palette-result-'+pickerIndex);
    row.setAttribute('aria-selected','true');
    commandQuery.setAttribute('aria-activedescendant',row.id);
    if (scroll) row.scrollIntoView({block:'nearest'});
}

function runRow(index) {
    const item = pickerItems[index];
    if (!item) return;
    if (item.page) item.page();
    else if (recoveryMove) {
        const {entryID,blockID,src} = recoveryMove;
        dismissPalette();
        if (!moveRecoveredItem(entryID,blockID,item.entryId,src)) {
            showPalette(true,null,{entryID,blockID,src});
            renderPickerGroups([], 'Couldn’t move this item. Close and try again.');
        }
    }
    else if (item.passage) {
        dismissPalette();
        if (!el('searchBar').hidden) closeFind();
        showChatPassage(item.passage,true);
    }
    else if (item.id) command(item.id);
    else { dismissPalette(); jumpToEntry(item.entryId); }
}

// Keep a mouse click from moving the insertion point before the command captures it.
el('reflect').addEventListener('mousedown', e => {
    if (e.button === 0) e.preventDefault();
});
el('reflect').onclick = () => command('reflect');
el('dismissPalette').onclick = dismissPalette;
commandQuery.oninput = renderPicker;
commandDialog.addEventListener('cancel',e => { e.preventDefault(); dismissPalette(); });
commandDialog.addEventListener('click',e => {
    if (e.target !== commandDialog) return;
    const rect = commandDialog.getBoundingClientRect();
    if (e.clientX < rect.left || e.clientX > rect.right || e.clientY < rect.top || e.clientY > rect.bottom) dismissPalette();
});
commandQuery.addEventListener('keydown',e => {
    if (e.isComposing || e.metaKey || e.altKey || e.ctrlKey) return;
    switch (e.key) {
        case 'ArrowDown': e.preventDefault(); chooseRow(pickerIndex+1,true); break;
        case 'ArrowUp': e.preventDefault(); chooseRow(pickerIndex-1,true); break;
        case 'Enter': e.preventDefault(); runRow(pickerIndex); break;
    }
});
