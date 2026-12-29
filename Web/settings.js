'use strict';

const settingsDialog = el('settings'), settingsQuery = el('settings-query');
let settingsFocus, settingsRange;
let editorZoomScale = 1;
const nativeSettings = {touchID:null, automaticBackups:null, localAgent:null};
const backupNotice = el('backup-notice');
const backupDateFormat = new Intl.DateTimeFormat(undefined,{dateStyle:'medium',timeStyle:'short'});
let uploadTimer, uploadDeadline;
let monitorUpload = false;

function cancelUploadCheck() {
    clearTimeout(uploadTimer);
    uploadDeadline = undefined;
}

function scheduleUploadCheck(delay) {
    // Repeated autosave notifications must not push the first recheck back.
    const deadline = performance.now() + delay;
    if (uploadDeadline <= deadline) return;
    cancelUploadCheck();
    uploadDeadline = deadline;
    uploadTimer = setTimeout(() => {
        uploadDeadline = undefined;
        if (!document.hidden && (settingsDialog.open || monitorUpload)) post({op:'autoBackup',action:'status'});
    }, delay);
}

const backupUploadLabels = {
    unknown:'iCloud hasn’t confirmed this archive yet.',
    waiting:'Waiting for iCloud Drive to upload.',
    uploading:'Uploading to iCloud Drive…',
    uploaded:'Synced to iCloud.',
    failed:'iCloud couldn’t upload this archive. Check iCloud Drive in Finder.'
};

