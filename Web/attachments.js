'use strict';

const attachmentDialog = el('entry-attachments-dialog');
const attachmentList = el('entry-attachment-list');
const attachmentPreview = el('entry-attachment-preview');
const attachmentStatus = el('entry-attachment-status');
let attachmentEntry, attachmentTrigger, attachmentChoice, photoPreview;
let attachmentMode = 'media', photoSuggestions = null, photoSuggestionsEnabled = true;
const suggestionSection = el('photo-suggestions'), suggestionTiles = el('photo-suggestion-tiles');

function entryItems(entry) {
    return Array.isArray(entry?.attachments) ? entry.attachments : [];
}

const entryAttachmentIcons = {
    photos:'<rect x="5.6" y="5.7" width="11.4" height="10.5" rx="1.8"/><path d="M13.8 3.4H4.5A1.5 1.5 0 0 0 3 4.9v8.4m3 .1 3-2.8 2.1 1.8 2-1.9 3.6 3.5"/><circle cx="9" cy="8.8" r=".6"/>',
    songs:el('song-add').querySelector('svg').innerHTML,
};

// Observe the window so scroll clipping works in both the entry list and the modal.
// Only visible tiles hold decoded pixels, and at most four Photos requests run at once.
const photoTiles = new WeakMap(), visiblePhotoQueue = new Set(), pendingThumbnails = new Map();
const thumbnailObserver = new IntersectionObserver(changes => {
    for (const {target:tile,isIntersecting} of changes) {
        const state = photoTiles.get(tile);
        if (!state) continue;
        state.visible = isIntersecting && tile.isConnected;
        if (!state.visible) {
            state.unavailable = false;
            cancelTileRequest(state);
            visiblePhotoQueue.delete(tile);
            tile.querySelector('img,canvas')?.remove();
            tile.classList.remove('has-preview');
        } else if (!state.unavailable && !state.requestId && !tile.querySelector('img,canvas')) {
            if (state.src) {
                const img = node('img');
                img.alt = '';
                img.decoding = 'async';
                img.onload = () => { if (tile.contains(img)) tile.classList.add('has-preview'); };
                img.onerror = () => { if (tile.contains(img)) { state.unavailable = true; img.remove(); } };
                img.src = state.src;
                tile.append(img);
            } else visiblePhotoQueue.add(tile);
        }
    }
    requestVisibleThumbnails();
});

function cancelTileRequest(state) {
    if (!state?.requestId) return;
    const requestId=state.requestId;
    state.requestId=null;
    const job=pendingThumbnails.get(requestId);
    if (!job) return;
    clearTimeout(job.timer);
    pendingThumbnails.delete(requestId);
    post({op:'cancelEntryPhotoThumbnail',journalId:job.journalId,requestId});
}

function expirePhotoThumbnail(requestId) {
    const job=pendingThumbnails.get(requestId);
    if (!job) return;
    cancelTileRequest(job.state);
    job.state.unavailable=true;
    requestVisibleThumbnails();
}

function resumePhotoPreviews(interrupted=false) {
    if (interrupted) {
        cancelPhotoSuggestions();
        if (attachmentDialog.open) requestPhotoSuggestions();
        for (const {tile,state} of pendingThumbnails.values()) {
            cancelTileRequest(state);
            if (state.visible && tile.isConnected) visiblePhotoQueue.add(tile);
        }
    }
    retryPhotoPreviews(el('entries'));
    retryPhotoPreviews(el('photo-gallery-grid'));
    requestVisibleThumbnails();
    resumeGalleryPhoto(interrupted);
}

function retryPhotoPreviews(container) {
    if (!container) return;
    for (const tile of container.querySelectorAll('.attachment-thumb,.photo-grid-preview')) {
        const state=photoTiles.get(tile);
        if (!state?.visible || !state.unavailable || state.requestId) continue;
        state.unavailable=false;
        thumbnailObserver.unobserve(tile);
        thumbnailObserver.observe(tile);
    }
}

