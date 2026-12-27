const current = '69c7bdbf-c172-4ec1-8a8b-c8682d782491';
const untitled = 'b0f80e17-b072-4c3e-a761-3bccc360b509';
const other = '30f7f21b-3aff-4a39-a554-9299baefd102';
const journal = 'a224d678-7ce7-4cf9-bad2-35c296bfab92';
const chat = 'c4e8f3f6-b7dc-49fb-a859-28f6ea21d537';
loadJournal({currentId:journal,journals:[{id:journal,name:'Sample journal'}]},[
    {id:current,title:'Ferry home',date:'2026-12-09',blocks:[paragraph('A synthetic crossing.')]},
    {id:untitled,title:'',date:'2026-12-08',blocks:[paragraph('A synthetic morning.')]},
]);
select(current);
openReflect(); reflectModels(['Fixture']);
addSavedChatSource({id:chat,title:'Earlier crossings',excerpt:'Synthetic chat excerpt.'});
const panel = el('reflection'), log = panel.querySelector('.reflect-log');
const question = 'What about '+current+'?';
const run = virtueTest.beginChatTurn(question);
const call = await virtueTest.requestChatTool(run,'read_entry',{entryId:current});
assert(call.args.entryId===current,'Tool calls keep the exact entry ID');
await virtueTest.completeChatTool(run,call);
const lead = 'The currently active entry (`';
streamSDKJournalAnswer(run.id,lead+current.slice(0,17));
await frames();
assert(!log.lastElementChild.textContent.includes(current.slice(0,8)),'Streaming hides a partially emitted entry ID');
const answer = lead+current.toUpperCase()+'`) and [Made-up title]('+untitled+') both mention ferries. See journal '+journal+' and chat '+chat+'.';
streamSDKJournalAnswer(run.id,answer);
await frames();
function checkAnswer() {
    const text = log.lastElementChild.querySelector('.chat-answer').textContent;
    assert(text.includes('Ferry home') && text.includes('December 8, 2026') && text.includes('Sample journal') && text.includes('Earlier crossings') &&
        !text.includes(journal) && !text.includes(chat) &&
        !text.includes('Made-up title') && !text.toLowerCase().includes(current) && !text.includes(untitled),
        'Chat shows the real title and the untitled entry’s date');
}
checkAnswer();
virtueTest.reply(run.id,answer);
checkAnswer();
const saved = captureChatHistoryRecord();
assert(saved.messages[0].text===question && saved.messages[1].references[0].entryId===current &&
    saved.turns[1].content===saved.messages[1].text && !saved.messages[1].text.includes(untitled),
    'Saved turns keep user text and navigable references while recording a readable answer');
saved.messages[1].text=answer;
restoreChatHistoryRecord(saved);
checkAnswer();
assert(log.firstElementChild.textContent.includes(question),'Opening older chats preserves user-authored IDs');
assert(readableChatReferences('Ticket '+other)==='Ticket '+other &&
    readableChatReferences('Look at entry ID: '+other)==='Look at that entry',
    'Missing entry IDs get a neutral reference and unrelated IDs stay intact');
assert(readableChatReferences('Ferry home (entry ID: '+current+')')==='Ferry home' &&
    !readableChatReferences('entry_id: '+current).includes('entry_id'),'Metadata labels are hidden');
assert(log.lastElementChild.textContent.includes('Read Ferry home · Dec 9, 2026'),'Source title and date survive reopening chat');
return 'Readable entry references during streaming, completion, and history restore.';
