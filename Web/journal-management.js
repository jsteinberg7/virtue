'use strict';

const journalActionsMenu = el('journal-actions-menu');
let journalActionsTrigger = null;

function closeJournalActions() {
    if (!journalActionsTrigger) return false;
    journalActionsMenu.hidden = true;
    journalActionsMenu.replaceChildren();
    journalActionsTrigger.setAttribute('aria-expanded','false');
    journalActionsTrigger.focus({preventScroll:true});
    journalActionsTrigger = null;
    return true;
}

function positionJournalActions() {
    if (!journalActionsTrigger) return;
    const rect = journalActionsTrigger.getBoundingClientRect();
    const height = journalActionsMenu.offsetHeight;
    const top = rect.bottom + height + 10 <= innerHeight ? rect.bottom + 3 : rect.top - height - 3;
    journalActionsMenu.style.left = Math.max(6,rect.right - journalActionsMenu.offsetWidth) + 'px';
    journalActionsMenu.style.top = Math.max(6,top) + 'px';
}

function journalManagementRow(journal, archived) {
    const row = node('div','journal-management-row');
    if (journal.id === journalId) row.setAttribute('aria-current','true');
    const name = node('span');
    name.textContent = journal.name;
    const trigger = node('button','journal-more');
    trigger.type = 'button';
    trigger.dataset.id = journal.id;
    trigger.setAttribute('aria-label','Actions for ' + journal.name);
    trigger.setAttribute('aria-controls',journalActionsMenu.id);
    trigger.setAttribute('aria-haspopup','menu');
    trigger.setAttribute('aria-expanded','false');
    trigger.innerHTML = '<svg class="icon" viewBox="0 0 20 20" aria-hidden="true"><path d="M4 10h.1M10 10h.1M16 10h.1"/></svg>';
    row.append(name,trigger);

    function action(label, run) {
        const button = node('button');
        button.type = 'button';
        button.tabIndex = -1;
        button.setAttribute('role','menuitem');
        button.textContent = label;
        button.onclick = () => {
            if (journalChangePending || journalActionsTrigger !== trigger) return;
            closeJournalActions();
            run();
        };
        journalActionsMenu.append(button);
        return button;
    }
    function open(last) {
        if (journalChangePending) return;
        closeJournalActions();
        journalActionsTrigger = trigger;
        trigger.setAttribute('aria-expanded','true');
        journalActionsMenu.setAttribute('aria-label',trigger.getAttribute('aria-label'));
        if (!journal.deleting) {
            action('Rename', () => editJournalName(journal,row,trigger));
            const move = action(archived ? 'Restore' : 'Archive', () => {
                (el('journal-delete-cancel') || el('journal-rename-cancel'))?.click();
                requestJournalChange({op:archived ? 'unarchiveJournal' : 'archiveJournal', id:journal.id, fromJournalId:journalId});
            });
            if (!archived && journals.length === 1) {
                move.disabled = true;
                move.title = 'Keep at least one journal visible.';
            }
        }
        if (archived) {
            const remove = action(journal.deleting ? 'Retry deletion…' : 'Delete…',
                () => confirmJournalDeletion(journal,row,trigger));
            remove.className = 'journal-delete';
        }
        journalActionsMenu.hidden = false;
        positionJournalActions();
        const enabled = journalActionsMenu.querySelectorAll('button:enabled');
        enabled[last ? enabled.length-1 : 0].focus({preventScroll:true});
    }
    trigger.onclick = () => journalActionsTrigger === trigger ? closeJournalActions() : open(false);
    trigger.onkeydown = event => {
        if (!['ArrowDown','ArrowUp'].includes(event.key)) return;
        event.preventDefault();
        open(event.key === 'ArrowUp');
    };
    return row;
}

journalDialog.addEventListener('pointerdown',event => {
    if (journalActionsTrigger && !journalActionsTrigger.contains(event.target) && !journalActionsMenu.contains(event.target)) {
        closeJournalActions();
    }
});
el('journal-management-list').addEventListener('scroll',closeJournalActions);
window.addEventListener('resize',positionJournalActions);