function requestVisibleThumbnails() {
    for (const tile of visiblePhotoQueue) {
        if (pendingThumbnails.size >= 4) break;
        visiblePhotoQueue.delete(tile);
        const state = photoTiles.get(tile);
        if (!state?.visible || !tile.isConnected) continue;
        const requestId = uid();
        state.requestId = requestId;
        // The native Photos timeout is 30 s. A lost WebKit reply must also free its slot.
        const timer=setTimeout(()=>expirePhotoThumbnail(requestId),35000);
        pendingThumbnails.set(requestId,{tile,state,journalId,timer});
        post({op:'entryPhotoThumbnail',journalId,entryId:state.entryId,photoId:state.photoId,requestId,...(state.inGrid ? {grid:true} : {})});
    }
}

async function decodePhotoThumbnail(jpeg, inGrid=false) {
    const maxSide=inGrid ? 768 : 512;
    const maxLength=inGrid ? 4*Math.ceil(1024*1024/3) : 192*1024;
    if (typeof jpeg!=='string' || jpeg.length>maxLength || !jpeg.startsWith('/9j/')) return null;
    const bytes=Uint8Array.fromBase64 ? Uint8Array.fromBase64(jpeg) : Uint8Array.from(atob(jpeg),ch=>ch.charCodeAt(0));
    const bitmap=await createImageBitmap(new Blob([bytes],{type:'image/jpeg'}));
    try {
        if (!bitmap.width || !bitmap.height || bitmap.width>maxSide || bitmap.height>maxSide) return null;
        const canvas=node('canvas');
        canvas.width=bitmap.width; canvas.height=bitmap.height;
        canvas.getContext('2d').drawImage(bitmap,0,0);
        return canvas;
    } finally { bitmap.close(); }
}

async function finishEntryPhotoThumbnail(requestId, jpeg) {
    const job = pendingThumbnails.get(requestId);
    if (!job || job.decoding) return;
    const {tile,state} = job;
    const current = () => job.journalId === journalId && photoTiles.get(tile) === state &&
        tile.isConnected && state.visible && state.requestId === requestId;
    job.decoding = true;
    try {
        if (!current()) return;
        const canvas=await decodePhotoThumbnail(jpeg,state.inGrid);
        if (!current()) return;
        if (!canvas) { state.unavailable=true; return; }
        tile.append(canvas);
        tile.classList.add('has-preview');
    } catch {
        if (current()) state.unavailable = true;
    } finally {
        clearTimeout(job.timer);
        pendingThumbnails.delete(requestId);
        if (state.requestId === requestId) state.requestId = null;
        requestVisibleThumbnails();
    }
}

function discardPhotoTiles(container) {
    for (const tile of container.querySelectorAll('.attachment-thumb,.photo-grid-preview')) {
        thumbnailObserver.unobserve(tile);
        cancelTileRequest(photoTiles.get(tile));
        visiblePhotoQueue.delete(tile);
        photoTiles.delete(tile);
    }
    requestVisibleThumbnails();
}
new MutationObserver(changes => {
    for (const change of changes) for (const old of change.removedNodes) {
        if (old.nodeType === 1 && !old.isConnected) {
            discardPhotoTiles(old);
            unloadLocalMedia(old);
        }
    }
}).observe(el('entries'),{childList:true});

function resetAttachmentThumbnails() {
    for (const {state} of pendingThumbnails.values()) cancelTileRequest(state);
    thumbnailObserver.disconnect();
    visiblePhotoQueue.clear();
    pendingThumbnails.clear();
}

