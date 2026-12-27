// Keep the latest exchange and pull in earlier turns when the writer names a topic.
// The full transcript stays on disk. Only this conversation is eligible here.
function chatRecallTurns(messages, question = '') {
    const valid = messages.filter(m => ['user','assistant'].includes(m?.role) && !m.outcome && typeof m.text === 'string' && m.text.trim());
    const stop = new Set('the and for was were have what when why who how with our you that this about from did say said told earlier chat first message remember'.split(' '));
    const terms = [...new Set(question.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) || [])].filter(t => !stop.has(t));
    const take = new Set();
    for (let i = Math.max(0,valid.length - 6); i < valid.length; i++) take.add(i);
    if (/(?:first (?:thing|message|question)|(?:at|in) the (?:beginning|start)|originally)/i.test(question)) {
        if (valid.length) take.add(0);
        if (valid.length > 1) take.add(1);
    }
    if (valid.length <= 12) valid.forEach((_,i) => take.add(i));
    else if (terms.length) {
        const ranked = [];
        for (let i=0; i<valid.length-6; i++) {
            const body = valid[i].text.toLowerCase();
            const score = terms.reduce((n,t) => n + Number(body.includes(t)),0);
            if (score) ranked.push({i,score});
        }
        ranked.sort((a,b) => b.score-a.score || b.i-a.i);
        for (const {i} of ranked) {
            if (take.size >= 12) break;
            take.add(i);
            const neighbor = valid[i].role === 'user' ? i+1 : i-1;
            if (take.size < 12 && neighbor >= 0 && neighbor < valid.length) take.add(neighbor);
        }
    }
    return [...take].sort((a,b)=>a-b).map(i => {
        const m = valid[i], limit = 6000;
        let content = m.text;
        if (content.length > limit) {
            const body = content.toLowerCase();
            const hit = terms.map(t=>body.indexOf(t)).find(at=>at>=0);
            if (hit !== undefined) {
                const start = Math.max(0,Math.min(content.length-limit,hit-1000));
                content = (start ? '… ' : '') + content.slice(start,start+limit) + (start+limit < content.length ? ' …' : '');
            } else content = content.slice(0,4000)+' […] '+content.slice(-1900);
        }
        return {role:m.role,content};
    });
}

function chatAttachmentExcerpt(messages, question) {
    const rows = messages.filter(m=>['user','assistant'].includes(m?.role) && typeof m.text==='string' && m.text.trim())
        .map(m=>m.role==='assistant' ? {...m,text:readableChatReferences(m.text)} : m);
    const format = (role,text) => (role==='user' ? 'Writer: ' : 'Assistant: ')+text;
    if (rows.reduce((size,m)=>size+m.text.length+14,0) <= 16000) return rows.map(m=>format(m.role,m.text)).join('\n');
    const selected = chatRecallTurns(rows,question);
    const perTurn = Math.floor(15400 / Math.max(1,selected.length));
    return selected.map(t=>format(t.role,t.content.length<=perTurn ? t.content : t.content.slice(0,perTurn-2)+' …')).join('\n');
}

