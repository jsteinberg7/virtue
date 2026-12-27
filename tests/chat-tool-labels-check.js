const entry={id:'pier',title:'North Pier',date:'2026-12-05',blocks:[paragraph('A cool day.')]};
loadJournal({currentId:'sample',journals:[{id:'sample',name:'Sample'}]},[entry]);
openReflect(); reflectModels(['Synthetic']);
const log=el('reflection').querySelector('.reflect-log');
const ask=virtueTest.beginChatTurn('Append a line to this entry.');
const read=await virtueTest.requestChatTool(ask,'read_entry',{});
assert(log.innerText.includes('Reading…'),'Show the reading status during a lookup');
await virtueTest.completeChatTool(ask,read);
const append=await virtueTest.requestChatTool(ask,'append_to_entry',{entryId:entry.id,text:'Rain fell.'});
assert(log.innerText.includes('Adding text…'),'Show the writing status until the change succeeds');
await virtueTest.completeChatTool(ask,append);
virtueTest.reply(ask.id,'Done.');
const saved=captureChatHistoryRecord();
restoreChatHistoryRecord(saved);
assert(log.querySelector('summary')?.textContent==='Updated North Pier' && log.textContent.includes('Read North Pier'),
    'A saved edit identifies its destination and retains the source title');
const setup=virtueTest.beginChatTurn('Enable Touch ID.');
const change=await virtueTest.requestChatTool(setup,'set_setting',{key:'touchID',value:'true'});
assert(log.innerText.includes('Updating settings…'),'Describe the pending action in plain language');
await virtueTest.completeChatTool(setup,change);
virtueTest.reply(setup.id,'Finish in Virtue.');
assert(log.lastElementChild.textContent.includes('Change requested') && !log.lastElementChild.textContent.includes('Updated settings'),
    'A queued change is not a completed change');
assert(chatToolReceipt('append_to_entry',[{tool:'append_to_entry',failed:true}])==='Couldn’t add text',
    'Failed edits never claim success');
return 'Live tool labels, named edit receipts, queued settings and failed edits.';