function photoTile(entry, item, inGrid=false) {
    const tile = node('span',inGrid ? 'photo-grid-preview' : 'attachment-thumb');
    if (!inGrid) tile.dataset.attachmentIndex=String(entryItems(entry).indexOf(item));
    const video = item.type === 'video';
    tile.innerHTML = video
        ? '<svg class="icon" viewBox="0 0 20 20" aria-hidden="true"><rect x="2" y="4" width="16" height="12" rx="2"/><path d="m8 7 5 3-5 3Z"/></svg>'
        : '<svg class="icon" viewBox="0 0 20 20" aria-hidden="true"><rect x="2.5" y="3" width="15" height="14" rx="2"/><circle cx="7" cy="7.5" r="1"/><path d="m3 14 4-4 3 2.5 2-2 5 4"/></svg>';
    const src = !video && !Object.hasOwn(item,'photoId') && attachmentSource(item.src);
    if (src || hasPhotoReference(item)) {
        photoTiles.set(tile,{entryId:entry.id,src,photoId:item.photoId,inGrid});
        thumbnailObserver.observe(tile);
    }
    return tile;
}

function updateAttachmentButton(button, entry) {
    const items = entryItems(entry).filter(item => !isEntrySong(item)), count = items.length;
    let label = count ? count + (count === 1 ? ' attachment' : ' attachments') : 'Attach photos, videos or files';
    discardPhotoTiles(button);
    const visuals = items.filter(item => item?.type === 'image' || item?.type === 'video');
    const shown = visuals.slice(0,3);
    button.toggleAttribute('data-has-attachments',count > 0);
    button.dataset.kind = shown.length ? 'thumbnails' : 'photos';
    const face = node('span',shown.length ? 'attachment-stack' : 'attachment-symbol');
    face.setAttribute('aria-hidden','true');
    if (shown.length) {
        face.append(...shown.map(item => photoTile(entry,item)));
        if (visuals.length === count && visuals.every(item=>item.type==='image')) label = count === 1 ? '1 photo' : count + ' photos';
    } else {
        face.innerHTML = '<svg class="icon" viewBox="0 0 20 20">' + entryAttachmentIcons.photos + '</svg>';
    }
    button.replaceChildren(face);
    const remainder = count - shown.length;
    if (remainder) {
        const badge = node('span','attachment-count');
        badge.textContent = (shown.length ? '+' : '') + remainder;
        badge.setAttribute('aria-hidden','true');
        button.append(badge);
    }
    button.setAttribute('aria-controls',visuals.some(item=>item.type==='image') ? 'photo-gallery' : attachmentDialog.id);
    button.dataset.tip = label;
    button.setAttribute('aria-label',count ? 'View ' + label : label);
}

function entryAttachmentButton(entry) {
    const button = node('button','entry-attachments');
    button.type = 'button';
    button.setAttribute('aria-haspopup','dialog');
    button.setAttribute('aria-controls',attachmentDialog.id);
    button.dataset.shortcut = 'entry-attachments';
    const binding = shortcutBinding('entry-attachments');
    if (binding) button.setAttribute('aria-keyshortcuts',binding);
    updateAttachmentButton(button,entry);
    button.onclick = event => {
        const items=entryItems(entry), photos=items.filter(item=>item.type==='image');
        const tile=event.target.closest('.attachment-thumb');
        const item=tile ? items[Number(tile.dataset.attachmentIndex)] : photos[0];
        if (item?.type==='image') openPhotoGallery(entry,photos,item,button,true);
        else showEntryAttachments(entry,button);
    };
    return button;
}

function updateEntrySongButton(button,songs,selected) {
    const name = selected && entrySongTitle(selected);
    describeMusicButton(button,songs.length > 1 ? 'View ' + songs.length + ' songs' : selected ? 'View ' + name : 'Add song to entry');
    button.setAttribute('aria-controls',songs.length ? attachmentDialog.id : songDialog.id);
    if (!selected) {
        button.innerHTML = '<svg class="icon" viewBox="0 0 20 20" aria-hidden="true">' + entryAttachmentIcons.songs + '</svg>';
        return;
    }
    const stack = node('span','song-cover-stack');
    const shown = [selected,...songs.filter(item => item !== selected).slice(0,2)];
    for (const item of shown) stack.append(songCover(item.artwork));
    const info = songInfo(name,selected.artist || '');
    info.firstChild.classList.add('entry-song-title');
    if (!selected.artist) info.lastChild.hidden = true;
    button.replaceChildren(stack,info);
}

