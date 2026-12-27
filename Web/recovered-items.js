'use strict';

const recoveryGroups = new Map([
    ['Recovered media','recoveredMedia'], ['Recovered drawings','diagram'],
    ['Recovered pages','sourcePage'], ['Recovered charts','chart']
]);

// Index by stable block ID once per library, including when rendering every
// gallery on startup. The anchors themselves track entry changes and Undo.
const recoveryIndexes = new WeakMap();
function recoveryAnchors(entry,block) {
    let byBlock = recoveryIndexes.get(entries);
    if (!byBlock) {
        byBlock = new Map();
        for (const owner of entries) {
            if (!Array.isArray(owner.importReview?.annotations)) continue;
            for (const anchor of owner.importReview.annotations) {
                if (!anchor?.blockID) continue;
                if (!byBlock.has(anchor.blockID)) byBlock.set(anchor.blockID,[]);
                byBlock.get(anchor.blockID).push(anchor);
            }
        }
        recoveryIndexes.set(entries,byBlock);
    }
    return (byBlock.get(block.id) || []).filter(a=>a.entryID===entry.id);
}

function isRecoveredItem(entry,block) {
    if (!entry || block?.type !== 'media' || block.table || block.recoveryPlaced || block.items?.length !== 1) return false;
    const item = block.items[0];
    if (typeof item?.src !== 'string' || !item.src.startsWith('../media/') || !attachmentSource(item.src) ||
        !['image','audio','video'].includes(item.type)) return false;
    if (recoveryGroups.has(entry.title)) return true;
    return recoveryAnchors(entry,block).some(a => a.kind === 'recoveredMedia' ||
        (!a.date && ['diagram','sourcePage','chart'].includes(a.kind)));
}

// Legacy reviews infer their links from the original block order and generated
// captions. Freeze those links before moving a block outside that sequence.
function legacyRecoveryLinks(source) {
    const index = entries.indexOf(source);
    const start = entries.findLastIndex((entry,i) => i <= index && entry.importFingerprint);
    const review = entries[start]?.importReview;
    if (!review || review.annotations != null) return null;
    const stats = review.stats || {};
    const end = stats.entries > 0 ? Math.min(entries.length,start+stats.entries) : entries.length;
    if (index >= end) return null;
    const annotations = [];
    for (let i=start;i<end;i++) {
        const entry = entries[i];
        if (i !== start && entry.importFingerprint) break;
        const target = {entryID:entry.id,date:validEntryDate(entry.date)};
        const group = recoveryGroups.get(entry.title);
        if (!group && !target.date) {
            annotations.push({...target,kind:'undated'});
        }
        const captions = new Map();
        if (group === 'chart' || group === 'diagram') {
            entry.blocks.forEach((b,j)=>{
                const page = Number(/^Page (\d+)$/.exec(entry.blocks[j-1]?.text)?.[1]);
                if (page && b.type==='media') captions.set(b.id,page);
            });
        }
        for (const block of importReviewEntry(entry).blocks) {
            if (block.type === 'chart' && block.preview && (block.previewPage || stats.charts)) {
                annotations.push({...target,blockID:block.id,kind:block.previewPage?'sourcePage':'chart',
                    mediaType:'image',src:block.preview,page:block.previewPage});
            }
            for (const {name,type,src} of block.items || []) {
                const page = Number(/^Original Pages page (\d+)$/.exec(name)?.[1]) || undefined;
                let kind;
                if (['video','audio'].includes(type) && group === 'recoveredMedia') kind = group;
                else if (type === 'image') {
                    if (page && (group === 'sourcePage' || stats.sourcePagesRecovered)) kind = 'sourcePage';
                    if (name === 'Diagram' && (group === 'diagram' || stats.diagrams)) kind = 'diagram';
                    if (name === 'Chart' && (group === 'chart' || stats.charts)) kind = 'chart';
                }
                if (kind) annotations.push({...target,blockID:block.id,kind,mediaType:type,name,src,page:page || captions.get(block.id)});
            }
        }
    }
    return {review,annotations};
}

