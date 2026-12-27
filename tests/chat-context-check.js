const catalog = {currentId:'personal',journals:[{id:'personal',name:'Sample'}]};
const first = {id:'one',title:'First day',date:'2026-12-01',blocks:[paragraph('The quiet road led home.')]};
const other = {id:'two',title:'Next day',date:'2026-12-02',blocks:[paragraph('The same road felt familiar.')]};
loadJournal(catalog,[first,other]);
const panel=el('reflection'), log=panel.querySelector('.reflect-log'), box=panel.querySelector('textarea');
const attach = selector => { el('chat-context-toggle').click(); panel.querySelector(selector).click(); };
const chips = panel.querySelector('.chat-source-list');
const ask = text => { box.value=text; box.dispatchEvent(new Event('input')); panel.querySelector('form').requestSubmit(); };
const last = () => virtueTest.messages.findLast(m=>m.op==='fixtureContext');
const answer = text => virtueTest.reply(last().id,text,true);
const receipts = () => [...log.querySelectorAll('.reflect-turn[data-role="user"] > details')];
const disclose = async item => { item.open=true; await frames(2); };
const selectWords = (entry,from,to) => {
    const host=section(entry.id).querySelector('.prose'); host.focus();
    getSelection().setBaseAndExtent(...textPoint(host,from),...textPoint(host,to)); addSelectionToChat();
};
selectWords(first,4,14);
reflectModels(['Fixture']);
ask('What does this sound like?'); answer('It sounds quiet.');
assert(last().sources.length===1 && last().sources[0].text==='quiet road','Chat starts with only the chosen words');
section(other.id).querySelector('.prose').focus(); select(other.id); window.chatActiveEntryChanged?.(other.id);
attach('.chat-add-entry');
assert(panel.querySelector('.chat-source-chip').textContent.includes(other.title),'Add a full entry to the earlier selection');
ask('Does this sound similar?');
assert(last().sources.length===2 && last().turns.length===3 && last().turns[1].content==='It sounds quiet.','Retain prior turns when adding a different entry');
answer('Yes, the road appears again.');
const old = receipts().at(-1);
other.blocks[0].text='Afterward I took the train.'; refresh(other);
await disclose(old);
const detail = [...old.querySelectorAll('.chat-context-source')].find(n=>n.textContent.includes('Next day'));
await disclose(detail);
assert(detail.textContent.includes('same road felt familiar') && !detail.textContent.includes('train') && old.textContent.includes('words'),
    'The turn shows its original exact wording and word count after the entry changes');
attach('.chat-add-journal'); ask('What about the rest?'); answer('The newer entry mentions a train.');
assert(last().sources.length===2 && last().sources.some(s=>s.text.includes('train')) && last().turns.length===5,'Whole journal expands the same conversation');
while (chips.querySelector('.chat-remove')) chips.querySelector('.chat-remove').click(); ask('What did you mean by that?');
assert(last().scope==='chat' && !last().sources.length && last().turns.length===7,'Chat only sends the bounded previous conversation with no additional journal text');
answer('I was referring to the second entry.');
await frames(4);
const saved=JSON.parse(JSON.stringify(captureChatHistoryRecord()));
assert(saved.sourceCatalog.some(s=>s.kind==='entry' && s.hash && !('text' in s)) &&
    saved.sourceCatalog.some(s=>s.kind==='selection' && s.text==='quiet road') &&
    !JSON.stringify(saved.sourceCatalog).includes('same road felt familiar'),
    'History records full-entry fingerprints and exact selected passages without copying entry bodies');
restoreChatHistoryRecord(saved);
const oldReceipt=receipts()[1]; await disclose(oldReceipt);
const originalFull=[...oldReceipt.querySelectorAll('.chat-context-source')].find(n=>n.textContent.includes('Next day'));
await disclose(originalFull);
assert(originalFull.textContent.includes('changed since this message') && !originalFull.textContent.includes('train'),'A changed entry cannot masquerade as the original after reopening chat');
const reopenedSelection=[...oldReceipt.querySelectorAll('.chat-context-source')].find(n=>n.textContent.includes('Selection'));
await disclose(reopenedSelection);
assert(reopenedSelection.textContent.includes('quiet road') && !panel.querySelector('.chat-apply'),'Historical passages remain exact and old messages have no executable actions');
panel.querySelector('.chat-new').click();
// An autosave may already be pending on a slower machine. Its acknowledgement
// queues the final revision, which must also finish before New Chat can open.
const acknowledged=new Set();
while (true) {
    const save=virtueTest.messages.findLast(m=>m.op==='chatHistory' && m.action==='save');
    if (!save || acknowledged.has(save.requestId)) break;
    acknowledged.add(save.requestId);
    receiveChatHistory({...save,ok:true});
    await frames(2);
}
assert(!log.children.length && chips.hidden,'New chat clears transcript and starts without writing');
ask('Let’s talk.'); assert(last().sources.length===0 && last().turns.length===1,'Fresh context-free chat has no earlier turns');

answer('Okay.');
const query=el('chat-context-query'), picker=el('chat-context-picker'), add=el('chat-context-toggle');
box.focus(); box.value='Compare this @'; box.setSelectionRange(box.value.length,box.value.length);
box.dispatchEvent(new Event('input',{bubbles:true}));
assert(!picker.hidden && add.getAttribute('aria-expanded')==='true' && document.activeElement===query,'Typing a bare @ opens Add context at the keyboard');
query.value='next day'; query.dispatchEvent(new Event('input',{bubbles:true}));
query.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true}));
assert(picker.hidden && document.activeElement===box && box.value==='Compare this ' && chips.textContent.includes(other.title),
    'Return attaches the matching entry, removes only the mention marker, and returns to the draft');
add.click(); query.value='no title matches aardvark'; query.dispatchEvent(new Event('input',{bubbles:true}));
assert(!picker.querySelector('.chat-pick-empty').hidden,'The picker reports an unmatched title');
query.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}));
assert(picker.hidden && document.activeElement===box,'Escape dismisses the picker without losing the composer');

const big = Array.from({length:100},(_,i) => ({id:'big'+i,title:'Entry '+i,date:'2026-12-01',
    blocks:[paragraph('field '.repeat(2500))]}));
loadJournal(catalog,big); openReflect(); reflectModels(['Fixture']); attach('.chat-add-journal');
const start=performance.now(); ask('Compare them.');
assert(!panel.querySelector('[aria-label="Stop response"]').hidden && !log.querySelector('.chat-context-text'),'Large-context send paints Stop with source bodies collapsed');
await frames(3);
const bigReq=last(), elapsed=Math.round(performance.now()-start);
assert(bigReq.sources.length===100 && bigReq.sources[99].text.length===15000,'All 250,000 words reach the local bridge');
answer('Fixture answer.'); ask('Continue.'); await frames(3);
assert(chatEntrySource(big[0])===chatEntrySource(big[0]) && log.textContent.length<1500,'Unchanged entry snapshots are shared and the transcript stays compact');
return 'Selected lines, multiple full entries, whole journal, immutable snapshots, exact history, reset, and 250,000 words ('+elapsed+' ms).';
