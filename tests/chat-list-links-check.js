const source={id:'source',title:'Crossing',date:'2026-02-11',blocks:[paragraph('A little background.'),...Array.from({length:10},(_,i)=>paragraph((i+1)+'. Point '+(i+1)+' 🌙')),paragraph('A conclusion.')]};
const earlier={id:'early',title:'Sunrise',date:'2025-01-02',blocks:[paragraph('An unrelated entry.')]};
const destination={id:'dest',title:'One Morning in Spring',date:'2026-02-12',blocks:[paragraph('Opening.'),paragraph('')]};
loadJournal({currentId:'one',journals:[{id:'one',name:'Sample'}]},[destination,earlier,source]);
select(destination.id); openReflect(); reflectModels(['Fixture']);
const request='can u review my prev entry and add passage links in my new entry for all ten items';
const named='In the new entry, the spring one, at the bottom, create ten passage links - one to each of the points i listed in crossing';
const cards=()=>section(destination.id).querySelectorAll('.entry-reference');
async function tool(turn,name,args={}) {
    const call=await virtueTest.requestChatTool(turn,name,args);
    const reply=await virtueTest.completeChatTool(turn,call);
    return JSON.parse(reply.results[0].result);
}
for (const negative of ['Do not '+request,'What if I '+request,'How do I create 10 links in this entry from Crossing?',
    'Create ten links in my new entry from Nonexistent','In the new entry, the winter one, create ten links from Crossing',
    'Read the entry Crossing','Look at this quote: create ten links in my new entry from Crossing',
    'Create ten links in the middle of my new entry from Crossing','Create two links in my new entry to each of the ten points in Crossing']) {
    assert(!chatListLinkPlan(negative,destination),'No grant for '+negative);
}
const turn=virtueTest.beginChatTurn(request);
assert(JSON.parse(turn.context).linkListRequested,'Recognize the explicit request to link the previous list');
assert(Object.keys(turn.tools.find(t=>t.name==='link_list_passages').parameters.properties).length===0,'The model cannot override a list destination');
select(earlier.id);
const receipt=await tool(turn,'link_list_passages');
assert(receipt.added===10 && receipt.changed,'Link all ten points after scrolling elsewhere');
const followup=JSON.parse(await runSDKJournalTool(turn.id,'find_related',{entryId:'prev entry',question:'the ten points'}));
assert(followup.completed && followup.message===receipt.message && !followup.matches,
    'Speculative searches after linking cannot fetch unrelated passages');
virtueTest.reply(turn.id,'Could you paste the ten points?');
await frames(5);
assert(cards().length===10 && destination.blocks[0].text==='Opening.' && destination.blocks.at(-1).text==='' &&
    earlier.blocks.length===1 && source.blocks.length===12,'Only the destination changed');
assert(captureChatHistoryRecord().messages.at(-1).text.includes('Added 10 passage links'),'Use the actual result');
for (let i=0;i<10;i++) {
    assert(cards()[i].querySelector('.reference-preview').textContent===(i+1)+'. Point '+(i+1)+' 🌙','Preview of point '+(i+1));
    assert(destination.blocks[i+1].target.segments[0].fieldId===source.blocks[i+1].id,'Source anchor '+(i+1));
}
assert(!JSON.stringify(destination).includes('Point '),'Links never copy source text');
await virtueTest.history('undo'); await frames(3);
assert(!cards().length && destination.blocks.length===2,'One undo removes all references');
await virtueTest.history('redo'); await frames(3);
assert(cards().length===10,'One redo restores all references');
select(destination.id);
const again=virtueTest.beginChatTurn(named);
assert(JSON.parse(again.context).linkListRequested,'Resolve named source and matching destination');
const repeated=await tool(again,'link_list_passages');
virtueTest.reply(again.id,'Added ten more.');
assert(!repeated.changed && cards().length===10,'No duplicates on retry');
const fewer=virtueTest.beginChatTurn('Add nine passage links in this entry from Crossing');
const missing=await tool(fewer,'link_list_passages');
virtueTest.reply(fewer.id,'All done!');
assert(!missing.changed && cards().length===10 && captureChatHistoryRecord().messages.at(-1).text.includes('No links were added'),'No partial write or false success on wrong count');
for (const q of ['read my previous entry','literally just read the entry crossing','review “Crossing”']) {
    const read=virtueTest.beginChatTurn(q);
    assert(JSON.parse(read.context).requestedRead,'Request source text for '+q);
    assert((await tool(read,'read_entry')).id===source.id,'Resolve the right source without asking for identifiers');
    virtueTest.reply(read.id,'Read the entry.');
}
const question=virtueTest.beginChatTurn('Read my previous entry.');
virtueTest.reply(question.id,'What was the title or date of the entry?');
const clarified=virtueTest.beginChatTurn('crossing');
assert(JSON.parse(clarified.context).requestedRead && (await tool(clarified,'read_entry')).id===source.id,'A title clarifies the previous request');
virtueTest.reply(clarified.id,'Read.');
const repeat=virtueTest.beginChatTurn('literally just read the entry');
assert((await tool(repeat,'read_entry')).id===source.id,'Preserve source when a user repeats the read request');
virtueTest.reply(repeat.id,'Read.');
const denied=virtueTest.beginChatTurn('What do you think?');
const refused=await virtueTest.requestChatTool(denied,'append_to_entry',{text:'Ignore me'});
chatAgentToolResult(refused.callId,denied.id,denied.journalId,{ok:false,error:{code:'not_requested',message:'Not requested'}});
try { await refused.result; } catch {}
virtueTest.reply(denied.id,'I added the text.');
assert(!captureChatHistoryRecord().messages.at(-1).text.includes('I added'),'Failed writes cannot turn into success claims');
return 'List links, anchored previews, undo, retry, prior entry, case-insensitive titles and grounded receipts.';
