'use strict';

const journalDialog = el('journal-dialog');
const journalSwitcher = el('journal-switcher');
let journalId = null;
let journals = [];
let archivedJournals = [];
let journalReturnFocus = null;
let journalChangePending = false;
let initialBackupStatusRequested = false;

function updateJournalCatalog(state) {
    const selected = state.journals.find(journal => journal.id === state.currentId);
    if (!selected) throw new Error('The selected journal could not be loaded.');
    journals = state.journals;
    archivedJournals = state.archivedJournals || [];
    journalId = selected.id;
    el('journal-label').textContent = selected.name;
    journalSwitcher.setAttribute('aria-label', 'Switch journal, currently ' + selected.name);
    journalChangePending = false;
    journalDialog.removeAttribute('aria-busy');
}

function loadJournal(state, data) {
    updateJournalCatalog(state);
    resetAttachmentThumbnails();
    if (journalDialog.open) journalDialog.close();
    // Swift loads a fresh page per journal to clear the prior undo stack and chat.
    start(data === null && journalId !== 'personal' ? [] : data);
    if (!initialBackupStatusRequested) {
        initialBackupStatusRequested = true;
        post({op:'autoBackup',action:'status'});
    }
}

function placeJournalPicker() {
    const rect = el('journal-form').hidden ? journalSwitcher.getBoundingClientRect() : null;
    const width = journalDialog.offsetWidth, height = journalDialog.offsetHeight;
    const left = rect?.width ? rect.left : (innerWidth - width) / 2;
    const top = rect?.width ? rect.bottom + 4 : (innerHeight - height) / 2;
    journalDialog.style.left = Math.max(8, Math.min(left, innerWidth - width - 8)) + 'px';
    journalDialog.style.top = Math.max(8, Math.min(top, innerHeight - height - 8)) + 'px';
}

function clearJournalError() {
    el('journal-error').hidden = true;
    el('journal-error').textContent = '';
    el('journal-name').removeAttribute('aria-invalid');
    el('journal-rename-name')?.removeAttribute('aria-invalid');
}

function journalError(message) {
    journalChangePending = false;
    journalDialog.removeAttribute('aria-busy');
    if (!journalDialog.open) showJournalPicker();
    const error = el('journal-error');
    error.hidden = false;
    error.textContent = message;
    const input = !el('journal-form').hidden && !el('journal-naming').hidden ? el('journal-name') :
        !el('journal-management').hidden && el('journal-rename-name');
    if (input) {
        input.readOnly = false;
        input.setAttribute('aria-invalid','true');
        input.focus();
    }
    placeJournalPicker();
}

function requestJournalChange(message) {
    if (journalChangePending) return;
    clearJournalError();
    journalChangePending = true;
    journalDialog.setAttribute('aria-busy','true');
    flushJournalSave();
    const chat = window.pendingChatHistoryRecord?.();
    post(chat ? {...message,fromJournalId:journalId,chat} : message);
}

function presentJournalDialog(label) {
    closeJournalActions();
    journalDialog.setAttribute('aria-label',label);
    // showModal() makes every paragraph inert, forcing WebKit to restyle the
    // entire editor. Keep the focus loop and outside-click shield local instead.
    if (!journalDialog.open) {
        journalReturnFocus = document.activeElement === document.body ? journalSwitcher : document.activeElement;
        journalDialog.show();
    }
    journalSwitcher.setAttribute('aria-expanded','true');
    placeJournalPicker();
}

function showJournalPicker() {
    if (!journalId || journalChangePending) return;
    clearJournalError();
    el('journal-form').hidden = true;
    el('journal-management').hidden = true;
    el('journal-picker').hidden = false;
    const choices = journals.map(journal => {
        const button = node('button','journal-choice');
        button.type = 'button';
        button.dataset.id = journal.id;
        const label = node('span');
        label.textContent = journal.name;
        button.append(label);
        if (journal.id === journalId) {
            button.autofocus = true;
            button.setAttribute('aria-current','true');
            button.insertAdjacentHTML('beforeend','<svg class="icon" viewBox="0 0 20 20" aria-hidden="true"><path d="m4.1 10.1 3.9 3.8 8-8.3"/></svg>');
        }
        button.onclick = () => {
            if (journalChangePending) return;
            if (journal.id === journalId) journalDialog.close();
            else requestJournalChange({op:'switchJournal',id:journal.id});
        };
        return button;
    });
    el('journal-choices').replaceChildren(...choices);
    presentJournalDialog('Switch journal');
    el('journal-choices').querySelector('[aria-current]')?.focus();
}

