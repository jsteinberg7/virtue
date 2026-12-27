virtueTest.manualAgent=true;
const library={currentId:'demo',journals:[{id:'demo',name:'Sample'},{id:'next',name:'Next'}]};
const coast={id:'coast',title:'Coast',date:'2026-05-03',blocks:[
    {...paragraph('Two boats'),bulletDepth:2},paragraph('Blue sky')]};
const prior={id:'prior',title:'Hills',date:'2026-05-02',blocks:[paragraph('One tree')]};
const first={id:'first',title:'Hills',date:'2026-05-01',blocks:[paragraph('Clear day')]};
const undated={id:'draft',title:'Undated',date:'',blocks:[paragraph('Cloudy')]};
loadJournal(library,[coast,prior,first,undated]);
setTimelineOrder('newest');
select(coast.id);
openReflect(); reflectModels(['Fixture']);
const turn=virtueTest.beginChatTurn('Calculate my custom statistic.');
const code='window.didRunInEditor=true; return entries.length';
const args={scope:'journal',code};
const inspect=options=>chatSandboxEntries(turn.id,{code,...options});
const rejects=fn=>{try {fn();return false;} catch {return true;}};
const advertises=tools=>tools.some(t=>t.name==='run_js');
assert(advertises(turn.tools) && !advertises(performVirtueTool('list_tools').tools) &&
    rejects(()=>dispatchVirtueTool('run_js',args,journalId)) && rejects(()=>chatSandboxEntries('',args)),
    'Only an active in-app chat can dispatch analysis');
select(first.id);
coast.blocks.push({type:'media',id:'image',items:[{name:'Private photo'}]});
coast.attachments=[{name:'Private file'}];
const [open]=inspect({});
assert(JSON.stringify(open)===JSON.stringify({title:'Coast',date:'2026-05-03',text:'Two boats\nBlue sky',
    blocks:[{text:'Two boats',bulletDepth:2},{text:'Blue sky',bulletDepth:0}]}) &&
    inspect({scope:'previous'})[0].text==='One tree','Only text and depth from the send-time entry and its predecessor');
open.blocks[0].text='Changed';
assert(inspect({scope:'entry',title:' coast '})[0].blocks[0].text==='Two boats' &&
    inspect(args).map(e=>e.date).join()==='2026-05-01,2026-05-02,2026-05-03,' &&
    inspect({...args,from:'2026-05-02',to:'2026-05-03'}).length===2,'Detached snapshots, chronological order and inclusive dates');
for (const input of [{code:' '},{code:'♫'.repeat(5500)},{code:12},{scope:'unsupported'},{scope:'entry'},
    {scope:'entry',title:'Hills'},{scope:'entry',title:'missing'},{scope:'selection'},{title:'Coast'},
    {from:'2026-01-01'},{...args,from:'2026-02-30'},{...args,from:'2026-02-01',to:'2025-01-01'},{entryId:'first'}])
    assert(rejects(()=>inspect(input)),'Invalid requests never widen the snapshot');
const original=first.blocks[0].text;
first.blocks[0].text='♫'.repeat(1400000);
assert(rejects(()=>inspect(args)),'The serialized UTF-8 limit counts both the body and blocks');
first.blocks[0].text=original;
coast.blocks.pop(); delete coast.attachments;
const call=await virtueTest.requestChatTool(turn,'run_js',args);
const panel=el('reflection');
assert(panel.innerText.includes('Analyzing entries…'),'Live analysis status');
const reply=await virtueTest.completeChatTool(turn,call,{entriesAnalyzed:4,result:'private result'});
assert(JSON.parse(reply.results[0].result).result==='private result' && !window.didRunInEditor,'Only native runs the code');
finishSDKJournalTurn(turn.id,{answer:'Done.'});
const saved=captureChatHistoryRecord();
assert(!JSON.stringify(saved).includes('private result') && !JSON.stringify(saved).includes('didRunInEditor') &&
    rejects(()=>inspect(args)),'No code, raw result or continued access after completion');
Object.assign(saved.messages.at(-1).toolActivity[0],{code,result:'private result'});
restoreChatHistoryRecord(saved);
assert(!JSON.stringify(captureChatHistoryRecord()).includes('private result'),'Restore keeps only the entry count');
assert(panel.textContent.includes('Analyzed 4 entries') &&
    chatToolReceipt('run_js',[{tool:'run_js',entriesAnalyzed:1}])==='Analyzed 1 entry','Analysis receipt survives reopening');
const host=section(first.id).querySelector('.prose');
host.focus(); getSelection().setBaseAndExtent(...textPoint(host,0),...textPoint(host,5));
addSelectionToChat();
const selected=virtueTest.beginChatTurn('Analyze my selection.');
const selection=()=>chatSandboxEntries(selected.id,{scope:'selection',code});
assert(selection().length===1 && selection()[0].text==='Clear' && !JSON.stringify(selection()).includes('day'),
    'Only attached highlights are projected');
first.blocks[0].text='Changed';
assert(rejects(selection),'Changed selections are rejected');
first.blocks[0].text=original;
panel.querySelector('[aria-label="Stop response"]').click();
assert(rejects(selection),'Stopped requests lose access');
connectedChatModel('opencode:openai/fixture',null,'Example');
const cloud=virtueTest.beginChatTurn('Analyze my writing.');
assert(!advertises(cloud.tools) && !advertises(performVirtueTool('list_tools',{},cloud.id).tools) &&
    rejects(()=>chatSandboxEntries(cloud.id,args)) && await runSDKJournalTool(cloud.id,'run_js',args).then(()=>false,()=>true),
    'Cloud chats cannot list or invoke the sandbox');
finishSDKJournalTurn(cloud.id,{answer:'Done.'});
const model=panel.querySelector('select[aria-label="Chat model"]');
model.value='Fixture'; model.dispatchEvent(new Event('change'));
const local=virtueTest.beginChatTurn('Analyze my journal.');
const pending=await virtueTest.requestChatTool(local,'run_js',args);
loadJournal({...library,currentId:'next'},[{...coast,blocks:[paragraph('Other journal')]}]);
assert(rejects(()=>chatSandboxEntries(local.id,args)) && await pending.result.then(()=>false,()=>true),
    'Journal changes invalidate pending analysis even if entry IDs overlap');
return 'Chat-only sandbox snapshots, scope, size, privacy, receipts, selection and cancellation.';
