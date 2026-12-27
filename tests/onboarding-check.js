const initial = {protected:false,backup:false,touchIDAvailable:true};
const intro = el('journal-intro'), start = el('journal-start'), paths = el('journal-paths');
const title = el('journal-form-title');
const fromFile = el('journal-import'), blank = el('journal-blank'), name = el('journal-name');
const encrypt = el('journal-encrypt'), backup = el('journal-backup');
const touchID = el('journal-touch-id');
const next = el('journal-continue'), back = el('journal-back');
const messages = virtueTest.messages;
window.showOnboarding(initial);
await frames();
assert(journalDialog.open && intro.offsetWidth && document.activeElement === start && !title.offsetWidth && el('journal-dismiss').hidden &&
    paths.hidden && el('journal-naming').hidden && el('journal-privacy').hidden && el('journal-actions').hidden &&
    !journalId && !entries.length && !el('journal-sidebar').offsetWidth && !document.querySelector('main').offsetWidth,
    'First run welcomes the user before offering journal choices or opening an editor');
await virtueTest.mouse('down',10,10);
await virtueTest.mouse('up',10,10);
await virtueTest.key('Escape');
command('new');
command('settings');
command('journals');
assert(journalDialog.open && !intro.hidden && paths.hidden && !el('settings').open && !entries.length,
    'Outside clicks, Escape and editor commands stay on the welcome screen');
await virtueTest.key('\r');
assert(intro.hidden && paths.offsetWidth && document.activeElement === fromFile &&
    title.offsetWidth && title.textContent === 'Choose how to start' && !messages.length,
    'Return on Get started reveals both paths without sending a setup request');
await virtueTest.key('ArrowRight');
assert(document.activeElement === blank,'Arrow keys reach the blank journal');
await virtueTest.key('\r');
assert(document.activeElement === name,'Start from scratch requests a name');
name.value = '   ';
await virtueTest.key('\r');
assert(!el('journal-error').hidden && document.activeElement === name,'Reject a blank name');
name.value = '  Field notes  ';
await virtueTest.key('\r');
assert(!el('journal-privacy').hidden && document.activeElement === encrypt && encrypt.checked && !backup.checked &&
    !encrypt.disabled && !backup.disabled && !messages.length,'Encryption is recommended and backups are opt-in before creation');
assert(touchID.offsetWidth && !touchID.checked && !touchID.disabled,'Touch ID is opt-in on supported Macs');
const repeat = new KeyboardEvent('keydown',{key:'Enter',repeat:true,bubbles:true,cancelable:true});
encrypt.dispatchEvent(repeat);
assert(repeat.defaultPrevented,'Holding Return cannot skip privacy choices');
function tab(shiftKey) {
    document.activeElement.dispatchEvent(new KeyboardEvent('keydown',{key:'Tab',bubbles:true,cancelable:true,shiftKey}));
}
tab(true);
assert(document.activeElement === next,'Shift-Tab wraps to Continue');
tab(false);
assert(document.activeElement === encrypt,'Tab wraps back to the first option');
tab(false);
assert(document.activeElement === touchID,'Tab reaches Touch ID after encryption');
touchID.click();
for (const mode of ['dark','light']) {
    await virtueTest.appearance(mode);
    const rect = journalDialog.getBoundingClientRect();
    assert(Math.abs(rect.x + rect.width/2 - innerWidth/2) < 2 && Math.abs(rect.y + rect.height/2 - innerHeight/2) < 2 &&
        journalDialog.scrollWidth <= journalDialog.clientWidth && journalDialog.scrollHeight <= journalDialog.clientHeight,
        'Privacy controls fit in ' + mode + ' mode');
}
assert(el('journal-backup-detail').textContent.includes('library password'),'Encrypted onboarding explains the shared password');
encrypt.click();
assert(!touchID.offsetWidth && touchID.disabled,'Turning encryption off hides and disables Touch ID');
assert(el('journal-backup-detail').textContent.includes('set a password for backups'),'An unencrypted library still needs encrypted backups');
backup.click();
next.click();
el('journal-form').requestSubmit();
back.click();
await virtueTest.key('Escape');
const create = messages[0];
assert(messages.length === 1 && create.op === 'onboarding' && create.path === 'blank' && create.name === 'Field notes' &&
    !create.encrypt && create.touchID === false && create.backup && Object.keys(create).length === 6 && !el('journal-privacy').hidden,
    'Only one trimmed request with independent preferences reaches native setup');
window.showOnboarding({...initial,error:'Try again.'});
assert(intro.hidden && paths.hidden && !encrypt.checked && backup.checked && el('journal-error').textContent === 'Try again.' &&
    document.activeElement === encrypt,'Setup errors restore the choices and focus');
await virtueTest.key('Escape');
assert(document.activeElement === name && name.value.trim() === 'Field notes' && el('journal-error').hidden,
    'Back from privacy restores the draft and clears the error');
back.click();
fromFile.click();
assert(!el('journal-privacy').hidden && el('journal-naming').hidden && !encrypt.checked && backup.checked &&
    messages.length === 1,'Import goes straight to privacy and keeps the preferences');
encrypt.click();
assert(touchID.offsetWidth && !touchID.disabled && touchID.checked,'Re-enabling encryption restores the Touch ID choice');
backup.click();
next.click();
const open = messages[1];
assert(messages.length === 2 && open.op === 'onboarding' && open.path === 'import' && open.name === '' &&
    open.encrypt && open.touchID === true && !open.backup && Object.keys(open).length === 6,'Import sends the opt-in without drafts or passwords');
window.showOnboarding(initial);
assert(touchID.checked && !touchID.disabled && document.activeElement === encrypt,
    'Canceling the password prompt preserves the Touch ID choice');
next.click();
window.showOnboarding({protected:true,backup:false,touchIDAvailable:false});
assert(!touchID.offsetWidth && touchID.disabled && intro.hidden && paths.hidden &&
    encrypt.disabled && encrypt.checked && !backup.checked && document.activeElement === backup,
    'Canceled import resumes privacy with encryption already set up and skips the welcome screen');
back.click();
assert(document.activeElement === fromFile,'Import returns to the chooser');
fromFile.click();
next.click();
assert(messages.at(-1).touchID === false,'An unavailable Touch ID option cannot submit an earlier opt-in');
window.showOnboarding({protected:true,backup:true});
assert(backup.checked && backup.disabled && encrypt.checked && encrypt.disabled && document.activeElement === next,
    'Configured options stay on and keyboard focus reaches Continue');
return 'First-run blank and import setup, privacy preferences, cancellation and retries';