function setAutoBackupStatus({enabled, pending, running, lastSaved, error, offer, upload, usesLibraryPassword, uploadWarning, checkingUpload, confirmingUpload, uploadError, recoveryAction}) {
    nativeSettings.automaticBackups = enabled;
    nativeSettings.backupStatus = !enabled ? 'off' : running ? 'running' : error ? 'failed' :
        uploadWarning || uploadError ? 'upload issue' : upload || 'unknown';
    const setup = el('automatic-backup-setup'), retry = el('automatic-backup-retry'), disable = el('automatic-backup-disable');
    const reveal = el('automatic-backup-reveal');
    const row = el('automatic-backup-row');
    const repair = recoveryAction==='setup';
    setup.hidden = enabled && !error && !repair;
    setup.disabled = setup.hidden || running;
    setup.textContent = enabled ? 'Repair setup…' : 'Set up…';
    const wasMonitoring = monitorUpload;
    const unresolvedUpload = Boolean(enabled && lastSaved && (upload === 'failed' || uploadWarning || uploadError));
    monitorUpload = unresolvedUpload || Boolean(enabled && lastSaved && confirmingUpload);
    const missing = !error && unresolvedUpload && recoveryAction==='retry';
    reveal.hidden = !enabled || !lastSaved || !unresolvedUpload || repair || Boolean(error) ||
        (recoveryAction ? recoveryAction!=='reveal' : upload!=='failed');
    retry.hidden = !enabled || !(error || unresolvedUpload) || repair;
    retry.disabled = retry.hidden || running || Boolean(!error && !missing && checkingUpload);
    retry.dataset.autoBackup = error || recoveryAction==='retry' ? 'retry' : 'status';
    retry.textContent = retry.dataset.autoBackup==='retry'
        ? (running ? 'Retrying…' : missing ? 'Back up now' : 'Retry backup')
        : (checkingUpload ? 'Checking…' : 'Check again');
    disable.hidden = !enabled;
    disable.disabled = disable.hidden || running;
    let detail;
    if (error) detail = error;
    else if (unresolvedUpload && !running) detail = uploadError || backupUploadLabels[upload] || backupUploadLabels.unknown;
    else if (!enabled) detail = 'Off. Save an encrypted copy after each writing session.';
    else if (running) detail = 'Creating an encrypted archive…';
    else if (pending) detail = upload === 'uploaded' ? 'Newer changes are waiting for the next backup.' : 'Changes are waiting for the next backup.';
    else if (usesLibraryPassword) detail = 'On. Restore backups with your library password.';
    else detail = 'On. New writing is backed up after each session.';
    const status = el('automatic-backup-status');
    if (status.textContent !== detail) status.textContent = detail;
    const timestamp = lastSaved ? new Date(lastSaved) : null;
    const last = el('automatic-backup-last');
    last.hidden = !timestamp || !Number.isFinite(timestamp.getTime());
    last.textContent = last.hidden ? '' : 'Last saved to your iCloud Drive folder ' + backupDateFormat.format(timestamp) + '.';

    const uploadStatus = el('automatic-backup-upload');
    uploadStatus.hidden = last.hidden || !enabled || (!error && unresolvedUpload && Boolean(uploadError));
    uploadStatus.textContent = uploadStatus.hidden ? '' :
        confirmingUpload ? 'Checking iCloud sync…' :
        pending && upload === 'uploaded' ? 'Last backup synced to iCloud.' :
        backupUploadLabels[upload] || backupUploadLabels.unknown;
    if ((settingsDialog.open || monitorUpload) && !document.hidden && enabled && !last.hidden && !running && upload !== 'uploaded') {
        // Recheck a first failure just beyond the native five-second throttle.
        scheduleUploadCheck(confirmingUpload || (monitorUpload && !wasMonitoring) ? 6000 : 30000);
    } else cancelUploadCheck();
    const showProblem = Boolean(error || unresolvedUpload);
    row.classList.toggle('backup-problem',showProblem);
    const heading=el('backup-heading'), local=el('backup-local');
    heading.textContent = error ? (!enabled ? 'Backup setup needs attention' : running ? 'Retrying backup…' : 'Backup couldn’t finish') :
        missing ? 'Backup file unavailable' : repair ? 'Reconnect iCloud Drive' :
        unresolvedUpload ? (upload==='failed' ? 'Upload to iCloud failed' : 'Waiting for iCloud confirmation') : 'Automatic iCloud backups';
    local.hidden = !showProblem;
    local.textContent = !showProblem ? '' : !el('focus-save-error').hidden ? 'Local save also failed. Keep Virtue open and retry saving.' :
        error || missing || repair ? 'Your latest changes may only be on this Mac. Local autosave works separately.' :
        'The last backup was created on this Mac. iCloud hasn’t confirmed the upload.';
    if (showProblem && !last.hidden) {
        const created=backupDateFormat.format(timestamp);
        last.textContent = (missing ? 'Last created' : error ? 'Previous backup' : 'Created')+' · '+created+
            (upload==='uploaded' ? ' · Synced to iCloud' : '');
    }
    if (showProblem && (error || uploadError)) uploadStatus.hidden = true;
    const primary = !enabled || repair ? setup : !reveal.hidden ? reveal : retry;
    for (const button of [setup,retry,reveal]) button.classList.toggle('recommended',showProblem && primary===button);
    backupNotice.hidden = !showProblem && (enabled || !offer);
    el('backup-notice-dismiss').hidden = showProblem;
    let label = 'Set up iCloud backups';
    if (error) label = running ? 'Retrying backup…' : enabled ? 'Backup failed' : 'Backup setup failed';
    else if (unresolvedUpload) {
        if (missing || repair) label = 'Check iCloud backup';
        else if (upload === 'failed') label = 'iCloud upload failed';
        else if (upload === 'waiting') label = 'Waiting for iCloud';
        else if (upload === 'uploading') label = 'Uploading to iCloud…';
        else label = 'iCloud sync unconfirmed';
    }
    const noticeButton = el('backup-notice-open');
    noticeButton.querySelector('span').textContent = label;
    if (showProblem) {
        noticeButton.title = detail;
        noticeButton.setAttribute('aria-description',detail);
    } else {
        noticeButton.removeAttribute('title');
        noticeButton.removeAttribute('aria-description');
    }
    noticeButton.onclick = showProblem ? () => {
        showSetting('iCloud');
        settingsDialog.classList.add('backup-detail');
        el('settings-title').textContent = 'iCloud backup';
        el('settings-page-title').textContent = 'iCloud backup';
        el('backup-all-settings').hidden = false;
        (primary.disabled ? el('close-settings') : primary).focus();
    } : () => {
        backupNotice.hidden = true;
        post({op:'autoBackup',action:'setup'});
    };
}