let newJournalFromPicker = false;
let onboarding = null;

// First run has its own page. Native setup can return here after a password
// prompt or file picker, keeping the draft and any unconfirmed choices.
function showOnboarding(state) {
    if (journalId) return;
    document.documentElement.classList.add('onboarding');
    const firstVisit = !onboarding;
    onboarding ??= {path:null};
    onboarding.touchIDAvailable = state.touchIDAvailable === true;
    journalChangePending = false;
    journalDialog.removeAttribute('aria-busy');
    el('journal-picker').hidden = true;
    el('journal-management').hidden = true;
    el('journal-dismiss').hidden = true;
    el('journal-form').hidden = false;
    el('journal-form').inert = false;
    el('journal-continue').textContent = 'Continue';
    const encrypt = el('journal-encrypt'), backup = el('journal-backup');
    encrypt.disabled = state.protected;
    backup.disabled = state.backup;
    if (state.protected) encrypt.checked = true;
    if (state.backup) backup.checked = true;
    if (firstVisit) showJournalStep('intro','journal-start');
    else if (onboarding.path) showPrivacyStep(onboarding.path);
    else showJournalStep('paths','journal-import');
    if (state.error) journalError(state.error);
}

function updatePrivacyOptions() {
    const encrypted = el('journal-encrypt').checked;
    const showTouchID = encrypted && onboarding.touchIDAvailable;
    el('journal-touch-id-row').hidden = !showTouchID;
    el('journal-touch-id').disabled = !showTouchID;
    el('journal-backup-detail').textContent = el('journal-backup').disabled ? 'Encrypted backups are on.' :
        encrypted ? 'Your library password also unlocks backups. Keep it somewhere you can access on another device.' :
        'You’ll set a password for backups. Your library on this Mac will stay unencrypted.';
}
el('journal-encrypt').onchange = updatePrivacyOptions;

function showPrivacyStep(path) {
    onboarding.path = path;
    const encrypt = el('journal-encrypt');
    el('journal-encrypt-detail').textContent = encrypt.disabled ? 'Your library is encrypted.' :
        path === 'import' ? 'Recommended. You’ll set a password before importing. Encryption stays on if you cancel the import.' :
        'Recommended. You’ll choose a password to unlock your library.';
    updatePrivacyOptions();
    const first = el('journal-privacy').querySelector('input:enabled');
    showJournalStep('privacy',first?.id || 'journal-continue');
}

function showJournalStep(step, focus) {
    if (journalChangePending) return;
    clearJournalError();
    el('journal-intro').hidden = step !== 'intro';
    el('journal-form-title').parentElement.hidden = step === 'intro';
    el('journal-paths').hidden = step !== 'paths';
    el('journal-naming').hidden = step !== 'naming';
    el('journal-privacy').hidden = step !== 'privacy';
    el('journal-actions').hidden = step === 'paths' || step === 'intro';
    const title = onboarding ? {intro:'Welcome to Virtue',paths:'Choose how to start',naming:'Name your journal',privacy:'Privacy and backups'}[step] : 'New journal';
    el('journal-form-title').textContent = title;
    presentJournalDialog(title);
    el(focus).focus();
}

