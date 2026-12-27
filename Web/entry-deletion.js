'use strict';

function entryIndexItem(row,entry) {
    const item = node('div','index-item');
    const remove = node('button','entry-trash');
    remove.type = 'button';
    remove.setAttribute('aria-label','Delete entry');
    remove.setAttribute('aria-describedby',row.id);
    remove.setAttribute('aria-haspopup','dialog');
    remove.dataset.tip = 'Delete entry';
    remove.innerHTML = '<svg class="icon" viewBox="0 0 20 20" aria-hidden="true"><path d="M3 5h14M7 5V3h6v2M5 5l.8 11a1.5 1.5 0 0 0 1.5 1.4h5.4a1.5 1.5 0 0 0 1.5-1.4L15 5M8.4 8.5v5.4m3.2-5.4v5.4"/></svg>';
    remove.onclick = () => confirmEntryDeletion(entry);
    item.append(row,remove);
    return item;
}

const entryDeletion = el('delete-entry-dialog');
el('delete-entry-cancel').onclick = () => entryDeletion.close();
function confirmEntryDeletion(entry) {
    if (!entry || emptyJournalDraft || journalChangePending || !entries.includes(entry) || document.querySelector('dialog[open]')) return;
    const owner = journalId, {label,keys} = pickerLabel(entry);
    el('delete-entry-target').textContent = label + ' · ' + keys;
    const undo = shortcutLabel(shortcutBinding('undo'));
    el('delete-entry-details').textContent = undo ? 'You can undo this with '+undo+' while this journal is open.' :
        'You can undo this while this journal is open.';
    el('delete-entry-confirm').onclick = () => {
        if (!entryDeletion.open) return;
        entryDeletion.close();
        if (journalId===owner && !journalChangePending && entries.includes(entry)) deleteEntryWithUndo(entry);
    };
    entryDeletion.showModal();
}

function deleteEntryWithUndo(entry) {
    const journal = entries;
    let source, article, draft, heir, media;
    const metadata = ['importFingerprint','importReview','importedAt'];
    function syncTimeline() {
        recoveryIndexes.delete(entries);
        renderIndex(sortTimelineEntries(),true);
        marksChanged(entry);
        scheduleJournalSave();
        flushJournalSave();
    }
    function remove() {
        if (journal!==entries || !entries.includes(entry)) return;
        source = entries.indexOf(entry);
        const position = displayedEntries.indexOf(entry);
        const neighbor = displayedEntries[position+1] || displayedEntries[position-1];
        article = section(entry.id);
        if (article.contains(servicePlayback?.card ?? null)) stopServicePlayback();
        if (article.contains(openSongPlayer?.button ?? null)) closeSongPlayer();
        media = [...article.querySelectorAll('audio[src],video[src]')].map(player=>[player,player.getAttribute('src')]);
        // The first entry of each import owns its review and duplicate detection.
        const next = entries[source+1];
        heir = entry.importFingerprint && next && metadata.every(key=>!(key in next)) ? next : null;
        if (heir) for (const key of metadata) if (key in entry) heir[key]=entry[key];

        const apply = () => {
            article.classList.remove('current-entry','new-entry-page');
            article.remove();
            entries.splice(source,1);
            emptyJournalDraft = !entries.length;
            draft = emptyJournalDraft ? blankEntry() : null;
            if (draft) {
                entries.push(draft);
                el('entries').append(renderEntry(draft));
            }
            syncTimeline();
        };
        if (active!==entry.id) {
            holdTimelinePosition(apply);
            return;
        }
        apply();
        jumpToEntry((neighbor || draft).id);
        if (!el('searchBar').hidden) scan();
    }
    function restore() {
        if (journal!==entries || entries.includes(entry)) return;
        if (draft && emptyJournalDraft && entries[0]===draft) {
            section(draft.id).remove();
            entries.shift();
        }
        if (heir) for (const key of metadata) delete heir[key];
        emptyJournalDraft = false;
        entries.splice(source,0,entry);
        const ordered = sortTimelineEntries(), next = ordered[ordered.indexOf(entry)+1];
        article.classList.toggle('new-entry-page',entry.id===newEntryPageId);
        el('entries').insertBefore(article,next ? section(next.id) : null);
        // The media observer releases decoders and Photos requests on removal.
        for (const [player,src] of media) player.setAttribute('src',src);
        updateAttachmentButton(article.querySelector('.entry-attachments'),entry);
        syncTimeline();
        jumpToEntry(entry.id);
        if (!el('searchBar').hidden) scan();
    }
    // Leave the entry untouched if WebKit can't register the undo action.
    return performUndoableEdit(restore,remove);
}
