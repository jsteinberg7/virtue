'use strict';

// Keep tool identifiers in the transcript data and use plain language in the UI.
const chatToolLabels={
    list_tools:['Checking available actions','Checked available actions'],
    current_journal:['Checking the current journal','Checked the current journal'],
    list_journals:['Looking up journals','Listed journals'],
    list_entries:['Looking up entries','Listed entries'],
    journal_overview:['Checking the journal','Journal overview'],
    read_entry:['Reading','Read the entry'],
    read_entries:['Reading entries','Entry review'],
    run_js:['Analyzing entries','Entry analysis'],
    inspect_formatting:['Checking formatting','Checked formatting'],
    count_occurrences:['Counting matches','Counted matches'],
    search_journal:['Searching the journal','Searched the journal'],
    grep_journal:['Searching the journal','Searched the journal'],
    find_related:['Finding related passages','Looked for related passages'],
    review_attachments:['Reading attachments','Reviewed attachments'],
    review_journal:['Reading the journal','Reviewed the journal'],
    get_selection:['Checking the selection','Checked the selection'],
    read_selection:['Reading the selection','Read the selection'],
    link_list_passages:['Linking passages','Checked the list'],
    append_to_entry:['Adding text','Entry edit requested'],
    replace_text:['Editing text','Entry edit requested'],
    get_settings:['Checking settings','Checked settings'],
    set_setting:['Updating settings','Settings change requested'],
    list_commands:['Checking available commands','Checked available commands'],
    run_command:['Running a command','Command requested'],
    get_shortcuts:['Checking shortcuts','Checked shortcuts'],
    set_shortcut:['Updating a shortcut','Updated a shortcut'],
    reset_shortcut:['Resetting a shortcut','Reset a shortcut'],
    clear_shortcut:['Removing a shortcut','Removed a shortcut'],
    list_models:['Checking available models','Checked available models'],
    read_current_chat:['Reading this chat','Read this chat'],
    list_chats:['Looking up saved chats','Listed saved chats'],
    search_chats:['Searching saved chats','Searched saved chats'],
    read_chat:['Reading a saved chat','Read a saved chat']
};

function chatToolReceipt(name,activity,description) {
    if (name==='read_entries' && description) return description;
    const calls=activity.filter(t=>t?.tool===name);
    const completed=calls.filter(t=>!t.failed);
    const failed=calls.length>completed.length;
    const labels=new Set();
    for (const call of completed) {
        if (name==='run_js' && Number.isSafeInteger(call.entriesAnalyzed) && call.entriesAnalyzed>=0)
            labels.add('Analyzed '+call.entriesAnalyzed+(call.entriesAnalyzed===1 ? ' entry' : ' entries'));
        if (name==='read_entry' && typeof call.sourceLabel==='string') labels.add('Read '+call.sourceLabel);
        if (name==='link_list_passages' && call.changed) labels.add('Linked passages');
        if (name==='append_to_entry' || name==='replace_text') {
            if (call.changed===true) labels.add('Updated '+(call.sourceLabel || 'the entry'));
            if (call.changed===false) labels.add('No text changed');
        }
        if (name==='set_setting' && call.queued===false) labels.add('Updated settings');
        if (call.queued) labels.add('Change requested');
        if (name==='run_command' && call.commandLabel) labels.add('Ran '+call.commandLabel);
    }
    if (!labels.size && (!failed || completed.length)) labels.add(description || chatToolLabels[name]?.[1] || 'Action requested');
    if (failed) {
        const failure={run_js:'Couldn’t analyze entries',link_list_passages:'Couldn’t add links',read_entry:'Couldn’t read the entry',append_to_entry:'Couldn’t add text',
            replace_text:'Couldn’t edit the entry',set_setting:'Couldn’t update settings',run_command:'Couldn’t run the command'};
        labels.add(failure[name] || (chatToolLabels[name]?.[0] || 'Action')+' failed');
    }
    return [...labels].join(' · ');
}

