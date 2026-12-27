const entry={id:'a',title:'At the harbor',date:'2026-06-01',blocks:[paragraph('A synthetic evening at the harbor.')]};
loadJournal({currentId:'personal',journals:[{id:'personal',name:'Sample'}]},[entry]);
command('reflect');reflectModels(['sample-model']);
const panel=el('reflection'), log=panel.querySelector('.reflect-log'), box=panel.querySelector('textarea'), form=box.form;
function ask(text){box.value=text;box.dispatchEvent(new Event('input',{bubbles:true}));form.requestSubmit();}
const last=()=>virtueTest.messages.findLast(message=>message.op==='fixtureContext');
const replies=()=>[...log.querySelectorAll('.reflect-turn[data-role="assistant"]')];
ask('Tell me about this entry.');
const request=last();
assert(request && panel.querySelector('.chat-thread') && replies().length===1,'The assistant-ui thread creates one pending reply');
streamSDKJournalAnswer(request.id,'First words');
await frames();
const row=replies().at(-1);
assert(row.textContent.includes('First words') && !row.classList.contains('reflect-wait'),'Partial answer is visible before completion');
const read=await virtueTest.requestChatTool(request,'read_entry',{entryId:entry.id});
assert(row.innerText.includes('First words') && !row.classList.contains('reflect-wait'),
    'Starting a tool keeps the streamed answer visible');
streamSDKJournalAnswer(request.id,'  \n');
await frames();
assert(row.innerText.includes('First words'),'An empty stream update keeps the last visible text');
await virtueTest.completeChatTool(request,read);
await frames();
assert(row.innerText.includes('First words') && !row.classList.contains('reflect-wait'),
    'A completed tool keeps the answer visible while the model continues');
streamSDKJournalAnswer(request.id,'First words and an ending.');
virtueTest.reply(request.id,'First words and an ending.',true);
await frames();
assert(replies().length===1 && replies()[0]===row && row.textContent.includes('an ending.'),'Completion preserves the same row');
ask('What else about this entry?');
const stopped=last();
const pendingRead=await virtueTest.requestChatTool(stopped,'read_entry',{entryId:entry.id});
streamSDKJournalAnswer(stopped.id,'An interrupted thought');
await frames();
assert(replies().at(-1).innerText.includes('sample-model') && replies().at(-1).innerText.includes('An interrupted thought'),
    'The first streamed words replace the active tool status with the model answer');
form.requestSubmit(); await frames();
chatAgentToolResult(pendingRead.callId,stopped.id,stopped.journalId,{ok:true,result:{text:'Stale tool result'}});
const canceled=await pendingRead.result.then(()=>false,()=>true);
const interrupted=replies().at(-1);
assert(canceled && interrupted.innerText.includes('An interrupted thought') && interrupted.querySelector('.chat-retry'),
    'Stop during a tool call keeps partial text and offers Retry');
streamSDKJournalAnswer(stopped.id,'obsolete');virtueTest.reply(stopped.id,'obsolete',true);
box.value='An unsent follow-up';box.dispatchEvent(new Event('input',{bubbles:true}));
interrupted.querySelector('.chat-retry').click();
const retried=last();
assert(retried.id!==stopped.id && box.value==='An unsent follow-up' && log.querySelectorAll('[data-role="user"]').length===2,
    'Retry preserves the composer and existing user turn');
virtueTest.reply(retried.id,'A different ending.',true);
await frames();
assert(replies().length===2 && !log.textContent.includes('obsolete'),'Late updates cannot duplicate or overwrite the retried reply');
ask('What about this entry?');
const scrollRequest=last();
streamSDKJournalAnswer(scrollRequest.id,'A quiet line.\n'.repeat(200));
await frames(4);
log.scrollTop=0; log.dispatchEvent(new Event('scroll')); await frames(2);
streamSDKJournalAnswer(scrollRequest.id,'A quiet line.\n'.repeat(220));
await frames(4);
assert(log.scrollHeight>log.clientHeight+50 && log.scrollTop<8,'Reading back keeps the reader in place during live output');
virtueTest.reply(scrollRequest.id,'A quiet line.\n'.repeat(220),true);await frames(3);
assert(log.scrollTop<8,'Finishing an answer keeps the reader in place');
return 'Real assistant-ui thread, stable partial-to-final row, Stop, stale IDs, read-only Retry, draft retention and scroll anchoring.';
