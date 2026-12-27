const prose = Array(50).fill('fern').join(' ');
const journal = Array.from({length:250},(_,i)=>({
    id:'day-'+i,title:'Observation '+i,date:'2026-12-07',blocks:Array.from({length:20},(_,j)=>({id:'p'+j,type:'text',text:prose}))
}));
const messages=Array.from({length:600},(_,i)=>i%2 ? {role:'assistant',label:'Local model',formatted:true,
    text:'Reply '+i+'\n\n**Observation.** '+prose+'\n\n- First idea\n- Second idea\n\nA final thought.'} :
    {role:'user',label:'You',text:'Question '+i+'\nWhat else stands out? '+prose});
messages[0].text+=' The fjord was remarkable.';
const data={scope:'chat',messages,turns:[]};
loadJournal({currentId:'sample',journals:[{id:'sample',name:'Sample'}]},journal);
openReflect(); reflectModels(['Synthetic model']);
const panel=el('reflection'), input=panel.querySelector('textarea'), log=panel.querySelector('.reflect-log');
const span=(action,layout=()=>log.scrollHeight)=>{const start=performance.now(); action(); layout(); return Math.round(performance.now()-start)};
const times={};
await frames(2);
times.hydrate=span(()=>restoreChatHistoryRecord(data));
await frames(2);
times.nodes=log.querySelectorAll('*').length;
times.turns=log.querySelectorAll('.reflect-turn').length;
assert(times.turns>0 && times.turns<40 && !log.textContent.includes('Question 0\n') &&
    log.textContent.includes('Reply 599') && sentChatMessages().length===600,
    'Opening a long chat shows recent messages and retains the complete thread');
times.repeat=span(()=>restoreChatHistoryRecord(data));
await frames(2);
input.focus(); times.keys=[];
for (const key of 'fjord') {
    const start=performance.now(); await virtueTest.key(key);
    input.getBoundingClientRect(); times.keys.push(Math.round(performance.now()-start));
}
assert(input.value==='fjord','Typing preserves the draft with a long thread');
const contextToggle=el('chat-context-toggle'), picker=el('chat-context-picker'), query=el('chat-context-query');
times.contextOpen=span(()=>contextToggle.click(),()=>picker.getBoundingClientRect());
times.contextKeys=[];
for (const key of '249') {
    const start=performance.now(); await virtueTest.key(key);
    picker.getBoundingClientRect(); times.contextKeys.push(Math.round(performance.now()-start));
}
assert(picker.querySelector('[data-entry-id="day-249"]') && query.value==='249','Context search reaches the final entry');
query.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}));
virtueTest.manualAgent=true;
input.form.requestSubmit();
const run=virtueTest.messages.findLast(m=>m.op==='startAgentTurn');
assert(run?.question==='fjord' && run.turns.some(t=>t.content.includes('The fjord was remarkable.')),
    'Sending recalls a matching earlier message outside the rendered page');
times.stream=[];
const oldFormatter=window.chatAnswerBody;
let paints=0;
window.chatAnswerBody=text=>{ paints++; return oldFormatter(text); };
for(let i=1;i<=8;i++) times.stream.push(span(()=>streamSDKJournalAnswer(run.id,'Streaming **answer** '+prose.repeat(i))));
await frames();
assert(paints<=2 && log.lastElementChild.textContent.includes(prose.repeat(8)),
    'A burst of eight partial replies paints the latest text within one frame');
panel.querySelector('.chat-collapse').click();
const beforeCollapse=paints;
for(let i=0;i<5;i++) { streamSDKJournalAnswer(run.id,'Hidden '+i); await frames(); }
assert(paints===beforeCollapse,'Collapsed chat receives replies without repainting the transcript');
openReflect(); await frames(2);
assert(log.lastElementChild.textContent.includes('Hidden 4'),'Expanding chat catches up to the latest reply');
window.chatAnswerBody=oldFormatter;
finishSDKJournalTurn(run.id,{answer:'Complete **answer**.'});
await frames();
assert(captureChatHistoryRecord().messages.length===602 && log.lastElementChild.textContent.includes('Complete'),'All stored messages survive streaming');
log.scrollTop=log.scrollHeight; log.dispatchEvent(new Event('scroll')); await frames();
const count=log.querySelectorAll('.reflect-turn').length;
const anchor=log.querySelector('.reflect-turn');
log.scrollTop=2;
const beforeTop=anchor.getBoundingClientRect().top;
log.dispatchEvent(new Event('scroll')); await frames(2);
assert(log.querySelectorAll('.reflect-turn').length>count && anchor.isConnected &&
    Math.abs(beforeTop-anchor.getBoundingClientRect().top)<3, 'Scrolling back loads older messages without moving the reading position');
restoreChatHistoryRecord({...data,messages:messages.slice(0,44)}); await frames();
const earlier=log.querySelector('.chat-earlier');
earlier.focus(); await virtueTest.key('\r'); await frames();
const first=log.querySelector('.reflect-turn');
assert(!log.querySelector('.chat-earlier') && first===document.activeElement && first.textContent.includes('Question 0') &&
    first.querySelector('[aria-label="Copy your message"]'), 'Keyboard access reaches the first message with its copy action');
return JSON.stringify(times);
