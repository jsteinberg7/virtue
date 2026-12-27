const catalog = {currentId:'personal',journals:[{id:'personal',name:'Personal'},{id:'business',name:'Business'}]};
const makeEntry = (title,text,start,end) => ({
    id:'same-entry',title,date:'2026-12-07',blocks:[{id:'p',type:'text',text}],
    bookmarks:[{id:'same-mark',segments:[{fieldId:'p',start,end,raw:text.slice(start,end)}]}]
});
const home=makeEntry('Sunday walk','A red bridge.',2,5);
const work=makeEntry('Team notes','First plan. Second plan.',19,23);
const row={journalId:'business',journalName:'Business',entryId:work.id,title:work.title,date:work.date,
    bookmarkId:work.bookmarks[0].id,excerpt:'plan'};
loadJournal(catalog,[home]);
const changeScope = value => { bookmarkScope.value=value; bookmarkScope.dispatchEvent(new Event('change')); };
const search = value => { bookmarkQuery.value=value; bookmarkQuery.dispatchEvent(new Event('input')); };
const last = op => virtueTest.messages.filter(message=>message.op===op).at(-1);

virtueTest.clearMessages(); openBookmarks();
assert(bookmarkScope.value==='current' && bookmarkList.children.length===1 && !last('listBookmarks'),'default lists only the current journal');
changeScope('all'); const first=last('listBookmarks');
assert(first.id && first.journalId==='personal','All journals explicitly requests bookmark summaries');
changeScope('current'); assert(last('cancelBookmarks').id===first.id,'scope change cancels the previous request');
receiveLibraryBookmarks(first.id,[row],'');
assert(!bookmarkList.textContent.includes('Team notes'),'stale remote results stay out of the current scope');
changeScope('all'); const cancelled=last('listBookmarks'); closeBookmarks(); receiveLibraryBookmarks(cancelled.id,[row],'');
assert(last('cancelBookmarks').id===cancelled.id && !bookmarkList.childNodes.length && !otherBookmarks.length,'closing purges pending results and references');
openBookmarks(); changeScope('all');
receiveLibraryBookmarks(last('listBookmarks').id,[],'Could not read a journal.');
assert(!bookmarkMessage.hidden && bookmarkMessage.textContent.includes('read') && bookmarkList.children.length===1,'failure preserves this journal’s bookmarks');
changeScope('current'); changeScope('all'); receiveLibraryBookmarks(last('listBookmarks').id,[row],'');
assert(bookmarkList.children.length===2,'both journals visible');
search('business team plan');
assert(bookmarkList.children.length===1 && bookmarkList.textContent.includes('Business · Team notes'),'search combines journal name, title, and passage');
assert(!bookmarkList.querySelector('.bookmark-remove'),'foreign removal requires visiting the journal');
assert(!JSON.stringify(chatSourcesFor('journal',active)).includes('Team notes'),'foreign bookmark results never enter chat context');
save(); virtueTest.clearMessages();
bookmarkList.querySelector('.bookmark-go').click();
const messages=virtueTest.messages, jump=last('switchJournal');
assert(messages.findIndex(m=>m.op==='save')>=0 && messages.findIndex(m=>m.op==='save')<messages.indexOf(jump),'flushes pending source changes before journal switch');
assert(jump.fromJournalId==='personal' && jump.id==='business' && jump.bookmark.entryId===work.id && jump.bookmark.bookmarkId==='same-mark','switch uses source, destination, and bookmark IDs');
assert(!bookmarkDialog.open && !otherBookmarks.length && !bookmarkList.textContent && !bookmarkQuery.value,'navigation clears cross-journal snippets and query');
loadJournal({...catalog,currentId:'business'},[work]);
assert(jumpToStoredBookmark(jump.bookmark.entryId,jump.bookmark.bookmarkId),'destination resolves its own bookmark after load');
const selected=getSelection();
assert(selected.toString()==='plan' && selected.getRangeAt(0).startOffset===19,'jump highlights the second occurrence at the saved offsets');
openBookmarks(); assert(bookmarkScope.value==='current' && bookmarkList.querySelector('.bookmark-remove'),'removal available in the destination journal'); closeBookmarks();
assert(!jumpToStoredBookmark('same-entry','removed') && bookmarkDialog.open && !bookmarkMessage.hidden,'stale bookmark reports the missing passage');
return 'opt-in all-journal bookmarks, scoped search, cancellation and cleanup, chat isolation, flush and exact cross-journal jump';
