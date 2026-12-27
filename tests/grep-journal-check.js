const catalog={currentId:'fixture',journals:[{id:'fixture',name:'Example'},{id:'another',name:'Second'}]};
const first={id:'one',date:'2025-04-01',title:'Rain',blocks:[
    paragraph('🧭 Rain and rain. [Rain]'),
    {type:'media',id:'photo',items:[{name:'Rain',type:'image',src:'photos/coast.jpg'}]},
    paragraph('A note.\nRain.')]};
const second={id:'two',date:'2025-05-02',title:'Sunrise',blocks:[paragraph('rain.\nSnow')]};
const undated={id:'three',date:'',title:'Pending',blocks:[paragraph('Rain.')]};
loadJournal(catalog,[first,second,undated]);
const grep=async args=>(await window.dispatchVirtueTool('grep_journal',args,journalId)).result;
const fails=async (args,message)=>{
    try { await grep(args); return false; } catch (error) { return error.message.includes(message); }
};
const definition=window.performVirtueTool('list_tools').tools.find(t=>t.name==='grep_journal');
assert(definition.parameters.required.join()==='pattern' && definition.parameters.properties.caseSensitive.type==='boolean',
    'CLI and chat share a typed grep schema');
const spec={pattern:'rain|snow',limit:2};
const page=await grep(spec);
assert(page.total===8 && page.nextOffset===2 && page.matchedEntries===3 && page.matches[0].paragraph===0 &&
    page.matches[0].blockId==='title' && page.matches[1].paragraph===1 && page.matches[1].offset===3 &&
    page.matches[1].end===7 && page.matches[1].blockId===first.blocks[0].id && page.matches[1].date===first.date,
    'Occurrence totals cover all pages and text only, with title and UTF-16 paragraph locations');
const next=await grep({...spec,offset:page.nextOffset,limit:4});
assert(next.nextOffset===6 && next.matches[2].paragraph===2 && next.matches[3].entryId===second.id,
    'Pages preserve encounter order and paragraph references skip photos');
assert((await grep({pattern:'[Rain]',literal:true})).total===1 &&
    (await grep({pattern:'^rain',entryId:'one',scope:'body'})).total===1 &&
    (await grep({pattern:'rain',scope:'title',caseSensitive:true})).total===0,
    'Literal mode, case-sensitive matching, multiline anchors, title and entry scopes');
const range=await grep({pattern:'rain|snow',from:second.date,to:second.date,caseSensitive:true});
assert(range.entriesScanned===1 && range.total===1 && range.nextOffset===null && range.matches[0].snippet==='rain.\nSnow',
    'Inclusive date filters exclude undated entries');
assert(await fails({pattern:'x',entryId:'foreign'},'unavailable') &&
    await fails({pattern:'(foo)\\1'},'Invalid RE2') && await fails({pattern:'('},'Invalid RE2') &&
    await fails({pattern:'x',from:'2025-02-29'},'date range') &&
    await fails({pattern:'x',from:second.date,to:first.date},'date range') &&
    await fails({pattern:'x',path:'/tmp'},'Unknown argument') &&
    await fails({pattern:'x',limit:101},'limit') && await fails({pattern:''},'pattern'),
    'Untrusted searches reject non-RE2 syntax, invalid filters, paths and foreign journals');
openReflect(); reflectModels(['Fixture model']);
const turn=virtueTest.beginChatTurn('Find references to these two weather patterns.');
const call=await virtueTest.requestChatTool(turn,'grep_journal',spec);
const report=await virtueTest.completeChatTool(turn,call);
assert(JSON.parse(report.results[0].result).total===8,'Chat tool receives the same count as CLI dispatch');
finishSDKJournalTurn(turn.id,{answer:'Eight matches.'});
const follow=virtueTest.beginChatTurn('Show the next two results.');
const receipt=JSON.parse(follow.context).previousToolActivity[0].tools[0];
assert(receipt.pattern===spec.pattern && receipt.returned===2 && receipt.nextOffset===2 &&
    receipt.matchedEntries===3 && !receipt.matches,'Follow-ups retain filters and pagination without copying passages');
finishSDKJournalTurn(follow.id,{answer:'Two more.'});
const stale=grep(spec);
loadJournal({...catalog,currentId:'another'},[]);
assert(await stale.then(()=>false,error=>/changed|cancelled/.test(error.message)) &&
    (await grep(spec)).total===0,'A journal switch cannot leak pending search results into the new journal');
const stress={id:'stress',date:'2026-01-01',title:'Load',blocks:[paragraph('a'.repeat(200000))]};
loadJournal(catalog,[stress]);
const dense=await grep({pattern:'a+',scope:'body',limit:1});
assert(dense.total===1 && dense.matches[0].end===200000 && dense.matches[0].snippet.length<300 &&
    (await grep({pattern:'(a+)+z'})).total===0,'Large regex hits have bounded previews and nested repetition is safe');
const cancelled=performVirtueTool('grep_journal',{pattern:'a.*z|a'},'cancel-me');
window.cancelChatAgentTools('cancel-me');
assert(await cancelled.then(()=>false,error=>error.message.includes('cancelled')),'Cancelled chat terminates its regex worker');
return 'RE2, literal mode, filters, pagination, counts, chat and CLI routing, cancellation and journal isolation';
