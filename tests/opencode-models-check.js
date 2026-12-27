virtueTest.manualAgent = true;
const catalog={currentId:'fixture',journals:[{id:'fixture',name:'Sample'}]};
loadJournal(catalog,[{id:'sample',title:'Example',date:'2024-02-12',blocks:[paragraph('A paragraph.')]}]);
openReflect();
const panel=el('reflection'), picker=panel.querySelector('select[aria-label="Chat model"]');
const input=panel.querySelector('textarea');
const choose = id => { picker.value=id; picker.dispatchEvent(new Event('change',{bubbles:true})); };
const last = op => virtueTest.messages.findLast(m=>m.op===op);
const remote='opencode:openai/fixture', studio='opencode:lmstudio/sample/model';
const local=['Apple · On Device',studio];
reflectModels([remote,...local],remote);
assert(picker.value===local[0] && ![...picker.options].some(o=>o.value===remote),
       'Saved preferences and discovery cannot select a cloud provider');
choose(studio);
assert(last('preferredChatModel').model===studio && picker.selectedOptions[0].label==='LM Studio · sample/model',
       'LM Studio is selectable and labeled separately');
choose('connect:cloud');
assert(last('connectChatModel')?.journalId===catalog.currentId && picker.value===studio && !last('startAgentTurn'),
       'Opening the native connection sheet never sends a chat or switches the model');
connectedChatModel('','Sign in first.');
assert(panel.querySelector('.reflect-guidance').textContent==='Sign in first.' && picker.value===studio,
       'An unsuccessful sign-in leaves the existing selection intact');
connectedChatModel(remote,'','GPT-5.4');
reflectModels(local,local[0]);
assert(picker.value===remote && picker.selectedOptions[0].label==='Cloud · GPT-5.4' && last('preferredChatModel').model===studio,
       'Native approval is visible and scoped to this session');
const send = () => {
    input.value='Synthetic message';
    input.dispatchEvent(new Event('input',{bubbles:true}));
    input.form.requestSubmit();
    return last('startAgentTurn');
};
const turn=send();
assert(turn.model===remote,'A confirmed cloud selection routes the next chat');
streamSDKJournalAnswer(turn.id,'Working');
await frames();
assert(panel.querySelector('.reflect-log').textContent.includes('Cloud · GPT-5.4') && !panel.textContent.includes('openai/fixture'),
       'The streaming reply shows a cloud name without a provider path');
panel.querySelector('[aria-label="Stop response"]').click();
assert(panel.querySelector('.chat-retry'),'A stopped cloud turn is retryable with current consent');
panel.querySelector('.chat-retry').click();
const retried=last('startAgentTurn');
assert(retried.model===remote && retried.id!==turn.id,'Retry still uses the approved internal model');
finishSDKJournalTurn(retried.id,{answer:'Synthetic answer'});
const saved=captureChatHistoryRecord();
assert(saved.messages.at(-1).label==='Cloud · GPT-5.4','Saved replies keep their readable name');
send();
panel.querySelector('[aria-label="Stop response"]').click();
choose(local[0]);
assert(!panel.querySelector('.chat-retry') && ![...picker.options].some(o=>o.value===remote),
       'Switching to local revokes cloud selection and removes cloud retries');
const next=send();
assert(next.model===local[0],'Subsequent turns stay local');
finishSDKJournalTurn(next.id,{answer:'Local reply'});
reflectModels([],remote);
connectedChatModel(remote,'');
choose('');
assert(!picker.value && !last('preferredChatModel').model,'Cloud can be disconnected without a local model');
connectedChatModel(remote,'');
resetChatSession(); openReflect(); reflectModels(local,remote);
assert(picker.value===local[0],'A journal reset discards cloud selection');
restoreChatHistoryRecord(saved);
assert(sentChatMessages().at(-1).label==='Cloud · GPT-5.4' && picker.value===local[0],
       'Reopening a cloud reply preserves attribution without selecting its model');
saved.messages.at(-1).label='Cloud · anthropic/claude-sonnet-4-6';
restoreChatHistoryRecord(saved);
assert(sentChatMessages().at(-1).label==='Cloud · Claude Sonnet 4.6' && picker.value===local[0],
       'Legacy model paths become readable names without restoring consent');
return 'Cloud consent, error handling, no preference bypass, visible labels, retry revocation, and local fallback';
