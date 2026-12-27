const catalog = {currentId:'fixture',journals:[{id:'fixture',name:'Fixture'}]};
const filler = 'pebble '.repeat(887);
const privateMarker = 'SYNTHETIC_BODY_MARKER';
const entriesForTest = Array.from({length:282}, (_,index) => ({
    id:'day-'+index,
    title:'Day '+index,
    date:new Date(Date.UTC(2026,11,1-index)).toISOString().slice(0,10),
    blocks:[paragraph(filler)]
}));
const newest = entriesForTest[0], oldest = entriesForTest.at(-1);
newest.blocks = [paragraph('Right right, bright and rights.'),paragraph(filler)];
oldest.title = 'Right?';
oldest.blocks = [paragraph(privateMarker+' RIGHT!'),paragraph(filler)];
const question = 'how many times have i used “right” in this journal';
const panel = el('reflection'), input = panel.querySelector('textarea');
const send = panel.querySelector('[aria-label="Send message"]');
function attach(selector) {
    el('chat-context-toggle').click();
    panel.querySelector(selector).click();
}
async function count(question,args,total) {
    const before=virtueTest.messages.length, plan=virtueTest.beginChatTurn(question);
    assert(plan.model==='Fixture model' && plan.tools.some(t=>t.name==='count_occurrences'),'The selected model can choose exact counting');
    const call=await virtueTest.requestChatTool(plan,'count_occurrences',args);
    const follow=await virtueTest.completeChatTool(plan,call);
    const result=JSON.parse(follow.results.at(-1).result);
    assert(result.total===total && result.query===args.query,'Count all requested occurrences in '+(args.scope || 'attached writing')+'; expected '+total);
    assert(!virtueTest.messages.slice(before).some(m=>JSON.stringify(m).includes(privateMarker)) &&
        !virtueTest.messages.slice(before).some(m=>m.op==='fixtureContext'),'The model obtains the tool total without whole-journal excerpts or chunked reading');
    const answer='The fixture model found '+total+' appearances of '+args.query+'.';
    finishSDKJournalTurn(follow.id,{answer});
    assert(panel.querySelector('.reflect-log').lastElementChild.textContent.includes(answer),'The answer is supplied by the model after it receives the count');
    return answer;
}
loadJournal(catalog,entriesForTest); openReflect(); reflectModels(['Fixture model']);
attach('.chat-add-journal');
assert(panel.querySelector('.chat-source-list').textContent.includes('282'),'All 282 entries are attached');
const answer=await count(question,{query:'right',scope:'journal'},4);
const saved=JSON.parse(JSON.stringify(captureChatHistoryRecord()));
assert(saved.messages.length===2 && saved.turns.length===2 && saved.turns[0].content===question && saved.turns[1].content===answer &&
    saved.messages[1].tools?.includes('count_occurrences'),'The model answer and tool receipt persist in history');
assert(!saved.sourceCatalog.length && JSON.stringify(saved).length<8192 && !JSON.stringify(saved).includes(privateMarker),'Count history stays compact');
const modelCalls=()=>virtueTest.messages.filter(m=>m.op==='startAgentTurn').length;
const sent=modelCalls();
restoreChatHistoryRecord(saved); await frames();
assert(panel.querySelector('.reflect-log').lastElementChild.textContent.includes(answer) && modelCalls()===sent,'Opening a saved count does not repeat inference');
reflectModels([]);
const missing='How many times have I used "absentword" in this journal?';
input.value=missing; input.dispatchEvent(new Event('input',{bubbles:true}));
await frames(1); input.form.requestSubmit();
assert(send.disabled && !panel.querySelector('.reflect-guidance').hidden && input.value===missing &&
    modelCalls()===sent && captureChatHistoryRecord().messages.length===2,'Without a model, the exact-count question remains an unsent draft');
reflectModels(['Fixture model']); await count(missing,{query:'absentword',scope:'journal'},0);
restoreChatHistoryRecord(null); select(newest.id);
await count('How many times have I used "right" in this entry?',{query:'right',scope:'entry',entryId:newest.id},2);
const body=section(newest.id).querySelector('.prose');
function pinRange(start,end) {
    body.focus(); getSelection().setBaseAndExtent(...textPoint(body,start),...textPoint(body,end)); addSelectionToChat();
}
pinRange(0,5);
await count('Count “right” in the selection',{query:'right',scope:'selection'},1);
pinRange(0,11);
await count('Count the word “right”',{query:'right'},2);
await count(question,{query:'right',scope:'journal'},4);
attach('.chat-add-entry');
await count('Count the word “right” in the attached writing',{query:'right',scope:'attached'},2);
const interpretation=virtueTest.beginChatTurn('How many times did I make a decision that felt right in this entry?');
virtueTest.modelInput(interpretation,true);
const request=virtueTest.messages.findLast(m=>m.op==='fixtureContext');
assert(request.sources.some(source=>source.entryId===newest.id),'The model can choose interpretation for similar wording');
virtueTest.reply(request.id,'Fixture interpretation.',true);
return 'Model-selected counting and synthesis across 282 entries and over 250,000 words, compact history, scopes, and no-model behavior.';