function entrySongButton(entry) {
    const button = node('button','entry-songs');
    button.type = 'button';
    button.setAttribute('aria-haspopup','dialog');
    button.onclick = () => {
        select(entry.id);
        if (entryItems(entry).some(isEntrySong)) showEntryAttachments(entry,button,'songs');
        else showSongDialog(entry,null,false,'entry',button);
    };
    return button;
}

function clearAttachmentPreview() {
    if (openSongPlayer && attachmentDialog.contains(openSongPlayer.slot)) closeSongPlayer();
    photoPreview = null;
    unloadLocalMedia(attachmentPreview);
    attachmentPreview.replaceChildren();
    attachmentPreview.hidden = true;
    attachmentStatus.textContent = '';
}

function setPhotoSuggestionsEnabled(enabled) {
    photoSuggestionsEnabled=enabled===true;
    el('settings-photo-suggestions').checked=photoSuggestionsEnabled;
    if (!photoSuggestionsEnabled) cancelPhotoSuggestions();
}

function cancelPhotoSuggestions() {
    const previous=photoSuggestions;
    photoSuggestions=null;
    if (attachmentChoice?.photoId) attachmentChoice=null;
    suggestionSection.hidden=true;
    suggestionTiles.replaceChildren();
    if (previous) post({op:'cancelPhotoSuggestions',journalId:previous.journal,requestId:previous.id});
}

function requestPhotoSuggestions() {
    const entry=attachmentEntry;
    if (!photoSuggestionsEnabled || attachmentMode!=='media' || !entry || !/^\d{4}-\d{2}-\d{2}$/.test(entry.date)) return;
    photoSuggestions={entry,journal:journalId,id:uid()};
    post({op:'suggestEntryPhotos',journalId,entryId:entry.id,day:entry.date,requestId:photoSuggestions.id});
}

function currentPhotoSuggestions(session) {
    return session && photoSuggestions===session && attachmentDialog.open && attachmentMode==='media' &&
        journalId===session.journal && attachmentEntry===session.entry;
}

async function finishPhotoSuggestions(requestId,rows) {
    const session=photoSuggestions;
    if (!currentPhotoSuggestions(session) || session.id!==requestId || session.delivered || !Array.isArray(rows)) return;
    session.delivered=true;
    const seen=new Set(entryItems(session.entry).filter(hasPhotoReference).map(item=>item.photoId));
    const buttons=await Promise.all(rows.slice(0,6).map(async row=>{
        if (!hasPhotoReference({type:'image',photoId:row?.photoId}) || seen.has(row.photoId)) return;
        seen.add(row.photoId);
        let canvas;
        try { canvas=await decodePhotoThumbnail(row.thumbnail); } catch { return; }
        if (!canvas || !currentPhotoSuggestions(session)) return;
        const photoId=row.photoId, name=typeof row.name==='string' ? row.name.trim().slice(0,200) : '';
        const button=node('button');
        button.type='button';
        button.setAttribute('aria-label',name ? 'Attach '+name : 'Attach suggested photo');
        if (name) button.title=name;
        button.append(canvas);
        button.onclick=()=>{
            if (!currentPhotoSuggestions(session) || attachmentChoice) return;
            attachmentChoice={entry:session.entry,journalId:session.journal,id:uid(),photoId};
            post({op:'attachSuggestedPhoto',journalId:session.journal,entryId:session.entry.id,
                requestId:session.id,photoId,choiceId:attachmentChoice.id});
        };
        return button;
    }));
    if (!currentPhotoSuggestions(session)) return;
    suggestionTiles.replaceChildren(...buttons.filter(Boolean));
    suggestionSection.hidden=!suggestionTiles.childElementCount;
}

