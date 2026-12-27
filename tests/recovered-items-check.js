const catalog = {currentId:'fixture',journals:[{id:'fixture',name:'Sample'}]};
const item = (type,name,src)=>({id:uid(),type:'media',items:[{type,name,src:'../media/'+src}]});
const clip = item('video','Sample','silent.mov');
clip.items[0].href='https://example.org/clip';
const src=clip.items[0].src;
const recovery={id:'clips',date:'',title:'Recovered media',blocks:[clip,paragraph('')]};
const targetEntry={id:'dest',date:'2026-04-15',title:'Ordinary',blocks:[paragraph('First'),paragraph('')]};
const link={kind:'recoveredMedia',entryID:'clips',blockID:clip.id,mediaType:'video',src:'../media/old.mov',name:'Sample',date:''};
targetEntry.importFingerprint='fixture';
targetEntry.importReview={stats:{entries:2},annotations:[link]};
loadJournal(catalog,[targetEntry,recovery]);
const prose=section('dest').querySelector('.prose');
prose.focus();getSelection().collapse(prose.firstChild,5);
document.execCommand('insertText',false,'!');
await frames();
const original=JSON.stringify(entries);
const revision=saveRevision;
assert(!moveRecoveredItem('clips',clip.id,'clips',src) && !moveRecoveredItem('clips',clip.id,'dest','../media/stale.mov')
    && !moveRecoveredItem('clips',clip.id,'gone',src) && saveRevision===revision,'Reject stale or ambiguous moves without saving');
assert(moveRecoveredItem('clips',clip.id,'dest',src),'The original recovered clip can be placed');
assert(saveRevision===revision+1 && targetEntry.blocks[1]===clip && !targetEntry.blocks.at(-1).text
    && !section('clips') && !el('index-entry-clips') && !entries.includes(recovery),'Only a pristine, empty recovery group disappears');
assert(!isRecoveredItem(targetEntry,clip) && link.entryID==='dest' && link.date===targetEntry.date
    && link.src===src && targetEntry.blocks[1].items[0].href && section('dest').querySelector('.prose')===prose,
    'Links, updated annotation, existing text field and placement survive the move');
assert(active==='dest' && document.activeElement.dataset.block===clip.id,'Moving focuses the exact destination block');
flushJournalSave();
assert(virtueTest.messages.findLast(m=>m.op==='save').snapshot===JSON.stringify(entries),'One autosave captures both changes');
await frames(); await virtueTest.history('undo');
assert(JSON.stringify(entries)===original && section('clips') && el('index-entry-clips') && active==='clips',
    'Undo restores the source, list, original import report and source order');
await virtueTest.history('undo');
assert(targetEntry.blocks[0].text==='First','The preceding text edit still works');
await virtueTest.history('redo');await virtueTest.history('redo');
assert(targetEntry.blocks[0].text==='First!' && targetEntry.blocks[1]===clip && !section('clips'),
    'Redo repeats the move without duplicating content');
await virtueTest.history('undo');

const page=item('image','Original Pages page 42','page.png');
const pages={id:'pages',date:'',title:'Recovered pages',blocks:[paragraph('Page 42'),page,paragraph('')]};
const other={id:'other',date:'2025-01-12',title:'Other',blocks:[paragraph('Existing')]};
targetEntry.importReview={stats:{entries:3,sourcePagesRecovered:1},coverage:{recoveredMedia:1}};
recovery.date='2026-11-30';
loadJournal(catalog,[targetEntry,recovery,pages,other]);
assert(isRecoveredItem(recovery,clip) && moveRecoveredItem('clips',clip.id,'other',src) && section('clips'),
    'Dating a recovery entry keeps the move available and protects its entry');
assert(other.blocks[1]===clip && other.blocks[2]?.text==='' && section('other').lastElementChild.dataset.field===other.blocks[2].id,
    'Appending creates a writable trailing paragraph');
const annotations=targetEntry.importReview.annotations;
assert(annotations.some(a=>a.entryID==='other' && a.blockID===clip.id)
    && annotations.some(a=>a.entryID==='pages' && a.page===42),'Migration preserves the other legacy review links');
assert(moveRecoveredItem('pages',page.id,'other',page.items[0].src) && !section('pages')
    && annotations.every(a=>a.entryID==='other'),'Generated page captions retire with the original group');
await frames(); await virtueTest.history('undo');
assert(pages.blocks[0].text==='Page 42' && pages.blocks[1]===page && annotations.some(a=>a.entryID==='pages'),
    'Undo preserves the source page caption');
await virtueTest.history('undo');
assert(!targetEntry.importReview.annotations && other.blocks.length===1,'Undo leaves the original legacy report intact');

recovery.date='';
recovery.importFingerprint='owned';
recovery.importReview={annotations:[link]};
loadJournal(catalog,[recovery,other]);
assert(moveRecoveredItem('clips',clip.id,'other',src) && entries.includes(recovery) && recovery.importFingerprint==='owned',
    'A source entry carrying import history is never removed');
await frames();await virtueTest.history('undo');
recovery.title='Edited';recovery.blocks.push(paragraph('Keep'));
assert(isRecoveredItem(recovery,clip) && moveRecoveredItem('clips',clip.id,'other',src)
    && recovery.blocks.at(-1).text==='Keep','An anchored clip in a renamed entry moves without affecting prose');
const snapshot = JSON.parse(JSON.stringify(entries));
loadJournal(catalog,snapshot);
assert(!isRecoveredItem(current(),current().blocks[1]) &&
    importReviewRecords()[0].entries.some(e=>e.id==='other' && e.blocks.some(b=>b.id===clip.id)),
    'Reopening restores the moved preview at its destination without a stale recovery action');
const caption=paragraph('Page 8'), diagram=item('image','Diagram','diagram.png');
const drawings={id:'drawings',date:'',title:'Recovered drawings',blocks:[caption,diagram,paragraph('')],
    bookmarks:[{id:'flag',segments:[{fieldId:caption.id,start:0,end:6}]}]};
const owner={id:'owner',date:'2020-02-14',title:'A',blocks:[paragraph('')],importFingerprint:'example',
    importReview:{stats:{entries:2,diagrams:1}}};
loadJournal(catalog,[owner,drawings]);
assert(moveRecoveredItem(drawings.id,diagram.id,owner.id,diagram.items[0].src) &&
    drawings.blocks[0]===caption && owner.importReview.annotations[0].page===8,
    'A bookmarked caption stays at the source while its page number travels with the diagram');
return 'Recovered media placement, legacy annotation links, safe cleanup, autosave, native undo and redo';
