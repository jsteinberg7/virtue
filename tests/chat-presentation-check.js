const fixture=[{id:'sample',date:'2026-09-01',title:'A private journal',blocks:[paragraph('private thoughts '.repeat(500))]}];
loadJournal({currentId:'personal',journals:[{id:'personal',name:'Sample'}]},fixture);
openReflect(); reflectModels(['sample-model']);
const panel=el('reflection'), form=panel.querySelector('form'), log=panel.querySelector('.reflect-log');
for (const source of ['none','.chat-add-entry','.chat-add-journal']) {
    if (source!=='none') { el('chat-context-toggle').click(); panel.querySelector(source).click(); }
    const plan=virtueTest.beginChatTurn('hey!');
    assert(plan.model==='sample-model' && !JSON.stringify(plan).includes('private thoughts'),'Greeting reaches the selected model without entry contents');
    const reply='Hello from the model with '+source;
    virtueTest.modelInput(plan,false);
    const request=virtueTest.messages.findLast(m=>m.op==='fixtureContext');
    assert(request.model===plan.model && request.scope==='chat' && request.sources.length===0 &&
        !request.chatExcerpts,'The model can choose conversation without reading attached documents or saved chats');
    virtueTest.reply(request.id,reply,true);
    assert(log.lastElementChild.textContent.includes(reply),'Greeting displays exactly what the model returned');
    assert(!log.querySelector('.chat-context-details'),'A greeting response needs no empty context receipt');
}
panel.querySelector('[aria-label="Remove journal"]').click();
const ask=virtueTest.beginChatTurn('Hey, what do my notes say about autumn?');
virtueTest.modelInput(ask,true);
await frames();
const last=virtueTest.messages.findLast(m=>m.op==='fixtureContext');
assert(last?.sources?.length===1,'A greeting preceding a journal question can discuss explicitly attached writing');
const wait=panel.querySelector('.reflect-wait');
const loader=wait && getComputedStyle(wait,'::before');
assert(loader && loader.clipPath.startsWith('polygon(') && wait.querySelector('p').textContent.trim(),'Pending reply displays the star and progress text');
assert(loader.animationName===(matchMedia('(prefers-reduced-motion: reduce)').matches ? 'none' : 'chat-breathe'),'The chat star respects Reduce Motion');
assert(!form.querySelector('[aria-label="Stop response"]').hidden,'Pending work can be cancelled from the composer');
form.requestSubmit();
assert(!panel.querySelector('.reflect-wait') && virtueTest.messages.some(m=>m.op==='cancelReflect' && m.id===last.id),'Stopping removes the loader and cancels the active request');
return 'Model-generated greetings, limited planning context, accessible progress and cancellation.';