function resetEntryAttachments() {
    cancelPhotoSuggestions();
    if (attachmentDialog.open) attachmentDialog.close();
    attachmentEntry = attachmentTrigger = attachmentChoice = null;
    clearAttachmentPreview();
    attachmentList.replaceChildren();
}

function selectedAttachmentType(item) {
    return ['image','video','audio'].includes(item?.type) ? item.type : null;
}

function hasPhotoReference(item) {
    const id = item?.photoId;
    return typeof id === 'string' && id.length > 0 && id.length <= 1024 &&
        !Object.hasOwn(item,'src') && ['image','video'].includes(item.type) &&
        !/[\p{Cc}\p{Cf}]/u.test(id) && new TextEncoder().encode(id).length <= 1024;
}

function showAttachment(item, name) {
    clearAttachmentPreview();
    if (hasPhotoReference(item)) {
        photoPreview = uid();
        post({op:'previewEntryPhoto',requestId:photoPreview,journalId,entryId:attachmentEntry.id,photoId:item.photoId});
        return;
    }
    const source = attachmentSource(item?.src), type = selectedAttachmentType(item);
    if (!type || !source || Object.hasOwn(item,'photoId')) {
        attachmentStatus.textContent = 'Attachment unavailable.';
        return;
    }
    const media = node(type === 'image' ? 'img' : type);
    if (type === 'image') media.alt = name;
    else { media.controls = true; media.preload = 'metadata'; media.setAttribute('aria-label',name); }
    media.onerror = () => {
        if (!attachmentPreview.contains(media)) return;
        clearAttachmentPreview();
        attachmentStatus.textContent = 'This file is unavailable in the journal library.';
    };
    attachmentPreview.replaceChildren(media);
    attachmentPreview.hidden = false;
    media.src = source;
    attachmentPreview.scrollIntoView({block:'nearest'});
}

function finishEntryPhotoPreview(requestId, errorText) {
    if (requestId !== photoPreview || !attachmentDialog.open) return;
    photoPreview = null;
    attachmentStatus.textContent = typeof errorText === 'string' ? errorText : '';
}

function renderAttachmentList() {
    clearAttachmentPreview();
    const items = entryItems(attachmentEntry).filter(item => isEntrySong(item) === (attachmentMode === 'songs'));
    attachmentList.replaceChildren(...items.map(item => {
        if (isEntrySong(item)) return item.type === 'audio' ? localSoundtrack(attachmentEntry,item,true) : renderSong(attachmentEntry,item,true);
        const name = typeof item?.name === 'string' && item.name ? item.name : 'Attachment';
        const label = node('span'), location = node('small'), row = node('div','attachment-row');
        label.textContent = name;
        location.textContent = hasPhotoReference(item) ? 'Apple Photos' :
            selectedAttachmentType(item) && attachmentSource(item.src) && !Object.hasOwn(item,'photoId') ? 'Journal copy' : 'Unavailable';
        const open = node('button','attachment-open');
        open.type = 'button';
        open.append(label,location);
        open.setAttribute('aria-label','View ' + name + ', ' + location.textContent);
        open.onclick = () => item.type==='image'
            ? openPhotoGallery(attachmentEntry,items.filter(i=>i.type==='image'),item,open,false)
            : showAttachment(item,name);
        const remove = node('button','attachment-remove');
        remove.type = 'button';
        remove.textContent = '×';
        remove.dataset.tip = 'Remove from entry';
        remove.setAttribute('aria-label','Remove ' + name + ' from entry');
        remove.onclick = () => removeEntryAttachment(attachmentEntry,item);
        row.append(open,remove);
        return row;
    }));
}

