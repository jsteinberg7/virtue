const catalog={currentId:'personal',journals:[{id:'personal',name:'Personal'},{id:'other',name:'Other'}]};
const entry=(id,title,...blocks)=>({id,title,date:'2021-04-16',blocks:blocks.map(b=>typeof b==='string' ? paragraph(b) : b)});
loadJournal(catalog,[entry('compact','Archive','Trail(10/28/23):','Beacon (10/23):','Score (4/10)',
    {...paragraph('Price (3/21):'),table:{id:'t',row:0,column:0}},'Invalid (2/30):')]);
const compact=performVirtueTool('inspect_formatting',{}).findings;
assert(JSON.stringify(compact.map(f=>[f.candidateTitle,f.bodyDate]))===JSON.stringify([['Trail','10/28/23'],['Beacon','10/23']]),
    'Compact dates in old imports can be found without misreading ratings or table cells');
const fixture=Array.from({length:282},(_,i)=>entry('healthy-'+i,'Ordinary notes','The walk took twenty minutes.'));
const dateTitle=entry('date-title','4/16/2021:','Lake Notes: I am thinking about this afternoon. '+ 'x'.repeat(220));
const separate=entry('two-blocks','Two days','I went on a long walk.','4/17/2021:','The Long Way Home:','I called a friend.');
const one=entry('one-block','Field notes','Today was uneventful.\nSunday, April 18th, 2021: Market Day:\nI walked across town.');
const spaced=entry('gaps','Notes','','','', 'Before the gap.','',' ','','After the gap.','','','','');
const good=entry('controls','2021-04-18','I went for a walk.','Remembering April 16, 2021: Lake Notes:',
    '4/16/2021:','I should go outside more often.','2/30/2021: Impossible Date:',
    {...paragraph('4/16/2021: Quoted Writing:'),quote:true},
    {...paragraph('4/16/2021: Nested Heading:'),bulletDepth:2},'Before.','','','After.');
const blank=entry('draft','4/16/2021:','','','','');
const media={id:uid(),type:'media',items:[{id:uid(),type:'image',name:'private-fixture-file',path:'/hidden/path/to/photo.jpg'}]};
loadJournal(catalog,[...fixture,dateTitle,separate,one,spaced,good,blank,entry('photo','4/16/2021:',media,'Later Heading:')]);
const audit=(args={})=>performVirtueTool('inspect_formatting',args);
const entriesBefore=JSON.stringify(entries);
assert(performVirtueTool('list_tools',{}).tools.some(t=>t.name==='inspect_formatting' && !t.parameters.required.length),
    'The CLI and chat catalog expose the same journal-wide inspection');
const all=audit(), first=audit({limit:2}), second=audit({offset:first.nextOffset,limit:2});
assert(all.entriesScanned===289 && all.journalId==='personal' && all.total===4 && all.findings.length===4,
    'Journal-wide inspection reaches imported candidates beyond entry 282 and excludes healthy prose, quotes, lists, drafts, edge whitespace and invalid dates');
assert(first.total===4 && first.nextOffset===2 && second.nextOffset===null &&
    JSON.stringify([...first.findings,...second.findings])===JSON.stringify(all.findings) && !audit({offset:400}).findings.length,
    'Pages contain a stable bounded sample and the exact total');
const byId=Object.fromEntries(all.findings.map(f=>[f.entryId,f]));
const index=audit({limit:1}).overview;
assert(index.kind==='all' && index.items.length===4 && !index.partial && index.guidance &&
    JSON.stringify(index)===JSON.stringify(second.overview) &&
    index.items.some(f=>f.candidateTitle==='The Long Way Home' && f.sourceEntryDate==='2021-04-16' && f.bodyDate==='4/17/2021' && !f.titleDate) &&
    index.items.some(f=>f.candidateTitle==='Lake Notes' && f.titleDate==='4/16/2021' && !f.bodyDate) &&
    index.items.some(f=>f.kind==='empty_paragraph_run' && f.emptyParagraphs===3 && !f.candidateTitle) &&
    !JSON.stringify(index).includes('thinking about this afternoon') && !JSON.stringify(index).includes('After the gap.'),
    'A small detail page carries a whole-scan index of actual heading candidates and blank-run metadata without journal prose');
assert(byId['date-title'].kind==='date_title_body_heading' && byId['date-title'].blockId===dateTitle.blocks[0].id &&
    byId['date-title'].candidateTitle==='Lake Notes' && byId['date-title'].excerpt===dateTitle.blocks[0].text.slice(0,140),
    'A date-only title and body heading on the same line as prose stays anchored to the original block');
