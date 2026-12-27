virtueTest.manualAgent = true;
const journal = {currentId:'fixture',journals:[{id:'fixture',name:'Fixture'}]};
loadJournal(journal,[{id:'day',title:'Morning',date:'2026-01-01',blocks:[paragraph('A quiet morning.')] },
    {id:'other',title:'Evening',date:'2025-12-31',blocks:[paragraph('I saw the stars.')]}]);
el('index-entry-day').click();
openReflect();
reflectModels(['Birch','Cedar','Amber'],'Amber');
const panel = el('reflection'), picker = panel.querySelector('select[aria-label="Chat model"]');
const box = panel.querySelector('textarea'), stop = panel.querySelector('[aria-label="Stop response"]');
const last = op => virtueTest.messages.findLast(message => message.op === op);
function send(question) {
    box.value = question;
    box.dispatchEvent(new Event('input',{bubbles:true}));
    box.form.requestSubmit();
    return last('startAgentTurn');
}
function choose(name) {
    assert(!picker.disabled && picker.checkVisibility() && picker.getBoundingClientRect().width>0,'Model picker is available during the reply');
    picker.focus();
    assert(document.activeElement===picker,'The running composer allows focus on its model picker');
    picker.value=name;
    picker.dispatchEvent(new Event('change',{bubbles:true}));
    assert(picker.value===name,'The visible picker accepts the new model');
}
const first=send('What is open?');
assert(first.model==='Amber','Planning captures the submitted model');
choose('Birch');
assert(last('preferredChatModel')?.model==='Birch','A changed model is remembered for the next app launch');
const call=await virtueTest.requestChatTool(first,'current_journal',{});
choose('Cedar');
await virtueTest.completeChatTool(first,call);
assert(last('startAgentTurn').id===first.id && last('startAgentTurn').model==='Amber','Tools stay with the original SDK session');
finishSDKJournalTurn(first.id,{answer:'Morning is open.'});
assert(sentChatMessages().at(-1).label==='Amber','The tool answer credits the submitted model');

const second=send('Tell me about this entry.');
assert(second.model==='Cedar','The next message uses the most recent selection');
choose('Birch');
const reply=second;
assert(reply.model==='Cedar','The discussion request uses its planning model');
streamSDKJournalAnswer(reply.id,'A quiet');
choose('Amber');
reflectModels(['Birch','Cedar','Amber']);
assert(picker.value==='Amber','Refreshing available models preserves the new selection');
stop.click();
panel.querySelector('button.chat-retry').click();
const retry=last('startAgentTurn');
assert(retry.id!==reply.id && retry.model==='Cedar','Retry retains the original streaming model');
virtueTest.reply(retry.id,'A quiet morning.',true);
assert(sentChatMessages().at(-1).label==='Cedar','Final answer identifies the model that produced it');

el('chat-context-toggle').click();
panel.querySelector('.chat-add-journal').click();
const third=send('How many times have I used "quiet" in this journal?');
assert(third.model==='Amber','A change during streaming applies to the next send');
choose('Birch');
const read=chatSourcesFor;
chatSourcesFor=()=>{ throw Error('Planning unexpectedly read journal text'); };
try {
    stop.click();
    const stopped=captureChatHistoryRecord().messages.at(-2);
    assert(stopped.text===third.question && !stopped.receipt,'Stopping before the tool decision records no journal receipt');
    panel.querySelector('button.chat-retry').click();
} finally { chatSourcesFor=read; }
const planningRetry=last('startAgentTurn');
assert(planningRetry.id!==third.id && planningRetry.model==='Amber' &&
    planningRetry.question===third.question && planningRetry.context===third.context,
    'Retry starts a fresh planner with the original model, question and sources');
finishSDKJournalTurn(third.id,{answer:'Stale SDK response'});
assert(!panel.textContent.includes('Stale SDK response'),'A cancelled planner cannot choose discussion for the retried turn');
const countCall=await virtueTest.requestChatTool(planningRetry,'count_occurrences',{query:'quiet',scope:'journal'});
const result=await virtueTest.completeChatTool(planningRetry,countCall);
assert(JSON.parse(result.results.at(-1).result).total===1,'The retried planner can still count without reading the journal as discussion input');
finishSDKJournalTurn(result.id,{answer:'I counted one.'});

send('Try another question.'); stop.click();
assert(panel.querySelector('button.chat-retry'),'Planning can be retried while its context is current');
panel.querySelector('[aria-label="Remove journal"]').click();
assert(!panel.querySelector('button.chat-retry'),'Changing the attachment invalidates a stopped planner');
send('What is open?'); stop.click();
select('other'); select('day');
assert(!panel.querySelector('button.chat-retry'),'Switching entries invalidates the stopped turn even after returning');
el('chat-context-toggle').click();
panel.querySelector('.chat-add-journal').click();
addSavedChatSource({id:crypto.randomUUID(),title:'Fixture chat',excerpt:'Synthetic previous conversation.'});
const fourth=send('Tell me a joke.');
assert(fourth.model==='Birch','Retry leaves the next selected model untouched');
choose('Cedar');
assert(fourth.model==='Birch' && !JSON.stringify(fourth).includes('Synthetic previous conversation.'),
    'General chat starts with source metadata only and the original submitted model');
finishSDKJournalTurn(fourth.id,{answer:'A short joke.'});
return 'Model selection during planning, tools and streaming, original-model retries and attribution, and next-message selection.';
