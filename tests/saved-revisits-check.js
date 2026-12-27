const fixture={currentId:'home',journals:[{id:'home',name:'Home'},{id:'work',name:'Work'}]};
const text='The tide was turning. We waited for daylight.';
const segment={fieldId:'p',start:0,end:20,raw:text.slice(0,20)};
const entry={id:'day',date:'2026-12-08',title:'By the sea',blocks:[{id:'p',type:'text',text}],
    bookmarks:[{id:'old',segments:[{...segment}]}]};
loadJournal(fixture,[entry]);
const field=section(entry.id).querySelector('.prose'), query=el('revisit-question');
const filter=kind=>bookmarkDialog.querySelector('[data-saved-kind="'+kind+'"]').click();
function selectPassage() {
    field.focus(); getSelection().setBaseAndExtent(...textPoint(field,0),...textPoint(field,20)); refreshFormatBar();
}
selectPassage(); command('palette');
commandQuery.value='revisit selection'; commandQuery.dispatchEvent(new Event('input'));
await virtueTest.key('\r'); await frames();
assert(bookmarkDialog.open && document.activeElement===query && el('revisit-excerpt').textContent===segment.raw,
    'Command palette restores the selected passage and opens the optional question');
query.value='What changed with daylight?'; await virtueTest.key('\r'); await frames();
let revisit=entry.bookmarks.find(m=>m.kind==='revisit');
assert(!bookmarkDialog.open && entry.bookmarks.length===2 && revisit.note==='What changed with daylight?' &&
    CSS.highlights.get('revisits').size===1 && CSS.highlights.get('bookmarks').size===1,'A revisit and a legacy highlight coexist');
selectPassage(); command('bookmark');
assert(entry.bookmarks.length===1 && entry.bookmarks[0]===revisit,'Quick highlight toggles independently of a revisit on the same passage');
selectPassage(); el('formatRevisit').click(); query.value='Unsaved'; closeBookmarks();
assert(revisit.note==='What changed with daylight?' && !query.value,'Canceling clears the question draft');
selectPassage(); document.dispatchEvent(new KeyboardEvent('keydown',{key:'r',code:'KeyR',altKey:true,metaKey:true,bubbles:true,cancelable:true}));
assert(bookmarkDialog.open && query.value===revisit.note,'The Revisit shortcut opens the existing question');
closeBookmarks(); openBookmarks(); filter('open');
command('find'); assert(document.activeElement===bookmarkQuery,'Find places the cursor in Saved search');
bookmarkQuery.value='daylight'; bookmarkQuery.dispatchEvent(new Event('input'));
assert(shownBookmarks.length===1 && bookmarkList.textContent.includes('What changed'),'Find revisits by question');
bookmarkList.querySelector('.saved-toggle').click();
assert(revisit.resolved && !shownBookmarks.length && CSS.highlights.get('resolved-revisits').size===1,'Resolving changes the filter and editor decoration');
filter('resolved'); bookmarkList.querySelector('.saved-toggle').click();
assert(!revisit.resolved && !shownBookmarks.length,'Resolved revisits can be reopened');
bookmarkQuery.value=''; bookmarkQuery.dispatchEvent(new Event('input')); filter('open');
bookmarkScope.value='all'; bookmarkScope.dispatchEvent(new Event('change'));
const request=virtueTest.messages.findLast(m=>m.op==='listBookmarks');
receiveLibraryBookmarks(request.id,[{journalId:'work',journalName:'Work',entryId:'x',bookmarkId:'r',title:'Budget',date:'2026-12-07',
    excerpt:'Review the plan',kind:'revisit',resolved:'true',note:'After the vote'}],'');
assert(shownBookmarks.length===1,'Open excludes a resolved revisit from another journal');
filter('resolved');
assert(shownBookmarks.length===1 && bookmarkList.textContent.includes('After the vote') && !bookmarkList.querySelector('.saved-toggle,.bookmark-remove'),
    'Foreign revisits show their state and question and remain read only');
closeBookmarks(); selectPassage(); document.execCommand('delete');
assert(!entry.bookmarks.length,'Deleting the passage removes its revisit');
document.execCommand('undo'); revisit=entry.bookmarks[0];
assert(revisit.kind==='revisit' && !revisit.resolved && revisit.note==='What changed with daylight?' && revisit.segments[0].raw===segment.raw,
    'Native text undo restores revisit identity, question, state, and exact range');
selectPassage(); command('revisit'); query.value=''; el('revisit-form').requestSubmit();
assert(!revisit.note && entry.bookmarks.length===1,'An optional question can be removed without duplicating the revisit');
const saved=structuredClone(entries); loadJournal(fixture,saved);
assert(CSS.highlights.get('revisits').size===1,'Saved revisits repaint after reopening');
const reloaded=entries[0], newField=section(entry.id).querySelector('.prose');
newField.focus(); getSelection().setBaseAndExtent(...textPoint(newField,0),...textPoint(newField,20));
command('revisit');
const snapshot=JSON.stringify(reloaded.bookmarks);
reloaded.blocks[0].text='A replacement sentence.';
el('revisit-form').requestSubmit();
assert(bookmarkDialog.open && bookmarkMessage.textContent.includes('changed') && JSON.stringify(reloaded.bookmarks)===snapshot,
    'A changed passage cannot be saved through a stale question editor');
loadJournal({...fixture,currentId:'work'},[]);
assert(!bookmarkDialog.open && !query.value && !el('revisit-excerpt').textContent,'Switching journals clears a pending revisit');
const longPassage='First line.\n'+'Uninterrupted'.repeat(9)+'\nLast line.';
loadJournal(fixture,[{id:'hill',date:'2026-12-08',title:'A walk',blocks:[paragraph(longPassage)]}]);
const longField=section('hill').querySelector('.prose'), excerpt=el('revisit-excerpt');
longField.focus(); getSelection().selectAllChildren(longField); command('revisit');
bookmarkDialog.style.maxWidth='310px';
const topOfCharacter=i=>{
    const range=new Range();
    range.setStart(excerpt.firstChild,i); range.setEnd(excerpt.firstChild,i+1);
    return range.getBoundingClientRect().top;
};
let priorColor;
for (const theme of ['light','dark']) {
    document.documentElement.dataset.appearance=theme; await frames();
    const quote=excerpt.getBoundingClientRect(), header=bookmarkDialog.querySelector('header').getBoundingClientRect();
    const label=el('revisit-form').querySelector('label').getBoundingClientRect();
    const topGap=quote.top-header.bottom, bottomGap=label.top-quote.bottom;
    assert(topGap>=14 && topGap<=18 && bottomGap>=14 && bottomGap<=18 &&
        Math.abs(quote.left-query.getBoundingClientRect().left)<1,'Revisit quote has balanced spacing and aligns with the question in '+theme);
    assert(excerpt.textContent===longPassage && excerpt.clientWidth>=excerpt.scrollWidth &&
        topOfCharacter(4)<topOfCharacter(16) && topOfCharacter(16)<topOfCharacter(100),
        'Line breaks and long words wrap inside the narrow Revisit form in '+theme);
    const color=getComputedStyle(excerpt).color;
    assert(color!==getComputedStyle(bookmarkDialog).backgroundColor && color!==priorColor && document.activeElement===query,
        'The quote adapts to '+theme+' and the question retains keyboard focus');
    priorColor=color;
}
await virtueTest.key('Escape'); await frames();
assert(!bookmarkDialog.open && !entries[0].bookmarks,'Escape dismisses the quote without creating a revisit');
return 'Legacy highlights, independent revisits, keyboard and palette, questions, filters, foreign scope, text Undo and reopen.';
