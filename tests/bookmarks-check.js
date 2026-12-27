const journals = {currentId:'personal',journals:[{id:'personal',name:'Personal'},{id:'business',name:'Business'}]};
const original = [
    {id:'one',date:'2026-12-06',title:'On the train',blocks:[{id:'p',type:'text',text:'We waited. The station was quiet. Then we left.'}]},
    {id:'two',date:'2026-12-04',title:'The harbor',blocks:[{id:'q',type:'text',text:'The water was calm.'}]}
];
loadJournal(journals, structuredClone(original));
function highlight(entryId,id,from,to) {
    const field = section(entryId).querySelector('[data-field="' + id + '"]');
    field.scrollIntoView(); field.focus({preventScroll:true});
    const {positions} = chatFieldContents(field);
    const sel=getSelection();
    sel.setBaseAndExtent(...runBoundary(positions,from),...runBoundary(positions,to));
    return field;
}
const sentence = 'The station was quiet.';
const startOffset = original[0].blocks[0].text.indexOf(sentence);
let field = highlight('one','p',startOffset,startOffset + sentence.length);
document.dispatchEvent(new KeyboardEvent('keydown',{key:'d',metaKey:true,bubbles:true}));
assert(entries[0].bookmarks?.[0].segments[0].raw === sentence,'shortcut bookmarks the selected sentence');
let mark = entries[0].bookmarks[0];
assert(CSS.highlights.get('bookmarks').size === 1,'highlight is visible');
highlight('one','p',0,0);
document.execCommand('insertText',false,'Today: ');
assert(mark.segments[0].start === startOffset + 7,'bookmark tracks prefix insertion');
const start = mark.segments[0].start;
highlight('one','p',start,start+sentence.length);
document.execCommand('delete');
assert(!entries[0].bookmarks.length,'deleting all marked text removes the bookmark');
document.execCommand('undo');
assert(entries[0].bookmarks[0]?.segments[0].raw === sentence,'native undo restores the bookmark');
mark = entries[0].bookmarks[0];
highlight('one','p',mark.segments[0].start,mark.segments[0].end);
toggleQuote();
assert(entries[0].bookmarks[0].segments[0].fieldId !== 'p','bookmark follows quote conversion');
assert(entries[0].bookmarks[0].segments[0].raw === sentence,'quote keeps precise bookmark text');
highlight('two','q',4,9);
refreshFormatBar(); el('formatBookmarkPassage').click();
assert(entries[1].bookmarks?.[0].segments[0].raw === 'water','toolbar bookmarks a second entry');
const saved = JSON.parse(JSON.stringify(entries));
loadJournal(journals,saved);
assert(CSS.highlights.get('bookmarks').size === 2,'saved marks survive reopening');
command('bookmarks');
assert(el('bookmark-dialog').open && bookmarkList.children.length === 2,'journal-wide list');
bookmarkQuery.value='harbor water'; bookmarkQuery.dispatchEvent(new Event('input'));
assert(bookmarkList.children.length === 1,'bookmark search matches title and selected text');
bookmarkQuery.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true}));
assert(!bookmarkDialog.open && active === 'two' && getSelection().toString() === 'water','Return jumps to exact passage');
command('bookmarks');
bookmarkList.children[1].querySelector('.bookmark-remove').click();
assert(!entries[1].bookmarks.length && CSS.highlights.get('bookmarks').size === 1,'removing one bookmark preserves the other');
bookmarkDialog.close();
loadJournal({...journals,currentId:'business'},[]);
assert(!CSS.highlights.has('bookmarks'),'bookmarks stay in their journal');

const rich = {id:'rich',date:'2021-01-02',title:'Notes',blocks:[{id:'body',type:'text',text:'Alpha beta',
    runs:[{text:'Alpha ',bold:true},{text:'beta',italic:true}]}],
    bookmarks:[{id:'mark',segments:[{fieldId:'body',start:6,end:10,raw:'beta'}]}]};
const next = {id:'next',date:'2021-01-01',title:'More',blocks:[{id:'tail',type:'text',text:'Walk away'}]};
loadJournal(journals,[rich,next]);
const richField=section('rich').querySelector('.prose'), italic=richField.querySelector('em').firstChild;
const selection=getSelection();
const pressed=()=>el('formatBookmarkPassage').getAttribute('aria-pressed') === 'true';
richField.focus({preventScroll:true});
selection.setBaseAndExtent(richField,1,italic,4);
refreshFormatBar();
assert(!el('formatBar').hidden && pressed(),'toolbar recognizes a saved selection at a formatting boundary');
selection.setBaseAndExtent(italic,3,italic,0);
refreshFormatBar();
assert(!pressed(),'partial backward selection is not an exact bookmark');
const all = new Range();
all.selectNodeContents(el('entries'));
selection.removeAllRanges(); selection.addRange(all);
refreshFormatBar();
assert(!pressed(),'cross-entry selection includes an unsaved passage');
togglePassageBookmark();
refreshFormatBar();
assert(pressed(),'each selected entry has a matching bookmark');
el('formatTime').click();
assert(el('writing-times').matches(':popover-open') && el('writing-time-label').textContent==='Selected text · 2 entries','toolbar clock preserves a cross-entry selection');
el('close-writing-times').click();
return 'capture, edit, undo, persisted highlights, formatting boundaries, multi-entry toolbar state, exact jump, removal and isolation';