function setTouchIDStatus(state) {
    const button = el('touch-id-action'), status = el('touch-id-status');
    const ready = state && typeof state.protected === 'boolean' && typeof state.enabled === 'boolean' &&
        typeof state.available === 'boolean';
    nativeSettings.touchID = ready ? state.enabled : null;
    const action = !ready ? '' : !state.protected ? 'protect' : state.enabled ? 'disable' : state.available ? 'enable' : '';
    const labels = {enable:'Turn on…',disable:'Turn off',protect:'Set password…'};
    button.dataset.action = action;
    button.textContent = labels[action] || '';
    button.hidden = !action;
    button.disabled = !action || state.busy === true;
    let detail = 'Checking availability…';
    if (ready) {
        if (!state.protected) detail = 'Set a library password to use Touch ID.';
        else if (state.enabled && !state.available) detail = 'Touch ID is on but unavailable. Unlock with your library password.';
        else if (state.enabled) detail = 'Prompts when you open your locked library. You can also use your library password.';
        else if (state.available) detail = 'Off. Use your fingerprint to unlock this library on this Mac.';
        else detail = 'Touch ID is unavailable on this Mac. Use your library password.';
    }
    if (typeof state?.message === 'string' && state.message.trim()) detail = state.message;
    if (status.textContent !== detail) status.textContent = detail;
}
el('touch-id-action').onclick = () => {
    const button = el('touch-id-action');
    if (button.disabled || button.hidden || !settingsDialog.open) return;
    const action = button.dataset.action;
    if (action === 'protect') { runStorageAction('protect'); return; }
    if (action !== 'enable' && action !== 'disable') return;
    button.disabled = true;
    el('touch-id-status').textContent = action === 'enable' ? 'Waiting for setup…' : 'Turning off Touch ID…';
    post({op:'touchID',action});
};

function resetBackupDetail() {
    settingsDialog.classList.remove('backup-detail');
    el('settings-title').textContent = 'Settings';
    el('backup-all-settings').hidden = true;
}
el('backup-all-settings').onclick = () => {
    resetBackupDetail();
    selectSettingsCategory('backups');
};
function showSetting(query) {
    resetBackupDetail();
    openSettings();
    settingsQuery.value = query;
    filterSettings();
    settingsQuery.select();
}

el('backup-notice-dismiss').onclick = () => {
    backupNotice.hidden = true;
    post({op:'autoBackup',action:'dismiss'});
};
for (const control of el('automatic-backup-row').querySelectorAll('[data-auto-backup]')) {
    control.onclick = () => {
        if (!control.hidden) post({op:'autoBackup',action:control.dataset.autoBackup});
    };
}

function setZoomPercent(percent, canZoomOut, canZoomIn) {
    editorZoomScale = percent / 100;
    restoreJournalZoom();
    el('zoom-out').disabled = !canZoomOut;
    el('zoom-in').disabled = !canZoomIn;
    const reset = el('zoom-reset');
    reset.textContent = percent + '%';
    reset.setAttribute('aria-label','Zoom ' + percent + '%. Reset zoom');
}

function requestZoom(action) {
    if (!el('zoom-' + action).disabled) post({op:'zoom', action});
}

for (const button of el('settings-zoom').querySelectorAll('[data-zoom]')) {
    button.onclick = () => requestZoom(button.dataset.zoom);
}

const settingsNav = el('settings-nav');
const settingsCategories = [...settingsNav.querySelectorAll('button')];
let settingsCategory = 'general';

function selectSettingsCategory(category) {
    settingsCategory = category;
    settingsQuery.value = '';
    filterSettings();
    settingsNav.querySelector('[aria-current]').focus();
}

settingsNav.onclick = event => {
    const button = event.target.closest('button');
    if (button) selectSettingsCategory(button.dataset.category);
};
settingsNav.onkeydown = event => {
    const index = settingsCategories.indexOf(event.target);
    if (index < 0 || event.isComposing) return;
    const count = settingsCategories.length;
    const next = {
        ArrowUp:(index + count - 1) % count, ArrowLeft:(index + count - 1) % count,
        ArrowDown:(index + 1) % count, ArrowRight:(index + 1) % count,
        Home:0, End:count - 1
    }[event.key];
    if (next == null) return;
    event.preventDefault();
    selectSettingsCategory(settingsCategories[next].dataset.category);
};