assert(byId['two-blocks'].kind==='body_date_heading' && byId['two-blocks'].candidateTitle==='The Long Way Home' &&
    byId['two-blocks'].blockId===separate.blocks[1].id && byId['two-blocks'].anchorText==='4/17/2021:' &&
    byId['two-blocks'].excerpt==='4/17/2021:\nThe Long Way Home:',
    'A separate date and heading carry short source evidence from both blocks');
assert(byId['one-block'].candidateTitle==='Market Day' && byId['one-block'].blockId===one.blocks[0].id &&
    byId['one-block'].excerpt==='Sunday, April 18th, 2021: Market Day:', 'A dated heading inside one multiline paragraph is located precisely');
assert(byId.gaps.kind==='empty_paragraph_run' && byId.gaps.blockId===spaced.blocks[7].id && byId.gaps.observed.includes('3 consecutive'),
    'Only an interior run of empty paragraphs is flagged');
assert(!all.findings.some(f=>f.entryId==='controls') && JSON.stringify(entries)===entriesBefore && !JSON.stringify(all).includes('private-fixture-file') && !JSON.stringify(all).includes('/hidden/') &&
    all.findings.every(f=>f.excerpt.length<=140 && f.title && f.date && f.observed), 'Inspection is read-only, scoped and returns bounded evidence');
for (const args of [{limit:0},{limit:101},{offset:-1},{entryId:'foreign'},{entryId:'two-blocks'},{kind:'unrecognized'}]) {
    let rejected=false; try { audit(args); } catch { rejected=true; }
    assert(rejected,'Invalid page or foreign entry is rejected');
}
const bulk=Array.from({length:51},(_,i)=>entry('bulk-'+i,'4/16/2021:','Garden Notes: '+('🌲'.repeat(85))+i));
const repeated='4/18/2021: Market Day:';
const duplicate=entry('twice','Spring',repeated+'\nA walk.\n'+repeated);
loadJournal(catalog,[...bulk,duplicate,spaced]);
const filtered=audit({kind:'body_date_heading',limit:1}), continuation=audit({kind:'body_date_heading',offset:filtered.nextOffset});
assert(filtered.overview.kind==='body_date_heading' && filtered.overview.partial && filtered.overview.items.length===1 &&
    filtered.overview.items[0].candidateTitle==='Market Day' && !JSON.stringify(filtered.overview).includes('Garden Notes'),
    'Repeated observations have one representative heading and the index flags incomplete coverage');
assert(filtered.total===2 && filtered.journalTotal===54 && filtered.countsByKind.date_title_body_heading===51 &&
    filtered.countsByKind.empty_paragraph_run===1 && !JSON.stringify(filtered).includes('Garden Notes') &&
    filtered.findings[0].start===0 && continuation.findings[0].start===duplicate.blocks[0].text.lastIndexOf(repeated),
    'One requested finding still returns exact class counts and distinct source offsets without unrelated excerpts');
let offset=0, delivered=[];
do {
    const page=performVirtueTool('inspect_formatting',{offset,limit:100},'model-fixture');
    assert(new TextEncoder().encode(JSON.stringify(page)).length<=11000 && page.findings.length>0,
        'A model page fits the chat bridge and returns complete findings');
    delivered.push(...page.findings); offset=page.nextOffset;
} while(offset!==null);
assert(JSON.stringify(delivered)===JSON.stringify(audit({limit:100}).findings),'The model can enumerate every finding exactly once');
openReflect();
restoreChatHistoryRecord({messages:[{role:'assistant',text:'Saved check',tools:['inspect_formatting','search_journal'],audit:{entries:8,findings:3}}]});
const receipt=el('reflection').querySelector('.chat-formatting-review');
assert(receipt.textContent.includes('Checked 8 entries · 3 possible formatting issues') && !receipt.querySelector('select'),
    'A restored receipt keeps its original count until explicitly expanded');
const bridgeStart=virtueTest.messages.length;
receipt.querySelector('summary').click(); await frames();
const links=receipt.querySelector('.chat-formatting-links'), filter=receipt.querySelector('select');
const toolSummary=[...el('reflection').querySelectorAll('summary')].find(s=>s.textContent==='Used 2 tools');
assert(receipt.open && toolSummary && !toolSummary.parentElement.open && !receipt.querySelector('summary button') &&
    receipt.textContent.includes('Current journal · 54 findings') && links.children.length===20,
    'Clicking the audit summary opens a fresh bounded page independently of the other tools on the same message');