function removeEntryAttachment(entry,item) {
    const index = entryItems(entry).indexOf(item);
    if (index < 0) return;
    function change(restore) {
        if (!entries.includes(entry)) return;
        const items = entryItems(entry), at = items.indexOf(item);
        if (restore && at < 0) items.splice(Math.min(index,items.length),0,item);
        else if (!restore && at >= 0) items.splice(at,1);
        else return;
        updateAttachmentButton(section(entry.id).querySelector('.entry-attachments'),entry);
        if (isEntrySong(item)) updateEntrySoundtrack(entry);
        if (attachmentDialog.open && attachmentEntry === entry) {
            renderAttachmentList();
            const row = attachmentList.children[Math.min(index,attachmentList.children.length-1)];
            (row?.querySelector('button') || el(attachmentMode === 'songs' ? 'entry-attachments-song' : 'entry-attachments-photos')).focus({preventScroll:true});
        }
        save();
    }
    performUndoableEdit(() => change(true),() => change(false),null,attachmentDialog);
}

function refreshEntrySongs(entry, songId) {
    updateEntrySoundtrack(entry);
    if (!attachmentDialog.open || attachmentEntry !== entry || attachmentMode !== 'songs') return;
    renderAttachmentList();
    const edit = songId && attachmentList.querySelector('[data-block="'+CSS.escape(songId)+'"] .song-edit');
    (edit || el('entry-attachments-song')).focus({preventScroll:true});
}

function showEntryAttachments(entry, trigger = document.activeElement, mode = 'media') {
    if (!entry) return;
    const sameView=attachmentDialog.open && attachmentEntry===entry && attachmentMode===mode;
    if (!sameView) { cancelPhotoSuggestions(); attachmentChoice=null; }
    select(entry.id);
    attachmentEntry = entry;
    attachmentTrigger = trigger;
    attachmentMode = mode;
    const songs = mode === 'songs';
    el('entry-attachments-heading').textContent = songs ? 'Songs' : 'Photos and files';
    el('entry-attachments-song').hidden = !songs;
    el('entry-attachments-files').hidden = songs;
    el('entry-attachments-photos').hidden = songs;
    attachmentDialog.querySelector('.attachment-note').hidden = songs;
    renderAttachmentList();
    const first = attachmentList.querySelector('button') || el(songs ? 'entry-attachments-song' : 'entry-attachments-photos');
    if (!attachmentDialog.open) {
        first.autofocus = true;
        attachmentDialog.show();
        first.autofocus = false;
    } else first.focus({preventScroll:true});
    if (!sameView) requestPhotoSuggestions();
}

function chooseEntryAttachments(source) {
    if (!attachmentEntry || attachmentMode !== 'media' || attachmentChoice) return;
    attachmentStatus.textContent = source === 'files' ? 'Opening file picker…' : 'Opening Photos…';
    attachmentChoice = {entry:attachmentEntry,journalId,id:uid()};
    post({op:'chooseEntryAttachments',source,journalId,entryId:attachmentEntry.id,requestId:attachmentChoice.id});
}

function finishEntryAttachments(requestId, items, errorText) {
    if (!attachmentChoice || requestId !== attachmentChoice.id) return;
    const choice = attachmentChoice;
    attachmentChoice = null;
    if (choice.journalId !== journalId || choice.entry!==attachmentEntry || attachmentMode!=='media' || !entries.includes(choice.entry) || !attachmentDialog.open) return;
    if (errorText) { attachmentStatus.textContent = errorText; return; }
    attachmentStatus.textContent = '';
    if (!Array.isArray(items) || !items.length) return;
    const existing = entryItems(choice.entry);
    const linked = new Set(existing.filter(hasPhotoReference).map(item => item.photoId));
    const added = [];
    for (const item of items) {
        if (!selectedAttachmentType(item)) continue;
        if (choice.photoId && (item.type!=='image' || item.photoId!==choice.photoId || !hasPhotoReference(item))) continue;
        const name = typeof item.name === 'string' ? item.name : '';
        if (Object.hasOwn(item,'photoId')) {
            if (!hasPhotoReference(item) || linked.has(item.photoId)) continue;
            linked.add(item.photoId);
            added.push({type:item.type,photoId:item.photoId,name});
        } else if (attachmentSource(item.src)) {
            added.push({type:item.type,src:item.src,name});
        }
    }
    if (!added.length) {
        attachmentStatus.textContent = 'No new attachments to add.';
        return;
    }
    const entry=choice.entry, index=existing.length;
    function change(attach) {
        if (choice.journalId!==journalId || !entries.includes(entry)) return;
        const items=entry.attachments ||= [];
        if (attach) items.splice(Math.min(index,items.length),0,...added);
        else entry.attachments=items.filter(item=>!added.includes(item));
        updateAttachmentButton(section(entry.id).querySelector('.entry-attachments'),entry);
        if (attachmentDialog.open && attachmentEntry===entry) renderAttachmentList();
        save();
    }
    if (!performUndoableEdit(()=>change(false),()=>change(true),null,attachmentDialog)) {
        attachmentStatus.textContent='Couldn’t attach the selection. Please try again.';
        return;
    }
    recordWritingStart(entry);
    attachmentDialog.close();
}

