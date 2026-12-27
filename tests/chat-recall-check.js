const fixture = {currentId:'personal',journals:[{id:'personal',name:'Sample'}]};
loadJournal(fixture,[{id:'a',title:'A day',date:'2026-12-08',blocks:[paragraph('A quiet day.')]}]);
openReflect(); reflectModels(['Fixture']);
const panel=el('reflection'), box=panel.querySelector('textarea'), log=panel.querySelector('.reflect-log');
const ask = text => { box.value=text; box.dispatchEvent(new Event('input')); panel.querySelector('form').requestSubmit(); };
const rows=[{role:'user',text:'The lantern is named Plum.'},{role:'assistant',text:'Plum it is.'}];
for (let i=0;i<18;i++) rows.push({role:i%2?'assistant':'user',text:'An unrelated exchange '+i});
restoreChatHistoryRecord({scope:'chat',messages:rows,turns:[],sourceCatalog:[]});
ask('What did we name the lantern?');
let req=virtueTest.messages.findLast(m=>m.op==='fixtureContext');
assert(req.turns.some(t=>t.content.includes('named Plum')) && req.turns.at(-1).content.includes('lantern') &&
    req.turns.filter(t=>t.content==='What did we name the lantern?').length===1,'Reloaded thread recovers relevant older messages and sends the current request once');
virtueTest.reply(req.id,'Plum.',true);
const other=crypto.randomUUID();
pickChatForContext();
const list=virtueTest.messages.findLast(m=>m.op==='chatHistory' && m.action==='list');
receiveChatHistory({...list,ok:true,threads:[{id:other,title:'Workshop'}]});
el('chat-history').querySelector('[data-chat-id="'+other+'"]').click();
const pendingLoad=()=>virtueTest.messages.findLast(m=>m.op==='chatHistory' && m.action==='load');
const interrupted=pendingLoad();
resumeChatHistoryAfterFreeze(false);
const load=pendingLoad();
assert(load.id===other && load.requestId!==interrupted.requestId,'Resuming an interrupted attachment reads the same chat under a fresh request ID');
receiveChatHistory({...interrupted,ok:true,record:{id:other,title:'Superseded attachment',messages:[{role:'user',text:'Old contents.'}]}});
assert(el('chat-history').open && !panel.querySelector('.chat-saved-name'),'A stale response cannot attach the old transcript or close the picker');
receiveChatHistory({...load,ok:true,record:{id:other,title:'Workshop',messages:[{role:'user',text:'The class is Thursday.'}],input:'UNSENT PRIVATE DRAFT'}});
assert(panel.querySelector('.chat-source-list').textContent.includes('Workshop') && log.textContent.includes('Plum.'),
    'Attaching a saved chat leaves the current thread open');
ask('Which day was the class?');
req=virtueTest.messages.findLast(m=>m.op==='fixtureContext');
assert(req.chatExcerpts[0].excerpt.includes('Thursday') && !JSON.stringify(req).includes('UNSENT PRIVATE DRAFT') &&
    req.sources.length===0,'An attached conversation sends its messages independently of writing and unsent drafts');
virtueTest.reply(req.id,'Thursday.',true);
restoreChatHistoryRecord({scope:'chat',messages:[{role:'user',text:'turn on light mode'},
    {role:'assistant',label:'Virtue',text:'Use light appearance'},{role:'assistant',label:'Virtue',text:'Use light appearance'}]});
assert(log.children.length===2,'Legacy duplicate command result appears once on reopen');
return 'Older turns, saved-chat attachment, private drafts, historical command deduplication.';
