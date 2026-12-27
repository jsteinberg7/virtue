'use strict';

(() => {
    const string = description => ({type:'string',description});
    const number = (description,minimum=0) => ({type:'integer',minimum,description});
    const entryId = string('Entry ID returned by list_entries or journal_overview.'), commandId = string('Command ID returned by list_commands.');
    const offset = number('Number of results to skip.'), limit=number('Maximum results, between 1 and 100.',1);
    const findingKinds = ['date_title_body_heading','body_date_heading','empty_paragraph_run','oversized_title'];
    const id = string('Saved chat ID returned by list_chats.');
    const tool = (name,description,properties={},required=[]) => ({name,description,
        parameters:{type:'object',properties,required,additionalProperties:false}});
    const settings=['appearance','zoom','timelineOrder','paragraphIndent','minimap','wordCount','pageCount',
        'wpm','countScope','songPlayers','photoSuggestions','automaticBackups','localAgent','touchID'];
    const sensitiveToggles=new Map([['touchID',['touch-id-disable','touch-id-enable']],
        ['localAgent',['local-agent-off','local-agent-on']],['automaticBackups',['automatic-backups-off','automatic-backups-on']]]);
    const sensitiveCommands=new Set(['storage-change-password','storage-lock','storage-protect','storage-backup','storage-restore',
        'automatic-backups-retry','automatic-backups-repair','automatic-backups-reveal',
        ...Array.from(sensitiveToggles.values()).flat()]);
    const catalog = [
        tool('list_tools','List available journal tools and their parameters.'),
        tool('current_journal','Identify the active journal and selected entry.'),
        tool('list_journals','List journal names and IDs in this library.'),
        tool('list_entries','List entry IDs, dates and titles in the active journal. Entries without a valid date come last.',{
            order:{...string('Use newest for recent entries, oldest for earliest, or editor for the visible order. Defaults to newest in chat and editor in the CLI.'),enum:['newest','oldest','editor']},
            offset,limit}),
        tool('journal_overview','Get the journal’s date range, entry count, and sample of dated titles across years without a search term. Use read_entry on selected IDs to investigate their writing.',{
            limit:{...number('Maximum sampled titles, default 8.',1),maximum:16}}),
        tool('read_entry','Read the requested or open entry with {}. A title or "previous" also works. For another entry, use its exact ID from list_entries. Includes writing and media names.',{
            entryId:string('Omit for the writing target or open entry. Use a unique title, previous, or an exact ID.'),offset:number('Character offset across text blocks, excluding the title.'),limit:number('Maximum UTF-16 characters across text blocks, up to 64,000.',1),
            includeFormatting:{type:'boolean',description:'Include paragraph indices, blank paragraph counts and locations of bold, italic, links and soft breaks.'}}),
        tool('read_entries','Answer a question about the last or first N entries in the active journal. Request the full count in one call. Long selections are read in batches automatically.',{
            count:number('Number of entries to read.',1),question:string('The question to answer from these entries.'),
            order:{...string('Use newest for the last entries (default) or oldest for the first. Undated entries come last.'),enum:['newest','oldest']},
            offset},['count','question']),
        tool('run_js','Calculate custom statistics on writing in the active journal. The read-only entries array is oldest first, undated last. Each entry has title, date (YYYY-MM-DD or empty), text (body joined by newlines), and blocks of {text, bulletDepth}. No media or attachments. Return a small JSON value.',{
            code:string('Synchronous JavaScript function body up to 16 KiB. No app, files or network. Example: return entries.map(e => e.blocks.length)'),
            scope:{...string('Defaults to current at send time. Use selection for attached highlights only, entry for a unique title, journal for a date range or all entries.'),enum:['current','previous','journal','selection','entry']},
            title:string('Exact unique title, required for entry only.'),
            from:string('First date, inclusive (YYYY-MM-DD), journal only.'),
            to:string('Last date, inclusive (YYYY-MM-DD), journal only.')},['code']),
        tool('inspect_formatting','Check every entry for long titles, headings in the body, and empty paragraph runs. countsByKind counts all findings even with limit 1. Use kind for similar cases and nextOffset for the next page of matching findings.',{
            kind:{...string('Optional issue type to list.'),enum:findingKinds},offset,limit}),
        tool('count_occurrences','Count how many times a word or phrase occurs in journal writing. Returns the exact total with no snippets.',{
            query:string('The literal word or phrase to count.'),scope:{...string('Choose journal, entry, selection, or attached. Defaults to attached writing in chat, otherwise journal.'),enum:['journal','entry','selection','attached']},
            entryId:string('Optional ID for an entry count. Omit to use the open entry.'),
            wholeWord:{type:'boolean',description:'Defaults to true. Use false to count partial-word matches.'}},['query']),
        tool('search_journal','Find literal, case-insensitive matches in titles and paragraphs. total counts every occurrence, including results beyond the current page. Results include snippets and UTF-16 offsets.',{
            query:string('Text to find.'),wholeWord:{type:'boolean',description:'Match only whole words or phrases. Defaults to substring matching.'},offset,limit},['query']),
        tool('grep_journal','Search titles and paragraphs in the active journal by RE2 regular expression or literal text. Returns exact occurrence counts, excerpts, dates, paragraph numbers (0 for title) and UTF-16 offsets. Use nextOffset for more.',{
            pattern:string('RE2 expression, up to 512 characters. No surrounding slashes, lookarounds or backreferences.'),
            literal:{type:'boolean',description:'Treat pattern as plain text.'},
            caseSensitive:{type:'boolean',description:'Respect case. Defaults to false.'},
            scope:{...string('Which text to search. Defaults to all.'),enum:['all','title','body']},
            entryId,from:string('First date, inclusive (YYYY-MM-DD).'),to:string('Last date, inclusive (YYYY-MM-DD).'),
            offset,limit},['pattern']),
        tool('find_related','Rank passages in other entries by relevance to an anchor entry and question. Uses current editor text and local journal search.',{
            entryId,question:string('Question to compare against other entries.'),limit:{...number('Maximum passages, default 6.',1),maximum:12}},['entryId','question']),
        tool('review_attachments','Read the writing or saved chats explicitly attached to this conversation to answer a question about them. Can review very long attached documents.',{
            question:string('The question to investigate in the attached writing.')},['question']),
        tool('review_journal','Answer a question using the writing in every entry of the active journal. The selected local model reads long journals in batches and combines its findings.',{
            question:string('The question to investigate across the whole journal.')},['question']),
        tool('get_selection','Identify the selected journal ranges by entry, block and UTF-16 offsets.'),
        tool('read_selection','Read the highlighted writing and its source ranges.'),
        tool('link_list_passages','Create live passage links for each point in a list, as one undoable edit. In chat call with {} only when requested. Outside chat provide all three fields.',{
            sourceEntryId:string('Source entry, CLI only.'),entryId:string('Destination entry, CLI only.'),count:{...number('Number of list items, CLI only.',1),maximum:100}}),
        tool('append_to_entry','Add writing to the requested entry as one undoable edit. In chat send only text. Virtue resolves the destination.',{
            entryId:string('Omit in chat. Required outside chat.'),text:string('The actual paragraph to add.')},['text']),
        tool('replace_text','Replace exact wording. Omit blockId and offset only if the wording is unique in the entry. An empty newText deletes the matching text.',{
            entryId,blockId:string('Paragraph ID, or "title" for the entry title.'),offset:number('Start in UTF-16 units within blockId.'),
            oldText:string('Exact existing text.'),newText:string('Replacement text.')},['entryId','oldText','newText']),
        tool('get_settings','Read current Virtue preferences. A null setting has not loaded yet.'),
        tool('set_setting','Change a Virtue setting. Use true or false as strings for switches. Security changes open a native prompt after your reply. Never ask for credentials or report a queued change as complete.',{
            key:{...string('Setting to change.'),enum:settings},
            value:string('true or false, appearance: system/light/dark, timelineOrder: oldest/newest, countScope: entry/journal, zoom: 75/80/90/100/110/125/150/175/200.')
        },['key','value']),
        tool('list_commands','List existing app commands, their shortcuts and current availability.',{query:string('Optional filter for name, ID or keyword.')}),
        tool('run_command','Invoke an available Virtue command. Native dialogs continue in the app. For fingerprint unlock, touch-id-enable queues Touch ID setup after the chat reply. Never ask for a password. Undo and redo use the editor’s existing history.',{id:commandId},['id']),
        tool('get_shortcuts','Read current and default keyboard shortcuts.',{id:commandId}),
        tool('set_shortcut','Set a keyboard shortcut using Virtue’s binding format.',{id:commandId,binding:string('For example Shift+Meta+L.')},['id','binding']),
        tool('reset_shortcut','Restore the default keyboard shortcut.',{id:commandId},['id']),
        tool('clear_shortcut','Remove a keyboard shortcut.',{id:commandId},['id']),
        tool('list_models','List local models available to Virtue.'),
        tool('read_current_chat','Read sent messages from the active conversation, including turns awaiting autosave. Drafts are excluded. Long messages include a truncated flag.',{offset,limit}),
        tool('list_chats','List saved chats in the active journal.'),
        tool('search_chats','Find relevant excerpts in saved chats in the active journal.',{query:string('What to look for in earlier chats.')},['query']),
        tool('read_chat','Read saved chat messages in chronological order.',{id,offset:number('Number of messages to skip.'),limit},['id'])
    ];
    const native = new Set(['read_entries','run_js','find_related','review_attachments','review_journal','set_shortcut','reset_shortcut','clear_shortcut','list_models','list_chats','search_chats','read_chat']);
    const registered = new Map(catalog.map(t=>[t.name,t]));
    function assert(condition,message) { if (!condition) throw new Error(message); }
    function validate(tool,args) {
        assert(args && typeof args==='object' && !Array.isArray(args),'Expected an object of tool arguments.');
        const {properties,required}=tool.parameters;
        for (const key of required) assert(Object.hasOwn(args,key),'Missing '+key+'.');
        for (const [key,value] of Object.entries(args)) {
            assert(Object.hasOwn(properties,key),'Unknown argument '+key+'.');
            const def=properties[key];
            const valid=def.type==='integer'
                ? Number.isSafeInteger(value) && value>=def.minimum && (def.maximum===undefined || value<=def.maximum)
                : typeof value===def.type;
            assert(valid && (!def.enum || def.enum.includes(value)),'Invalid value for '+key+'.');
        }
    }
    window.chatAgentToolCatalog = (inChat=false,local=inChat) => {
        const tools=structuredClone(inChat && local ? catalog : catalog.filter(t=>t.name!=='run_js'));
        if (inChat) {
            // The app already has an immutable request with both destinations.
            // A model retry must use the same argument-free call and receipt.
            const links=tools.find(t=>t.name==='link_list_passages');
            links.description='Create live passage links for the list requested by the writer. Use {}. Never append text instead.';
            links.parameters.properties={};
        }
        return tools;
    };
    window.validateVirtueTool = (name,args) => {
        const def=registered.get(name);
        assert(def,'Unknown tool.');
        validate(def,args);
        if (name==='run_js') {
            const {code,scope='current',title,from,to}=args;
            assert(code.length<=16*1024 && code.trim() && new TextEncoder().encode(code).length<=16*1024,'Supply up to 16 KiB of JavaScript.');
            assert(scope==='entry' ? title?.trim() : title===undefined,'Supply a title only for the entry scope.');
            assert(scope==='journal' || (from===undefined && to===undefined),'Use dates only with the journal scope.');
            assert([from,to].every(d=>d===undefined || validEntryDate(d)) && (!from || !to || from<=to),
                'Use a valid date range in YYYY-MM-DD format.');
        }
    };
    const chatCalls = new Map();
    const activeGreps = new Set();
    window.chatAgentCallIsCurrent = (callId,requestId,expectedJournal) => {
        const call=chatCalls.get(callId);
        return Boolean(call) && call.requestId===requestId && call.journalId===expectedJournal && journalId===expectedJournal &&
            !journalChangePending && window.isCurrentChatAgentTurn?.(requestId)===true;
    };
    window.cancelChatAgentTools = requestId => {
        for (const task of activeGreps) if (requestId===undefined || task.requestId===requestId) task.cancel();
        for (const [id,call] of chatCalls) if (requestId===undefined || call.requestId===requestId) {
            chatCalls.delete(id);
            call.reject(new Error('The chat request ended.'));
        }
    };
    window.addEventListener('pagehide',()=>window.cancelChatAgentTools());
    window.chatAgentToolResult = (callId,requestId,expectedJournal,reply) => {
        const call=chatCalls.get(callId);
        if (!call || call.requestId!==requestId || call.journalId!==expectedJournal) return;
        const current=window.chatAgentCallIsCurrent(callId,requestId,expectedJournal);
        chatCalls.delete(callId);
        if (!current) call.reject(new Error('The chat request ended.'));
        else if (reply?.ok===true) call.resolve(reply.result);
        else call.reject(Object.assign(new Error(reply?.error?.message || 'Virtue could not run this tool.'),{code:reply?.error?.code}));
    };
    window.runChatAgentTool = async (name,args,expectedJournal,requestId) => {
        assert(typeof requestId==='string' && /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(requestId) &&
            expectedJournal && journalId===expectedJournal && !journalChangePending &&
            window.isCurrentChatAgentTurn?.(requestId)===true,'The chat request ended.');
        window.validateVirtueTool(name,args);
        const callId=uid();
        return new Promise((resolve,reject) => {
            chatCalls.set(callId,{journalId:expectedJournal,requestId,resolve,reject});
            try { post({op:'chatAgentTool',name,args,journalId:expectedJournal,requestId,callId}); }
            catch (error) { chatCalls.delete(callId); reject(error); }
        });
    };
    const titleKey=text=>(text || '').normalize('NFC').trim().replace(/\s+/g,' ').toLowerCase();
    // Resolve once at send time, then verify the same destination before editing.
    // Never substitute the open entry for an unknown or duplicate name.
    window.chatWritingDestination = (question,fallback) => {
        const named=question.match(/\b(?:in|into|to|of)\s+(?:(?:my|the)\s+)?(?:entry(?:\s+(?:named|titled|called|with (?:the )?id))?\s+|(?=["“‘']))(?:["“‘']([^"”’']+)["”’']|([\p{L}\p{N}_-]+(?: [\p{L}\p{N}_-]+)*?)(?=\s*[:.!?]|$))/iu);
        const before=question.match(/\b(?:as part of|in|into|to|of)\s+(?:(?:my|the)\s+)?([^\n:]{1,150}?)\s+entry\b/iu);
        const title=titleKey(named?.[1] || named?.[2] || before?.[1]?.replace(/^["“‘']|["”’']$/gu,''));
        if (!title || /^(?:this|current|open|active|selected|journal|this journal)$/.test(title)) return {entryId:fallback};
        const matches=journalEntries().filter(e=>titleKey(e.title)===title || e.id.toLowerCase()===title);
        return {entryId:matches.length===1 ? matches[0].id : null,named:true};
    };
    window.checkChatAgentTarget = (tool,args,requestId,question,draftTarget='') => {
        if (tool!=='append_to_entry' && tool!=='replace_text') return args;
        const target=window.chatAgentWriteTarget?.(requestId);
        const resolved=chatWritingDestination(question,target?.entryId);
        const expected=resolved.entryId;
        assert(expected && (!target?.bound || target.entryId===expected),'Choose the entry by title and date before editing.');
        const entryAtSend=selectedEntry(expected);
        if (draftTarget) {
            const valid=draftTarget==='this' ? expected===window.chatCountContext(requestId)?.currentEntry :
                resolved.named && titleKey(entryAtSend.title)===titleKey(draftTarget);
            assert(valid,'The requested entry could not be identified. Choose it by title and date.');
        }
        const supplied=args.entryId;
        assert(!supplied || supplied===expected || titleKey(supplied)===titleKey(entryAtSend.title) ||
            (['current','open'].includes(supplied) && expected===window.chatCountContext(requestId)?.currentEntry),
            'This edit targets a different entry than the current request.');
        args={...args,entryId:expected};
        if (tool!=='replace_text') return args;
        const segments=target?.entryId===expected ? target.segments || [] : [];
        if (!segments.length) {
            assert(args.oldText && question.includes(args.oldText),'Select the passage or include the exact wording you want to replace.');
            return args;
        }
        const entry=selectedEntry(expected);
        const matches=[];
        for (const field of fields(entry)) {
            if (args.blockId!==undefined && field.id!==args.blockId) continue;
            const at=args.offset ?? field.text.indexOf(args.oldText);
            if (at>=0 && field.text.slice(at,at+args.oldText.length)===args.oldText) matches.push({field,at});
        }
        assert(matches.length===1 && segments.some(s=>s.fieldId===matches[0].field.id && matches[0].at>=s.start &&
            matches[0].at+args.oldText.length<=s.end && matches[0].field.text.slice(s.start,s.end)===s.raw),
            'The replacement must be inside the selected writing.');
        return args;
    };
    window.dispatchVirtueTool = (name,args,expectedJournal,requestId,callId,question,draftTarget) => {
        assert(journalId===expectedJournal && !journalChangePending,'The tool request is no longer current.');
        if (callId) assert(window.chatAgentCallIsCurrent(callId,requestId,expectedJournal),'The chat request ended.');
        if (name==='run_js') assert(callId && window.isLocalChatAgentTurn(requestId),'Use a local in-app chat for this tool.');
        window.validateVirtueTool(name,args);
        if (name==='link_list_passages') {
            checkEditor();
            const plan=callId ? window.chatLinkPlan(requestId,question) :
                {source:selectedEntry(args.sourceEntryId),destination:selectedEntry(args.entryId),count:args.count};
            assert(plan && (!callId || !Object.keys(args).length) && Number.isSafeInteger(plan.count),
                'Ask to link a specific list to the open entry.');
            const current=()=>journalId===expectedJournal && (!callId || window.chatAgentCallIsCurrent(callId,requestId,expectedJournal));
            return linkJournalList(plan,current).then(result=>({result}));
        }
        if (callId) args=window.checkChatAgentTarget(name,args,requestId,question,draftTarget);
        if (native.has(name)) return {native:true};
        const result=window.performVirtueTool(name,args,requestId || undefined);
        if (name==='grep_journal') return result.then(value=>({result:value}));
        if (name==='append_to_entry' || name==='replace_text') flushJournalSave();
        return {result};
    };
    const journalEntries = () => emptyJournalDraft ? [] : entries;
    function selectedEntry(id) {
        const entry=journalEntries().find(e=>e.id===id);
        assert(entry,'That entry is unavailable in the current journal.');
        return entry;
    }
    const heading = e => ({id:e.id,title:e.title || '',date:e.date || ''});
    const weekday='(?:Mon(?:day)?|Tue(?:sday)?|Wed(?:nesday)?|Thu(?:rsday)?|Fri(?:day)?|Sat(?:urday)?|Sun(?:day)?)';
    const monthName='(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\\.?';
    const dateOnlyTitle=new RegExp('^(?:'+weekday+',?\\s+)?(?:\\d{4}(?:-\\d{1,2}){0,2}|\\d{1,2}[/-]\\d{1,2}(?:[/-]\\d{2,4})?|'+
        monthName+'(?:\\s+\\d{1,4}(?:st|nd|rd|th)?(?:,?\\s+\\d{4})?)?|\\d{1,2}\\s+'+monthName+'(?:\\s+\\d{4})?|'+weekday+
        ')(?:,?\\s+(?:at\\s+)?\\d{1,2}:\\d{2}(?::\\d{2})?\\s*(?:am|pm)?)?[:.]?$','i');
    const placeholderTitle=/^(?:untitled(?: entry)?|(?:new |daily |journal )?entry|(?:daily )?journal|free[ -]?writ(?:e|ing))(?:\s*#?\d+)?\s*[:.]?$/i;
    function journalOverview({limit=8}) {
        const source=journalEntries(), byYear=new Map();
        let earliest=null, latest=null, datedEntries=0, eligibleEntries=0;
        for (const {id,date,title} of source) {
            if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) continue;
            const time=Date.parse(date+'T00:00:00Z');
            if (!Number.isFinite(time) || new Date(time).toISOString().slice(0,10)!==date) continue;
            datedEntries++;
            if (earliest===null || date<earliest) earliest=date;
            if (latest===null || date>latest) latest=date;
            const text=typeof title==='string' ? title.trim().replace(/\s+/g,' ') : '';
            if (!text || !id || placeholderTitle.test(text) || dateOnlyTitle.test(text)) continue;
            eligibleEntries++;
            const year=date.slice(0,4);
            if (!byYear.has(year)) byYear.set(year,[]);
            byYear.get(year).push({id,date,time,title:text});
        }
        let years=[...byYear.keys()].sort();
        if (years.length>limit) {
            const selected=new Set(), first=Number(years[0]), span=Number(years.at(-1))-first;
            for (let i=0;i<limit;i++) {
                const target=first+span*(limit===1 ? 0.5 : i/(limit-1));
                let nearest, distance=Infinity;
                for (const year of years) {
                    const gap=Math.abs(Number(year)-target);
                    if (gap<distance && !selected.has(year)) { nearest=year; distance=gap; }
                }
                selected.add(nearest);
            }
            years=[...selected].sort();
        }
        const titles=[], seen=new Set();
        for (let i=0;i<years.length;i++) {
            // Share the title budget across years. A recent year with daily entries
            // gets the same weight as an earlier year with occasional entries.
            const rows=byYear.get(years[i]).sort((a,b)=>a.time-b.time || (a.id<b.id ? -1 : a.id>b.id ? 1 : 0));
            const count=Math.min(rows.length,Math.round((i+1)*limit/years.length)-Math.round(i*limit/years.length));
            for (let j=0;j<count;j++) {
                const fraction=count===1 ? 0.5 : j/(count-1);
                const target=rows[0].time+fraction*(rows.at(-1).time-rows[0].time);
                let best, distance=Infinity;
                for (const row of rows) {
                    const gap=Math.abs(row.time-target);
                    if (gap<distance && !seen.has(row.title.toLowerCase())) { best=row; distance=gap; }
                }
                if (!best) break;
                seen.add(best.title.toLowerCase());
                const title=best.title.length<=120 ? best.title : best.title.slice(0,119).replace(/[\uD800-\uDBFF]$/u,'')+'…';
                titles.push({entryId:best.id,date:best.date,title});
            }
        }
        titles.sort((a,b)=>a.date.localeCompare(b.date) || a.entryId.localeCompare(b.entryId));
        return {journalId,asOf:new Date().toISOString(),totalEntries:source.length,datedEntries,dateRange:{earliest,latest},
            eligibleEntries,titles,coverage:'Counts cover the current journal. The date range covers valid entry dates. Examples sample distinct titles across years, omitting placeholders and date-only titles. No entry bodies were read.'};
    }
    function* fields(source) {
        if (typeof source==='string') {
            yield {text:source};
            return;
        }
        yield {id:'title',text:source.title || ''};
        if (Array.isArray(source.blocks)) {
            for (const block of source.blocks) if (block.type==='text') yield {id:block.id,text:block.text || ''};
        } else if (source.text) yield {text:source.text};
    }
    function literalMatcher(query,wholeWord) {
        assert(typeof query==='string' && query.trim() && query.length<=4096,'Use between 1 and 4,096 characters to search.');
        const literal=Array.from(query,ch=>'\\^$.*+?()[]{}|'.includes(ch) ? '\\'+ch : ch).join('');
        const word='[\\p{L}\\p{M}\\p{N}\\p{Pc}]';
        return new RegExp(wholeWord ? '(?<!'+word+')'+literal+'(?!'+word+')' : literal,'giu');
    }
    window.countJournalOccurrences = (query,sources,{wholeWord=true}={}) => {
        const re=literalMatcher(query,wholeWord);
        let total=0;
        for (const source of sources) for (const field of fields(source)) {
            re.lastIndex=0;
            while (re.test(field.text)) total++;
        }
        return total;
    }
    function entriesInOrder(order) {
        return emptyJournalDraft ? [] : order===getTimelineOrder() ? displayedEntries : orderedTimelineEntries(entries,order);
    }
    function listEntries({order,offset=0,limit=50},chatRequestId) {
        assert(limit<=100,'Use a limit of 100 or fewer.');
        order ??= chatRequestId ? 'newest' : 'editor';
        if (order==='editor') order=getTimelineOrder();
        const rows=entriesInOrder(order);
        const items=rows.slice(offset,offset+limit).map(heading);
        return {journalId,order,items,total:rows.length,nextOffset:offset+limit<rows.length ? offset+limit : null};
    }
    window.chatReadEntries = args => {
        window.validateVirtueTool('read_entries',args);
        const {count,question,order='newest',offset=0}=args;
        assert(question.trim(),'Supply a question.');
        const rows=entriesInOrder(order);
        const sources=rows.slice(offset,offset+count).map(chatEntrySource);
        return {scope:'journal',sources,chatExcerpts:[],total:rows.length,offset,order};
    };
    // Never fall back to the live WebKit selection or to the whole entry.
    function sandboxSelection(requestId) {
        const ranges=window.chatAgentSelectionRanges(requestId);
        assert(ranges.length,'Attach the highlighted writing to this message.');
        const selected=new Map();
        for (const range of ranges) {
            if (!selected.has(range.entryId)) selected.set(range.entryId,[]);
            selected.get(range.entryId).push(range);
        }
        const sources=entriesInOrder('oldest').filter(e=>selected.has(e.id));
        assert(sources.length===selected.size,'A selected entry is unavailable.');
        return sources.map(e=>{
            const fields=new Map([['title',{index:-1,text:e.title || ''}]]);
            for (const [index,b] of e.blocks.entries()) if (b.type==='text')
                fields.set(b.id,{index,text:b.text || '',bulletDepth:bulletDepth(b)});
            const parts=selected.get(e.id).map(({blockId,start,end,text})=>{
                const field=fields.get(blockId);
                assert(field && Number.isSafeInteger(start) && Number.isSafeInteger(end) && start>=0 &&
                    end>start && end<=field.text.length && field.text.slice(start,end)===text,
                    'The selection changed. Select the writing again.');
                return {type:'text',text,bulletDepth:field.bulletDepth,index:field.index,start,end};
            }).sort((a,b)=>a.index-b.index || a.start-b.start);
            assert(parts.every((p,i)=>!i || p.index!==parts[i-1].index || p.start>=parts[i-1].end),
                'Use non-overlapping selections.');
            return {title:'',date:e.date,blocks:parts};
        });
    }
    // Only project data here. The native sandbox runs the code separately.
    window.chatSandboxEntries = (requestId,args) => {
        assert(journalId && !journalChangePending && window.isLocalChatAgentTurn(requestId),'The chat request ended.');
        window.validateVirtueTool('run_js',args);
        const {scope='current',title,from,to}=args;
        const context=window.chatCountContext(requestId);
        assert(context,'The chat request ended.');
        let source;
        if (scope==='journal') {
            source=entriesInOrder('oldest');
            if (from || to) source=source.filter(e=>validEntryDate(e.date) && (!from || e.date>=from) && (!to || e.date<=to));
        } else if (scope==='entry') {
            const key=titleKey(title);
            source=journalEntries().filter(e=>titleKey(e.title)===key);
            assert(source.length===1,'Choose a unique entry title in this journal.');
        } else if (scope==='selection') {
            source=sandboxSelection(requestId);
        } else {
            const open=selectedEntry(context.currentEntry);
            const entry=scope==='previous' ? previousJournalEntry(open) : open;
            assert(entry,'No earlier dated entry was found.');
            source=[entry];
        }
        const encoder=new TextEncoder(), sizeError='The writing exceeds 8 MiB. Narrow the scope or date range.';
        let remaining=8*1024*1024-2; // JSON array brackets
        return source.map((e,index)=>{
            const blocks=[];
            const title=typeof e.title==='string' ? e.title : '';
            let length=title.length;
            for (const b of e.blocks) if (b.type==='text') {
                const text=b.text ?? '';
                assert(typeof text==='string','Invalid text block.');
                length+=2*text.length+27; // Lower bound for text twice and {"text":"","bulletDepth":0}
                assert(length<=remaining,sizeError);
                blocks.push({text,bulletDepth:bulletDepth(b)});
            }
            const row={title,date:validEntryDate(e.date),text:blocks.map(b=>b.text).join('\n'),blocks};
            remaining-=encoder.encode(JSON.stringify(row)).length+(index ? 1 : 0);
            assert(remaining>=0,sizeError);
            return row;
        });
    };
    const datePrefix=/^(?:(?:Mon(?:day)?|Tue(?:sday)?|Wed(?:nesday)?|Thu(?:rsday)?|Fri(?:day)?|Sat(?:urday)?|Sun(?:day)?),?\s+)?(\d{1,2}\/\d{1,2}\/\d{4}|\d{4}-\d{1,2}-\d{1,2}|(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:tember)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\.?\s+\d{1,2}(?:st|nd|rd|th)?,?\s+\d{4})(?=$|\s|:)/i;
    function datedLine(line) {
        const match=datePrefix.exec(line);
        if (!match) return null;
        const raw=match[1], digits=raw.match(/\d+/g).map(Number);
        let year,month,day;
        if (raw.includes('/')) [month,day,year]=digits;
        else if (raw.includes('-')) [year,month,day]=digits;
        else {
            [day,year]=digits;
            month=['jan','feb','mar','apr','may','jun','jul','aug','sep','oct','nov','dec'].indexOf(raw.slice(0,3).toLowerCase())+1;
        }
        if (month<1 || month>12 || day<1 || day>new Date(Date.UTC(year,month,0)).getUTCDate()) return null;
        const suffix=line.slice(match[0].length);
        if (!suffix.trim() || /^\s*:\s*$/.test(suffix)) return {date:match[0],rest:''};
        const split=/^\s*(?::\s*|[-–—]\s+)(.+)$/.exec(suffix);
        return split ? {date:match[0],rest:split[1]} : null;
    }
    function possibleHeading(line) {
        const colon=line.indexOf(':');
        // Prose after a short heading may share the same paragraph as the heading.
        const label=(colon<0 ? line : line.slice(0,colon)).trim();
        if (!label || label.length>80 || !/^\p{Lu}/u.test(label) ||
            /[^\p{L}\p{M}\p{N}\s'’&-]/u.test(label) ||
            /^(?:I|We|He|She|They|You|It|My|This|That)\s/i.test(label)) return '';
        const words=label.split(/\s+/);
        if (words.length>8) return '';
        const titleCase=words.every((w,i)=>/^\p{Lu}|^\d/u.test(w) ||
            (i>0 && /^(?:a|an|and|as|at|by|for|from|in|of|on|or|the|to|with)$/.test(w)));
        return titleCase || (colon>=0 && words.length<=4) ? label : '';
    }
    // A manual review can include fragments and yearless dates without inferring
    // a year or turning a tentative match into an entry.
    const cutOffWeekday = new RegExp('^'+weekday+',$','i');
    const headingClock = /,?\s+(?:at\s+)?(?:\d{1,2}:[0-5]\d(?::[0-5]\d)?(?:\s*[ap]\.?m\.?)?|(?:0?[1-9]|1[0-2])\s*[ap]\.?m\.?)$/i;
    function reviewDateLine(line) {
        if (line.length>190) return false;
        const open=line.lastIndexOf('(');
        if (open<0 && !/\d/.test(line)) return false;
        const date=line.slice(open+1).trim().replace(/:$/,'').trimEnd();
        if (open>=0) {
            const title=line.slice(0,open).trim();
            if (!title || title.length>120 || !/^\p{Lu}/u.test(title)) return false;
            if (cutOffWeekday.test(date)) return true;
            if (!date.endsWith(')')) return false;
        }
        const stamp=(open<0 ? date : date.slice(0,-1).trim()).replace(headingClock,'');
        if (datedLine(stamp)?.rest==='') return true;
        // Use a leap year only for calendar validation. Require a weekday or
        // explicit heading punctuation before accepting a date with no year.
        return (line.endsWith(':') || /^[a-z]+,\s/i.test(stamp)) &&
            /\d(?:st|nd|rd|th)?$/i.test(stamp) && datedLine(stamp+' 2000')?.rest==='';
    }
    function* entryFormattingFindings(entry, review=false) {
        // Mirror the importer's dated-title check for journals imported before
        // it split out prose. A long title is a review suggestion, never an edit.
        const rawTitle=entry.title || '', title=rawTitle.trim();
        const titleDate=datedLine(title);
        const titleLength=/[\uD800-\uDBFF]/.test(title) ? Array.from(title).length : title.length;
        if (titleLength>120 || (/[.!?][”’"']?\s+\S/u.test(title) && title.split(/\s+/u).length>=12)) {
            yield {kind:'oversized_title',blockId:'title',start:rawTitle.length-rawTitle.trimStart().length,
                titleLength,
                observed:'The title may include text from the first paragraph.',
                excerpt:title.slice(0,120).replace(/[\uD800-\uDBFF]$/u,'')};
        }
        let first=true, dateLine=null, nonempty=false, blanks=0;
        for (const block of entry.blocks) {
            if (block.type!=='text' || block.table || block.quote || bulletDepth(block)) {
                first=false; dateLine=null; blanks=0; nonempty=true;
                continue;
            }
            const raw=block.text || '';
            if (!raw.trim()) { if (nonempty) blanks++; continue; }
            if (blanks>=3) yield {kind:'empty_paragraph_run',blockId:block.id,start:raw.length-raw.trimStart().length,emptyParagraphs:blanks,
                observed:blanks+' consecutive empty paragraphs before this block.',excerpt:raw.trim().slice(0,140)};
            blanks=0; nonempty=true;
            for (const match of raw.matchAll(/[^\r\n]+/g)) {
                const part=match[0], line=part.trim();
                if (!line) continue;
                const start=match.index+part.length-part.trimStart().length;
                if (review && reviewDateLine(line)) {
                    yield {blockId:block.id,start,kind:'body_date_heading',excerpt:line};
                    dateLine=null; first=false; continue;
                }
                const suffix=line.length<=160 && line.includes('(') && /^(.+?)\s*\((\d{1,2}\/\d{1,2}(?:\/(?:\d{2}|\d{4}))?)\)\s*(:?)$/.exec(line);
                if (suffix) {
                    const [month,day,sourceYear]=suffix[2].split('/').map(Number);
                    const year=sourceYear===undefined ? 2000 : sourceYear<69 ? sourceYear+2000 : sourceYear<100 ? sourceYear+1900 : sourceYear;
                    const candidate=possibleHeading(suffix[1].trim()+':');
                    if (candidate && (sourceYear!==undefined || suffix[3]) && month>=1 && month<=12 &&
                        day>=1 && day<=new Date(Date.UTC(year,month,0)).getUTCDate()) {
                        yield {blockId:block.id,start,kind:'body_date_heading',candidateTitle:candidate,bodyDate:suffix[2],
                            observed:'A title with a parenthesized date appears in the entry body.',excerpt:line};
                        dateLine=null; first=false; continue;
                    }
                }
                const date=datedLine(line);
                const label=(date?.rest || dateLine || (first && titleDate)) && possibleHeading(date?.rest || line);
                if (label && (date?.rest || dateLine)) {
                    yield {blockId:date?.rest ? block.id : dateLine.blockId,start:date?.rest ? start : dateLine.start,kind:'body_date_heading',candidateTitle:label,bodyDate:date?.date || dateLine.date,
                        observed:'The date '+(date?.date || dateLine.date)+' and an apparent heading are in the entry body.',
                        excerpt:(date?.rest ? line : dateLine.excerpt+'\n'+line).slice(0,140),
                        ...(!date?.rest && {anchorText:dateLine.excerpt})};
                } else if (first && titleDate && !titleDate.rest && label) {
                    yield {blockId:block.id,start,kind:'date_title_body_heading',candidateTitle:label,titleDate:titleDate.date,
                        observed:'The title contains only a date. The first body line starts with an apparent heading.',excerpt:line.slice(0,140)};
                }
                dateLine=date && !date.rest ? {date:date.date,blockId:block.id,start,excerpt:line.slice(0,140)} : null;
                first=false;
            }
        }
    }
    window.possibleJournalHeadings = () => {
        const results=[];
        for (const entry of journalEntries()) {
            for (const finding of entryFormattingFindings(entry,true)) {
                if (finding.kind==='empty_paragraph_run') continue;
                const {blockId:fieldId,start,excerpt,anchorText:raw=excerpt}=finding;
                const label=finding.kind==='oversized_title' ? 'Long title · '+finding.titleLength+' characters' : excerpt;
                results.push({entry, label, passage:{journalId,entryId:entry.id,
                    segments:[{fieldId,start,end:start+raw.length,raw}]}});
            }
        }
        return results;
    };
    function inspectFormatting(args,forModel) {
        const sources=journalEntries();
        const offset=args.offset ?? 0, limit=args.limit ?? 12;
        assert(limit<=100,'Use a limit of 100 or fewer.');
        const findings=[], countsByKind=Object.fromEntries(findingKinds.map(kind=>[kind,0]));
        const overview={kind:args.kind || 'all',items:[],partial:false,
            guidance:'The index gives distinct examples from the matching scan. Source entry dates are journal metadata. Body and title dates are printed in the writing. Cite listed examples or request another detail page.'};
        const indexed=new Set();
        const encoder=forModel ? new TextEncoder() : null;
        let total=0, journalTotal=0, bytes=0, pageFull=false;
        for (const entry of sources) {
            for (const finding of entryFormattingFindings(entry)) {
                countsByKind[finding.kind]++;
                journalTotal++;
                if (args.kind && args.kind!==finding.kind) continue;
                if (overview.items.length<8) {
                    const {kind,candidateTitle,bodyDate,titleDate,emptyParagraphs,titleLength}=finding;
                    const summary={kind,sourceEntryDate:entry.date,candidateTitle,bodyDate,titleDate,emptyParagraphs,titleLength};
                    const key=JSON.stringify(summary);
                    if (!indexed.has(key)) {
                        indexed.add(key);
                        overview.items.push(summary);
                    }
                }
                if (total++<offset || pageFull || findings.length===limit) continue;
                const item={entryId:entry.id,title:(entry.title || '').slice(0,120).replace(/[\uD800-\uDBFF]$/u,''),date:entry.date,...finding};
                // Leave room for exact totals and the cursor below the chat bridge's 11 KB limit.
                if (encoder) bytes+=encoder.encode(JSON.stringify(item)).length+1;
                if (bytes>9000 && findings.length) pageFull=true;
                else findings.push(item);
            }
        }
        overview.partial=overview.items.length<total;
        const result={journalId,entriesScanned:sources.length,journalTotal,countsByKind,total,overview,
            nextOffset:offset+findings.length<total ? offset+findings.length : null,findings};
        if (encoder) {
            // Multibyte titles and the whole-scan index share the same bridge payload.
            while (encoder.encode(JSON.stringify(result)).length>11000) {
                if (findings.length>1) {
                    findings.pop();
                    result.nextOffset=offset+findings.length;
                } else if (overview.items.length) {
                    overview.items.pop();
                    overview.partial=true;
                } else throw Error('A formatting finding is too large to send to the model.');
            }
        }
        return result;
    }

    function readEntry(args) {
        const e=selectedEntry(args.entryId), start=args.offset ?? 0, count=args.limit ?? 32000, blocks=[];
        assert(count<=64000,'Use a limit of 64,000 characters or fewer.');
        let cursor=0, blanks=0, totalBlank=0;
        for (const [index,b] of e.blocks.entries()) {
            if (b.type!=='text') { blanks=0; continue; }
            const text=b.text || '',end=cursor+text.length;
            if (end>start && cursor<start+count) {
                const from=Math.max(0,start-cursor),to=Math.min(text.length,start+count-cursor);
                const block={id:b.id,type:'text',offset:from,text:text.slice(from,to),quote:Boolean(b.quote),bulletDepth:bulletDepth(b)};
                if (args.includeFormatting) {
                    block.index=index; block.blankParagraphsBefore=blanks;
                    const runs=Array.isArray(b.runs) ? b.runs : [];
                    if (runs.length && runs.every(r=>typeof r?.text==='string') && runs.map(r=>r.text).join('')===text) {
                        const styles=[];
                        let position=0;
                        for (const run of runs) {
                            const start=Math.max(position,from);
                            position+=run.text.length;
                            const end=Math.min(position,to);
                            if (start>=end) continue;
                            const marks=['bold','italic','softBreak'].filter(key=>run[key]===true);
                            if (webLink(run.href)) marks.push('link');
                            if (marks.length) styles.push({start,end,marks});
                        }
                        if (styles.length) block.styles=styles;
                    }
                }
                blocks.push(block);
            }
            if (args.includeFormatting && !text.trim()) { blanks++; totalBlank++; } else blanks=0;
            cursor=end;
        }
        const media = [];
        for (const b of e.blocks) {
            if (b.type==='song') media.push({blockId:b.id,type:'song',name:b.title || ''});
            if (b.type==='media') for (const item of b.items || []) media.push({blockId:b.id,type:item.type,name:item.name || ''});
        }
        for (const item of e.attachments || []) media.push({type:item.type,name:item.name || item.title || ''});
        return {journalId,...heading(e),blocks,media,totalCharacters:cursor,nextOffset:start+count<cursor ? start+count : null,
            ...(args.includeFormatting ? {totalBlocks:e.blocks.length,blankParagraphs:totalBlank} : {})};
    }
    function search(args) {
        const query=args.query, start=args.offset ?? 0, count=args.limit ?? 30;
        assert(count<=100,'Use a limit of 100 or fewer.');
        const re=literalMatcher(query,args.wholeWord);
        let total=0; const matches=[];
        for (const e of journalEntries()) for (const f of fields(e)) {
            re.lastIndex=0;
            let match;
            while ((match=re.exec(f.text))) {
                if (total>=start && matches.length<count) {
                    const at=match.index, end=at+match[0].length, snippetStart=Math.max(at-80,0);
                    matches.push({entryId:e.id,title:e.title,date:e.date,blockId:f.id,offset:at,end,matched:match[0],
                        snippetStart,snippet:f.text.slice(snippetStart,end+80)});
                }
                total++;
            }
        }
        return {journalId,matches,total,nextOffset:start+count<total ? start+count : null};
    }
    function grep(args,requestId) {
        const {entryId,from,to,scope,pattern}=args;
        assert(pattern.length && pattern.length<=512,'Use a pattern of 1 to 512 characters.');
        assert((args.limit ?? 20)<=100,'Use a limit of 100 or fewer.');
        const validDate = date => /^\d{4}-\d{2}-\d{2}$/.test(date) && Number.isFinite(Date.parse(date)) &&
            new Date(date).toISOString().slice(0,10)===date;
        assert([from,to].every(d=>d===undefined || validDate(d)) && (!from || !to || from<=to),'Use a valid date range in YYYY-MM-DD format.');
        assert(activeGreps.size<4,'Wait for the current searches to finish.');
        const expected=journalId, source=entryId===undefined ? journalEntries() : [selectedEntry(entryId)];
        // Project only the requested text. No photo references, chat history,
        // link destinations or stored metadata go to the worker.
        const rows=[];
        for (const e of source) {
            if ((from || to) && (!validDate(e.date) || (from && e.date<from) || (to && e.date>to))) continue;
            const fields=[];
            if (scope!=='body') fields.push({id:'title',paragraph:0,text:e.title || ''});
            if (scope!=='title') {
                let paragraph=0;
                for (const b of e.blocks) if (b.type==='text') fields.push({id:b.id,paragraph:++paragraph,text:b.text || ''});
            }
            rows.push({...heading(e),fields});
        }
        return new Promise((resolve,reject)=>{
            const worker=window.createJournalGrepWorker();
            const task={requestId,cancel:()=>finish({error:'Search cancelled.'})};
            activeGreps.add(task);
            // Even linear-time find can rescan overlapping suffixes when
            // enumerating all matches. Never return an incomplete count.
            const timer=setTimeout(()=>finish({error:'Search timed out. Narrow the dates or simplify the pattern.'}),10000);
            function finish(result) {
                if (!activeGreps.delete(task)) return;
                clearTimeout(timer);
                worker.terminate();
                if (result.error) reject(Error(result.error));
                else if (journalId!==expected || journalChangePending) reject(Error('The active journal changed.'));
                else resolve({journalId:expected,...result});
            }
            worker.onmessage=event=>finish(event.data);
            worker.onerror=()=>finish({error:'Could not search this journal.'});
            try { worker.postMessage({...args,entries:rows,forModel:Boolean(requestId)}); }
            catch { finish({error:'Could not start the search.'}); }
        });
    }
    function countOccurrences(args,requestId) {
        const context=window.chatCountContext(requestId);
        const hasAttachments=context && (['journal','related','entry'].includes(context.mode) ||
            context.includedEntries.length || context.passages.length || context.savedChats.length);
        let scope=args.scope;
        if (!scope) scope=args.entryId ? 'entry' : requestId && hasAttachments ? 'attached' : 'journal';
        assert(!args.entryId || scope==='entry','Use entryId with the entry scope.');
        function* attachedSources() {
            if (context.mode==='journal' || context.mode==='related') yield* journalEntries();
            else if (context.mode==='entry') yield selectedEntry(context.entryId);
            else yield* chatCountSources(context.includedEntries,context.passages);
            for (const chat of context.savedChats) yield chat.excerpt;
        }
        let sources;
        switch (scope) {
        case 'journal': sources=journalEntries(); break;
        case 'entry': sources=[selectedEntry(args.entryId || context?.currentEntry || active)]; break;
        case 'selection': {
            const passages=requestId && context?.passages.length ? context.passages : chatSelection();
            assert(passages.length,'Select the writing to count.');
            sources=chatCountSources([],passages);
            break;
        }
        case 'attached':
            assert(hasAttachments,'There is no attached writing to count.');
            sources=attachedSources();
            break;
        }
        const wholeWord=args.wholeWord ?? true;
        return {journalId,scope,query:args.query,wholeWord,total:countJournalOccurrences(args.query,sources,{wholeWord})};
    }
    function currentChat(args) {
        const start=args.offset ?? 0, count=args.limit ?? 20;
        assert(count<=100,'Use a limit of 100 or fewer.');
        const messages=[];
        const transcript=window.sentChatMessages(), total=transcript.length;
        for (const msg of transcript.slice(start,start+count)) {
            let length=Math.min(4096,msg.text.length);
            if (length<msg.text.length && /[\uD800-\uDBFF]/.test(msg.text[length-1])) length--;
            const tools=msg.role==='assistant' ? chatTurnToolActivity(msg) : [];
            messages.push({role:msg.role,text:msg.text.slice(0,length),truncated:length<msg.text.length,
                ...(tools.length && {tools})});
        }
        return {journalId,id:window.currentChatIdentity?.() ?? null,messages,total,nextOffset:start+count<total ? start+count : null};
    }
    function selection(text,requestId) {
        const pinned=requestId && window.chatAgentSelectionRanges?.(requestId);
        if (pinned?.length) {
            const selectedIds=new Set(pinned.map(s=>s.entryId)), positions=new Map();
            for (const e of journalEntries()) if (selectedIds.has(e.id)) {
                positions.set(e.id,new Map([...fields(e)].map((f,index)=>[f.id,index])));
            }
            const order=new Map([...positions.keys()].map((id,index)=>[id,index]));
            const ranges=pinned.filter(s=>positions.has(s.entryId) && typeof s.blockId==='string' &&
                Number.isSafeInteger(s.start) && Number.isSafeInteger(s.end) && s.start>=0 && s.end>s.start &&
                typeof s.text==='string' && s.text.length===s.end-s.start)
                .sort((a,b)=>order.get(a.entryId)-order.get(b.entryId) ||
                    (positions.get(a.entryId).get(a.blockId) ?? Infinity)-(positions.get(b.entryId).get(b.blockId) ?? Infinity) || a.start-b.start)
                .map(s=>({
                    entryId:s.entryId,blockId:s.blockId,start:s.start,end:s.end,...(text ? {text:s.text} : {})
                }));
            return {journalId,ranges};
        }
        const result=[];
        for (const p of chatSelection()) for (const s of p.segments) {
            result.push({entryId:p.entryId,blockId:s.fieldId,start:s.start,end:s.end,...(text ? {text:s.raw} : {})});
        }
        return {journalId,ranges:result};
    }
    function checkEditor() {
        assert(!journalChangePending && !document.querySelector('dialog[open]'),'Finish the open dialog or journal switch before editing.');
    }
    function replace(args) {
        checkEditor();
        const e=selectedEntry(args.entryId);
        assert(args.oldText.length>0,'oldText must contain the exact text to replace.');
        assert(args.offset===undefined || args.blockId!==undefined,'An offset requires a blockId.');
        assert(args.newText.length<=262144,'Split larger replacements into smaller edits.');
        let found=null;
        for (const field of fields(e)) {
            if (args.blockId!==undefined && field.id!==args.blockId) continue;
            const at=args.offset ?? field.text.indexOf(args.oldText);
            if (at<0 || field.text.slice(at,at+args.oldText.length)!==args.oldText) continue;
            assert(!found && (args.offset!==undefined || field.text.indexOf(args.oldText,at+1)<0),
                'That wording appears more than once. Specify blockId and offset.');
            found={fieldId:field.id,start:at,end:at+args.oldText.length,raw:args.oldText};
        }
        assert(found,'The original text no longer matches at that location.');
        const target=chatEditTarget(e.id,[{entryId:e.id,journalId,segments:[found]}],true);
        assert(target,'The original text changed. Read the entry again.');
        const value=found.fieldId==='title' ? args.newText.replace(/[\r\n]+/g,' ') : args.newText;
        if (value!==args.oldText) {
            if (value.trim()) assert(applyChatWriting(target,value),'The editor could not apply the replacement.');
            else {
                const {positions}=chatFieldContents(target.host);
                const from=runBoundary(positions,found.start), end=runBoundary(positions,found.end);
                assert(from && end,'The selected range is unavailable.');
                target.host.focus({preventScroll:true}); getSelection().setBaseAndExtent(...from,...end);
                post({op:'structuralUndoBoundary',journalId});
                try { assert(document.execCommand(value ? 'insertText' : 'delete',false,value),'The editor could not apply the replacement.'); }
                finally { post({op:'structuralUndoBoundary',journalId}); }
            }
        }
        return {journalId,entryId:e.id,blockId:found.fieldId,offset:found.start,length:value.length,changed:value!==args.oldText};
    }
    function queueSensitiveCommand(id,chatRequestId) {
        assert(window.isCurrentChatAgentTurn(chatRequestId),'Use the in-app chat for this setting.');
        const label=shortcutDefinitions.get(id).label.replace(/…$/,'');
        return {id,queued:true,message:label+' requested. Finish any required steps in Virtue.'};
    }
    function changeSetting({key,value},chatRequestId) {
        const choices=settingChoices.get(key);
        assert((choices?.map(String) || ['true','false']).includes(value),'Unsupported value for '+key+'.');
        const parsed=key==='zoom' ? Number(value) : choices ? value : value==='true';
        if (sensitiveToggles.has(key)) return queueSensitiveCommand(sensitiveToggles.get(key)[Number(parsed)],chatRequestId);
        const requested=window.setVirtueSetting(key,parsed);
        const label={wpm:'Typing speed',wordCount:'Word count',pageCount:'Estimated page count',minimap:'Minimap',
            paragraphIndent:'First-line indentation',songPlayers:'Song players',photoSuggestions:'Photo suggestions',
            appearance:'Appearance',zoom:'Zoom',timelineOrder:'Entry order',countScope:'Count scope'}[key];
        const display=typeof requested==='boolean' ? (requested ? 'on' : 'off') : key==='zoom' ? requested+'%' :
            key==='timelineOrder' ? requested+' first' : requested;
        return {key,requested,message:label+(typeof requested==='boolean' ? ' is ' : ' is set to ')+display+'.'};
    }
    function describeCommand(id,chatRequestId,query='') {
        const definition=shortcutDefinitions.get(id);
        assert(definition,'Unknown command.');
        const command=journalCommands.find(c=>c.id===id);
        const label=command?.label || definition.label;
        if (query && ![id,label,command?.keywords].join(' ').toLowerCase().includes(query)) return null;
        const allowed=!sensitiveCommands.has(id) || window.isCurrentChatAgentTurn(chatRequestId);
        return {id,label,binding:shortcutBinding(id),
            available:allowed && !commandBlocked(id) && (nativeShortcuts.has(id) || ['save','palette','paletteAll'].includes(id) ||
                Boolean(command && (!command.available || command.available())))};
    }
    window.performVirtueTool = (name,args={},chatRequestId) => {
        window.validateVirtueTool(name,args);
        if (name==='list_tools') return {tools:window.chatAgentToolCatalog(Boolean(chatRequestId),window.isLocalChatAgentTurn(chatRequestId))};
        assert(journalId && !journalChangePending,'Wait for the journal to open.');
        if (native.has(name)) throw new Error('This tool must be invoked through Virtue’s native tool interface.');
        switch (name) {
        case 'current_journal': {
            const id = chatRequestId ? window.chatCountContext(chatRequestId)?.currentEntry : active;
            const entry = !emptyJournalDraft && entries.find(item => item.id===id);
            return {journalId,name:el('journal-label').textContent,entryId:entry?.id ?? null,
                entryTitle:entry?.title ?? '',entryDate:entry?.date ?? ''};
        }
        case 'list_journals': return {currentId:journalId,journals:journals.map(j=>({id:j.id,name:j.name}))};
        case 'list_entries': return listEntries(args,chatRequestId);
        case 'journal_overview': return journalOverview(args);
        case 'read_entry': {
            const turn=chatRequestId && window.chatCountContext(chatRequestId);
            const open=turn ? (turn.writingTarget===undefined ? turn.readTarget || turn.currentEntry : turn.writingTarget) : active;
            const requested=args.entryId?.trim();
            if (chatRequestId && /^(?:prev(?:ious)?|prior)(?: entry)?$/i.test(requested)) {
                const previous=previousJournalEntry(selectedEntry(turn.currentEntry));
                assert(previous,'No earlier dated entry was found.');
                return readEntry({...args,entryId:previous.id});
            }
            if (!requested || requested==='current' || requested==='open') return readEntry({...args,entryId:open});
            if (chatRequestId && !journalEntries().some(e=>e.id===requested)) {
                const entry=journalEntries().find(e=>e.id===open);
                if (entry && (titleKey(entry.title)===titleKey(requested) || entry.date===requested)) return readEntry({...args,entryId:open});
                const matches=journalEntries().filter(e=>titleKey(e.title)===titleKey(requested) || e.date===requested);
                if (matches.length===1) return readEntry({...args,entryId:matches[0].id});
                throw Error('Use read_entry with no arguments for the requested entry or list_entries to locate another by title and date.');
            }
            return readEntry(args);
        }
        case 'get_settings': return window.virtueSettingsSnapshot();
        case 'set_setting': return changeSetting(args,chatRequestId);
        case 'inspect_formatting': return inspectFormatting(args,Boolean(chatRequestId));
        case 'count_occurrences': return countOccurrences(args,chatRequestId);
        case 'search_journal': return search(args);
        case 'grep_journal': return grep(args,chatRequestId);
        case 'read_current_chat': return currentChat(args);
        case 'get_selection': return selection(false,chatRequestId);
        case 'read_selection': return selection(true,chatRequestId);
        case 'append_to_entry': {
            checkEditor(); const e=selectedEntry(args.entryId);
            assert(args.text.trim() && args.text.length<=262144,'Append between 1 and 262,144 characters.');
            assert(applyChatWriting({entry:e,journalId},args.text),'The editor could not append the text.');
            return {journalId,entryId:e.id,blockId:e.blocks.at(-1).id,changed:true};
        }
        case 'replace_text': return replace(args);
        case 'list_commands': {
            const q=(args.query || '').toLowerCase();
            return {commands:[...shortcutDefinitions.keys()].map(id=>describeCommand(id,chatRequestId,q)).filter(Boolean)};
        }
        case 'get_shortcuts': {
            if (args.id!==undefined) assert(shortcutDefinitions.has(args.id),'Unknown command.');
            return {shortcuts:[...shortcutDefinitions.values()].filter(d=>args.id===undefined || args.id===d.id)
                .map(d=>({id:d.id,label:d.label,binding:shortcutBinding(d.id),defaultBinding:d.binding}))};
        }
        case 'run_command': {
            const cmd=describeCommand(args.id,chatRequestId);
            assert(cmd.available,'That command is unavailable here.');
            if (sensitiveCommands.has(cmd.id)) return queueSensitiveCommand(cmd.id,chatRequestId);
            if (nativeShortcuts.has(cmd.id)) post({op:'shortcut',action:'invoke',id:cmd.id});
            else command(cmd.id);
            return {id:cmd.id,invoked:true};
        }
        }
    };
})();