function filterSettings() {
    const words = settingsQuery.value.trim().toLowerCase().split(/\s+/).filter(Boolean);
    const searching = words.length > 0;
    const active = settingsCategories.find(button => button.dataset.category === settingsCategory);
    for (const button of settingsCategories) {
        if (!searching && button === active) button.setAttribute('aria-current','page');
        else button.removeAttribute('aria-current');
    }
    el('settings-page-title').textContent = searching ? 'Search results' : active.textContent.trim();
    let found = false;
    for (const section of el('settings-list').querySelectorAll('section')) {
        const category = section.dataset.category;
        const heading = section.querySelector('h3').textContent;
        let visible = false;
        for (const row of section.querySelectorAll('.settings-row')) {
            const text = [category,heading,row.textContent,row.dataset.keywords].join(' ').toLowerCase();
            const matches = searching ? words.every(word => text.includes(word)) : category === settingsCategory;
            if (row.hidden === matches) row.hidden = !matches;
            visible ||= matches;
        }
        if (section.hidden === visible) section.hidden = !visible;
        found ||= visible;
    }
    el('settings-empty').hidden = found;
    el('settings-list').scrollTop = 0;
}

function virtueSettingsSnapshot() {
    return {
        appearance:document.documentElement.dataset.appearance || 'system',
        zoom:Math.round(editorZoomScale * 100),
        timelineOrder:getTimelineOrder(),
        paragraphIndent:!document.documentElement.classList.contains('flush-paragraphs'),
        minimap:!el('minimap').hidden,
        wordCount:countPreferences.words, pageCount:countPreferences.pages,
        wpm:countPreferences.wpm, countScope:countPreferences.scope,
        songPlayers:entryPlayersEnabled, photoSuggestions:photoSuggestionsEnabled,
        encrypted:storageProtection === 'Encrypted', ...nativeSettings
    };
}

const settingControls = {
    paragraphIndent:'settings-indent', minimap:'settings-minimap', timelineOrder:'settings-timeline-order',
    wordCount:'settings-words', pageCount:'settings-pages', wpm:'settings-wpm', countScope:'settings-count-scope',
    songPlayers:'settings-entry-players', photoSuggestions:'settings-photo-suggestions'
};

function refreshSettings() {
    const settings = virtueSettingsSnapshot();
    for (const radio of el('settings-theme').querySelectorAll('input')) radio.checked = radio.value === settings.appearance;
    for (const [key,id] of Object.entries(settingControls)) {
        const control = el(id);
        if (control.type === 'checkbox') control.checked = settings[key];
        else control.value = settings[key];
    }
    refreshPhoneSetting();
    const protectedLibrary = settings.encrypted;
    el('settings-protection').textContent = protectedLibrary ? 'Password protection is on' : 'Password protection';
    const change = el('settings-change-password');
    change.hidden = change.disabled = !protectedLibrary;
    change.textContent = protectedLibrary ? 'Change password…' : '';
    el('settings-lock').textContent = protectedLibrary ? 'Lock library' : 'Set password…';
    el('settings-lock').dataset.storage = protectedLibrary ? 'lock' : 'protect';
}

function openSettings() {
    if (settingsDialog.classList.contains('backup-detail')) {
        resetBackupDetail();
        selectSettingsCategory('backups');
    }
    if (!settingsDialog.open) {
        settingsFocus = document.activeElement;
        const selection = getSelection();
        settingsRange = settingsFocus?.isContentEditable && selection.rangeCount ? selection.getRangeAt(0).cloneRange() : null;
        settingsCategory = 'general';
        settingsQuery.value = '';
        settingsDialog.showModal();
        refreshSettings();
        filterSettings();
        post({op:'autoBackup',action:'status'});
        setTouchIDStatus(null);
        post({op:'touchID',action:'status'});
    }
    settingsQuery.focus();
    settingsQuery.select();
}

function closeSettings() {
    if (!settingsDialog.open) return;
    if (!monitorUpload) cancelUploadCheck();
    settingsDialog.close();
    resetBackupDetail();
    if (settingsFocus?.isConnected) settingsFocus.focus({preventScroll:true});
    if (settingsRange?.commonAncestorContainer.isConnected) {
        const selection = getSelection();
        selection.removeAllRanges();
        selection.addRange(settingsRange);
    }
    settingsFocus = settingsRange = null;
}

function runStorageAction(action) {
    closeSettings();
    post({op:'storageAction',action});
}