const inlineMediaButton = el('attach');
const inlineMediaLabel = inlineMediaButton.getAttribute('aria-label');
function finishOpeningMediaFiles() {
    inlineMediaButton.removeAttribute('aria-busy');
    inlineMediaButton.setAttribute('aria-label',inlineMediaLabel);
}
inlineMediaButton.onclick = () => {
    if (inlineMediaButton.hasAttribute('aria-busy')) return;
    inlineMediaButton.setAttribute('aria-busy','true');
    inlineMediaButton.setAttribute('aria-label','Opening file picker…');
    post({op:'choose'});
};
let filePickerPreparationTimer;
let preparedFileSource;
function prepareMediaFiles(source) {
    if (preparedFileSource === source) return;
    preparedFileSource = source;
    post({op:'prepareMediaFiles',source});
}
for (const button of [inlineMediaButton, el('entry-attachments-files'), el('song-file')]) {
    const source = button.id === 'song-file' ? 'songFile' : 'files';
    button.addEventListener('pointerenter',event => {
        if (event.pointerType === 'mouse' && preparedFileSource !== source)
            filePickerPreparationTimer = setTimeout(() => prepareMediaFiles(source),120);
    });
    button.addEventListener('pointerleave',() => clearTimeout(filePickerPreparationTimer));
    button.addEventListener('focus',() => {
        if (button.matches(':focus-visible')) prepareMediaFiles(source);
    });
}
el('entry-attachments-files').onclick = () => chooseEntryAttachments('files');
el('entry-attachments-photos').onclick = () => chooseEntryAttachments('photos');
el('entry-attachments-song').onclick = event => showSongDialog(attachmentEntry,null,false,'entry',event.currentTarget);
el('entry-attachments-close').onclick = () => attachmentDialog.close();
attachmentDialog.addEventListener('close',() => {
    if (attachmentDialog.open) return;
    const trigger = attachmentTrigger;
    resetEntryAttachments();
    scheduleEntryPlayer();
    if (trigger?.isConnected) trigger.focus({preventScroll:true});
});

// Keep the journal interactive behind these nonmodal pickers. A gallery above the tray
// handles its own dismissal. Clicking or tabbing to the journal should keep focus there.
function dismissOutsideEntryPickers(event) {
    if (!songDialog.open && !attachmentDialog.open) return;
    const target = event.target;
    if (songDialog.contains(target) || target.closest?.('dialog:modal')) return;
    if (songDialog.open) suspendSongForm();
    if (attachmentDialog.open && !attachmentDialog.contains(target)) {
        attachmentTrigger = null;
        attachmentDialog.close();
    }
}
document.addEventListener('pointerdown',dismissOutsideEntryPickers,true);
document.addEventListener('focusin',dismissOutsideEntryPickers);
document.addEventListener('keydown',event => {
    if (event.key !== 'Escape' || !songDialog.open && !attachmentDialog.open) return;
    if (event.defaultPrevented || event.isComposing || event.target.closest?.('dialog:modal')) return;
    event.preventDefault();
    if (songDialog.open) dismissSong();
    else attachmentDialog.close();
});
