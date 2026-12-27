const catalog={currentId:'fixture',journals:[{id:'fixture',name:'Fixture'}]};
const refs=Array.from({length:8},(_,i)=>({photoId:'generated-'+i+'/L0/001',type:'image',name:'Generated photo '+i}));
loadJournal(catalog,[{id:'entry',date:'2026-12-08',title:'Preview recovery',blocks:[paragraph('Generated fixture')],attachments:refs}]);
const chip=section('entry').querySelector('.entry-attachments'), grid=el('photo-gallery-grid');
const requests=()=>virtueTest.messages.filter(m=>m.op==='entryPhotoThumbnail');
const latestGallery=()=>virtueTest.messages.findLast(m=>m.op==='galleryPhoto');
async function until(check,label) {
    for (let i=0;i<80 && !check();i++) {
        await frames(1);
        await new Promise(resolve=>setTimeout(resolve,10));
    }
    assert(check(),label);
}
const canvas=node('canvas'); canvas.width=canvas.height=16;
const ctx=canvas.getContext('2d'); ctx.fillStyle='#298eb7'; ctx.fillRect(0,0,16,16);
const jpeg=canvas.toDataURL('image/jpeg').split(',')[1];
chip.scrollIntoView({block:'center'});
await until(()=>requests().length===3,'Three visible title photos request previews');
const [denied,unchanged,dropped]=requests();
await finishEntryPhotoThumbnail(denied.requestId,null);
resumePhotoPreviews();
await until(()=>requests().length===4,'Restoring access retries the unavailable visible photo');
const resumed=requests().at(-1);
assert(resumed.photoId===denied.photoId && resumed.requestId!==denied.requestId &&
    pendingThumbnails.has(unchanged.requestId) && pendingThumbnails.has(dropped.requestId),
    'Normal activation preserves pending requests and does not duplicate them');
await finishEntryPhotoThumbnail(resumed.requestId,jpeg);
assert(chip.querySelectorAll('.has-preview').length===1,'Previously denied thumbnail appears after permission returns');
resumePhotoPreviews(true);
const restarted=requests().slice(4);
assert(restarted.length===2 && restarted.every(r=>[unchanged.photoId,dropped.photoId].includes(r.photoId)) &&
    !pendingThumbnails.has(unchanged.requestId) && !pendingThumbnails.has(dropped.requestId),
    'Resuming the same editor after a failed freeze replaces only its interrupted requests');
await finishEntryPhotoThumbnail(dropped.requestId,jpeg);
assert(chip.querySelectorAll('.has-preview').length===1,'An interrupted reply cannot overwrite a restarted tile');
for (const request of restarted) await finishEntryPhotoThumbnail(request.requestId,jpeg);
assert(chip.querySelectorAll('.has-preview').length===3,'All title photos finish after the failed freeze');
chip.click();
await until(()=>pendingThumbnails.size===4 && visiblePhotoQueue.size>0,'Additional gallery photos wait behind four visible requests');
const lost=[...pendingThumbnails.keys()][0], waiting=[...visiblePhotoQueue][0];
expirePhotoThumbnail(lost);
assert(!pendingThumbnails.has(lost) && !visiblePhotoQueue.has(waiting) &&
    [...pendingThumbnails.values()].some(job=>job.tile===waiting),
    'Missing a native reply releases its slot and immediately serves the next visible photo');
await finishEntryPhotoThumbnail(lost,jpeg);
assert(!pendingThumbnails.has(lost),'Late completion after expiry cannot recreate a job');
grid.children[0].click();
const first=latestGallery();
resumePhotoPreviews();
assert(latestGallery()===first,'Normal activation leaves an outstanding full-size photo alone');
resumePhotoPreviews(true);
const second=latestGallery();
assert(second.requestId!==first.requestId && second.photoId===first.photoId,'Interrupted full-size request restarts on the same photo');
await receiveGalleryPhoto(first.requestId,'data:image/jpeg;base64,'+jpeg,'');
assert(!el('photo-gallery-image').childElementCount,'Stale full-size image stays out of the gallery');
await receiveGalleryPhoto(second.requestId,null,'Allow access in System Settings.');
resumePhotoPreviews();
const granted=latestGallery();
assert(granted.requestId!==second.requestId,'Returning from Photos settings retries the unavailable full-size photo');
await receiveGalleryPhoto(granted.requestId,'data:image/jpeg;base64,'+jpeg,'');
resumePhotoPreviews(true);
assert(el('photo-gallery-image').querySelector('canvas') && latestGallery()===granted,'A decoded gallery photo survives recovery without reloading');
closePhotoGallery(false);
return 'Restored permission, interrupted lock, normal activation, dropped replies, queue progress, stale pixels and full-size recovery';
