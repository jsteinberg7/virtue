const catalog = {currentId:'personal',journals:[{id:'personal',name:'Personal'},{id:'work',name:'Work'}]};
const copy = {type:'image',src:'photos/coast.jpg',name:'Local coast'};
const ref = n => ({type:'image',photoId:'fixture-'+n+'/L0/001',name:'Photo '+n});
const sample = (id,attachments) => ({id,title:'December walk',date:'2026-12-07',blocks:[paragraph('Synthetic journal text.')],attachments});
const records = [sample('one',[copy]),sample('many',[ref(1),ref(2),ref(3),ref(4),ref(5)]),
    ...Array.from({length:30},(_,i)=>sample('filler'+i,[])),sample('far',[ref(99)])];
loadJournal(catalog,records);
const chip = id => section(id).querySelector('.entry-attachments');
const jobs = () => virtueTest.messages.filter(m=>m.op==='entryPhotoThumbnail');
async function waitFor(check) {
    for (let i=0;i<100 && !check();i++) {
        await frames(1);
        await new Promise(resolve=>setTimeout(resolve,15));
    }
    return check();
}
chip('one').scrollIntoView({block:'start'});
assert(await waitFor(()=>chip('one').querySelector('.has-preview img')),'Visible local photo is decoded on demand');
const local = chip('one').querySelector('img');
assert(local.getAttribute('src')===copy.src && getComputedStyle(local).objectFit==='contain' &&
    chip('one').getBoundingClientRect().height<45,'Collapsed single photo retains its proportions in a small button');
const group = chip('many');
for (const tile of group.querySelectorAll('.attachment-thumb')) {
    const style=getComputedStyle(tile);
    assert(parseFloat(style.borderTopWidth)===0 && style.boxShadow==='none','Tiles have no permanent selection-like frame');
}
assert(group.tabIndex===0 && !group.querySelector('[tabindex]'),'The stack is a single keyboard focus target');
group.scrollIntoView({block:'center'});
assert(group.querySelectorAll('.attachment-thumb').length===3 && group.querySelector('.attachment-count').textContent==='+2' &&
    group.getAttribute('aria-label')==='View 5 photos','Five attached images render a three-print stack with overflow and accessible count');
assert(await waitFor(()=>jobs().length>=3),'Visible Photos references request local thumbnail pixels');
assert(jobs().length===3 && jobs().every(r=>r.journalId==='personal' && r.entryId==='many' && Object.keys(r).sort().join(',')==='entryId,journalId,op,photoId,requestId') &&
    !virtueTest.messages.some(m=>m.op==='chooseEntryAttachments' || m.op==='previewEntryPhoto'),'Passive rendering is scoped to visible previews');
const canvas = node('canvas');
canvas.width = 56; canvas.height = 32;
const ctx = canvas.getContext('2d'); ctx.fillStyle='#7d8577'; ctx.fillRect(0,0,56,32);
const jpeg = canvas.toDataURL('image/jpeg').split(',')[1];
await finishEntryPhotoThumbnail(jobs()[0].requestId,jpeg);
assert(group.querySelector('.has-preview canvas')?.width===56,'Linked photo JPEG decodes in memory under the local-only image policy');
await finishEntryPhotoThumbnail(jobs()[1].requestId,'data:image/svg+xml,<svg/>');
await finishEntryPhotoThumbnail(jobs()[2].requestId,null);
assert(group.querySelectorAll('canvas').length===1 && !group.querySelector('img[src^="data:"]'),'Unavailable or malformed Photos replies retain safe placeholders');
const viewer=el('photo-gallery'), imageArea=el('photo-gallery-image');
const lastGallery=()=>virtueTest.messages.findLast(m=>m.op==='galleryPhoto');
group.focus(); group.querySelectorAll('.attachment-thumb')[1].click();
const grid=el('photo-gallery-grid');
assert(viewer.open && !grid.hidden && grid.children.length===5 && !lastGallery() &&
    grid.children[0].offsetTop===grid.children[1].offsetTop && document.activeElement===grid.children[1],
    'The date preview opens a multi-column contact sheet at the clicked tile without fetching full-size photos');