// A chat already stores its messages and source links. Keep just enough of a
// tool page to distinguish the size of the result from the examples returned.
function chatToolObservation(name, args, result) {
    const observation={tool:name};
    if (name==='run_js') {
        if (result?.error || result?.failed || !Number.isSafeInteger(result?.entriesAnalyzed) || result.entriesAnalyzed<0) observation.failed=true;
        else observation.entriesAnalyzed=result.entriesAnalyzed;
        return observation;
    }
    if ((name==='link_list_passages' || name==='append_to_entry' || name==='replace_text') && !result?.error) {
        observation.changed=result?.changed;
        if (result?.changed) observation.sourceLabel=entries.find(e=>e.id===result.entryId)?.title?.trim().slice(0,80);
    }
    if (name==='set_setting' && result && Object.hasOwn(result,'requested')) observation.queued=false;
    if ((name==='set_setting' || name==='run_command') && result?.queued) observation.queued=true;
    if (name==='run_command' && result?.invoked) observation.commandLabel=shortcutDefinitions.get(result.id)?.label;
    if (name==='read_entry' && !result?.error) {
        const title=result?.title?.trim().slice(0,80);
        const date=validEntryDate(result?.date) && fmt(result.date,{month:'short',day:'numeric',year:'numeric'});
        observation.sourceLabel=[title,date].filter(Boolean).join(' · ') || 'the open entry';
    }
    for (const key of ['query','kind','scope','offset','limit']) {
        if (typeof args[key]==='string') observation[key]=args[key].slice(0,120);
        else if (Number.isSafeInteger(args[key])) observation[key]=args[key];
    }
    for (const key of ['entriesScanned','entriesReviewed','journalTotal','total','nextOffset']) {
        if (Number.isSafeInteger(result?.[key]) || (key==='nextOffset' && result?.[key]===null))
            observation[key]=result[key];
    }
    if (name==='read_entries') {
        observation.count=args.count;
        observation.order=result?.order ?? args.order ?? 'newest';
        observation.offset=result?.offset ?? args.offset ?? 0;
    }
    if (name==='list_entries' && Array.isArray(result?.items)) {
        // Store the resolved order, even if the user later reverses the sidebar.
        observation.order=result.order;
        observation.offset=args.offset ?? 0;
        observation.returned=result.items.length;
        const dates=result.items.map(e=>validEntryDate(e.date)).filter(Boolean);
        observation.firstDate=dates[0];
        observation.lastDate=dates.at(-1);
        observation.undated=result.items.length-dates.length;
    }
    if (name==='grep_journal' && Array.isArray(result?.matches)) {
        // A follow-up can resume the exact search without storing the excerpts.
        const {pattern,literal,caseSensitive,entryId,from,to}=args;
        Object.assign(observation,{pattern,literal,caseSensitive,entryId,from,to,
            matchedEntries:result.matchedEntries,returned:result.matches.length});
    }
    if (result?.error) observation.failed=true;
    if (Array.isArray(result?.findings)) {
        observation.returned=result.findings.length;
        if (result.overview) {
            observation.verifiedExamples=result.overview.items;
            observation.partialOverview=result.overview.partial;
        } else {
            observation.pageExamples=result.findings.slice(0,4).map(f=>({
                kind:f.kind, sourceEntryDate:f.date, heading:f.candidateTitle || undefined
            }));
        }
        if (result.countsByKind) observation.countsByKind=result.countsByKind;
    }
    return observation;
}

function chatTurnToolActivity(message) {
    if (message.toolActivity?.length) return message.toolActivity;
    // Older transcripts kept a receipt and a few links but not call arguments.
    return (message.tools || []).map(tool=>{
        if (tool!=='inspect_formatting' || !message.audit) return {tool};
        const audit={tool,entriesScanned:message.audit.entries,total:message.audit.findings,partialOverview:true,
            note:'This older chat saved a sample. Call inspect_formatting for any additional headings or dates.'};
        if (message.tools.length===1 && message.references?.length)
            audit.savedExamples=message.references.slice(0,3).map(r=>r.excerpt?.slice(0,100));
        return audit;
    });
}

function recentChatToolActivity(messages) {
    const recent=[], encoder=new TextEncoder();
    let budget=2400;
    let previousReplies=0;
    for (let i=messages.length-1;i>=0 && previousReplies<12;i--) {
        const message=messages[i];
        if (message.role!=='assistant') continue;
        previousReplies++;
        const calls=chatTurnToolActivity(message);
        if (calls.length || previousReplies===1) {
            const tools=calls.map(call=>{
                let compact=call;
                let bytes=encoder.encode(JSON.stringify(compact)).length;
                if (bytes>budget && call.verifiedExamples?.length) {
                    compact={...call,verifiedExamples:[...call.verifiedExamples],partialOverview:true};
                    while (compact.verifiedExamples.length && bytes>budget) {
                        compact.verifiedExamples.pop();
                        bytes=encoder.encode(JSON.stringify(compact)).length;
                    }
                }
                if (bytes<=budget) { budget-=bytes; return compact; }
                const {tool,failed,order,offset,entriesScanned,entriesReviewed,total,journalTotal,returned,nextOffset}=call;
                return {tool,failed,order,offset,entriesScanned,entriesReviewed,total,journalTotal,returned,nextOffset};
            });
            const entry={repliesAgo:previousReplies,tools};
            if (Array.isArray(message.toolActivity) && (message.toolActivity.length || !message.tools?.length)) {
                entry.executedCalls=message.toolActivity.length;
                const pages=message.toolActivity.filter(call=>call.tool==='inspect_formatting' && !call.failed);
                if (pages.length) entry.formattingPagesRead=pages.map(call=>({offset:call.offset ?? 0,returned:call.returned}));
            }
            recent.push(entry);
            if (recent.length===3) break;
        }
    }
    return recent.some(r=>r.tools.length) ? recent : undefined;
}
