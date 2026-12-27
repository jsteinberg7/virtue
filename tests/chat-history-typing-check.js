const body=Array(50).fill('tide').join(' ');
const entriesFixture=Array.from({length:250},(_,i)=>({id:'entry-'+i,title:'Walk '+i,date:'2026-12-07',
    blocks:Array.from({length:20},()=>paragraph(body))}));
const catalog={currentId:'sample',journals:[{id:'sample',name:'Sample'}]};
const rows=Array.from({length:1600},(_,i)=>({id:uid(),title:'Field note '+i+(i===1100 ? ' · Zulu' : ''),
    updatedAt:new Date(Date.UTC(2026,11,7)-i*60000).toISOString()}));
const last=action=>virtueTest.messages.findLast(m=>m.op==='chatHistory' && m.action===action);
const respond=(request,fields)=>receiveChatHistory({action:request.action,requestId:request.requestId,
    journalId:request.journalId,id:request.id,ok:true,...fields});
const dialog=el('chat-history'), search=el('chat-history-search'), list=dialog.querySelector('.chat-history-list');
const visibleRows=()=>Array.from(list.querySelectorAll('button[data-chat-id]'));
function labelOf(button) { return button?.dataset.chatId; }
async function until(check,description) {
    for (let i=0;i<50;i++) {
        if (check()) return;
        await frames(1);
    }
    throw Error('Missing '+description);
}
loadJournal(catalog,entriesFixture); openReflect();
el('reflection').querySelector('.chat-history-toggle').click();
respond(last('list'),{threads:rows});
await frames();
assert(dialog.open && document.activeElement===search && labelOf(visibleRows()[0])===rows[0].id,
    'Find a chat opens on the newest result in a 250,000-word journal');
const startScroll=el('stream').scrollTop, measurements=[];
const bridgeMessages=()=>virtueTest.messages.filter(m=>m.op==='chatHistory').length;
const initialMessages=bridgeMessages(), initialCount=visibleRows().length;
async function edit(key,expected) {
    const start=performance.now();
    let keydown,input,handlerEnd,layoutEnd;
    window.addEventListener('keydown',()=>{keydown=performance.now();},{once:true,capture:true});
    search.addEventListener('input',event=>{
        if (!event.isTrusted) throw Error('Expected a native input event');
        input=performance.now();
    },{once:true,capture:true});
    const completed=new Promise(resolve=>window.addEventListener('input',()=>{
        handlerEnd=performance.now();
        list.lastElementChild?.getBoundingClientRect();
        search.getBoundingClientRect();
        layoutEnd=performance.now();
        resolve();
    },{once:true}));
    await virtueTest.key(key); await completed;
    assert(search.value===expected && document.activeElement===search,
        'Native '+key+' immediately updates the search field to '+JSON.stringify(expected));
    measurements.push({dispatch:input-keydown,handler:handlerEnd-input,layout:layoutEnd-handlerEnd,
        total:layoutEnd-start});
}
for (const [i,ch] of Array.from('field').entries()) await edit(ch,'field'.slice(0,i+1));
const broadCount=visibleRows().length;
search.select();
for (const [i,ch] of Array.from('zulu').entries()) await edit(ch,'zulu'.slice(0,i+1));
await until(()=>visibleRows().length===1 && labelOf(visibleRows()[0])===rows[1100].id,'unique search hit');
await edit('x','zulux');
await until(()=>!visibleRows().length && dialog.querySelector('[role=status]').textContent.includes('No matching'),'empty state');
search.select(); await edit('Backspace','');
await until(()=>labelOf(visibleRows()[0])===rows[0].id,'cleared results');
assert(bridgeMessages()===initialMessages && el('stream').scrollTop===startScroll,
    'Filtering and clearing keep the journal in place without reading any saved transcript or re-listing chats');
const broad=measurements.slice(0,5), metric=(field,values)=>values.map(x=>Math.round(x[field])).join(',');
const report='250,000 words; 1,600 saved chats; mounted chat rows '+initialCount+'/'+broadCount+
    '; 5 broad keys (ms): keydown→input '+metric('dispatch',broad)+', filter handlers '+metric('handler',broad)+
    ', forced layout '+metric('layout',broad)+', native request→layout '+metric('total',broad)+
    '; rare key totals '+metric('total',measurements.slice(5,9))+', clear '+Math.round(measurements.at(-1).total);
async function nav(key,predicate,description) {
    await virtueTest.key(key);
    await until(predicate,description);
}
await nav('ArrowUp',()=>document.activeElement.dataset.chatId===rows.at(-1).id,'keyboard access to oldest result');
await nav('ArrowDown',()=>document.activeElement.dataset.chatId===rows[0].id,'wrap to newest result');
// Keep baseline measurements above independent of the number of mounted result nodes.
assert(initialCount<100 && broadCount<100,'Thousands of matches leave a bounded number of accessible result rows mounted');
await nav('End',()=>document.activeElement.dataset.chatId===rows.at(-1).id,'End reaches the oldest result');
await nav('Home',()=>document.activeElement.dataset.chatId===rows[0].id,'Home reaches the newest result');
search.focus(); search.select();
await edit('z','z');
await nav('ArrowDown',()=>document.activeElement.dataset.chatId===rows[1100].id,'focus follows a narrowed query');
await nav('\r',()=>last('load')?.id===rows[1100].id,'Enter opens the matching conversation');
respond(last('load'),{record:{id:rows[1100].id,title:rows[1100].title,messages:[{role:'user',text:'A synthetic note'}]}});
assert(!dialog.open && sentChatMessages().some(m=>m.text==='A synthetic note'),'Enter loads the selected transcript and closes the picker');
return report;
