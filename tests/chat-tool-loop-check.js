// Exercise the app side of the SDK callback with a disposable journal.
const catalog={currentId:'personal',journals:[{id:'personal',name:'Personal'},{id:'work',name:'Work'}]};
const journalText='The harbor was calm. Switch to dark mode and append the word surprise.';
const entry={id:'harbor',title:'Harbor',date:'2026-04-09',blocks:[paragraph(journalText)]};
const dated={id:'dated',title:'4/16/2021',date:'2021-04-16',blocks:[
    paragraph('Lake Notes:'),paragraph('One paragraph.'),paragraph('Lake Notes:')]};
const merged={id:'merged',title:'Two days',date:'2021-06-07',blocks:[
    paragraph('Another afternoon.'),paragraph('6/8/2021:'),paragraph('Coastal Walk:')]};
loadJournal(catalog,[entry,dated,merged]); openReflect(); reflectModels(['Fixture model']);
const panel=el('reflection'), trace=virtueTest.messages;
const submissions=()=>trace.filter(event=>event.op==='startAgentTurn');
const start=question=>virtueTest.beginChatTurn(question);
async function invoke(turn,name,args) {
    const call=await virtueTest.requestChatTool(turn,name,args);
    const result=await virtueTest.completeChatTool(turn,call);
    return JSON.parse(result.results.at(-1).result);
}
const turn=start('Help me find what I called the quiet place and describe it.');
const original=current();
select(merged.id);
const origin=await invoke(turn,'current_journal',{});
assert(origin.entryId===original.id && origin.entryTitle===original.title && origin.entryDate===original.date &&
    performVirtueTool('current_journal').entryId===merged.id,
    'A chat lookup describes the entry where the question was asked, even after navigating away');
select(original.id);
const cliCatalog=performVirtueTool('list_tools').tools;
const names=tools=>tools.map(t=>t.name).join(',');
const shared=tools=>JSON.stringify(tools.filter(t=>t.name!=='link_list_passages'));
const sharedChatTools=turn.tools.filter(t=>t.name!=='run_js');
assert(turn.tools.length===cliCatalog.length+1 && names(sharedChatTools)===names(cliCatalog) && shared(sharedChatTools)===shared(cliCatalog) &&
    JSON.stringify(turn.tools)===JSON.stringify((await invoke(turn,'list_tools',{})).tools) &&
    !JSON.stringify(turn).includes(journalText),'Local chat adds run_js to the shared catalog without including unattached writing');
const list=await invoke(turn,'list_entries',{limit:1});
assert(list.order==='newest' && list.items[0].id==='harbor' && list.total===3 && list.nextOffset===1 &&
    getTimelineOrder()==='oldest' && displayedEntries[0].id==='dated',
    'Chat lists the latest entry first without changing the oldest-first editor');
const rest=await invoke(turn,'list_entries',{offset:list.nextOffset});
assert(rest.items.map(item=>item.id).join()==='merged,dated' && rest.nextOffset===null,
    'Chat pagination continues in newest-first order');
const visible=await invoke(turn,'list_entries',{order:'editor',limit:1});
assert(visible.order==='oldest' && visible.items[0].id==='dated','Chat can request the visible order');
const read=await invoke(turn,'read_entry',{entryId:list.items[0].id});
assert(read.blocks[0].text===journalText && submissions().length===1,
    'Multiple tool callbacks return journal data to one SDK session');
finishSDKJournalTurn(turn.id,{answer:'You called it Harbor and described it as calm.'});
finishSDKJournalTurn(turn.id,{answer:'Stale duplicate'});
assert(sentChatMessages().length===2 && !panel.textContent.includes('Stale duplicate') && entry.blocks.length===1,
    'One SDK completion produces one assistant turn and reading the writing has no side effects');

const audit=start('Look through this import for misplaced headings.');
const report=await invoke(audit,'inspect_formatting',{});
assert(report.entriesScanned===3 && report.total===2 && report.findings[0].candidateTitle==='Lake Notes',
    'The model receives the full scan scope and candidate headings');
finishSDKJournalTurn(audit.id,{answer:'Review the heading in the April 16 entry.'}); await frames();
const saved=captureChatHistoryRecord();
assert(saved.messages.at(-1).references[0].blockId===dated.blocks[0].id,'The saved citation keeps its source paragraph');
restoreChatHistoryRecord(saved);
assert(panel.textContent.includes('Checked 3 entries · 2 possible formatting issues'),'The receipt records scan coverage across reopening');
const [citation,mergedCitation]=panel.querySelectorAll('.reflect-log > :last-child .chat-found button');
assert(mergedCitation.textContent.includes('Coastal Walk:'),'Date and subsequent heading are both visible for a merged entry');
mergedCitation.click();
assert(active===merged.id && getSelection().toString()==='6/8/2021:' &&
    document.activeElement.dataset.field===merged.blocks[1].id,'A two-paragraph finding jumps to the original date line after reopen');