(() => {
    const panel = el('reflection');
    const toggle = node('button', 'chat-history-toggle');
    toggle.type = 'button';
    toggle.setAttribute('aria-label', 'Chat history');
    toggle.setAttribute('aria-haspopup', 'dialog');
    toggle.dataset.tip = 'Chat history';
    toggle.innerHTML = '<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 11a9 9 0 1 1 2.6 7.4M3 5v6h6m3-4v5l3.2 1.9"/></svg>';
    panel.querySelector('.reflect-head').append(toggle);

    const dialog = node('dialog');
    dialog.id = 'chat-history';
    dialog.setAttribute('aria-labelledby','chat-history-title');
    dialog.innerHTML = '<header><h2 id="chat-history-title">Chat history</h2><button type="button" aria-label="Close chat history" data-tip="Close" aria-keyshortcuts="Escape">×</button></header><input id="chat-history-search" type="search" aria-label="Find a chat" aria-controls="saved-chat-list" placeholder="Find a chat" autocomplete="off"><div id="saved-chat-list" class="chat-history-list" role="listbox" aria-label="Saved chats"><div class="chat-history-rows" role="presentation"></div></div><p class="chat-history-empty" role="status"></p>';
    document.body.append(dialog);
    const search = el('chat-history-search'), list = dialog.querySelector('.chat-history-list');
    const empty = dialog.querySelector('.chat-history-empty');
    const rows = list.firstElementChild, visibleRows = new Map();
    const rowHeight = 36, overscan = 4;
    rows.style.setProperty('--chat-row-height',rowHeight+'px');
    const dateFormat = new Intl.DateTimeFormat(undefined,{month:'short',day:'numeric',year:'numeric'});
    let matched = [], previousThreads = null, previousFilter = '', previousExclusion = null;
    const errorBar = () => {
        const bar = node('div', 'chat-history-error'), message = node('span'), retry = node('button');
        bar.hidden = true;
        message.setAttribute('role','status');
        retry.type = 'button';
        retry.textContent = 'Retry';
        retry.onclick = () => problem?.retry();
        bar.append(message, retry);
        return bar;
    };
    const inlineError = errorBar(), pickerError = errorBar();
    panel.querySelector('.reflect-head').after(inlineError);
    dialog.append(pickerError);
    const listingWarning = node('p','chat-history-empty');
    listingWarning.hidden = true;
    listingWarning.setAttribute('role','status');
    dialog.append(listingWarning);

    let owner = null, current = null, revision = 0, confirmed = 0, storedOrSubmitted = false;
    let interacted = false, started = false, restoring = false, threads = [];
    let listing = null, loading = null, saving = null, problem = null, navigation = null, timer;
    let attaching = false, attachmentRequest = null;
    const uuid = value => typeof value === 'string' && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(value) ? value.toLowerCase() : null;
    function error(message = '', retry = null) {
        problem = message ? {message,retry} : null;
        for (const bar of [inlineError, pickerError]) {
            bar.firstChild.textContent = message;
            bar.hidden = !message;
        }
    }
    function request(action, id, extra = {}) {
        const packet = {op:'chatHistory',action,journalId:owner,requestId:uid(),id,...extra};
        post(packet);
        return packet.requestId;
    }
    function newIdentity(id = uid(), persisted = false) {
        current = id;
        revision = confirmed = 0;
        storedOrSubmitted = persisted;
        saving = loading = navigation = null;
        clearTimeout(timer);
    }
    window.resetJournalChatHistory = () => {
        clearTimeout(timer);
        owner = current = listing = loading = saving = navigation = null;
        attaching = false;
        attachmentRequest = null;
        revision = confirmed = 0;
        storedOrSubmitted = started = interacted = false;
        threads = [];
        search.value = '';
        previousThreads = null;
        matched = [];
        visibleRows.clear();
        rows.replaceChildren();
        rows.style.height = '0px';
        empty.textContent = '';
        listingWarning.textContent = '';
        listingWarning.hidden = true;
        if (dialog.open) dialog.close();
        error();
    };
    function begin() {
        if (!journalId) return false;
        if (owner !== journalId) {
            window.resetJournalChatHistory();
            owner = journalId;
            newIdentity();
        }
        return true;
    }
    function restore(record) {
        restoring = true;
        try { window.restoreChatHistoryRecord(record); }
        finally { restoring = false; }
    }
    function record() {
        if (!current || owner !== journalId || confirmed === revision) return null;
        const state = window.captureChatHistoryRecord?.();
        if (!state) return null;
        const attachments = state.savedChats?.length || state.passages?.length || state.includedEntries?.length ||
            ['entry','journal','related'].includes(state.scope);
        if (!state.messages?.length && !state.input?.trim() && !attachments && !storedOrSubmitted) return null;
        const prompt = state.messages?.find(m => m.role === 'user')?.text || state.input ||
            state.savedChats?.[0]?.title || state.passages?.[0]?.title || 'Chat';
        const title = Array.from(prompt.slice(0,256).replace(/\s+/gu,' ').trim()).slice(0,96).join('') || 'Chat';
        return {...state,id:current,title};
    }
    window.pendingChatHistoryRecord = record;
    window.currentChatIdentity = () => current;
    window.savedJournalChatTitle = id => owner === journalId ? threads.find(t=>t.id===id)?.title : undefined;

    function navigateWhenSaved(callback) {
        clearTimeout(timer);
        navigation = callback;
        save();
    }
    function save() {
        if (saving || !current || owner !== journalId) return;
        const snapshot = record();
        if (!snapshot) {
            confirmed = revision;
            const next = navigation;
            navigation = null;
            next?.();
            return;
        }
        const requestId = request('save', current, {record:snapshot});
        storedOrSubmitted = true;
        saving = {requestId, revision, title:snapshot.title};
    }
    window.chatHistoryChanged = (background = false) => {
        if (restoring || !begin()) return;
        interacted = true;
        if (background && loading) {
            const {id} = loading;
            navigation = () => load(id);
        }
        loading = null;
        revision++;
        clearTimeout(timer);
        timer = setTimeout(save, 275);
    };
    panel.querySelector('textarea').addEventListener('input', () => { navigation = null; });
    // Native ignores normal bridge requests while its editor snapshot is frozen.
    // If closing fails, a previously posted request may never be acknowledged.
    window.resumeChatHistoryAfterFreeze = chatFailed => {
        if (!current || owner !== journalId) return;
        const waitingSave = saving, waitingList = listing, waitingLoad = loading, waitingAttachment = attachmentRequest;
        saving = listing = loading = attachmentRequest = null;
        if (chatFailed) error('This chat hasn’t been saved.', save);
        else if (waitingSave) save();
        if (!chatFailed && waitingLoad) load(waitingLoad.id);
        else if (!chatFailed && waitingList) readList(waitingList.auto && !interacted);
        if (waitingAttachment?.current === current && attaching && dialog.open) choose(waitingAttachment.id);
        render();
    };
    function focusComposer() { panel.querySelector('textarea').focus(); }
    window.newJournalChatHistory = () => {
        if (!begin()) return;
        interacted = true;
        loading = null;
        navigateWhenSaved(() => {
            newIdentity();
            restore(null);
            error();
            if (dialog.open) dialog.close();
            focusComposer();
        });
    };

    function threadSummary(id, title, updatedAt) {
        title = title || 'Chat';
        return {id,title,searchTitle:title.toLocaleLowerCase(),timestamp:Date.parse(updatedAt)};
    }
    function positionRow(button,index) {
        if (Number(button.dataset.index) === index) return;
        button.dataset.index = index;
        button.style.top = (index*rowHeight)+'px';
        button.setAttribute('aria-posinset',String(index+1));
    }
    function renderRows() {
        if (!dialog.open) return;
        const start = Math.max(0,Math.floor(list.scrollTop/rowHeight));
        const end = Math.min(matched.length, Math.ceil((list.scrollTop+list.clientHeight)/rowHeight)+overscan);
        const indices = [];
        for (let i=Math.max(0,start-overscan); i<end; i++) indices.push(i);
        // Keep the focused option mounted when the user scrolls with a trackpad.
        const focused = document.activeElement;
        const focusedIndex = rows.contains(focused) && focused.dataset.chatId ? Number(focused.dataset.index) : -1;
        if (focusedIndex >= 0 && !indices.includes(focusedIndex)) {
            if (focusedIndex < start) indices.unshift(focusedIndex);
            else indices.push(focusedIndex);
        }
        const wanted = new Set(indices.map(i=>matched[i].id));
        for (const [id,button] of visibleRows) {
            if (!wanted.has(id)) { button.remove(); visibleRows.delete(id); }
        }
        let next = null;
        for (const index of indices.reverse()) {
            const thread = matched[index];
            let button = visibleRows.get(thread.id);
            if (!button) {
                button = node('button','chat-history-item');
                button.type = 'button';
                button.dataset.chatId = thread.id;
                button.setAttribute('role','option');
                button.append(node('span'),node('time'));
                visibleRows.set(thread.id,button);
            }
            if (button.firstChild.textContent !== thread.title) button.firstChild.textContent = thread.title;
            const time = button.lastChild;
            if (!Object.is(button.timestamp,thread.timestamp)) {
                button.timestamp = thread.timestamp;
                if (Number.isFinite(thread.timestamp)) {
                    time.dateTime = new Date(thread.timestamp).toISOString();
                    time.textContent = dateFormat.format(thread.timestamp);
                } else { time.removeAttribute('datetime'); time.textContent = ''; }
            }
            positionRow(button,index);
            const tabStop = focusedIndex >= 0 ? index === focusedIndex : index === Math.min(start,matched.length-1);
            if (button.tabIndex !== (tabStop ? 0 : -1)) button.tabIndex = tabStop ? 0 : -1;
            if (button.getAttribute('aria-setsize') !== String(matched.length)) button.setAttribute('aria-setsize',String(matched.length));
            if (button.hasAttribute('aria-current') !== (thread.id === current)) {
                if (thread.id === current) button.setAttribute('aria-current','true');
                else button.removeAttribute('aria-current');
            }
            const selected = String(index === focusedIndex);
            if (button.getAttribute('aria-selected') !== selected) button.setAttribute('aria-selected',selected);
            if (button.parentElement !== rows || button.nextSibling !== next) rows.insertBefore(button,next);
            next = button;
        }
        if (focusedIndex >= 0 && rows.contains(focused) && document.activeElement !== focused) focused.focus({preventScroll:true});
    }
    function render() {
        if (!dialog.open) return;
        const filter = search.value.trim().toLocaleLowerCase(), exclusion = attaching ? current : null;
        if (previousThreads !== threads || previousFilter !== filter || previousExclusion !== exclusion) {
            matched = filter || exclusion ? threads.filter(t => t.id !== exclusion && t.searchTitle.includes(filter)) : threads;
            const focused = document.activeElement;
            const focusedIndex = focused?.dataset.chatId ? matched.findIndex(t=>t.id===focused.dataset.chatId) : -1;
            if (rows.contains(focused) && focusedIndex < 0) search.focus({preventScroll:true});
            if (previousFilter !== filter || previousExclusion !== exclusion) list.scrollTop = 0;
            if (focusedIndex >= 0) positionRow(focused,focusedIndex);
            previousThreads = threads; previousFilter = filter; previousExclusion = exclusion;
            const height = (matched.length*rowHeight)+'px';
            if (rows.style.height !== height) rows.style.height = height;
        }
        renderRows();
        const status = attachmentRequest ? 'Attaching chat…' : loading ? 'Opening chat…' : listing && !threads.length ? 'Loading chats…'
            : matched.length ? '' : filter ? 'No matching chats.' : 'No saved chats yet.';
        if (empty.textContent !== status) empty.textContent = status;
        if (empty.hidden !== !status) empty.hidden = !status;
    }
    list.addEventListener('scroll',renderRows,{passive:true});
    new ResizeObserver(renderRows).observe(list);
    rows.onclick = event => {
        const button = event.target.closest('.chat-history-item');
        if (button) choose(button.dataset.chatId);
    };
    rows.onfocusin = renderRows;
    function readList(auto) {
        listing = {requestId:request('list',current), auto};
        render();
    }
    function load(id) {
        loading = {id,requestId:request('load', id)};
        render();
    }
    function choose(id) {
        if (!begin() || !uuid(id)) return;
        interacted = true;
        if (attaching && id !== current) {
            attachmentRequest = {id, current, requestId:request('load',id)};
            render();
            return;
        }
        if (id === current) {
            loading = navigation = null;
            if (dialog.open) dialog.close();
            focusComposer();
            return;
        }
        navigateWhenSaved(() => load(id));
    }
    window.openJournalChatHistory = (explicitContext = false) => {
        if (!begin()) return;
        if (explicitContext) { interacted = true; loading = navigation = null; }
        if (!started) { started = true; readList(!interacted); }
    };
    function openPicker(forAttachment) {
        if (!begin()) return;
        interacted = true;
        loading = null;
        attachmentRequest = null;
        attaching = forAttachment;
        el('chat-history-title').textContent = attaching ? 'Attach a saved chat' : 'Chat history';
        search.value = '';
        if (!dialog.open) dialog.showModal();
        list.scrollTop = 0;
        search.focus();
        if (!listing) readList(false);
        else render();
    }
    toggle.onclick = () => openPicker(false);
    window.pickChatForContext = () => openPicker(true);
    search.oninput = render;
    function dismiss() {
        loading = navigation = null;
        attachmentRequest = null;
        dialog.close();
    }
    dialog.addEventListener('close', () => { if (!dialog.open) { attachmentRequest = null; attaching = false; } });
    dialog.querySelector('header button').onclick = dismiss;
    dialog.addEventListener('cancel', event => { event.preventDefault(); dismiss(); });
    dialog.addEventListener('keydown', event => {
        const option = event.target.closest('.chat-history-item');
        if (event.isComposing || !matched.length || (event.target !== search && !option)) return;
        const index = option ? Number(option.dataset.index) : -1;
        const page = Math.max(1,Math.floor(list.clientHeight/rowHeight));
        let next;
        switch (event.key) {
        case 'Enter': event.preventDefault(); choose(matched[Math.max(0,index)].id); return;
        case 'ArrowDown': next = (index+1)%matched.length; break;
        case 'ArrowUp': next = index < 0 ? matched.length-1 : (index-1+matched.length)%matched.length; break;
        case 'Home': if (!option) return; next = 0; break;
        case 'End': if (!option) return; next = matched.length-1; break;
        case 'PageDown': next = Math.min(matched.length-1,Math.max(0,index)+page); break;
        case 'PageUp': next = Math.max(0,index-page); break;
        default: return;
        }
        event.preventDefault();
        const top = next*rowHeight;
        if (top < list.scrollTop) list.scrollTop = top;
        else if (top+rowHeight > list.scrollTop+list.clientHeight) list.scrollTop = top+rowHeight-list.clientHeight;
        renderRows();
        visibleRows.get(matched[next].id)?.focus({preventScroll:true});
    });

    window.receiveChatHistory = reply => {
        if (!reply || !owner || owner !== journalId || reply.journalId !== owner) return;
        const requestId = uuid(reply.requestId);
        if (!requestId) return;
        if (reply.action === 'list' && requestId === uuid(listing?.requestId)) {
            const auto = listing.auto;
            listing = null;
            if (!reply.ok || !Array.isArray(reply.threads)) {
                error('Couldn’t read chat history.', () => readList(auto && !interacted));
                render();
                return;
            }
            const skipped = Number.isSafeInteger(reply.unreadable) && reply.unreadable > 0 ? reply.unreadable : 0;
            listingWarning.textContent = skipped === 1 ? 'One saved chat could not be listed.' : skipped ? skipped+' saved chats could not be listed.' : '';
            listingWarning.hidden = !skipped;
            const seen = new Set();
            threads = [];
            for (const t of reply.threads) {
                const id = uuid(t?.id);
                if (!id || seen.has(id) || typeof t.title !== 'string') continue;
                seen.add(id);
                threads.push(threadSummary(id,t.title,t.updatedAt));
            }
            threads.sort((a,b) => (b.timestamp||0) - (a.timestamp||0));
            if (!saving && confirmed === revision) error();
            if (auto && !interacted && threads.length) load(threads[0].id);
            render();
        } else if (reply.action === 'load' && attachmentRequest?.requestId === requestId &&
                   uuid(reply.id) === attachmentRequest.id && attachmentRequest.current === current && dialog.open) {
            const {id} = attachmentRequest;
            attachmentRequest = null;
            if (!reply.ok || uuid(reply.record?.id) !== id || !Array.isArray(reply.record.messages)) {
                error('Couldn’t attach this chat.', () => choose(id));
                render();
                return;
            }
            const excerpt = chatAttachmentExcerpt(reply.record.messages, panel.querySelector('textarea').value);
            if (!excerpt || !window.addSavedChatSource?.({id, title:reply.record.title || 'Chat', excerpt})) {
                empty.hidden = false;
                empty.textContent = excerpt ? 'This chat could not be added.' : 'This chat has no messages to attach.';
                return;
            }
            dialog.close();
            focusComposer();
        } else if (reply.action === 'load' && requestId === uuid(loading?.requestId) && uuid(reply.id) === loading.id) {
            const {id} = loading;
            loading = null;
            if (!reply.ok || uuid(reply.record?.id) !== id || !Array.isArray(reply.record.messages)) {
                error('Couldn’t open this chat.', () => choose(id));
                render();
                return;
            }
            newIdentity(id,true);
            restore(reply.record);
            error();
            if (dialog.open) { dialog.close(); focusComposer(); }
            render();
        } else if (reply.action === 'save' && requestId === uuid(saving?.requestId) && uuid(reply.id) === current) {
            const completed = saving;
            saving = null;
            if (!reply.ok) {
                const detail = typeof reply.error === 'string' ? reply.error.trim().slice(0,300) : '';
                error('This chat hasn’t been saved.'+(detail ? ' '+detail : ''), save);
                return;
            }
            confirmed = completed.revision;
            const updatedAt = Number.isFinite(Date.parse(reply.updatedAt)) ? reply.updatedAt : new Date().toISOString();
            threads = [threadSummary(current,completed.title,updatedAt),...threads.filter(t => t.id !== current)];
            error();
            render();
            save();
        }
    };
})();
