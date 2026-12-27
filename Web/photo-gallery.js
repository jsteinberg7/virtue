'use strict';

const photoGallery=el('photo-gallery'), galleryImage=el('photo-gallery-image'), galleryStatus=el('photo-gallery-status');
const previousPhoto=el('photo-gallery-previous'), nextPhoto=el('photo-gallery-next');
const galleryGrid=el('photo-gallery-grid'), galleryBack=el('photo-gallery-back');
const galleryStage=photoGallery.querySelector('.photo-gallery-stage');
let galleryView=null;

function showGalleryGrid() {
    const view=galleryView;
    if (!view) return;
    cancelGalleryImage();
    view.overview=true;
    galleryStage.hidden=true;
    galleryBack.hidden=true;
    galleryGrid.hidden=false;
    el('photo-gallery-name').textContent='Photos';
    el('photo-gallery-count').textContent=String(view.items.length);
    if (!galleryGrid.childElementCount) {
        const fragment=document.createDocumentFragment();
        view.items.forEach((item,index)=>{
            const button=node('button','photo-grid-item');
            button.type='button';
            const caption=node('span','photo-grid-caption');
            caption.textContent=item.name || 'Photo '+(index+1);
            button.setAttribute('aria-label','Open '+caption.textContent);
            button.append(photoTile(view.entry,item,true),caption);
            button.onclick=()=>displayGalleryPhoto(index);
            fragment.append(button);
        });
        galleryGrid.append(fragment);
    }
    galleryGrid.children[view.index]?.focus();
}

function cancelGalleryImage() {
    if (galleryView?.request) {
        post({op:'cancelGalleryPhoto',requestId:galleryView.request});
        galleryView.request=null;
    }
    galleryImage.replaceChildren();
    galleryStatus.textContent='';
}

function closePhotoGallery(returnFocus=true) {
    const view=galleryView;
    if (!view) return;
    cancelGalleryImage();
    discardPhotoTiles(galleryGrid);
    galleryGrid.replaceChildren();
    galleryGrid.hidden=true;
    galleryBack.hidden=true;
    galleryView=null;
    if (photoGallery.open) photoGallery.close();
    el('photo-gallery-name').textContent='';
    el('photo-gallery-count').textContent='';
    if (returnFocus && view.journal===journalId && view.trigger.isConnected) {
        retryPhotoPreviews(section(view.entry.id)?.querySelector('.entry-attachments'));
        view.trigger.focus({preventScroll:true});
    }
}

function displayGalleryPhoto(index) {
    const view=galleryView, item=view?.items[index];
    if (!item) return;
    cancelGalleryImage();
    const fromGrid=view.overview;
    view.index=index;
    view.unavailable=false;
    view.overview=false;
    galleryGrid.hidden=true;
    galleryStage.hidden=false;
    galleryBack.hidden=!view.fromOverview && view.items.length<2;
    if (fromGrid) galleryBack.focus({preventScroll:true});
    el('photo-gallery-name').textContent=item.name || 'Photo';
    el('photo-gallery-count').textContent=(index+1)+' of '+view.items.length;
    const focused=document.activeElement;
    previousPhoto.disabled=index===0;
    nextPhoto.disabled=index===view.items.length-1;
    previousPhoto.hidden=nextPhoto.hidden=view.items.length===1;
    if (focused===previousPhoto && previousPhoto.disabled && !nextPhoto.disabled) nextPhoto.focus({preventScroll:true});
    if (focused===nextPhoto && nextPhoto.disabled && !previousPhoto.disabled) previousPhoto.focus({preventScroll:true});
    if (hasPhotoReference(item)) {
        view.request=uid();
        galleryStatus.textContent='Loading photo…';
        post({op:'galleryPhoto',requestId:view.request,journalId:view.journal,entryId:view.entry.id,photoId:item.photoId});
    } else {
        const src=!Object.hasOwn(item,'photoId') && attachmentSource(item.src);
        if (!src) { galleryStatus.textContent='This photo is unavailable.'; return; }
        const image=node('img');
        image.alt=item.name || 'Photo';
        image.decoding='async';
        image.onerror=()=>{
            if (galleryImage.contains(image)) { image.remove(); galleryStatus.textContent='This photo is unavailable in the journal library.'; }
        };
        galleryImage.append(image);
        image.src=src;
    }
}

