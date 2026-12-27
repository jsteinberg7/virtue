const fixture={currentId:'fixture',journals:[{id:'fixture',name:'Synthetic'},{id:'empty',name:'Another fixture'}]};
const seed=(id,date,title)=>({id,date,title,blocks:[paragraph('Synthetic body for the overview check.')]});
loadJournal(fixture,[seed('first','1904-02-29','Ferry crossing'),seed('second','1972-03-01','The workshop'),seed('third','2026-05-14','May I begin?')]);
const tool=performVirtueTool('list_tools').tools.find(t=>t.name==='journal_overview');
assert(tool && !tool.parameters.required.length && tool.parameters.properties.limit.maximum===16,'The shared agent and CLI catalog advertises a bounded overview with no required keywords');
const call=(args={})=>dispatchVirtueTool('journal_overview',args,journalId).result;
const guarded=(id,date,title)=>({id,date,title,get blocks(){throw Error('Overview read entry blocks');},get text(){throw Error('Overview read entry text');}});
const rows=[
    guarded('antique','0096-02-29','Untitled entry'),guarded('invalid','1900-02-29','Invalid leap date'),
    guarded('early','1900-04-16','Fog on the river'),guarded('middle','1960-06-01','Garden gates'),
    guarded('duplicate','2026-11-30','FOG ON THE RIVER'),guarded('blank','2027-04-15',' '),
    guarded('daily','2027-04-16','Daily entry'),guarded('free','2027-04-17','Free Write:'),
    guarded('slash','2027-04-18','4/18/2027:'),guarded('named','2027-04-19','Monday, April 19th, 2027, at 11:05 PM:'),
    guarded('british','2027-04-20','20 Apr 2027'),guarded('iso','2027-04-21','2027-04-21')
];
for (let year=2000;year<2026;year++) rows.push(guarded('work-'+year,year+'-12-01','Prototypes '+year));
for (let n=0;n<250;n++) rows.push(guarded('recent-'+n,'2026-12-07','Iteration '+n));
const editorEntries=entries;
try {
    entries=rows;
    const coarse=call({limit:3});
    assert(coarse.totalEntries===rows.length && coarse.datedEntries===rows.length-1 &&
        coarse.dateRange.earliest==='0096-02-29' && coarse.dateRange.latest==='2027-04-21',
        'The full span includes placeholder entries and historic leap days while excluding impossible dates');
    assert(coarse.eligibleEntries===279 && coarse.titles.map(t=>t.date.slice(0,4)).join(',')==='1900,1960,2026' &&
        coarse.titles.at(-1).title.startsWith('Iteration'),'Time-spaced examples include sparse older years despite hundreds of recent entries and a repeated title');
    assert(coarse.titles.every(t=>Object.keys(t).sort().join(',')==='date,entryId,title') && /No entry bodies/.test(coarse.coverage) &&
        Math.abs(Date.now()-Date.parse(coarse.asOf))<10000,'Coverage and freshness identify exactly what was read');
    entries=rows.slice().reverse();
    assert(JSON.stringify(call({limit:3}).titles)===JSON.stringify(coarse.titles) && call().titles.length===8,
        'Tie-breaking is independent of disk order and the default returns at most eight dated titles');
    entries=[guarded('one','0500-01-01','Star charts'),guarded('two','0500-01-01','STAR CHARTS'),
        guarded('three','0500-01-01','Ropes and pulleys'),guarded('four','0500-01-01','x'.repeat(4000))];
    const sameDay=call({limit:16});
    assert(sameDay.titles.length===3 && sameDay.titles.every(t=>t.title.length<=120) &&
        sameDay.titles.find(t=>t.entryId==='four').title.endsWith('…'),'Duplicate days retain different titles, repeated titles appear once, and long headings remain bounded');
    entries=[guarded('broken','not a date','Something')];
    assert(call().totalEntries===1 && call().dateRange.earliest===null && !call().titles.length,'Invalid dates produce an explicit empty date range');
    for (const args of [{limit:0},{limit:17},{query:'unnecessary'}]) {
        let rejected=false;
        try { call(args); } catch { rejected=true; }
        assert(rejected,'The overview rejects out-of-range or unsupported arguments');
    }
} finally { entries=editorEntries; }
openReflect(); reflectModels(['Fixture model']);
const turn=virtueTest.beginChatTurn('Give me a broad sense of this synthetic journal.');
const request=await virtueTest.requestChatTool(turn,'journal_overview',{});
const done=await virtueTest.completeChatTool(turn,request);
const result=JSON.parse(done.results.at(-1).result);
assert(result.titles.length===3 && result.titles.at(-1).title==='May I begin?' && !JSON.stringify(result).includes('Synthetic body'),
    'A regular model tool call returns actionable title IDs without body excerpts');
finishSDKJournalTurn(turn.id,{answer:'The dated titles span three years of writing.'});
const record=captureChatHistoryRecord(), receipt='3 titles sampled from 3 entries';
assert(el('reflection').textContent.includes(receipt) && record.messages.at(-1).journalOverview.sampledTitles===3,'The chat receipt distinguishes sampled titles from entry count');
restoreChatHistoryRecord(record);
assert(el('reflection').textContent.includes(receipt),'Reopened chats keep the original overview receipt');
loadJournal({...fixture,currentId:'empty'},[]);
const empty=call();
assert(empty.journalId==='empty' && !empty.totalEntries && !empty.titles.length && empty.dateRange.latest===null,
    'Switching to an empty journal excludes the editor draft and all previous journal metadata');
