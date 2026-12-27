'use strict';
(() => {
    const panel = node('section');
    panel.id = 'reflection';
    panel.hidden = true;
    panel.setAttribute('aria-label','Chat');
    const closeIcon = '<svg class="icon" viewBox="0 0 20 20" aria-hidden="true"><path d="m5.5 5.5 9 9m0-9-9 9"/></svg>';
    panel.innerHTML = `
        <div class="reflect-head"><strong>Chat</strong><button type="button" data-tip="Close chat" aria-keyshortcuts="Escape" aria-label="Close chat">${closeIcon}</button>
            <button class="chat-new" type="button" data-tip="New chat" aria-label="New chat"><svg class="icon" viewBox="0 0 20 20" aria-hidden="true"><path d="M10 4H5a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h9a2 2 0 0 0 2-2v-5M8 12l.8-3.4 6.5-6.5a1.5 1.5 0 0 1 2.1 2.1l-6.5 6.5z"/></svg></button></div>
        <select id="chat-scope" hidden aria-hidden="true" tabindex="-1">
            <option value="chat">Chat only</option><option value="entry">Entry</option><option value="related">Related entries</option><option value="journal">Journal</option><option value="passages">Passages</option>
        </select>
        <div class="chat-runtime"></div>`;
    document.body.append(panel);

    const get = selector => panel.querySelector(selector);
    const ui = window.mountVirtueChat(get('.chat-runtime'), {onSend:ask, onCancel:stop});
    const scope = get('#chat-scope'), list = get('.chat-source-list');
    const input = get('textarea'), model = get('.sr-model select');
    const guidance = get('.reflect-guidance');
    let owner, entryId, renderedScope, passages = [], includedEntries = [], turns = [], pending, loadedModels = false;
    let rows = [], messages = [], savedChats = [], restoring = false, retryable;
    let returnField, returnRange;
    function historyChanged(background = false) { if (!restoring && owner === journalId) window.chatHistoryChanged?.(background); }

    function status(text = '') {
        guidance.textContent = text;
        guidance.hidden = !text;
    }
    const noModelMessage = 'Choose a model for chat. Enable Apple Intelligence, run Ollama or LM Studio, or connect a cloud model.';
    function refreshControls() {
        const typed = input.value.trim();
        ui.setCanSend(Boolean(typed && model.value));
        if (loadedModels && !model.value && typed) status(noModelMessage);
        else if (guidance.textContent === noModelMessage) status();
    }
    function renderThread() {
        if (!restoring) ui.update(rows.map(row => row.view), Boolean(pending));
    }
    function updateRow(row, changes) {
        row.view = {...row.view, ...changes};
        renderThread();
    }
    function addExtra(row, element) {
        updateRow(row, {extras:[...row.view.extras, element]});
    }
    function newRow(role) {
        const row = {view:{id:uid(), role, extras:[]}};
        rows.push(row);
        return row;
    }
    function finishRow(row, label, text, {formatted = false, outcome, notice, currentEntry, partial = false} = {}) {
        if (row.view.role === 'assistant') {
            text = readableChatReferences(text,{currentEntry,partial,savedChats});
            if (notice) notice = readableChatReferences(notice,{currentEntry,savedChats});
        }
        const message = {role:row.view.role, label, text};
        if (formatted) message.formatted = true;
        if (outcome) message.outcome = outcome;
        if (notice) message.notice = notice;
        messages.push(message);
        row.chatMessage = message;
        updateRow(row, {chatMessage:message, label, text, formatted, phase:undefined});
        historyChanged(message.role !== 'user');
        return row;
    }
    function discardRetry() {
        if (!retryable) return;
        const {answer,button}=retryable;
        retryable=null;
        updateRow(answer,{extras:answer.view.extras.filter(element=>element!==button)});
    }
    function appendTurn(label, text, {formatted = false, role = 'assistant', outcome, notice} = {}) {
        if (role === 'user') discardRetry();
        return finishRow(newRow(role),label,text,{formatted,outcome,notice});
    }
    function showWaiting(label,text) {
        // Tool callbacks can finish after the model has already started its answer.
        if (pending.partial) return;
        const phase = pending.context.mode === 'related' ? 'searching' : 'working';
        pending.answer ??= newRow('assistant');
        updateRow(pending.answer,{label,text,phase,formatted:false});
    }
    function attachReceipt(row,label,sources,metadata = true,note = '') {
        if (!sources.length) return;
        const refs = [], session = messages;
        for (const source of sources) refs.push(storedChatSource(source,() => { if (messages === session) historyChanged(true); }));
        row.chatMessage.receipt = {label,refs,metadata,note};
        addExtra(row,chatContextDetails(label,() => sources,metadata,note));
        historyChanged();
    }
    function savedChatReceipt(row,chats) {
        if (!chats.length) return;
        row.chatMessage.savedChatTitles = chats.map(c=>c.title);
        const label=node('small','chat-transcript-saved');
        label.textContent='Chat · '+row.chatMessage.savedChatTitles.join(', ');
        addExtra(row,label);
    }
    function addToolReceipt(row,names,audit,overview,entriesReviewed,activity=[]) {
        if (!names.length) return;
        const known = new Set(chatAgentToolCatalog(true).map(t=>t.name));
        const used = [...new Set(names.filter(name=>known.has(name)))];
        if (!used.length) return;
        row.chatMessage.tools = used;
        const labels={};
        if (used.includes('journal_overview') && Number.isSafeInteger(overview?.totalEntries) && overview.totalEntries>=0 &&
            Number.isSafeInteger(overview.sampledTitles) && overview.sampledTitles>=0 && overview.sampledTitles<=Math.min(16,overview.totalEntries)) {
            const {totalEntries,sampledTitles}=overview;
            row.chatMessage.journalOverview={totalEntries,sampledTitles};
            labels.journal_overview='Journal overview · '+sampledTitles+' '+(sampledTitles===1 ? 'title' : 'titles')+' sampled from '+
                totalEntries+' '+(totalEntries===1 ? 'entry' : 'entries');
        }
        const pages=activity.filter(t=>t?.tool==='list_entries' && !t.failed);
        if (pages.length===1 && ['newest','oldest'].includes(pages[0].order) && Number.isSafeInteger(pages[0].returned)) {
            const {order,returned}=pages[0];
            labels.list_entries='Listed '+returned+(returned===1 ? ' entry' : ' entries')+
                (returned ? (order==='newest' ? ' · Newest first' : ' · Oldest first') : '');
        }
        const readings=activity.filter(t=>t?.tool==='read_entries');
        const readLabels=readings.map(t=>{
            if (t.failed || !Number.isSafeInteger(t.entriesReviewed) || t.entriesReviewed<0) return 'Reading incomplete';
            const n=t.entriesReviewed;
            const direction=t.order==='oldest' ? 'Oldest first' : 'Newest first';
            const coverage=n<t.count ? n+' of '+t.count+' requested entries' : n+(n===1 ? ' entry' : ' entries');
            return 'Read '+coverage+' · '+direction+(t.offset ? ' · Skipped '+t.offset : '');
        });
        labels.read_entries=readLabels.join(' · ') || 'Entry review';
        if (used.includes('review_journal') && Number.isSafeInteger(entriesReviewed) && entriesReviewed>=0) {
            row.chatMessage.entriesReviewed=entriesReviewed;
            labels.review_journal='Reviewed '+entriesReviewed+' journal '+(entriesReviewed===1 ? 'entry' : 'entries');
        }
        const toolLabel=name=>chatToolReceipt(name,activity,labels[name]);
        if (used.includes('inspect_formatting') && !activity.some(t=>t?.tool==='inspect_formatting' && t.failed && !audit)) {
            if (Number.isSafeInteger(audit?.entries) && Number.isSafeInteger(audit.findings)) row.chatMessage.audit=audit;
            addExtra(row,formattingReviewReceipt(row.chatMessage.audit,found=>{
                status(found ? '' : 'The exact passage could not be located. Reopen the formatting check to refresh the findings.');
                if (found) rememberEditor();
            }));
            if (used.length===1) return;
        }
        if (used.length===1) {
            const label=node('small','chat-tool-label');
            label.textContent=toolLabel(used[0]);
            addExtra(row,label);
        } else {
            const details = node('details','chat-context-details'), summary = node('summary');
            const highlight=used.find(name=>activity.some(t=>t?.tool===name && t.failed)) ||
                used.find(name=>['append_to_entry','replace_text','set_setting','run_command'].includes(name));
            summary.textContent=highlight ? toolLabel(highlight) : 'Used '+used.length+' tools';
            const body = node('small');
            body.textContent=used.filter(name=>name!==highlight).map(toolLabel).join(' · ');
            details.append(summary,body);
            addExtra(row,details);
        }
    }

    function cancel() {
        if (!pending) return;
        const request = pending;
        pending = null;
        window.cancelChatAgentTools?.(request.id);
        rows = rows.filter(row => row !== request.answer);
        post({op:'cancelReflect',id:request.id});
        renderThread();
    }
    function stop() {
        if (!pending || pending.journalId !== journalId) return;
        const run = pending;
        pending = null;
        window.cancelChatAgentTools?.(run.id);
        post({op:'cancelReflect',id:run.id});
        interruptAnswer(run,'stopped','Response stopped.');
        recordToolUse(run);
        historyChanged(true);
        refreshControls();
    }
    function showNotice(row,text) {
        const notice=node('small','chat-turn-notice');
        notice.textContent=text;
        addExtra(row,notice);
    }
    function interruptAnswer(run,outcome,message) {
        const {answer,partial}=run;
        finishRow(answer,partial ? modelLabel(run.model) : 'Virtue',partial || message,
            {formatted:Boolean(partial),outcome,notice:partial ? message : undefined,currentEntry:run.entry,partial:Boolean(partial)});
        if (partial) showNotice(answer,answer.chatMessage.notice);
        if (run.wrote || run.entry!==active || (isCloud(run.model) && run.model !== model.value)) return;
        const button=node('button','chat-retry');
        button.type='button'; button.textContent='Retry'; button.setAttribute('aria-label','Retry response');
        retryable={answer,button,entry:run.entry,model:run.model};
        button.onclick=() => {
            if (retryable?.button !== button || pending || owner !== journalId || run.journalId !== journalId ||
                active !== run.entry ||
                messages.at(-1) !== answer.chatMessage) return;
            retryable=null;
            messages.pop();
            answer.chatMessage=null;
            answer.view={...answer.view,extras:[],chatMessage:undefined};
            status(); historyChanged(true);
            startAgentTurn(run);
        };
        addExtra(answer,button);
    }
    function resetConversation() {
        closeContextPicker();
        clearChatReference();
        cancel();
        savedChats = [];
        turns = [];
        messages = [];
        rows = [];
        retryable = null;
        renderThread();
        status();
    }
    function rememberEditor() {
        const selected = getSelection();
        const editor = selected.anchorNode?.parentElement?.closest('[data-field]');
        if (editor && selected.rangeCount) {
            returnField = editor;
            returnRange = selected.getRangeAt(0).cloneRange();
        } else if (!panel.contains(document.activeElement)) {
            returnField = section(active)?.querySelector('.prose');
            returnRange = null;
        }
    }
    function close() {
        closeContextPicker();
        clearChatReference();
        cancel();
        panel.hidden = true;
        el('reflect').setAttribute('aria-expanded','false');
        if (returnField?.isConnected) {
            returnField.focus({preventScroll:true});
            if (returnRange?.startContainer.isConnected && returnRange.endContainer.isConnected) {
                const selected = getSelection();
                selected.removeAllRanges();
                selected.addRange(returnRange);
            }
        }
        refreshControls();
    }
    function titleFor(source) {
        return source.title || 'Untitled entry';
    }
    function dateFor(source) {
        return source.date ? fmt(source.date,{month:'short',day:'numeric',year:'numeric'}) : '';
    }
    function contextLabel(mode,count) {
        if (mode === 'chat') return '';
        if (mode === 'related') return 'Journal search';
        if (mode === 'journal') return 'Whole journal · ' + count + (count === 1 ? ' entry' : ' entries');
        if (mode === 'passages') return count + (count === 1 ? ' source' : ' sources');
        return 'Entry';
    }
    function rememberTurns(question,answer) {
        turns.push({role:'user',content:question},{role:'assistant',content:answer});
        turns = turns.slice(-6);
        historyChanged(true);
    }
    function contextChanged() {
        if (retryable) discardRetry();
        clearChatReference();
        cancel();
        status();
    }
    function addEntryChip(id,mixed) {
        const entry = entries.find(e => e.id === id);
        if (!entry) return;
        const row = node('div','chat-source-chip'), source = node('button','chat-entry-source');
        source.type = 'button';
        source.textContent = titleFor(entry);
        source.setAttribute('aria-label','Go to '+titleFor(entry)+' · '+dateFor(entry));
        source.title = 'Go to entry';
        source.onclick = () => { jumpToEntry(id); rememberEditor(); };
        row.append(source,removeButton('Remove entry from context',()=>{
            includedEntries = includedEntries.filter(i => i !== id);
            if (scope.value!=='journal' && (!mixed || (!includedEntries.length && !passages.length))) scope.value = 'chat';
            contextChanged(); redraw();
        }));
        list.append(row);
    }
    function removeButton(label,callback) {
        const button = node('button','chat-remove');
        button.type='button'; button.innerHTML=closeIcon; button.setAttribute('aria-label',label);
        button.dataset.tip=label; button.onclick=callback; return button;
    }
    function pinMode() { return includedEntries.length || passages.length ? 'passages' : 'chat'; }
    function redraw() { renderSources(); historyChanged(); }
    function renderSources() {
        list.replaceChildren();
        renderedScope = scope.value;
        if (scope.value === 'journal') {
            const summary = node('div','chat-journal-summary');
            const name = el('journal-label').textContent;
            const count = emptyJournalDraft ? 0 : entries.length;
            summary.textContent = name + ' · ' + count + (count === 1 ? ' entry' : ' entries');
            const row=node('div','chat-source-chip'); row.append(summary,removeButton('Remove journal',()=>{
                scope.value=pinMode(); contextChanged(); redraw();
            })); list.append(row);
        }
        if (['entry','related'].includes(scope.value)) {
            addEntryChip(entryId,false);
            if (scope.value === 'related') {
                const journal = node('div','chat-journal-summary');
                journal.textContent = 'Search in ' + el('journal-label').textContent;
                list.append(journal);
            }
        } else if (['passages','journal'].includes(scope.value)) {
            includedEntries.forEach(id => addEntryChip(id,true));
            for (const passage of passages) {
                if (includedEntries.includes(passage.entryId)) continue;
                const row = node('div','chat-passage');
                const jump = node('button','chat-passage-jump'), label = node('small'), excerpt = node('span');
                jump.type = 'button';
                const entry = entries.find(e => e.id === passage.entryId) || passage;
                label.textContent = titleFor(entry);
                excerpt.textContent = passage.text.length > 240 ? passage.text.slice(0,240) + '…' : passage.text;
                jump.title = 'Go to passage';
                jump.append(label,excerpt);
                jump.onclick = () => {
                    if (!showChatPassage(passage)) status('This passage has changed in the entry. Your selected text is still here.');
                    else { rememberEditor(); status(); }
                };
                const remove = node('button','chat-remove');
                remove.type = 'button';
                remove.innerHTML = closeIcon;
                remove.setAttribute('aria-label','Remove passage from ' + titleFor(entry));
                remove.dataset.tip = 'Remove passage';
                remove.onclick = () => {
                    const index = passages.indexOf(passage);
                    passages.splice(index,1);
                    if (scope.value==='passages') scope.value=pinMode();
                    contextChanged();
                    renderSources();
                    historyChanged();
                    (list.querySelectorAll('.chat-remove')[Math.min(index,passages.length - 1)] || get('#chat-context-toggle')).focus();
                };
                row.append(jump,remove);
                list.append(row);
            }
        }
        for (const chat of savedChats) {
            const row=node('div','chat-source-chip'), name=node('span','chat-saved-name');
            name.textContent='Chat · '+chat.title; name.title=chat.title;
            row.append(name,removeButton('Remove chat '+chat.title,()=>{
                savedChats=savedChats.filter(c=>c.id!==chat.id); contextChanged(); redraw();
            }));
            list.append(row);
        }
        list.hidden = !list.children.length;
        refreshControls();
    }
    function setScope(value, nextEntry = entryId, added = []) {
        const fresh = added.filter(p => !passages.some(existing => existing.key === p.key));
        if (scope.value !== value || entryId !== nextEntry || fresh.length) contextChanged();
        passages.push(...fresh);
        scope.value = value;
        entryId = nextEntry;
        renderSources();
    }
    scope.onchange = () => {
        // The native select has already changed its value by the time this event fires.
        contextChanged();
        if (scope.value === 'entry' || (scope.value === 'related' && renderedScope !== 'entry')) entryId = active;
        renderSources();
        historyChanged();
    };
    function keepEntry() {
        if (scope.value==='entry' && entryId && !includedEntries.includes(entryId)) includedEntries.push(entryId);
    }
    function pinEntry(id) {
        if (!entries.some(e=>e.id===id) || emptyJournalDraft) return;
        keepEntry();
        if (!includedEntries.includes(id)) includedEntries.push(id);
        if (scope.value!=='journal') scope.value='passages';
        contextChanged(); redraw();
    }
    function pinSelection(selected) {
        if (!selected.length) return;
        keepEntry();
        setScope(scope.value==='journal' ? 'journal' : 'passages',entryId,selected);
        historyChanged();
    }
    const closeContextPicker = attachChatContextPicker(panel,{
        entry:pinEntry,selection:pinSelection,journal:()=>{
            if (emptyJournalDraft) return;
            keepEntry(); setScope('journal'); historyChanged();
        }
    });
    function validSavedChat(chat) {
        return chat && typeof chat.id==='string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(chat.id) &&
            typeof chat.title==='string' && typeof chat.excerpt==='string' && chat.excerpt.trim();
    }
    window.addSavedChatSource = chat => {
        if (owner!==journalId || !validSavedChat(chat)) return false;
        if (savedChats.some(c=>c.id.toLowerCase()===chat.id.toLowerCase())) return true;
        if (savedChats.length>=8) { status('Remove a saved chat before adding another.'); return false; }
        savedChats.push({id:chat.id.toLowerCase(),title:chat.title.slice(0,150),excerpt:chat.excerpt.slice(0,16000)});
        contextChanged(); redraw(); return true;
    };
    window.chatActiveEntryChanged = () => {
        if (retryable && retryable.entry!==active) discardRetry();
        if (panel.hidden || owner !== journalId) return;
        refreshControls();
    };
    get('.chat-new').onclick = () => {
        if (window.newJournalChatHistory) window.newJournalChatHistory();
        else window.restoreChatHistoryRecord(null);
    };
    function open(addOnly) {
        if (owner !== journalId) {
            resetConversation();
            owner = journalId;
            entryId = active;
            passages = [];
            includedEntries = [];
            ui.setDraft('');
            scope.value = 'chat';
        }
        if (!addOnly && !panel.hidden && panel.contains(document.activeElement) && !journalIsFocused()) {
            input.focus({preventScroll:true});
            return true;
        }
        const selected = chatSelection();
        if (addOnly && !selected.length) return false;
        window.resetChatPanelCollapse?.();
        rememberEditor();
        if (journalIsFocused()) toggleJournalFocus();
        if (selected.length) pinSelection(selected);
        else renderSources();
        panel.hidden = false;
        el('reflect').setAttribute('aria-expanded','true');
        if (!loadedModels) renderModels();
        post({op:'reflectModels'});
        window.openJournalChatHistory?.(Boolean(selected.length || addOnly));
        if (selected.length || addOnly) historyChanged();
        input.focus({preventScroll:true});
        return true;
    }
    window.openReflect = () => window.resumeCollapsedChat?.() || open(false);
    window.addSelectionToChat = () => open(true);
    window.resetChatSession = () => {
        window.resetChatPanelCollapse?.();
        window.resetJournalChatHistory?.();
        resetConversation();
        owner = entryId = returnField = returnRange = null;
        // Only local choices without an unlocked-journal authorization can
        // survive this reset while the next discovery request is in flight.
        cloudNames.clear();
        localModels = localModels.filter(id=>!id.startsWith('opencode:'));
        if (!localModels.includes(activeModel)) activeModel = '';
        loadedModels = false;
        model.replaceChildren();
        passages = [];
        includedEntries = [];
        ui.setDraft('');
        scope.value = 'chat';
        list.replaceChildren();
        closeContextPicker();
        panel.hidden = true;
        el('reflect').setAttribute('aria-expanded','false');
    };

    window.sentChatMessages = () => owner === journalId ? messages : [];
    window.captureChatHistoryRecord = () => {
        const sourceCatalog = [], ids = new Map();
        function index(source) {
            if (!ids.has(source)) {
                ids.set(source,sourceCatalog.length);
                sourceCatalog.push({...source});
            }
            return ids.get(source);
        }
        const saved = messages.map(message => {
            if (!message.receipt) return {...message};
            const {refs,...receipt} = message.receipt;
            return {...message,receipt:{...receipt,sources:refs.map(index)}};
        });
        return {version:1,messages:saved,sourceCatalog,savedChats:savedChats.map(c=>({...c})),turns:turns.slice(-6),scope:scope.value,entryId,
            includedEntries:[...includedEntries],input:input.value,
            passages:passages.map(({entryId,title,date,segments}) => ({entryId,title,date,segments:segments.map(s => ({...s}))}))};
    };
    window.restoreChatHistoryRecord = record => {
        restoring = true;
        try {
            resetConversation(); owner = journalId; entryId = active;
            scope.value='chat'; includedEntries=[]; passages=[]; ui.setDraft('');
            if (record) {
                const ids = new Map(entries.map(e => [e.id,e]));
                const available = new Set([...scope.options].map(option => option.value));
                if (available.has(record.scope)) scope.value=record.scope;
                if (record.scope==='edit') scope.value='passages';
                if (record.scope==='draft' && ids.has(record.entryId)) scope.value='entry';
                savedChats=(Array.isArray(record.savedChats) ? record.savedChats : []).filter(validSavedChat).slice(0,8).map(c=>({id:c.id,title:c.title.slice(0,150),excerpt:c.excerpt.slice(0,16000)}));
                if (ids.has(record.entryId)) entryId=record.entryId;
                else if (['entry','related'].includes(scope.value)) scope.value='chat';
                includedEntries=(Array.isArray(record.includedEntries) ? record.includedEntries : []).filter(id=>ids.has(id));
                for (const p of Array.isArray(record.passages) ? record.passages : []) {
                    if (!p || typeof p.entryId!=='string' || !Array.isArray(p.segments)) continue;
                    const segments=p.segments.filter(s=>s && typeof s.fieldId==='string' && typeof s.raw==='string' &&
                        Number.isSafeInteger(s.start) && Number.isSafeInteger(s.end) && s.start>=0 && s.end>=s.start);
                    if (!segments.length) continue;
                    const e=ids.get(p.entryId);
                    passages.push({entryId:p.entryId,title:e?.title || p.title || '',date:e?.date || p.date || '',journalId,
                        segments,key:JSON.stringify([p.entryId,segments]),text:segments.map(s=>chatBlockText(s.raw,s.quoted)).join('\n\n')});
                }
                const catalog = Array.isArray(record.sourceCatalog) ? record.sourceCatalog : [];
                for (const message of Array.isArray(record.messages) ? record.messages : []) {
                    if (!message || typeof message.text!=='string' || !['user','assistant'].includes(message.role)) continue;
                    // Older versions recorded both the command preview and the identical execution result.
                    const previous = messages.at(-1);
                    if (previous?.label === 'Virtue' && message.label === 'Virtue' && previous.text === message.text &&
                        [...shortcutDefinitions.values()].some(command => command.label === message.text)) continue;
                    const outcome=message.role==='assistant' && ['stopped','failed'].includes(message.outcome) ? message.outcome : undefined;
                    const notice=outcome && typeof message.notice==='string' ? message.notice : undefined;
                    const row=appendTurn(message.role==='user' ? 'You' : historyLabel(message.label),message.text,
                        {role:message.role,formatted:message.role==='assistant' && message.formatted===true,outcome,notice});
                    if (notice) showNotice(row,row.chatMessage.notice);
                    const r=message.receipt;
                    if (r && typeof r.label==='string' && Array.isArray(r.sources)) {
                        const refs=r.sources.map(i=>Number.isSafeInteger(i) ? catalog[i] : null).filter(s=>s &&
                            typeof s.entryId==='string' && typeof s.title==='string' && typeof s.date==='string' &&
                            (s.kind==='entry' || s.kind==='selection' && typeof s.text==='string'));
                        if (refs.length) {
                            row.chatMessage.receipt={label:r.label,refs,metadata:r.metadata!==false,note:typeof r.note==='string' ? r.note : ''};
                            addExtra(row,chatContextDetails(r.label,() => reopenChatSources(refs),r.metadata!==false,row.chatMessage.receipt.note));
                        }
                    }
                    if (Array.isArray(message.tools)) addToolReceipt(row,message.tools.slice(0,8),message.audit,message.journalOverview,message.entriesReviewed,Array.isArray(message.toolActivity) ? message.toolActivity.slice(0,8) : []);
                    if (Array.isArray(message.toolActivity)) {
                        const known=new Set(row.chatMessage.tools || []);
                        row.chatMessage.toolActivity=message.toolActivity.slice(0,8).filter(t=>
                            t && known.has(t.tool) && JSON.stringify(t).length<=3000)
                            .map(t=>t.tool==='run_js' ? chatToolObservation(t.tool,{},t) : t);
                    }
                    if (Array.isArray(message.savedChatTitles)) savedChatReceipt(row,message.savedChatTitles.filter(t=>typeof t==='string').slice(0,8).map(title=>({title})));
                    if (Array.isArray(message.references)) appendReferences(row,message.references.filter(ref=>ref && typeof ref.entryId==='string' &&
                        typeof ref.title==='string' && typeof ref.date==='string'),[],true);
                }
                turns=(Array.isArray(record.turns) ? record.turns : []).filter(t=>t && ['user','assistant'].includes(t.role) && typeof t.content==='string').slice(-6)
                    .map(t=>t.role==='assistant' ? {...t,content:readableChatReferences(t.content,{savedChats})} : t);
                ui.setDraft(typeof record.input==='string' ? record.input : '');
            }
            renderSources();
        } finally { restoring=false; renderThread(); ui.scrollToBottom(); }
    };

    // A short acceptance refers to the last offer, even after scrolling.
    // Match only the current journal. Plain prose and unrelated confirmations
    // must never select writing just because it happens to contain a title.
    function offeredEntries(question) {
        if (!/^(?:yes|yeah|yep|sure|ok(?:ay)?|go ahead|please do)(?:,? (?:please|go ahead|please do))?[.!]*$/i.test(question.trim()) ||
            scope.value!=='chat' || includedEntries.length || passages.length || savedChats.length) return;
        const answer=messages.at(-1);
        if (answer?.role!=='assistant' || answer.outcome) return;
        const text=answer.text || '';
        const offer=text.match(/\b(?:would you like|do you want|want me to|shall i|should i|i (?:can|could))\b[^?]*\b(?:read|review|revisit|discuss|compare|reflect|analyze|look (?:at|through))\b[^?]*\??\s*$/i)?.[0];
        if (!offer || /\b(?:don't|never|not|without|instead of)\b/i.test(offer)) return;
        const names=new Map();
        for (const e of entries) {
            const key=e.title?.trim().toLowerCase();
            if (!key) continue;
            if (!names.has(key)) names.set(key,[]);
            names.get(key).push(e);
        }
        const mentioned=excerpt=>{
            const found=new Set();
            const clean=excerpt.replace(/\*\*([^*]+)\*\*/g,'“$1”');
            for (const [,name] of clean.matchAll(/["“]([^"”\n]+)["”]/gu)) {
                const matches=names.get(name.trim().toLowerCase()) || [];
                const candidates=matches.length===1 ? matches : matches.filter(e=>e.date && excerpt.includes(e.date));
                if (candidates.length===1) found.add(candidates[0]);
            }
            return [...found];
        };
        let matches=mentioned(offer);
        if (!matches.length && /\b(?:those|these|them|it|that|both|the (?:entries|entry))\b/i.test(offer)) {
            matches=mentioned(text);
            if (!matches.length) {
                const refs=new Set((answer.references || []).map(r=>r.entryId));
                matches=entries.filter(e=>refs.has(e.id));
            }
        }
        if (matches.length && matches.length<=3) return matches.map(e=>({entryId:e.id,title:e.title,date:e.date}));
    }
    function ask(question) {
        if (!question || !model.value || pending || owner !== journalId) return;
        const selected={mode:scope.value,anchor:includedEntries[0] || passages[0]?.entryId || entryId};
        const prior=window.chatRecallTurns?.(messages,question) || turns.slice(-6);
        const priorTools=recentChatToolActivity(messages);
        status(); ui.setDraft('');
        const conversationEntries=offeredEntries(question);
        const row=appendTurn('You',question,{role:'user'});
        startAgentTurn({journalId,model:model.value,question,row,prior,priorTools,conversationEntries,context:selected,entry:active});
    }
    function startAgentTurn(run) {
        const id=uid();
        pending={...run,id,results:[],activity:[],references:[],wrote:false,partial:'',sources:[]};
        showWaiting(modelLabel(run.model),'Thinking…'); refreshControls();
        const open=emptyJournalDraft ? null : entries.find(e=>e.id===run.entry);
        const heading=e=>({title:(e.title || '').trim().slice(0,150).replace(/[\uD800-\uDBFF]$/u,'') || 'Untitled entry',date:e.date || undefined});
        const pinned=new Set(includedEntries.slice(0,100));
        if (['entry','related'].includes(run.context.mode)) pinned.add(run.context.anchor);
        const isFollowUp=/\bdo\s+(?:(?:step|option|number)\s+)?#?\d+\b.*?\b(?:in|into|as part of)\b.*?\bentry\b/i.test(run.question);
        const fallback=isFollowUp ? run.entry : includedEntries[0] || passages[0]?.entryId || run.entry;
        pending.destination=chatWritingDestination(run.question,fallback);
        const destination=isFollowUp && entries.find(e=>e.id===pending.destination.entryId);
        if (isFollowUp) {
            pending.writingTarget=destination?.id ?? null;
            pending.requestedDraft=/^\s*(?:\*\*)?\d+[.)]\s+(?:\*\*)?(?:reflect(?:ion)?:[\s*]+)?(?:i (?:can|could|will) )?(?:write|draft|compose)\b/im.test(run.prior.at(-1)?.content || '');
        }
        pending.links=chatListLinkPlan(run.question,open);
        const reading=!pending.links && !isFollowUp && !pinned.size && !passages.length && !savedChats.length &&
            run.context.mode==='chat' && requestedChatReading(run.question,open,run.prior);
        if (reading) pending.readTarget=reading.id;
        const context=JSON.stringify({openEntry:open ? heading(reading || open) : undefined,scope:run.context.mode,
            requestedRead:reading ? true : undefined,linkListRequested:pending.links ? true : undefined,
            conversationEntries:run.conversationEntries,
            writingTarget:destination ? heading(destination) : undefined,
            writingTargetAmbiguous:isFollowUp && !destination || undefined,
            selectedPassages:passages.length,attachedChats:savedChats.map(c=>({title:c.title,id:c.id})),
            attachedEntries:pinned.size ? entries.filter(e=>pinned.has(e.id)).map(e=>({...heading(e),entryId:e.id})) : [],
            previousToolActivity:run.priorTools});
        post({op:'startAgentTurn',id,journalId:run.journalId,model:run.model,question:run.question,
            turns:run.prior,tools:chatAgentToolCatalog(true,!isCloud(run.model)),context});
    }
    window.isCurrentChatAgentTurn = id => !!pending && pending.id===id && pending.journalId===journalId;
    window.isLocalChatAgentTurn = id => window.isCurrentChatAgentTurn(id) && !isCloud(pending.model);
    window.chatLinkPlan = (id,question) => {
        if (!window.isCurrentChatAgentTurn(id) || pending.question!==question || !pending.links) return null;
        const bound=pending.links;
        const plan=chatListLinkPlan(question,bound.destination);
        return plan?.source===bound.source && plan.count===bound.count ? bound : null;
    };
    window.chatCountContext = id => {
        if (owner !== journalId || (id && !window.isCurrentChatAgentTurn(id))) return null;
        return {mode:scope.value,currentEntry:id ? pending.entry : active,readTarget:id ? pending.readTarget : undefined,writingTarget:id ? pending.writingTarget : undefined,entryId,includedEntries,passages,savedChats};
    };
    window.chatAgentSelectionRanges = id => window.isCurrentChatAgentTurn(id) ? passages
        .filter(p => p.journalId === journalId)
        .flatMap(p => p.segments.map(s => ({entryId:p.entryId,blockId:s.fieldId,start:s.start,end:s.end,text:s.raw}))) : [];
    window.chatAgentWriteTarget = id => {
        if (!window.isCurrentChatAgentTurn(id)) return null;
        const entryId = pending.destination.entryId;
        return {entryId,bound:true,segments:passages.filter(p=>p.entryId===entryId).flatMap(p=>p.segments)};
    };
    // Some local models print function syntax as their final answer. Never
    // execute it. Display only the receipt from the real, authorized call.
    const printedSetting=/^(?:`+\s*)?(?:call:)?(?:set_setting|run_command)\s*[({]/i;
    window.finishSDKJournalTurn = (id,reply) => {
        if (!window.isCurrentChatAgentTurn(id)) return;
        const run=pending;
        pending=null;
        const completed=!reply.error && typeof reply.answer==='string' && reply.answer.trim().length>0;
        if (run.linkReceipt) reply={answer:run.linkReceipt};
        else if (run.writeFailure) reply={answer:run.writeFailure};
        if (!completed && !run.linkReceipt && !run.writeFailure) {
            interruptAnswer(run,'failed',reply.error || 'The model returned an empty response.');
        } else {
            const unresolved=run.writingTarget!==undefined && !run.appended && (run.requestedDraft || !run.writingTarget);
            const text=unresolved && !run.writingTarget
                ? 'I couldn’t identify a single entry. Which title and date should I use?'
                : unresolved
                ? 'I couldn’t add the draft. The entry is unchanged.'
                : printedSetting.test(reply.answer.trim())
                ? run.settingReceipt || 'I couldn’t confirm that change. Please check Settings.' : reply.answer;
            finishRow(run.answer,modelLabel(run.model),text,{formatted:true,currentEntry:run.entry});
            rememberTurns(run.question,run.answer.chatMessage.text);
        }
        recordToolUse(run);
        if (run.references.length) {
            const ids=new Set(run.references.map(ref=>ref.entryId));
            appendReferences(run.answer,run.references,entries.filter(e=>ids.has(e.id)).map(chatEntrySource));
        }
        historyChanged(true); refreshControls();
        // Native dialogs may reopen or lock the editor. Never carry a request into another journal.
        if (completed && run.sensitiveCommand && !journalChangePending && run.journalId===journalId) {
            if (['automatic-backups-retry','automatic-backups-repair','automatic-backups-reveal'].includes(run.sensitiveCommand))
                command(run.sensitiveCommand);
            else post({op:'sensitiveSetting',id:run.sensitiveCommand,journalId});
        }
    };
    function recordToolUse(run) {
        if (run.audit) run.audit.calls=run.activity.filter(call=>call.tool==='inspect_formatting' && !call.failed).length;
        addToolReceipt(run.answer,run.results,run.audit,run.journalOverview,run.entriesReviewed,run.activity);
        run.answer.chatMessage.toolActivity=run.activity.slice(0,8);
    }
    function toolResultText(value) {
        const json=JSON.stringify(value);
        if (new TextEncoder().encode(json).length <= 4*1024*1024) return json;
        return JSON.stringify({error:"This result exceeds the tool transport size. Request a smaller page."});
    }
    window.runSDKJournalTool = async (id,name,args) => {
        if (!window.isCurrentChatAgentTurn(id)) throw Error('This chat request ended.');
        if (name==='run_js' && !window.isLocalChatAgentTurn(id)) throw Error('Use a local in-app chat for this tool.');
        const run=pending;
        window.validateVirtueTool(name,args);
        // After a list operation finishes, retries and speculative lookups
        // must not edit the journal again or send unrelated passages.
        if (run.links && (run.linkReceipt || run.writeFailure))
            return toolResultText({completed:true,message:run.linkReceipt || run.writeFailure});
        if (['link_list_passages','append_to_entry','replace_text','run_command','set_setting','set_shortcut','reset_shortcut','clear_shortcut'].includes(name)) run.wrote=true;
        run.results.push(name);
        showWaiting('Virtue',(chatToolLabels[name]?.[0] || 'Working')+'…');
        try {
            const value=await runChatAgentTool(name,args,run.journalId,id);
            if (!window.isCurrentChatAgentTurn(id)) throw Error('This chat request ended.');
            if (name==='link_list_passages') run.linkReceipt=value.message;
            if (name==='append_to_entry' && value?.changed) run.appended=true;
            if (['append_to_entry','replace_text'].includes(name) && value?.changed) run.writeFailure=null;
            if ((name==='set_setting' || name==='run_command') && value?.message) run.settingReceipt=value.message;
            if ((name==='run_command' || name==='set_setting') && value?.queued===true) {
                if (run.sensitiveCommand && run.sensitiveCommand!==value.id)
                    throw Error('Finish the pending security change before requesting another.');
                run.sensitiveCommand=value.id;
            }
            run.activity.push(chatToolObservation(name,args,value));
            if (name==='review_journal') run.entriesReviewed=value.entriesReviewed;
            if (name==='journal_overview') run.journalOverview={totalEntries:value.totalEntries,sampledTitles:value.titles.length};
            if (name==='inspect_formatting') run.audit={entries:value.entriesScanned,findings:value.journalTotal ?? value.total,countsByKind:value.countsByKind};
            if (name==='find_related' || name==='search_journal' || name==='grep_journal' || name==='inspect_formatting' || name==='read_entry') {
                const hits=name==='read_entry' ? (value?.blocks || []).filter(b=>b.text?.trim()).slice(0,2).map(b=>({
                    entryId:value.id,blockId:b.id,excerpt:b.text.trim().slice(0,140)
                })) : name==='inspect_formatting' ? value?.findings : value?.matches;
                for (const hit of hits || []) {
                    if (run.references.length>=6) break;
                    const excerpt=hit.excerpt || hit.snippet;
                    if (typeof excerpt==='string' && !run.references.some(r=>r.entryId===hit.entryId && r.blockId===hit.blockId && r.excerpt===excerpt))
                        run.references.push({entryId:hit.entryId,excerpt,blockId:hit.blockId,
                            anchorText:name==='inspect_formatting' ? hit.anchorText : undefined});
                }
            }
            return toolResultText(value);
        } catch (error) {
            if (window.isCurrentChatAgentTurn(id)) {
                run.activity.push({tool:name,failed:true});
                if (['link_list_passages','append_to_entry','replace_text'].includes(name) && !run.appended)
                    run.writeFailure=error.code==='save_failed' ? 'The edit is visible, but it couldn’t be saved. Retry saving before closing Virtue.'
                        : name==='link_list_passages' ? 'I couldn’t add the passage links. Check the source and list length.' : 'I couldn’t apply that edit.';
            }
            throw error;
        } finally {
            if (window.isCurrentChatAgentTurn(id)) showWaiting(modelLabel(run.model),'Thinking…');
        }
    };
    window.chatReviewJournal = (id,args) => {
        if (id && !window.isCurrentChatAgentTurn(id)) throw Error('This chat request ended.');
        const snapshot = args === undefined
            ? {scope:'journal',sources:emptyJournalDraft ? [] : entries.map(chatEntrySource),chatExcerpts:[]}
            : window.chatReadEntries(args);
        return {...snapshot,model:id ? pending.model : model.value};
    };
    window.chatJournalReviewProgress = (id,text) => {
        if (window.isCurrentChatAgentTurn(id)) showWaiting(modelLabel(pending.model),text);
    };
    window.chatReviewAttachments = id => {
        if (!id) {
            const sources=chatSelection().map(p=>({entryId:p.entryId,title:p.title,date:p.date,text:p.text}));
            if (!sources.length) throw Error('Select some journal text to review.');
            return {model:model.value,scope:'passages',sources,chatExcerpts:[]};
        }
        if (!window.isCurrentChatAgentTurn(id)) throw Error('This chat request ended.');
        const run=pending, mode=run.context.mode;
        const sources=chatSourcesFor(mode,mode==='entry' ? run.context.anchor : entryId,passages,includedEntries);
        if (!sources.length && !savedChats.length) throw Error('There is no writing attached to this message.');
        const snapshot={model:run.model,scope:mode,sources,chatExcerpts:savedChats.map(c=>({...c}))};
        run.sources=sources;
        if (!run.row.chatMessage.receipt && !run.row.chatMessage.savedChatTitles) showRequestContext(run.row,snapshot);
        return snapshot;
    };
    function showRequestContext(row,request) {
        const {scope:mode,sources}=request;
        const label = mode==='entry' || mode==='passages' && sources.length===1 ? titleFor(sources[0]) :
            mode==='passages' && sources.length===2 ? sources.map(titleFor).join(' · ') : contextLabel(mode,sources.length);
        attachReceipt(row,label,sources);
        savedChatReceipt(row,request.chatExcerpts || []);
    }
    // Only an explicit native confirmation may add a cloud model. Session
    // consent never comes from a saved preference, history or model discovery.
    let localModels = [], activeModel = '';
    const cloudNames = new Map();
    const isCloud = id => /^opencode:(openai|anthropic)\//.test(id);
    // Older transcripts stored the provider path as the visible label.
    function historyLabel(label) {
        if (typeof label !== 'string' || !label) return 'Assistant';
        const id = label.replace(/^Cloud · /,'opencode:');
        return isCloud(id) ? modelLabel(id) : label;
    }
    function legacyCloudName(id) {
        const [provider,slug] = id.split('/');
        const name = slug.replace(/-\d{4}-?\d{2}-?\d{2}$/,'');
        if (name.startsWith('gpt-')) return 'GPT-'+name.slice(4).replaceAll('-',' ');
        if (name.startsWith('claude-')) return name.replace(/(\d)-(\d)/,'$1.$2')
            .replaceAll('-',' ').replace(/\b[a-z]/g,c=>c.toUpperCase());
        return provider==='opencode:openai' ? 'OpenAI' : 'Anthropic';
    }
    function modelLabel(id) {
        if (id.startsWith('opencode:lmstudio/')) return 'LM Studio · '+id.slice('opencode:lmstudio/'.length);
        if (isCloud(id)) return 'Cloud · '+(cloudNames.get(id) || legacyCloudName(id));
        return id;
    }
    function renderModels() {
        const options = localModels.map(id=>new Option(modelLabel(id),id));
        if (!options.length) options.push(new Option(isCloud(activeModel) ? 'Disconnect cloud' :
            loadedModels ? 'Choose model' : 'Finding models…',''));
        if (isCloud(activeModel)) options.push(new Option(modelLabel(activeModel),activeModel));
        options.push(new Option('Connect cloud model…','connect:cloud'));
        model.replaceChildren(...options);
        model.value = activeModel;
        get('.sr-model').dataset.tip = isCloud(activeModel) ?
            'Cloud model · Chat and journal results go to this provider' : 'Choose model';
        if (retryable && isCloud(retryable.model) && retryable.model !== activeModel) discardRetry();
        status();
        refreshControls();
    }
    window.reflectModels = (models, preferred) => {
        loadedModels = true;
        localModels = models.filter(id=>!id.startsWith('opencode:') || id.startsWith('opencode:lmstudio/'));
        if (!isCloud(activeModel) && !localModels.includes(activeModel)) {
            activeModel = localModels.includes(preferred) ? preferred : localModels[0] || '';
        }
        renderModels();
    };
    window.connectedChatModel = (id,error,label) => {
        if (owner !== journalId) return;
        if (error) { status(error); return; }
        if (!isCloud(id)) return;
        if (typeof label==='string' && label.trim()) cloudNames.set(id,label.trim());
        activeModel = id;
        renderModels();
    };
    model.addEventListener('change',()=>{
        if (model.value==='connect:cloud') {
            model.value = activeModel;
            post({op:'connectChatModel',journalId});
            return;
        }
        if (model.value===activeModel) return;
        activeModel = model.value;
        post({op:'preferredChatModel',model:activeModel,journalId});
        renderModels();
    });
    let streamFrame = 0;
    function paintPartial() {
        const run = pending;
        if (panel.hidden || !run?.partial) return;
        const text = readableChatReferences(run.partial,{currentEntry:run.entry,partial:true,savedChats});
        if (run.answer.view.phase || text !== run.answer.view.text)
            updateRow(run.answer,{label:modelLabel(run.model),text,formatted:true,phase:undefined});
    }
    function schedulePartial() {
        if (streamFrame || panel.hidden || !pending?.partial) return;
        streamFrame = requestAnimationFrame(() => { streamFrame = 0; paintPartial(); });
    }
    new MutationObserver(schedulePartial).observe(panel,{attributes:true,attributeFilter:['hidden']});
    window.streamSDKJournalAnswer = (id,text) => {
        if (!window.isCurrentChatAgentTurn(id) || typeof text!=='string' || !text.trim() || text===pending.partial) return;
        if (pending.links || pending.writeFailure) return;
        if (printedSetting.test(text.trim()) || ['set_setting','run_command'].some(name=>name.startsWith(text.trim()))) return;
        const first = !pending.partial;
        pending.partial=text;
        if (first) paintPartial();
        else schedulePartial();
    };
    function appendReferences(row, references, sentSources, reopening = false) {
        if (!Array.isArray(references)) return;
        const searched = new Map(sentSources.map(s => [s.entryId,s])), sourceJournal = journalId;
        const anchored = new Map(entries.map(entry => [entry.id,entry]));
        const group = node('details','chat-found'), summary = node('summary');
        group.append(summary);
        for (const ref of references) {
            const source = reopening ? ref : searched.get(ref?.entryId), excerpt = ref?.excerpt;
            if (!source || typeof excerpt !== 'string' || !excerpt.trim()) continue;
            const blockId=typeof ref.blockId==='string' ? ref.blockId : undefined;
            const anchorText=blockId && typeof ref.anchorText==='string' && ref.anchorText.trim() ? ref.anchorText : excerpt;
            if (!reopening) {
                if (blockId) {
                    const entry=anchored.get(source.entryId);
                    const text=blockId==='title' ? entry?.title : entry?.blocks.find(b=>b.id===blockId)?.text;
                    if (!text?.includes(anchorText)) continue;
                } else if (!source.text.includes(excerpt) && source.title!==excerpt) continue;
            }
            (row.chatMessage.references ??= []).push({entryId:source.entryId,title:source.title,date:source.date,excerpt,blockId,
                ...(anchorText!==excerpt ? {anchorText} : {})});
            const jump = node('button','chat-passage-jump'), label = node('small'), snippet = node('span');
            jump.type = 'button';
            jump.title = 'Go to passage';
            label.textContent = titleFor(source) + ' · ' + dateFor(source);
            snippet.textContent = excerpt;
            jump.append(label,snippet);
            jump.onclick = () => {
                if (sourceJournal !== journalId) return;
                const entry = entries.find(e => e.id === ref.entryId);
                if (!entry) { status('This entry is no longer available.'); return; }
                clearChatReference();
                const passage = chatReferencePassage(entry,anchorText,blockId);
                if (passage && showChatPassage(passage,true)) status();
                else {
                    jumpToEntry(entry.id);
                    status(entry.title === excerpt ? '' : 'Opened the entry. The exact passage could not be located.');
                }
                rememberEditor();
            };
            group.append(jump);
        }
        const count = group.children.length - 1;
        if (!count) return;
        summary.textContent = 'Passages found (' + count + ')';
        addExtra(row,group);
    }
    input.addEventListener('input',() => { refreshControls(); historyChanged(); });
    el('entries').addEventListener('input',event => {
        if (panel.hidden && !window.isChatCollapsed?.()) return;
        const id = event.target.closest('article')?.dataset.id;
        if (!id) return;
        const changed = pending?.sources?.some(s => s.entryId === id) || pending?.target?.entry.id === id;
        if (changed) { contextChanged(); status('The source changed. Send the question again to use the latest text.'); }
        refreshControls();
    });
    get('.reflect-head button').onclick = close;
    panel.onkeydown = event => {
        if (event.isComposing || event.defaultPrevented) return;
        if (event.key === 'Escape') { event.preventDefault(); close(); }
    };
})();
