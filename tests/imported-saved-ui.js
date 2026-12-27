// tests/run.sh supplies the journal that ImportCheck committed to disk.
const catalog={currentId:'fixture',journals:[{id:'fixture',name:'Imported journal'}]};
const task='[ToDo] Recheck the tide 🌊 at noon.';
const source=importedEntries.find(entry=>entry.title==='Harbor');
const original=structuredClone(importedEntries);
const mark=source.bookmarks.find(bookmark=>bookmark.kind==='revisit');
const filter=kind=>bookmarkDialog.querySelector('[data-saved-kind="'+kind+'"]').click();
loadJournal(catalog,importedEntries);
assert(active==='existing','The newer fixture entry opens before jumping to the imported TODO');
openBookmarks();
filter('open');
assert(shownBookmarks.length===1 && bookmarkList.querySelector('.bookmark-go').textContent.includes(task),
    'Saved shows the imported task in Open revisits');
filter('highlight');
assert(shownBookmarks.length===1 && bookmarkList.textContent.includes('predictable') && !bookmarkList.textContent.includes(task),
    'The imported yellow highlight remains a separate Saved passage');
filter('open');
bookmarkList.querySelector('.bookmark-go').click();
assert(!bookmarkDialog.open && active===source.id && document.activeElement.dataset.field===mark.segments[0].fieldId &&
    getSelection().toString()===task,'Jump selects the exact imported TODO including its emoji');
openBookmarks(); filter('open');
virtueTest.clearMessages();
bookmarkList.querySelector('.saved-toggle').click();
assert(!shownBookmarks.length,'Resolving the imported task removes it from Open revisits');
filter('resolved');
assert(shownBookmarks.length===1 && bookmarkList.textContent.includes(task),'The imported task is now in Resolved revisits');
const deadline=performance.now()+3000;
while (!virtueTest.messages.some(message=>message.op==='save') && performance.now()<deadline) await frames(1);
const saved=JSON.parse(virtueTest.messages.findLast(message=>message.op==='save').snapshot);
original.find(entry=>entry.id===source.id).bookmarks.find(bookmark=>bookmark.id===mark.id).resolved=true;
assert(JSON.stringify(saved)===JSON.stringify(original),'Autosave preserves every imported field and changes only the resolved flag');
loadJournal(catalog,saved);
openBookmarks(); filter('resolved'); bookmarkList.querySelector('.bookmark-go').click();
assert(active===source.id && getSelection().toString()===task && CSS.highlights.get('resolved-revisits').size===1,
    'Reopening the autosave restores the resolved state and exact jump target');
document.activeElement.blur();
command('import-reviews');
const reviews=virtueTest.messages.findLast(message=>message.op==='importReviews');
assert(reviews.journalId===catalog.currentId && reviews.records.length===1 &&
    reviews.records[0].review.sourceName==='fixture.docx' && reviews.records[0].review.warnings.some(w=>/footnote/i.test(w)),
    'File and palette command reopen the committed review after autosave');
loadJournal({...catalog,currentId:'older',journals:[{id:'older',name:'Older imports'}]},
    [{id:'legacy',title:'Old fixture',date:'2020-01-01',blocks:[paragraph('Fixture')],importFingerprint:'older'}]);
command('import-reviews');
assert(virtueTest.messages.findLast(message=>message.op==='importReviews').records[0].review===null,
    'Legacy imports have no inferred review, and switching journals excludes the previous review');
return 'Imported TODO, independent highlight, Saved filters, exact jump, resolve, autosave and reopen.';
