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
    resetIdeas();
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
    onboarding ??= {path:null, choices:{}};
    onboarding.protected = state.protected === true;
    onboarding.hasBackup = state.backup === true;
    onboarding.touchIDAvailable = state.touchIDAvailable === true;
    journalChangePending = false;
    journalDialog.removeAttribute('aria-busy');
    el('journal-picker').hidden = true;
    el('journal-management').hidden = true;
    el('journal-dismiss').hidden = true;
    el('journal-form').hidden = false;
    el('journal-form').inert = false;
    el('journal-continue').textContent = 'Continue';
    if (firstVisit) showJournalStep('intro','journal-start');
    else if (onboarding.path) showPrivacyStep(onboarding.path);
    else showJournalStep('paths','journal-import');
    if (state.error) journalError(state.error);
}

// Choices are a draft until the last answer. A native retry may have already
// encrypted the library, even if the user canceled the document picker.
function privacySteps() {
    const {protected:secured, hasBackup, touchIDAvailable, choices} = onboarding;
    const encrypted = secured || choices.encrypt !== false;
    const steps = [];
    if (!secured) {
        steps.push('encrypt');
        if (encrypted && touchIDAvailable) steps.push('touchID');
    }
    if (!hasBackup) steps.push('backup');
    if (encrypted) steps.push('pairPhone');
    return steps;
}

function privacyPrompt(step) {
    switch (step) {
    case 'encrypt':
        return ['Keep your writing private',
            onboarding.path === 'import'
                ? 'Choose a password to encrypt your journals on this Mac. Encryption stays on even if you cancel the import.'
                : 'Protect every journal on this Mac with one password. Keep it safe. Virtue can’t recover it for you.',
            'Encrypt my journals', 'Continue without encryption'];
    case 'touchID':
        return ['Unlock with Touch ID',
            'Use your fingerprint to open Virtue on this Mac. Your password still works whenever you need it.',
            'Use Touch ID', 'Use password only'];
    case 'backup':
        return ['Back up to iCloud Drive',
            onboarding.protected || onboarding.choices.encrypt
                ? 'Automatically save an encrypted copy after you write. Your library password unlocks it on a new Mac.'
                : 'Set a password for backups. Virtue saves an encrypted copy after you write. Journals on this Mac stay unencrypted.',
            'Turn on backups', 'Not now'];
    case 'pairPhone':
        return ['Capture ideas on iPhone',
            'After setup, scan a code with Virtue Ideas to send encrypted notes to this journal via iCloud Drive.',
            'Pair my iPhone', 'Not now'];
    }
}

function showPrivacyStep(path, index = 0) {
    if (journalChangePending) return;
    onboarding.path = path;
    const steps = privacySteps(), step = steps[index];
    const [title, description, yes, no] = privacyPrompt(step);
    const panel = el('journal-privacy');
    panel.dataset.step = step;
    el('journal-question').textContent = title;
    el('journal-detail').textContent = description;
    el('journal-yes').textContent = yes;
    el('journal-no').textContent = no;
    const progress = el('journal-progress');
    progress.setAttribute('aria-label', 'Step ' + (index + 1) + ' of ' + steps.length);
    progress.replaceChildren(...steps.map(key => {
        const dot = document.createElement('span');
        if (key === step) dot.setAttribute('aria-current','step');
        return dot;
    }));
    progress.hidden = steps.length === 1;
    const chosen = onboarding.choices[step] ?? (step === 'encrypt');
    showJournalStep('privacy',chosen ? 'journal-yes' : 'journal-no');
}

function choosePrivacy(value, event) {
    if (!onboarding?.path || journalChangePending || el('journal-privacy').hidden || event.detail > 1) return;
    const {choices, path, protected:secured, hasBackup, touchIDAvailable} = onboarding;
    const step = el('journal-privacy').dataset.step;
    choices[step] = value;
    const steps = privacySteps(), index = steps.indexOf(step);
    if (index + 1 < steps.length) return showPrivacyStep(path,index + 1);

    clearJournalError();
    journalChangePending = true;
    journalDialog.setAttribute('aria-busy','true');
    el('journal-form').inert = true;
    const encrypt = secured || choices.encrypt === true;
    event.currentTarget.textContent = encrypt && !secured ? 'Setting up encryption…' :
        path === 'import' ? 'Preparing import…' : 'Creating journal…';
    post({op:'onboarding',path,name:path === 'blank' ? el('journal-name').value.trim() : '',
        encrypt, touchID:encrypt && !secured && touchIDAvailable && choices.touchID === true,
        backup:hasBackup || choices.backup === true, pairPhone:encrypt && choices.pairPhone === true});
}
el('journal-yes').onclick = event => choosePrivacy(true,event);
el('journal-no').onclick = event => choosePrivacy(false,event);
el('journal-previous').onclick = () => {
    if (!onboarding?.path || journalChangePending) return;
    const index = privacySteps().indexOf(el('journal-privacy').dataset.step);
    if (index > 0) showPrivacyStep(onboarding.path,index - 1);
    else el('journal-back').click();
};

function showJournalStep(step, focus) {
    if (journalChangePending) return;
    clearJournalError();
    el('journal-intro').hidden = step !== 'intro';
    el('journal-form-title').parentElement.hidden = step === 'intro' || step === 'privacy';
    el('journal-paths').hidden = step !== 'paths';
    el('journal-naming').hidden = step !== 'naming';
    el('journal-privacy').hidden = step !== 'privacy';
    el('journal-actions').hidden = step !== 'naming';
    const title = onboarding ? {intro:'Welcome to Virtue',paths:'Choose how to start',naming:'Name your journal',privacy:el('journal-question').textContent}[step] : 'New journal';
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
        else if (!el('journal-privacy').hidden) el('journal-previous').click();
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
