const catalog={currentId:'sample',journals:[{id:'sample',name:'Sample'}]};
const e={id:'day',date:'2026-01-01',title:'Title',blocks:[paragraph('Blue sky'),paragraph('Quiet night')]};
loadJournal(catalog,[e]);
const [first,last]=section(e.id).querySelectorAll('.prose');
const undo=()=>virtueTest.history('undo'), redo=()=>virtueTest.history('redo');
function selectSky() {
    first.focus();
    getSelection().setBaseAndExtent(...textPoint(first,5),...textPoint(first,8));
    refreshFormatBar();
}
const selected=()=>document.activeElement===first && getSelection().toString()==='sky';
first.focus();
getSelection().collapse(...textPoint(first,8));
await virtueTest.key('x');
await frames();
selectSky();
command('bookmark');
const id=e.bookmarks[0].id;
assert(selected() && e.bookmarks[0].segments[0].raw==='sky','Adding a highlight keeps the original selection');
await undo();
assert(!e.bookmarks.length && selected() && !CSS.highlights.get('bookmarks').size &&
    e.blocks[0].text==='Blue skyx','Undo removes only the highlight, leaving typing and focus intact');
await undo();
assert(e.blocks[0].text==='Blue sky','Undo before a highlight still reaches native typing');
await redo(); await redo();
assert(e.blocks[0].text==='Blue skyx' && e.bookmarks[0].id===id && selected() &&
    CSS.highlights.get('bookmarks').size===1,'Redo restores text and original highlight identity');
el('formatBookmarkPassage').click();
assert(!e.bookmarks.length,'Toolbar removes a highlight');
await undo();
assert(e.bookmarks[0].id===id && selected(),'Undo restores a removed highlight');
await redo();
assert(!e.bookmarks.length && selected(),'Redo removes the highlight again');
await undo();

function revisit(note) {
    selectSky();
    command('revisit');
    el('revisit-question').value=note;
    el('revisit-form').requestSubmit();
}
revisit('Return here');
assert(selected() && e.bookmarks[1].note==='Return here','Saving a revisit restores the passage');
await undo();
assert(selected() && e.bookmarks.length===1 && e.bookmarks[0].id===id,'Undo leaves an overlapping highlight intact');
await redo();
revisit('Updated');
await undo();
assert(e.bookmarks[1].note==='Return here','Undo restores the previous question');
await redo();
assert(e.bookmarks[1].note==='Updated','Redo restores the changed question');
openBookmarks('open');
bookmarkList.querySelector('.saved-toggle').click();
assert(!shownBookmarks.length && e.bookmarks[1].resolved,'Resolve removes an open question from the filter');
await undo();
assert(!e.bookmarks[1].resolved && shownBookmarks.length===1 && document.activeElement===bookmarkQuery,
    'Undo from Saved restores the filtered row and search focus');
await redo();
assert(!shownBookmarks.length && CSS.highlights.get('resolved-revisits').size===1,'Redo resolves it again');
closeBookmarks();
openBookmarks('resolved');
bookmarkList.querySelector('.bookmark-remove').click();
closeBookmarks();
await undo();
assert(!bookmarkDialog.open && selected() && e.bookmarks[1].resolved && e.bookmarks[1].note==='Updated',
    'Removing from Saved remains undoable after closing it');
await redo();
assert(e.bookmarks.length===1 && e.bookmarks[0].id===id,'Redo removes only the revisit');

last.focus();
setPassageRange(passagePoint(last,5),passagePoint(first,5));
const original=getSelection().toString();
command('bookmark');
assert(e.bookmarks[1].segments.length===2 && getSelection().toString()===original,
    'A backward drag stays selected while adding a highlight');
await undo();
assert(e.bookmarks.length===1 && getSelection().toString()===original && last.contains(getSelection().anchorNode),
    'One Undo removes the entire multi-paragraph highlight and keeps the reverse selection');
selectSky(); command('bookmark');
await virtueTest.key('p'); await frames();
await undo(); await undo();
assert(selected() && e.bookmarks[0]?.id===id,'Undo after replacing marked text restores the same selected characters');

return 'Undo and redo highlights, revisits, note editing, Saved filters and native typing across paragraphs.';
