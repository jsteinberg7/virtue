const a={id:'a',date:'2026-12-01',title:'Notes',blocks:[paragraph('Rain. [rain] on a quiet morning.'),paragraph('Café reopened.')]};
const b={id:'b',date:'2026-12-02',title:'Rain',blocks:[paragraph('A bright day after rain.')]};
const book={currentId:'personal',journals:[{id:'personal',name:'Personal'},{id:'work',name:'Work'}]};
loadJournal(book,[a,b]);
const call=(name,args={})=>performVirtueTool(name,args);
const rejects=(name,args,phrase)=>{
    try { call(name,args); return false; } catch (error) { return error.message.includes(phrase); }
};
const available=call('list_tools').tools;
const ordering=available.find(t=>t.name==='list_entries').parameters.properties.order;
assert(ordering?.enum.join()==='newest,oldest,editor' && rejects('list_entries',{order:'latest'},'Invalid'),
    'Entry listing advertises and enforces its three orders');
assert(new Set(available.map(x=>x.name)).size===available.length && ['search_journal','append_to_entry','replace_text','read_chat','clear_shortcut','list_models'].every(name=>available.some(t=>t.name===name && t.parameters.type==='object')),
    'One discoverable schema covers native and editor tools');
assert(call('current_journal').journalId==='personal' && call('list_journals').journals.length===2 &&
    call('list_entries',{limit:1}).nextOffset===1 && call('list_entries',{offset:1,limit:1}).items[0].id==='b','Journal identity and entry pagination stay scoped');
const readChat=available.find(t=>t.name==='read_chat'), searchChats=available.find(t=>t.name==='search_chats');
assert(readChat.parameters.required.join(',')==='id' && readChat.parameters.properties.offset.minimum===0 &&
    readChat.parameters.properties.limit.minimum===1 && searchChats.parameters.required.join(',')==='query','Native chat search and transcript pagination are discoverable');
const related=available.find(t=>t.name==='find_related');
assert(related.parameters.properties.limit.maximum===12 && related.parameters.required.includes('entryId'),'Ranked search advertises its anchor and bounded number of passages');
openReflect();
reflectModels(['Fixture model']);
const box=el('reflection').querySelector('textarea');
box.value='hello';box.dispatchEvent(new Event('input'));box.form.requestSubmit();
const hello=virtueTest.messages.findLast(message=>message.op==='fixtureContext');
virtueTest.reply(hello.id,'Hello from the fixture model.',true);
box.value='confidential unsent fixture';box.dispatchEvent(new Event('input'));
const recent=call('read_current_chat',{offset:0,limit:1});
assert(recent.total===2 && recent.nextOffset===1 && recent.messages[0].text==='hello' && recent.id===currentChatIdentity() &&
    !JSON.stringify(call('read_current_chat')).includes('confidential unsent fixture'),'Live chat exposes paged sent turns, excluding the composer draft');
el('reflection').querySelector('[aria-label="Close chat"]').click();
assert(call('count_occurrences',{query:'RAIN'}).total===4 &&
    call('count_occurrences',{query:'rain',entryId:'a'}).total===2 &&
    call('count_occurrences',{query:'right'}).total===0 &&
    call('count_occurrences',{query:'right',wholeWord:false}).total===1,
    'The count tool returns exact journal and entry totals, defaults to whole words and supports substrings');
assert(rejects('count_occurrences',{query:'rain',scope:'all journals'},'Invalid') &&
    rejects('count_occurrences',{query:'rain',scope:'journal',entryId:'a'},'entryId'),
    'An invalid count scope cannot silently broaden a search');
const exact=call('search_journal',{query:'[RAIN]'}), hits=call('search_journal',{query:'rain',limit:1});
assert(exact.total===1 && exact.matches[0].matched==='[rain]' && exact.matches[0].snippet==='Rain. [rain] on a quiet morning.' &&
    hits.total===4 && hits.nextOffset===1 && call('search_journal',{query:'rain',limit:1,offset:2}).matches[0].blockId==='title',
    'Literal case-insensitive search returns the editor’s snippets, title hits and source offsets');
