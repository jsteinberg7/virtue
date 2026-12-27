loadJournal({currentId:'sample',journals:[{id:'sample',name:'Sample'}]},[
    {id:'a',title:'Shore',date:'2026-01-02',blocks:[paragraph('Synthetic')]}]);
virtueTest.clearMessages();
command('import-new');
assert(virtueTest.messages.some(m=>m.op==='importNew' && m.journalId==='sample'),'Open additions preview for the current journal');
assert(!virtueTest.messages.some(m=>m.op==='import'),'Never fall back to a full import');
virtueTest.clearMessages();
command('verify-import');
assert(virtueTest.messages.some(m=>m.op==='verifyImport' && m.journalId==='sample'),'Compare against the active journal');
assert(!virtueTest.messages.some(m=>m.op==='import' || m.op==='importNew'),'Verification never starts a write flow');
