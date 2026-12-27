const catalog={currentId:'fixture',journals:[{id:'fixture',name:'Fixture'},{id:'second',name:'Second'}]};
const makeEntry=()=>({id:'one',date:'2021-04-16',title:'Generated private title',blocks:[paragraph('Generated private writing')]});
const entry=makeEntry(), dialog=el('entry-attachments-dialog'), strip=el('photo-suggestions'), tiles=el('photo-suggestion-tiles');
const setting=el('settings-photo-suggestions'), messages=op=>virtueTest.messages.filter(m=>m.op===op), latest=op=>messages(op).at(-1);
const canvas=node('canvas'); canvas.width=canvas.height=20;
const ctx=canvas.getContext('2d'); ctx.fillStyle='#33998f'; ctx.fillRect(0,0,20,20);
const jpeg=canvas.toDataURL('image/jpeg').split(',')[1];
const row=n=>({photoId:'generated-'+n+'/L0/001',name:'Landscape '+n,thumbnail:jpeg});
const open=()=>showEntryAttachments(entries[0],section(entries[0].id).querySelector('.entry-attachments'));
async function close() { if (dialog.open) dialog.close(); await frames(); }
loadJournal(catalog,[entry]);
assert(setting.checked && !latest('suggestEntryPhotos'),'Suggestions default on without accessing photos during journal load');
showEntryAttachments(entry,document.body,'songs');
assert(strip.hidden && !latest('suggestEntryPhotos'),'Song attachments never request photo suggestions');
await close(); open();
const first=latest('suggestEntryPhotos');
assert(first.journalId==='fixture' && first.entryId===entry.id && first.day==='2021-04-16' &&
    Object.keys(first).sort().join(',')==='day,entryId,journalId,op,requestId' && strip.hidden,
    'Only IDs and the original journal date accompany the request');
const focused=document.activeElement;
await finishPhotoSuggestions(first.requestId,Array.from({length:9},(_,i)=>row(i)));
assert(!strip.hidden && tiles.children.length===6 && tiles.querySelectorAll('canvas').length===6 &&
    !strip.querySelector('[src]') && document.activeElement===focused && !entry.attachments,
    'At most six decoded suggestions appear without moving focus or saving pixels or references');
const expected=row(1);
tiles.children[1].focus(); await virtueTest.key('\r');
const choice=latest('attachSuggestedPhoto');
assert(choice.requestId===first.requestId && choice.photoId===expected.photoId && choice.journalId==='fixture' &&
    choice.entryId===entry.id && choice.choiceId!==first.requestId && !entry.attachments,'Return requests an authenticated link');
tiles.children[0].click();
assert(messages('attachSuggestedPhoto').length===1,'A pending choice blocks accidental duplicate clicks');
finishEntryAttachments(choice.choiceId,[{type:'image',photoId:expected.photoId,name:expected.name},{type:'image',src:'photos/coast.jpg',name:'Extra'}]);
await frames();
assert(!dialog.open && strip.hidden && !tiles.childElementCount && entry.attachments.length===1 &&
    entry.attachments[0].photoId===expected.photoId && !('src' in entry.attachments[0]) && latest('cancelPhotoSuggestions').requestId===first.requestId,
    'Only the chosen verified reference is attached; closing purges the remaining results');
flushJournalSave(true);
const snapshot=latest('save').snapshot;
assert(snapshot.includes(expected.photoId) && !snapshot.includes(jpeg) && !snapshot.includes(row(0).photoId),'Autosave includes only the chosen reference');
await virtueTest.history('undo');
assert(entry.attachments.length===0,'Native Undo removes the new suggested photo after the dialog closes');
await virtueTest.history('redo');
assert(entry.attachments.length===1 && entry.attachments[0].photoId===expected.photoId,'Native Redo restores its link exactly once');
open();
const second=latest('suggestEntryPhotos');
await finishPhotoSuggestions(first.requestId,[row(0)]);
assert(strip.hidden && !tiles.childElementCount,'Stale results are ignored on reopening');
await finishPhotoSuggestions(second.requestId,[expected,row(3),row(3),{...row(4),thumbnail:'https://example.invalid/image'},{...row(5),thumbnail:'data:image/jpeg;base64,'+jpeg}]);
assert(tiles.children.length===1 && tiles.firstChild.getAttribute('aria-label')==='Attach Landscape 3',
    'Duplicates, already attached assets, remote URLs and data URLs produce no visible candidates');
tiles.firstChild.click(); const canceled=latest('attachSuggestedPhoto');
setting.checked=false; setting.dispatchEvent(new Event('change'));
assert(latest('photoSuggestionsEnabled').enabled===false && strip.hidden &&
    latest('cancelPhotoSuggestions').requestId===second.requestId,'Disabling suggestions immediately cancels the current session and purges previews');
finishEntryAttachments(canceled.choiceId,[{type:'image',photoId:row(3).photoId,name:'Ignored'}]);
assert(entry.attachments.length===1,'A pending choice cannot complete after disabling suggestions');
resumePhotoPreviews(true);
await close(); open();
assert(messages('suggestEntryPhotos').length===2,'Opening the attachment dialog while disabled sends no discovery request');
await close();
setPhotoSuggestionsEnabled(true);
assert(setting.checked && messages('photoSuggestionsEnabled').length===1,'Loading the native preference does not write it back');
open(); const preFreeze=latest('suggestEntryPhotos');
await finishPhotoSuggestions(preFreeze.requestId,[row(5)]);
tiles.firstChild.click(); const interrupted=latest('attachSuggestedPhoto');
resumePhotoPreviews();
assert(latest('suggestEntryPhotos')===preFreeze,'Normal activation leaves the suggestion picker and its pending choice alone');
resumePhotoPreviews(true);
const retry=latest('suggestEntryPhotos');
assert(retry.requestId!==preFreeze.requestId && retry.entryId===entry.id && strip.hidden &&
    latest('cancelPhotoSuggestions').requestId===preFreeze.requestId,'Failed lock replaces an interrupted selection in the surviving dialog');
finishEntryAttachments(interrupted.choiceId,[{type:'image',photoId:row(5).photoId,name:'Late'}]);
assert(entry.attachments.length===1 && dialog.open,'A late choice from before the failed lock is ignored');
await finishPhotoSuggestions(retry.requestId,[row(4)]);
assert(tiles.children.length===1,'Fresh authenticated suggestions reappear in the restored dialog');
cancelPhotoSuggestions(); // Native freeze snapshot can clear the JS session before restoration.
resumePhotoPreviews(true);
const old=latest('suggestEntryPhotos');
assert(old.requestId!==retry.requestId,'Restoring an open dialog also works after the native snapshot canceled its suggestions');
const pending=finishPhotoSuggestions(old.requestId,[row(6)]);
loadJournal({...catalog,currentId:'second'},[makeEntry()]); await pending;
assert(strip.hidden && !tiles.childElementCount && latest('cancelPhotoSuggestions').journalId==='fixture' &&
    !entries[0].attachments,'Changing journals discards even an in-flight JPEG decode and cancels using the original journal ID');
open(); const empty=latest('suggestEntryPhotos'); await finishPhotoSuggestions(empty.requestId,[]);
assert(strip.hidden && !tiles.childElementCount,'No matches leaves the attachment UI unchanged');
await close();
return 'Six on-demand previews, date-only request, keyboard selection, authenticated attachment, Undo/Redo, opt-out and late-journal isolation';
