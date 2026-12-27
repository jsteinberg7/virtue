const catalog={currentId:'m',journals:[{id:'m',name:'Sample'}]};
const entry={id:'a',title:'Private entry',date:'2026-01-01',blocks:[paragraph('A private morning by the copper fountain.')]};
loadJournal(catalog,[entry]); openReflect(); reflectModels(['Local fixture']);
const panel=el('reflection'), log=panel.querySelector('.reflect-log'), chips=panel.querySelector('.chat-source-list');
const attach=selector=>{ el('chat-context-toggle').click(); panel.querySelector(selector).click(); };
assert(chips.hidden,'A populated journal opens without an attached source');
const general=virtueTest.beginChatTurn('Could we talk about choosing a hobby?');
virtueTest.modelInput(general,true);
const discussion=virtueTest.messages.findLast(m=>m.op==='fixtureContext');
assert(discussion.scope==='chat' && !discussion.sources.length && discussion.turns.length===1 && !log.querySelector('details'),
    'Ordinary discussion opens without any journal text');
virtueTest.reply(discussion.id,'Is there something you would like to try?',true);
attach('.chat-add-entry');
for (const question of ['What can you do?','/help','What features are available?']) {
    if (question==='/help') attach('.chat-add-journal');
    const original=chips.textContent, plan=virtueTest.beginChatTurn(question);
    assert(plan.tools.some(t=>t.name==='search_journal') && !JSON.stringify(plan).includes('copper fountain'),
        'The model can describe the actual catalog without reading journal contents');
    const response='The current model received '+question;
    virtueTest.modelInput(plan,false);
    const request=virtueTest.messages.findLast(m=>m.op==='fixtureContext');
    assert(request.scope==='chat' && !request.sources.length,'The chosen chat reply omits attached journal contents');
    virtueTest.reply(request.id,response,true);
    assert(log.lastElementChild.textContent.includes(response) && chips.textContent===original,'A capability query displays the model answer and preserves attachments');
}
chips.querySelector('[aria-label="Remove journal"]').click();
for (const question of ['What can you do to help me understand the copper fountain entry?', 'What can you do? Also, compare my mornings this week.']) {
    const plan=virtueTest.beginChatTurn(question);
    virtueTest.modelInput(plan,true);
    const req=virtueTest.messages.findLast(m=>m.op==='fixtureContext');
    assert(req.sources[0].entryId===entry.id && req.turns.at(-1).content===question,'A mixed request can receive the explicitly attached writing');
    virtueTest.reply(req.id,'A normal reply.',true);
}
return 'All capability questions reach the selected model with its catalog, while reading attached writing requires a model decision.';
