const catalog = {currentId:'fixture',journals:[{id:'fixture',name:'Fixture'}]};
const makeEntry = (id, date, blocks) => ({id,title:'Unrelated title',date,blocks});
const video = {id:'clip"]',type:'media',items:[
    {type:'video',src:'../media/renamed.mov',name:'Clip.mov',href:'https://example.org/original'},
    {type:'image',src:'../media/../private.png'}, {type:'audio',src:'https://example.org/sound.mp3'}
]};
const chart = {id:'chart',type:'chart',preview:'../media/chart.png',previewPage:19,title:'Unrelated chart label'};
const anchor = paragraph('Unrelated text');
const unrelated = {id:'photo',type:'media',items:[{type:'image',src:'../media/unrelated.png'}]};
const later = makeEntry('later','2026-02-02',[paragraph('Unrelated text')]);
const source = makeEntry('source','2026-02-01',[chart,anchor,unrelated]);
const moved = makeEntry('moved','',[...Array.from({length:45},()=>paragraph('Unrelated text')),video,paragraph('')]);
moved.title='Recovered media';
source.importFingerprint = 'first';
source.importedAt = 1;
source.importReview = {stats:{entries:2},annotations:[
    {kind:'recoveredMedia',entryID:moved.id,blockID:video.id},
    {kind:'sourcePage',entryID:source.id,blockID:chart.id},
    {kind:'missingDrawing',entryID:source.id,blockID:anchor.id}
]};
later.importFingerprint = 'second';
later.importedAt = 2;
later.importReview = {stats:{entries:1},annotations:[{kind:'heading',entryID:later.id}]};
loadJournal(catalog,[later,source,moved]);
const before = JSON.stringify(entries);
virtueTest.clearMessages();
function reports() {
    command('import-reviews');
    return virtueTest.messages.findLast(m=>m.op==='importReviews').records;
}
const [newer,older] = reports();
assert(newer.date===2 && newer.entries.length===1 && !newer.entries[0].blocks.length,
    'A date-only annotation links to one entry without including the body');
const recovered = older.entries.find(e=>e.id===moved.id);
const media = recovered.blocks[0].items;
assert(recovered.title==='Recovered media' && media.length===1 && media[0].src==='../media/renamed.mov' && media[0].name==='Clip.mov',
    'A restored clip uses its current local path');
const blocks = older.entries.find(e=>e.id===source.id).blocks;
assert(blocks.length===2 && blocks[0].preview===chart.preview && blocks[0].previewPage===19 && blocks[1].id===anchor.id,
    'Only the chart preview and missing drawing anchor are needed');
assert(!/unrelated|private|example\.org/i.test(JSON.stringify([older,newer])),
    'History omits unrelated prose, titles, unreferenced blocks, unsafe paths and external links');

enterJournalFocus();
assert(!window.jumpToImportItem('missing',null) && !window.jumpToImportItem(later.id,video.id) &&
    active===later.id && journalIsFocused(),'Missing and mismatched destinations do not disrupt the editor');
assert(window.jumpToImportItem(moved.id,video.id),'An import review can reveal an undated recovered clip');
await frames(3);
const rect = document.activeElement.getBoundingClientRect(), viewport = el('stream').getBoundingClientRect();
assert(active===moved.id && !journalIsFocused() && el('index-entry-'+moved.id).classList.contains('active') &&
    document.activeElement.dataset.block===video.id && rect.top<viewport.bottom && rect.bottom>viewport.top,
    'The exact media block is visible in the stream and its sidebar row selected');
assert(window.jumpToImportItem(source.id,chart.id) && document.activeElement.dataset.block===chart.id,
    'A chart can receive focus even when it has no playback button');
assert(window.jumpToImportItem(source.id,anchor.id) && document.activeElement.dataset.field===anchor.id,
    'A missing drawing can target its place in the entry');
assert(window.jumpToImportItem(later.id,null) && document.activeElement===section(later.id).querySelector('h1'),
    'An entry-level issue reveals its heading');
assert(before===JSON.stringify(entries) && !virtueTest.messages.some(m=>m.op==='save'),'Review navigation does not mutate the import');

delete source.importReview.annotations;
source.importReview.stats.entries = 2;
delete later.importReview.annotations;
later.importReview.stats.entries = 80;
loadJournal(catalog,[later,source,moved,makeEntry('extra','2026-01-03',[unrelated])]);
const legacy = reports();
assert(legacy[0].entries.length===1 && legacy[1].entries.length===2 &&
    legacy[1].entries[1].blocks[0].items[0].name==='Clip.mov',
    'Legacy history uses import boundaries in original order, independent of timeline order');
return 'Media preview metadata, scoped legacy imports, read-only exact entry and block navigation';
