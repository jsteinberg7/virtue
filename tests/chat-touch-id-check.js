const catalog={currentId:'personal',journals:[{id:'personal',name:'Fixture'},{id:'work',name:'Work'}]};
loadJournal(catalog,[{id:'a',title:'Sample',date:'2026-12-01',blocks:[paragraph('A quiet morning.')]}]);
setStorageProtection(true);
openReflect();
reflectModels(['sample-model']);
const id='touch-id-enable';
const prompts=()=>virtueTest.messages.filter(m=>m.op==='sensitiveSetting' || m.op==='touchID' || m.op==='storageAction');
const start=()=>virtueTest.beginChatTurn('can u turn on fingerprint for me');
async function tool(turn,name,args) {
    const call=await virtueTest.requestChatTool(turn,name,args);
    const result=await virtueTest.completeChatTool(turn,call);
    return JSON.parse(result.results.at(-1).result);
}
function rejects(args) {
    try { dispatchVirtueTool('run_command',args,journalId,'','',''); }
    catch { return true; }
    return false;
}
assert(rejects({id}) && rejects({id:'touch-id-disable'}) && !prompts().length,'External tools cannot prompt for or disable Touch ID');
const denied=virtueTest.beginChatTurn('What is Touch ID?');
const refused=await virtueTest.requestChatTool(denied,'run_command',{id});
chatAgentToolResult(refused.callId,denied.id,denied.journalId,{ok:false,error:{code:'not_requested',message:'Not requested'}});
let rejected=false;
try { await refused.result; } catch { rejected=true; }
finishSDKJournalTurn(denied.id,{answer:'Touch ID unlocks your library with your fingerprint.'});
assert(rejected && !prompts().length,'An unauthorized tool call cannot queue setup');
const first=start();
const {commands}=await tool(first,'list_commands',{query:'fingerprint'});
assert(commands.some(c=>c.id===id && c.available) && commands.some(c=>c.id==='touch-id-disable'),
    'In-app chat finds the enable command by fingerprint');
assert(rejects({id}) && !prompts().length,'A concurrent CLI request cannot borrow a live chat turn');
const queued=await tool(first,'run_command',{id});
assert(queued.queued && !queued.invoked && !prompts().length,'The tool queues setup without claiming enrollment or interrupting the reply');
el('reflection').querySelector('[aria-label="Stop response"]').click();
finishSDKJournalTurn(first.id,{answer:'Late reply'});
assert(!prompts().length,'Stopping cancels queued setup');

const failed=start();
await tool(failed,'run_command',{id});
finishSDKJournalTurn(failed.id,{error:'Interrupted'});
assert(!prompts().length,'A failed turn cannot start enrollment');

const live=start();
await tool(live,'run_command',{id});
finishSDKJournalTurn(live.id,{answer:'Finish setup in the app.'});
finishSDKJournalTurn(live.id,{answer:'Duplicate'});
const [prompt]=prompts();
assert(prompts().length===1 && prompt.op==='sensitiveSetting' && prompt.id===id && prompt.journalId==='personal' && Object.keys(prompt).length===3,
    'One successful reply sends only a native setup request');

const stale=start();
await tool(stale,'run_command',{id});
loadJournal({...catalog,currentId:'work'},[{id:'b',date:'2026-12-02',title:'Other',blocks:[paragraph('Synthetic text.')]}]);
finishSDKJournalTurn(stale.id,{answer:'Late reply'});
assert(prompts().length===1,'Switching journals discards queued setup');
return 'Touch ID discovery, in-app setup after reply, cancellation, failure and journal isolation';