await waitFor(()=>jobs().length>=4);
const gridJob=jobs().slice(3)[0];
assert(gridJob && grid.contains(pendingThumbnails.get(gridJob.requestId)?.tile),'Modal previews load inside their own viewport');
assert(gridJob.grid===true,'The grid requests a high-quality square rendition from Photos');
canvas.width=canvas.height=768;
const pixels=ctx.createImageData(768,768);
for (let i=0;i<pixels.data.length;i+=4) {
    pixels.data[i]=(i*29>>9)&255; pixels.data[i+1]=(i*13>>5)&255; pixels.data[i+2]=(i*7>>2)&255; pixels.data[i+3]=255;
}
ctx.putImageData(pixels,0,0);
const gridJPEG=canvas.toDataURL('image/jpeg',0.86).split(',')[1];
assert(gridJPEG.length>192*1024 && !await decodePhotoThumbnail(gridJPEG),'Large gallery images are still rejected by the small preview decoder');
await finishEntryPhotoThumbnail(gridJob.requestId,gridJPEG);
const preview=grid.querySelector('.has-preview canvas');
assert(preview?.width===768 && preview.height===768,'The contact sheet retains Retina pixels without opening the full viewer');
canvas.width=769;
assert(!await decodePhotoThumbnail(canvas.toDataURL('image/jpeg').split(',')[1],true),'Grid previews still have a pixel bound');
grid.children[1].click();
const firstView=lastGallery();
assert(viewer.open && firstView.photoId===ref(2).photoId && firstView.journalId==='personal' &&
    firstView.entryId==='many' && el('photo-gallery-count').textContent==='2 of 5','Clicking the second print opens that photo');
const key=name=>viewer.dispatchEvent(new KeyboardEvent('keydown',{key:name,bubbles:true,cancelable:true}));
key('ArrowRight');
const nextView=lastGallery();
await receiveGalleryPhoto(firstView.requestId,'data:image/jpeg;base64,'+jpeg,'');
assert(!imageArea.childElementCount && nextView.photoId===ref(3).photoId &&
    virtueTest.messages.some(m=>m.op==='cancelGalleryPhoto' && m.requestId===firstView.requestId),'Arrows cancel the old Photos request and stale pixels are ignored');
await receiveGalleryPhoto(nextView.requestId,'data:image/jpeg;base64,'+jpeg,'');
assert(imageArea.querySelector('canvas') && getComputedStyle(imageArea.firstElementChild).objectFit==='contain' &&
    !JSON.stringify(records).includes(jpeg),'A linked photo fits uncropped in memory without copying it into the journal');
key('ArrowLeft'); key('Escape');
assert(viewer.open && !grid.hidden && !imageArea.childElementCount && document.activeElement===grid.children[1],
    'Escape returns to the contact sheet with focus on the viewed photo');
key('Escape');
assert(!viewer.open && document.activeElement===group,'Escape closes the contact sheet and returns to its entry');
group.click();
el('photo-gallery-manage').click();
assert(el('entry-attachments-dialog').open && el('entry-attachment-list').children.length===5,'The gallery gives access to every attachment without expanding the entry');
el('entry-attachments-dialog').close(); await frames(2);
select('many');
setJournalFocus(true,false);
assert(group.querySelector('.attachment-thumb').getClientRects().length &&
    !section('many').querySelector('.entry-songs').getClientRects().length,
    'Zen keeps the photo stack and hides the empty song button');
group.click();
assert(viewer.open && !grid.hidden && grid.children.length===5,'The Zen photo stack opens the gallery');
key('Escape');
assert(!viewer.open && journalIsFocused() && document.activeElement===group,'Closing the gallery keeps Zen active');
select('filler0');
assert(chip('filler0').closest('article').getClientRects().length && !chip('filler0').getClientRects().length &&
    !section('filler0').querySelector('.entry-songs').getClientRects().length,'Zen hides both add buttons on an empty header');
setJournalFocus(false,false);
chip('far').scrollIntoView({block:'center'});
assert(await waitFor(()=>jobs().some(m=>m.entryId==='far')),'Scrolling reveals the next thumbnail on demand');
const late = jobs().find(m=>m.entryId==='far');
chip('far').click(); grid.children[0].click(); const oldGallery=lastGallery();
loadJournal({...catalog,currentId:'work'},[sample('far',[ref(99)])]);
await finishEntryPhotoThumbnail(late.requestId,jpeg);
await receiveGalleryPhoto(oldGallery.requestId,'data:image/jpeg;base64,'+jpeg,'');
assert(!viewer.open && !imageArea.childElementCount,'Changing journals discards an outstanding full photo request');
assert(!chip('far').querySelector('canvas') && !JSON.stringify(records).includes(jpeg),'Prior-journal pixels cannot enter another journal or a saved entry');
return 'Compact single and stacked photos, lazy viewport loading, in-memory JPEG drawing, full attachment list, stale replies and Zen';