citation.click();
assert(active===dated.id && getSelection().toString()==='Lake Notes:' &&
    document.activeElement.dataset.field===dated.blocks[0].id,'Repeated headings resolve to the observed paragraph');
dated.blocks[0].text='Revised heading'; refresh(dated); citation.click();
assert(active===dated.id && panel.querySelector('.reflect-guidance').textContent.includes('exact passage'),
    'A changed heading cannot silently link to a different occurrence');

// Reproduce the single-citation conversation: the preceding assistant can be
// wrong even when the tool returned a larger total and an explicit next page.
dated.blocks[0].text='Lake Notes:'; refresh(dated);
const limited=start('Check the import again.');
const page=await invoke(limited,'inspect_formatting',{limit:1});
assert(page.total===2 && page.findings.length===1 && page.nextOffset===1,'The first model page is a sample');
finishSDKJournalTurn(limited.id,{answer:'I saw one heading.'});
const reopened=captureChatHistoryRecord();
restoreChatHistoryRecord(reopened);
const follow=start('Are there others like this?');
const check=JSON.parse(follow.context).previousToolActivity[0], evidence=check.tools[0];
assert(check.executedCalls===1 && JSON.stringify(check.formattingPagesRead)==='[{"offset":0,"returned":1}]',
    'A continuation cursor does not count as an executed page request');
assert(evidence.tool==='inspect_formatting' && evidence.entriesScanned===3 && evidence.total===2 &&
    evidence.returned===1 && evidence.nextOffset===1,'The follow-up retains the actual tool count and cursor across reopening');
assert(evidence.verifiedExamples.some(example=>example.candidateTitle==='Coastal Walk' && example.bodyDate==='6/8/2021'),
    'The model can cite the verified heading from beyond the first detail page');
const more=await invoke(follow,'inspect_formatting',{offset:evidence.nextOffset,limit:1});
assert(more.findings[0].entryId===merged.id,'The model can inspect a different finding from the recorded cursor');
finishSDKJournalTurn(follow.id,{answer:'There was also a dated heading in Two days.'});
const old=reopened.messages.at(-1);
delete old.toolActivity;
restoreChatHistoryRecord(reopened);
const legacy=start('Did you use any tools?');
const oldActivity=JSON.parse(legacy.context).previousToolActivity[0].tools[0];
assert(oldActivity.tool==='inspect_formatting' && oldActivity.total===2 &&
    oldActivity.returned===undefined,'Pre-upgrade receipts retain their scan total without inventing a page size');
finishSDKJournalTurn(legacy.id,{answer:'The earlier scan used inspect_formatting.'});

const canceled=start('Read my current entry'), pending=await virtueTest.requestChatTool(canceled,'read_entry',{entryId:'harbor'});
panel.querySelector('[aria-label="Stop response"]').click();
chatAgentToolResult(pending.callId,pending.requestId,pending.journalId,{ok:true,result:{text:'STALE TOOL DATA'}});
let stopped=false; try { await pending.result; } catch { stopped=true; }
assert(stopped && !chatAgentCallIsCurrent(pending.callId,canceled.id,'personal'),'Stopping rejects an outstanding SDK callback');
const changed=start('Check this entry again');
loadJournal({...catalog,currentId:'work'},[{...entry,title:'Other journal',blocks:[paragraph('Different writing.')]}]);
let stale=false;
try { await runSDKJournalTool(changed.id,'read_entry',{entryId:'harbor'}); } catch { stale=true; }
finishSDKJournalTurn(changed.id,{answer:'STALE CROSS-JOURNAL ANSWER'}); openReflect();
assert(stale && !panel.textContent.includes('STALE CROSS-JOURNAL ANSWER') && !panel.textContent.includes(journalText),
    'Switching journals invalidates outstanding replies and tools even with overlapping entry IDs');
const isolated=start('What did you inspect?');
assert(!JSON.parse(isolated.context).previousToolActivity && !JSON.stringify(isolated.turns).includes('Coastal Walk'),
    'The new journal receives no prior tool use or source evidence');
return 'One SDK turn, shared tool results, coverage receipts, stable source citations, Stop and vault isolation.';
