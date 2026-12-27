const library={currentId:'fixture',journals:[{id:'fixture',name:'Synthetic'},{id:'empty',name:'Empty'}]};
const long='🌿 café '.repeat(4000)+'A goldfinch returned.';
const first={id:'long',title:'Garden',date:'2025-04-01',blocks:[paragraph(long)]};
const second={id:'same-title',title:'Garden',date:'1990-03-02',blocks:[{...paragraph('One seed.'),quote:true}]};
const third={id:'unwritten',title:'',date:'2000-05-05',blocks:[paragraph('')],attachments:[{type:'image',name:'fixture.jpg'}]};
loadJournal(library,[first,second,third]);
openReflect(); reflectModels(['First model','Second model']);
const turn=virtueTest.beginChatTurn('What changed across all my entries?');
const definition=turn.tools.find(t=>t.name==='review_journal');
assert(definition?.parameters.required.join(',')==='question' && !turn.context.includes('goldfinch'),
    'Whole-journal review is available to the model without automatically attaching entry bodies');
const call=await virtueTest.requestChatTool(turn,'review_journal',{question:turn.question});
const picker=el('reflection').querySelector('.sr-model select');
picker.value='Second model'; picker.dispatchEvent(new Event('change'));
const snapshot=chatReviewJournal(turn.id);
assert(snapshot.scope==='journal' && snapshot.model==='First model' && !snapshot.chatExcerpts.length &&
    snapshot.sources.map(s=>s.entryId).join(',')==='long,same-title,unwritten' &&
    snapshot.sources[0].text===long && snapshot.sources[1].date===second.date && snapshot.sources[1].title===second.title &&
    snapshot.sources[1].text==='> One seed.' && snapshot.sources[2].text==='',
    'Review receives all writing in source order, including the end of a long Unicode paragraph, with the model chosen at send time');
assert(dispatchVirtueTool('review_journal',{question:'What changed?'},journalId).native && chatReviewJournal('').model==='Second model',
    'The local CLI shares the review tool and uses the current model');
chatJournalReviewProgress(turn.id,'Reading journal text · 2 of 4');
assert(el('reflection').textContent.includes('Reading journal text · 2 of 4'),'The active review shows its native batch progress');
const result={answer:'The later writing mentions a goldfinch.',entriesReviewed:3};
const done=await virtueTest.completeChatTool(turn,call,result);
assert(JSON.parse(done.results[0].result).entriesReviewed===3,'The agent receives the review and completed entry count');
finishSDKJournalTurn(turn.id,{answer:result.answer});
const history=captureChatHistoryRecord(), saved=history.messages.at(-1);
assert(saved.entriesReviewed===3 && saved.toolActivity[0].entriesReviewed===3 && !JSON.stringify(history).includes('A goldfinch returned.'),
    'The saved chat keeps whole-journal coverage without copying source text');
restoreChatHistoryRecord(history);
assert(el('reflection').textContent.includes('Reviewed 3 journal entries'),'Reopened chats retain the review receipt');
const read=virtueTest.beginChatTurn('Read the end of the long passage.');
const pageCall=await virtueTest.requestChatTool(read,'read_entry',{entryId:first.id,limit:64000});
const pageReply=await virtueTest.completeChatTool(read,pageCall);
const page=JSON.parse(pageReply.results.at(-1).result);
assert(page.nextOffset===null && page.blocks[0].text===long,'A full Unicode page reaches the model with no missing middle or tail');
finishSDKJournalTurn(read.id,{answer:'A goldfinch returned.'});
loadJournal({...library,currentId:'empty'},[]);
let stale=false;
try { chatReviewJournal(turn.id); } catch { stale=true; }
assert(stale && !chatReviewJournal('').sources.length,'Journal switches invalidate the old review and exclude the unsaved draft in an empty journal');
