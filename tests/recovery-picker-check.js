const catalog = {currentId:'fixture',journals:[{id:'fixture',name:'Sample'}]};
const clip = {id:'clip',type:'media',items:[{name:'Test.wav',type:'audio',src:'../media/fixture.wav'}]};
const owner = {id:'owner',date:'2025-01-01',title:'First',blocks:[paragraph('Synthetic')],
    importFingerprint:'import',importedAt:1,importReview:{stats:{entries:94},coverage:{recoveredMedia:1}}};
const target = {id:'target',date:'2026-11-12',title:'Latest',blocks:[paragraph('Synthetic')]};
const source = {id:'source',date:'',title:'Recovered media',blocks:[clip,paragraph('')]};
const unknown = {id:'unknown',date:'',title:'Unknown',blocks:[paragraph('Synthetic')]};
const others = Array.from({length:90},(_,i)=>({id:'other'+i,title:'Other '+i,date:'2026-02-03',blocks:[paragraph('')]}));
loadJournal(catalog,[owner,...others,target,source,unknown]);
const before = JSON.stringify(entries);
function filter(value) {
    commandQuery.value=value;
    commandQuery.dispatchEvent(new Event('input'));
}
const records=importReviewRecords()[0].entries;
assert(records.find(e=>e.id==='source').blocks[0].movable && records.find(e=>e.id==='unknown').undatedTitle==='Unknown'
    && !JSON.stringify(records).includes('Synthetic'),'Existing imports expose actions without sending prose');
section('source').querySelector('.move-recovered').click();
assert(commandDialog.open && commandDialog.getAttribute('aria-label')==='Move to entry','Inline move opens destination picker');
runRow(pickerItems.findIndex(item=>item.label==='More entries'));
assert(pickerItems.some(item=>item.label==='Previous entries'),'Larger journals can browse all destinations');
filter('Unknown');
assert(!pickerItems.length,'Undated entries are excluded');
filter('Latest');
assert(pickerItems[0].entryId==='target','Filter by title');
el('dismissPalette').click();
assert(!commandDialog.open && !recoveryMove && JSON.stringify(entries)===before,'Cancel preserves all content');
assert(window.chooseRecoveryDestination('source','clip'),'Review action opens the same picker');
filter('2026-11-12');
commandQuery.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true}));
assert(!commandDialog.open && active==='target' && !section('source') && target.blocks.includes(clip)
    && !section('target').querySelector('.move-recovered'),'Enter moves the item and reveals it');
assert(!window.chooseRecoveryDestination('source','clip') && !window.chooseRecoveryDestination('target','clip'),
    'Expired review action cannot move twice');
const updated = importReviewRecords()[0];
assert(updated.review.annotations.some(a=>a.kind==='recoveredMedia' && a.entryID==='target')
    && !updated.entries.find(e=>e.id==='target').blocks[0].movable,'History follows the placed clip');
await frames(); await virtueTest.history('undo');
assert(JSON.stringify(entries)===before && section('source').querySelector('.move-recovered'),'Undo restores the inline move affordance');
command('jump');
filter('Latest');
runRow(0);
assert(active==='target' && JSON.stringify(entries)===before,'Ordinary jump still works after the move');
return 'Review and editor placement by date or title, pagination, cancellation, history, undo and stale actions';
