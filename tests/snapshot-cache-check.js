const catalog={currentId:'sample',journals:[{id:'sample',name:'Example'}]};
const sample=(id,date)=>({id,date,title:'Title',blocks:[paragraph('Fixture')]});
const first=sample('first','2026-02-01'), second=sample('second','2026-02-02');
loadJournal(catalog,[first,second]);
const edit=(entry,text)=>{
    const host=section(entry.id).querySelector('.prose');
    host.focus();
    getSelection().collapse(...textPoint(host,0));
    document.execCommand('insertText',false,text);
};
function verify(label) {
    flushJournalSave();
    const saved=virtueTest.messages.findLast(m=>m.op==='save');
    assert(saved?.snapshot===JSON.stringify(entries),label);
}
edit(first,'🌱');
verify('First snapshot');
edit(first,'two');
edit(second,'other');
verify('Multiple changed entries');
await virtueTest.history('undo');
verify('Undo reaches disk');
await virtueTest.history('redo');
verify('Redo reaches disk');
first.title='Changed';
save();
edit(second,'mixed');
verify('Structural change followed by typing');
first.blocks[0].text='new';
flushJournalSave(true);
assert(virtueTest.messages.findLast(m=>m.op==='save').snapshot===JSON.stringify(entries),'Retry always takes a fresh snapshot');
loadJournal(catalog,[first]);
edit(first,'next');
verify('Reload discards old cache');
return 'Cached entry serialization matches complete snapshots after typing, multiple entries, undo, retry and reload.';