function setJournalArchiveExpanded(expanded) {
    el('journal-archived').hidden = !expanded;
    el('journal-archive-toggle').setAttribute('aria-expanded',String(expanded));
}

el('journal-archive-toggle').onclick = () => {
    if (journalChangePending) return;
    closeJournalActions();
    const group = el('journal-archived');
    group.querySelector('#journal-delete-cancel, #journal-rename-cancel')?.click();
    setJournalArchiveExpanded(group.hidden);
    placeJournalPicker();
    el('journal-archive-toggle').focus();
    if (!group.hidden) group.firstElementChild?.scrollIntoView({block:'nearest'});
};

function openJournalPanel(kind, row, trigger) {
    if (journalChangePending) return null;
    (el('journal-delete-cancel') || el('journal-rename-cancel'))?.click();
    clearJournalError();
    const panel = el(kind + '-template').content.firstElementChild.cloneNode(true);
    row.replaceWith(panel);
    const cancel = el(kind + '-cancel');
    cancel.onclick = () => {
        if (journalChangePending) return;
        clearJournalError();
        panel.replaceWith(row);
        placeJournalPicker();
        trigger.focus();
    };
    return panel;
}

function editJournalName(journal, row, trigger) {
    const form = openJournalPanel('journal-rename',row,trigger);
    if (!form) return;
    const input = el('journal-rename-name');
    input.value = journal.name;
    input.oninput = clearJournalError;
    form.onsubmit = event => {
        event.preventDefault();
        if (journalChangePending) return;
        const name = input.value.trim();
        if (!name) return journalError('Enter a journal name.');
        if (name === journal.name) return el('journal-rename-cancel').click();
        input.readOnly = true;
        requestJournalChange({op:'renameJournal',id:journal.id,fromJournalId:journalId,name});
    };
    placeJournalPicker();
    input.focus();
    input.select();
}

function confirmJournalDeletion(journal, row, trigger) {
    if (!openJournalPanel('journal-delete',row,trigger)) return;
    el('journal-delete-title').textContent = (journal.deleting ? 'Finish deleting “' : 'Delete “') + journal.name + '”?';
    el('journal-delete-confirm').onclick = () => requestJournalChange({
        op:'deleteJournal', id:journal.id, fromJournalId:journalId, confirmedName:journal.name
    });
    placeJournalPicker();
    el('journal-delete-cancel').focus();
}

function showJournalManagement(focusID) {
    if (!journalId || journalChangePending) return;
    clearJournalError();
    el('journal-picker').hidden = true;
    el('journal-form').hidden = true;
    el('journal-management').hidden = false;
    const expanded = !!focusID && !el('journal-archived').hidden && archivedJournals.length > 0;
    el('journal-visible').replaceChildren(...journals.map(item => journalManagementRow(item,false)));
    el('journal-archive').hidden = archivedJournals.length === 0;
    el('journal-archive-count').textContent = archivedJournals.length;
    setJournalArchiveExpanded(expanded);
    el('journal-archived').replaceChildren(...archivedJournals.map(item => journalManagementRow(item,true)));
    presentJournalDialog('Manage journals');
    if (!focusID) el('journal-management-list').scrollTop = 0;
    const moved = [...el('journal-management-list').querySelectorAll('.journal-more')].find(b => b.dataset.id === focusID);
    const target = moved?.closest('[hidden]') ? el('journal-archive-toggle') : moved;
    (target || el('journal-management-back')).focus();
}

function journalCatalogUpdated(state, changedID) {
    if (state.currentId !== journalId) return;
    updateJournalCatalog(state);
    if (journalDialog.open) showJournalManagement(changedID);
}

el('journal-manage').onclick = () => showJournalManagement();
el('journal-management-back').onclick = showJournalPicker;
