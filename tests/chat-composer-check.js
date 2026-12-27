const entry = {id:'walk',date:'2026-12-06',title:'A quiet walk',blocks:[paragraph('I walked to the lake.')]};
loadJournal({currentId:'sample',journals:[{id:'sample',name:'Sample'}]},[entry]);
openReflect(); reflectModels(['Local test model']);
const panel = el('reflection'), form = panel.querySelector('form'), input = form.querySelector('textarea');
const submit = form.querySelector('[aria-label="Send message"]'), cancel = form.querySelector('[aria-label="Stop response"]');
const bounds = node => node.getBoundingClientRect();
await frames();
assert(panel.querySelector('.chat-welcome') && bounds(form).top > bounds(panel).top + panel.clientHeight/4 &&
    bounds(form).bottom < bounds(panel).bottom - panel.clientHeight/5,'A new thread centers the composer in the chat panel');
assert(submit.disabled && cancel.hidden,'The empty composer presents one disabled Send button');
el('chat-context-toggle').click();
await frames();
assert(bounds(el('chat-context-picker')).bottom <= bounds(panel).bottom,'The empty-state context picker fits inside the panel');
panel.querySelector('.chat-add-entry').click();
const question='What stood out about the walk?\n**Tell me more.**';
input.value=question;
input.dispatchEvent(new Event('input',{bubbles:true})); await frames();
submit.click(); await frames();
const request = virtueTest.messages.findLast(m=>m.op==='fixtureContext');
assert(request?.sources[0].entryId===entry.id && !cancel.disabled && !cancel.hidden && submit.hidden,'The assistant-ui Send action submits attached writing and enables Stop');
assert(!panel.querySelector('.chat-welcome') && panel.querySelector('textarea') === input &&
    bounds(form).bottom > bounds(panel).bottom-24,'The same composer stays within reach at the bottom of the thread');
streamSDKJournalAnswer(request.id,'One thing');
await frames();
assert(!panel.querySelector('[data-role="assistant"] .chat-message-actions'),'A partial answer has no copy control');
let copied;
assert(typeof navigator.clipboard?.writeText==='function','The packaged WebKit origin supports clipboard writes');
Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:async value=>{copied=value;}}});
const own=panel.querySelector('[data-role="user"] button[aria-label="Copy your message"]');
assert(own && !own.disabled && !cancel.hidden,'Your sent message can be copied during streaming');
own.focus(); await frames();
assert(document.activeElement===own && own.tabIndex===0,'The copy action is keyboard reachable in the background fixture');
own.click(); await frames();
assert(copied===question && own.dataset.copied==='true' && getComputedStyle(own.parentElement).opacity==='1',
    'Copy preserves the multiline message, excludes attached context and shows confirmation');
cancel.click(); await frames();
assert(virtueTest.messages.filter(m=>m.op==='cancelReflect' && m.id===request.id).length===1,'The assistant-ui Cancel action stops the active model exactly once');
virtueTest.reply(request.id,'Stale text',true);
input.value='Another thought?'; input.dispatchEvent(new Event('input',{bubbles:true})); await frames();
submit.click(); await frames();
const next=virtueTest.messages.findLast(m=>m.op==='fixtureContext');
virtueTest.reply(next.id,'You paused to **look around**.',true); await frames();
const copy=panel.querySelector('button[aria-label="Copy answer"]');
assert(copy && !copy.disabled && !cancel.getClientRects().length,'A completed answer offers an accessible Copy action');
try {
    copy.click(); await frames();
    assert(copied==='You paused to **look around**.' && copy.dataset.copied==='true','Copy preserves the original reply and gives feedback after writing');
    const saved=captureChatHistoryRecord();
    restoreChatHistoryRecord(saved); await frames();
    panel.querySelector('[data-role="user"] button[aria-label="Copy your message"]').click(); await frames();
    assert(copied===question,'Copy in a reopened chat targets the saved message');
} finally { delete navigator.clipboard; }
const requests = () => virtueTest.messages.filter(m=>m.op==='fixtureContext');
assert(requests().length===2,'Two clicks each created a single request');
input.focus(); input.value='First line'; input.dispatchEvent(new Event('input',{bubbles:true}));
input.setSelectionRange(input.value.length,input.value.length);
await virtueTest.key('\r',{shift:true}); await frames();
assert(requests().length===2 && input.value==='First line\n','Native Shift-Return adds a newline and keeps the draft');
await virtueTest.key('x'); await frames();
await virtueTest.key('\r'); await frames();
assert(requests().length===3 && requests().at(-1).turns.at(-1).content==='First line\nx' && !input.value,
    'Native Return sends the multiline draft exactly once');
return 'Centered and docked composer, attached context, assistant-ui Send/Cancel/Copy, native Return and Shift-Return.';
