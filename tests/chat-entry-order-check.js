virtueTest.manualAgent=true;
const records=Array.from({length:12},(_,i)=>({
    id:'day-'+i, title:'Day '+(i+1),date:'2026-01-'+String(i+1).padStart(2,'0'),blocks:[paragraph("Synthetic text")]
}));
loadJournal({currentId:'fixture',journals:[{id:'fixture',name:'Example'}]},records);
openReflect();reflectModels(['Synthetic']);
async function list(turn,args) {
    const call=await virtueTest.requestChatTool(turn,'list_entries',args);
    const reply=await virtueTest.completeChatTool(turn,call);
    return JSON.parse(reply.results.at(-1).result);
}
const first=virtueTest.beginChatTurn('Which are the last five?');
const page=await list(first,{limit:5,order:'editor'});
assert(page.items.map(e=>e.date.slice(-2)).join()==='01,02,03,04,05','Oldest-first sidebar sample');
finishSDKJournalTurn(first.id,{answer:'Those were the most recent.'});
const record=captureChatHistoryRecord();
setTimelineOrder('newest');
restoreChatHistoryRecord(record);
assert(el('reflection').textContent.includes('Listed 5 entries · Oldest first'),'Evidence survives reopening and changing sidebar order');
const follow=virtueTest.beginChatTurn('Wait, those were the oldest five, right? Check again.');
const evidence=JSON.parse(follow.context).previousToolActivity[0].tools[0];
assert(evidence.order==='oldest' && evidence.returned===5 && evidence.offset===0 &&
    evidence.firstDate==='2026-01-01' && evidence.lastDate==='2026-01-05' && evidence.total===12 &&
    !JSON.stringify(evidence).includes('Synthetic text'),'Follow-up receives order and dates without extra journal text');
setTimelineOrder('oldest');
const latest=await list(follow,{limit:5});
assert(latest.items.map(e=>e.date.slice(-2)).join()==='12,11,10,09,08' && latest.order==='newest',
    'A fresh lookup defaults to newest even after changing the sidebar back');
finishSDKJournalTurn(follow.id,{answer:'You were right.'});
assert(el('reflection').textContent.includes('Listed 5 entries · Newest first'),'Visible evidence shows the actual fresh order');
return 'Newest and oldest, saved evidence, follow-up after model error, independent sidebar order.';