const next=receipt.querySelector('.chat-formatting-pages button:last-child');
next.click(); next.click();
assert(links.children.length===14 && next.disabled && receipt.textContent.includes('41–54 of 54'),'All findings are reviewable across pages');
filter.value='body_date_heading'; filter.dispatchEvent(new Event('change'));
assert(links.children.length===2 && receipt.textContent.includes('1–2 of 2'),'Selecting an issue type resets the page and returns matching findings');
links.lastChild.click();
assert(active===duplicate.id && getSelection().toString()===repeated && chatSelection()[0].segments[0].start===duplicate.blocks[0].text.lastIndexOf(repeated),
    'A later repeated date heading opens its exact location in the original paragraph');
assert(!virtueTest.messages.slice(bridgeStart).some(m=>['startAgentTurn','chatAgentTool'].includes(m.op)),
    'Exploring findings in the receipt sends no writing to the model');
restoreChatHistoryRecord({messages:[{role:'assistant',text:'Older check',tools:['inspect_formatting']}]});
const older=el('reflection').querySelector('.chat-formatting-review');
older.open=true; await frames();
assert(older.textContent.includes('Original count unavailable') && older.textContent.includes('54 findings'),
    'Legacy receipts without a count can review the current journal');
loadJournal({...catalog,currentId:'other'},[]);
assert(audit().total===0 && audit().entriesScanned===0 && audit().nextOffset===null,'An empty or switched journal cannot reuse the preceding results');
const multilingual=Array.from({length:32},(_,i)=>entry('sized-'+i,'4/16/2021:',`Å${'界'.repeat(55)}${i}: ${'🍀'.repeat(90)}`));
loadJournal(catalog,multilingual);
const sized=performVirtueTool('inspect_formatting',{limit:100},'model-fixture');
assert(sized.overview.items.length===8 && sized.overview.partial && sized.nextOffset===sized.findings.length &&
    new TextEncoder().encode(JSON.stringify(sized)).length<=11000 &&
    !JSON.stringify(sized.overview).includes('🍀'), 'UTF-8 index and detail pages share the byte cap; omitted rows remain reachable by cursor');
const longTitle='  '+'x'.repeat(119)+'🌲'+'z'.repeat(600);
const prose='The coast was still. “We took the slower road back to town.”';
const controls=[
    entry('edge',' '+'🌲'.repeat(120)+' ','Other text.'),
    entry('single','A Walk in the Park That I Will Probably Remember for Many Years'),
    entry('short','Short. Two sentences.')
];
loadJournal(catalog,[...controls,entry('oversized',longTitle,'Unrelated text.'),entry('sentences',prose)]);
const before=JSON.stringify(entries);
const longPage=audit({kind:'oversized_title',limit:1});
assert(longPage.total===2 && longPage.countsByKind.oversized_title===2 && longPage.nextOffset===1 &&
    longPage.findings[0].titleLength===720 && longPage.findings[0].blockId==='title' && longPage.findings[0].start===2 &&
    longPage.findings[0].excerpt==='x'.repeat(119) && longPage.findings[0].title==='  '+'x'.repeat(118) &&
    !JSON.stringify(longPage).includes('Unrelated text') && !JSON.stringify(longPage.overview).includes('xxx'),
    'Long title detection counts Unicode characters, preserves valid UTF-16 boundaries and limits evidence');
assert(audit({kind:'oversized_title',offset:1}).findings[0].entryId==='sentences' &&
    !audit({kind:'body_date_heading'}).findings.length,
    'A shorter title with twelve or more words and two sentences is also reviewable');
const candidates=possibleJournalHeadings();
assert(candidates.length===2 && candidates[0].label.includes('Long title') &&
    candidates.every(item=>item.passage.segments[0].fieldId==='title') && JSON.stringify(entries)===before,
    'Possible heading review includes oversized titles without editing them');
restoreChatHistoryRecord({messages:[{role:'assistant',text:'Title review',tools:['inspect_formatting']}]});
const titleReceipt=el('reflection').querySelector('.chat-formatting-review');
titleReceipt.open=true; await frames();
const titleFilter=titleReceipt.querySelector('select');
titleFilter.value='oversized_title'; titleFilter.dispatchEvent(new Event('change'));
assert(titleFilter.selectedOptions[0].textContent==='Long titles (2)','The receipt can filter long titles');
titleReceipt.querySelector('.chat-formatting-links button').click();
assert(active==='oversized' && document.activeElement.dataset.field==='title' &&
    getSelection().toString()===longPage.findings[0].excerpt && JSON.stringify(entries)===before,
    'Review links take the writer to the oversized title without changing the imported entry');
return 'Journal-wide audit, kind counts, bounded model pages, complete current and legacy receipt review, precise repeated headings and journal isolation.';
