const catalog = {currentId:'personal',journals:[{id:'personal',name:'Personal'},{id:'business',name:'Business'}]};
const fixture = id => ({id,title:'Entry '+id,date:'2026-12-07',blocks:[{id:id+'-text',type:'text',text:'Synthetic paragraph'}]});
const data = [fixture('first'),fixture('second')];
loadJournal(catalog,data);
const dialog = el('entry-attachments-dialog');
const rows = () => [...el('entry-attachment-list').querySelectorAll('.attachment-open')];
const titleButton = id => section(id).querySelector('.entry-attachments');
const attached = id => entries.find(entry=>entry.id===id).attachments || [];
const messages = op => virtueTest.messages.filter(message=>message.op===op);
function choose(source) {
    el('entry-attachments-'+source).click();
    const request = messages('chooseEntryAttachments').at(-1);
    assert(request?.source===source && typeof request.requestId==='string' && request.requestId.length,
        'Choosing '+source+' starts an identifiable request');
    return request;
}
async function openList(id) {
    if (dialog.open) { dialog.close(); await frames(1); }
    titleButton(id).click();
    if (el('photo-gallery').open) el('photo-gallery-manage').click();
    assert(dialog.open,'Title opens a keyboard-accessible attachment dialog');
}
const photos = Array.from({length:10},(_,index)=>({
    photoId:'fixture-'+index+'/L0/001',type:index===9?'video':'image',name:'Memory '+index
}));
const copied = {type:'image',src:'photos/coast.jpg',name:'Copied picture'};
const untouched = JSON.stringify(data[1].blocks);
await openList('second');
const first = choose('photos');
assert(first.entryId==='second' && first.journalId==='personal','Picker is scoped to the clicked title');
select('first');
finishEntryAttachments(first.requestId,photos);
await frames(1);
assert(!dialog.open && attached('second').length===10 && !attached('first').length,
    'Ten selected items collapse onto the original entry even if the active entry changes');
assert((titleButton('second').textContent+' '+titleButton('second').getAttribute('aria-label')).includes('10'),
    'The title exposes the attachment count');
assert(!section('second').querySelector('img,video,audio') && JSON.stringify(data[1].blocks)===untouched,
    'Entry-level media never expands or changes the writing');
finishEntryAttachments(first.requestId,photos);
assert(attached('second').length===10,'A replayed picker completion cannot add attachments twice');

await openList('second');
assert(rows().length===10 && !messages('previewEntryPhoto').length,'Opening the list does not fetch referenced assets');
const duplicates = choose('photos');
finishEntryAttachments(duplicates.requestId,[photos[0],photos[9],photos[9]]);
assert(dialog.open && attached('second').length===10,'A second picker selection skips already linked photos and videos');
rows()[9].click();
const preview = messages('previewEntryPhoto').at(-1);
assert(preview?.photoId===photos[9].photoId && preview.entryId==='second' && preview.journalId==='personal',
    'Opening a linked video explicitly requests that Photos asset');
const error = 'This item is unavailable in Apple Photos.';
finishEntryPhotoPreview(preview.requestId,error);
assert(el('entry-attachment-status').textContent.includes(error) && attached('second').length===10,
    'An unavailable original reports the problem and retains the saved reference');
const cancel = choose('files');
finishEntryAttachments(cancel.requestId,[]);
await openList('second');
assert(rows().length===10,'Cancelling a picker preserves existing references');
const files = choose('files');
finishEntryAttachments(files.requestId,[copied,{type:'audio',src:'../media/recording.m4a',name:'Recording'}]);
await frames(1);
assert(attached('second').length===12 && !dialog.open,'Multiple copied files can be attached as a single collapsed batch');
flushJournalSave(true);
const saved = messages('save').at(-1);
const savedLinks = JSON.parse(saved.snapshot)[1].attachments.filter(item=>item.photoId);
assert(saved.journalId==='personal' && savedLinks.length===10 &&
    savedLinks.every((item,index)=>item.photoId===photos[index].photoId && !Object.hasOwn(item,'src')),
    'Autosaved linked photos contain references with no local media paths');
loadJournal(catalog,JSON.parse(saved.snapshot));
await openList('second');
assert(rows().length===12 && rows().at(-1).textContent.includes('Recording'),'Both media sources survive reopening');
rows()[10].click();
assert(el('photo-gallery').open && el('photo-gallery-image').querySelector('img')?.getAttribute('src')===copied.src,
    'A copied picture opens in the full gallery on demand');
el('photo-gallery-close').click();
assert(dialog.open && document.activeElement===rows()[10],'Closing a gallery returns focus to its attachment row');
el('entry-attachment-list').querySelector('.attachment-remove').click();
assert(attached('second').length===11 && !attached('second').some(item=>item.photoId===photos[0].photoId),
    'Removing a reference affects only its journal attachment');
flushJournalSave(true);
const removed = messages('save').at(-1);
assert(JSON.parse(removed.snapshot)[1].attachments.length===11,'The removal is saved');
const pending = choose('photos');
loadJournal({...catalog,currentId:'business'},[fixture('second')]);
finishEntryAttachments(pending.requestId,photos);
assert(attached('second').length===0 && !dialog.open,'A stale picker cannot attach private media to a different journal');

el('insert-menu-button').click();
el('attach').click();
assert(messages('choose').length===1 && !el('insert-menu').getClientRects().length,'Selecting media closes Insert and opens the inline picker');
insertMedia([copied],null);
assert(section('second').querySelector('img') && !attached('second').length,
    'Inline images remain in the body and separate from title attachments');
return 'Ten linked Photos items, multiple files, scoped picker and preview, autosave, reload, removal and inline media.';
