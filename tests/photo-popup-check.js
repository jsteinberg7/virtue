const text = Array(50).fill('fern').join(' ');
const rows = Array.from({length:250},(_,i)=>({
    id:'fixture-'+i, title:'Entry '+i, date:'2026-12-07',
    blocks:Array.from({length:20},(_,j)=>({id:'p'+j,type:'text',text}))
}));
rows[0].attachments = Array.from({length:10},(_,i)=>({type:'image',name:'Photo '+i,photoId:'fixture-'+i+'/L0/001'}));
loadJournal({currentId:'personal',journals:[{id:'personal',name:'Fixture'}]},rows);
await frames(2);
const messages = op => virtueTest.messages.filter(m => m.op === op);
assert(!messages('prepareMediaFiles').length && !messages('choose').length, 'Opening a 250k-word journal leaves the system file service idle');
const button = section(rows[0].id).querySelector('.entry-attachments');
const picker = el('entry-attachments-dialog'), timings = [];
for (let i=0;i<3;i++) {
    const start = performance.now();
    button.click();
    assert(el('photo-gallery').open,'The gallery is ready during the click');
    el('photo-gallery-manage').click();
    picker.getBoundingClientRect();
    timings.push(Math.round(performance.now()-start));
    assert(picker.open && el('entry-attachment-list').children.length === 10, 'Entry attachments are ready in the opening interaction');
    picker.close();
    await frames(2);
}
const files = el('attach');
const {left,top,width,height} = el('insert-menu-button').getBoundingClientRect();
await virtueTest.mouse('down',left+width/2,top+height/2);
await virtueTest.mouse('up',left+width/2,top+height/2);
assert(files.getClientRects().length,'Insert reveals the inline file button');
function pointer(type) { files.dispatchEvent(new PointerEvent(type,{pointerType:'mouse'})); }
pointer('pointerenter'); pointer('pointerleave');
await new Promise(resolve=>setTimeout(resolve,150));
assert(!messages('prepareMediaFiles').length, 'Passing across the file button does not start the file service');
pointer('pointerenter');
await new Promise(resolve=>setTimeout(resolve,180));
assert(messages('prepareMediaFiles').length === 1 && !messages('choose').length,'Lingering over the file button prepares it without opening a sheet');
command('media');
assert(files.getAttribute('aria-busy') === 'true' && messages('choose').length === 1, 'Keyboard opening immediately acknowledges the click and requests files');
finishOpeningMediaFiles();
assert(!files.hasAttribute('aria-busy'),'Showing or declining the sheet restores the media control');
button.click(); el('photo-gallery-manage').click();
el('entry-attachments-photos').click();
assert(el('entry-attachment-status').textContent.includes('Photos'), 'The Photos request is acknowledged immediately');
const request = messages('chooseEntryAttachments').at(-1);
finishEntryAttachments(request.requestId,[]);
assert(!el('entry-attachment-status').textContent && rows[0].attachments.length === 10, 'Cancellation clears progress and preserves the attachments');
picker.close(); await frames(1);
const note=section(rows[0].id).querySelector('.entry-songs');
note.click();
const songFile=el('song-file');
assert(el('songDialog').open && document.activeElement===el('song-query') && messages('prepareMediaFiles').length===1,
    'Opening Add song focuses the search directly and leaves the audio file picker idle');
songFile.dispatchEvent(new PointerEvent('pointerenter',{pointerType:'mouse'}));
await new Promise(resolve=>setTimeout(resolve,180));
assert(messages('prepareMediaFiles').at(-1).source==='songFile' && !messages('chooseEntryAttachments').some(m=>m.source==='songFile'),
    'Hovering over Choose audio file prepares an audio-only picker without opening it');
songFile.click();
const audioRequest=messages('chooseEntryAttachments').at(-1);
assert(songFile.disabled && songFile.textContent.includes('Opening') && audioRequest.source==='songFile' && audioRequest.entryId===rows[0].id,
    'The file button acknowledges the click immediately and requests one audio recording for the clicked entry');
finishSongFile(audioRequest.requestId,[],'');
assert(!songFile.disabled && el('songDialog').open,'Canceling the file sheet returns to the open song dialog');
return '250,000 words, 10 attached photos. Tray fully laid out in '+timings.join(', ')+' ms. Files and Photos acknowledged on click.';