function openPhotoGallery(entry,items,item,trigger,manage) {
    const index=items.indexOf(item);
    if (index<0 || !entries.includes(entry)) return;
    select(entry.id);
    closePhotoGallery(false);
    galleryView={entry,items,trigger,journal:journalId,index,fromOverview:manage};
    el('photo-gallery-manage').hidden=!manage;
    photoGallery.showModal();
    el('photo-gallery-close').focus({preventScroll:true});
    if (manage) showGalleryGrid();
    else displayGalleryPhoto(index);
}

window.receiveGalleryPhoto=async (id,url,error) => {
    const view=galleryView;
    const current=()=>view && galleryView===view && view.journal===journalId && view.request===id && photoGallery.open;
    if (!current()) return;
    const prefix='data:image/jpeg;base64,';
    let bitmap;
    try {
        if (error || typeof url!=='string' || !url.startsWith(prefix) || url.length>16*1024*1024+prefix.length)
            throw Error(error || 'This photo is unavailable in Apple Photos.');
        const base64=url.slice(prefix.length);
        const bytes=Uint8Array.fromBase64 ? Uint8Array.fromBase64(base64) : Uint8Array.from(atob(base64),ch=>ch.charCodeAt(0));
        bitmap=await createImageBitmap(new Blob([bytes],{type:'image/jpeg'}));
        if (!current()) return;
        if (bitmap.width>4096 || bitmap.height>4096) throw Error('This preview is too large to display.');
        const canvas=node('canvas');
        canvas.width=bitmap.width; canvas.height=bitmap.height;
        canvas.setAttribute('role','img');
        canvas.setAttribute('aria-label',view.items[view.index].name || 'Photo');
        canvas.getContext('2d').drawImage(bitmap,0,0);
        galleryImage.replaceChildren(canvas);
        galleryStatus.textContent='';
    } catch (issue) {
        if (current()) {
            view.unavailable=true;
            galleryStatus.textContent=issue.message || 'This photo is unavailable.';
        }
    } finally {
        bitmap?.close();
        if (current()) view.request=null;
    }
};

function resumeGalleryPhoto(interrupted) {
    const view=galleryView;
    if (!view || !photoGallery.open || view.overview || view.journal!==journalId || !hasPhotoReference(view.items[view.index])) return;
    if (view.unavailable || (interrupted && view.request)) displayGalleryPhoto(view.index);
}

galleryBack.onclick=showGalleryGrid;
el('photo-gallery-close').onclick=()=>closePhotoGallery();
el('photo-gallery-manage').onclick=()=>{
    const {entry,trigger}=galleryView;
    closePhotoGallery(false);
    showEntryAttachments(entry,trigger);
};
previousPhoto.onclick=()=>displayGalleryPhoto(galleryView.index-1);
nextPhoto.onclick=()=>displayGalleryPhoto(galleryView.index+1);
photoGallery.addEventListener('keydown',event=>{
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    const view=galleryView;
    if (!view) return;
    if (view.overview && event.target.closest('.photo-grid-item') && ['ArrowLeft','ArrowRight','ArrowUp','ArrowDown','Home','End'].includes(event.key)) {
        const columns=getComputedStyle(galleryGrid).gridTemplateColumns.split(' ').length;
        const index=Array.prototype.indexOf.call(galleryGrid.children,event.target.closest('.photo-grid-item'));
        const offsets={ArrowLeft:-1,ArrowRight:1,ArrowUp:-columns,ArrowDown:columns,Home:-index,End:view.items.length-index-1};
        event.preventDefault(); event.stopPropagation();
        galleryGrid.children[Math.max(0,Math.min(view.items.length-1,index+offsets[event.key]))].focus();
    } else if (!view.overview && (event.key==='ArrowLeft' || event.key==='ArrowRight')) {
        event.preventDefault(); event.stopPropagation();
        displayGalleryPhoto(galleryView.index+(event.key==='ArrowLeft' ? -1 : 1));
    } else if (event.key==='Escape') {
        event.preventDefault(); event.stopPropagation();
        if (!view.overview && view.fromOverview) showGalleryGrid();
        else closePhotoGallery();
    }
});
photoGallery.addEventListener('cancel',event=>{
    event.preventDefault();
    if (galleryView?.fromOverview && !galleryView.overview) showGalleryGrid();
    else closePhotoGallery();
});
photoGallery.addEventListener('close',()=>{ if (!photoGallery.open) closePhotoGallery(); });
window.addEventListener('pagehide',()=>closePhotoGallery(false));
