const initial = {protected:false,backup:false,touchIDAvailable:true};
const intro = el('journal-intro'), start = el('journal-start'), paths = el('journal-paths');
const title = el('journal-form-title');
const fromFile = el('journal-import'), blank = el('journal-blank'), name = el('journal-name');
const privacy = el('journal-privacy'), previous = el('journal-previous');
const yes = el('journal-yes'), no = el('journal-no');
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
function question(step, focus) {
    const art = [...privacy.querySelectorAll('.setup-object')].filter(node => node.getClientRects().length);
    assert(art.length === 1 && el('journal-question').textContent && el('journal-detail').textContent &&
        !privacy.querySelector('input[type=checkbox]'), 'Only the current question and its illustration are visible');
    assert(el('journal-progress').querySelectorAll('[aria-current=step]').length === 1,
        'One current step in the progress indicator');
    assert(journalDialog.open && intro.hidden && paths.hidden && el('journal-naming').hidden &&
        privacy.offsetWidth && privacy.dataset.step === step && !next.offsetWidth &&
        previous.offsetWidth && yes.offsetWidth && no.offsetWidth && yes.type === 'button' && no.type === 'button' &&
        document.activeElement === focus, 'Expected ' + step + ' with focus on ' + focus.id);
}
question('encrypt', yes);
const repeat = new KeyboardEvent('keydown',{key:'Enter',repeat:true,bubbles:true,cancelable:true});
yes.dispatchEvent(repeat);
assert(repeat.defaultPrevented,'Holding Return cannot skip privacy choices');
function tab(shiftKey) {
    document.activeElement.dispatchEvent(new KeyboardEvent('keydown',{key:'Tab',bubbles:true,cancelable:true,shiftKey}));
}
tab(true);
assert(document.activeElement === previous,'Shift-Tab reaches Back');
tab(true);
assert(document.activeElement === no,'Shift-Tab wraps to No');
tab(false);
assert(document.activeElement === previous,'Tab wraps to Back');
tab(false);
assert(document.activeElement === yes,'Tab reaches Yes after Back');
tab(false);
assert(document.activeElement === no,'Tab reaches No after Yes');
yes.click();
question('touchID', no);
yes.dispatchEvent(new MouseEvent('click',{detail:2,bubbles:true}));
assert(privacy.dataset.step === 'touchID','A double-click cannot answer the next question');
yes.click();
question('backup', no);
for (const mode of ['dark','light']) {
    await virtueTest.appearance(mode);
    const rect = journalDialog.getBoundingClientRect();
    assert(Math.abs(rect.x + rect.width/2 - innerWidth/2) < 2 && Math.abs(rect.y + rect.height/2 - innerHeight/2) < 2 &&
        journalDialog.scrollWidth <= journalDialog.clientWidth && journalDialog.scrollHeight <= journalDialog.clientHeight,
        'Privacy controls fit in ' + mode + ' mode');
}
assert(journalDialog.innerText.includes('library password'),'Encrypted onboarding explains the shared password');
no.click();
question('pairPhone', no);
assert(!messages.length,'Encrypted setup waits for the pairing choice even without backups');
await virtueTest.key('Escape');
question('backup', no);
previous.click();
question('touchID', yes);
previous.click();
question('encrypt', yes);
no.click();
question('backup', no);
assert(journalDialog.innerText.toLowerCase().includes('set a password for backups'),'An unencrypted library still needs encrypted backups');
yes.click();
assert(messages.length === 1 && el('journal-form').inert,'The last choice submits and locks the form');
no.click();
el('journal-form').requestSubmit();
previous.click();
await virtueTest.key('Escape');
const create = messages[0];
assert(messages.length === 1 && create.op === 'onboarding' && create.path === 'blank' && create.name === 'Field notes' &&
    !create.encrypt && create.touchID === false && create.backup && create.pairPhone === false &&
    Object.keys(create).length === 7 && !privacy.hidden,
    'Only one trimmed request with independent preferences reaches native setup');
window.showOnboarding({...initial,error:'Try again.'});
question('encrypt', no);
assert(el('journal-error').textContent === 'Try again.','Setup errors restore the choices and focus');
await virtueTest.key('Escape');
assert(document.activeElement === name && name.value.trim() === 'Field notes' && el('journal-error').hidden,
    'Back from privacy restores the draft and clears the error');
back.click();
fromFile.click();
question('encrypt', no);
yes.click();
question('touchID', yes);
yes.click();
question('backup', yes);
no.click();
question('pairPhone', no);
yes.click();
const open = messages[1];
assert(messages.length === 2 && open.op === 'onboarding' && open.path === 'import' && open.name === '' &&
    open.encrypt && open.touchID === true && !open.backup && open.pairPhone === true && Object.keys(open).length === 7,
    'Import sends the pairing opt-in without drafts or passwords');
window.showOnboarding({...initial,touchIDAvailable:false});
question('encrypt', yes);
yes.click();
question('backup', no);
no.click();
question('pairPhone', yes);
yes.click();
assert(messages.length === 3 && messages[2].encrypt && messages[2].touchID === false && messages[2].pairPhone,
    'Unavailable Touch ID cannot submit an earlier opt-in');
window.showOnboarding(initial);
question('encrypt', yes);
no.click();
question('backup', no);
no.click();
assert(messages.length === 4 && !messages[3].encrypt && messages[3].touchID === false && messages[3].pairPhone === false,
    'Turning off encryption drops both earlier opt-ins');
window.showOnboarding(initial);
question('encrypt', no);
yes.click();
question('touchID', yes);
yes.click();
question('backup', no);
no.click();
question('pairPhone', yes);
yes.click();
window.showOnboarding({protected:true,backup:false,touchIDAvailable:false});
question('backup', no);
previous.click();
assert(document.activeElement === fromFile,'Import returns to the chooser');
fromFile.click();
question('backup', no);
no.click();
question('pairPhone', yes);
yes.click();
assert(messages.at(-1).encrypt && messages.at(-1).touchID === false,'Already encrypted setup skips Touch ID and clears the earlier opt-in');
window.showOnboarding({protected:true,backup:true});
question('pairPhone', yes);
previous.click();
blank.click();
next.click();
question('pairPhone', yes);
yes.click();
const paired = messages.at(-1);
assert(paired.path === 'blank' && paired.encrypt && paired.backup && paired.pairPhone === true && paired.touchID === false,
    'Blank journals can pair an iPhone independently of Touch ID');
window.showOnboarding({protected:true,backup:true});
question('pairPhone', yes);
no.click();
assert(messages.at(-1).pairPhone === false,'An encrypted journal can skip pairing on retry');
return 'First-run blank and import setup, guided privacy choices, iPhone pairing, cancellation and retries';