function showNewJournalForm() {
    if (!journalId || journalChangePending) return;
    if (journalDialog.open && !el('journal-form').hidden) {
        if (!el('journal-naming').hidden) el('journal-name').focus();
        return;
    }
    newJournalFromPicker = journalDialog.open && !el('journal-picker').hidden;
    el('journal-picker').hidden = true;
    el('journal-management').hidden = true;
    el('journal-form').hidden = false;
    el('journal-name').value = '';
    el('journal-name').readOnly = false;
    showJournalStep('paths','journal-import');
}
journalSwitcher.onclick = showJournalPicker;
el('journal-create').onclick = showNewJournalForm;
el('journal-dismiss').onclick = () => { if (!onboarding && !journalChangePending) journalDialog.close(); };
el('journal-import').onclick = () => {
    if (onboarding) return showPrivacyStep('import');
    journalDialog.close();
    post({op:'import',journalId});
};
el('journal-start').onclick = () => showJournalStep('paths','journal-import');
el('journal-blank').onclick = () => showJournalStep('naming','journal-name');
el('journal-back').onclick = () => {
    if (journalChangePending) return;
    const path = onboarding?.path;
    if (onboarding) onboarding.path = null;
    if (path === 'blank') showJournalStep('naming','journal-name');
    else showJournalStep('paths',path === 'import' ? 'journal-import' : 'journal-blank');
};
el('journal-paths').onkeydown = event => {
    if (!['ArrowLeft','ArrowRight','ArrowUp','ArrowDown','Home','End'].includes(event.key)) return;
    event.preventDefault();
    const first = event.key === 'Home' || (event.key !== 'End' && document.activeElement === el('journal-blank'));
    el(first ? 'journal-import' : 'journal-blank').focus();
};
el('journal-form').onsubmit = event => {
    event.preventDefault();
    if (journalChangePending || el('journal-actions').hidden) return;
    const name = el('journal-name').value.trim();
    if (onboarding?.path) {
        clearJournalError();
        journalChangePending = true;
        journalDialog.setAttribute('aria-busy','true');
        el('journal-form').inert = true;
        const path = onboarding.path;
        el('journal-continue').textContent = el('journal-encrypt').checked && !el('journal-encrypt').disabled
            ? 'Setting up encryption…' : path === 'import' ? 'Preparing import…' : 'Creating journal…';
        const touchID = el('journal-touch-id');
        post({op:'onboarding',path,name:path === 'blank' ? name : '',
            encrypt:el('journal-encrypt').checked,touchID:!touchID.disabled && touchID.checked,backup:el('journal-backup').checked});
        return;
    }
    if (!name) {
        journalError('Enter a journal name.');
        return;
    }
    if (onboarding) return showPrivacyStep('blank');
    el('journal-name').readOnly = true;
    requestJournalChange({op:'newJournal',name});
};
el('journal-name').oninput = clearJournalError;
journalDialog.onclose = () => {
    if (journalDialog.open) return;
    closeJournalActions();
    journalSwitcher.setAttribute('aria-expanded','false');
    if (document.activeElement === document.body || journalDialog.contains(document.activeElement)) {
        journalReturnFocus?.focus({preventScroll:true});
    }
    journalReturnFocus = null;
};
function cancelJournalDialog(event) {
    event.preventDefault();
    if (journalChangePending || closeJournalActions()) return;
    if (!el('journal-form').hidden) {
        if (!el('journal-intro').hidden) el('journal-start').focus();
        else if (el('journal-paths').hidden) el('journal-back').click();
        else if (onboarding) el('journal-import').focus();
        else if (newJournalFromPicker) showJournalPicker();
        else journalDialog.close();
        return;
    }
    const cancel = el('journal-delete-cancel') || el('journal-rename-cancel');
    if (!el('journal-management').hidden && cancel) {
        cancel.click();
        return;
    }
    if (el('journal-picker').hidden) showJournalPicker();
    else journalDialog.close();
}
journalDialog.oncancel = cancelJournalDialog;
// WebKit can move focus to the body when clicking a label or dialog padding.
document.addEventListener('keydown', event => {
    if (!journalDialog.open || event.isComposing || event.defaultPrevented) return;
    if (event.target.closest?.('dialog:modal')) return;
    if (onboarding && event.repeat && event.key === 'Enter') event.preventDefault();
    if (event.key === 'Escape') cancelJournalDialog(event);
    if (event.key === 'Tab') {
        closeJournalActions();
        const controls = [...journalDialog.querySelectorAll('button:enabled, input:enabled')]
            .filter(control => control.tabIndex >= 0 && control.getClientRects().length);
        event.preventDefault();
        const index = controls.indexOf(document.activeElement);
        const next = event.shiftKey ? (index <= 0 ? controls.length - 1 : index - 1) : index + 1;
        (controls[next] || controls[0])?.focus();
    }
});
journalDialog.addEventListener('click', event => {
    if (onboarding || journalChangePending || event.target !== journalDialog) return;
    const rect = journalDialog.getBoundingClientRect();
    if (event.clientX < rect.left || event.clientX > rect.right ||
        event.clientY < rect.top || event.clientY > rect.bottom) journalDialog.close();
});
journalDialog.addEventListener('keydown',event => {
    const menu = event.target.closest('#journal-picker, #journal-actions-menu');
    if (!menu) return;
    if (!['ArrowDown','ArrowUp','Home','End'].includes(event.key)) return;
    event.preventDefault();
    const choices = [...menu.querySelectorAll('button:enabled')];
    const index = choices.indexOf(document.activeElement);
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? choices.length - 1 :
        (index + (event.key === 'ArrowDown' ? 1 : -1) + choices.length) % choices.length;
    choices[next].focus();
});
window.addEventListener('resize', () => { if (journalDialog.open) placeJournalPicker(); });
