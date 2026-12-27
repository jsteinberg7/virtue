virtueTest.manualAgent=true;
const library={currentId:'dates',journals:[{id:'dates',name:'Example'}]};
const days=Array.from({length:28},(_,index)=>({
    id:'d'+(index+1),title:'Trip',date:'2026-05-'+String(index+1).padStart(2,'0'),
    blocks:[paragraph('Synthetic observation '+(index+1))]
}));
const long='⛵'.repeat(33000)+' End of day.';
days[3].blocks=[paragraph(long)];
days[2].blocks=[{...paragraph('Excluded'),quote:true}];
loadJournal(library,days);
setTimelineOrder('oldest');
openReflect();
reflectModels(['First','Second']);
const args={count:25,question:'What did I observe?'};
const turn=virtueTest.beginChatTurn('Can you read my last 25 entries to answer the question now?');
const def=turn.tools.find(t=>t.name==='read_entries');
assert(def?.parameters.required.includes('count') && def.parameters.required.includes('question') &&
    !turn.context.includes('Synthetic observation'),'Batch reads are advertised without passing bodies by default');
const call=await virtueTest.requestChatTool(turn,'read_entries',args);
const picker=el('reflection').querySelector('.sr-model select');
picker.value='Second'; picker.dispatchEvent(new Event('change'));
const scope=chatReviewJournal(turn.id,args);
assert(scope.total===28 && scope.order==='newest' && scope.offset===0 && scope.model==='First' &&
    scope.sources.length===25 && scope.sources.every((s,i)=>s.entryId==='d'+(28-i)) &&
    scope.sources[24].text===long && !scope.sources.some(s=>s.text.includes('Excluded')),
    'Only requested entries go to the original model, newest first, without truncating long paragraphs');
chatJournalReviewProgress(turn.id,'Reading journal text · 2 of 5');
assert(el('reflection').textContent.includes('Reading journal text · 2 of 5'),'Batches surface progress');
const result={order:'newest',total:28,offset:0,entriesReviewed:25,answer:'A sailing trip.'};
const done=await virtueTest.completeChatTool(turn,call,result);
assert(JSON.parse(done.results.at(-1).result).entriesReviewed===25,'One tool call returns actual coverage');
finishSDKJournalTurn(turn.id,{answer:result.answer});
const history=captureChatHistoryRecord();
assert(!JSON.stringify(history).includes('Synthetic observation'),'History does not copy selected bodies');
restoreChatHistoryRecord(history);
assert(el('reflection').textContent.includes('Read 25 entries · Newest first'),'Reopened chat distinguishes reading from listing');
const earlier=virtueTest.beginChatTurn('What about the first 30 entries?');
const evidence=JSON.parse(earlier.context).previousToolActivity[0].tools[0];
assert(evidence.count===25 && evidence.entriesReviewed===25 && evidence.order==='newest','Follow-up knows prior scope');
const oldest={...args,order:'oldest',count:30};
const next=await virtueTest.requestChatTool(earlier,'read_entries',oldest);
assert(chatReviewJournal(earlier.id,oldest).sources[2].text==='> Excluded','Oldest range preserves quotes');
await virtueTest.completeChatTool(earlier,next,{...result,order:'oldest',entriesReviewed:28});
finishSDKJournalTurn(earlier.id,{answer:'There were 28 available.'});
assert(el('reflection').textContent.includes('Read 28 of 30 requested entries · Oldest first'),'Partial scope is explicit');
const cli=chatReviewJournal('',{...args,offset:27});
assert(cli.model==='Second' && cli.sources.length===1 && cli.sources[0].entryId==='d1' &&
    dispatchVirtueTool('read_entries',args,journalId).native,'CLI shares the range tool');
for (const invalid of [{count:0},{count:1.1},{order:'editor'},{offset:-2},{question:' '},{extra:'ignored'}]) {
    let rejected=false;
    try { chatReviewJournal('',{...args,...invalid}); } catch { rejected=true; }
    assert(rejected,'Invalid requests never widen scope');
}
const stop=virtueTest.beginChatTurn('Read 25 again.');
const pendingCall=await virtueTest.requestChatTool(stop,'read_entries',args);
el('reflection').querySelector('textarea').form.requestSubmit();
await frames();
let stale=false;
try { chatReviewJournal(stop.id,args); } catch { stale=true; }
assert(stale && await pendingCall.result.then(()=>false,()=>true) &&
    el('reflection').textContent.includes('Response stopped.'),'Stopped reads cannot claim completion or return later');
loadJournal(library,[]);
assert(!chatReviewJournal('',args).sources.length,'A blank draft is excluded');
loadJournal(library,Array.from({length:105},(_,i)=>({...days[0],id:'many'+i})));
assert(chatReviewJournal('',{...args,count:105}).sources.length===105,'Title pagination does not cap reading');
return 'Bounded reading, exact ordering, local model pinning, coverage, progress, history, cancellation and CLI';
