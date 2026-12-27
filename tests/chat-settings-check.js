const library={currentId:'one',journals:[{id:'one',name:'Sample'}]};
const start={id:'a',date:'2026-01-01',title:'First',blocks:[paragraph('The blue boat.')]};
const later={id:'b',date:'2026-01-02',title:'Next',blocks:[paragraph('The red boat.')]};
loadJournal(library,[start,later]);
select(start.id);
openReflect();
reflectModels(['Fixture']);
async function tool(turn,name,args={}) {
    const call=await virtueTest.requestChatTool(turn,name,args);
    const result=await virtueTest.completeChatTool(turn,call);
    return JSON.parse(result.results.at(-1).result);
}
const question=virtueTest.beginChatTurn('What do you think about this entry?');
select(later.id);
for (const args of [{},{entryId:'current'},{entryId:start.title},{entryId:start.date}]) {
    const value=await tool(question,'read_entry',args);
    assert(value.id===start.id && value.blocks[0].text==='The blue boat.','Resolve the open entry at send time');
}
virtueTest.reply(question.id,'A blue boat.');
const prefs=virtueTest.beginChatTurn('Turn on WPM');
const before=await tool(prefs,'get_settings');
assert(typeof before.wpm==='boolean' && typeof before.photoSuggestions==='boolean' &&
    !JSON.stringify(before).includes('boat'),'Preferences contain no writing');
await tool(prefs,'set_setting',{key:'wpm',value:'true'});
assert((await tool(prefs,'get_settings')).wpm===true,'WPM change visible via shared settings');
const fake='set_setting(key="wpm",value="false")';
streamSDKJournalAnswer(prefs.id,fake);
virtueTest.reply(prefs.id,fake);
assert(captureChatHistoryRecord().messages.at(-1).text==='Typing speed is on.' && virtueSettingsSnapshot().wpm,
    'Printed syntax cannot change a preference and chat shows the real tool receipt');
for (const [key,id] of [['touchID','touch-id-enable'],['automaticBackups','automatic-backups-on'],['localAgent','local-agent-on']]) {
    const args={key,value:'true'};
    let blocked=false;
    try { performVirtueTool('set_setting',args); } catch { blocked=true; }
    assert(blocked,'No external access to native security settings');
    const requests=()=>virtueTest.messages.filter(m=>m.op==='sensitiveSetting' && m.id===id).length;
    const turn=virtueTest.beginChatTurn('Enable '+key);
    const queued=await tool(turn,'set_setting',args);
    assert(queued.id===id && queued.queued && requests()===0,'Native flow waits until the reply');
    virtueTest.reply(turn.id,'Finish in Virtue.');
    assert(requests()===1,'Native flow dispatched once');
}
setAutoBackupStatus({enabled:true,pending:true,running:false,error:'Reconnect your iCloud Drive folder.'});
const retries=()=>virtueTest.messages.filter(m=>m.op==='autoBackup' && m.action==='retry').length;
for (const cancel of [true,false]) {
    const turn=virtueTest.beginChatTurn('Retry iCloud backup');
    const queued=await tool(turn,'run_command',{id:'automatic-backups-retry'});
    assert(queued.queued && retries()===0,'Wait until successful completion to retry');
    if (cancel) el('reflection').querySelector('[aria-label="Stop response"]').click();
    virtueTest.reply(turn.id,'Backup requested.');
    assert(retries()===Number(!cancel),'Canceled turns cannot retry backups');
}
return 'Open entry resolution, chat preferences and protected settings';
