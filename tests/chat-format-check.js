loadJournal({currentId:'personal',journals:[{id:'personal',name:'Fixture'}]},[]);
command('reflect'); reflectModels(['local-model']);
const panel = el('reflection'), box = panel.querySelector('textarea');
box.value = 'What are two ideas?'; box.dispatchEvent(new Event('input'));
panel.querySelector('form').requestSubmit();
await frames();
const request = virtueTest.messages.findLast(m => m.op === 'fixtureContext');
const original = 'Two ideas.\n\n- **Go outside**\n- *Read* <img src="https://invalid.example/photo"> and `<tag>`';
virtueTest.reply(request.id,original,true);
function verify() {
    const answer = panel.querySelector('.chat-answer');
    assert(answer?.querySelectorAll('li').length===2 && answer.querySelector('strong')?.textContent==='Go outside' &&
        answer.querySelector('em')?.textContent==='Read','Model bullets and emphasis render as text formatting');
    assert(!answer.querySelector('img,iframe,a,script') && answer.querySelector('code')?.textContent==='<tag>' &&
        answer.textContent.includes('<img src='),'Reply markup remains inert and cannot load remote content');
}
verify();
const record = window.captureChatHistoryRecord();
assert(record.messages.at(-1).text===original,'Saved chat keeps the model’s original reply');
window.restoreChatHistoryRecord(record);
verify();
return 'Formatted answers, inert markup and faithful conversation history.';