const read=call('read_entry',{entryId:'a',limit:5});
assert(read.blocks[0].text==='Rain.' && read.nextOffset===5 && call('read_entry',{entryId:'a',offset:5}).blocks[0].offset===5,'Entry reads page through long paragraph blocks');
const styled=storeRuns(paragraph(''),[{text:'Notes: ',bold:true},{text:'a link',italic:true,href:'https://example.org/private'}]);
a.blocks.push(paragraph(''),styled);
const detailed=call('read_entry',{entryId:'a',includeFormatting:true,offset:read.totalCharacters+3,limit:7});
const detail=detailed.blocks.at(-1);
assert(detailed.blankParagraphs===1 && detail.blankParagraphsBefore===1 && detail.index===3 &&
    detail.text==='es: a l' && detail.styles[0].start===3 && detail.styles[0].end===7 &&
    detail.styles[1].end===10 && detail.styles[1].marks.join(',')==='italic,link' &&
    !JSON.stringify(detailed).includes('example.org') && !Object.hasOwn(read,'blankParagraphs'),
    'A single-entry formatting inspection exposes the spacing and clipped styled spans without disclosing link destinations');
a.blocks.splice(-2);
const host=section('a').querySelector('.prose');
host.focus(); getSelection().setBaseAndExtent(...textPoint(host,0),...textPoint(host,4));
const selected=call('read_selection').ranges[0], meta=call('get_selection').ranges[0];
assert(selected.text==='Rain' && selected.blockId===a.blocks[0].id && meta.end===4 && !('text' in meta),'Selection metadata and exact highlighted text use block coordinates');
const turn=uid(), savedRanges=window.chatAgentSelectionRanges, savedTarget=window.chatAgentWriteTarget;
try {
    window.chatAgentSelectionRanges=()=>[{entryId:'b',blockId:'title',start:0,end:4,text:'Rain'},selected,
        {entryId:'other-journal',blockId:'title',start:0,end:6,text:'secret'}];
    const pinned=performVirtueTool('read_selection',{},turn).ranges;
    assert(pinned.map(s=>s.entryId).join(',')==='a,b' && pinned[0].text==='Rain' &&
        performVirtueTool('get_selection',{},turn).ranges.every(s=>!('text' in s)) &&
        call('read_selection').ranges.length===1,'Chat reads pinned ranges in entry order while the CLI reads the live selection');
    window.chatAgentWriteTarget=()=>({entryId:'a',segments:[]});
    const writing='Append a line to the entry named “Rain”.';
    window.checkChatAgentTarget('append_to_entry',{entryId:'b'},turn,writing);
    let denied=false;
    try { window.checkChatAgentTarget('append_to_entry',{entryId:'a'},turn,writing); } catch { denied=true; }
    assert(denied,'A uniquely named entry overrides the active write target');
} finally { window.chatAgentSelectionRanges=savedRanges; window.chatAgentWriteTarget=savedTarget; }
const prior=a.blocks[0].text, block=a.blocks[0].id;
assert(rejects('replace_text',{entryId:'a',oldText:'a',newText:'x'},'more than once') &&
    rejects('replace_text',{entryId:'a',blockId:block,offset:0,oldText:'rain',newText:'x'},'no longer matches') &&
    a.blocks[0].text===prior,'Ambiguous and stale text cannot change the wrong passage');
