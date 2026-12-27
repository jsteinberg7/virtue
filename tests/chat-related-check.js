const catalog = {currentId:'personal',journals:[{id:'personal',name:'Personal'},{id:'work',name:'Work'}]};
const anchor = {id:'now',title:'A decision',date:'2026-11-12',blocks:[paragraph('Should I ask for a shorter week?')]};
const past = {id:'prior',title:'Earlier question',date:'2025-04-10',blocks:[
    {...paragraph('Take a breath.\nStart small.'),quote:true}, paragraph('I asked to try four days.') ]};
const staleText = 'I asked to try four days.';
const sourceExcerpt = '> Start small.\n\n' + staleText;
loadJournal(catalog,[anchor,past]);
el('index-entry-'+anchor.id).click();
const panel = el('reflection'), form = panel.querySelector('form');
const input = form.querySelector('textarea'), log = panel.querySelector('.reflect-log');
const requests = () => virtueTest.messages.filter(m => m.op === 'fixtureContext');
function ask(text) {
    input.value=text;
    input.dispatchEvent(new Event('input'));
    form.requestSubmit();
    return requests().at(-1);
}
const chips = panel.querySelector('.chat-source-list');
function attach(selector) {
    el('chat-context-toggle').click();
    panel.querySelector(selector).click();
}
openReflect();
reflectModels(['Local fixture']);
assert(chips.hidden && !requests().length,'Opening chat starts without journal context');
attach('.chat-add-entry');
const local = ask('Look only here');
assert(local.sources.length===1 && !Object.hasOwn(local,'anchorEntryId'),'This entry sends only its own text');
virtueTest.reply(local.id,'Entry-only reply',true,[{entryId:past.id,excerpt:staleText}]);
assert(!log.querySelector('.chat-found'),'Entry-only answers do not render journal search results');
const question='When else have I had thoughts like the ones in this entry, and what did I end up doing?';
const request=virtueTest.beginChatTurn(question);
const context=JSON.parse(request.context);
assert(request.journalId==='personal' && context.openEntry.title===anchor.title && context.openEntry.date===anchor.date &&
    !Object.hasOwn(context.openEntry,'id') && !Object.hasOwn(context.openEntry,'entryId') &&
    context.attachedEntries.some(e=>e.entryId===anchor.id && e.title===anchor.title) &&
    request.turns.some(t=>t.role==='assistant' && t.content==='Entry-only reply') && !JSON.stringify(request).includes(staleText),
    'The shared planner receives the pinned anchor and prior discussion without whole-journal text');
const good={entryId:'prior',title:'Untrusted label',date:'2099-01-01',excerpt:sourceExcerpt};
async function related(plan,matches,answer) {
    const call=await virtueTest.requestChatTool(plan,'find_related',{entryId:anchor.id,question:plan.question});
    const result=await virtueTest.completeChatTool(plan,call,{matches});
    assert(JSON.parse(result.results.at(-1).result).matches[0].excerpt===matches[0].excerpt,
        'Related evidence reaches the model before it answers');
    finishSDKJournalTurn(result.id,{answer});
}
await related(request,[good,{entryId:'prior',excerpt:'invented'},{entryId:'private-other-journal',excerpt:staleText}],
    'One option was a four-day week.');
const sources = log.querySelector('.chat-found');
assert(sources && sources.parentElement.querySelector('p').textContent.includes('four-day') &&
    sources.querySelectorAll('button').length===1 && sources.textContent.includes(past.title) &&
    !sources.textContent.includes('Untrusted') && sources.textContent.includes('2025'),
    'The actual dated passage is linked below its answer, with unverifiable text and foreign entries discarded');
sources.open=true;
sources.querySelector('button').click();
assert(active==='prior' && Array.from(CSS.highlights.get('chat-reference') || [],r=>r.toString()).join('\n')==='Start small.\n'+staleText &&
    chips.textContent.includes(anchor.title),'The evidence button selects the exact quote and subsequent paragraph');
const follow=virtueTest.beginChatTurn('What changed after that in the other entries?');
assert(JSON.parse(follow.context).attachedEntries.some(e=>e.entryId===anchor.id && e.title===anchor.title) && follow.turns.some(t=>t.content.includes('four-day week')) &&
    panel.querySelector('.chat-entry-source').textContent.includes(anchor.title),'Opening evidence keeps the original entry pinned for follow-up');
await related(follow,[{entryId:'prior',excerpt:staleText}],'The action was asking.');
assert(log.querySelectorAll('.chat-found').length===2,'Follow-up evidence stays on the corresponding turn');
past.blocks[1].text = 'Edited after chat.';
refresh(past);
const latest = Array.from(log.querySelectorAll('.chat-found')).at(-1);
latest.open=true;
latest.querySelector('button').click();
assert(active==='prior' && panel.querySelector('.reflect-guidance').textContent.includes('exact passage'),
    'Changed text opens the right entry and explains why its original excerpt cannot be selected');
const canceled=virtueTest.beginChatTurn('Look for another example');
chips.querySelector('.chat-remove').click();
assert(virtueTest.messages.some(m=>m.op==='cancelReflect' && m.id===canceled.id),'Changing scope cancels an in-flight search');
finishSDKJournalTurn(canceled.id,{answer:'STALE SEARCH'});
assert(!log.textContent.includes('STALE SEARCH') && log.querySelectorAll('.chat-found').length===2,'Canceled evidence is discarded while previous completed evidence is preserved');
attach('.chat-add-entry');
const previous=virtueTest.beginChatTurn('Before switching');
const work={id:'now',date:'2026-12-01',title:'Work only',blocks:[paragraph('Synthetic work writing.')]};
loadJournal({...catalog,currentId:'work'},[work]);
finishSDKJournalTurn(previous.id,{answer:'CROSSED JOURNALS'});
openReflect();
assert(chips.hidden && !log.textContent && !panel.querySelector('.chat-found'),'Switching journals clears responses and turns off journal search');
attach('.chat-add-entry');
virtueTest.manualAgent=false;
const fresh = ask('What other work ideas recur?');
assert(fresh.sources.length===1 && fresh.sources[0].text===work.blocks[0].text && fresh.turns.length===1,
    'The same entry ID in a different journal has its own source and conversation');
return 'Ordinary journal search, pinned follow-ups, per-answer excerpts, exact quote jumps and stale-response isolation.';