function moveRecoveredItem(entryID,blockID,destinationID,src) {
    const source = entries.find(e=>e.id===entryID), destination = entries.find(e=>e.id===destinationID);
    const at = source?.blocks.findIndex(b=>b.id===blockID), block = source?.blocks[at];
    if (!destination || !validEntryDate(destination.date) || source===destination || !isRecoveredItem(source,block) || block.items[0].src!==src ||
        destination.blocks.some(b=>b.id===blockID) || document.querySelector('dialog[open]')) return false;

    const legacy = legacyRecoveryLinks(source);
    const anchors = recoveryAnchors(source,block);
    if (legacy) anchors.push(...legacy.annotations.filter(a=>a.entryID===entryID && a.blockID===blockID));
    const original = anchors.map(a=>({...a}));
    const page = anchors.find(a=>a.page)?.page || Number(/^Original Pages page (\d+)$/.exec(block.items[0].name)?.[1]);
    const plain = b=>b?.type==='text' && Object.keys(b).every(k=>['id','type','text'].includes(k));
    const previous = source.blocks[at-1];
    const caption = page && plain(previous) && previous.text==='Page '+page && !bookmarkOffsets(source,previous.id).length ? previous : null;
    const start = caption ? at-1 : at;
    const remaining = source.blocks.filter(b=>b!==caption && b!==block);
    // A renamed, dated or annotated entry is user data, even if it looks empty.
    const retire = !source.date && recoveryGroups.has(source.title) &&
        Object.keys(source).every(k=>['id','date','title','blocks'].includes(k)) &&
        remaining.length<=1 && remaining.every(b=>plain(b) && !b.text);
    const sourceIndex = entries.indexOf(source);
    const tail = destination.blocks.at(-1);
    const addTail = tail?.type!=='text' || tail.table || tail.text;
    const position = destination.blocks.length - (addTail ? 0 : 1);
    const spacer = addTail ? paragraph('') : null;
    const placeholder = !retire && !remaining.length ? paragraph('') : null;
    const element = (article,b) => b && article.querySelector('[data-field="'+CSS.escape(b.id)+'"],[data-block="'+CSS.escape(b.id)+'"]');
    let detached;
    function remove(entry,b) {
        const article = section(entry.id), node = element(article,b);
        if (node) {
            if (b.type==='media') unloadLocalMedia(node);
            node.remove();
        }
        entry.blocks.splice(entry.blocks.indexOf(b),1);
    }
    function insert(entry,b,index) {
        const article = section(entry.id), next = element(article,entry.blocks[index]);
        entry.blocks.splice(index,0,b);
        article.insertBefore(renderEntryBlock(entry,b),next?.closest('.journal-table') || next || null);
    }
    function change(forward) {
        if (!entries.includes(destination)) return;
        if (forward) {
            if (!entries.includes(source) || !source.blocks.includes(block)) return;
            if (legacy) { legacy.review.annotations = legacy.annotations; recoveryIndexes.delete(entries); }
            for (const a of anchors) Object.assign(a,{entryID:destination.id,date:validEntryDate(destination.date),src});
            remove(source,block);
            if (caption) remove(source,caption);
            if (placeholder) insert(source,placeholder,0);
            if (retire) {
                detached = section(source.id);
                detached.remove();
                entries.splice(entries.indexOf(source),1);
                renderIndex(sortTimelineEntries(),true);
            }
            block.recoveryPlaced = true;
            insert(destination,block,position);
            if (spacer) insert(destination,spacer,position+1);
        } else {
            if (!destination.blocks.includes(block)) return;
            if (legacy) { delete legacy.review.annotations; recoveryIndexes.delete(entries); }
            anchors.forEach((a,i)=>{
                Object.assign(a,original[i]);
                if (!('src' in original[i])) delete a.src;
            });
            remove(destination,block);
            if (spacer && destination.blocks.includes(spacer) && !spacer.text) remove(destination,spacer);
            if (retire) {
                entries.splice(sourceIndex,0,source);
                const ordered = sortTimelineEntries(), next = ordered[ordered.indexOf(source)+1];
                el('entries').insertBefore(detached,next ? section(next.id) : null);
                renderIndex(ordered,true);
            }
            if (placeholder && source.blocks.includes(placeholder) && !placeholder.text) remove(source,placeholder);
            delete block.recoveryPlaced;
            if (caption) insert(source,caption,start);
            insert(source,block,at);
        }
        save();
        jumpToImportItem(forward ? destination.id : source.id,block.id);
    }
    return performUndoableEdit(()=>change(false),()=>change(true));
}