assert(call('replace_text',{entryId:'a',blockId:block,offset:0,oldText:'Rain',newText:'Sun'}).changed && a.blocks[0].text.startsWith('Sun.'),'An exact replacement updates the normal editor model');
await virtueTest.history('undo'); assert(a.blocks[0].text===prior,'The native Undo command restores the exact original text');
await virtueTest.history('redo'); assert(a.blocks[0].text.startsWith('Sun.'),'Redo replays the targeted edit');
assert(call('replace_text',{entryId:'a',oldText:'Café ',newText:''}).changed && a.blocks[1].text==='reopened.','Empty replacement deletes exactly the matching text');
await virtueTest.history('undo'); assert(a.blocks[1].text==='Café reopened.','A tool deletion is undoable');
const len=b.blocks.length, add=call('append_to_entry',{entryId:'b',text:'The sun returned.'});
assert(b.blocks.length===len+1 && b.blocks.at(-1).id===add.blockId && b.blocks.at(-1).text==='The sun returned.' && b.blocks.at(-1).writingTimes.length,'Append records the new writing and timestamps in the target entry');
await virtueTest.history('undo');assert(b.blocks.length===len,'The appended block is one Undo step');
const bound=call('get_shortcuts',{id:'sidebar'}).shortcuts[0];
const players=call('list_commands',{query:'song players'}).commands;
assert(players.length===2 && players.every(c=>c.available),'Both song player commands are available in the shared catalog');
for (const enabled of [true,false]) {
    const id='song-players-'+(enabled ? 'on' : 'off');
    assert(call('get_shortcuts',{id}).shortcuts[0].defaultBinding==='', 'Song player commands can be assigned a shortcut');
    call('run_command',{id});
    assert(el('settings-entry-players').checked===enabled && virtueTest.messages.findLast(m=>m.op==='entrySongPlayers')?.enabled===enabled,
        'The song player command updates Settings and persists the requested value');
}
assert(bound.binding===shortcutBinding('sidebar') && call('list_commands',{query:'sidebar'}).commands[0].available,'Shortcuts and command availability use the live catalog');
call('run_command',{id:'sidebar'}); assert(document.body.classList.contains('sidebar-collapsed'),'A command uses the same path as the UI');
call('run_command',{id:'undo'});assert(virtueTest.messages.at(-1).op==='shortcut' && virtueTest.messages.at(-1).id==='undo','Native Undo dispatches through the ordinary keybinding bridge');
assert(rejects('replace_text',{entryId:'a',blockId:block,oldText:'Sun',newText:'x',journalId:'work'},'Unknown argument') &&
    rejects('list_entries',{limit:0},'Invalid') && rejects('read_entry',{entryId:'foreign'},'unavailable') && rejects('eval',{},'Unknown tool'),'Unknown operations, invalid arguments and cross-journal IDs are rejected');
openSettings();
assert(rejects('append_to_entry',{entryId:'a',text:'Later'},'open dialog') &&
    call('list_commands',{query:'sidebar'}).commands[0].available===false,'An open dialog prevents external edits and unavailable commands');
closeSettings();
const writing='right right! bright rights upright éright right猫 right\u0301 _right 🙂right.';
const sample={id:'counts',date:'2026-12-03',title:'Right 🧭 RIGHT',blocks:[paragraph(writing)]};
loadJournal(book,[sample]);
const termSearch=call('search_journal',{query:'right',wholeWord:true,limit:1,offset:4});
const last=termSearch.matches[0];
assert(available.find(tool=>tool.name==='search_journal').parameters.properties.wholeWord.type==='boolean' &&
    rejects('search_journal',{query:'right',wholeWord:'true'},'Invalid value for wholeWord'),'The CLI catalog advertises and validates whole-word search');
assert(termSearch.total===5 && termSearch.nextOffset===null && last.entryId==='counts' &&
    last.offset===writing.lastIndexOf('right') && last.end===last.offset+5 && last.snippet===writing,
    'Whole-word totals span titles and repeated matches on a line, exclude embedded Unicode words, and page by original UTF-16 offsets');
assert(call('search_journal',{query:'right'}).total===12 && countJournalOccurrences('right',entries)===termSearch.total &&
    countJournalOccurrences('right',entries,{wholeWord:false})===12,
    'Journal counts and CLI totals use the same matcher and existing substring search keeps its behavior');
assert(countJournalOccurrences('a.b',[{title:'A.B',text:'a.b! axb'},'🙂 A.B'])===3 &&
    countJournalOccurrences('猫',['熊猫 猫!'])===1 && countJournalOccurrences('right',[])===0 &&
    countJournalOccurrences('right',[{title:'',blocks:[{type:'song',title:'right'},{type:'media',text:'right'}]}])===0,
    'Selections and snapshots support literal punctuation and Unicode and never count media metadata');
loadJournal({...book,currentId:'work'},[]);
assert(call('list_entries').total===0 && call('search_journal',{query:'Rain'}).total===0 && rejects('read_entry',{entryId:'a'},'unavailable'),'Switching journals isolates both reads and search results');
return 'Tool catalog, active journal, paged reads, literal search, exact ranges, targeted edits, deletion, native undo/redo and command availability.';