// Only editor preferences can be written directly. Library and access changes stay in native code.
const settingChoices = new Map([
    ['appearance',['system','light','dark']],
    ['zoom',[75,80,90,100,110,125,150,175,200]],
    ['timelineOrder',['oldest','newest']],
    ['countScope',['entry','journal']]
]);
function setVirtueSetting(key,value) {
    const choices = settingChoices.get(key);
    if (choices ? !choices.includes(value) : typeof value !== 'boolean') {
        throw new Error('Expected ' + (choices ? choices.join(', ') : 'true or false') + ' for ' + key + '.');
    }
    switch (key) {
    case 'appearance':
        document.documentElement.dataset.appearance = value;
        post({op:'appearance',choice:value});
        break;
    case 'zoom':
        // WebKit applies the new scale and confirms it through setZoomPercent.
        post({op:'zoom',action:'set',percent:value});
        break;
    case 'timelineOrder':
        if (value !== getTimelineOrder()) {
            setTimelineOrder(value);
            post({op:'timelineOrder',order:value});
        }
        break;
    case 'paragraphIndent':
        if (virtueSettingsSnapshot().paragraphIndent !== value) toggleParagraphIndent();
        break;
    case 'minimap':
        if (virtueSettingsSnapshot().minimap !== value) toggleMinimap();
        break;
    case 'wordCount': case 'pageCount': case 'wpm': case 'countScope': {
        const field = {wordCount:'words',pageCount:'pages',wpm:'wpm',countScope:'scope'}[key];
        updateCountPreferences({...countPreferences,[field]:value});
        break;
    }
    case 'songPlayers':
        saveEntryPlayerPreference(value);
        break;
    case 'photoSuggestions':
        setPhotoSuggestionsEnabled(value);
        post({op:'photoSuggestionsEnabled',enabled:value});
        break;
    default:
        throw new Error('Unknown or protected setting.');
    }
    refreshSettings();
    return value;
}

el('open-settings').onmousedown = e => { if (e.button === 0) e.preventDefault(); };
el('open-settings').onclick = () => command('settings');
el('close-settings').onclick = closeSettings;
settingsQuery.oninput = filterSettings;
settingsQuery.onkeydown = event => {
    if (event.isComposing || !['ArrowDown','Enter'].includes(event.key)) return;
    const first = settingsDialog.querySelector('.settings-row:not([hidden])');
    if (!first) return;
    const storage = [...first.querySelectorAll('button[data-storage]:enabled:not([hidden])')];
    const control = storage.find(button => button.textContent.toLowerCase().includes(settingsQuery.value.trim().toLowerCase())) ||
        first.querySelector('input:checked') || first.querySelector('input:enabled:not([hidden]),button:enabled:not([hidden]),select:enabled:not([hidden])');
    if (control) { event.preventDefault(); control.focus(); }
};
document.addEventListener('visibilitychange',() => {
    if (document.hidden) cancelUploadCheck();
    else if (settingsDialog.open || monitorUpload) post({op:'autoBackup',action:'status'});
});
el('settings-theme').onchange = e => setVirtueSetting('appearance',e.target.value);
for (const [key,id] of Object.entries(settingControls)) {
    const control = el(id);
    control.onchange = () => setVirtueSetting(key,control.type === 'checkbox' ? control.checked : control.value);
}
settingsDialog.addEventListener('close',scheduleEntryPlayer);
settingsDialog.addEventListener('click', event => {
    const button = event.target.closest('button[data-storage]');
    if (button) runStorageAction(button.dataset.storage);
    else if (event.target === settingsDialog) {
        const box = settingsDialog.getBoundingClientRect();
        if (event.clientX < box.left || event.clientX > box.right || event.clientY < box.top || event.clientY > box.bottom) closeSettings();
    }
});
settingsDialog.addEventListener('cancel', event => { event.preventDefault(); closeSettings(); });
settingsDialog.addEventListener('keydown', event => {
    if (event.isComposing) return;
    if (event.key === 'Escape') { event.preventDefault(); closeSettings(); }
    event.stopPropagation();
});

function setLocalAgentStatus(enabled, error) {
    nativeSettings.localAgent = enabled;
    el('local-agent-enabled').checked = enabled;
    el('local-agent-status').textContent = error || 'Agents on this Mac account can read and edit your unlocked journal.';
}
el('local-agent-enabled').onchange = event => post({op:'localAgentSettings',enabled:event.target.checked});
